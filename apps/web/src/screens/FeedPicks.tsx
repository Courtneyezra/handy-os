/**
 * What a handyman can do about a job on the Feed under customer picks: put himself forward with his
 * own price inside Handy's range, claim a paid job, see what became of it, or drop a claim.
 *
 * The one bar sits under the tape, in thumb reach above the tabs; the price form and the drop
 * warning open as sheets over the post. Only a handyman eligible for the job has a `picks` on his
 * post, so for everyone else this renders nothing and the post is the timing post it always was.
 * The answers and refusals come from the API; nothing here decides who wins.
 *
 * Routes and the `picks` block are the contract's (`api-picks.ts`, `feedPutForward`, `feedClaim`,
 * `feedDrop`). A paid job shows his pay, never the job's price (the founder's decision).
 */
import type { FeedOfferRequest, FeedPicksView, FeedPostView, JobOfferOutcome } from '@handy-os/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiFailure } from '../api/client';
import { useApiClient } from '../api/hooks';
import { dayTimeLabel } from '../lib/format';

/** The customer's reason, in a word. */
export const REASON_WORDS: Record<JobOfferOutcome, string> = {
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
/** A day and the part of it: "Thu 3 Dec, morning". */
const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'all day' } as const;
const dayOf = (date: string) => DAY.format(new Date(`${date}T12:00:00Z`));

/** The three things he can do, each answered with the post as it now stands. */
type Action = { action: 'offer'; body: FeedOfferRequest } | { action: 'claim' } | { action: 'drop' };

function usePicksAction(postId: string) {
  const client = useApiClient();
  const queries = useQueryClient();
  const run = useMutation({
    mutationFn: (what: Action) => {
      const params = { postId };
      return what.action === 'offer'
        ? client.post('feedPutForward', params, what.body)
        : what.action === 'claim'
          ? client.post('feedClaim', params, {})
          : client.post('feedDrop', params, {});
    },
    // Done, or somebody was first and the job moved on: read what is true now.
    onSettled: () =>
      Promise.all([
        queries.invalidateQueries({ queryKey: ['feed'] }),
        queries.invalidateQueries({ queryKey: ['feedMine'] }),
      ]),
  });
  const refused = run.error instanceof ApiFailure ? run.error.code : null;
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

function OfferSheet({
  post,
  picks,
  onClose,
}: {
  post: FeedPostView;
  picks: FeedPicksView;
  onClose: () => void;
}) {
  const { run, refused } = usePicksAction(post.id);
  const { minPence, maxPence } = picks.band;
  const low = Math.ceil(minPence / 100);
  const high = Math.floor(maxPence / 100);
  const soonest = picks.soonest;
  // His pay at the price under the slider, worked by the server for each whole pound of the band.
  const payAt = (whole: number) => picks.band.payByPound?.[whole - Math.round(minPence / 100)] ?? null;
  const [price, setPrice] = useState(
    Math.min(high, Math.max(low, Math.round((picks.handyPricePence ?? (minPence + maxPence) / 2) / 100))),
  );
  const payNow = payAt(price);
  const [extra, setExtra] = useState<string | null>(picks.extras[0] ?? null);
  return (
    <Sheet label="Your price" onClose={onClose}>
      <div className="hp-form">
        <p className="hp-cap">Your price to the customer</p>
        <p className="hp-price" aria-live="polite">
          £{price}
        </p>
        <p className="hp-pay" aria-live="polite">
          to the customer
          {payNow != null && (
            <>
              {' '}
              · <b>{pounds(payNow)}</b> for you
            </>
          )}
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
              {dayOf(soonest.day)}, {SLOT_WORDS[soonest.slot]} <span>from your diary</span>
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

function DropSheet({
  postId,
  dropBars = true,
  onClose,
}: {
  postId: string;
  dropBars?: boolean;
  onClose: () => void;
}) {
  const { run, refused } = usePicksAction(postId);
  return (
    <Sheet label="Drop this job" onClose={onClose}>
      <div className="hp-form">
        <p className="hp-warn" role="note">
          {dropBars
            ? 'Drop this job within 48 hours of the visit and you cannot claim jobs for a week. The job goes back up as urgent.'
            : 'The job goes back up as urgent. Dropping within 48 hours of the visit would bar you from claiming for a week.'}
        </p>
        <button
          type="button"
          className="hp-go danger"
          disabled={run.isPending}
          onClick={() => run.mutate({ action: 'drop' }, { onSuccess: onClose })}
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
  const claim = usePicksAction(post.id);
  // Not eligible, or nothing to do with picks: the post is the timing post it always was.
  if (!picks || picks.why === 'not_eligible') return null;
  const offer = picks.yourOffer;

  if (picks.action === 'offer')
    return (
      <div className="hp-bar" role="group" aria-label="Offer on this job">
        <p>
          {picks.handyPricePence != null && (
            <>
              Handy&apos;s price <b>{pounds(picks.handyPricePence)}</b> ·{' '}
            </>
          )}
          range <b>{pounds(picks.band.minPence)}</b> to <b>{pounds(picks.band.maxPence)}</b>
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
          <b>{pounds(picks.handyPayPence)}</b> for you · {dayOf(picks.day)}
          {picks.slot ? `, ${SLOT_WORDS[picks.slot]}` : ''}
        </p>
        <button
          type="button"
          className="hp-go"
          disabled={claim.run.isPending}
          onClick={() => claim.run.mutate({ action: 'claim' })}
        >
          Claim this job
        </button>
        {claim.refused && (
          <small className="hp-err" role="alert">
            {claim.refused === 'taken'
              ? 'Somebody was first.'
              : claim.refused === 'awaiting_address'
                ? 'Waiting for the customer’s address.'
                : 'That did not go through.'}
          </small>
        )}
      </div>
    );

  // Paid, but no handyman goes before the customer's full address is in (23 Nov 2026).
  if (picks.why === 'awaiting_address')
    return (
      <div className="hp-bar" role="status" aria-label="Claim this job">
        <p>
          <span className="hp-paid">Paid</span>
          <b>{pounds(picks.handyPayPence)}</b> for you
          {picks.day ? ` · ${dayOf(picks.day)}` : ''}
        </p>
        <small>Waiting for the customer&apos;s address</small>
      </div>
    );

  if (picks.state === 'put_forward' && offer)
    return (
      <div className="hp-bar in" role="status" aria-label="Your offer">
        <p>
          <b>You are in.</b> {pounds(offer.pricePence)} to the customer · <b>{pounds(offer.payPence)}</b> for
          you · {dayOf(offer.day)}, {SLOT_WORDS[offer.slot]} · free: {offer.extra}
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
          <b>You claimed it.</b> Booked for {dayOf(picks.yourClaim.day)}, {SLOT_WORDS[picks.yourClaim.slot]} ·{' '}
          {pounds(picks.handyPayPence)} for you
        </p>
        <button type="button" className="hp-drop" onClick={() => setSheet('drop')}>
          Drop this job
        </button>
        {sheet === 'drop' && <DropSheet postId={post.id} onClose={() => setSheet(null)} />}
      </div>
    );

  if (picks.state === 'won' && offer)
    return (
      <div className="hp-bar won" role="status" aria-label="Booked">
        <p>
          <b>The customer picked you.</b> Booked for {dayOf(offer.day)}, {SLOT_WORDS[offer.slot]} ·{' '}
          {pounds(offer.pricePence)}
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

/**
 * "Drop this job" for a job he claimed, with the same warning wherever it is: on the Feed card and on
 * the job's own page. `postId` is the Feed post the claim was made on.
 */
export function DropClaim({ postId, dropBars }: { postId: string; dropBars: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="hp-drop" onClick={() => setOpen(true)}>
        Drop this job
      </button>
      {open && <DropSheet postId={postId} dropBars={dropBars} onClose={() => setOpen(false)} />}
    </>
  );
}
