/**
 * The home visits' clock: every home on a paid landlord plan has a visit waiting, a later one is given its day as
 * it falls due, and whoever is owed word of a booked day is texted.
 */
import type { GateDeps } from '@handy-os/comms';
import { systemActor } from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { bookDueHomeVisits, planHomeVisits, sendHomeVisitNotices } from '@handy-os/scheduling';

export async function runHomeVisitClock(
  db: Database,
  context: BusinessContext,
  deps: GateDeps,
): Promise<{ planned: number; booked: number; sent: number }> {
  const now = (deps.now ?? (() => new Date()))();
  const planned = await withBusiness(db, context, (scope) =>
    planHomeVisits(scope, systemActor('home_visit_planner'), now),
  );
  const booked = await withBusiness(db, context, (scope) => bookDueHomeVisits(scope, now));
  return { planned, booked, sent: await sendHomeVisitNotices(db, context, deps) };
}
