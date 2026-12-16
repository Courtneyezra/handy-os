/**
 * The job's one repair record and who owes its sign-off (contracts' `repair.ts`). The record is
 * written here and nowhere else, each change with its event, so the outbound gate, the worker and
 * the desk's actions all reach the same rule.
 *
 * An owner is a record, not authority: whether a person may act is always asked of `repairAuthority`
 * at the moment of the act.
 */
import { randomUUID } from 'node:crypto';
import {
  FINISHED_NOTICE_KEY,
  SIGN_OFF_HOLD_REASON,
  signOffHoldKey,
  systemActor,
  type Actor,
  type RepairAction,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { repairAuthority } from '@handy-os/identity';
import { and, eq, sql } from 'drizzle-orm';
import { raiseException, resolveException } from './exceptions';

const { jobs, properties, repairs } = schema;

export type RepairRecord = typeof repairs.$inferSelect;

export { FINISHED_NOTICE_KEY };

/** The job's repair record, if it has one. */
export async function repairRecordOf(scope: BusinessScope, jobId: string): Promise<RepairRecord | null> {
  const [row] = await scope.tx
    .select()
    .from(repairs)
    .where(and(eq(repairs.businessId, scope.businessId), eq(repairs.jobId, jobId)));
  return row ?? null;
}

/**
 * The job's repair record, opened if it has none. Two opens at once end with one row and one event:
 * the loser of the unique key reads the winner's row.
 */
export async function openRepair(scope: BusinessScope, jobId: string, by: Actor): Promise<RepairRecord> {
  const [row] = await scope.tx
    .insert(repairs)
    .values({ id: randomUUID(), businessId: scope.businessId, jobId })
    .onConflictDoNothing({ target: [repairs.businessId, repairs.jobId] })
    .returning();
  if (!row) return (await repairRecordOf(scope, jobId))!;
  await appendEvent(scope, {
    type: 'repair.opened',
    actor: by,
    subjectId: row.id,
    payload: {},
    idempotencyKey: `repair.opened:${row.id}`,
    jobId,
  });
  return row;
}

/**
 * Whether a job is a repair the contract covers: one a tenant reported, one at a home its customer
 * is recorded as managing or owning, or one that already has its record. The record is what keeps a
 * repair covered once the home changes hands, so a former manager's link stays the case to stop. An
 * ordinary job of a customer who merely has a landlord record is not a repair.
 */
export async function isRepairJob(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({
      tenant: jobs.tenantPartyId,
      customer: jobs.customerPartyId,
      managing: properties.managingPartyId,
      owner: properties.ownerPartyId,
      record: repairs.id,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .leftJoin(repairs, and(eq(repairs.businessId, jobs.businessId), eq(repairs.jobId, jobs.id)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return false;
  return !!(
    job.tenant ||
    job.record ||
    (job.customer && (job.managing === job.customer || job.owner === job.customer))
  );
}

/**
 * The person a quote link acts as on a repair: the one the desk handed the sign-off to, otherwise
 * the job's recorded payer. A link names no person of its own, so this is the party whose rights
 * `repairAuthority` is asked about.
 */
export async function repairActorOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const record = await repairRecordOf(scope, jobId);
  if (record?.signOffPartyId) return record.signOffPartyId;
  return payerOf(scope, jobId);
}

async function payerOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [job] = await scope.tx
    .select({ customer: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job?.customer ?? null;
}

/** Whether what a retained link does on a repair is allowed now. A job that is no repair is allowed. */
export async function linkMayAct(
  scope: BusinessScope,
  jobId: string,
  action: RepairAction,
): Promise<boolean> {
  if (!(await isRepairJob(scope, jobId))) return true;
  // The record is made on the first use of a repair's link, while its manager still holds it, so a
  // home that later changes hands leaves the repair covered.
  const record = await openRepair(scope, jobId, systemActor('repair_record'));
  const actor =
    record.signOffPartyId && (action === 'sign_off' || action === 'see_evidence')
      ? record.signOffPartyId
      : await payerOf(scope, jobId);
  return !!actor && (await repairAuthority(scope, actor, jobId, action)).allowed;
}

/**
 * How many times the desk has handed this repair's sign-off on. It names the transfer in force: sends,
 * blocks and notices of one transfer are told apart from the same person's under another, and 0 is a
 * repair never handed on, whose keys stay what they were before hand-offs existed.
 */
export async function handOffGeneration(scope: BusinessScope, recordId: string): Promise<number> {
  const [row] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, recordId),
        eq(schema.events.type, 'repair.sign_off_owner_changed'),
        sql`${schema.events.payload}->>'reason' = 'handed_off'`,
      ),
    );
  return row?.n ?? 0;
}

/**
 * Hold the finished-work notice back from a recipient who may not see the evidence, and give the
 * sign-off to the desk with a card that stays until a person who may sign off holds it. Safe to repeat.
 */
export async function blockFinishedNotice(
  scope: BusinessScope,
  input: { jobId: string; recipientPartyId: string; by: Actor },
): Promise<RepairRecord> {
  const record = await openRepair(scope, input.jobId, input.by);
  // A late failure for someone the sign-off has since passed from is no news: it must not undo the hand-off.
  if (
    record.signOffOwner === 'payer' &&
    (record.signOffPartyId ?? (await payerOf(scope, input.jobId))) !== input.recipientPartyId
  )
    return record;
  const from = record.signOffOwner;
  if (record.finishedNotice !== 'blocked' || from !== 'desk') {
    await scope.tx
      .update(repairs)
      .set({ finishedNotice: 'blocked', signOffOwner: 'desk', signOffPartyId: null, updatedAt: new Date() })
      .where(and(eq(repairs.businessId, scope.businessId), eq(repairs.id, record.id)));
    await appendEvent(scope, {
      type: 'repair.finished_notice_blocked',
      actor: input.by,
      subjectId: record.id,
      payload: { recipientPartyId: input.recipientPartyId, reason: 'no_evidence_rights' },
      idempotencyKey: `repair.finished_notice_blocked:${record.id}:${input.recipientPartyId}:${await handOffGeneration(scope, record.id)}`,
      jobId: input.jobId,
    });
    if (from !== 'desk')
      await appendEvent(scope, {
        type: 'repair.sign_off_owner_changed',
        actor: input.by,
        subjectId: record.id,
        payload: { from, to: 'desk', reason: 'no_evidence_rights' },
        idempotencyKey: `repair.sign_off_owner_changed:${record.id}:desk:${input.recipientPartyId}:${await handOffGeneration(scope, record.id)}`,
        jobId: input.jobId,
      });
  }
  await raiseException(scope, {
    kind: 'held',
    reason: SIGN_OFF_HOLD_REASON,
    key: signOffHoldKey(input.jobId),
    jobId: input.jobId,
    context: {},
    by: input.by,
  });
  return (await repairRecordOf(scope, input.jobId))!;
}

/**
 * Whether the payer's own page may be the place their balance payment returns to. After a hand-off the
 * page's link is the successor's, so the payer is not sent back to it.
 */
export async function payerHoldsLink(scope: BusinessScope, jobId: string): Promise<boolean> {
  return !(await repairRecordOf(scope, jobId))?.signOffPartyId;
}

/** Who the home's record names to manage it now, else its owner: the person the desk would hand a sign-off to. */
export async function homeHolderOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [home] = await scope.tx
    .select({ managing: properties.managingPartyId, owner: properties.ownerPartyId })
    .from(jobs)
    .innerJoin(
      properties,
      and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return home?.managing ?? home?.owner ?? null;
}

export class SignOffHandOffRefusedError extends Error {
  constructor() {
    super('that person may not sign the repair off');
    this.name = 'SignOffHandOffRefusedError';
  }
}

/**
 * The desk names the person who may now sign the repair off: the job's payer after their access was
 * restored, or whoever manages the home now. It is refused unless that person may sign off, read now.
 * The finished-work notice is queued to them, and the desk's card closes, only here. The desk never
 * signs on anyone's behalf.
 */
export async function handOffSignOff(
  scope: BusinessScope,
  input: { jobId: string; toPartyId: string; by: Actor; at?: Date },
): Promise<void> {
  if (!(await repairAuthority(scope, input.toPartyId, input.jobId, 'sign_off')).allowed)
    throw new SignOffHandOffRefusedError();
  await openRepair(scope, input.jobId, input.by);
  // One hand-off at a time: a second request waits here, then finds the sign-off no longer the desk's.
  const [record] = await scope.tx
    .select()
    .from(repairs)
    .where(and(eq(repairs.businessId, scope.businessId), eq(repairs.jobId, input.jobId)))
    .for('update');
  if (!record || record.signOffOwner !== 'desk') throw new SignOffHandOffRefusedError();
  const generation = (await handOffGeneration(scope, record.id)) + 1;
  const [job] = await scope.tx
    .select({ customer: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  const toPayer = job?.customer === input.toPartyId;
  await scope.tx
    .update(repairs)
    .set({
      signOffOwner: 'payer',
      signOffPartyId: toPayer ? null : input.toPartyId,
      finishedNotice: 'pending',
      updatedAt: input.at ?? new Date(),
    })
    .where(and(eq(repairs.businessId, scope.businessId), eq(repairs.id, record.id)));
  await appendEvent(scope, {
    type: 'repair.sign_off_owner_changed',
    actor: input.by,
    subjectId: record.id,
    payload: { from: record.signOffOwner, to: 'payer', reason: 'handed_off', ownerPartyId: input.toPartyId },
    idempotencyKey: `repair.sign_off_owner_changed:${record.id}:handed_off:${generation}`,
    jobId: input.jobId,
  });
  // The notice to the new holder is a fresh one; the earlier try was held back.
  await enqueueJob(scope, {
    type: 'landlord.finished_notice',
    payload: { jobId: input.jobId },
    dedupeKey: `landlord.finished_notice:${input.jobId}:${generation}`,
  });
  await resolveException(scope, {
    key: signOffHoldKey(input.jobId),
    resolution: 'assigned',
    by: input.by,
    ...(input.at ? { at: input.at } : {}),
  });
}

/** Whether the desk's card may be closed without a hand-off: the sign-off is held by someone who may give it. */
export async function signOffHeld(scope: BusinessScope, jobId: string): Promise<boolean> {
  const record = await repairRecordOf(scope, jobId);
  if (!record || record.signOffOwner !== 'payer') return false;
  const actor = await repairActorOf(scope, jobId);
  return !!actor && (await repairAuthority(scope, actor, jobId, 'sign_off')).allowed;
}
