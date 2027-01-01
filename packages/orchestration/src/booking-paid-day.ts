/**
 * Work for a paid job left with no day (rule B15), each for one lost day (`visitOf`):
 *
 *   booking.paid_day_ask       the booking skill's ask to pick a day
 *   booking.paid_day_fallback  the card a day after that ask
 *
 * Either, run or discarded, raises Ben's `paid_without_date` card for a job still waiting on that lost
 * day, and does nothing once the job has a day or has lost another. Nothing here sends a message.
 */
import type { QueueJobPayload } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { raisePaidWithoutDate } from '@handy-os/desk';
import { loadJobBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { BOOKING_AGENT_ACTOR, visitOf } from './booking-skill';
import { liveClaimOf, lockJob } from './picks';

type PaidDayWork = QueueJobPayload<'booking.paid_day_ask'>;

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
