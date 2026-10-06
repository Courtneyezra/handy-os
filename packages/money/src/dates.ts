/**
 * Calendar dates as tax sees them. A tax point, a tax month and a tax year are all UK calendar dates,
 * so an instant is turned into its date in London before anything is decided on it. A date is the
 * string the database writes, `2026-10-06`, which sorts and compares as text.
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LONDON = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const iso = (year: number, month: number, day: number) => `${pad(year, 4)}-${pad(month)}-${pad(day)}`;

function parts(date: string): { year: number; month: number; day: number } {
  const match = ISO_DATE.exec(date);
  const [year, month, day] = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
  const real = new Date(Date.UTC(year, month - 1, day));
  if (
    !match ||
    real.getUTCFullYear() !== year ||
    real.getUTCMonth() !== month - 1 ||
    real.getUTCDate() !== day
  )
    throw new RangeError(`${JSON.stringify(date)} is not a calendar date (YYYY-MM-DD)`);
  return { year, month, day };
}

/** Hold a value to being a real calendar date. */
export function isoDate(date: string): string {
  parts(date);
  return date;
}

/** The calendar date in the UK at an instant: 23:30 UTC on 30 June is 1 July in London. */
export function ukDate(instant: Date): string {
  const found = Object.fromEntries(LONDON.formatToParts(instant).map((p) => [p.type, p.value]));
  return `${found.year}-${found.month}-${found.day}`;
}

/** The same day a number of months on; the last day of the month where that month is shorter. */
export function addMonths(date: string, months: number): string {
  const { year, month, day } = parts(date);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return iso(first.getUTCFullYear(), first.getUTCMonth() + 1, Math.min(day, lastDay));
}

export function addDays(date: string, days: number): string {
  const { year, month, day } = parts(date);
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return iso(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate());
}

/** A span of calendar dates, both ends included. */
export interface DateSpan {
  startsOn: string;
  endsOn: string;
}

export const withinSpan = (span: DateSpan, date: string): boolean =>
  date >= span.startsOn && date <= span.endsOn;

/** The tax month a date falls in: the 6th of one month to the 5th of the next. */
export function taxMonthOf(date: string): DateSpan {
  const { year, month, day } = parts(date);
  const startsOn = day >= 6 ? iso(year, month, 6) : addMonths(iso(year, month, 6), -1);
  return { startsOn, endsOn: addDays(addMonths(startsOn, 1), -1) };
}

/** A tax year: 6 April to 5 April. `label` is how HMRC writes it, `2026-27`. */
export interface TaxYear extends DateSpan {
  label: string;
}

/** The tax year a date falls in. */
export function taxYearOf(date: string): TaxYear {
  const { year } = parts(date);
  const start = date >= iso(year, 4, 6) ? year : year - 1;
  return {
    startsOn: iso(start, 4, 6),
    endsOn: iso(start + 1, 4, 5),
    label: `${start}-${pad((start + 1) % 100)}`,
  };
}

/** A date as paperwork prints it: 6 October 2026. */
export function formatDate(date: string): string {
  const { year, month, day } = parts(date);
  const MONTHS = [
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
  ];
  return `${day} ${MONTHS[month - 1]} ${year}`;
}
