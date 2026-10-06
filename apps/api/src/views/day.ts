/**
 * The suggested day and the dates a job could be booked, read for one business.
 *
 * A read only. Measuring a new drive is the matcher's job, when it offers the work; nothing here
 * writes a row.
 */
import type { SuggestedDatesView, SuggestedDayView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { can, type Principal } from '@handy-os/identity';
import { suggestedDates, suggestedDay } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';

const { jobs } = schema;

/** One handyman's suggested day. Empty when he has nothing packed; never a missing page. */
export function handymanDay(scope: BusinessScope, partyId: string, now: Date): Promise<SuggestedDayView> {
  return suggestedDay(scope, partyId, now);
}

/**
 * Dates for a job, best first. The desk may read any job in the business, and sees why each date is
 * where it is. A customer may read only their own, and is given the dates alone: nothing of the
 * handyman's pay or his other jobs. Anyone else is told there is no such job.
 */
export async function jobDates(
  scope: BusinessScope,
  principal: Principal,
  jobId: string,
  now: Date,
): Promise<SuggestedDatesView | null> {
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return null;
  const desk = can(principal, 'desk.view_all');
  if (!desk && job.customerPartyId !== principal.partyId) return null;
  const dates = await suggestedDates(scope, jobId, now);
  return { jobId, days: desk ? dates : dates.map(({ day }) => ({ day })) };
}
