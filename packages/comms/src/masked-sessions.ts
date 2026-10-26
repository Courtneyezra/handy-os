/**
 * Masked sessions (TECHNICAL-DECISIONS 10; PRD requirement 18, non-negotiable 6): one job's customer
 * and its handyman, on the handyman's masked number. The customer reaches him through it and neither
 * sees the other's own number; what passes is recorded on the case.
 *
 *   openMaskedSession       the job is placed: it runs on the handyman's masked number
 *   endMaskedSession        the job is over: the number keeps reaching him for the grace, then stops
 *   closeMaskedSession      the handyman let the job go: it stops now
 *   renumberMaskedSessions  Ben changed or took back his number: his open sessions follow it
 *   maskedSessionForJob     the job's live session
 *   maskedSessionsAt        a customer's live sessions on a number, the newest first
 *
 * One number carries every live job of its handyman, so a text or a call to it is placed by who sent
 * it: one of his customers, or himself. A session past its expiry no longer reaches him.
 *
 * The numbers are the business's (`call.pool_numbers`), given to a handyman by Ben
 * (`masked-numbers.ts`): nothing here buys, configures or stores a number.
 *
 * Proved by masked-sessions.test.ts and the V1 journey `customer-reaches-handyman-on-his-number`.
 */
import { randomUUID } from 'node:crypto';
import { isUuid, type Actor, type MaskedSessionCloseReason } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { parsePhone } from '@handy-os/identity';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DEFAULT_MASKED_GRACE_DAYS } from './call-settings';

const { maskedSessions } = schema;

export async function lockMasking(scope: BusinessScope): Promise<void> {
  await scope.tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`masking:${scope.businessId}`}))`);
}

export interface MaskedSession {
  id: string;
  jobId: string;
  poolNumber: string;
  customerPartyId: string;
  contractorPartyId: string;
  /** Null while the job is live. */
  expiresAt: Date | null;
}

type Row = typeof maskedSessions.$inferSelect;

const view = (row: Row): MaskedSession => ({
  id: row.id,
  jobId: row.jobId,
  poolNumber: row.poolNumber,
  customerPartyId: row.customerPartyId,
  contractorPartyId: row.contractorPartyId,
  expiresAt: row.expiresAt,
});

const live = (row: Row, now: Date) =>
  row.state === 'open' && (row.expiresAt === null || row.expiresAt.getTime() > now.getTime());

async function close(
  scope: BusinessScope,
  row: Row,
  reason: MaskedSessionCloseReason,
  by: Actor,
  now: Date,
): Promise<boolean> {
  const [closed] = await scope.tx
    .update(maskedSessions)
    .set({ state: 'closed', closedAt: now, closedReason: reason })
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.id, row.id),
        eq(maskedSessions.state, 'open'),
      ),
    )
    .returning({ id: maskedSessions.id });
  if (!closed) return false;
  await appendEvent(scope, {
    type: 'masking.session_closed',
    actor: by,
    subjectId: row.id,
    payload: { reason },
    idempotencyKey: `masking.session_closed:${row.id}`,
    occurredAt: now,
    jobId: row.jobId,
  });
  return true;
}

/**
 * Give a job's customer and handyman his masked number to reach each other through. The job's live
 * session for the same pair on the same number is answered as it stands; any other is replaced. Null
 * without a number: nothing is masked.
 */
export async function openMaskedSession(
  scope: BusinessScope,
  input: {
    jobId: string;
    customerPartyId: string;
    contractorPartyId: string;
    number: string | null;
    by: Actor;
    openedAt?: Date;
  },
  now: Date = new Date(),
): Promise<MaskedSession | null> {
  await lockMasking(scope);
  if (!isUuid(input.jobId)) throw new TypeError('a masked session belongs to a job: jobId must be a uuid');
  const number = input.number ? parsePhone(input.number) : null;
  if (!number) return null;
  const [current] = await scope.tx
    .select()
    .from(maskedSessions)
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.jobId, input.jobId),
        eq(maskedSessions.state, 'open'),
      ),
    );
  if (current) {
    if (
      current.customerPartyId === input.customerPartyId &&
      current.contractorPartyId === input.contractorPartyId &&
      current.poolNumber === number &&
      live(current, now)
    )
      return view(current);
    await close(scope, current, 'replaced', input.by, now);
  }
  return insertSession(
    scope,
    {
      jobId: input.jobId,
      poolNumber: number,
      customerPartyId: input.customerPartyId,
      contractorPartyId: input.contractorPartyId,
      expiresAt: null,
      ...(input.openedAt ? { openedAt: input.openedAt } : {}),
    },
    input.by,
    now,
  );
}

async function insertSession(
  scope: BusinessScope,
  session: Omit<MaskedSession, 'id'> & { openedAt?: Date },
  by: Actor,
  now: Date,
): Promise<MaskedSession> {
  const row = {
    id: randomUUID(),
    businessId: scope.businessId,
    ...session,
    state: 'open' as const,
    openedAt: session.openedAt ?? now,
  };
  await scope.tx.insert(maskedSessions).values(row);
  await appendEvent(scope, {
    type: 'masking.session_opened',
    actor: by,
    subjectId: row.id,
    payload: {
      jobId: session.jobId,
      customerPartyId: session.customerPartyId,
      contractorPartyId: session.contractorPartyId,
    },
    idempotencyKey: `masking.session_opened:${row.id}`,
    occurredAt: now,
    jobId: session.jobId,
  });
  return view({ ...row, closedAt: null, closedReason: null, createdAt: now });
}

/**
 * Ben changed a handyman's masked number, or took it back (null). Each open session of his moves to
 * the new number, keeping its grace; with none, each closes, and his customers reach Ben on the old one.
 */
export async function renumberMaskedSessions(
  scope: BusinessScope,
  input: { contractorPartyId: string; number: string | null; by: Actor },
  now: Date = new Date(),
): Promise<number> {
  await lockMasking(scope);
  const rows = await scope.tx
    .select()
    .from(maskedSessions)
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.contractorPartyId, input.contractorPartyId),
        eq(maskedSessions.state, 'open'),
      ),
    );
  let moved = 0;
  for (const row of rows) {
    if (row.poolNumber === input.number) continue;
    if (!input.number || !live(row, now)) {
      await close(scope, row, live(row, now) ? 'number_withdrawn' : 'expired', input.by, now);
      continue;
    }
    await close(scope, row, 'replaced', input.by, now);
    await insertSession(
      scope,
      {
        jobId: row.jobId,
        poolNumber: input.number,
        customerPartyId: row.customerPartyId,
        contractorPartyId: row.contractorPartyId,
        expiresAt: row.expiresAt,
        openedAt: row.openedAt,
      },
      input.by,
      now,
    );
    moved += 1;
  }
  return moved;
}

/** The job is over: its number keeps reaching the handyman for the grace, then stops. Asked again, nothing changes. */
export async function endMaskedSession(
  scope: BusinessScope,
  input: { jobId: string; graceDays?: number; by: Actor },
  now: Date = new Date(),
): Promise<MaskedSession | null> {
  await lockMasking(scope);
  const [row] = await scope.tx
    .select()
    .from(maskedSessions)
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.jobId, input.jobId),
        eq(maskedSessions.state, 'open'),
      ),
    );
  if (!row) return null;
  if (row.expiresAt) return view(row);
  const expiresAt = new Date(now.getTime() + (input.graceDays ?? DEFAULT_MASKED_GRACE_DAYS) * 86_400_000);
  await scope.tx
    .update(maskedSessions)
    .set({ expiresAt })
    .where(and(eq(maskedSessions.businessId, scope.businessId), eq(maskedSessions.id, row.id)));
  await appendEvent(scope, {
    type: 'masking.session_ended',
    actor: input.by,
    subjectId: row.id,
    payload: { expiresAt: expiresAt.toISOString() },
    idempotencyKey: `masking.session_ended:${row.id}`,
    occurredAt: now,
    jobId: row.jobId,
  });
  return view({ ...row, expiresAt });
}

/** The handyman let the job go: his number stops reaching him about it now. */
export async function closeMaskedSession(
  scope: BusinessScope,
  input: { jobId: string; reason: MaskedSessionCloseReason; by: Actor },
  now: Date = new Date(),
): Promise<boolean> {
  await lockMasking(scope);
  const [row] = await scope.tx
    .select()
    .from(maskedSessions)
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.jobId, input.jobId),
        eq(maskedSessions.state, 'open'),
      ),
    );
  if (!row) return false;
  return close(scope, row, input.reason, input.by, now);
}

/** The job's session, while it is live. */
export async function maskedSessionForJob(
  scope: BusinessScope,
  jobId: string,
  now: Date = new Date(),
): Promise<MaskedSession | null> {
  if (!isUuid(jobId)) return null;
  const [row] = await scope.tx
    .select()
    .from(maskedSessions)
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.jobId, jobId),
        eq(maskedSessions.state, 'open'),
      ),
    );
  return row && live(row, now) ? view(row) : null;
}

/**
 * A customer's live sessions on a masked number, the newest first: the jobs a text or a call from her
 * to it can be about. Empty when she has no live job with its handyman: it is the business's.
 */
export async function maskedSessionsAt(
  scope: BusinessScope,
  input: { number: string; customerPartyId: string },
  now: Date = new Date(),
): Promise<MaskedSession[]> {
  const number = parsePhone(input.number);
  if (!number || !isUuid(input.customerPartyId)) return [];
  const rows = await scope.tx
    .select()
    .from(maskedSessions)
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.poolNumber, number),
        eq(maskedSessions.state, 'open'),
        eq(maskedSessions.customerPartyId, input.customerPartyId),
      ),
    )
    .orderBy(desc(maskedSessions.openedAt), desc(maskedSessions.id));
  return rows.filter((row) => live(row, now)).map(view);
}
