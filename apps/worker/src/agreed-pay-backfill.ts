/**
 * The agreed-pay backfill: a row for each live lead who has none, and a new one for a lead whose job an
 * older build changed (a version approved, an option added, a checkout paid) without writing one. It
 * runs straight from the worker's start, never as a queue job: during a deploy the older worker is still
 * claiming, and it marks a job kind it does not know dead for good. It is idempotent, so it runs again
 * once the older worker has gone, which catches what that build wrote after the first pass. A lead it
 * still misses is brought up to date at sign-off.
 */
import { withBusiness, type Database } from '@handy-os/db';
import { backfillAgreedPay } from '@handy-os/money';

/** The older worker finishes within a few minutes of a release (docs/deploy.md); the second pass follows it. */
export const AGREED_PAY_BACKFILL_SECOND_PASS_MS = 15 * 60 * 1000;
/** A pass that failed is tried again after this, up to `MAX_ATTEMPTS` times. */
export const AGREED_PAY_BACKFILL_RETRY_MS = 60 * 1000;
const MAX_ATTEMPTS = 20;

export async function runAgreedPayBackfill(db: Database, business: { businessId: string }, now: Date) {
  return withBusiness(db, business, (scope) => backfillAgreedPay(scope, now));
}

export interface AgreedPayBackfillTimings {
  secondPassMs?: number;
  retryMs?: number;
}

/**
 * The first pass now, and the second after the overlap. A pass that fails is reported and tried again a
 * minute later, up to 20 attempts, so a database briefly unreachable at the worker's start does not leave
 * every lead to sign-off. A pass still failing after that is left to the other pass and to sign-off, which
 * brings its own job's row up to date. `onError` is told of each failure; the returned function stops the timers.
 */
export function startAgreedPayBackfill(
  db: Database,
  business: { businessId: string },
  onError: (error: unknown) => void,
  timings: AgreedPayBackfillTimings = {},
): () => void {
  const retryMs = timings.retryMs ?? AGREED_PAY_BACKFILL_RETRY_MS;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let stopped = false;
  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timer.unref();
    timers.add(timer);
  };
  const pass = (attempt: number) => {
    if (stopped) return;
    runAgreedPayBackfill(db, business, new Date()).catch((error: unknown) => {
      onError(error);
      if (attempt < MAX_ATTEMPTS) later(() => pass(attempt + 1), retryMs);
    });
  };
  pass(1);
  later(() => pass(1), timings.secondPassMs ?? AGREED_PAY_BACKFILL_SECOND_PASS_MS);
  return () => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
  };
}
