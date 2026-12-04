/**
 * An earlier time on a flexible job: the times of theirs that start within two days, and the button
 * that asks the customer about one. Nothing moves without the customer's yes, so while an ask runs
 * this says until when.
 */
import type { FeedPicksView } from '@handy-os/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiFailure } from '../../api/client';
import { useApiClient } from '../../api/hooks';
import { SLOT_WORDS } from '../FeedPicks';
import { chipDay, ukClock, usePostUpdate, weekdayName } from './shared';

type GapView = NonNullable<FeedPicksView['gap']>;

const REFUSALS: Readonly<Record<string, string>> = {
  asked_today: 'This customer has been asked today.',
  outside_hours: 'Customers are asked between 8am and 8pm.',
  day_unavailable: 'That time has gone.',
  taken: 'Somebody else has this job now.',
};

export function GapAsked({ asked }: { asked: NonNullable<GapView['asked']> }) {
  return (
    <p className="hp-note" role="status">
      Asked about {weekdayName(asked.day)}, {SLOT_WORDS[asked.slot]}. The customer has until{' '}
      {ukClock(asked.answerBy)} to say yes. Nothing changes without it.
    </p>
  );
}

export function GapFoot({ postId, times }: { postId: string; times: GapView['times'] }) {
  const client = useApiClient();
  const queries = useQueryClient();
  const update = usePostUpdate();
  const ordered = [...times].sort((a, b) => a.day.localeCompare(b.day));
  /** The time they tapped; until they do, or once it has gone, the best of those offered. */
  const [tapped, setTapped] = useState<string | null>(null);
  const chosen = times.find((time) => time.day === tapped) ?? times[0]!;
  const ask = useMutation({
    mutationFn: () => client.post('feedOfferGap', { postId }, { day: chosen.day, slot: chosen.slot }),
    onSuccess: update,
    onSettled: () => queries.invalidateQueries({ queryKey: ['feed'] }),
  });
  const refused = ask.error instanceof ApiFailure ? ask.error.code : null;
  return (
    <>
      <p className="hp-note">You are free sooner. The customer has 2 hours to say yes.</p>
      <div className="fj-days" role="radiogroup" aria-label="Times you can offer">
        {ordered.map((time) => (
          <button
            key={time.day}
            type="button"
            role="radio"
            aria-checked={time.day === chosen.day}
            data-near={time.near || undefined}
            onClick={() => setTapped(time.day)}
          >
            {chipDay(time.day)}
          </button>
        ))}
      </div>
      <button type="button" className="fj-take" disabled={ask.isPending} onClick={() => ask.mutate()}>
        Ask about {weekdayName(chosen.day)}, {SLOT_WORDS[chosen.slot]}
      </button>
      {ask.isError && (
        <p className="hp-err" role="alert">
          {(refused && REFUSALS[refused]) ?? 'That did not go through.'}
        </p>
      )}
    </>
  );
}
