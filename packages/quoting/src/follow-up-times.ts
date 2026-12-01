/**
 * When a follow-up to a quote link may go (the founder's cadence, 30 Nov 2026): two in our own words
 * inside WhatsApp's 24 hours, then a reminder by an approved template on day 3. Pure UK wall-clock
 * arithmetic; the worker reads the facts and applies the skips (apps/worker/src/quote-follow-up.ts).
 */
import { SOCIABLE_HOURS } from '@handy-os/desk';
import { addDays, ukDay, ukInstant, ukParts } from '@handy-os/scheduling';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The first follow-up's wait after the quote, or the desk's latest answer (ruling 281). */
export const FIRST_FOLLOW_UP_AFTER_MS = 2 * HOUR_MS;
/** How long the first follow-up leaves a customer after their last step on the quote page. */
export const AFTER_PAGE_STEP_MS = HOUR_MS;
/** The least time between the two free-text follow-ups. */
export const BETWEEN_FOLLOW_UPS_MS = 4 * HOUR_MS;
/** A free-text follow-up goes only while WhatsApp's window has at least this long left. */
export const FOLLOW_UP_WINDOW_MARGIN_MS = 30 * MINUTE_MS;
/** The one wait for a customer who is busy with us when a follow-up falls due. */
export const FOLLOW_UP_DEFERRAL_MS = 30 * MINUTE_MS;
export const RECENT_PAGE_STEP_MS = 30 * MINUTE_MS;
export const RECENT_MESSAGE_FROM_US_MS = HOUR_MS;
/** A follow-up this far past its time is dropped: after an outage its words are out of date. */
export const FOLLOW_UP_LATE_LIMIT_MS = 12 * HOUR_MS;
/** Room a follow-up brought forward keeps before the window or the day closes, for a busy queue. */
const QUEUE_SLACK_MS = 5 * MINUTE_MS;

const hhmm = (hour: number, minute = 0) =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
// Read when called, never at load: this package sits in an import cycle that can load it first.
const opens = () => hhmm(SOCIABLE_HOURS.startHour);
const latestOn = () => hhmm(SOCIABLE_HOURS.endHour - 1, 60 - QUEUE_SLACK_MS / MINUTE_MS);

/** The instant itself inside 8 AM to 8 PM UK time, otherwise the next 8 AM. */
export function nextSociable(at: Date): Date {
  const { hour } = ukParts(at);
  if (hour < SOCIABLE_HOURS.startHour) return ukInstant(ukDay(at), opens());
  if (hour >= SOCIABLE_HOURS.endHour) return ukInstant(addDays(ukDay(at), 1), opens());
  return at;
}

/** The latest time inside the day's hours that is no later than the instant. */
function lastSociable(at: Date): Date {
  const day = ukDay(at);
  if (ukParts(at).hour < SOCIABLE_HOURS.startHour) return ukInstant(addDays(day, -1), latestOn());
  const latest = ukInstant(day, latestOn());
  return at.getTime() > latest.getTime() ? latest : at;
}

export function firstFollowUpDue(anchorAt: Date, lastPageStepAt: Date | null): Date {
  return nextSociable(
    new Date(
      Math.max(
        anchorAt.getTime() + FIRST_FOLLOW_UP_AFTER_MS,
        lastPageStepAt ? lastPageStepAt.getTime() + AFTER_PAGE_STEP_MS : 0,
      ),
    ),
  );
}

/**
 * The second follow-up: 9 AM the day after the anchor, and at least four hours after the first
 * (`firstAt`, when it went or is still to go). Where WhatsApp's window (`windowEndsAt`) closes
 * before then, the latest earlier time that keeps both rules, or null when there is none.
 */
export function secondFollowUpDue(
  anchorAt: Date,
  firstAt: Date | null,
  windowEndsAt: Date | null,
): Date | null {
  const earliest = firstAt
    ? firstAt.getTime() + BETWEEN_FOLLOW_UPS_MS
    : anchorAt.getTime() + FIRST_FOLLOW_UP_AFTER_MS;
  const nextMorning = ukInstant(addDays(ukDay(anchorAt), 1), '09:00');
  const due = nextSociable(new Date(Math.max(nextMorning.getTime(), earliest)));
  if (!windowEndsAt) return due;
  const lastInWindow = windowEndsAt.getTime() - FOLLOW_UP_WINDOW_MARGIN_MS;
  if (due.getTime() <= lastInWindow) return due;
  const brought = lastSociable(new Date(lastInWindow - QUEUE_SLACK_MS));
  return brought.getTime() >= earliest ? brought : null;
}

/** The day-3 reminder: 10 AM on the third calendar day, the anchor's own day being the first. */
export function dayThreeFollowUpDue(anchorAt: Date): Date {
  return ukInstant(addDays(ukDay(anchorAt), 2), '10:00');
}
