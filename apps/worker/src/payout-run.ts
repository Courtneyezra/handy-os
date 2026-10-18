/**
 * The weekly payout run on the queue. The clock is the queue row: a `payout.weekly_run` job named
 * for its run day, which, once run, enqueues the next week's. With no bank configured the run does
 * nothing and Ben records transfers by hand, as before; the clock still ticks on.
 *
 * This is the narrow seam for WP0's durable scheduled workflow: when that lands, the schedule
 * replaces the self-enqueue below and calls the same `runWeeklyPayouts`.
 */
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';
import {
  issueCisStatements,
  PAYOUT_RUN_ACTOR,
  nextRunOn,
  runAt,
  runWeekday,
  runWeeklyPayouts,
  ukDate,
  type PayoutProvider,
  type WeeklyRunReport,
} from '@handy-os/money';

export const WEEKLY_RUN_DEDUPE = (weekEndingOn: string) => `payout.weekly_run:${weekEndingOn}`;

/**
 * Make sure a run is on the clock. Called at worker start and after every run: the next run day
 * after today, under a dedupe key that is the day itself, so two workers starting together enqueue
 * one job between them.
 */
export async function scheduleWeeklyPayoutRun(
  db: Database,
  business: { businessId: string },
  now: Date,
): Promise<{ weekEndingOn: string; enqueued: boolean }> {
  return withBusiness(db, business, async (scope) => {
    const weekEndingOn = nextRunOn(ukDate(now), await runWeekday(scope));
    const { enqueued } = await enqueueJob(
      scope,
      {
        type: 'payout.weekly_run',
        payload: { weekEndingOn },
        dedupeKey: WEEKLY_RUN_DEDUPE(weekEndingOn),
        runAt: runAt(weekEndingOn),
      },
      now,
    );
    return { weekEndingOn, enqueued };
  });
}

export type WeeklyRunOutcome =
  { outcome: 'ran'; report: WeeklyRunReport; next: string } | { outcome: 'no_provider'; next: string };

/** The handler: run the week with the configured bank, then put next week on the clock. */
export async function weeklyPayoutRun(
  db: Database,
  business: { businessId: string },
  weekEndingOn: string,
  now: Date,
  provider: PayoutProvider | null,
): Promise<WeeklyRunOutcome> {
  if (!provider) {
    await withBusiness(db, business, (scope) =>
      issueCisStatements(scope, { asOf: ukDate(now), at: now, by: PAYOUT_RUN_ACTOR }),
    );
    const { weekEndingOn: next } = await scheduleWeeklyPayoutRun(db, business, now);
    return { outcome: 'no_provider', next };
  }
  const report = await runWeeklyPayouts(db, business, { weekEndingOn, now }, { provider });
  const { weekEndingOn: next } = await scheduleWeeklyPayoutRun(db, business, now);
  return { outcome: 'ran', report, next };
}
