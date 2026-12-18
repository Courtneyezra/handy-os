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
import { appendEvent, enqueueJob, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { repairAuthority, repairAuthorityForSend, verifiedRepairHomes } from '@handy-os/identity';
import { and, eq, sql } from 'drizzle-orm';
import { raiseException, resolveException } from './exceptions';

const { jobs, properties, repairs } = schema;

export type RepairRecord = typeof repairs.$inferSelect;

export { FINISHED_NOTICE_KEY };

/**
 * The job's repair record, if it has one. `lock` holds the row to the end of the transaction: a
 * hand-off (which takes it `update`) waits for a reader that must act on the transfer it read.
 */
export async function repairRecordOf(
  scope: BusinessScope,
  jobId: string,
  lock?: 'share' | 'update',
): Promise<RepairRecord | null> {
  const query = scope.tx
    .select()
    .from(repairs)
    .where(and(eq(repairs.businessId, scope.businessId), eq(repairs.jobId, jobId)));
  const [row] = await (lock ? query.for(lock) : query);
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
  const [at] = await scope.tx
    .select({ propertyId: jobs.propertyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  await appendEvent(scope, {
    type: 'repair.opened',
    actor: by,
    subjectId: row.id,
    payload: at?.propertyId ? { propertyId: at.propertyId } : {},
    idempotencyKey: `repair.opened:${row.id}`,
    jobId,
  });
  return row;
}

/** The setting that holds the moment this business first created work with repairs recorded at intake. */
export const REPAIR_INTAKE_STARTED_KEY = 'repair.intake_started_at';

/**
 * Notes, once, that this business now records repairs where work is placed. The ordinary enquiry route
 * and routes that place a job at a home call it; other creation routes (night make-safe, operator
 * placement) do not, so the moment is the first work through one of those and no earlier; a job made before it is one whose repair could not have been recorded.
 */
export async function markRepairIntakeStarted(scope: BusinessScope, by: Actor): Promise<void> {
  // Serialised so two first jobs do not both insert the setting.
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${scope.businessId + ':' + REPAIR_INTAKE_STARTED_KEY}))`,
  );
  if (await repairIntakeStartedAt(scope)) return;
  // The database's transaction time, the clock jobs.created_at uses, so the first job made in this
  // transaction is never older than the start it creates.
  const [clock] = await scope.tx
    .select({ at: sql<Date | string>`now()` })
    .from(schema.businesses)
    .where(eq(schema.businesses.id, scope.businessId));
  const at = clock!.at;
  await writeSetting(scope, { key: REPAIR_INTAKE_STARTED_KEY, value: new Date(at).toISOString(), by });
}

/** When repairs began to be recorded at intake, or null while no work has been made since. */
export async function repairIntakeStartedAt(scope: BusinessScope): Promise<Date | null> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        eq(schema.settings.key, REPAIR_INTAKE_STARTED_KEY),
      ),
    );
  return typeof row?.value === 'string' ? new Date(row.value) : null;
}

/**
 * Records the repair for work verified to be at a let home: the caller has established it (a tenant's
 * report, a landlord's request through their own account, or a customer who named the home in chat).
 * Called where a job gets its home, so the record exists before any link can leave and a later
 * change of who holds the home does not decide it. An address that was only suggested is never
 * passed here, so work at a home they live in stays an ordinary quote (L6).
 */
export async function recordRepairAtIntake(scope: BusinessScope, jobId: string, by: Actor): Promise<void> {
  await markRepairIntakeStarted(scope, by);
  if (!(await atLetHome(scope, jobId))) return;
  const record = await openRepair(scope, jobId, by);
  // A job verified at another home than the one the record stands for (a correction to a second let
  // home) says so on the same record, so the new home counts and the old one no longer does.
  const [at] = await scope.tx
    .select({ propertyId: jobs.propertyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!at?.propertyId) return;
  const verified = await verifiedHomes(scope, record.id);
  if (!verified.length || verified[verified.length - 1] === at.propertyId) return;
  await appendEvent(scope, {
    type: 'repair.home_verified',
    actor: by,
    subjectId: record.id,
    payload: { propertyId: at.propertyId },
    idempotencyKey: `repair.home_verified:${record.id}:${verified.length}`,
    jobId,
  });
}

const verifiedHomes = verifiedRepairHomes;

/**
 * Whether a job is a repair the contract covers: one a tenant reported, or one that has its record
 * at a home. The record comes only from verified intake (`recordRepairAtIntake`), never from who
 * holds the home today, so work at a home someone lives in stays an ordinary quote and a repair
 * stays covered once its home has changed hands. A job from before records existed has neither, and
 * is told apart by the hold on unclear links (`linkNeedsReview`).
 */
export async function isRepairJob(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ tenant: jobs.tenantPartyId, record: repairs.id, propertyId: jobs.propertyId })
    .from(jobs)
    .leftJoin(repairs, and(eq(repairs.businessId, jobs.businessId), eq(repairs.jobId, jobs.id)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return false;
  if (job.tenant) return true;
  if (!job.record || !job.propertyId) return false;
  // The record belongs to the home it was last verified for: a job later placed at another address
  // (a correction, a new projection) is that address's work until it is verified there.
  const verified = await verifiedHomes(scope, job.record);
  return !verified.length || verified[verified.length - 1] === job.propertyId;
}

/** Whether a landlord's or tenant's job stands at a home they let: a tenant's report, or a landlord's home on their record. */
async function atLetHome(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({
      tenant: jobs.tenantPartyId,
      landlord: schema.landlords.partyId,
      property: properties.id,
      managing: properties.managingPartyId,
      owner: properties.ownerPartyId,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .leftJoin(
      schema.landlords,
      and(
        eq(schema.landlords.businessId, jobs.businessId),
        eq(schema.landlords.partyId, jobs.customerPartyId),
      ),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return (
    !!job &&
    !!(
      job.tenant ||
      (job.landlord &&
        (job.managing === job.landlord || (job.managing === null && job.owner === job.landlord)))
    )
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

export async function payerOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [job] = await scope.tx
    .select({ customer: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job?.customer ?? null;
}

/** Whether what a retained link does on a repair is allowed now. A job that is no repair is allowed. */
export function linkMayAct(scope: BusinessScope, jobId: string, action: RepairAction): Promise<boolean> {
  return linkMayActWith(scope, jobId, action, repairAuthority);
}

/**
 * `linkMayAct` for an effect about to leave: the holder's role rows and the home's row are share-locked
 * to the end of the transaction, so a revocation committing meanwhile waits for the effect or is seen.
 */
export function linkMayActForSend(
  scope: BusinessScope,
  jobId: string,
  action: RepairAction,
): Promise<boolean> {
  // The transfer (the repair's record) is held with the rows below, so a hand-off waits as a revocation does.
  return repairRecordOf(scope, jobId, 'share').then(() =>
    linkMayActWith(scope, jobId, action, repairAuthorityForSend),
  );
}

/**
 * A link no one has checked as a repair's, for a landlord-record customer with no tenant, made before
 * links were checked: at a home someone else holds, or at one that once had a landlord recorded and has
 * none now (its repair still standing at that home counts too). It could be a repair whose home changed
 * hands or an ordinary quote at another's home, and guessing either way is wrong, so it is held,
 * however often the quote is sent, until `reissueHeldLink` checks it on the desk's word and renews its
 * token. A repair record does not lift the hold, nor does the payer regaining the home once the hold is
 * recorded. The guess from the current home applies only while the job is at that home: a job that has
 * left it is outside the guess, but a hold already recorded as a `quote.link_held` event stays whichever
 * home the job is at, and only the desk's verification clears it.
 */
export async function linkNeedsReview(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({
      tenant: jobs.tenantPartyId,
      customer: jobs.customerPartyId,
      landlord: schema.landlords.partyId,
      property: properties.id,
      managing: properties.managingPartyId,
      owner: properties.ownerPartyId,
    })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .leftJoin(
      schema.landlords,
      and(
        eq(schema.landlords.businessId, jobs.businessId),
        eq(schema.landlords.partyId, jobs.customerPartyId),
      ),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const holder = job?.managing ?? job?.owner ?? null;
  // A record does not clear the hold: the desk opens one for an unresolved job to own its sign-off.
  // A home someone else holds is unclear, as is a held-once home with no holder now (below); a job
  // with no home, or at one nobody ever held, is an ordinary enquiry outside their portfolio.
  let unclear = !!job && !job.tenant && !!job.landlord && !!holder && holder !== job.customer;
  if (job && !unclear && !!job.property && !holder && !job.tenant && !!job.landlord) {
    // The job's current home has no holder now but may have lost its last one: an older job whose
    // home once had a landlord recorded, or whose repair still stands at this home, is that unresolved
    // case, not an enquiry. A job with no home, or one never held, stays ordinary.
    const [recorded] = await scope.tx
      .select({ id: schema.events.id })
      .from(jobs)
      .innerJoin(
        schema.events,
        and(eq(schema.events.businessId, jobs.businessId), eq(schema.events.subjectId, jobs.propertyId)),
      )
      .where(
        and(
          eq(jobs.businessId, scope.businessId),
          eq(jobs.id, jobId),
          eq(schema.events.type, 'property.landlord_recorded'),
        ),
      )
      .limit(1);
    const [row] = await scope.tx
      .select({ id: schema.repairs.id })
      .from(schema.repairs)
      .where(and(eq(schema.repairs.businessId, scope.businessId), eq(schema.repairs.jobId, jobId)))
      .limit(1);
    // A repair row counts only while the job's current home is still the one it was opened for.
    const past = recorded ?? (row && (await isRepairJob(scope, jobId)) ? row : undefined);
    unclear = !!past;
  }
  // A hold the system has recorded outlives the guess: the payer holding the home again does not
  // revive the unchecked token, only the desk's check and renewal does.
  if (!job) return false;
  const [unchecked] = await scope.tx
    .select({ id: schema.quoteLinks.id })
    .from(schema.quoteLinks)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteLinks.businessId),
        eq(schema.quotes.id, schema.quoteLinks.quoteId),
      ),
    )
    .where(
      and(
        eq(schema.quoteLinks.businessId, scope.businessId),
        eq(schema.quotes.jobId, jobId),
        sql`not exists (select 1 from events e where e.business_id = ${schema.quoteLinks.businessId} and e.subject_id = ${schema.quoteLinks.id} and e.type = 'quote.link_classified')`,
        unclear
          ? sql`true`
          : sql`exists (select 1 from events e where e.business_id = ${schema.quoteLinks.businessId} and e.subject_id = ${schema.quoteLinks.id} and e.type = 'quote.link_held')`,
      ),
    )
    .limit(1);
  return !!unchecked;
}

async function linkMayActWith(
  scope: BusinessScope,
  jobId: string,
  action: RepairAction,
  authority: typeof repairAuthority,
): Promise<boolean> {
  if (await linkNeedsReview(scope, jobId)) return false;
  if (!(await isRepairJob(scope, jobId))) return true;
  const record = await openRepair(scope, jobId, systemActor('repair_record'));
  // A desk-owned sign-off is no customer's to give. After a hand-off every live link was made for a
  // successor, so once the desk has taken the sign-off back none of them acts as the payer, who
  // holds a link again only when the desk hands the sign-off on and links are renewed.
  if (
    record.signOffOwner === 'desk' &&
    (action === 'sign_off' || (await handOffGeneration(scope, record.id)) > 0)
  )
    return false;
  // A link made for a successor grants the successor's sign-off and evidence only; approving,
  // changing or cancelling are the payer's, whom that link never acts as, whatever the payer's rights.
  if (record.signOffPartyId && action !== 'sign_off' && action !== 'see_evidence') return false;
  const actor = record.signOffPartyId ?? (await payerOf(scope, jobId));
  return !!actor && (await authority(scope, actor, jobId, action)).allowed;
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
  input: { jobId: string; recipientPartyId: string; by: Actor; generation?: number },
): Promise<RepairRecord> {
  await openRepair(scope, input.jobId, input.by);
  // Read under the hand-off's own lock, so the transfer compared below is the one this block changes.
  const record = (await repairRecordOf(scope, input.jobId, 'update'))!;
  // A failure of an earlier transfer's notice is no news of this one.
  if (input.generation !== undefined && input.generation !== (await handOffGeneration(scope, record.id)))
    return record;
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
 * The transfer in force for `partyId`: its generation while the sign-off is held by that person (the
 * one the desk handed it to, else the payer), null when the desk holds it or someone else does. The
 * record is locked exclusively, so a block made on the answer is made against the same transfer.
 */
export async function transferHeldBy(
  scope: BusinessScope,
  jobId: string,
  partyId: string,
): Promise<number | null> {
  const record = await repairRecordOf(scope, jobId, 'update');
  // A notice sent before repairs had records belongs to the payer's untransferred sign-off, generation 0.
  if (!record) return (await payerOf(scope, jobId)) === partyId ? 0 : null;
  if (record.signOffOwner !== 'payer') return null;
  if ((record.signOffPartyId ?? (await payerOf(scope, jobId))) !== partyId) return null;
  return handOffGeneration(scope, record.id);
}

/**
 * Whether the job's quote link, as it stands, is `partyId`'s to be sent or shown: false once the desk
 * has handed the sign-off to someone else, whose link it then is, and while the desk holds the
 * sign-off back from a successor. The record is share-locked, so the answer holds against a
 * hand-off until the transaction ends. A job with no repair record is nobody's to withhold.
 */
export async function linkIsFor(scope: BusinessScope, jobId: string, partyId: string): Promise<boolean> {
  const record = await repairRecordOf(scope, jobId, 'share');
  if (!record) return true;
  if (record.signOffPartyId && record.signOffPartyId !== partyId) return false;
  return !(record.signOffOwner === 'desk' && (await handOffGeneration(scope, record.id)) > 0);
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
 * The desk names the person who may now sign the repair off: whoever holds the home now, the job's
 * payer once their access is restored or a new manager. Never a desk operator. It is refused unless that person may sign off, read now.
 * The finished-work notice is queued to them once the work is finished, and the desk's card closes (unless `keepHold`), only here. The desk never
 * signs on anyone's behalf.
 */
export async function handOffSignOff(
  scope: BusinessScope,
  input: {
    jobId: string;
    toPartyId: string;
    by: Actor;
    at?: Date;
    keepHold?: boolean;
    /** The card the desk pressed: only that row is closed, never a later one raised under the job's key. */
    exceptionId?: string;
  },
): Promise<void> {
  // The repair's record first, before the checks and the link rotation that follows, the order every
  // other caller takes it in; a record that does not exist yet has nothing to lock.
  await repairRecordOf(scope, input.jobId, 'update');
  // The customer's side signs, never the desk: only whoever holds the home now, though the desk's own
  // role would pass `repairAuthority` for any repair.
  // The new holder's roles and the home are share-locked through the write, so a revocation or a change
  // of holder still in flight finishes first and a later one waits for this hand-off.
  const allowed = await repairAuthorityForSend(scope, input.toPartyId, input.jobId, 'sign_off');
  if ((await homeHolderOf(scope, input.jobId)) !== input.toPartyId || !allowed.allowed)
    throw new SignOffHandOffRefusedError();
  // A job whose link is held cannot be told from an ordinary quote yet: its sign-off stays with the
  // desk until `reissueHeldLink` has checked it.
  if (await linkNeedsReview(scope, input.jobId)) throw new SignOffHandOffRefusedError();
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
  // The notice to the new holder is a fresh one; the earlier try was held back. Before the work is
  // finished there is nothing to tell them: the notice is queued when completion asks for it.
  const [stage] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  if (stage && ['verifying', 'done', 'closed'].includes(stage.stage))
    await enqueueJob(scope, {
      type: 'landlord.finished_notice',
      payload: { jobId: input.jobId },
      dedupeKey: `landlord.finished_notice:${input.jobId}:${generation}`,
    });
  // The caller sending a replacement link keeps the card open until that send is confirmed.
  if (!input.keepHold)
    await resolveException(scope, {
      key: signOffHoldKey(input.jobId),
      resolution: 'assigned',
      by: input.by,
      ...(input.exceptionId ? { id: input.exceptionId } : {}),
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
