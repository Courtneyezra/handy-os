import type { JobStage, OfferResponse } from '@handy-os/contracts';

/** The business works in one place, so a time is shown as that place's clock whoever's device it is on. */
const ZONE = 'Europe/London';

const CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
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

/** How long between two moments, coarsely: "now", "20 min", "3h", "2 days". Never negative. */
export function spanLabel(from: Date, to: Date): string {
  const minutes = Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day' : `${days} days`;
}

/** The time of day, and the day too when it is not today: "10:20", "Mon 5 Oct, 10:20". */
export function timeLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  const clock = CLOCK.format(at);
  return DATE_KEY.format(at) === DATE_KEY.format(now) ? clock : `${DAY.format(at)}, ${clock}`;
}

export const STAGE_LABELS: Record<JobStage, string> = {
  enquiry: 'Enquiry',
  scoping: 'Scoping',
  quoted: 'Quoted',
  accepted: 'Accepted',
  scheduled: 'Booked',
  in_progress: 'In progress',
  verifying: 'Checking',
  done: 'Done',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

export const OFFER_RESPONSE_LABELS: Record<OfferResponse, string> = {
  accepted: 'accepted',
  declined: 'declined',
  timed_out: 'no answer',
};

/** A vocabulary word as words: `refund_request` is "Refund request", `job.stage_changed` is "Job stage changed". */
export function wordsOf(word: string): string {
  const words = word.replace(/[._]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;
