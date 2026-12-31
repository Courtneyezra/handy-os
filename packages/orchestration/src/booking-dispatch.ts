/**
 * THE BOOKING SKILL's two dispatch tools, which take the `paid_without_date` and `unassigned` cards
 * off Ben's pile. The skill acts first on each and raises the card only when its own step did not
 * work, as aftercare does for a complaint:
 *
 *   ask_paid_day     a paid job lost its day: one message to the customer with her quote page's day
 *                    picker (`booking.paid_day_ask`). While she has not picked one the job is
 *                    waiting for her day (`./paid-day`), card or no card. A day later
 *                    (`booking.paid_day_fallback`) a job still without one is Ben's card.
 *   offer_job_round  a paid job nobody claimed in 30 minutes: it goes back up on the Feed, so every
 *                    eligible handyman is alerted again (`putBackOnFeed`). The unclaimed alert queued
 *                    with that repost raises Ben's card if it is still unclaimed 30 minutes later.
 *
 * Each act is recorded as a decision with its reason. At never a tool stands down and the card goes
 * up at once. It prices nothing, promises no handyman and sends nothing outside the window.
 */
import { customerInputSequence, originOf, sendInSlots, slotKey, type GateDeps } from '@handy-os/comms';
import {
  greetingFirstName,
  quoteLinkPath,
  queueMaxAttempts,
  type QueueJobPayload,
} from '@handy-os/contracts';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { raisePaidWithoutDate } from '@handy-os/desk';
import { findQuoteLinkForJob } from '@handy-os/quoting';
import { loadJobBooking, sendJobAsk } from '@handy-os/scheduling';
import { isUuid } from '@handy-os/contracts';
import { and, eq } from 'drizzle-orm';
import {
  BOOKING_AGENT_ACTOR,
  bookingStanding,
  hasBookingDecision,
  paidDayFallbackAt,
  recordBookingDecision,
  visitOf,
} from './booking-skill';
import { alertUnclaimed, liveClaimOf, lockJob, putBackOnFeed } from './picks';

const { jobs, parties } = schema;

const SEND_SLOTS = 2 * queueMaxAttempts('booking.paid_day_ask') - 1;

/** A job paid and waiting for its customer's day: not ended, no day booked, no claim to be claimed. */
async function stillWithoutDay(scope: BusinessScope, jobId: string) {
  if (!isUuid(jobId)) return null;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt, partyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || job.closedAt || job.stage !== 'accepted') return null;
  if (await liveClaimOf(scope, jobId)) return null;
  if ((await loadJobBooking(scope, jobId))?.status === 'confirmed') return null;
  return job;
}

export const paidDayWords = (firstName: string, url: string): string =>
  `Hi ${firstName}, thanks for booking. The day you chose is no longer free, so please pick another day here, at no extra cost: ${url}`;

export type PaidDayAskOutcome = 'sent' | 'refused' | 'not_needed' | 'retry' | 'exhausted';

export async function runPaidDayAsk(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.paid_day_ask'>,
  deps: { gate: GateDeps | null; webBaseUrl?: string; now: Date },
): Promise<PaidDayAskOutcome> {
  const { now } = deps;
  const prepared = await withBusiness(db, context, async (scope) => {
    const job = await stillWithoutDay(scope, work.jobId);
    if (!job) return null;
    const standing = await bookingStanding(scope, 'ask_paid_day', work.jobId);
    const link = await findQuoteLinkForJob(scope, work.jobId);
    const origin = deps.webBaseUrl?.replace(/\/+$/, '') || (await originOf(scope));
    if (!standing || !link || !origin) {
      // Nothing to ask her with: Ben's card is the way forward.
      await raisePaidWithoutDate(scope, { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, at: now });
      return null;
    }
    const [customer] = await scope.tx
      .select({ name: parties.displayName, erasedAt: parties.erasedAt })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, job.partyId)));
    const first = (customer && !customer.erasedAt && greetingFirstName(customer.name)) || 'there';
    return {
      standing,
      visit: await visitOf(scope, work.jobId),
      message: {
        toPartyId: job.partyId,
        jobId: work.jobId,
        preparedThrough: await customerInputSequence(scope, job.partyId),
        body: paidDayWords(first, `${origin}${quoteLinkPath(link.token)}`),
      },
    };
  });
  if (!prepared) return 'not_needed';
  if (!deps.gate) throw new Error("the booking skill's transport is not configured");
  const { gate } = deps;
  const outcome = await sendInSlots(SEND_SLOTS, (slot) =>
    sendJobAsk(
      db,
      context,
      {
        ...prepared.message,
        idempotencyKey: slotKey(`booking.paid_day_ask:${work.jobId}:${prepared.visit}`, slot),
      },
      undefined,
      gate,
    ),
  );
  await withBusiness(db, context, async (scope) => {
    if (outcome === 'sent') {
      await recordBookingDecision(scope, {
        tool: 'ask_paid_day',
        jobId: work.jobId,
        standing: prepared.standing,
        rationale: 'the customer paid and her day is no longer free, so she is sent the day picker first',
        visit: prepared.visit,
        key: work.jobId,
        at: now,
      });
      await enqueueJob(
        scope,
        {
          type: 'booking.paid_day_fallback',
          payload: { jobId: work.jobId },
          dedupeKey: `booking.paid_day_fallback:${work.jobId}:${prepared.visit}`,
          runAt: paidDayFallbackAt(now),
        },
        now,
      );
    } else if (outcome === 'refused') {
      // The gate would not send it (an opt-out, a person on the thread): a person must find her a day.
      await raisePaidWithoutDate(scope, { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, at: now });
    }
  });
  return outcome;
}

export type PaidDayFallbackOutcome = 'raised' | 'not_needed';

/** A day after the ask: a job still without a day is Ben's card. */
export async function runPaidDayFallback(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'booking.paid_day_fallback'>,
  now: Date,
): Promise<PaidDayFallbackOutcome> {
  return withBusiness(db, context, async (scope) => {
    await lockJob(scope, work.jobId);
    if (!(await stillWithoutDay(scope, work.jobId))) return 'not_needed';
    await raisePaidWithoutDate(scope, { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, at: now });
    return 'raised';
  });
}

/**
 * A paid job still unclaimed 30 minutes after it went up. The first time, the skill puts it back up
 * on the Feed and alerts the handymen again; the alert queued with that repost is the second, and
 * the only one that raises Ben's `unassigned` card. A job the skill has already offered round, a tool
 * at never, or a job that cannot go back up, is Ben's at once. The card itself is `alertUnclaimed`'s.
 */
export async function alertUnclaimedOrOfferRound(
  scope: BusinessScope,
  claimId: string,
  now: Date,
): Promise<'offered' | 'alerted' | 'skipped'> {
  return alertUnclaimed(scope, claimId, now, async (claim) => {
    const standing = await bookingStanding(scope, 'offer_job_round', claim.jobId);
    const visit = await visitOf(scope, claim.jobId);
    if (!standing || (await hasBookingDecision(scope, claim.jobId, 'offer_job_round', visit))) {
      return false;
    }
    const again = await putBackOnFeed(
      scope,
      { jobId: claim.jobId, by: BOOKING_AGENT_ACTOR, raiseCard: false },
      now,
    );
    if (!again) return false;
    await recordBookingDecision(scope, {
      tool: 'offer_job_round',
      jobId: claim.jobId,
      standing,
      rationale:
        'nobody claimed the paid job in half an hour, so it goes back up and every handyman is alerted again',
      visit,
      key: claim.jobId,
      at: now,
      arguments: { claimId: again.claimId },
    });
    return true;
  });
}
