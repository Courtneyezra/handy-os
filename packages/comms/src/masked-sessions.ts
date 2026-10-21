/**
 * Masked sessions (TECHNICAL-DECISIONS 10; PRD requirement 18, non-negotiable 6): a pool number tied
 * to one job's customer and its handyman. Each reaches the other through it and neither sees the
 * other's own number; what passes is recorded on the case.
 *
 *   openMaskedSession     the job is placed: give it a pool number neither participant already uses
 *   endMaskedSession      the job is over: the number keeps relaying for the grace, then stops
 *   closeMaskedSession    the handyman let the job go: it stops now
 *   maskedSessionForJob   the job's live session
 *   maskedSessionAt       who a text or call to a pool number is from, and so who it is for
 *
 * While open, a pool number belongs to each participant once (`masked_sessions_open_*_key`), so a
 * text or a call from a person to a pool number names exactly one session. A session past its
 * expiry no longer relays, and is closed before its number is given again.
 *
 * The pool itself is the business's list of UK mobile numbers (WP2's `call.pool_numbers`), handed in:
 * nothing here buys, configures or stores a number.
 *
 * Proved by masked-sessions.test.ts and the V1 journey `masked-call-and-message-land-on-the-case`.
 */
import { randomUUID } from 'node:crypto';
import { isUuid, type Actor, type MaskedSessionCloseReason } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { parsePhone } from '@handy-os/identity';
import { and, eq, isNotNull, lte, or, sql } from 'drizzle-orm';
import { DEFAULT_MASKED_GRACE_DAYS } from './call-settings';

const { maskedSessions } = schema;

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

const openRows = (scope: BusinessScope) =>
  scope.tx
    .select()
    .from(maskedSessions)
    .where(and(eq(maskedSessions.businessId, scope.businessId), eq(maskedSessions.state, 'open')));

/** Close every open session whose grace has run out, so its number is free again. */
async function closeExpired(scope: BusinessScope, by: Actor, now: Date): Promise<void> {
  const expired = await scope.tx
    .select()
    .from(maskedSessions)
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.state, 'open'),
        isNotNull(maskedSessions.expiresAt),
        lte(maskedSessions.expiresAt, now),
      ),
    );
  for (const row of expired) await close(scope, row, 'expired', by, now);
}

export class NoPoolNumberError extends Error {
  constructor(readonly jobId: string) {
    super(
      `no pool number is free for job ${jobId}: the pool is empty, or every number is in use by one of them`,
    );
    this.name = 'NoPoolNumberError';
  }
}

/**
 * Give a job's customer and handyman a pool number to reach each other through. The job's live
 * session for the same pair is answered as it stands; one for another handyman is replaced. A number
 * is free for them when neither already has an open session on it. `preferred` is tried first (the
 * number the customer was already shown for this job), then the pool in order. Null with an empty pool:
 * nothing is masked and nothing may be relayed.
 */
export async function openMaskedSession(
  scope: BusinessScope,
  input: {
    jobId: string;
    customerPartyId: string;
    contractorPartyId: string;
    pool: readonly string[];
    preferred?: string | null;
    by: Actor;
  },
  now: Date = new Date(),
): Promise<MaskedSession | null> {
  if (!isUuid(input.jobId)) throw new TypeError('a masked session belongs to a job: jobId must be a uuid');
  const pool = [
    ...new Set(
      [input.preferred, ...input.pool].flatMap((number) => {
        const parsed = number ? parsePhone(number) : null;
        return parsed ? [parsed] : [];
      }),
    ),
  ];
  if (!pool.length) return null;
  for (const participant of [...new Set([input.customerPartyId, input.contractorPartyId])].sort())
    await scope.tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`masking:${scope.businessId}`}), hashtext(${participant}))`,
    );
  await closeExpired(scope, input.by, now);
  const open = await openRows(scope);
  const current = open.find((row) => row.jobId === input.jobId);
  if (current) {
    if (
      current.customerPartyId === input.customerPartyId &&
      current.contractorPartyId === input.contractorPartyId &&
      live(current, now)
    )
      return view(current);
    await close(scope, current, 'replaced', input.by, now);
  }
  const taken = (number: string) =>
    open.some(
      (row) =>
        row.id !== current?.id &&
        row.poolNumber === number &&
        (row.customerPartyId === input.customerPartyId || row.contractorPartyId === input.contractorPartyId),
    );
  const poolNumber = pool.find((number) => !taken(number));
  if (!poolNumber) throw new NoPoolNumberError(input.jobId);
  const row = {
    id: randomUUID(),
    businessId: scope.businessId,
    jobId: input.jobId,
    poolNumber,
    customerPartyId: input.customerPartyId,
    contractorPartyId: input.contractorPartyId,
    state: 'open' as const,
    openedAt: now,
    expiresAt: null,
  };
  await scope.tx.insert(maskedSessions).values(row);
  await appendEvent(scope, {
    type: 'masking.session_opened',
    actor: input.by,
    subjectId: row.id,
    payload: {
      jobId: input.jobId,
      customerPartyId: input.customerPartyId,
      contractorPartyId: input.contractorPartyId,
    },
    idempotencyKey: `masking.session_opened:${row.id}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  return view({ ...row, closedAt: null, closedReason: null, createdAt: now });
}

/** The job is over: its number keeps relaying for the grace, then stops. Asked again, nothing changes. */
export async function endMaskedSession(
  scope: BusinessScope,
  input: { jobId: string; graceDays?: number; by: Actor },
  now: Date = new Date(),
): Promise<MaskedSession | null> {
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

/** The handyman let the job go: its number stops relaying now. */
export async function closeMaskedSession(
  scope: BusinessScope,
  input: { jobId: string; reason: MaskedSessionCloseReason; by: Actor },
  now: Date = new Date(),
): Promise<boolean> {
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

/** The job's session, while it relays. */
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
 * The session a text or a call to a pool number belongs to, from one of its participants, and which
 * side of it he is. Null when the number is not his in any live session: nothing is relayed.
 */
export async function maskedSessionAt(
  scope: BusinessScope,
  input: { poolNumber: string; fromPartyId: string },
  now: Date = new Date(),
): Promise<(MaskedSession & { from: 'customer' | 'handyman' }) | null> {
  const poolNumber = parsePhone(input.poolNumber);
  if (!poolNumber || !isUuid(input.fromPartyId)) return null;
  const rows = await scope.tx
    .select()
    .from(maskedSessions)
    .where(
      and(
        eq(maskedSessions.businessId, scope.businessId),
        eq(maskedSessions.poolNumber, poolNumber),
        eq(maskedSessions.state, 'open'),
        or(
          eq(maskedSessions.customerPartyId, input.fromPartyId),
          eq(maskedSessions.contractorPartyId, input.fromPartyId),
        ),
      ),
    );
  const row = rows.find((candidate) => live(candidate, now));
  if (!row) return null;
  return { ...view(row), from: row.customerPartyId === input.fromPartyId ? 'customer' : 'handyman' };
}
