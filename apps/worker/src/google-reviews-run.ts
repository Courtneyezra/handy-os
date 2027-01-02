/**
 * The daily read of Google reviews on the queue (HAO-2130, part review-drafts). The clock is the queue row:
 * a `growth.reviews` job named for the UTC day it runs for, which puts the next day's on the queue before it
 * reads, so a read that fails past its attempts does not stop the days after it. With no caller (treg is
 * off, or not wired yet, or this is staging) the job ends as skipped.
 */
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';
import { runGoogleReviewsRead, type GoogleReviewsConfig } from '@handy-os/orchestration';
import type { ClaimGuard } from './claim';

const RUN_HOUR_UTC = 7;
const DAY_MS = 86_400_000;

/** The next 07:00 UTC after `now`, with the day it is for. */
export function nextReviewsRun(now: Date): { runOn: string; at: Date } {
  let at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), RUN_HOUR_UTC));
  if (at.getTime() <= now.getTime()) at = new Date(at.getTime() + DAY_MS);
  return { runOn: at.toISOString().slice(0, 10), at };
}

export const GOOGLE_REVIEWS_DEDUPE = (runOn: string) => `growth.reviews:${runOn}`;

export async function scheduleGoogleReviews(db: Database, business: { businessId: string }, now: Date) {
  return withBusiness(db, business, async (scope) => {
    const { runOn, at } = nextReviewsRun(now);
    const { enqueued } = await enqueueJob(
      scope,
      { type: 'growth.reviews', payload: { runOn }, dedupeKey: GOOGLE_REVIEWS_DEDUPE(runOn), runAt: at },
      now,
    );
    return { runOn, enqueued };
  });
}

export async function googleReviewsRun(
  db: Database,
  business: { businessId: string },
  config: GoogleReviewsConfig | null,
  now: Date,
  runOn: string,
  claim?: ClaimGuard,
) {
  const { runOn: next } = await scheduleGoogleReviews(db, business, now);
  if (!config) return { outcome: 'skipped' as const, next };
  const report = await runGoogleReviewsRead(db, business, {
    config,
    now,
    runOn,
    ...(claim ? { assertCurrent: (scope) => claim.assertCurrent(scope) } : {}),
  });
  return { ...report, next };
}
