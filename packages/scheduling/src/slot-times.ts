/**
 * The slots of a working day: the one place their times and sizes are written. Lifted from
 * handyservices-app (`shared/slot-times.ts`).
 *
 *   Morning:    09:00 to 13:00  (4 working hours)
 *   Lunch:      13:00 to 14:00  (never given to work)
 *   Afternoon:  14:00 to 18:00  (4 working hours)
 *   Full day:   09:00 to 18:00  (the two halves either side of lunch)
 *
 * A time of day is 'HH:MM', so two of them compare as text.
 */

export type SlotType = 'am' | 'pm' | 'full_day';
/** The two halves a day's capacity is counted in. */
export type HalfDay = 'am' | 'pm';
export const HALF_DAYS: readonly HalfDay[] = ['am', 'pm'];

export const SLOT_TIMES: Readonly<Record<SlotType, { start: string; end: string }>> = {
  am: { start: '09:00', end: '13:00' },
  pm: { start: '14:00', end: '18:00' },
  full_day: { start: '09:00', end: '18:00' },
};

/** The minutes of work a slot holds. A full day is its two halves. */
export const SLOT_CAPACITY_MIN: Readonly<Record<SlotType, number>> = { am: 240, pm: 240, full_day: 480 };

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

const minuteOfDay = (time: string): number => {
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return hour * 60 + minute;
};

/** Where a working day's morning gives way to its afternoon. */
const MIDDAY = minuteOfDay(SLOT_TIMES.am.end);

/**
 * His own hours as a morning and an afternoon (captain, 25 Oct 2026: a normal 08:00 to 17:00 day
 * sells afternoons and full days). A day that holds the standard morning and afternoon keeps them,
 * lunch hour and all. Any other day is split at midday; when it is long enough for two half days
 * but midday would leave one side short, the split moves so that each side holds a half day. A day
 * wholly on one side of midday is a morning, or an afternoon, alone. A missing end of the window is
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
  return {
    am: start < split ? { start, end: split } : null,
    pm: split < end ? { start: split, end } : null,
  };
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
