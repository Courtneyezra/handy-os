/**
 * The business works in the UK (Europe/London): "today", the day a moment falls on and the hour it
 * is are all UK wall-clock facts, whatever zone the server runs in. Every day-boundary decision
 * reads the clock here, so a day means the same UK day everywhere.
 *
 * Lifted from handyservices-app (`shared/uk-time.ts`, and the wall-clock read of
 * `server/working-hours.ts`). A calendar day is a 'YYYY-MM-DD' string, never an instant.
 */

export const UK_TIMEZONE = 'Europe/London';

export interface UkParts {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
  /** 0 to 23. */
  hour: number;
  minute: number;
  /** 0 is Sunday, 6 is Saturday. */
  weekday: number;
}

const PARTS_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: UK_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hour12: false,
});
const WEEKDAYS: Readonly<Record<string, number>> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The wall-clock parts of an instant in Europe/London. */
export function ukParts(instant: Date): UkParts {
  const p: Record<string, string> = {};
  for (const part of PARTS_FORMAT.formatToParts(instant)) p[part.type] = part.value;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    // Some ICU builds render midnight as "24".
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    weekday: WEEKDAYS[p.weekday ?? ''] ?? 0,
  };
}

export function ukInstant(day: string, time: string): Date {
  const [hour, minute] = time.split(':').map(Number);
  const utc = new Date(`${day}T${time}:00Z`);
  const parts = ukParts(utc);
  return new Date(utc.getTime() - ((parts.hour - hour!) * 60 + parts.minute - minute!) * 60_000);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The UK calendar day an instant falls on. */
export function ukDay(instant: Date): string {
  const p = ukParts(instant);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a value is a real calendar day written 'YYYY-MM-DD'. */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY_PATTERN.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** A calendar day some whole days after (or before) another. No time zone is involved. */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** How many days after one calendar day another is. */
export function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000;
}

/** The weekday of a calendar day: 0 is Sunday, 6 is Saturday. */
export function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00.000Z`).getUTCDay();
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/**
 * A calendar day as a customer reads it: `Wednesday 7 October 2026`. The weekday is the UTC weekday
 * of that `YYYY-MM-DD`, which is the UK calendar day these strings already are.
 */
export function ukDateWords(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  const weekday = WEEKDAY_NAMES[date.getUTCDay()] ?? 'Monday';
  const month = MONTH_NAMES[date.getUTCMonth()] ?? 'January';
  return `${weekday} ${date.getUTCDate()} ${month} ${date.getUTCFullYear()}`;
}
