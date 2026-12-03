/**
 * London wall time. The desk's brief opens at 08:00, and the founder's week and month close on the
 * London calendar, whoever's machine is asking.
 */

const ZONE = 'Europe/London';

const PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export interface LondonDate {
  year: number;
  month: number;
  day: number;
}

/** A span of London dates. `start` is included and `end` is not. `from` and `to` are the calendar days. */
export interface DateWindow {
  from: string;
  to: string;
  start: Date;
  end: Date;
}

const isoDate = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

export function londonDate(instant: Date): LondonDate & { hour: number; minute: number } {
  const bag: Record<string, string> = {};
  for (const part of PARTS.formatToParts(instant)) {
    if (part.type !== 'literal') bag[part.type] = part.value;
  }
  let hour = Number(bag.hour);
  let day = Number(bag.day);
  let month = Number(bag.month);
  let year = Number(bag.year);
  // A formatter that still writes midnight as 24 belongs to the day before.
  if (hour === 24) {
    hour = 0;
    const next = addCalendarDays(year, month, day, 1);
    year = next.year;
    month = next.month;
    day = next.day;
  }
  return { year, month, day, hour, minute: Number(bag.minute) };
}

/** The UTC instant whose London clock is this wall time. */
export function zonedInstant(year: number, month: number, day: number, hour: number, minute: number): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = target;
  for (let pass = 0; pass < 2; pass += 1) {
    const seen = londonDate(new Date(guess));
    const seenAsUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, 0);
    guess += target - seenAsUtc;
  }
  return new Date(guess);
}

export function addCalendarDays(year: number, month: number, day: number, delta: number): LondonDate {
  const utc = new Date(Date.UTC(year, month - 1, day));
  utc.setUTCDate(utc.getUTCDate() + delta);
  return { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() };
}

/** Monday is 0, Sunday is 6, for a calendar date. */
function weekdayMonday0(year: number, month: number, day: number): number {
  const js = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return (js + 6) % 7;
}

/** The Monday-to-Sunday week that has closed. The week in progress is not this one. */
export function lastClosedWeek(now: Date): DateWindow {
  const today = londonDate(now);
  const thisMonday = addCalendarDays(
    today.year,
    today.month,
    today.day,
    -weekdayMonday0(today.year, today.month, today.day),
  );
  const startDay = addCalendarDays(thisMonday.year, thisMonday.month, thisMonday.day, -7);
  const sunday = addCalendarDays(thisMonday.year, thisMonday.month, thisMonday.day, -1);
  return {
    from: isoDate(startDay.year, startDay.month, startDay.day),
    to: isoDate(sunday.year, sunday.month, sunday.day),
    start: zonedInstant(startDay.year, startDay.month, startDay.day, 0, 0),
    end: zonedInstant(thisMonday.year, thisMonday.month, thisMonday.day, 0, 0),
  };
}

/** The week before a closed week. */
export function previousWeek(window: DateWindow): DateWindow {
  const [year, month, day] = window.from.split('-').map(Number) as [number, number, number];
  const startDay = addCalendarDays(year, month, day, -7);
  const sunday = addCalendarDays(year, month, day, -1);
  return {
    from: isoDate(startDay.year, startDay.month, startDay.day),
    to: isoDate(sunday.year, sunday.month, sunday.day),
    start: zonedInstant(startDay.year, startDay.month, startDay.day, 0, 0),
    end: window.start,
  };
}

/** The calendar month that has closed. */
export function lastClosedMonth(now: Date): DateWindow {
  const today = londonDate(now);
  const last = addCalendarDays(today.year, today.month, 1, -1);
  return {
    from: isoDate(last.year, last.month, 1),
    to: isoDate(last.year, last.month, last.day),
    start: zonedInstant(last.year, last.month, 1, 0, 0),
    end: zonedInstant(today.year, today.month, 1, 0, 0),
  };
}

/** The month before a closed month. */
export function previousMonth(window: DateWindow): DateWindow {
  const [year, month, day] = window.from.split('-').map(Number) as [number, number, number];
  const last = addCalendarDays(year, month, day, -1);
  return {
    from: isoDate(last.year, last.month, 1),
    to: isoDate(last.year, last.month, last.day),
    start: zonedInstant(last.year, last.month, 1, 0, 0),
    end: window.start,
  };
}

/**
 * Today's brief. It opens at 08:00. Overnight is from 20:00 the day before until then, and the last
 * brief opened at 08:00 the day before.
 */
export function briefWindow(now: Date): {
  day: string;
  open: boolean;
  opensAt: Date;
  lastOpenedAt: Date;
  overnightStart: Date;
  overnightEnd: Date;
} {
  const today = londonDate(now);
  const opensAt = zonedInstant(today.year, today.month, today.day, 8, 0);
  const yesterday = addCalendarDays(today.year, today.month, today.day, -1);
  return {
    day: isoDate(today.year, today.month, today.day),
    open: now.getTime() >= opensAt.getTime(),
    opensAt,
    lastOpenedAt: zonedInstant(yesterday.year, yesterday.month, yesterday.day, 8, 0),
    overnightStart: zonedInstant(yesterday.year, yesterday.month, yesterday.day, 20, 0),
    overnightEnd: opensAt,
  };
}
