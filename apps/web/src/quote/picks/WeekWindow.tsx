/**
 * Handy AI's promise on its booking sheet, drawn: a calendar of the weeks ahead with the next seven
 * days inside one outline, the window the job is done in. No single day is picked out. Dates only;
 * nothing here books or prices anything.
 */
import { HANDY_AI_WINDOW_DAYS } from '@handy-os/contracts';
import { useClock } from '../../lib/clock';
import './picks.css';

/** How many days Handy AI's price promises the job is done within: the one the desk names too. */
export { HANDY_AI_WINDOW_DAYS };

const DAY_MS = 86_400_000;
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

/** The window Handy AI's price promises, as dates: tomorrow to a week today. */
export function handyAiWindow(now: Date): { first: number; last: number; words: string } {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const first = today + DAY_MS;
  const last = today + HANDY_AI_WINDOW_DAYS * DAY_MS;
  return { first, last, words: `${SHORT.format(new Date(first))} to ${LONG.format(new Date(last))}` };
}

export function WeekWindow() {
  const { first, last } = handyAiWindow(useClock()());
  // Whole weeks, Monday first, from the week of tomorrow to the week of the window's last day.
  const start = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY_MS;
  const end = last + (6 - ((new Date(last).getUTCDay() + 6) % 7)) * DAY_MS;
  const days: number[] = [];
  for (let at = start; at <= end; at += DAY_MS) days.push(at);
  return (
    <section className="pk-window" aria-label={`Done within ${HANDY_AI_WINDOW_DAYS} days`}>
      <p className="pk-window-head">
        <b>Done within {HANDY_AI_WINDOW_DAYS} days</b>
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
          const inside = at >= first && at <= last;
          // One outline round the run, open at the line break so the two rows read as one.
          return (
            <li
              key={iso}
              data-in={inside ? 'true' : undefined}
              data-open={inside && at === first ? 'true' : undefined}
              data-close={inside && at === last ? 'true' : undefined}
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
