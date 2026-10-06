/**
 * England and Wales bank holidays, computed from the rules rather than read from a list, so the
 * calendar never runs out. Lifted from handyservices-app (`server/bank-holidays.ts`).
 *
 * The eight standing days: New Year's Day, Good Friday, Easter Monday, the early May bank holiday
 * (first Monday of May), the spring bank holiday (last Monday of May), the summer bank holiday (last
 * Monday of August), Christmas Day and Boxing Day. A fixed-date day falling at a weekend is
 * substituted by the next weekday not already a holiday, which gives the published substitutes
 * (Christmas on a Saturday: Monday 27 and Tuesday 28 December).
 *
 * The rules cannot know a one-off proclamation (a coronation, a jubilee, a state funeral) or a moved
 * day (the early May day moved to VE Day in 2020): such a day is a blocked date, entered by hand.
 * Every read is by the UK calendar day, never an instant.
 */

const isoDate = (year: number, month: number, day: number): string =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

/** 0 is Sunday, 6 is Saturday, for a calendar date (no time zone involved). */
const weekdayOf = (year: number, month: number, day: number): number =>
  new Date(Date.UTC(year, month - 1, day)).getUTCDay();

/** The calendar date `days` after the given one, as [year, month, day]. */
function plusDays(year: number, month: number, day: number, days: number): [number, number, number] {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

/** Easter Sunday in the Gregorian calendar (the anonymous Gregorian algorithm), as [month, day]. */
export function easterSunday(year: number): [number, number] {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [month, day];
}

function firstMonday(year: number, month: number): string {
  const offset = (8 - weekdayOf(year, month, 1)) % 7;
  return isoDate(year, month, 1 + offset);
}

function lastMonday(year: number, month: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const offset = (weekdayOf(year, month, last) + 6) % 7;
  return isoDate(year, month, last - offset);
}

/** Each fixed day in turn, moved to the next weekday that is not a weekend and not already taken. */
function withSubstitutes(year: number, month: number, days: readonly number[]): string[] {
  const out: string[] = [];
  for (const day of days) {
    let [y, m, d] = [year, month, day];
    while (weekdayOf(y, m, d) === 0 || weekdayOf(y, m, d) === 6 || out.includes(isoDate(y, m, d)))
      [y, m, d] = plusDays(y, m, d, 1);
    out.push(isoDate(y, m, d));
  }
  return out;
}

/** The bank holidays in England and Wales in a year, sorted, as 'YYYY-MM-DD'. */
export function englandBankHolidays(year: number): string[] {
  const [em, ed] = easterSunday(year);
  return [
    ...new Set<string>([
      ...withSubstitutes(year, 1, [1]),
      isoDate(...plusDays(year, em, ed, -2)),
      isoDate(...plusDays(year, em, ed, 1)),
      firstMonday(year, 5),
      lastMonday(year, 5),
      lastMonday(year, 8),
      ...withSubstitutes(year, 12, [25, 26]),
    ]),
  ].sort();
}

const byYear = new Map<number, ReadonlySet<string>>();

/** Whether a UK calendar day ('YYYY-MM-DD') is a bank holiday in England and Wales. */
export function isEnglandBankHoliday(day: string): boolean {
  const year = Number(day.slice(0, 4));
  let set = byYear.get(year);
  if (!set) {
    set = new Set(englandBankHolidays(year));
    byYear.set(year, set);
  }
  return set.has(day);
}
