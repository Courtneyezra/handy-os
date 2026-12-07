/**
 * An earlier time a handyman has free, asked of the customer of a flexible booking: yes or no, until
 * the time given. Only a yes moves anything, and the API decides whether it still stands.
 */
import type { QuotePicksView } from '@handy-os/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { QuoteFailure, type QuoteClient } from '../api';
import { bookingLabel } from '../format';
import './earlier-time.css';
import { PICKS_QUERY_KEY, picksQuery } from './usePicks';

type Earlier = NonNullable<QuotePicksView['earlier']>;

const UK_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hour: 'numeric',
  minute: '2-digit',
  hourCycle: 'h12',
});
/** "1pm" or "1.30pm", by the UK clock, as the message that asked wrote it. */
const ukClock = (instant: string) =>
  UK_CLOCK.format(new Date(instant)).replace(/\s/g, '').replace(':00', '').replace(':', '.');
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long' });

export function EarlierTime({ client }: { client: QuoteClient }) {
  const queries = useQueryClient();
  const read = useQuery({ ...picksQuery(client), select: (view) => view.earlier ?? null });
  /** What their answer came to, once the ask itself has gone from the page. */
  const [said, setSaid] = useState<string | null>(null);
  const answer = useMutation({
    mutationFn: ({ offerId, take }: { offerId: string; take: boolean }) =>
      client.answerEarlier!({ offerId, take }),
    onSuccess: async (view, { take }) => {
      setSaid(take ? 'Your job has moved to the earlier time.' : 'Your booking stays as it was.');
      queries.setQueryData(PICKS_QUERY_KEY, view);
      await queries.invalidateQueries({ queryKey: ['quote'] });
    },
    onError: async (error) => {
      if (!(error instanceof QuoteFailure && error.code === 'earlier_gone')) return;
      setSaid('That time has gone. Your booking has not changed.');
      await queries.invalidateQueries({ queryKey: PICKS_QUERY_KEY });
    },
  });
  const earlier: Earlier | null = client.answerEarlier ? (read.data ?? null) : null;
  if (said)
    return (
      <p className="eq-earlier eq-earlier-said" role="status">
        {said}
      </p>
    );
  if (!earlier) return null;
  const weekday = WEEKDAY.format(new Date(`${earlier.day}T12:00:00Z`));
  const give = (take: boolean) => answer.mutate({ offerId: earlier.offerId, take });
  return (
    <section className="eq-earlier" aria-labelledby="eq-earlier-title">
      <h3 id="eq-earlier-title">An earlier time is free</h3>
      <p>
        {earlier.handymanFirstName} can do your job on <b>{bookingLabel([earlier.day], earlier.slot)}</b>.
      </p>
      <p className="eq-earlier-terms">
        Say yes by {ukClock(earlier.answerBy)}. If you do not, nothing changes. Your price stays the same.
      </p>
      <button type="button" className="eq-earlier-yes" disabled={answer.isPending} onClick={() => give(true)}>
        Yes, take {weekday}
      </button>
      <button type="button" className="eq-earlier-no" disabled={answer.isPending} onClick={() => give(false)}>
        No, keep my booking
      </button>
      {answer.isError && (
        <p className="eq-earlier-terms" role="alert">
          That did not go through. Please try again.
        </p>
      )}
    </section>
  );
}
