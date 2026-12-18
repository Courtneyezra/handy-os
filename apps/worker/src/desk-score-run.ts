/**
 * The nightly count of the desk's real chats (HAO-952 part 2). The clock is the queue row: a
 * `desk_score.nightly` job named for the UTC day it counts, which puts the next night's on the queue
 * before it reads. A night that fails past its attempts leaves that day without a row; the next night
 * counts its own day.
 */
import { drawChatMarks, dayBefore, recordDeskScore } from '@handy-os/orchestration';
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';

const RUN_HOUR_UTC = 2;
const DAY_MS = 86_400_000;

/** The next 02:00 UTC after `now`, with the day it will count (the day before it). */
export function nextScoreRun(now: Date): { day: string; at: Date } {
  let at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), RUN_HOUR_UTC));
  if (at.getTime() <= now.getTime()) at = new Date(at.getTime() + DAY_MS);
  return { day: dayBefore(at), at };
}

export const DESK_SCORE_DEDUPE = (day: string) => `desk_score.nightly:${day}`;

export async function scheduleDeskScore(db: Database, business: { businessId: string }, now: Date) {
  return withBusiness(db, business, async (scope) => {
    const { day, at } = nextScoreRun(now);
    const { enqueued } = await enqueueJob(
      scope,
      { type: 'desk_score.nightly', payload: { day }, dedupeKey: DESK_SCORE_DEDUPE(day), runAt: at },
      now,
    );
    return { day, enqueued };
  });
}

/** The handler: put the next night on the clock, then count this one and draw the month's chats once. */
export async function nightlyDeskScore(
  db: Database,
  business: { businessId: string },
  now: Date,
  day: string,
) {
  const { day: next } = await scheduleDeskScore(db, business, now);
  const wrote = await withBusiness(db, business, (scope) => recordDeskScore(scope, day, now));
  const drawn = await withBusiness(db, business, (scope) => drawChatMarks(scope, now));
  return { day, wrote, drawn, next };
}
