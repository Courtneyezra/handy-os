/**
 * Who holds a job: the one writer of a job's lead, for customer picks (a paid job booked to the
 * handyman holding its day, claimed by one, or picked by the customer, `./picks`) and for Ben
 * placing a job by hand.
 *
 *   assignLead        make a handyman the job's lead, with everything that comes with it, and a team
 *                     day's partner its `specialist` with them
 *   releaseLead       let the lead (and a partner) go, and return contact to the desk when nothing else holds it
 *   bookPaidDay       book the day a paid claim holds in the diary of the handyman who gets it
 *   assignByOperator  Ben places a job with a handyman himself
 *
 * Every step is a row change and its event in one `withBusiness` transaction, with the queue work
 * that follows it queued in that same transaction, behind the job's row lock.
 */
import { randomUUID } from 'node:crypto';
import {
  exceptionKey,
  isUuid,
  partyActor,
  TREE_WORK_ACCREDITATION,
  type Actor,
  type DiarySlot,
  type JobStage,
} from '@handy-os/contracts';
import { jobContactPartyId, appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { resolveException, transitionJobStage } from '@handy-os/desk';
import {
  closeMaskedSession,
  ensureConversation,
  liveJobsOf,
  openJobMaskedSession,
  setConversationControl,
} from '@handy-os/comms';
import {
  can,
  loadPrincipal,
  noteAccessTenant,
  PermissionDeniedError,
  requireCapability,
  type Principal,
} from '@handy-os/identity';
import { agreePay, loadCheckout } from '@handy-os/money';
import { loadQuoteForJob, loadQuoteVersion, priceDraft } from '@handy-os/quoting';
import {
  confirmBooking,
  holdSlot,
  teamPartOf,
  jobNeeds,
  loadJobBooking,
  lockDiary,
  SlotUnavailableError,
  transferBooking,
  vettedHandymen,
  ukDay,
  type ExtraTask,
} from '@handy-os/scheduling';
import { and, desc, eq, isNull, inArray } from 'drizzle-orm';
import { flexibleThrough, pickableDays } from './flexible';
import { insideTenantWindow, openChosenTenantPicks } from './tenant-picks';
import { JobNotFoundError } from './matcher';
import { packerSettings } from './allocation';
import { toldWindowOf } from './day';
import { placeAccepts } from './places';

const { assignments, jobClaims, jobs } = schema;

export class JobAlreadyAssignedError extends Error {
  constructor(readonly jobId: string) {
    super(`job ${jobId} already has a handyman`);
    this.name = 'JobAlreadyAssignedError';
  }
}

export class JobNotOpenError extends Error {
  constructor(
    readonly jobId: string,
    readonly stage: string,
  ) {
    super(`job ${jobId} is ${stage}: it is not looking for a handyman`);
    this.name = 'JobNotOpenError';
  }
}

/** The job has no confirmed booking still ahead of it: there is no booked place to move. */
export class JobNotBookedError extends Error {
  constructor(readonly jobId: string) {
    super(`job ${jobId} has no booking that can still be moved`);
    this.name = 'JobNotBookedError';
  }
}

export interface LockedJob {
  id: string;
  scopeVersion: number;
  stage: JobStage;
  closedAt: Date | null;
  customerPartyId: string;
}

const OVER: readonly JobStage[] = ['done', 'closed', 'cancelled'];
/** Whether a job is still live: not closed, and not done, closed or cancelled. */
export const isJobOpen = (job: { stage: JobStage; closedAt: Date | null }) =>
  job.closedAt === null && !OVER.includes(job.stage);

/**
 * Whether a job moves to `scheduled` when a day is booked for its handyman. One given back after its
 * work began stays `in_progress`, which the stage machine never leaves for `scheduled`: the handyman
 * taking it taps on my way and arrived afresh (`dropClaim`).
 */
export const stillToSchedule = (stage: JobStage) => stage !== 'scheduled' && stage !== 'in_progress';

/** Take the job's row lock: the one every change to who holds it queues behind. */
export async function lockJobRow(scope: BusinessScope, jobId: string): Promise<LockedJob> {
  if (!isUuid(jobId)) throw new JobNotFoundError(jobId);
  const [job] = await scope.tx
    .select({
      id: jobs.id,
      scopeVersion: jobs.scopeVersion,
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      customerPartyId: jobs.customerPartyId,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  if (!job) throw new JobNotFoundError(jobId);
  return job;
}

/** The job's live lead, or null. */
export async function liveLead(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [lead] = await scope.tx
    .select({ contractorPartyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return lead?.contractorPartyId ?? null;
}

/** The jobs among these that a handyman holds as lead. */
export async function liveLeads(scope: BusinessScope, jobIds: readonly string[]): Promise<Set<string>> {
  if (!jobIds.length) return new Set();
  const rows = await scope.tx
    .select({ jobId: assignments.jobId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, [...jobIds]),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return new Set(rows.map((row) => row.jobId));
}

export interface AssignLeadOptions {
  /** Tell the customer his first name now (ruling 276). False where the caller tells her his name another way (the booking's confirmation or its own notice). */
  tellCustomer?: boolean;
  /** Send him the notice that someone else placed him. False when a fuller notice goes instead. */
  tellHandyman?: boolean;
  /** The checkout the customer paid, when the job is placed on what it bought: his pay is agreed on it, not on a quote that has changed since. */
  paidCheckoutId?: string;
}

/**
 * Make a handyman the job's lead. The caller holds the job's lock and has checked the job is his to
 * take. Ben's unassigned card closes; a booking the customer already has passes to him as it stands;
 * the customer's conversation and the job's masked number pass to him (PRD requirement 18); he is
 * told when someone else placed him; the customer hears his name unless told not to yet.
 */
export async function assignLead(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; by: Actor },
  now: Date,
  options: AssignLeadOptions = {},
): Promise<string> {
  const assignmentId = randomUUID();
  // Close Ben's unassigned row before the assignment event, so the assignment is the last word.
  await resolveException(scope, {
    key: exceptionKey.unassigned(input.jobId),
    resolution: 'assigned',
    by: input.by,
    at: now,
  });
  await scope.tx.insert(assignments).values({
    id: assignmentId,
    businessId: scope.businessId,
    jobId: input.jobId,
    contractorPartyId: input.contractorPartyId,
    offerId: null,
    role: 'lead',
    assignedAt: now,
  });
  await appendEvent(scope, {
    type: 'assignment.made',
    actor: input.by,
    subjectId: assignmentId,
    payload: { jobId: input.jobId, contractorPartyId: input.contractorPartyId, role: 'lead' },
    idempotencyKey: `assignment.made:${assignmentId}`,
    occurredAt: now,
    jobId: input.jobId,
    partyId: input.contractorPartyId,
  });
  // Before the lead's pay, which then covers the lead's own lines and not the partner's.
  await placeTeamPartner(scope, input, now, options.paidCheckoutId);
  // The pay he takes the job at is written with the assignment, worked out fresh from the approved
  // version; a job with no approved version yet gets its row when one is approved.
  await agreePay(scope, {
    assignmentId,
    jobId: input.jobId,
    contractorPartyId: input.contractorPartyId,
    basis: 'assigned',
    by: input.by,
    at: now,
    ...(options.paidCheckoutId ? { checkoutId: options.paidCheckoutId } : {}),
  });
  // A job the customer has already booked comes with its place: the same day, now in his diary.
  const booked = await loadJobBooking(scope, input.jobId);
  if (booked?.status === 'confirmed' && booked.contractorPartyId !== input.contractorPartyId)
    await transferBooking(
      scope,
      { bookingId: booked.id, toContractorPartyId: input.contractorPartyId, by: input.by },
      now,
    );
  const [customer] = await scope.tx
    .select({ partyId: jobContactPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)));
  const conversation = await ensureConversation(scope, customer!.partyId, input.by);
  // Ben's explicit takeover survives placement. Otherwise both directions transfer in this transaction.
  if (conversation.control !== 'human')
    await setConversationControl(scope, {
      conversationId: conversation.conversationId,
      control: 'handyman',
      by: input.by,
      at: now,
      jobId: input.jobId,
    });
  await openJobMaskedSession(
    scope,
    { jobId: input.jobId, contractorPartyId: input.contractorPartyId, by: input.by },
    now,
  );
  // He took it himself (a claim): nothing to tell him. Placed by Ben or picked by the customer: told.
  if (options.tellHandyman !== false && input.by !== partyActor(input.contractorPartyId))
    await enqueueJob(
      scope,
      {
        type: 'handyman.notify',
        payload: {
          jobId: input.jobId,
          contractorPartyId: input.contractorPartyId,
          kind: 'job_change',
          subjectId: assignmentId,
        },
        dedupeKey: `handyman.job_change:${assignmentId}`,
      },
      now,
    );
  if (options.tellCustomer !== false)
    await enqueueJob(
      scope,
      {
        type: 'customer.handyman_assigned',
        payload: { assignmentId },
        dedupeKey: `customer.handyman_assigned:${assignmentId}`,
      },
      now,
    );
  return assignmentId;
}

/**
 * A team day's partner takes the job's second part with its lead (HAO-876): the job's `specialist`
 * assignment, and the pay they agree to for their own lines. Only while the part stands with this lead's
 * own booking on its day, as the partner's diary counts it (`heldTeamParts`): a lead placed on a job whose
 * part went with an earlier booking, or with another handyman, takes the job alone. The partner is not
 * told here, and takes neither the customer's conversation nor the job's masked number.
 */
async function placeTeamPartner(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; by: Actor },
  now: Date,
  paidCheckoutId?: string,
): Promise<void> {
  const booked = await loadJobBooking(scope, input.jobId);
  if (booked?.contractorPartyId !== input.contractorPartyId) return;
  const part = await teamPartOf(scope, booked.id);
  if (part?.leadPartyId !== input.contractorPartyId || part.day !== booked.firstDay) return;
  const assignmentId = randomUUID();
  await scope.tx.insert(assignments).values({
    id: assignmentId,
    businessId: scope.businessId,
    jobId: input.jobId,
    contractorPartyId: part.partnerPartyId,
    offerId: null,
    role: 'specialist',
    assignedAt: now,
  });
  await appendEvent(scope, {
    type: 'assignment.made',
    actor: input.by,
    subjectId: assignmentId,
    payload: { jobId: input.jobId, contractorPartyId: part.partnerPartyId, role: 'specialist' },
    idempotencyKey: `assignment.made:${assignmentId}`,
    occurredAt: now,
    jobId: input.jobId,
    partyId: part.partnerPartyId,
  });
  await agreePay(scope, {
    assignmentId,
    jobId: input.jobId,
    contractorPartyId: part.partnerPartyId,
    basis: 'assigned',
    by: input.by,
    at: now,
    ...(paidCheckoutId ? { checkoutId: paidCheckoutId } : {}),
  });
}

/**
 * Release a lead and return contact to the desk unless another live job or Ben still holds it. A team
 * day's partner goes with the lead: their part stands only with the lead's booking. Caller holds the job lock.
 */
export async function releaseLead(
  scope: BusinessScope,
  jobId: string,
  by: Actor,
  now: Date,
  reason: 'declined' | 'reassigned' | 'moved' | 'claim_dropped' | 'job_cancelled',
): Promise<string[]> {
  const released = await scope.tx
    .update(assignments)
    .set({ releasedAt: now, releasedReason: reason })
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .returning({ id: assignments.id, contractorPartyId: assignments.contractorPartyId });
  const partners = await scope.tx
    .update(assignments)
    .set({ releasedAt: now, releasedReason: reason })
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'specialist'),
        isNull(assignments.releasedAt),
      ),
    )
    .returning({ id: assignments.id, contractorPartyId: assignments.contractorPartyId });
  for (const lead of [...released, ...partners])
    await appendEvent(scope, {
      type: 'assignment.released',
      actor: by,
      subjectId: lead.id,
      payload: {},
      idempotencyKey: `assignment.released:${lead.id}`,
      jobId,
      occurredAt: now,
      partyId: lead.contractorPartyId,
    });
  // His masked number for the job stops relaying now.
  if (released.length) await closeMaskedSession(scope, { jobId, reason: 'released', by }, now);
  const [customer] = await scope.tx
    .select({ partyId: jobContactPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const conversation = await ensureConversation(scope, customer!.partyId, by);
  if (conversation.control === 'handyman' && !(await liveJobsOf(scope, customer!.partyId)).length)
    await setConversationControl(scope, {
      conversationId: conversation.conversationId,
      control: 'desk',
      by,
      at: now,
    });
  return released.map((lead) => lead.id);
}

/**
 * Book a paid claim's day for the handyman taking the job: a booking the job already has passes to
 * him as it stands; otherwise the claim's day, held for the job in whichever diary, moves to his and
 * is confirmed with what she chose at checkout, as a booking she paid for with him named is: a task
 * for each line she kept, none for a line she declined (PRD requirement 20), a task for the welcome
 * gift or the offer's gift she took, and her request to start early. `SlotUnavailableError` when
 * the day is past or his diary cannot take it: the caller lets it
 * undo the transaction, so the held day stays where it was.
 */
export async function bookPaidDay(
  scope: BusinessScope,
  input: {
    claim: Pick<
      typeof jobClaims.$inferSelect,
      'jobId' | 'day' | 'slot' | 'minutes' | 'earlyStartRequest' | 'checkoutId'
    >;
    contractorPartyId: string;
    by: Actor;
  },
  now: Date,
): Promise<string> {
  const { claim, contractorPartyId, by } = input;
  const { jobId, day, slot, minutes } = claim;
  const standing = await loadJobBooking(scope, jobId);
  if (standing?.status === 'confirmed') {
    // A paid place passes only to a handyman the placer's exact fit accepts, inside the window sold; as built it is not asked.
    const packer = await packerSettings(scope);
    if (
      packer &&
      !(await placeAccepts(
        scope,
        jobId,
        contractorPartyId,
        {
          onDay: standing.firstDay,
          minutes: standing.minutes,
          slot: standing.slot === 'am' || standing.slot === 'pm' ? standing.slot : undefined,
          accept: standing.slot,
          told: await toldWindowOf(scope, jobId),
        },
        now,
        packer,
      ))
    )
      throw new SlotUnavailableError(standing.firstDay, standing.slot);
    await transferBooking(scope, { bookingId: standing.id, toContractorPartyId: contractorPartyId, by }, now);
    return standing.id;
  }
  if (day < ukDay(now)) throw new SlotUnavailableError(day, slot);
  // The same request the claim's held day was given, or `holdSlot` would not keep that day as it is:
  // a team day's lead holds their own lines' minutes, not the claim's whole job.
  const team =
    standing?.status === 'held' && standing.contractorPartyId === contractorPartyId
      ? await teamPartOf(scope, standing.id)
      : null;
  const held = await holdSlot(
    scope,
    {
      jobId,
      contractorPartyId,
      day,
      slot: team ? standing!.slot : slot,
      minutes: team ? standing!.minutes : minutes,
      by,
      ...(standing?.contractorPartyId === contractorPartyId ? { soldDays: standing.days } : {}),
      ...(claim.earlyStartRequest ? { earlyStartRequest: claim.earlyStartRequest } : {}),
    },
    now,
  );
  const confirmed = await confirmBooking(
    scope,
    { bookingId: held.bookingId, by, ...(await boughtWith(scope, claim.checkoutId)) },
    now,
  );
  if (!confirmed.booked) throw new SlotUnavailableError(day, slot);
  return held.bookingId;
}

/** The task a booked gift is for the handyman: the one place its title is made. */
export const giftTask = (gift: { label: string; minutes: number }): ExtraTask => ({
  key: 'welcome_gift',
  title: `Welcome gift: ${gift.label}`,
  minutes: gift.minutes,
});

/**
 * What a checkout paid for besides the days: the lines of the quote she declined, which get no task, and
 * the welcome gift or the offer's gift she took, which is work for the handyman too. Nothing for a claim
 * no checkout paid.
 */
async function boughtWith(
  scope: BusinessScope,
  checkoutId: string | null,
): Promise<{ declinedLineKeys: string[]; extraTasks: ExtraTask[] }> {
  const paid = checkoutId ? await loadCheckout(scope, checkoutId) : null;
  const version = paid ? await loadQuoteVersion(scope, paid.quoteVersionId) : null;
  return {
    declinedLineKeys: (version?.lines ?? [])
      .filter((line) => line.status === 'declined')
      .map((line) => line.lineKey),
    extraTasks: paid?.welcomeGift ? [giftTask(paid.welcomeGift)] : [],
  };
}

/**
 * The day Ben's placing books a flexible job on: its held day where his diary takes it with notice
 * enough, else the best of his that does. A day he has closed is his own to open, so it is none.
 * `SlotUnavailableError` when he has none.
 */
async function placedDay(
  scope: BusinessScope,
  claim: Parameters<typeof pickableDays>[1] & { day: string; slot: DiarySlot },
  contractorPartyId: string,
  now: Date,
): Promise<{ day: string; slot: DiarySlot }> {
  await lockDiary(scope, contractorPartyId);
  // A day left to the tenant keeps the tenant's window: no day inside it is booked.
  const open = await pickableDays(scope, claim, contractorPartyId, now, false);
  const days: typeof open = [];
  for (const offered of open)
    if (!(await insideTenantWindow(scope, claim.jobId, offered.day, now))) days.push(offered);
  const choice = days.find((offered) => offered.day === claim.day) ?? days[0];
  if (!choice) throw new SlotUnavailableError(claim.day, claim.slot);
  return { day: choice.day, slot: choice.slot };
}

async function isNightVisitJob(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [visit] = await scope.tx
    .select({ id: schema.nightVisits.id })
    .from(schema.nightVisits)
    .where(
      and(eq(schema.nightVisits.businessId, scope.businessId), eq(schema.nightVisits.visitJobId, jobId)),
    );
  return !!visit;
}

/** Whether the job is tree work, which only Ben places and only with the tree team. */
export async function isTreeJob(scope: BusinessScope, jobId: string): Promise<boolean> {
  return (await jobNeeds(scope, jobId)).accreditations.includes(TREE_WORK_ACCREDITATION);
}

/**
 * Whether he may be placed on the job by Ben: any handyman for ordinary work; for tree work only one
 * vetted today (approved, insured) who holds the accreditation. The one check every operator placing
 * entry point asks, because they skip the matcher.
 */
export async function mayBePlacedOnTreeWork(
  scope: BusinessScope,
  jobId: string,
  contractorPartyId: string,
  now: Date,
): Promise<boolean> {
  if (!(await isTreeJob(scope, jobId))) return true;
  const vetted = (await vettedHandymen(scope, now)).find((who) => who.partyId === contractorPartyId);
  return !!vetted?.accreditations.includes(TREE_WORK_ACCREDITATION);
}

/**
 * The claim of the checkout that was paid, for a tree job that lost its day: nothing stands to claim and
 * nobody holds the job. A newer attempt's cancelled claim is never the one the customer paid for.
 */
async function lostDayClaim(scope: BusinessScope, jobId: string) {
  if (!(await isTreeJob(scope, jobId)) || (await loadJobBooking(scope, jobId))?.status === 'confirmed')
    return;
  const paid = await scope.tx
    .select({ id: schema.checkouts.id })
    .from(schema.checkouts)
    .where(
      and(
        eq(schema.checkouts.businessId, scope.businessId),
        eq(schema.checkouts.jobId, jobId),
        eq(schema.checkouts.status, 'paid'),
      ),
    );
  if (!paid.length) return;
  const [latest] = await scope.tx
    .select()
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, jobId),
        eq(jobClaims.status, 'cancelled'),
        inArray(
          jobClaims.checkoutId,
          paid.map(({ id }) => id),
        ),
      ),
    )
    .orderBy(desc(jobClaims.createdAt))
    .limit(1);
  return latest;
}

/** Ben places a job with a handyman himself: from his unassigned card, or any open job nobody holds. */
export async function assignByOperator(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; by: Principal },
  now: Date = new Date(),
): Promise<{ assignmentId: string }> {
  requireCapability(input.by, 'approvals.decide');
  if (input.by.businessId !== scope.businessId)
    throw new PermissionDeniedError(input.by.partyId, 'approvals.decide');
  const job = await lockJobRow(scope, input.jobId);
  if (!isJobOpen(job)) throw new JobNotOpenError(job.id, job.closedAt ? 'closed' : job.stage);
  if (await liveLead(scope, job.id)) throw new JobAlreadyAssignedError(job.id);
  // A night make-safe visit takes its handyman only through his own accept, which charges the
  // landlord's card first: placing one here would send him to a home nobody has paid for.
  if (await isNightVisitJob(scope, job.id))
    throw new TypeError('a night make-safe visit is taken by the handyman accepting it, not placed');
  const contractor = await loadPrincipal(scope, input.contractorPartyId);
  if (!contractor || !can(contractor, 'jobs.view_assigned'))
    throw new TypeError(`party ${input.contractorPartyId} is not a handyman of this business`);
  if (!(await mayBePlacedOnTreeWork(scope, job.id, contractor.partyId, now)))
    throw new TypeError(
      `party ${contractor.partyId} is not a vetted handyman holding the ${TREE_WORK_ACCREDITATION} accreditation`,
    );
  const by = partyActor(input.by.partyId);
  const [openClaim] = await scope.tx
    .select()
    .from(jobClaims)
    .where(
      and(
        eq(jobClaims.businessId, scope.businessId),
        eq(jobClaims.jobId, job.id),
        eq(jobClaims.status, 'open'),
      ),
    );
  // A paid tree job whose held day was lost has no claim left to take, but it is still paid for: Ben books the
  // team on a day of theirs from the terms it was sold on.
  const lostDay = openClaim ? undefined : await lostDayClaim(scope, job.id);
  const claim = openClaim ?? lostDay;
  // The tenant is the job's contact before the lead is placed, which sets up the customer's messaging.
  if (lostDay) await noteAccessTenant(scope, { jobId: job.id, by, at: now });
  // As a claim does: the customer hears his name once, from the booking's confirmation when this
  // placing books her day, otherwise from the notice for any handyman taking her job (ruling 276).
  const booksDay = !!claim && (await loadJobBooking(scope, job.id))?.status !== 'confirmed';
  const assignmentId = await assignLead(
    scope,
    { jobId: job.id, contractorPartyId: contractor.partyId, by },
    now,
    { tellCustomer: !booksDay },
  );
  // A paid job up on the Feed is his now: its day is booked for him, as a claim books it, and the
  // claim closes as claimed by him. A flexible job has no day she was told: it takes one of his.
  if (claim) {
    // A held day that has come inside the tenant's window is moved to the team's next open day outside it.
    const tooSoon = await insideTenantWindow(scope, job.id, claim.day, now);
    const through =
      claim.flexThrough ?? (lostDay || tooSoon ? await flexibleThrough(scope, job.id, now) : null);
    const picked = through
      ? await placedDay(scope, { ...claim, flexThrough: through }, contractor.partyId, now)
      : null;
    const bookingId = await bookPaidDay(
      scope,
      { claim: { ...claim, ...picked }, contractorPartyId: contractor.partyId, by },
      now,
    );
    await scope.tx
      .update(jobClaims)
      .set({
        status: 'claimed',
        contractorPartyId: contractor.partyId,
        claimedAt: now,
        bookingId,
        ...picked,
        ...(lostDay ? { closedAt: null, openedAt: lostDay.openedAt ?? now } : {}),
      })
      .where(and(eq(jobClaims.businessId, scope.businessId), eq(jobClaims.id, claim.id)));
    await appendEvent(scope, {
      type: 'job_claim.changed',
      actor: by,
      subjectId: claim.id,
      payload: { status: 'claimed', contractorPartyId: contractor.partyId, bookingId, barsUntil: null },
      idempotencyKey: `job_claim.changed:${claim.id}:claimed:placed:${now.toISOString()}`,
      occurredAt: now,
      jobId: job.id,
    });
    if (stillToSchedule(job.stage))
      await transitionJobStage(scope, {
        jobId: job.id,
        to: 'scheduled',
        by,
        evidence: `booking:${bookingId}`,
        at: now,
      });
  }
  // A draft held for Ben (a postcode nobody could place) goes to the customer now he has placed it:
  // Handy's price, approved by the system, as any other. Placing it is not passing its price, so one
  // under the contribution floor stays a draft for its economics card.
  const standing = (await loadQuoteForJob(scope, job.id))?.current;
  if (standing?.status === 'draft') await priceDraft(scope, job.id, standing.id, now);
  // A landlord who paid for their tenant to pick the day waited for the team to hold one: the link goes now.
  if (claim && (await isTreeJob(scope, job.id)))
    await openChosenTenantPicks(scope, { jobId: job.id, by }, now);
  return { assignmentId };
}
