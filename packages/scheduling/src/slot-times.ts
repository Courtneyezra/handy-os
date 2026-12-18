/**
 * Standard slot defaults, lifted from handyservices-app (`shared/slot-times.ts`).
 * `dayHalves` below owns how a handyman's own working hours become capacity and route windows;
 * those windows can differ from these defaults, including their lunch gap.
 *
 * A time of day is 'HH:MM', so two of them compare as text.
 */

import { EVENING_HOURS } from '@handy-os/domain';

export type SlotType = 'am' | 'pm' | 'full_day' | 'evening';
/** The two halves a day's daytime capacity is counted in. */
export type HalfDay = 'am' | 'pm';
/** Every stretch of a day work can take: its two halves, and its evening. */
export type DayPart = HalfDay | 'evening';
export const HALF_DAYS: readonly HalfDay[] = ['am', 'pm'];

export const SLOT_TIMES: Readonly<Record<SlotType, { start: string; end: string }>> = {
  am: { start: '09:00', end: '13:00' },
  pm: { start: '14:00', end: '18:00' },
  full_day: { start: '09:00', end: '18:00' },
  evening: { start: EVENING_HOURS.startTime, end: EVENING_HOURS.endTime },
};

/** The minutes of work a slot holds. A full day is its two halves, never the evening. */
export const SLOT_CAPACITY_MIN: Readonly<Record<SlotType, number>> = {
  am: 240,
  pm: 240,
  full_day: 480,
  evening: 180,
};

/** The hours a day's window opens. A missing end of the window is the edge of the working day. */
export interface DayWindow {
  startTime: string | null;
  endTime: string | null;
}

/** A stretch of one day in minutes from midnight, UK wall clock: `start` up to `end`. */
export interface DayPeriod {
  start: number;
  end: number;
}

export const minuteOfDay = (time: string): number => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute;
};

/**
 * The least of a morning or an afternoon that is sold as one, on a day too short for both in full.
 * Less than this on one side of midday is part of the other half, not a half of its own.
 */
export const MIN_HALF_MIN = 120;

/** Where a working day's morning gives way to its afternoon. */
const MIDDAY = minuteOfDay(SLOT_TIMES.am.end);

/**
 * His own hours as a morning and an afternoon (captain, 25 Oct 2026: a normal 08:00 to 17:00 day
 * sells afternoons and full days). A day that holds the standard morning and afternoon keeps them,
 * lunch hour and all. Any other day is split at midday; when it is long enough for two half days
 * but midday would leave one side short, the split moves so that each side holds a half day. A day
 * wholly on one side of midday is a morning, or an afternoon, alone. So is a day that reaches less
 * than two hours across midday (`MIN_HALF_MIN`): that short side is not sold as a half. A missing end of the window is
 * the edge of the standard working day. What each half can take is its length, up to a half day
 * (`SLOT_CAPACITY_MIN`).
 */
export function dayHalves(window: DayWindow | undefined): Readonly<Record<HalfDay, DayPeriod | null>> {
  const start = minuteOfDay(window?.startTime || SLOT_TIMES.full_day.start);
  const end = minuteOfDay(window?.endTime || SLOT_TIMES.full_day.end);
  if (start >= end) return { am: null, pm: null };
  const standard = { am: SLOT_TIMES.am, pm: SLOT_TIMES.pm };
  if (start <= minuteOfDay(standard.am.start) && end >= minuteOfDay(standard.pm.end))
    return {
      am: { start: minuteOfDay(standard.am.start), end: minuteOfDay(standard.am.end) },
      pm: { start: minuteOfDay(standard.pm.start), end: minuteOfDay(standard.pm.end) },
    };
  const half = SLOT_CAPACITY_MIN.am;
  const split =
    end - start >= 2 * half
      ? Math.min(Math.max(MIDDAY, start + half), end - half)
      : Math.min(Math.max(MIDDAY, start), end);
  // A day too short for two half days does not sell a sliver of the other half: his app saves
  // "afternoon only" from 12:00, and the hour before midday was a morning he had closed.
  if (end - start < 2 * half) {
    if (start < split && split < end && split - start < MIN_HALF_MIN) return { am: null, pm: { start, end } };
    if (start < split && split < end && end - split < MIN_HALF_MIN) return { am: { start, end }, pm: null };
  }
  return {
    am: start < split ? { start, end: split } : null,
    pm: split < end ? { start: split, end } : null,
  };
}

/** Where on a day a visit in `slot` begins, in minutes from midnight, when no start of its own is kept. */
export function slotOpens(slot: SlotType, window: DayWindow | undefined): number {
  if (slot === 'evening') return minuteOfDay(SLOT_TIMES.evening.start);
  return dayHalves(window)[slot === 'pm' ? 'pm' : 'am']?.start ?? minuteOfDay(SLOT_TIMES[slot].start);
}

/** The minutes of a visit's work that fall on `day`, its days filled a full day at a time. */
export function dayShare(visit: { days: readonly string[]; minutes: number }, day: string): number {
  const before = SLOT_CAPACITY_MIN.full_day * visit.days.indexOf(day);
  return Math.min(SLOT_CAPACITY_MIN.full_day, Math.max(0, visit.minutes - before));
}

/** The minutes of work each half of a working window can hold: its length, up to a half day. */
export function halfCapacity(window: DayWindow | undefined): Readonly<Record<HalfDay, number>> {
  const halves = dayHalves(window);
  const room = (period: DayPeriod | null) =>
    period ? Math.min(SLOT_CAPACITY_MIN.am, period.end - period.start) : 0;
  return { am: room(halves.am), pm: room(halves.pm) };
}

/** Whether a working window covers a slot. A missing start or end is the edge of the working day. */
export function timeRangeCoversSlot(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  slot: SlotType,
): boolean {
  const start = startTime || SLOT_TIMES.full_day.start;
  const end = endTime || SLOT_TIMES.full_day.end;
  return start <= SLOT_TIMES[slot].start && end >= SLOT_TIMES[slot].end;
}
