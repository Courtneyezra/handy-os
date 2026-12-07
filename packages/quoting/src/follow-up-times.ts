/**
 * When a follow-up to a quote link may go (the founder's cadence, 30 Nov 2026): two in our own words
 * inside WhatsApp's 24 hours, then a reminder by an approved template on day 3, and never two on one
 * day, since the captain found some follow-ups repetitive and annoying (6 Dec 2026). Pure UK
 * wall-clock arithmetic; the worker reads the facts and applies the skips
 * (apps/worker/src/quote-follow-up.ts).
 */
import { SOCIABLE_HOURS, type UrgencyReading } from '@handy-os/desk';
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

const hhmm = (hour: number, minute = 0) =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
// Read when called, never at load: this package sits in an import cycle that can load it first.
const opens = () => hhmm(SOCIABLE_HOURS.startHour);

/** The instant itself inside 8 AM to 8 PM UK time, otherwise the next 8 AM. */
export function nextSociable(at: Date): Date {
  const { hour } = ukParts(at);
  if (hour < SOCIABLE_HOURS.startHour) return ukInstant(ukDay(at), opens());
  if (hour >= SOCIABLE_HOURS.endHour) return ukInstant(addDays(ukDay(at), 1), opens());
  return at;
}

/** How soon the customer said they need the work (`urgencyReadingOf`), which times their first follow-up. */
export type FollowUpUrgency = UrgencyReading;
/** An urgent customer waits this long after the link, and (below) after their last step on the page. */
export const URGENT_FIRST_FOLLOW_UP_AFTER_MS = HOUR_MS;
export const URGENT_AFTER_PAGE_STEP_MS = 30 * MINUTE_MS;

/**
 * The first follow-up. Urgent: the later of an hour after the link and half an hour after the last
 * step on the page. Standard: two hours and an hour. No rush: 9 AM the next day (the captain's plan
 * for follow-ups, 7 Dec 2026), moved on only for the sociable hours. Where WhatsApp's window
 * (`windowEndsAt`) would leave less than its margin by then, the captain's choice (7 Dec 2026): the
 * latest sociable time still inside it, and never before the standard time.
 */
export function firstFollowUpDue(
  anchorAt: Date,
  lastPageStepAt: Date | null,
  urgency: FollowUpUrgency = 'standard',
  windowEndsAt: Date | null = null,
): Date {
  if (urgency === 'no_rush') {
    const nextMorning = nextSociable(ukInstant(addDays(ukDay(anchorAt), 1), '09:00'));
    const latest = windowEndsAt ? windowEndsAt.getTime() - FOLLOW_UP_WINDOW_MARGIN_MS : Infinity;
    if (nextMorning.getTime() <= latest) return nextMorning;
    // Pulled back into the sociable hours: before 8 AM, the evening before; after 8 PM, just before it.
    const at = new Date(latest);
    const { hour } = ukParts(at);
    const inside =
      hour < SOCIABLE_HOURS.startHour
        ? ukInstant(addDays(ukDay(at), -1), '19:59')
        : hour >= SOCIABLE_HOURS.endHour
          ? ukInstant(ukDay(at), '19:59')
          : at;
    const standard = firstFollowUpDue(anchorAt, lastPageStepAt, 'standard');
    return inside.getTime() > standard.getTime() ? inside : standard;
  }
  const [afterLink, afterStep] =
    urgency === 'urgent'
      ? [URGENT_FIRST_FOLLOW_UP_AFTER_MS, URGENT_AFTER_PAGE_STEP_MS]
      : [FIRST_FOLLOW_UP_AFTER_MS, AFTER_PAGE_STEP_MS];
  return nextSociable(
    new Date(
      Math.max(anchorAt.getTime() + afterLink, lastPageStepAt ? lastPageStepAt.getTime() + afterStep : 0),
    ),
  );
}

/**
 * 9 AM the day after the anchor, and at least four hours after the first (`firstAt`, when it went or
 * is still to go), inside 8 AM to 8 PM: a landlord's next-morning reminder, and the time Ben's
 * quiet-quote watch counts a quote as quiet from.
 */
export function nextMorningFollowUpDue(anchorAt: Date, firstAt: Date | null): Date {
  const nextMorning = ukInstant(addDays(ukDay(anchorAt), 1), '09:00').getTime();
  return nextSociable(
    new Date(Math.max(nextMorning, firstAt ? firstAt.getTime() + BETWEEN_FOLLOW_UPS_MS : 0)),
  );
}

/**
 * A customer's second follow-up: the next morning as above, but never on the UK day of the first, so
 * one that would share its day moves to 9 AM the day after it. Where WhatsApp's window
 * (`windowEndsAt`) would have less than its margin left by then there is none: it is never brought
 * forward into the day of the first, and the day-3 reminder still follows.
 */
export function secondFollowUpDue(
  anchorAt: Date,
  firstAt: Date | null,
  windowEndsAt: Date | null,
): Date | null {
  let due = nextMorningFollowUpDue(anchorAt, firstAt);
  if (firstAt && ukDay(due) === ukDay(firstAt)) due = ukInstant(addDays(ukDay(firstAt), 1), '09:00');
  if (windowEndsAt && due.getTime() > windowEndsAt.getTime() - FOLLOW_UP_WINDOW_MARGIN_MS) return null;
  return due;
}

/** The day-3 reminder: 10 AM on the third calendar day, the anchor's own day being the first. */
export function dayThreeFollowUpDue(anchorAt: Date): Date {
  return ukInstant(addDays(ukDay(anchorAt), 2), '10:00');
}
