/**
 * Working-hours arithmetic: the one implementation. A clock is a daily window on named weekdays,
 * in UK wall-clock time; time outside it does not count.
 *
 * Lifted from handyservices-app (`server/working-hours.ts`), with its two named clocks. Everything
 * is pure and takes the instant it starts from, so a test runs at a fixed moment; every wall-clock
 * read goes through `ukParts`, so the server's own zone is irrelevant, and a clock change is handled
 * by re-reading the clock after every jump rather than by assuming a day has 24 hours.
 */
import { ukParts } from './uk-time';

export interface WorkingClock {
  /** The first working hour, inclusive (UK wall clock). */
  readonly startHour: number;
  /** The hour work ends, exclusive. */
  readonly endHour: number;
  /** The working weekdays: 0 is Sunday, 6 is Saturday. */
  readonly days: readonly number[];
  readonly excludes?: (instant: Date) => boolean;
}

/** Monday to Friday, 08:00 to 18:00. */
export const OFFICE_HOURS: WorkingClock = { startHour: 8, endHour: 18, days: [1, 2, 3, 4, 5] };
/** Every day, 08:00 to 20:00: the hours the business gets in touch with people unprompted. */
export const CONTACT_HOURS: WorkingClock = { startHour: 8, endHour: 20, days: [0, 1, 2, 3, 4, 5, 6] };

const MINUTE = 60_000;
/** About a year of daily jumps: a guard against a clock with no working day, never a limit anyone meets. */
const MAX_ITERATIONS = 2_000;

/** Whether an instant is inside the clock. */
export function isWithinClock(instant: Date, clock: WorkingClock): boolean {
  const p = ukParts(instant);
  return (
    clock.days.includes(p.weekday) &&
    p.hour >= clock.startHour &&
    p.hour < clock.endHour &&
    !clock.excludes?.(instant)
  );
}

/**
 * The next instant inside the clock: `from` itself when it already is, otherwise the next opening.
 * An opening is on the minute.
 */
export function nextWorkingSlot(from: Date, clock: WorkingClock): Date {
  let t = from.getTime();
  let jumped = false;
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const p = ukParts(new Date(t));
    const working = clock.days.includes(p.weekday) && !clock.excludes?.(new Date(t));
    if (working && p.hour >= clock.startHour && p.hour < clock.endHour) {
      // A jump aims at the opening; across the spring clock change it lands an hour late, inside
      // the window, so step back to the opening hour.
      if (!jumped) return new Date(t);
      const opening = t - ((p.hour - clock.startHour) * 60 + p.minute) * MINUTE;
      return new Date(isWithinClock(new Date(opening), clock) ? opening : t);
    }
    jumped = true;
    if (working && p.hour < clock.startHour) {
      // The same day, before opening: jump to opening.
      t += ((clock.startHour - p.hour) * 60 - p.minute) * MINUTE;
    } else {
      // Past close, or a day nobody works: jump to tomorrow's opening hour and look again (a run of
      // such days is walked a day at a time; a jump an hour early after the autumn change is put
      // right on the next pass).
      t += ((24 - p.hour + clock.startHour) * 60 - p.minute) * MINUTE;
    }
    t -= t % MINUTE;
  }
  throw new RangeError('the clock has no working time: it names no weekday, or no hours');
}

/**
 * `from` plus `minutes`, counted only inside the clock. Out of hours the count starts at the next
 * opening. It lands strictly inside the window: exactly on close rolls to the next opening, so the
 * result is always a time somebody works.
 */
export function addWorkingMinutes(from: Date, minutes: number, clock: WorkingClock): Date {
  let t = nextWorkingSlot(from, clock).getTime();
  let remaining = Math.max(0, minutes) * MINUTE;
  for (let i = 0; i < MAX_ITERATIONS && remaining > 0; i++) {
    const p = ukParts(new Date(t));
    const toClose = ((clock.endHour - p.hour) * 60 - p.minute) * MINUTE - (t % MINUTE);
    const step = Math.min(remaining, toClose);
    t += step;
    remaining -= step;
    // On close, or past it: carry on from the next opening.
    if (remaining > 0 || step === toClose) t = nextWorkingSlot(new Date(t), clock).getTime();
  }
  return new Date(t);
}

/** The time between two instants that falls inside the clock, in milliseconds: none when `to` is not after `from`. */
export function workingMillisBetween(from: Date, to: Date, clock: WorkingClock): number {
  const end = to.getTime();
  let t = from.getTime();
  let counted = 0;
  for (let i = 0; i < MAX_ITERATIONS && t < end; i++) {
    t = nextWorkingSlot(new Date(t), clock).getTime();
    if (t >= end) break;
    const p = ukParts(new Date(t));
    const toClose = ((clock.endHour - p.hour) * 60 - p.minute) * MINUTE - (t % MINUTE);
    const step = Math.min(end - t, toClose);
    counted += step;
    t += step;
  }
  return counted;
}

/**
 * Call hours for Ben's ring list, in the shape the pure rule in `@handy-os/domain` (`ringState`)
 * reads: office hours, Monday to Friday.
 */
export const callCalendar = {
  nextOpening: (from: Date): Date => nextWorkingSlot(from, OFFICE_HOURS),
  nextMorning(from: Date): Date {
    const p = ukParts(from);
    // Roughly the next midnight; a 23 or 25-hour day moves it an hour, never into office hours.
    const midnight = new Date(from.getTime() + ((24 - p.hour) * 60 - p.minute) * MINUTE);
    return nextWorkingSlot(midnight, OFFICE_HOURS);
  },
  closeOfDay(at: Date): Date {
    const p = ukParts(at);
    return new Date(at.getTime() + ((OFFICE_HOURS.endHour - p.hour) * 60 - p.minute) * MINUTE);
  },
} as const;
