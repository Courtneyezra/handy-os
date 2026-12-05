import type { JobStage, OfferResponse } from '@handy-os/contracts';

/** The business works in one place, so a time is shown as that place's clock whoever's device it is on. */
const ZONE = 'Europe/London';

const CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' });
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, weekday: 'short' });
const DAY_OF_MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, day: 'numeric' });
const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, month: 'short' });
const DATE_KEY = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE });

/** Whole pounds, or pounds and pence, as a positive number of pence. Anything else is not an amount. */
export function poundsToPence(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match?.[1]) return null;
  const fraction = match[2] ?? '';
  const pence = Number(match[1]) * 100 + (fraction ? Number(fraction.padEnd(2, '0')) : 0);
  if (!Number.isSafeInteger(pence) || pence < 1 || pence > 100_000_000) return null;
  return pence;
}

/** A working time: "45 min", "2h", "3h 30m". */
export function minutesLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

/**
 * A day in London: "Thu 8 Oct". Each part is formatted alone and joined here: asked for together,
 * Safari's en-GB puts a comma after the weekday ("Thu, 8 Oct") where Chrome does not, so the same
 * day would read differently on an iPhone.
 */
export function dayWords(at: Date): string {
  return `${WEEKDAY.format(at)} ${DAY_OF_MONTH.format(at)} ${MONTH.format(at)}`;
}

/** A day just gone, as it is said: "today", "yesterday", then "Thu 8 Oct". */
export function pastDayWords(at: Date, now: Date): string {
  const day = DATE_KEY.format(at);
  if (day === DATE_KEY.format(now)) return 'today';
  // Midday of today's date, so a clock change cannot move "yesterday" onto another date.
  const before = new Date(Date.parse(`${DATE_KEY.format(now)}T12:00:00Z`) - 86_400_000);
  return day === DATE_KEY.format(before) ? 'yesterday' : dayWords(at);
}

/** How long between two moments, coarsely: "just now", "20 min", "3h", "2 days". Never negative. */
export function spanLabel(from: Date, to: Date): string {
  const minutes = Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day' : `${days} days`;
}

/** The same span as a time gone by: "20 min ago", while "just now" takes no "ago". */
export function agoLabel(from: Date, to: Date): string {
  const span = spanLabel(from, to);
  return span === 'just now' ? span : `${span} ago`;
}

/** The time of day, and the day too when it is not today: "10:20", "Mon 5 Oct, 10:20". */
export function timeLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  const clock = CLOCK.format(at);
  return DATE_KEY.format(at) === DATE_KEY.format(now) ? clock : `${dayWords(at)}, ${clock}`;
}

/** A moment as day and time in London, with no zero in front of the hour: "Thu 8 Oct, 9:00". */
export function dayTimeLabel(iso: string): string {
  const at = new Date(iso);
  return `${dayWords(at)}, ${CLOCK.format(at).replace(/^0/, '')}`;
}

export const STAGE_LABELS: Record<JobStage, string> = {
  enquiry: 'Enquiry',
  scoping: 'Scoping',
  chat_scoping: 'Scoping in chat',
  quoted: 'Quoted',
  accepted: 'Accepted',
  scheduled: 'Booked',
  in_progress: 'In progress',
  verifying: 'Checking',
  done: 'Done',
  closed: 'Closed',
  cancelled: 'Cancelled',
  not_serviceable: 'Not serviceable',
};

export const OFFER_RESPONSE_LABELS: Record<OfferResponse, string> = {
  accepted: 'accepted',
  declined: 'declined',
  timed_out: 'no answer',
  lapsed: 'not sent',
};

/** A vocabulary word as words: `refund_request` is "Refund request", `job.stage_changed` is "Job stage changed". */
export function wordsOf(word: string): string {
  const words = word.replace(/[._]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

const LONG_DATE = new Intl.DateTimeFormat('en-GB', {
  timeZone: ZONE,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const CALENDAR_DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
});

/** A London date as "Tuesday 6 October". */
export function longDateLabel(at: Date): string {
  return LONG_DATE.format(at).replace(',', '');
}

/** Two calendar dates as "28 Sep to 4 Oct". The strings are already dates, not moments. */
export function spanDates(from: string, to: string): string {
  const start = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  return `${CALENDAR_DAY.format(start)} to ${CALENDAR_DAY.format(end)}`;
}

/** A running time as a recorder shows it: "0:07", "3:00". */
export const minutesAndSeconds = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** A duration in seconds: "45s", "9m", "1m 20s", "3h 10m". */
export function durationLabel(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

/** How long a call ran, as the chat says it: "45 sec", "4 min". */
export function callLength(seconds: number): string {
  return seconds < 60 ? `${seconds} sec` : `${Math.round(seconds / 60)} min`;
}

/** How a count moved against the period before: "2 more than the week before". */
export function countComparison(now: number, before: number, period: 'week' | 'month'): string {
  const diff = now - before;
  if (diff === 0) return `the same as the ${period} before`;
  return `${Math.abs(diff)} ${diff > 0 ? 'more' : 'fewer'} than the ${period} before`;
}

/** How a share moved, in percentage points. Null when either share cannot be counted. */
export function rateComparison(now: number | null, before: number | null): string | null {
  if (now === null || before === null) return null;
  const points = Math.round((now - before) * 100);
  if (points === 0) return 'the same as the week before';
  return `${Math.abs(points)} points ${points > 0 ? 'up' : 'down'}`;
}

/** How a typical duration moved. "not available" when this one cannot be counted. */
export function durationComparison(now: number | null, before: number | null): string {
  if (now === null) return 'not available';
  if (before === null) return 'the week before is not available';
  const diff = now - before;
  if (diff === 0) return 'the same as the week before';
  return `${durationLabel(Math.abs(diff))} ${diff < 0 ? 'quicker' : 'slower'}`;
}

/** A share as a percentage. An em dash when there is nothing to divide by. */
export function percentLabel(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

/** Pence as pounds, to the penny. */
export function poundsLabel(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

/** The queue's line for jobs that need no decision. */
export function runningFineLabel(count: number): string {
  return count === 1
    ? '1 job is running fine and is not shown.'
    : `${count} jobs are running fine and are not shown.`;
}

/** The founder's plain size scale, ported from OfferVariants; this describes time, never prices it. */
const halfWords = (value: number): string => (value % 1 ? `${Math.floor(value)}½` : String(value));
export function workWords(minutes: number): string {
  if (minutes < 60) return "under an hour's work";
  if (minutes <= 180) {
    const hours = Math.round(minutes / 30) / 2;
    return hours === 1 ? "an hour's work" : `${halfWords(hours)} hours' work`;
  }
  if (minutes <= 300) return "half a day's work";
  if (minutes <= 540) return "a full day's work";
  return `${halfWords(Math.round(minutes / 240) / 2)} days' work`;
}
export function sizeWords(minutes: number): string {
  if (minutes < 60) return 'Under an hour';
  if (minutes <= 180) {
    const hours = Math.round(minutes / 30) / 2;
    return hours === 1 ? 'About an hour' : `About ${halfWords(hours)} hours`;
  }
  if (minutes <= 300) return 'Half a day';
  if (minutes <= 540) return 'A full day';
  return `${halfWords(Math.round(minutes / 240) / 2)} days`;
}

/** On-site time to the half hour, the one time figure on an offer: "under an hour", "an hour", "4½ hours". */
export function onSiteWords(minutes: number): string {
  if (minutes < 60) return 'under an hour';
  const hours = Math.round(minutes / 30) / 2;
  return hours === 1 ? 'an hour' : `${halfWords(hours)} hours`;
}

/** His pay per hour on site, to the whole pound: "£31/hr". Null without a time to divide by. */
export function perHourLabel(payPence: number, minutes: number | null): string | null {
  if (!minutes || minutes <= 0) return null;
  return `£${Math.round((payPence * 60) / minutes / 100)}/hr`;
}
