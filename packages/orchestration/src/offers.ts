/**
 * The offer chain: a job is put to one handyman at a time, best match first. He accepts, declines,
 * or the clock runs out; a decline or no answer puts it to the next; when there is nobody left, or
 * the third offer has run out of time unanswered (PRD requirement 15), it goes
 * to the operator.
 *
 *   startOfferChain   match the job and make the first offer (or go straight to the operator)
 *   respondToOffer    the handyman's own answer: accepting makes him the job's lead
 *   expireOffer       the clock ran out (the queue calls this when the offer's time comes)
 *   assignByOperator  the operator places a job by hand once the chain has stopped
 *   retryOfferChain   the morning after it went to the operator, ask again who did not answer
 *   releaseHeldOffer  he saved working days: send the offer held for them, or move the chain on
 *   lapseOfferHold    a job waited its limit on days nobody opened: move the chain on
 *   moveJobToAnotherHandyman  the desk passes a booked job to another handyman, the same day
 *
 * Every step is a row change and its event in one `withBusiness` transaction, with the queue work
 * that follows it (the notice to send, the clock to run) queued in that same transaction. Each step
 * takes the job's row lock first, so two steps on one job run one after the other, and the database
 * itself refuses a second open offer on a job (`offers_open_key`).
 *
 * THE CLOCK. An offer lasts the business's `matching.offer_timeout_minutes` (thirty by default) counted inside
 * `DEFAULT_OFFER_CLOCK`; out of hours the count waits for the next opening (08:00). An acceptance
 * that arrives once the time is up is refused, even before the clock has been applied, so the job
 * still goes to the next handyman.
 *
 * DECLINING COSTS NOTHING. A decline is recorded on that offer and read by nothing but this job's
 * own chain, which does not put the same job to him twice. The matcher never sees it, nor the reason
 * he may give for it.
 *
 * NOT ANSWERING IS NOT DECLINING. Within one round (since the job was last with the operator) nobody
 * is asked twice. Once it has gone to the operator, a handyman whose offer ran out unanswered may be
 * asked again: when Ben offers it round again, and once by itself at the next morning's opening
 * (`offer.retry`). With two or three handymen, the man who was up a ladder is otherwise never asked
 * again. A handyman who declined is not asked again for that job.
 *
 * HELD FOR HIS DAYS (the founder's ruling of 16 Nov 2026). A handyman who fits a job but has opened
 * no working days is still chosen, after everyone with a free day. The offer row is made and NOT
 * sent (`awaitingDays`): no offer notice, no answer clock, nothing in his app. He is told once to
 * open his working days, and Ben's queue shows the job as waiting for them, watched rather than his
 * to decide. Then one of three things ends the hold:
 *
 *   releaseHeldOffer   he saved days (`offer.days_saved`, queued by the availability writers). A free
 *                      day that fits: the same row becomes the real offer, with its notice and its
 *                      clock starting then. Days that do not fit: the hold lapses and the chain moves on.
 *   lapseOfferHold     `matching.days_hold_minutes` (240) of working time on the offer clock passed
 *                      (`offer.hold_lapse`): the hold lapses and the chain moves on.
 *   the desk           Ben places the job by hand, or offers it round, and the hold lapses.
 *
 * A lapsed hold is not an answer: it never counts towards the three expiries and is not asked again
 * the next morning. A booked job, which keeps its day, is never held for anybody's days.
 *
 * A BOOKED JOB KEEPS ITS DAY. Once the customer has a confirmed booking the chain only asks a
 * handyman whose diary can take that place exactly as it stands, never the handyman who holds it,
 * and the offer is for the version the customer accepted: fixed pay, to accept or decline. Whoever
 * takes it is given the booking as it is (`transferBooking`): the same day and the same price.
 */
import { randomUUID } from 'node:crypto';
import {
  exceptionKey,
  isUuid,
  partyActor,
  systemActor,
  type Actor,
  type BookingMoveReason,
  type EscalationReason,
  type JobStage,
  type UnassignedReason,
} from '@handy-os/contracts';
import type { OfferDeclineReason } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { hasPendingQuoteInput, raiseUnassigned, resolveException } from '@handy-os/desk';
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
  PermissionDeniedError,
  requireCapability,
  type Principal,
} from '@handy-os/identity';
import {
  addWorkingMinutes,
  bookingFits,
  bookingStart,
  isWithinClock,
  loadJobBooking,
  lockDiary,
  lockedBooking,
  requestBookingMove,
  transferBooking,
  ukDay,
  ukParts,
  workingMillisBetween,
  OFFICE_HOURS,
  type BookingRow,
} from '@handy-os/scheduling';
import { loadCurrentQuoteVersions } from '@handy-os/quoting';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { routedDayMatch, ukWallToUtc } from './day';
import { compareTimeframeDays, JobNotFoundError, type JobMatcher, type MatchCandidate } from './matcher';
import { DEFAULT_OFFER_CLOCK, readDaysHoldMinutes, readOfferTimeoutMinutes } from './settings';

const { assignments, jobs, offers } = schema;

/** Where an open offer's clock stands at `now`: whether it is waiting for opening, and what working time is left. */
export interface OfferClockReading {
  paused: boolean;
  workingSecondsLeft: number;
  workingSecondsTotal: number;
}

export function offerClockAt(offer: { offeredAt: Date; expiresAt: Date }, now: Date): OfferClockReading {
  return {
    paused: !isWithinClock(now, DEFAULT_OFFER_CLOCK),
    workingSecondsLeft: Math.floor(workingMillisBetween(now, offer.expiresAt, DEFAULT_OFFER_CLOCK) / 1000),
    workingSecondsTotal: Math.floor(
      workingMillisBetween(offer.offeredAt, offer.expiresAt, DEFAULT_OFFER_CLOCK) / 1000,
    ),
  };
}

/** The chain moving on by itself: the next offer after a decline, the hand-over to the operator. */
const OFFER_CHAIN = systemActor('offer-chain');
/** The clock running out on an offer. */
const OFFER_CLOCK = systemActor('offer-clock');
/** Who asks again, the morning after a job went to the operator with offers that ran out unanswered. */
const OFFER_RETRY = systemActor('offer-retry');

export interface OfferChainOptions {
  /** How the next handyman is chosen. The suggested day, unless a caller wraps it. */
  match?: JobMatcher;
}

/** What the chain did when it was asked to move. */
export type ChainStep =
  | { outcome: 'offered'; offerId: string; contractorPartyId: string; rank: number; expiresAt: Date }
  /** Chosen, not sent: he has opened no working days. The job waits for his until `heldUntil`. */
  | { outcome: 'held'; offerId: string; contractorPartyId: string; rank: number; heldUntil: Date }
  | { outcome: 'escalated'; reason: EscalationReason }
  /** The job is closed or cancelled: nobody else is offered it. */
  | { outcome: 'stopped' };

export class OfferNotFoundError extends Error {
  constructor(readonly offerId: string) {
    super(`offer ${offerId} is not held by this business`);
    this.name = 'OfferNotFoundError';
  }
}

/** The offer has already been answered another way, or its time ran out and it moved on. */
export class OfferClosedError extends Error {
  constructor(
    readonly offerId: string,
    readonly response: string,
  ) {
    super(`offer ${offerId} is closed: it was ${response.replace('_', ' ')}`);
    this.name = 'OfferClosedError';
  }
}

/** The queue ran an offer's clock before its time. The queue tries again. */
export class OfferNotDueError extends Error {
  constructor(
    readonly offerId: string,
    readonly expiresAt: Date,
  ) {
    super(`offer ${offerId} runs until ${expiresAt.toISOString()}`);
    this.name = 'OfferNotDueError';
  }
}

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

/** The job is in front of a handyman now; the operator places it once the chain has stopped. */
export class OfferStillOpenError extends Error {
  constructor(
    readonly jobId: string,
    readonly offerId: string,
  ) {
    super(`job ${jobId} is on offer (${offerId}) and cannot be placed by hand until that is answered`);
    this.name = 'OfferStillOpenError';
  }
}

interface LockedJob {
  scopeVersion: number;
  id: string;
  stage: JobStage;
  closedAt: Date | null;
  escalatedToOperatorAt: Date | null;
}

const OVER: readonly JobStage[] = ['done', 'closed', 'cancelled'];
/** Whether a job is still live: not closed, and not done, closed or cancelled. */
export const isJobOpen = (job: { stage: JobStage; closedAt: Date | null }) =>
  job.closedAt === null && !OVER.includes(job.stage);

/** Take the job's row lock: the one every step of its chain queues behind. */
async function lockJob(scope: BusinessScope, jobId: string): Promise<LockedJob> {
  if (!isUuid(jobId)) throw new JobNotFoundError(jobId);
  const [job] = await scope.tx
    .select({
      id: jobs.id,
      scopeVersion: jobs.scopeVersion,
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      escalatedToOperatorAt: jobs.escalatedToOperatorAt,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('no key update');
  if (!job) throw new JobNotFoundError(jobId);
  return job;
}

async function liveLead(scope: BusinessScope, jobId: string): Promise<string | null> {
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

const offersOf = (scope: BusinessScope, jobId: string) =>
  scope.tx
    .select()
    .from(offers)
    .where(and(eq(offers.businessId, scope.businessId), eq(offers.jobId, jobId)));

type Offer = Awaited<ReturnType<typeof offersOf>>[number];

/** Where an open offer stands: in front of him, or held unsent for his days. */
const offered = (offer: Offer): ChainStep =>
  offer.awaitingDays
    ? {
        outcome: 'held',
        offerId: offer.id,
        contractorPartyId: offer.contractorPartyId,
        rank: offer.rank,
        heldUntil: offer.expiresAt,
      }
    : {
        outcome: 'offered',
        offerId: offer.id,
        contractorPartyId: offer.contractorPartyId,
        rank: offer.rank,
        expiresAt: offer.expiresAt,
      };

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/** Why this handyman, as kept on the offer: what the matcher decided on. */
const reasonsFor = (candidate: MatchCandidate) => ({
  skills: candidate.skills,
  distanceMiles: candidate.distanceMiles === null ? null : oneDecimal(candidate.distanceMiles),
  firstFreeDay: candidate.awaitingDays ? null : candidate.firstFreeDay,
  freeDays: candidate.freeDays,
  rating: candidate.rating ?? null,
  daysSinceLastJob:
    candidate.daysSinceLastJob === undefined || candidate.daysSinceLastJob === null
      ? null
      : oneDecimal(candidate.daysSinceLastJob),
  outsideRadiusMiles: candidate.outsideRadiusMiles ? oneDecimal(candidate.outsideRadiusMiles) : null,
  // Only when it is so: the job was placed at its district's centre, so the miles are approximate.
  ...(candidate.distanceFromDistrict ? { distanceFromDistrict: true } : {}),
});

/** The next opening of the offer clock after today's: tomorrow's 08:00, or today's when it is not yet 08:00. */
export function nextMorning(now: Date): Date {
  const today = ukDay(now);
  const opening = DEFAULT_OFFER_CLOCK.startHour * 60;
  const clock = ukParts(now);
  if (clock.hour * 60 + clock.minute < opening) return ukWallToUtc(today, opening);
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return ukWallToUtc(tomorrow, opening);
}

/**
 * Who this job is not put to now: everyone who declined it, and everyone asked in this round (since
 * it was last with the operator). A handyman whose offer ran out unanswered before that may be asked
 * again.
 */
function notAskedAgain(made: readonly Offer[], since: Date | null): string[] {
  // A hold that lapsed unsent is like an offer that ran out: he never said no.
  const unanswered = (offer: Offer) => offer.response === 'timed_out' || offer.response === 'lapsed';
  return made
    .filter((offer) => !unanswered(offer) || !since || offer.offeredAt.getTime() > since.getTime())
    .map((offer) => offer.contractorPartyId);
}

interface Advance {
  now: Date;
  /** Who is recorded as making the next offer or the hand-over. */
  by: Actor;
  /** The offer just answered, which the next one follows. */
  after?: Offer;
  match: JobMatcher;
  /**
   * The job has left a handyman's hands since it was last with the operator (the desk is moving a
   * booked job): a hand-over now is a new one, even with nobody offered it in between.
   */
  fresh?: boolean;
}

const UNASSIGNED_BY_REASON: Record<EscalationReason, UnassignedReason> = {
  chain_exhausted: 'offers_ran_out',
  no_match: 'nobody_to_offer',
  expiries_exhausted: 'offers_expired',
};

/** Hand the job to the operator: the row, its event, his notice and his queue, in the caller's transaction. */
async function escalate(
  scope: BusinessScope,
  job: LockedJob,
  step: Advance,
  reason: EscalationReason,
  made: readonly Offer[],
): Promise<ChainStep> {
  const { now } = step;
  // Already with the operator, and nobody has been offered it since: nothing has changed.
  const since = job.escalatedToOperatorAt;
  if (!step.fresh && since && !made.some((o) => o.offeredAt > since)) return { outcome: 'escalated', reason };
  // A hand-over with no offer since the last one has that one's count: the moment tells them apart.
  const round = step.fresh ? `${made.length}:${now.toISOString()}` : `${made.length}`;
  await scope.tx
    .update(jobs)
    .set({ escalatedToOperatorAt: now })
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, job.id)));
  await appendEvent(scope, {
    type: 'job.escalated_to_operator',
    actor: step.by,
    subjectId: job.id,
    payload: { reason },
    idempotencyKey: `job.escalated_to_operator:${job.id}:${round}`,
    occurredAt: now,
    jobId: job.id,
  });
  await enqueueJob(
    scope,
    {
      type: 'escalation.notify',
      payload: { jobId: job.id, reason },
      dedupeKey: `escalation.notify:${job.id}:${round}`,
    },
    now,
  );
  await raiseUnassigned(scope, { jobId: job.id, reason: UNASSIGNED_BY_REASON[reason], by: step.by, at: now });
  // Somebody in this round did not answer: ask them again at the next morning's opening, once a job.
  const unanswered = made.some(
    (o) => o.response === 'timed_out' && (!since || o.offeredAt.getTime() > since.getTime()),
  );
  if (unanswered)
    await enqueueJob(scope, {
      type: 'offer.retry',
      payload: { jobId: job.id, escalatedAt: now.toISOString() },
      dedupeKey: `offer.retry:${job.id}`,
      runAt: nextMorning(now),
    });
  return { outcome: 'escalated', reason };
}

/** The job's confirmed place in the diary, or null while the customer has not booked. */
async function confirmedBooking(scope: BusinessScope, jobId: string): Promise<BookingRow | null> {
  const booking = await loadJobBooking(scope, jobId);
  return booking?.status === 'confirmed' ? booking : null;
}

/**
 * Move the chain on: put the job to the best handyman it has not been put to, or hand it to the
 * operator when there is none. The caller holds the job's lock and has made sure nothing is open.
 */
async function advance(scope: BusinessScope, job: LockedJob, step: Advance): Promise<ChainStep> {
  const { now } = step;
  if (!isJobOpen(job)) return { outcome: 'stopped' };
  const priced = (await loadCurrentQuoteVersions(scope, [job.id])).get(job.id);
  if (!priced || priced.lines.length === 0) {
    // Nothing to offer now. A draft held back only by the customer's newer words is looked at again
    // once the desk has read them; a superseded scope gets a new draft, which starts its own chain.
    await recheckWaitingDraft(scope, job, now);
    return { outcome: 'stopped' };
  }
  const made = await offersOf(scope, job.id);
  // Three offers that ran out of time unanswered since it was last with Ben, and it goes to him
  // whoever else might fit (PRD requirement 15). Declines do not count: declining costs nothing.
  const since = job.escalatedToOperatorAt;
  const expiries = made.filter(
    (o) => o.response === 'timed_out' && (!since || o.offeredAt.getTime() > since.getTime()),
  ).length;
  if (expiries >= 3) return escalate(scope, job, step, 'expiries_exhausted', made);
  // A booked job keeps its day: only somebody whose diary can take the booked place, and never the
  // handyman who holds it now.
  const booked = await confirmedBooking(scope, job.id);
  const matched = await step.match(
    scope,
    {
      jobId: job.id,
      booking: booked ?? undefined,
      exclude: [...notAskedAgain(made, since), ...(booked ? [booked.contractorPartyId] : [])],
      // A booked job keeps its day, so nobody is held for days he has yet to open.
      includeAwaitingDays: !booked,
    },
    now,
  );
  // Somebody never asked comes before somebody asked again; each keeps the matcher's order. Anyone
  // with a free day comes before anyone waiting on his days, whoever was asked before.
  const asked = new Set(made.map((o) => o.contractorPartyId));
  const neverAskedFirst = [
    ...matched.filter((candidate) => !asked.has(candidate.contractorPartyId)),
    ...matched.filter((candidate) => asked.has(candidate.contractorPartyId)),
  ];
  const candidates = [
    ...neverAskedFirst.filter((candidate) => !candidate.awaitingDays),
    ...neverAskedFirst.filter((candidate) => candidate.awaitingDays),
  ];
  const [repeat] = await scope.tx
    .select({ scope: jobs.scope, customerTimeframe: jobs.customerTimeframe })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, job.id)));
  const sourceId = (repeat?.scope as { repeatJobId?: unknown } | null)?.repeatJobId;
  const [preferred] =
    typeof sourceId === 'string' && isUuid(sourceId)
      ? await scope.tx
          .select({ partyId: assignments.contractorPartyId })
          .from(assignments)
          .where(
            and(
              eq(assignments.businessId, scope.businessId),
              eq(assignments.jobId, sourceId),
              eq(assignments.role, 'lead'),
              isNull(assignments.releasedAt),
            ),
          )
      : [];
  // The normal matcher still decides vetting, skills, area and capacity. Preference never bypasses it,
  // and never puts a handyman with no days opened ahead of one who can take the job now.
  const favourite = candidates.find(
    (candidate) => candidate.contractorPartyId === preferred?.partyId && !candidate.awaitingDays,
  );
  const next =
    favourite &&
    candidates[0] &&
    compareTimeframeDays(
      repeat?.customerTimeframe ?? null,
      favourite.firstFreeDay,
      candidates[0].firstFreeDay,
    ) > 0
      ? candidates[0]
      : (favourite ?? candidates[0]);

  // Only an offer that was sent makes it "everyone was offered it": a hold nobody saw does not.
  if (!next)
    return escalate(
      scope,
      job,
      step,
      made.some((o) => !o.awaitingDays) ? 'chain_exhausted' : 'no_match',
      made,
    );

  const awaitingDays = !!next.awaitingDays;
  const offer = {
    id: randomUUID(),
    businessId: scope.businessId,
    jobId: job.id,
    contractorPartyId: next.contractorPartyId,
    rank: Math.max(0, ...made.map((o) => o.rank)) + 1,
    reasons: reasonsFor(next),
    offeredAt: now,
    // An offer's answer clock, or for a held one how long the job waits on his days.
    expiresAt: addWorkingMinutes(
      now,
      awaitingDays ? await readDaysHoldMinutes(scope) : await readOfferTimeoutMinutes(scope),
      DEFAULT_OFFER_CLOCK,
    ),
    awaitingDays,
  };
  await scope.tx.insert(offers).values(offer);
  if (step.after) {
    await scope.tx
      .update(offers)
      .set({ nextOfferId: offer.id })
      .where(and(eq(offers.businessId, scope.businessId), eq(offers.id, step.after.id)));
  }
  if (awaitingDays) return hold(scope, offer, step.by, now);
  await send(scope, offer, priced.id, step.by, now);
  return {
    outcome: 'offered',
    offerId: offer.id,
    contractorPartyId: offer.contractorPartyId,
    rank: offer.rank,
    expiresAt: offer.expiresAt,
  };
}

type OfferRow = Pick<Offer, 'id' | 'jobId' | 'contractorPartyId' | 'rank' | 'expiresAt'>;

/**
 * Hold a job for a handyman who has opened no working days: the row's event, the one notice asking
 * him to open them, the clock on the hold, and Ben's queue saying what the job is waiting for.
 * Nothing here offers him the job, and his answer clock has not started.
 */
async function hold(scope: BusinessScope, offer: OfferRow, by: Actor, now: Date): Promise<ChainStep> {
  await appendEvent(scope, {
    type: 'offer.held',
    actor: by,
    subjectId: offer.id,
    payload: { jobId: offer.jobId, contractorPartyId: offer.contractorPartyId, rank: offer.rank },
    idempotencyKey: `offer.held:${offer.id}`,
    occurredAt: now,
    jobId: offer.jobId,
    partyId: offer.contractorPartyId,
  });
  // Once for this job and this handyman, however often it comes to be held for him.
  await enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: offer.jobId,
        contractorPartyId: offer.contractorPartyId,
        kind: 'open_days',
        subjectId: offer.id,
      },
      dedupeKey: `handyman.open_days:${offer.jobId}:${offer.contractorPartyId}`,
    },
    now,
  );
  await enqueueJob(scope, {
    type: 'offer.hold_lapse',
    payload: { offerId: offer.id },
    dedupeKey: `offer.hold_lapse:${offer.id}`,
    runAt: offer.expiresAt,
  });
  await raiseUnassigned(scope, { jobId: offer.jobId, reason: 'awaiting_handyman_days', by, at: now });
  return {
    outcome: 'held',
    offerId: offer.id,
    contractorPartyId: offer.contractorPartyId,
    rank: offer.rank,
    heldUntil: offer.expiresAt,
  };
}

/** Put an offer in front of him: its event, his notice, its clock, and the job off Ben's list. */
async function send(
  scope: BusinessScope,
  offer: OfferRow,
  quoteVersionId: string,
  by: Actor,
  now: Date,
): Promise<void> {
  await appendEvent(scope, {
    type: 'offer.made',
    actor: by,
    subjectId: offer.id,
    payload: {
      jobId: offer.jobId,
      contractorPartyId: offer.contractorPartyId,
      rank: offer.rank,
      quoteVersionId,
    },
    idempotencyKey: `offer.made:${offer.id}`,
    occurredAt: now,
    jobId: offer.jobId,
    partyId: offer.contractorPartyId,
  });
  await enqueueJob(
    scope,
    { type: 'offer.notify', payload: { offerId: offer.id }, dedupeKey: `offer.notify:${offer.id}` },
    now,
  );
  await enqueueJob(scope, {
    type: 'offer.expire',
    payload: { offerId: offer.id },
    dedupeKey: `offer.expire:${offer.id}`,
    runAt: offer.expiresAt,
  });
  // A chain that was with Ben and is moving again leaves his list. Never raised: nothing to close.
  await resolveException(scope, {
    key: exceptionKey.unassigned(offer.jobId),
    resolution: 'cleared',
    by,
    at: now,
  });
}

/**
 * Start (or restart) the chain for a job: match it and put it to the best handyman it has not yet
 * been put to. Asked again while an offer is open, or held for a handyman's days, it answers with
 * that offer and changes nothing, so a caller that is retried does no harm.
 *
 * `pastHold` is the desk offering the job round: a job held for a handyman's days leaves him (the
 * hold lapses) and goes to the next, as it would when the hold ran out.
 */
export async function startOfferChain(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; pastHold?: boolean },
  now: Date = new Date(),
  options: OfferChainOptions = {},
): Promise<ChainStep> {
  const job = await lockJob(scope, input.jobId);
  if (!isJobOpen(job)) throw new JobNotOpenError(job.id, job.closedAt ? 'closed' : job.stage);
  if (await liveLead(scope, job.id)) throw new JobAlreadyAssignedError(job.id);
  const open = (await offersOf(scope, job.id)).find((o) => o.response === null);
  const match = options.match ?? routedDayMatch;
  if (open?.awaitingDays && input.pastHold) {
    await close(scope, open, 'lapsed', input.by, now);
    return advance(scope, job, { now, by: input.by, after: open, match });
  }
  if (open) return offered(open);
  return advance(scope, job, { now, by: input.by, match });
}

/** The shortest and longest wait before a draft held back by the customer's newer words is looked at again. */
const RECHECK_MIN_MS = 10 * 60_000;
const RECHECK_MAX_MS = 6 * 60 * 60_000;

/**
 * When a draft held back by the customer's newer words is looked at again: half its age, at least ten
 * minutes and at most six hours, on a ten-minute grid so two checks of the same draft fall together.
 */
export function draftRecheckAt(draftedAt: Date, now: Date): Date {
  const wait = Math.min(RECHECK_MAX_MS, Math.max(RECHECK_MIN_MS, (now.getTime() - draftedAt.getTime()) / 2));
  return new Date(Math.ceil((now.getTime() + wait) / RECHECK_MIN_MS) * RECHECK_MIN_MS);
}

/**
 * The customer wrote after the draft and the desk has not yet read it (or Ben holds it): the draft
 * cannot go to a handyman now, and nothing else starts its chain once the words are dealt with. Ask
 * `offer.start` again later, for the same draft. A draft overtaken by then (a new scope, a lead,
 * the job closed) is let go by `startDraftOfferChain` itself.
 */
async function recheckDraftLater(
  scope: BusinessScope,
  draft: { jobId: string; versionId: string; draftedAt: Date },
  now: Date,
): Promise<void> {
  const runAt = draftRecheckAt(draft.draftedAt, now);
  await enqueueJob(
    scope,
    {
      type: 'offer.start',
      payload: { jobId: draft.jobId, versionId: draft.versionId },
      dedupeKey: `offer.start:${draft.jobId}:${draft.versionId}:recheck:${runAt.toISOString()}`,
      runAt,
    },
    now,
  );
}

/**
 * The chain stopped with nothing priced to offer. When that is only because the customer's newer
 * words wait to be read against the job's current draft, look at the draft again later.
 */
async function recheckWaitingDraft(scope: BusinessScope, job: LockedJob, now: Date): Promise<void> {
  if (!isJobOpen(job)) return;
  const [draft] = await scope.tx
    .select({ id: schema.quoteVersions.id, createdAt: schema.quoteVersions.createdAt })
    .from(schema.quoteVersions)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteVersions.businessId),
        eq(schema.quotes.id, schema.quoteVersions.quoteId),
      ),
    )
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quotes.jobId, job.id),
        eq(schema.quoteVersions.scopeVersion, job.scopeVersion),
        inArray(schema.quoteVersions.status, ['draft', 'approved']),
      ),
    )
    .orderBy(desc(schema.quoteVersions.versionNo))
    .limit(1);
  if (draft && (await hasPendingQuoteInput(scope, job.id, draft.id)))
    await recheckDraftLater(scope, { jobId: job.id, versionId: draft.id, draftedAt: draft.createdAt }, now);
}

/**
 * A new draft reached a job that went to Ben on an earlier round. It stays his to place; if his card
 * has since been closed with nobody placed and nobody being asked, it goes back on his list, for the
 * reason it last came to him.
 */
async function backOnBensList(scope: BusinessScope, job: LockedJob, now: Date): Promise<void> {
  if ((await offersOf(scope, job.id)).some((o) => o.response === null)) return;
  const [last] = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.subjectId, job.id),
        eq(schema.events.type, 'job.escalated_to_operator'),
      ),
    )
    .orderBy(desc(schema.events.seq))
    .limit(1);
  const reason = (last?.payload as { reason?: EscalationReason } | undefined)?.reason;
  // An open card is left as it stands: raising it again changes nothing.
  await raiseUnassigned(scope, {
    jobId: job.id,
    reason: reason ? UNASSIGNED_BY_REASON[reason] : 'nobody_to_offer',
    by: systemActor('quote-draft'),
    at: now,
  });
}

/**
 * Durable draft handoff. Stale drafts need nothing; a draft that reached a job already placed goes
 * to its lead for approval, so an accept that raced the draft still leaves him told.
 *
 * Nothing priced leaves here unseen. A draft the customer has written after, and the desk has not yet
 * read, is looked at again later (`recheckDraftLater`); a job already with Ben is put back on his list
 * when his card has been closed with nobody placed (`backOnBensList`).
 */
export async function startDraftOfferChain(
  scope: BusinessScope,
  input: { jobId: string; versionId: string },
  now: Date,
  options: OfferChainOptions = {},
): Promise<ChainStep | null> {
  const job = await lockJob(scope, input.jobId);
  if (!isJobOpen(job)) return null;
  const [draft] = await scope.tx
    .select({
      id: schema.quoteVersions.id,
      status: schema.quoteVersions.status,
      approvedBy: schema.quoteVersions.approvedBy,
      createdAt: schema.quoteVersions.createdAt,
    })
    .from(schema.quoteVersions)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteVersions.businessId),
        eq(schema.quotes.id, schema.quoteVersions.quoteId),
      ),
    )
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quoteVersions.id, input.versionId),
        inArray(schema.quoteVersions.status, ['draft', 'approved']),
        eq(schema.quoteVersions.scopeVersion, job.scopeVersion),
        eq(schema.quotes.jobId, input.jobId),
      ),
    );
  if (!draft || (draft.status === 'approved' && draft.approvedBy !== 'agent:sku-auto-send')) return null;
  if (await hasPendingQuoteInput(scope, input.jobId, input.versionId)) {
    await recheckDraftLater(scope, { jobId: job.id, versionId: draft.id, draftedAt: draft.createdAt }, now);
    return null;
  }
  const lead = await liveLead(scope, job.id);
  if (lead) {
    if (draft.status === 'approved') return null;
    await queueQuoteToApprove(scope, { jobId: job.id, contractorPartyId: lead, versionId: draft.id }, now);
    return null;
  }
  if (job.escalatedToOperatorAt) {
    await backOnBensList(scope, job, now);
    return null;
  }
  return startOfferChain(scope, { jobId: job.id, by: systemActor('quote-draft') }, now, options);
}

/** Find an offer, take its job's lock, and read the offer again under it. */
async function lockOffer(scope: BusinessScope, offerId: string): Promise<{ job: LockedJob; offer: Offer }> {
  if (!isUuid(offerId)) throw new OfferNotFoundError(offerId);
  const read = () =>
    scope.tx
      .select()
      .from(offers)
      .where(and(eq(offers.businessId, scope.businessId), eq(offers.id, offerId)));
  const [found] = await read();
  if (!found) throw new OfferNotFoundError(offerId);
  const job = await lockJob(scope, found.jobId);
  const [offer] = await read();
  return { job, offer: offer! };
}

async function close(
  scope: BusinessScope,
  offer: Offer,
  response: 'accepted' | 'declined' | 'timed_out' | 'lapsed',
  by: Actor,
  now: Date,
  declineReason?: OfferDeclineReason,
): Promise<void> {
  await scope.tx
    .update(offers)
    .set({ response, respondedAt: now })
    .where(and(eq(offers.businessId, scope.businessId), eq(offers.id, offer.id)));
  await appendEvent(scope, {
    type: 'offer.responded',
    actor: by,
    subjectId: offer.id,
    payload: { response, ...(response === 'declined' && declineReason ? { declineReason } : {}) },
    idempotencyKey:
      offer.response === 'accepted' ? `offer.responded:${offer.id}:withdrawn` : `offer.responded:${offer.id}`,
    occurredAt: now,
    jobId: offer.jobId,
    partyId: offer.contractorPartyId,
  });
}

async function assign(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; offerId: string | null; by: Actor },
  now: Date,
): Promise<string> {
  const assignmentId = randomUUID();
  // Close Ben's unassigned row before the assignment event, so the assignment is the last word.
  // A job that was never on his list has nothing to close.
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
    offerId: input.offerId,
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
  // A job the customer has already booked comes with its place: the same day, now in his diary.
  // Refused when his diary cannot take it there; the price and the deposit are not touched.
  const booked = await confirmedBooking(scope, input.jobId);
  if (booked && booked.contractorPartyId !== input.contractorPartyId)
    await transferBooking(
      scope,
      { bookingId: booked.id, toContractorPartyId: input.contractorPartyId, by: input.by },
      now,
    );
  const [customer] = await scope.tx
    .select({ partyId: jobs.customerPartyId })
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
  // From now the customer and he reach each other through the job's masked number (PRD requirement 18).
  await openJobMaskedSession(
    scope,
    { jobId: input.jobId, contractorPartyId: input.contractorPartyId, by: input.by },
    now,
  );
  await enqueueJob(scope, {
    type: 'assignment.review',
    payload: { assignmentId },
    dedupeKey: `assignment.review:${assignmentId}`,
    runAt: addWorkingMinutes(now, 120, OFFICE_HOURS),
  });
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
  // The customer hears who is taking the job, once for this assignment (ruling 276).
  await enqueueJob(
    scope,
    {
      type: 'customer.handyman_assigned',
      payload: { assignmentId },
      dedupeKey: `customer.handyman_assigned:${assignmentId}`,
    },
    now,
  );
  const drafts = await scope.tx
    .select({ id: schema.quoteVersions.id })
    .from(schema.quoteVersions)
    .innerJoin(
      schema.quotes,
      and(
        eq(schema.quotes.businessId, schema.quoteVersions.businessId),
        eq(schema.quotes.id, schema.quoteVersions.quoteId),
      ),
    )
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        eq(schema.quotes.jobId, input.jobId),
        eq(schema.quoteVersions.status, 'draft'),
      ),
    );
  for (const draft of drafts) {
    await queueQuoteToApprove(
      scope,
      { jobId: input.jobId, contractorPartyId: input.contractorPartyId, versionId: draft.id },
      now,
    );
  }
  return assignmentId;
}

const queueQuoteToApprove = (
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; versionId: string },
  now: Date,
) =>
  enqueueJob(
    scope,
    {
      type: 'handyman.notify',
      payload: {
        jobId: input.jobId,
        contractorPartyId: input.contractorPartyId,
        kind: 'quote_to_approve',
        subjectId: input.versionId,
      },
      dedupeKey: `handyman.quote_to_approve:${input.versionId}`,
    },
    now,
  );

/**
 * `changed` is false when this is the answer he had already given: nothing was written. `next` is
 * what the chain did after a decline; null on a decline that was already recorded.
 */
export type OfferAnswer =
  | { response: 'accepted'; changed: boolean; assignmentId: string }
  | { response: 'declined'; changed: boolean; next: ChainStep | null };

/**
 * A handyman answers an offer. Only the handyman it was made to may answer it. Accepting makes him
 * the job's lead; declining puts the job to the next handyman, and is held against him nowhere.
 */
export async function respondToOffer(
  scope: BusinessScope,
  input: {
    offerId: string;
    response: 'accepted' | 'declined';
    by: Principal;
    /** Why he declined, when he chose to say. Kept on the event; never read by matching. */
    declineReason?: OfferDeclineReason;
  },
  now: Date = new Date(),
  options: OfferChainOptions = {},
): Promise<OfferAnswer> {
  const { by, response } = input;
  if (response !== 'accepted' && response !== 'declined')
    throw new TypeError(`an offer is accepted or declined, not ${JSON.stringify(response)}`);
  requireCapability(by, 'offers.respond');
  const { job, offer } = await lockOffer(scope, input.offerId);
  // An offer made to somebody else is answered as if it did not exist: he is not told it does.
  if (by.businessId !== scope.businessId || offer.contractorPartyId !== by.partyId)
    throw new OfferNotFoundError(input.offerId);
  // An offer held for his days was never sent: there is nothing of his to answer.
  if (offer.awaitingDays) throw new OfferNotFoundError(input.offerId);

  if (offer.response !== null) {
    if (offer.response === 'accepted' && response === 'declined') {
      if (!['enquiry', 'scoping', 'quoted'].includes(job.stage) || !isJobOpen(job))
        throw new OfferClosedError(offer.id, offer.response);
      const [lead] = await scope.tx
        .select()
        .from(assignments)
        .where(
          and(
            eq(assignments.businessId, scope.businessId),
            eq(assignments.offerId, offer.id),
            isNull(assignments.releasedAt),
          ),
        );
      if (!lead) throw new OfferClosedError(offer.id, offer.response);
      await releaseLead(scope, job.id, partyActor(by.partyId), now, 'declined');
      await close(scope, offer, 'declined', partyActor(by.partyId), now, input.declineReason);
      const next = await advance(scope, job, {
        now,
        by: OFFER_CHAIN,
        after: offer,
        match: options.match ?? routedDayMatch,
      });
      return { response, changed: true, next };
    }
    if (offer.response !== response) throw new OfferClosedError(offer.id, offer.response);
    if (response === 'declined') return { response, changed: false, next: null };
    const [assignment] = await scope.tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(and(eq(assignments.businessId, scope.businessId), eq(assignments.offerId, offer.id)));
    return { response, changed: false, assignmentId: assignment!.id };
  }

  const himself = partyActor(by.partyId);
  if (response === 'accepted') {
    if (now.getTime() >= offer.expiresAt.getTime()) throw new OfferClosedError(offer.id, 'timed_out');
    if (!isJobOpen(job)) throw new JobNotOpenError(job.id, job.closedAt ? 'closed' : job.stage);
    const [made] = await scope.tx
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.subjectId, offer.id),
          eq(schema.events.type, 'offer.made'),
        ),
      );
    const versionId = (made?.payload as { quoteVersionId?: string } | undefined)?.quoteVersionId;
    const current = (await loadCurrentQuoteVersions(scope, [job.id])).get(job.id);
    if (!versionId || !current || current.id !== versionId)
      throw new OfferClosedError(offer.id, 'scope_changed');
    // A booked job is taken with its day. His diary has filled since it was offered: it is not his.
    const booked = await confirmedBooking(scope, job.id);
    if (
      booked &&
      booked.contractorPartyId !== by.partyId &&
      !(await bookingFits(scope, booked, by.partyId, now))
    )
      throw new OfferClosedError(offer.id, 'diary_full');
    await close(scope, offer, 'accepted', himself, now);
    const assignmentId = await assign(
      scope,
      { jobId: job.id, contractorPartyId: by.partyId, offerId: offer.id, by: himself },
      now,
    );
    return { response, changed: true, assignmentId };
  }
  await close(scope, offer, 'declined', himself, now, input.declineReason);
  const next = await advance(scope, job, {
    now,
    by: OFFER_CHAIN,
    after: offer,
    match: options.match ?? routedDayMatch,
  });
  return { response, changed: true, next };
}

/**
 * Apply an offer's clock: if he has not answered, the offer is timed out and the job goes to the
 * next handyman. `expired` is false when he answered first, and nothing is changed.
 */
export async function expireOffer(
  scope: BusinessScope,
  input: { offerId: string },
  now: Date = new Date(),
  options: OfferChainOptions = {},
): Promise<{ expired: boolean; next: ChainStep | null }> {
  const { job, offer } = await lockOffer(scope, input.offerId);
  // A held offer has no answer clock: its own limit is `lapseOfferHold`.
  if (offer.response !== null || offer.awaitingDays) return { expired: false, next: null };
  if (now.getTime() < offer.expiresAt.getTime()) throw new OfferNotDueError(offer.id, offer.expiresAt);
  await close(scope, offer, 'timed_out', OFFER_CLOCK, now);
  const next = await advance(scope, job, {
    now,
    by: OFFER_CLOCK,
    after: offer,
    match: options.match ?? routedDayMatch,
  });
  return { expired: true, next };
}

/**
 * A job held for a handyman's days has waited its limit: the hold lapses and the chain moves on, to
 * the next handyman or, with nobody else, to the operator as a job with nobody to offer it to.
 * `lapsed` is false when the offer was sent, or the hold ended another way, first: nothing changes.
 */
export async function lapseOfferHold(
  scope: BusinessScope,
  input: { offerId: string },
  now: Date = new Date(),
  options: OfferChainOptions = {},
): Promise<{ lapsed: boolean; next: ChainStep | null }> {
  const { job, offer } = await lockOffer(scope, input.offerId);
  if (offer.response !== null || !offer.awaitingDays) return { lapsed: false, next: null };
  if (now.getTime() < offer.expiresAt.getTime()) throw new OfferNotDueError(offer.id, offer.expiresAt);
  await close(scope, offer, 'lapsed', OFFER_CLOCK, now);
  const next = await advance(scope, job, {
    now,
    by: OFFER_CLOCK,
    after: offer,
    match: options.match ?? routedDayMatch,
  });
  return { lapsed: true, next };
}

/** The offers held, unsent, for this handyman's days. */
export async function heldOffersOf(scope: BusinessScope, contractorPartyId: string): Promise<string[]> {
  if (!isUuid(contractorPartyId)) return [];
  const rows = await scope.tx
    .select({ id: offers.id })
    .from(offers)
    .where(
      and(
        eq(offers.businessId, scope.businessId),
        eq(offers.contractorPartyId, contractorPartyId),
        eq(offers.awaitingDays, true),
        isNull(offers.response),
      ),
    )
    .orderBy(offers.offeredAt, offers.id);
  return rows.map((row) => row.id);
}

/**
 * He saved working days: put the job held for them through the chain again.
 *
 *   a free day that fits      the held row becomes the real offer: `offer.made`, his offer notice, and
 *                             the answer clock starting now. `offered`.
 *   days, none that fit       the hold lapses and the chain moves on, exactly as it does for a
 *                             handyman with no free day. The next step is returned.
 *   still no working days     (he saved a day off, or took a day back): the hold stands. `held`.
 *
 * Safe to run twice: an offer already sent or closed is answered as it stands (`stopped` when it is
 * no longer open) and nothing is written.
 */
export async function releaseHeldOffer(
  scope: BusinessScope,
  input: { offerId: string },
  now: Date = new Date(),
  options: OfferChainOptions = {},
): Promise<ChainStep> {
  const { job, offer } = await lockOffer(scope, input.offerId);
  if (offer.response !== null) return { outcome: 'stopped' };
  if (!offer.awaitingDays) return offered(offer);
  const match = options.match ?? routedDayMatch;
  const moveOn = async () => {
    await close(scope, offer, 'lapsed', OFFER_CHAIN, now);
    return advance(scope, job, { now, by: OFFER_CHAIN, after: offer, match });
  };
  const priced = (await loadCurrentQuoteVersions(scope, [job.id])).get(job.id);
  // The job is over, or has nothing priced to offer: the hold ends, and `advance` offers nobody.
  if (!isJobOpen(job) || !priced || priced.lines.length === 0) return moveOn();

  const others = (await offersOf(scope, job.id)).filter((o) => o.id !== offer.id);
  const matched = await match(
    scope,
    {
      jobId: job.id,
      exclude: notAskedAgain(others, job.escalatedToOperatorAt),
      includeAwaitingDays: true,
    },
    now,
  );
  const mine = matched.find((candidate) => candidate.contractorPartyId === offer.contractorPartyId);
  if (!mine) return moveOn();
  if (mine.awaitingDays) return offered(offer);

  const sent = {
    ...offer,
    reasons: reasonsFor(mine),
    offeredAt: now,
    expiresAt: addWorkingMinutes(now, await readOfferTimeoutMinutes(scope), DEFAULT_OFFER_CLOCK),
    awaitingDays: false,
  };
  await scope.tx
    .update(offers)
    .set({
      reasons: sent.reasons,
      offeredAt: sent.offeredAt,
      expiresAt: sent.expiresAt,
      awaitingDays: false,
    })
    .where(and(eq(offers.businessId, scope.businessId), eq(offers.id, offer.id)));
  await send(scope, sent, priced.id, OFFER_CHAIN, now);
  return offered(sent);
}

/**
 * The morning after a job went to the operator with offers that ran out unanswered: ask again. Only
 * while it is still with him exactly as it was (`escalatedAt`): a job Ben has placed, re-offered or
 * that has gone to him again since is left alone, as is one that is over or already being asked.
 */
export async function retryOfferChain(
  scope: BusinessScope,
  input: { jobId: string; escalatedAt: string },
  now: Date = new Date(),
  options: OfferChainOptions = {},
): Promise<ChainStep> {
  const job = await lockJob(scope, input.jobId);
  if (!isJobOpen(job)) return { outcome: 'stopped' };
  if (job.escalatedToOperatorAt?.getTime() !== Date.parse(input.escalatedAt)) return { outcome: 'stopped' };
  if (await liveLead(scope, job.id)) return { outcome: 'stopped' };
  const open = (await offersOf(scope, job.id)).find((o) => o.response === null);
  if (open) return offered(open);
  return advance(scope, job, { now, by: OFFER_RETRY, match: options.match ?? routedDayMatch });
}

/**
 * The operator places a job by hand: the way out of the exceptions list. It needs the capability to
 * decide what is held for a person, a job that is not in front of a handyman, and somebody who may
 * be offered work.
 */
export async function assignByOperator(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId: string; by: Principal },
  now: Date = new Date(),
): Promise<{ assignmentId: string }> {
  requireCapability(input.by, 'approvals.decide');
  if (input.by.businessId !== scope.businessId)
    throw new PermissionDeniedError(input.by.partyId, 'approvals.decide');
  const job = await lockJob(scope, input.jobId);
  if (!isJobOpen(job)) throw new JobNotOpenError(job.id, job.closedAt ? 'closed' : job.stage);
  if (await liveLead(scope, job.id)) throw new JobAlreadyAssignedError(job.id);
  const open = (await offersOf(scope, job.id)).find((o) => o.response === null);
  // In front of a handyman it waits for his answer. Held for a handyman's days, nobody has it yet.
  if (open && !open.awaitingDays) throw new OfferStillOpenError(job.id, open.id);
  const contractor = await loadPrincipal(scope, input.contractorPartyId);
  if (!contractor || !can(contractor, 'offers.respond'))
    throw new TypeError(`party ${input.contractorPartyId} is not a handyman of this business`);
  if (open) await close(scope, open, 'lapsed', partyActor(input.by.partyId), now);

  const assignmentId = await assign(
    scope,
    {
      jobId: job.id,
      contractorPartyId: contractor.partyId,
      offerId: null,
      by: partyActor(input.by.partyId),
    },
    now,
  );
  return { assignmentId };
}

/** Release a lead and return contact to the desk unless another live job or Ben still holds it. Caller holds the job lock. */
async function releaseLead(
  scope: BusinessScope,
  jobId: string,
  by: Actor,
  now: Date,
  reason: 'declined' | 'reassigned' | 'moved',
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
    .returning({ id: assignments.id });
  for (const lead of released) {
    await appendEvent(scope, {
      type: 'assignment.released',
      actor: by,
      subjectId: lead.id,
      payload: {},
      idempotencyKey: `assignment.released:${lead.id}`,
      jobId,
      occurredAt: now,
    });
    await resolveException(scope, {
      key: `held:assignment_review:${lead.id}`,
      resolution: 'cleared',
      by,
      at: now,
    });
  }
  // His masked number for the job stops relaying now.
  if (released.length) await closeMaskedSession(scope, { jobId, reason: 'released', by }, now);
  const [customer] = await scope.tx
    .select({ partyId: jobs.customerPartyId })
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
 * The desk moves a booked job to another handyman, the same day. The handyman who holds it is
 * released at once, and his pay for the job with him: no penalty, whether the business moved it or
 * he gave notice. The job then goes round the others through the chain as it stands, for the version
 * the customer accepted, and falls to the operator's queue when nobody can be asked. The booking,
 * its day, its price and its deposit are not touched here; the place passes to whoever takes it.
 *
 * Asked again while it is with the operator, it is offered round again. Refused while it is in
 * front of a handyman, and for a job with no confirmed booking still ahead of it.
 */
export async function moveJobToAnotherHandyman(
  scope: BusinessScope,
  input: { jobId: string; reason: BookingMoveReason; by: Principal },
  now: Date = new Date(),
  options: OfferChainOptions = {},
): Promise<ChainStep> {
  requireCapability(input.by, 'approvals.decide');
  if (input.by.businessId !== scope.businessId)
    throw new PermissionDeniedError(input.by.partyId, 'approvals.decide');
  const job = await lockJob(scope, input.jobId);
  if (!isJobOpen(job) || job.stage !== 'scheduled') throw new JobNotBookedError(job.id);
  const standing = await confirmedBooking(scope, job.id);
  if (!standing) throw new JobNotBookedError(job.id);
  await lockDiary(scope, standing.contractorPartyId);
  const booking = await lockedBooking(scope, standing.id);
  if (booking.status !== 'confirmed' || (await bookingStart(scope, booking)) <= now)
    throw new JobNotBookedError(job.id);
  const open = (await offersOf(scope, job.id)).find((offer) => offer.response === null);
  if (open) throw new OfferStillOpenError(job.id, open.id);
  // The offer is for the version the customer accepted: with none, there is nothing to offer.
  const priced = (await loadCurrentQuoteVersions(scope, [job.id])).get(job.id);
  if (!priced || priced.lines.length === 0) throw new JobNotBookedError(job.id);

  const by = partyActor(input.by.partyId);
  await requestBookingMove(scope, { booking, kind: 'handyman', reason: input.reason, by }, now);
  for (const assignmentId of await releaseLead(scope, job.id, by, now, 'moved'))
    await appendEvent(scope, {
      type: 'assignment.pay_released',
      actor: by,
      subjectId: assignmentId,
      payload: { jobId: job.id, reason: input.reason, penaltyPence: 0 },
      idempotencyKey: `assignment.pay_released:${assignmentId}`,
      occurredAt: now,
      jobId: job.id,
      partyId: booking.contractorPartyId,
    });
  return advance(scope, job, { now, by, match: options.match ?? routedDayMatch, fresh: true });
}

/** Ben offers an unreviewed accepted job again, or places it with another handyman. */
export async function reassignAcceptedJob(
  scope: BusinessScope,
  input: { jobId: string; contractorPartyId?: string; by: Principal },
  now: Date = new Date(),
  options: OfferChainOptions = {},
): Promise<ChainStep | { assignmentId: string }> {
  requireCapability(input.by, 'approvals.decide');
  if (input.by.businessId !== scope.businessId)
    throw new PermissionDeniedError(input.by.partyId, 'approvals.decide');
  const job = await lockJob(scope, input.jobId);
  if (!isJobOpen(job) || !['enquiry', 'scoping', 'quoted'].includes(job.stage))
    throw new JobNotOpenError(job.id, job.stage);
  if (input.contractorPartyId) {
    const contractor = await loadPrincipal(scope, input.contractorPartyId);
    if (!contractor || !can(contractor, 'offers.respond'))
      throw new TypeError('the new lead must be a handyman of this business');
    if ((await liveLead(scope, job.id)) === input.contractorPartyId) {
      const [lead] = await scope.tx
        .select({ id: assignments.id })
        .from(assignments)
        .where(
          and(
            eq(assignments.businessId, scope.businessId),
            eq(assignments.jobId, job.id),
            eq(assignments.role, 'lead'),
            isNull(assignments.releasedAt),
          ),
        );
      return { assignmentId: lead!.id };
    }
  }
  const open = (await offersOf(scope, job.id)).find((offer) => offer.response === null);
  if (open) throw new OfferStillOpenError(job.id, open.id);
  const by = partyActor(input.by.partyId);
  await releaseLead(scope, job.id, by, now, 'reassigned');
  if (input.contractorPartyId)
    return assignByOperator(scope, { ...input, contractorPartyId: input.contractorPartyId }, now);
  return advance(scope, job, { now, by, match: options.match ?? routedDayMatch });
}

export interface UnassignedJob {
  jobId: string;
  /** When it last went to the operator. */
  escalatedAt: Date;
  /** How many handymen it was put to before it did. */
  offersMade: number;
}

/**
 * The jobs waiting on the operator: handed over by the chain, with no handyman since and nobody
 * being asked now. Oldest first. This is a read of the same rows the chain writes, not a list kept
 * beside them.
 */
export async function unassignedJobs(scope: BusinessScope): Promise<UnassignedJob[]> {
  const escalated = await scope.tx
    .select({ jobId: jobs.id, escalatedAt: jobs.escalatedToOperatorAt, stage: jobs.stage })
    .from(jobs)
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        isNotNull(jobs.escalatedToOperatorAt),
        isNull(jobs.closedAt),
      ),
    )
    .orderBy(jobs.escalatedToOperatorAt, jobs.id);
  const waiting = escalated.filter((job) => !OVER.includes(job.stage));
  if (!waiting.length) return [];
  const jobIds = waiting.map((job) => job.jobId);

  const made = await scope.tx
    .select({ jobId: offers.jobId, response: offers.response })
    .from(offers)
    .where(and(eq(offers.businessId, scope.businessId), inArray(offers.jobId, jobIds)));
  const leads = await scope.tx
    .select({ jobId: assignments.jobId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, jobIds),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const taken = new Set([
    ...leads.map((lead) => lead.jobId),
    ...made.filter((offer) => offer.response === null).map((offer) => offer.jobId),
  ]);
  return waiting
    .filter((job) => !taken.has(job.jobId))
    .map((job) => ({
      jobId: job.jobId,
      escalatedAt: job.escalatedAt!,
      offersMade: made.filter((offer) => offer.jobId === job.jobId).length,
    }));
}
