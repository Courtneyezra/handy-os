/**
 * THE BOOKING SKILL's two tools for a visit that cannot go ahead as booked, both started by the
 * handyman's own tap and both acting before Ben hears of it:
 *
 *   rebook_after_ill   (B19) he is too ill to work today's visit. He is released with no
 *                      penalty, the job goes back up on the Feed for another handyman the same day
 *                      (`booking.ill_run`), and the customer is told there is no charge. Two hours later
 *                      (`booking.ill_fallback`) a job nobody took has lost its day: her booking is
 *                      released and she is sent the day picker, free (`askPaidDayOrRaise`).
 *   offer_return_visit (B18) he is on site and the job needs another visit. The visit is closed, the job
 *                      waits for a day and its customer is sent her day picker with no extra charge
 *                      (`booking.return_visit_run`); the same handyman is booked on the day she picks.
 *                      A day later (`booking.return_visit_fallback`) a job still without one is Ben's
 *                      `paid_without_date` card.
 *
 * The tap changes the record at once and queues the skill's step. At never a tool stands down and the
 * job goes to Ben's card as it did before the skill. Neither tool prices, refunds or charges anything.
 */
import { customerInputSequence, originOf, sendInSlots, slotKey, type GateDeps } from '@handy-os/comms';
import {
  BOOKING_TIMING,
  greetingFirstName,
  partyActor,
  queueMaxAttempts,
  quoteLinkPath,
  type Actor,
  type QueueJobPayload,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raisePaidWithoutDate, raiseUnassigned, transitionJobStage } from '@handy-os/desk';
import { findQuoteLinkForJob } from '@handy-os/quoting';
import {
  loadJobBooking,
  lockDiary,
  lockedBooking,
  releaseBooking as release,
  requestBookingMove,
  sendJobAsk,
  ukDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { releaseLead } from './assignments';
import {
  BOOKING_AGENT_ACTOR,
  askPaidDayOrRaise,
  bookingStanding,
  raiseBookingNoticeUnsent,
  recordBookingDecision,
  visitOf,
} from './booking-skill';
import {
  assignedJob,
  clearProgress,
  JobCommandError,
  lockJob as lockJobRow,
  requireBooked,
} from './job-progress';
import { leadOf, liveClaimOf, lockJob, putBackOnFeed, setClaim } from './picks';

const { parties } = schema;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const illWords = (firstName: string): string =>
  `Hi ${firstName}, your handyman is unwell and cannot come today. There is no charge: we are finding you someone else for today, and if nobody can come we will send you a link to pick another day.`;

export const returnVisitWords = (firstName: string, url: string): string =>
  `Hi ${firstName}, your handyman needs to come back to finish the job. There is no extra charge. Please pick the day for his return visit here: ${url}`;

/**
 * He is ill and cannot work the visit booked for today. He is released with no penalty (the same
 * release as the desk's move to another handyman); the skill's step is queued.
 */
export async function reportHandymanIll(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string },
  now: Date = new Date(),
): Promise<{ words: string }> {
  return withBusiness(db, context, async (scope) => {
    await lockJobRow(scope, input.jobId);
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    requireBooked(job);
    // A visit he has set off for is a started job: handing it back is the Feed's drop, not an illness.
    if (job.stage !== 'scheduled' || job.progressStep) throw new JobCommandError('out_of_order');
    const standing = await loadJobBooking(scope, input.jobId);
    if (!standing || standing.status !== 'confirmed') throw new JobCommandError('not_booked');
    await lockDiary(scope, standing.contractorPartyId);
    const booking = await lockedBooking(scope, standing.id);
    if (booking.status !== 'confirmed' || booking.firstDay !== ukDay(now))
      throw new JobCommandError('not_booked');
    const by = partyActor(input.byPartyId);
    if (!booking.moveKind)
      await requestBookingMove(scope, { booking, kind: 'handyman', reason: 'handyman_notice', by }, now);
    for (const assignmentId of await releaseLead(scope, input.jobId, by, now, 'moved'))
      await appendEvent(scope, {
        type: 'assignment.pay_released',
        actor: by,
        subjectId: assignmentId,
        payload: { jobId: input.jobId, reason: 'handyman_notice', penaltyPence: 0 },
        idempotencyKey: `assignment.pay_released:${assignmentId}`,
        occurredAt: now,
        jobId: input.jobId,
        partyId: booking.contractorPartyId,
      });
    await appendEvent(scope, {
      type: 'job.handyman_ill',
      actor: by,
      subjectId: input.jobId,
      payload: { day: booking.firstDay },
      idempotencyKey: `job.handyman_ill:${booking.id}`,
      occurredAt: now,
      jobId: input.jobId,
      partyId: booking.contractorPartyId,
    });
    await enqueueJob(
      scope,
      {
        type: 'booking.ill_run',
        payload: { jobId: input.jobId },
        dedupeKey: `booking.ill_run:${booking.id}`,
      },
      now,
    );
    return {
      words:
        'Get well soon. The job goes back up for another handyman and the customer is being looked after.',
    };
  });
}

/**
 * He is on site and the job needs another visit. This visit closes without his completing it and the
 * job waits for a day, kept with him as its lead so the day she picks is his own diary's.
 */
export async function requestReturnVisit(
  db: Database,
  context: BusinessContext,
  input: { jobId: string; byPartyId: string },
  now: Date = new Date(),
): Promise<{ words: string }> {
  return withBusiness(db, context, async (scope) => {
    await lockJobRow(scope, input.jobId);
    const job = await assignedJob(scope, input.byPartyId, input.jobId, 'jobs.report_progress');
    requireBooked(job);
    if (job.stage !== 'in_progress' || job.progressStep !== 'arrived')
      throw new JobCommandError('out_of_order');
    const standing = await loadJobBooking(scope, input.jobId);
    if (!standing || standing.status !== 'confirmed') throw new JobCommandError('not_booked');
    await lockDiary(scope, standing.contractorPartyId);
    const booking = await lockedBooking(scope, standing.id);
    const by = partyActor(input.byPartyId);
    await release(scope, booking, 'replaced', by, now);
    await endVisitClaim(scope, input.jobId, by, now);
    await clearProgress(
      scope,
      { jobId: input.jobId, step: job.progressStep, key: `return:${booking.id}`, by },
      now,
    );
    await transitionJobStage(scope, {
      jobId: input.jobId,
      to: 'accepted',
      by,
      evidence: `booking:${booking.id}`,
      at: now,
    });
    await appendEvent(scope, {
      type: 'job.return_visit_requested',
      actor: by,
      subjectId: input.jobId,
      payload: { bookingId: booking.id },
      idempotencyKey: `job.return_visit_requested:${booking.id}`,
      occurredAt: now,
      jobId: input.jobId,
      partyId: booking.contractorPartyId,
    });
    await enqueueJob(
      scope,
      {
        type: 'booking.return_visit_run',
        payload: { jobId: input.jobId },
        dedupeKey: `booking.return_visit_run:${booking.id}`,
      },
      now,
    );
    return { words: 'Noted. The customer is being sent a link to pick the day for your return visit.' };
  });
}

/**
 * The visit that has ended no longer holds the job's claim: a claim that stays live would keep the
 * customer from picking the day of the next visit. The lead stays his, so the next day is his diary's.
 */
async function endVisitClaim(scope: BusinessScope, jobId: string, by: Actor, now: Date): Promise<void> {
  const claim = await liveClaimOf(scope, jobId);
  if (claim?.status === 'claimed')
    await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, by, now);
}

interface Message {
  toPartyId: string;
  jobId: string;
  preparedThrough: number;
  body: string;
}

async function firstNameOf(scope: BusinessScope, partyId: string): Promise<string> {
  const [customer] = await scope.tx
    .select({ name: parties.displayName, erasedAt: parties.erasedAt })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  return (customer && !customer.erasedAt && greetingFirstName(customer.name)) || 'there';
}

type SendOutcome = Awaited<ReturnType<typeof sendInSlots>>;

async function sendWords(
  db: Database,
  context: BusinessContext,
  message: Message,
  key: string,
  slots: number,
  gate: GateDeps,
): Promise<SendOutcome> {
  return sendInSlots(slots, (slot) =>
    sendJobAsk(db, context, { ...message, idempotencyKey: slotKey(key, slot) }, undefined, gate),
  );
}

export type VisitRunOutcome = 'sent' | 'refused' | 'not_needed' | 'retry' | 'exhausted';

interface RunDeps {
  gate: GateDeps | null;
  webBaseUrl?: string;
  now: Date;
}

/** The job is scheduled, has no handyman and is not ended: the ill handyman's job, still to be covered. */
async function uncoveredScheduled(scope: BusinessScope, jobId: string) {
  const job = await lockJob(scope, jobId);
  if (!job || job.closedAt || job.stage !== 'scheduled') return null;
  if (await leadOf(scope, jobId)) return null;
  return job;
}

/**
 * Step one after he is ill: the job goes back up on the Feed and the customer is told there is no
 * charge. At never, or where the job cannot go back up, Ben has the card as before the skill.
 */
export async function runIllRebook(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.ill_run'>,
  deps: RunDeps,
): Promise<VisitRunOutcome> {
  const { now } = deps;
  const prepared = await withBusiness(db, context, async (scope) => {
    const job = await uncoveredScheduled(scope, work.jobId);
    if (!job) return null;
    const standing = await bookingStanding(scope, 'rebook_after_ill', work.jobId);
    const posted = await putBackOnFeed(
      scope,
      { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, raiseCard: !standing },
      now,
    );
    if (!posted && !standing) return null;
    if (!posted)
      await raiseUnassigned(scope, {
        jobId: work.jobId,
        reason: 'dropped_claim',
        by: BOOKING_AGENT_ACTOR,
        at: now,
      });
    if (!posted || !standing) return null;
    return {
      standing,
      visit: await visitOf(scope, work.jobId),
      claimId: posted.claimId,
      message: {
        toPartyId: job.customerPartyId,
        jobId: work.jobId,
        preparedThrough: await customerInputSequence(scope, job.customerPartyId),
        body: illWords(await firstNameOf(scope, job.customerPartyId)),
      },
    };
  });
  if (!prepared) return 'not_needed';
  if (!deps.gate) throw new Error("the booking skill's transport is not configured");
  const outcome = await sendWords(
    db,
    context,
    prepared.message,
    `booking.ill_run:${work.jobId}:${prepared.visit}`,
    2 * queueMaxAttempts('booking.ill_run') - 1,
    deps.gate,
  );
  await withBusiness(db, context, async (scope) => {
    // The job is back up whether or not she could be told: the decision and its fallback stand either way.
    await recordBookingDecision(scope, {
      tool: 'rebook_after_ill',
      jobId: work.jobId,
      standing: prepared.standing,
      rationale:
        'the handyman is ill on the day, so the job goes back up for another handyman and the customer is told there is no charge',
      visit: prepared.visit,
      key: work.jobId,
      at: now,
      arguments: { claimId: prepared.claimId },
    });
    if (outcome === 'refused')
      await raiseBookingNoticeUnsent(scope, {
        jobId: work.jobId,
        notice: 'booking.ill_run',
        refusal: 'booking_notice_refused',
        at: now,
      });
    await enqueueJob(
      scope,
      {
        type: 'booking.ill_fallback',
        payload: { jobId: work.jobId },
        dedupeKey: `booking.ill_fallback:${work.jobId}:${prepared.visit}`,
        runAt: new Date(now.getTime() + BOOKING_TIMING.illFallbackMinutes * MINUTE_MS),
      },
      now,
    );
  });
  return outcome;
}

export type IllFallbackOutcome = 'asked' | 'carded' | 'not_needed';

/**
 * Two hours after he was ill: a job nobody took has lost today's day. Its claim is closed and its
 * booking released, and the customer is sent the day picker, free. Ben's card follows only if she
 * picks no day (`ask_paid_day`).
 */
export async function runIllFallback(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.ill_fallback'>,
  now: Date,
): Promise<IllFallbackOutcome> {
  return withBusiness(db, context, async (scope) => {
    if (!(await uncoveredScheduled(scope, work.jobId))) return 'not_needed';
    const claim = await liveClaimOf(scope, work.jobId);
    if (claim?.status !== 'open') return 'not_needed';
    await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, BOOKING_AGENT_ACTOR, now);
    const booking = await loadJobBooking(scope, work.jobId);
    if (booking && booking.status === 'confirmed')
      await release(scope, booking, 'claim_dropped', BOOKING_AGENT_ACTOR, now);
    await transitionJobStage(scope, {
      jobId: work.jobId,
      to: 'accepted',
      by: BOOKING_AGENT_ACTOR,
      evidence: `job_claim:${claim.id}`,
      at: now,
    });
    return askPaidDayOrRaise(scope, { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, at: now });
  });
}

/** A job waiting for its return visit's day: accepted, no day booked, no claim. */
async function awaitingReturnDay(scope: BusinessScope, jobId: string) {
  const job = await lockJob(scope, jobId);
  if (!job || job.closedAt || job.stage !== 'accepted') return null;
  if (await liveClaimOf(scope, jobId)) return null;
  if ((await loadJobBooking(scope, jobId))?.status === 'confirmed') return null;
  return job;
}

/**
 * Sends the customer her day picker for the return visit. At never, or with nothing to send her
 * (no quote page, a gate that refused), Ben has the `paid_without_date` card instead.
 */
export async function runReturnVisitOffer(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.return_visit_run'>,
  deps: RunDeps,
): Promise<VisitRunOutcome> {
  const { now } = deps;
  const prepared = await withBusiness(db, context, async (scope) => {
    const job = await awaitingReturnDay(scope, work.jobId);
    if (!job) return null;
    const standing = await bookingStanding(scope, 'offer_return_visit', work.jobId);
    const link = await findQuoteLinkForJob(scope, work.jobId);
    const origin = deps.webBaseUrl?.replace(/\/+$/, '') || (await originOf(scope));
    if (!standing || !link || !origin) {
      await raisePaidWithoutDate(scope, { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, at: now });
      return null;
    }
    return {
      standing,
      visit: await visitOf(scope, work.jobId),
      message: {
        toPartyId: job.customerPartyId,
        jobId: work.jobId,
        preparedThrough: await customerInputSequence(scope, job.customerPartyId),
        body: returnVisitWords(
          await firstNameOf(scope, job.customerPartyId),
          `${origin}${quoteLinkPath(link.token)}`,
        ),
      },
    };
  });
  if (!prepared) return 'not_needed';
  if (!deps.gate) throw new Error("the booking skill's transport is not configured");
  const outcome = await sendWords(
    db,
    context,
    prepared.message,
    `booking.return_visit_run:${work.jobId}:${prepared.visit}`,
    2 * queueMaxAttempts('booking.return_visit_run') - 1,
    deps.gate,
  );
  await withBusiness(db, context, async (scope) => {
    if (outcome === 'sent') {
      await recordBookingDecision(scope, {
        tool: 'offer_return_visit',
        jobId: work.jobId,
        standing: prepared.standing,
        rationale:
          'the handyman needs a return visit, so the customer is sent her day picker with no extra charge',
        visit: prepared.visit,
        key: work.jobId,
        at: now,
      });
      await enqueueJob(
        scope,
        {
          type: 'booking.return_visit_fallback',
          payload: { jobId: work.jobId },
          dedupeKey: `booking.return_visit_fallback:${work.jobId}:${prepared.visit}`,
          runAt: new Date(now.getTime() + BOOKING_TIMING.returnVisitFallbackHours * HOUR_MS),
        },
        now,
      );
    } else if (outcome === 'refused') {
      await raisePaidWithoutDate(scope, { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, at: now });
    }
  });
  return outcome;
}

export type ReturnFallbackOutcome = 'raised' | 'not_needed';

/** A day after the offer: a return visit still without a day is Ben's card. */
export async function runReturnVisitFallback(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.return_visit_fallback'>,
  now: Date,
): Promise<ReturnFallbackOutcome> {
  return withBusiness(db, context, async (scope) => {
    if (!(await awaitingReturnDay(scope, work.jobId))) return 'not_needed';
    await raisePaidWithoutDate(scope, { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, at: now });
    return 'raised';
  });
}
