/**
 * The agreed-pay backfill: a row for each live lead who has none. It runs straight from the worker's
 * start, never as a queue job: during a deploy the older worker is still claiming, and it marks a job
 * kind it does not know dead for good. It is idempotent, so it runs again once the older worker has
 * gone, which catches an assignment that build wrote after the first pass. A lead it still misses has
 * his row written at sign-off.
 */
import { withBusiness, type Database } from '@handy-os/db';
import { backfillAgreedPay } from '@handy-os/money';

/** The older worker finishes within a few minutes of a release (docs/deploy.md); the second pass follows it. */
export const AGREED_PAY_BACKFILL_SECOND_PASS_MS = 15 * 60 * 1000;

export async function runAgreedPayBackfill(db: Database, business: { businessId: string }, now: Date) {
  return withBusiness(db, business, (scope) => backfillAgreedPay(scope, now));
}

/** The first pass now, and the second after the overlap; `onError` is told of a pass that failed. */
export function startAgreedPayBackfill(
  db: Database,
  business: { businessId: string },
  onError: (error: unknown) => void,
): void {
  const pass = () => void runAgreedPayBackfill(db, business, new Date()).catch(onError);
  pass();
  setTimeout(pass, AGREED_PAY_BACKFILL_SECOND_PASS_MS).unref();
}
