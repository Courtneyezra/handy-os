/**
 * Work for a paid job left with no day (rule B15), each for one lost day (`visitOf`):
 *
 *   booking.paid_day_ask       the booking skill's ask to pick a day
 *   booking.paid_day_fallback  the card a day after that ask
 *
 * Either, run or discarded, raises Ben's `paid_without_date` card for a job still waiting on that lost
 * day, and does nothing once the job has a day or has lost another. Nothing here sends a message. An
 * ask queued for the lost day keeps her picker free (`paidDayAsked`, `./paid-day`).
 */
import type { QueueJobPayload } from '@handy-os/contracts';
import { queueSchema, schema, type BusinessScope } from '@handy-os/db';
import { raisePaidWithoutDate } from '@handy-os/desk';
import { loadJobBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { BOOKING_AGENT_ACTOR, visitOf } from './booking-skill';
import { liveClaimOf, lockJob } from './picks';

type PaidDayWork = QueueJobPayload<'booking.paid_day_ask'>;

/**
 * The key a lost day's first ask is queued under. A release rolled back to finds the ask by it, so a
 * later release keeps it for that first ask.
 */
export const paidDayAskKey = (jobId: string, visit: string) => `booking.paid_day_ask:${jobId}:${visit}`;

/**
 * Whether the booking skill has asked her to pick a day for the one her job lost: its ask queued,
 * whether it ran, waits or died. The ask tells her a day costs nothing more, and she may open her page
 * before it lands, so her picker stays free from then (B15). It is read from the queue row because a
 * release rolled back to knows the kind but not the later release's own record of the ask.
 */
export async function paidDayAsked(scope: BusinessScope, jobId: string): Promise<boolean> {
  const { queueJobs } = queueSchema;
  const visit = await visitOf(scope, jobId);
  const [row] = await scope.tx
    .select({ id: queueJobs.id })
    .from(queueJobs)
    .where(
      and(
        eq(queueJobs.businessId, scope.businessId),
        eq(queueJobs.dedupeKey, paidDayAskKey(jobId, visit)),
        eq(queueJobs.type, 'booking.paid_day_ask'),
      ),
    );
  return !!row;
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
