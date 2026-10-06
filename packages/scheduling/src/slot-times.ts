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
