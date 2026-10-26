/**
 * The business's masked numbers (TECHNICAL-DECISIONS 10; PRD requirement 18, non-negotiable 6): UK
 * mobile numbers the business owns, so a call or a handyman's text shows one of them and never a
 * person's own number.
 *
 * The pool is the setting `call.pool_numbers`: every number the business holds for this. Ben gives
 * each handyman one of them as his masked number (`setMaskedNumber`), so each customer sees the same
 * number for her handyman on every job. A number is the business's, never his: Ben can take it back
 * and give it to someone else, and while a handyman no longer holds the handyman's role nothing on
 * it reaches him. The pool numbers no handyman holds are the business's own lines: Ben's calls go
 * from one of them, the same one for a job (or a customer with no job) every time.
 *
 * Proved by masked-relay.test.ts.
 */
import { createHash } from 'node:crypto';
import type { Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { can, loadPrincipal, parsePhone } from '@handy-os/identity';
import { and, eq, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import { loadCallSettings } from './call-settings';
import { openJobMaskedSession } from './masked-relay';
import { lockMasking, maskedSessionForJob, renumberMaskedSessions } from './masked-sessions';

const { contractorProfiles, events } = schema;

/** The pool number for a key (a job's id, else a customer's party id), or null with an empty pool. */
export function poolLineOf(pool: readonly string[], key: string): string | null {
  if (!pool.length) return null;
  const digest = createHash('sha256').update(key).digest();
  return pool[digest.readUInt32BE(0) % pool.length]!;
}

/** The pool numbers no handyman holds: the business's own lines, which Ben calls from. */
export async function businessLines(scope: BusinessScope): Promise<string[]> {
  const held = await scope.tx
    .select({ number: contractorProfiles.maskedNumber })
    .from(contractorProfiles)
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), isNotNull(contractorProfiles.maskedNumber)),
    );
  const taken = new Set(held.map((row) => row.number));
  return (await loadCallSettings(scope)).poolNumbers.filter((number) => !taken.has(number));
}

/** The line Ben's call shows: the same business line for a key every time, or null with none spare. */
export async function businessLineFor(scope: BusinessScope, key: string): Promise<string | null> {
  return poolLineOf(await businessLines(scope), key);
}

/** The number a job's handyman calls and texts its customer from: the live session's, when he is its handyman. */
export async function assignedMaskedLine(
  scope: BusinessScope,
  jobId: string,
  contractorPartyId: string | null,
  now: Date,
): Promise<string | null> {
  const session = await maskedSessionForJob(scope, jobId, now);
  return session && session.contractorPartyId === contractorPartyId ? session.poolNumber : null;
}

/** A handyman's masked number, while it is one of the business's pool numbers; else null. */
export async function maskedNumberOf(scope: BusinessScope, partyId: string): Promise<string | null> {
  const [row] = await scope.tx
    .select({ number: contractorProfiles.maskedNumber })
    .from(contractorProfiles)
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, partyId)));
  if (!row?.number) return null;
  return (await loadCallSettings(scope)).poolNumbers.includes(row.number) ? row.number : null;
}

/**
 * The handyman a masked number reaches: the one Ben gave it to, while he still holds the handyman's
 * role. Null for a business line, a number nobody holds, or one whose handyman has left: then what
 * arrives on it is the business's.
 */
export async function handymanOnLine(scope: BusinessScope, phone: string): Promise<string | null> {
  const number = parsePhone(phone);
  if (!number) return null;
  const [row] = await scope.tx
    .select({ partyId: contractorProfiles.partyId })
    .from(contractorProfiles)
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.maskedNumber, number)),
    );
  if (!row || !(await loadCallSettings(scope)).poolNumbers.includes(number)) return null;
  const principal = await loadPrincipal(scope, row.partyId);
  return principal && can(principal, 'offers.respond') ? row.partyId : null;
}

export type MaskedNumberRefusal =
  /** He has no profile: only an onboarded handyman is given a number. */
  | 'no_profile'
  /** The number is not one of the business's pool numbers. */
  | 'not_in_pool'
  /** Another handyman holds it. */
  | 'taken';

export class MaskedNumberError extends Error {
  constructor(readonly refusal: MaskedNumberRefusal) {
    super(`the masked number was not set: ${refusal}`);
    this.name = 'MaskedNumberError';
  }
}

/**
 * Ben gives a handyman one of the pool numbers as his masked number, or takes it back (null). His
 * open sessions follow: onto the new number, or closed, so his customers reach Ben on the old one.
 * The same number again changes nothing.
 */
export async function setMaskedNumber(
  scope: BusinessScope,
  input: { partyId: string; maskedNumber: string | null; by: Actor },
  now: Date = new Date(),
): Promise<{ maskedNumber: string | null }> {
  const number = input.maskedNumber === null ? null : parsePhone(input.maskedNumber);
  if (input.maskedNumber !== null && !number) throw new MaskedNumberError('not_in_pool');
  // One change to the business's numbers at a time, so two handymen are never given the same one.
  await lockMasking(scope);
  const [profile] = await scope.tx
    .select({ id: contractorProfiles.id, maskedNumber: contractorProfiles.maskedNumber })
    .from(contractorProfiles)
    .where(
      and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.partyId, input.partyId)),
    )
    .for('update');
  if (!profile) throw new MaskedNumberError('no_profile');
  if (number) {
    if (!(await loadCallSettings(scope)).poolNumbers.includes(number))
      throw new MaskedNumberError('not_in_pool');
    const [holder] = await scope.tx
      .select({ partyId: contractorProfiles.partyId })
      .from(contractorProfiles)
      .where(
        and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.maskedNumber, number)),
      );
    if (holder && holder.partyId !== input.partyId) throw new MaskedNumberError('taken');
  }
  if (profile.maskedNumber === number) return { maskedNumber: number };
  // Each change is its own event: the key counts the changes before it.
  const [changes] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, profile.id),
        eq(events.type, 'contractor.masked_number_set'),
      ),
    );
  await scope.tx
    .update(contractorProfiles)
    .set({ maskedNumber: number, updatedBy: input.by, updatedAt: now })
    .where(and(eq(contractorProfiles.businessId, scope.businessId), eq(contractorProfiles.id, profile.id)));
  await appendEvent(scope, {
    type: 'contractor.masked_number_set',
    actor: input.by,
    subjectId: profile.id,
    payload: { partyId: input.partyId, assigned: number !== null },
    idempotencyKey: `contractor.masked_number_set:${profile.id}:${changes?.n ?? 0}`,
    occurredAt: now,
    partyId: input.partyId,
  });
  await renumberMaskedSessions(scope, { contractorPartyId: input.partyId, number, by: input.by }, now);
  if (number) {
    const { jobs, assignments, maskedSessions } = schema;
    const missing = await scope.tx
      .select({ jobId: jobs.id, openedAt: assignments.assignedAt })
      .from(jobs)
      .innerJoin(
        assignments,
        and(
          eq(assignments.businessId, jobs.businessId),
          eq(assignments.jobId, jobs.id),
          eq(assignments.contractorPartyId, input.partyId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      )
      .leftJoin(
        maskedSessions,
        and(
          eq(maskedSessions.businessId, jobs.businessId),
          eq(maskedSessions.jobId, jobs.id),
          eq(maskedSessions.state, 'open'),
        ),
      )
      .where(
        and(
          eq(jobs.businessId, scope.businessId),
          isNull(jobs.closedAt),
          notInArray(jobs.stage, ['done', 'closed', 'cancelled', 'not_serviceable']),
          isNull(maskedSessions.id),
        ),
      );
    for (const job of missing)
      await openJobMaskedSession(
        scope,
        {
          ...job,
          contractorPartyId: input.partyId,
          by: input.by,
        },
        now,
      );
  }
  return { maskedNumber: number };
}
