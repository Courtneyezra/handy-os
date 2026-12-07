/**
 * The handyman's day as his bars draw it: a window from 8am to 6pm on the UK wall clock, split at
 * 12:00, which a bar that shows evenings stretches to where the evening ends. Times are minutes from
 * midnight.
 */
export const DAY_START = 8 * 60;
export const DAY_END = 18 * 60;
export const MIDDAY = 12 * 60;

const UK_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The minute of the UK day a moment falls on. */
export function ukMinute(at: Date | string): number {
  const parts = UK_CLOCK.formatToParts(typeof at === 'string' ? new Date(at) : at);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return value('hour') * 60 + value('minute');
}

/** 'HH:MM' as minutes from midnight. */
export const minuteOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Where a minute sits along the bar, as a percentage, clamped to the window. */
export function along(minute: number, dayEnd = DAY_END): number {
  const clamped = Math.min(dayEnd, Math.max(DAY_START, minute));
  return ((clamped - DAY_START) / (dayEnd - DAY_START)) * 100;
}

/** A stretch of the bar as inline CSS: from `start` to `end`. */
export const spanStyle = (start: number, end: number, dayEnd = DAY_END) => ({
  left: `${along(start, dayEnd)}%`,
  right: `${100 - along(end, dayEnd)}%`,
});

/** A minute as he says it: "8am", "3:30pm", "12pm". */
export function clockWords(minute: number): string {
  const hour = Math.floor(minute / 60) % 24;
  const rest = minute % 60;
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}${rest ? `:${String(rest).padStart(2, '0')}` : ''}${hour < 12 ? 'am' : 'pm'}`;
}

/** 'HH:MM' from minutes from midnight. */
export const clockOf = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
