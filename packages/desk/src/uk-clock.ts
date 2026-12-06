/**
 * The UK wall clock, and the two named working clocks the desk keeps its own words inside.
 *
 *   OFFICE_HOURS    Monday to Friday 08:00 to 18:00 Europe/London.
 *   SOCIABLE_HOURS  every day 08:00 to 20:00 Europe/London: the hours a message the desk starts on
 *                   its own (a nudge, the call offer's one reminder, a quote follow-up) may go in,
 *                   and the hours a nudge's wait is counted in.
 *
 * Everything is pure and takes the instant, so tests run at fixed times. Every wall-clock read goes
 * through Intl with the Europe/London zone, so the server's own zone is irrelevant.
 *
 * This is not a diary: nothing here says when anybody is free. A date or a handyman's capacity is
 * read only through the availability resolver (@handy-os/scheduling).
 *
 * Lifted from handyservices-app `server/working-hours.ts` (the clock and its two named windows; the
 * due-time arithmetic stayed behind).
 */

export interface WorkingClock {
  /** First working hour, inclusive (local). */
  startHour: number;
  /** End hour, exclusive (local). */
  endHour: number;
  /** Working weekdays, 0 = Sunday … 6 = Saturday. */
  days: readonly number[];
}

export const OFFICE_HOURS: WorkingClock = { startHour: 8, endHour: 18, days: [1, 2, 3, 4, 5] };
export const SOCIABLE_HOURS: WorkingClock = { startHour: 8, endHour: 20, days: [0, 1, 2, 3, 4, 5, 6] };

export const UK_TIMEZONE = 'Europe/London';

export interface UkParts {
  year: number;
  month: number; // 1–12
  day: number; // 1–31
  hour: number; // 0–23
  minute: number; // 0–59
  weekday: number; // 0 = Sunday … 6 = Saturday
}

const PARTS_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: UK_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'short',
  hour12: false,
});
const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of an instant in Europe/London. */
export function ukParts(d: Date): UkParts {
  const p = Object.fromEntries(PARTS_FMT.formatToParts(d).map((x) => [x.type, x.value])) as Record<
    string,
    string
  >;
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24, // some ICU builds render midnight as "24"
    minute: Number(p.minute),
    weekday: WEEKDAYS[p.weekday!] ?? 0,
  };
}

/** UK local hour of an instant (default: now). */
export function ukHour(d: Date = new Date()): number {
  return ukParts(d).hour;
}

/** Whether an instant is inside the clock. */
export function isWithinClock(d: Date, clock: WorkingClock): boolean {
  const p = ukParts(d);
  return clock.days.includes(p.weekday) && p.hour >= clock.startHour && p.hour < clock.endHour;
}
