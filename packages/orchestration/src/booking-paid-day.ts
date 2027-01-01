/**
 * Work for a paid job left with no day (rule B15), each for one lost day (`visitOf`):
 *
 *   booking.paid_day_ask       the booking skill's ask to pick a day
 *   booking.paid_day_fallback  the card a day after that ask
 *
 * Either, run or discarded, raises Ben's `paid_without_date` card for a job still waiting on that lost
 * day, and does nothing once the job has a day or has lost another. Nothing here sends a message. An
 * ask that may have reached her, or still may, keeps her picker free (`paidDayAsked`, `./paid-day`).
 */
import { sendTurnsByKey, slotKeys } from '@handy-os/comms';
import { queueMaxAttempts, type QueueJobPayload, type TurnStatus } from '@handy-os/contracts';
import { queueSchema, schema, type BusinessScope } from '@handy-os/db';
import { raisePaidWithoutDate } from '@handy-os/desk';
import { loadJobBooking } from '@handy-os/scheduling';
import { and, eq, sql } from 'drizzle-orm';
import { BOOKING_AGENT_ACTOR, visitOf } from './booking-skill';
import { liveClaimOf, lockJob } from './picks';

type PaidDayWork = QueueJobPayload<'booking.paid_day_ask'>;

/**
 * The key a lost day's first ask is queued under, and the base of each keyed try the gate records of it.
 * A release rolled back to reads the tries by it, so a later release keeps it.
 */
export const paidDayAskKey = (jobId: string, visit: string) => `booking.paid_day_ask:${jobId}:${visit}`;

/** Keyed tries of the ask: each try of its job, then each of the job a late try hands it to. */
export const PAID_DAY_ASK_SLOTS = 2 * queueMaxAttempts('booking.paid_day_ask') - 1;

/**
 * Each try of this lost day's ask the gate has recorded. The ask is free text, which the gate refuses to
 * send as a text once her WhatsApp window shuts, so `sendJobAsk`'s `:sms` key never holds a turn of it.
 */
export async function paidDayAskTries(scope: BusinessScope, jobId: string, visit: string) {
  const keys = slotKeys(paidDayAskKey(jobId, visit), PAID_DAY_ASK_SLOTS);
  return [...(await sendTurnsByKey(scope, keys)).values()];
}

/** A try that may have reached her: the provider took it, or has not said. */
export const mayHaveGone = (send: { status: TurnStatus; deliveryId: string | null }) =>
  send.status !== 'failed' || send.deliveryId !== null;

/**
 * Whether the booking skill's ask to pick a day for the one her job lost may have reached her, or still
 * may: an ask for that day still waiting to run (not yet tried, due again after a failed try, or handed
 * to the next contact hours), or a try of it the provider took or has not answered. The ask tells her a
 * day costs nothing more, so her picker stays free from then (B15). An ask that ended with every try
 * refused, or with none, surely never went and leaves Ben's ordinary picker. It is read from the queue
 * and the gate's record because a release rolled back to knows the ask's kind and keys but not the
 * later release's own record of it.
 */
export async function paidDayAsked(scope: BusinessScope, jobId: string): Promise<boolean> {
  const { queueJobs } = queueSchema;
  const visit = await visitOf(scope, jobId);
  const [queued] = await scope.tx
    .select({ id: queueJobs.id })
    .from(queueJobs)
    .where(
      and(
        eq(queueJobs.businessId, scope.businessId),
        eq(queueJobs.type, 'booking.paid_day_ask'),
        eq(queueJobs.status, 'pending'),
        sql`${queueJobs.payload}->>'jobId' = ${jobId}`,
        sql`${queueJobs.payload}->>'visit' = ${visit}`,
      ),
    )
    .limit(1);
  return !!queued || (await paidDayAskTries(scope, jobId, visit)).some(mayHaveGone);
}

/** Paid and still without a day since it lost `visit`'s: accepted, not ended, no claim open, none booked. */
async function stillWaiting(scope: BusinessScope, jobId: string, visit: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ stage: schema.jobs.stage, closedAt: schema.jobs.closedAt })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!job || job.closedAt || job.stage !== 'accepted') return false;
  if (await liveClaimOf(scope, jobId)) return false;
  if ((await loadJobBooking(scope, jobId))?.status === 'confirmed') return false;
  return (await visitOf(scope, jobId)) === visit;
}

/** Ben's card for a job still waiting on the lost day `work` is for. Answers whether it went up. */
export async function paidDayAskDied(scope: BusinessScope, work: PaidDayWork, at: Date): Promise<boolean> {
  await lockJob(scope, work.jobId);
  if (!(await stillWaiting(scope, work.jobId, work.visit))) return false;
  await raisePaidWithoutDate(scope, { jobId: work.jobId, by: BOOKING_AGENT_ACTOR, at });
  return true;
}
