/**
 * The evening part of a handyman's day, on the UK wall clock. It opens only on a weekday or a date
 * somebody has switched it on for.
 */
export const EVENING_HOURS = { startTime: '18:00', endTime: '21:00' } as const;

/**
 * The hours of a day that are sold as its morning and afternoon. With the evening on they stop where
 * it starts, so no time is sold twice; with it off they are the hours as written. Null when nothing
 * of them is left. A missing end is the end of the standard working day, which the evening follows.
 */
export function daytimeHours<T extends { startTime: string | null; endTime: string | null }>(
  hours: T,
  evening: boolean,
): T | null {
  if (!evening) return hours;
  if (hours.startTime && hours.startTime >= EVENING_HOURS.startTime) return null;
  return hours.endTime && hours.endTime > EVENING_HOURS.startTime
    ? { ...hours, endTime: EVENING_HOURS.startTime }
    : hours;
}
