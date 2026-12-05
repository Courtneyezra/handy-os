/**
 * The customer's window: the days a job is matched and booked inside, read from the timeframe the
 * desk inferred at scoping (`jobs.customer_timeframe`). The founder's decision of 18 Nov 2026: a job
 * is offered only to a handyman with a free day inside it, a handyman with no days opened accepts by
 * picking a day inside it, and the quote page says which window was searched and lets the customer
 * widen it. It is answer 288 (6) in docs/rulings.md, superseding answers 144 and 171.
 *
 *   urgent          today and the next two days
 *   this_week       to the coming Sunday, and never fewer than the next two days
 *   next_two_weeks  the fourteen days from today
 *   by_date         to the customer's date, and never fewer than the next two days
 *   flexible        the whole horizon the diary is read over
 *   none known      the whole horizon, as flexible
 *
 * Pure: days are 'YYYY-MM-DD' calendar days, and `today` is the UK day the caller read.
 */

export const WINDOW_URGENCIES = ['urgent', 'this_week', 'next_two_weeks', 'flexible', 'by_date'] as const;
export type WindowUrgency = (typeof WINDOW_URGENCIES)[number];

/** The few fields of a customer timeframe the window reads. */
export interface WindowTimeframe {
  urgency: WindowUrgency | null;
  byDate: string | null;
}

export interface CustomerWindow {
  /** What was asked for; `flexible` when nothing was. */
  urgency: WindowUrgency;
  /** The first day of the window: today. */
  from: string;
  /** The last day of the window, inclusive. */
  through: string;
  /** Whether the window is the whole horizon, so nothing is left out by it. */
  whole: boolean;
}

/** How many days ahead a diary is read for matching: the thirty days the date picker shows. */
export const WINDOW_HORIZON_DAYS = 30;

/** The shortest window there is: today and the next two days. */
const MIN_DAYS_AHEAD = 2;

export function addCalendarDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 0 for Sunday through 6 for Saturday. */
const weekday = (day: string): number => new Date(`${day}T12:00:00Z`).getUTCDay();

const later = (a: string, b: string) => (a > b ? a : b);

export function customerWindow(timeframe: WindowTimeframe | null | undefined, today: string): CustomerWindow {
  const urgency = timeframe?.urgency ?? 'flexible';
  const horizon = addCalendarDays(today, WINDOW_HORIZON_DAYS - 1);
  const shortest = addCalendarDays(today, MIN_DAYS_AHEAD);
  const within = (through: string): CustomerWindow => {
    const bounded = through > horizon ? horizon : later(through, shortest);
    return { urgency, from: today, through: bounded, whole: bounded === horizon };
  };
  switch (urgency) {
    case 'urgent':
      return within(shortest);
    case 'this_week':
      return within(addCalendarDays(today, (7 - weekday(today)) % 7));
    case 'next_two_weeks':
      return within(addCalendarDays(today, 13));
    case 'by_date':
      return within(timeframe?.byDate ?? horizon);
    case 'flexible':
      return { urgency, from: today, through: horizon, whole: true };
  }
}

/** Whether a day falls inside the window. */
export const inWindow = (window: Pick<CustomerWindow, 'from' | 'through'>, day: string): boolean =>
  day >= window.from && day <= window.through;

/**
 * The next window out, when the customer widens theirs on the quote page: urgent to this week, this
 * week to two weeks, two weeks (or a date) to any time. Null once it is any time already.
 */
export function widerUrgency(urgency: WindowUrgency): WindowUrgency | null {
  switch (urgency) {
    case 'urgent':
      return 'this_week';
    case 'this_week':
      return 'next_two_weeks';
    case 'next_two_weeks':
    case 'by_date':
      return 'flexible';
    case 'flexible':
      return null;
  }
}

/** Whether `to` is further out than `from`: reached by widening, one step or several. */
export function isWiderUrgency(from: WindowUrgency, to: WindowUrgency): boolean {
  for (let next = widerUrgency(from); next; next = widerUrgency(next)) if (next === to) return true;
  return false;
}

/**
 * The window the quote page offers to widen to: the first one out that holds an open day the current
 * one does not, so one press shows something new (asked on a Saturday, urgent and this week both end
 * on Monday). With no later open day at all, the next one out. Null once it is any time.
 */
export function widenTarget(
  window: Pick<CustomerWindow, 'urgency' | 'from' | 'through'>,
  openDays: readonly string[],
): WindowUrgency | null {
  const next = widerUrgency(window.urgency);
  for (let to = next; to; to = widerUrgency(to)) {
    const wider = customerWindow({ urgency: to, byDate: null }, window.from);
    if (openDays.some((day) => day > window.through && (wider.whole || day <= wider.through))) return to;
  }
  return next;
}

/**
 * The days a handyman with no days opened may pick to accept a job: from tomorrow (today's hours are
 * already under way) to the end of the window. At least one day, so there is always a day to pick.
 */
export function pickableDays(window: Pick<CustomerWindow, 'from' | 'through'>): string[] {
  const first = addCalendarDays(window.from, 1);
  const last = later(window.through, first);
  const days: string[] = [];
  for (let day = first; day <= last; day = addCalendarDays(day, 1)) days.push(day);
  return days;
}
