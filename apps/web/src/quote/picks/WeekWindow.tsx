/**
 * The instant price's promise on its booking sheet, drawn: a calendar of the weeks ahead with the days its
 * booking carries outlined. No single day is picked out. The days are the API's, read through the
 * one availability resolver (the page's `dates` and date tiers): never the phone's clock, so the
 * page never promises a day the checkout would refuse. Dates only; nothing here books or prices.
 */
import { HANDY_AI_WINDOW_DAYS } from '@handy-os/contracts';
import './picks.css';

/** How many days the instant price promises the job is done within: the one the desk names too. */
export { HANDY_AI_WINDOW_DAYS };

const DAY_MS = 86_400_000;
const msOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const NUM = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric' });
const LONG = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const SHORT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric' });
const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long' });
const HEADS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const UK_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' });

export interface HandyAiWindow {
  /** The days the booking carries, `YYYY-MM-DD`, soonest first: every one the checkout accepts. */
  days: string[];
  first: string;
  last: string;
  /** Every day is inside the promise: tomorrow to a week today. */
  withinPromise: boolean;
  /** The first day in words: "Wed 21 Oct". */
  firstWords: string;
  /** The window in a few words: "Wed 7 to Tue 13 Oct". */
  words: string;
  /** The window on the bar, in place of a day: "Within 7 days", or the first day when it is later. */
  short: string;
  /** The window as the sheet heads it. */
  heading: string;
  /** The sheet's date tile: "Within" over "7d" or "48h", or "From" over the first day's number. */
  tile: { top: string; num: string };
}

/**
 * The window the instant price is booked in: exactly the days its booking carries (`days`, each one a
 * day the API offered and the checkout accepts), so the sheet outlines no day it would refuse. It
 * promises seven days only when every one of them is inside tomorrow to a week today; otherwise it
 * names the first day. Null when there is no day: nothing can be booked online.
 *
 * With `priorityThrough`, the last day Priority is sold for, the promise is Priority's 48 hours
 * instead, which the API keeps to that day (the next working day, over a weekend).
 */
export function handyAiWindow(
  days: readonly string[],
  now: Date,
  priorityThrough?: string,
): HandyAiWindow | null {
  const sorted = [...new Set(days)].sort();
  const first = sorted[0];
  const last = priorityThrough ?? sorted[sorted.length - 1];
  if (!first || !last) return null;
  const promise = isoOf(msOf(UK_DAY.format(now)) + HANDY_AI_WINDOW_DAYS * DAY_MS);
  const withinPromise = priorityThrough !== undefined || last <= promise;
  const firstWords = LONG.format(new Date(msOf(first)));
  const within = priorityThrough === undefined ? `${HANDY_AI_WINDOW_DAYS} days` : '48 hours';
  return {
    days: sorted,
    first,
    last,
    withinPromise,
    firstWords,
    words:
      first === last
        ? firstWords
        : `${SHORT.format(new Date(msOf(first)))} to ${LONG.format(new Date(msOf(last)))}`,
    short: withinPromise ? `Within ${within}` : `From ${SHORT.format(new Date(msOf(first)))}`,
    heading: withinPromise ? `Done within ${within}` : `Earliest start ${firstWords}`,
    tile: withinPromise
      ? { top: 'Within', num: priorityThrough === undefined ? `${HANDY_AI_WINDOW_DAYS}d` : '48h' }
      : { top: 'From', num: String(Number(first.slice(8))) },
  };
}

export function WeekWindow({ window }: { window: HandyAiWindow }) {
  const first = msOf(window.first);
  const last = msOf(window.last);
  const offered = new Set(window.days);
  // Whole weeks, Monday first, from the week of the first day to the week of the last.
  const start = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY_MS;
  const end = last + (6 - ((new Date(last).getUTCDay() + 6) % 7)) * DAY_MS;
  const days: number[] = [];
  for (let at = start; at <= end; at += DAY_MS) days.push(at);
  return (
    <section className="pk-window" aria-label={window.heading}>
      <p className="pk-window-head">
        <b>{window.heading}</b>
        <span>by {LONG.format(new Date(last))}</span>
      </p>
      <p className="pk-window-month" aria-hidden="true">
        {MONTH.format(new Date(first))}
        {MONTH.format(new Date(first)) !== MONTH.format(new Date(last))
          ? ` - ${MONTH.format(new Date(last))}`
          : ''}
      </p>
      <ol className="pk-window-grid">
        {HEADS.map((head, i) => (
          <li key={`h${i}`} className="pk-window-dow" aria-hidden="true">
            {head}
          </li>
        ))}
        {days.map((at) => {
          const iso = isoOf(at);
          const inside = offered.has(iso);
          // Each run of offered days is one outline, open at its first day and closed at its last.
          return (
            <li
              key={iso}
              data-in={inside ? 'true' : undefined}
              data-open={inside && !offered.has(isoOf(at - DAY_MS)) ? 'true' : undefined}
              data-close={inside && !offered.has(isoOf(at + DAY_MS)) ? 'true' : undefined}
              aria-label={`${LONG.format(new Date(at))}${inside ? ', in the window' : ''}`}
            >
              {NUM.format(new Date(at))}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
