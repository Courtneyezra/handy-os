/**
 * What a handyman can do about a job on the Feed under customer picks: put himself forward with his
 * own price inside Handy's range, claim a paid job, see what became of it, or drop a claim.
 *
 * The one bar sits under the tape, in thumb reach above the tabs; the price form and the drop
 * warning open as sheets over the post. Only a handyman eligible for the job has a `picks` on his
 * post, so for everyone else this renders nothing and the post is the timing post it always was.
 * The answers and refusals come from the API; nothing here decides who wins.
 *
 * Built against stand-in routes (`POST /v1/feed/:postId/{offer,claim,drop}`) until `picks-claims`
 * lands the contract.
 */
import { FeedPostView, type FeedPicks, type PickOutcome } from '@handy-os/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiFailure } from '../api/client';
import { useApiClient } from '../api/hooks';
import { dayTimeLabel } from '../lib/format';

/** The customer's reason, in a word. */
export const REASON_WORDS: Record<PickOutcome, string> = {
  won: 'Customer chose you',
  sooner_date: 'Customer chose a sooner date',
  price: 'Customer chose a lower price',
  rating: 'Customer chose a higher rating',
  lapsed: 'Customer did not pick in time',
};

/** What a refused put-forward says, by the API's code. */
const OFFER_REFUSALS: Record<string, string> = {
  offers_full: 'Three offers are in already.',
  already_offered: 'You have already put yourself forward.',
  outside_band: 'Your price is outside Handy’s range.',
  day_unavailable: 'Your diary cannot take that day any more.',
  closed: 'The job has closed.',
  barred: 'You cannot take part just now.',
  not_eligible: 'This job is not one you can take.',
};

const pounds = (pence: number) => `£${(pence / 100).toFixed(pence % 100 ? 2 : 0)}`;
const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const dayOf = (date: string) => DAY.format(new Date(`${date}T12:00:00Z`));

/** The three things he can do, each posted to its own stand-in route and answered with the post. */
function usePicksAction(post: FeedPostView) {
  const client = useApiClient();
  const queries = useQueryClient();
  const base = `/v1/feed/${encodeURIComponent(post.id)}`;
  const run = useMutation({
    mutationFn: ({ action, body }: { action: 'offer' | 'claim' | 'drop'; body: unknown }) =>
      client.send(`${base}/${action}`, body, FeedPostView),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['feed'] }),
    // Somebody was first, or the job moved on: read the Feed again and show what is true now.
    onError: () => queries.invalidateQueries({ queryKey: ['feed'] }),
  });
  const refused = run.error instanceof ApiFailure ? (run.error.reason ?? run.error.code) : null;
  return { run, refused };
}

function Sheet({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  return (
    <div
      className="hf-sheetwrap"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <div className="hf-sheet hp-sheet" role="dialog" aria-modal="true" aria-label={label}>
        <header>
          <span>{label}</span>
          <button ref={close} type="button" aria-label={`Close ${label.toLowerCase()}`} onClick={onClose}>
            ×
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

function OfferSheet({ post, picks, onClose }: { post: FeedPostView; picks: FeedPicks; onClose: () => void }) {
  const { run, refused } = usePicksAction(post);
  const { minPence, maxPence } = picks.band;
  const low = Math.ceil(minPence / 100);
  const high = Math.floor(maxPence / 100);
  const soonest = picks.soonest;
  const [price, setPrice] = useState(Math.min(high, Math.max(low, Math.round(picks.handyPricePence / 100))));
  const [extra, setExtra] = useState<string | null>(picks.extras[0] ?? null);
  return (
    <Sheet label="Your price" onClose={onClose}>
      <div className="hp-form">
        <p className="hp-cap">Your price to the customer</p>
        <p className="hp-price" aria-live="polite">
          £{price}
        </p>
        <input
          type="range"
          aria-label="Your price"
          min={low}
          max={high}
          step={1}
          value={price}
          onChange={(event) => setPrice(Number(event.target.value))}
        />
        <p className="hp-note">
          Handy&apos;s range: {pounds(minPence)} to {pounds(maxPence)}
        </p>
        <p className="hp-cap">Your soonest date</p>
        <p className="hp-line">
          {soonest ? (
            <>
              {dayOf(soonest.day)} <span>from your diary</span>
            </>
          ) : (
            <span>Your diary cannot take this job</span>
          )}
        </p>
        <p className="hp-cap">Your free extra</p>
        <div className="hp-chips" role="radiogroup" aria-label="Your free extra">
          {picks.extras.map((item) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={extra === item}
              className="hp-chip"
              onClick={() => setExtra(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="hp-go"
          disabled={run.isPending || !soonest || extra == null}
          onClick={() =>
            soonest &&
            extra != null &&
            run.mutate(
              {
                action: 'offer',
                body: { pricePence: price * 100, day: soonest.day, slot: soonest.slot, extra },
              },
              { onSuccess: onClose },
            )
          }
        >
          Put me forward
        </button>
        {refused ? (
          <p className="hp-err" role="alert">
            {OFFER_REFUSALS[refused] ?? 'That did not go in. Try again.'}
          </p>
        ) : (
          <p className="hp-note" role="status">
            The customer picks from up to three of you. Your offer holds for 24 hours.
          </p>
        )}
      </div>
    </Sheet>
  );
}

function DropSheet({ post, onClose }: { post: FeedPostView; onClose: () => void }) {
  const { run, refused } = usePicksAction(post);
  return (
    <Sheet label="Drop this job" onClose={onClose}>
      <div className="hp-form">
        <p className="hp-warn" role="note">
          Drop this job within 48 hours of the visit and you cannot claim jobs for a week. The job goes back
          up as urgent.
        </p>
        <button
          type="button"
          className="hp-go danger"
          disabled={run.isPending}
          onClick={() => run.mutate({ action: 'drop', body: {} }, { onSuccess: onClose })}
        >
          Drop it
        </button>
        <button type="button" className="hp-keep" onClick={onClose}>
          Keep the job
        </button>
        {refused && (
          <p className="hp-err" role="alert">
            That did not go through. Try again.
          </p>
        )}
      </div>
    </Sheet>
  );
}

export function FeedPicksBar({ post }: { post: FeedPostView }) {
  const picks = post.picks;
  const [sheet, setSheet] = useState<'offer' | 'drop' | null>(null);
  const claim = usePicksAction(post);
  // Not eligible, or nothing to do with picks: the post is the timing post it always was.
  if (!picks || picks.why === 'not_eligible') return null;
  const offer = picks.yourOffer;

  if (picks.action === 'offer')
    return (
      <div className="hp-bar" role="group" aria-label="Offer on this job">
        <p>
          Handy&apos;s range <b>{pounds(picks.band.minPence)}</b> to <b>{pounds(picks.band.maxPence)}</b>
        </p>
        <button type="button" className="hp-go" onClick={() => setSheet('offer')}>
          Put yourself forward
        </button>
        {sheet === 'offer' && <OfferSheet post={post} picks={picks} onClose={() => setSheet(null)} />}
      </div>
    );

  if (picks.action === 'claim' && picks.day)
    return (
      <div className="hp-bar" role="group" aria-label="Claim this job">
        <p>
          <span className="hp-paid">{picks.urgent ? 'Paid · urgent' : 'Paid'}</span>
          <b>{pounds(picks.handyPricePence)}</b> · {dayOf(picks.day)}
        </p>
        <button
          type="button"
          className="hp-go"
          disabled={claim.run.isPending}
          onClick={() => claim.run.mutate({ action: 'claim', body: {} })}
        >
          Claim this job
        </button>
        {claim.refused && (
          <small className="hp-err" role="alert">
            {claim.refused === 'taken' ? 'Somebody was first.' : 'That did not go through.'}
          </small>
        )}
      </div>
    );

  if (picks.state === 'put_forward' && offer)
    return (
      <div className="hp-bar in" role="status" aria-label="Your offer">
        <p>
          <b>You are in.</b> {pounds(offer.pricePence)} · {dayOf(offer.day)} · free: {offer.extra}
        </p>
        <small>
          Holds until {dayTimeLabel(offer.expiresAt)}. We will tell you if the customer picks you.
        </small>
      </div>
    );

  if (picks.barredUntil)
    return (
      <div className="hp-bar quiet" role="status">
        <p>You can claim jobs again from {dayTimeLabel(picks.barredUntil)}.</p>
      </div>
    );

  if (picks.state === 'claimed' && picks.yourClaim)
    return (
      <div className="hp-bar won" role="status" aria-label="Booked">
        <p>
          <b>You claimed it.</b> Booked for {dayOf(picks.yourClaim.day)} · {pounds(picks.handyPricePence)}
        </p>
        <button type="button" className="hp-drop" onClick={() => setSheet('drop')}>
          Drop this job
        </button>
        {sheet === 'drop' && <DropSheet post={post} onClose={() => setSheet(null)} />}
      </div>
    );

  if (picks.state === 'won' && offer)
    return (
      <div className="hp-bar won" role="status" aria-label="Booked">
        <p>
          <b>The customer picked you.</b> Booked for {dayOf(offer.day)} · {pounds(offer.pricePence)}
        </p>
      </div>
    );

  if (picks.state === 'not_picked' || picks.state === 'lapsed') {
    const outcome = offer?.outcome ?? (picks.state === 'lapsed' ? 'lapsed' : null);
    return (
      <div className="hp-bar quiet" role="status">
        <p>
          <b>{picks.state === 'lapsed' ? 'Your offer ran out' : 'Not picked'}</b>
          {offer?.wonBy ? ` · ${offer.wonBy} got it` : ''}
        </p>
        {outcome && <small>{REASON_WORDS[outcome]}</small>}
      </div>
    );
  }

  if (picks.state === 'taken')
    return (
      <div className="hp-bar quiet" role="status">
        <p>
          <b>Taken</b> · another handyman has it
        </p>
      </div>
    );

  return null;
}
