/**
 * Which window the dates were looked for in ("We looked for dates this week"), and the way out of
 * it: a button that widens the window to the next one out. The API decides the window and keeps the
 * dates inside it; this only says so and posts the customer's choice. The answer is the whole page,
 * so it replaces the quote the page is showing.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { QuoteClient } from './api';
import { QUOTE_QUERY_KEY } from './express/useQuoteView';

type Window = NonNullable<QuotePageView['window']>;
type Urgency = Window['urgency'];

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const inWords = (day: string) => DAY.format(new Date(`${day}T12:00:00Z`));

/** What was searched, in the customer's words. Null when the window is any time: nothing to say. */
export function windowLine(window: Window): string | null {
  switch (window.urgency) {
    case 'urgent':
      return 'We looked for dates today and the next two days.';
    case 'this_week':
      return 'We looked for dates this week.';
    case 'next_two_weeks':
      return 'We looked for dates in the next two weeks.';
    case 'by_date':
      return `We looked for dates up to ${inWords(window.byDate ?? window.through)}.`;
    default:
      return null;
  }
}

/** The button that widens to a window: plain words for where it goes. */
export function widenLabel(to: Urgency, emphasised: boolean): string {
  if (emphasised && to !== 'flexible') return 'Later dates are free. Show them';
  if (emphasised) return 'Later dates are free. Show any date';
  switch (to) {
    case 'this_week':
      return 'Later this week is fine';
    case 'next_two_weeks':
      return 'Show the next two weeks';
    default:
      return 'Show any date';
  }
}

export function WindowNote({
  window,
  datesEmpty,
  client,
  className = '',
}: {
  window: QuotePageView['window'];
  datesEmpty: boolean;
  client: QuoteClient;
  className?: string;
}) {
  const queries = useQueryClient();
  const widen = useMutation({
    mutationFn: (to: Urgency) => client.widenWindow!({ to }),
    onSuccess: (view) => queries.setQueryData(QUOTE_QUERY_KEY, view),
  });
  if (!window) return null;
  const line = windowLine(window);
  const target = window.wider && client.widenWindow ? window.wider : null;
  if (!line && !target) return null;
  const emphasised = datesEmpty || window.laterDates;
  return (
    <div className={`ex-window ${className}`.trim()} aria-label="The dates we looked for" role="group">
      {line && <p className="ex-window-line">{line}</p>}
      {target && (
        <button
          type="button"
          className="ex-window-btn"
          data-emphasis={emphasised || undefined}
          disabled={widen.isPending}
          onClick={() => widen.mutate(target)}
        >
          {widenLabel(target, emphasised)}
        </button>
      )}
      {widen.isError && (
        <p role="alert" className="ex-window-line">
          We could not look further just now. Please try again.
        </p>
      )}
    </div>
  );
}
