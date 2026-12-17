/**
 * The desk's vitals: the last closed week against the week before. Enquiries and quotes booked are
 * the founder's week counts (`weekStats`), so the two screens never disagree; paid in is summed from
 * the ledger.
 */
import type { DeskVitalsView, DeskVitalsWeek } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { paidInPence } from '@handy-os/money';
import { weekStats } from './founder';
import { lastClosedWeek, previousWeek, type DateWindow } from './london';

async function vitalsOf(scope: BusinessScope, window: DateWindow): Promise<DeskVitalsWeek> {
  const week = await weekStats(scope, window);
  return {
    from: week.from,
    to: week.to,
    enquiries: week.enquiries.count,
    quotesSent: week.quoteToBooking.denominator,
    quotesBooked: week.quoteToBooking.numerator,
    paidInPence: await paidInPence(scope, window),
  };
}

export async function deskVitals(scope: BusinessScope, now: Date): Promise<DeskVitalsView> {
  const week = lastClosedWeek(now);
  return { week: await vitalsOf(scope, week), previousWeek: await vitalsOf(scope, previousWeek(week)) };
}
