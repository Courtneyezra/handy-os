/**
 * The job card's last slide: his times and their total, then what he sends. On a job open for offers
 * that is his price (starting from his own time at the suggested rate, inside Handy's range), his
 * soonest day and one free extra. On a paid job it is his pay and the customer's day, never the
 * price she paid. There is one button, and only once every part has his time; until then the slide
 * says which way to swipe to give the rest a time.
 *
 * The materials PR 289 lets him change are edited here, not on a part's slide: the contract ties a
 * materials line to the quote's line, not to a part's number, and what a change does is move the
 * price, which is on this slide.
 */
import type { FeedOfferRequest, FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { ownMaterialsDeltaPence } from '@handy-os/domain';
import { useState } from 'react';
import {
  MaterialsBlock,
  MaterialsEditor,
  OFFER_REFUSALS,
  SLOT_WORDS,
  changedLines,
  chargedFor,
  dayOf,
  pounds,
  type MaterialEdits,
} from '../FeedPicks';
import { timeWords } from '../QuoteTape';
import { hoursWords } from './shared';

/** The longest time for a part the offer route takes (`FeedOfferRequest.partMinutes`). */
const PART_MINUTES_MAX = 600;

/** The suggested labour rate, when the API sends one. Read with care: the field is newer than this screen. */
function suggestedRate(picks: FeedPicksView): number | null {
  const rate = (picks as { suggest?: { labourPencePerMinute?: unknown } | null }).suggest
    ?.labourPencePerMinute;
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : null;
}

/** What he has chosen for his offer, kept by the card so a look back at a part does not lose it. */
export function useOfferDraft(picks: FeedPicksView) {
  const [chosen, setChosen] = useState<number | null>(null);
  const [edits, setEdits] = useState<MaterialEdits>({});
  const [extra, setExtra] = useState<string | null>(picks.extras[0] ?? null);
  return { chosen, setChosen, edits, setEdits, extra, setExtra };
}
export type OfferDraft = ReturnType<typeof useOfferDraft>;

/**
 * The price his offer starts at, in whole pounds: his own time at the suggested rate plus the job's
 * materials as charged, kept inside his range. With no suggested rate, the middle of the range.
 */
export function startingPounds(picks: FeedPicksView, totalMinutes: number): number {
  const { minPence, maxPence } = picks.band;
  const low = Math.ceil(minPence / 100);
  const high = Math.floor(maxPence / 100);
  const rate = suggestedRate(picks);
  const { lines, markupBps } = picks.materials;
  const start =
    rate != null && totalMinutes > 0
      ? (totalMinutes * rate + (markupBps == null ? 0 : chargedFor(lines, {}, markupBps))) / 100
      : (minPence + maxPence) / 200;
  return Math.min(high, Math.max(low, Math.round(start)));
}

export function Confirm({
  post,
  picks,
  action,
  times,
  offer,
  busy,
  refused,
  onSend,
}: {
  post: FeedPostView;
  picks: FeedPicksView;
  action: 'offer' | 'claim';
  /** His time for each part, in the post's order; null where he has set none. */
  times: readonly (number | null)[];
  offer: OfferDraft;
  busy: boolean;
  /** The API's word for a refusal of what he last sent. */
  refused: string | null;
  /** His offer, or null for a claim. */
  onSend: (body: FeedOfferRequest | null) => void;
}) {
  const missing = post.parts.filter((_, index) => times[index] == null);
  const total = times.reduce<number>((sum, minutes) => sum + (minutes ?? 0), 0);
  const { minPence, maxPence } = picks.band;
  const low = Math.ceil(minPence / 100);
  const high = Math.floor(maxPence / 100);
  const price = offer.chosen ?? startingPounds(picks, total);
  // His pay at the price under the slider, worked by the server for each whole pound of the range.
  const pay = picks.band.payByPound?.[price - Math.round(minPence / 100)] ?? null;
  // Materials as he has them: the range is for Handy's, so his changes move the price by the whole-pound difference.
  const { materials, soonest } = picks;
  const changed = changedLines(materials.lines, offer.edits);
  const markup = materials.markupBps;
  const delta =
    markup == null || changed.length === 0
      ? 0
      : ownMaterialsDeltaPence(
          chargedFor(materials.lines, {}, markup),
          chargedFor(materials.lines, offer.edits, markup),
        );
  const partMinutes = times.filter((minutes): minutes is number => minutes != null);

  const list = (
    <ul className="fj-times" aria-label="Your times">
      {post.parts.map((part, index) => (
        <li key={part.part}>
          <span>{part.title}</span>
          <b>{times[index] != null ? timeWords(times[index]) : 'No time yet'}</b>
        </li>
      ))}
      <li className="total">
        <span>Total</span>
        <b>{total > 0 ? hoursWords(total) : 'No time yet'}</b>
      </li>
    </ul>
  );

  if (missing.length > 0)
    return (
      <div className="fj-body">
        <h2 className="fj-title">Check and send</h2>
        {list}
        <p className="fj-fix" role="note">
          <span aria-hidden="true">←</span>{' '}
          {missing.length === 1
            ? `${missing[0]!.title} still needs a time.`
            : `${missing.length} parts still need a time.`}{' '}
          Swipe right to go back, set {missing.length === 1 ? 'it' : 'them'} on the tape, and the button to
          send appears here.
        </p>
      </div>
    );

  if (action === 'claim')
    return (
      <>
        <div className="fj-body">
          <h2 className="fj-title">Check and claim</h2>
          {list}
          <p className="fj-pay">
            <span className="hp-paid">{picks.urgent ? 'Paid · urgent' : 'Paid'}</span>
            <b>{pounds(picks.handyPayPence)}</b> for you
          </p>
          <p className="fj-row">
            <span>Booked day</span>
            <b>
              {picks.day ? dayOf(picks.day) : ''}
              {picks.slot ? `, ${SLOT_WORDS[picks.slot]}` : ''}
            </b>
          </p>
          {materials.lines.length > 0 && (
            <details className="fj-fold">
              <summary>
                Materials at cost <b>{pounds(materials.costPence)}</b>
              </summary>
              <MaterialsBlock materials={materials} paid />
            </details>
          )}
        </div>
        <div className="fj-foot">
          <button type="button" className="hp-go" disabled={busy} onClick={() => onSend(null)}>
            Claim this job
          </button>
          {refused && (
            <p className="hp-err" role="alert">
              {refused === 'taken' ? 'Somebody was first.' : 'That did not go through.'}
            </p>
          )}
        </div>
      </>
    );

  return (
    <>
      <div className="fj-body">
        <h2 className="fj-title">Check and send</h2>
        {list}
        <p className="hp-cap">Your price to the customer</p>
        <p className="hp-price" aria-live="polite">
          {pounds(price * 100 + delta)}
        </p>
        <p className="hp-pay" aria-live="polite">
          to the customer
          {pay != null && (
            <>
              {' '}
              · <b>{pounds(pay)}</b> for you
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
          onChange={(event) => offer.setChosen(Number(event.target.value))}
        />
        <p className="hp-note">
          Handy&apos;s range: {pounds(minPence)} to {pounds(maxPence)}
        </p>
        {delta !== 0 && (
          <p className="hp-note" role="status">
            Materials changed: customer pays {pounds(price * 100 + delta)}
          </p>
        )}
        {materials.lines.length > 0 && (
          <details className="fj-fold">
            <summary>
              Materials at cost <b>{pounds(materials.costPence)}</b>
              {markup != null && <span> · change them</span>}
            </summary>
            {markup != null ? (
              <MaterialsEditor materials={materials} edits={offer.edits} setEdits={offer.setEdits} />
            ) : (
              <MaterialsBlock materials={materials} paid={false} />
            )}
          </details>
        )}
        <p className="fj-row">
          <span>Your day</span>
          {soonest ? (
            <b>
              {dayOf(soonest.day)}, {SLOT_WORDS[soonest.slot]} <small>from your diary</small>
            </b>
          ) : (
            <b>Your diary cannot take this job</b>
          )}
        </p>
        <p className="hp-cap" id={`fj-extra-${post.id}`}>
          Your free extra
        </p>
        <div className="hp-chips" role="radiogroup" aria-labelledby={`fj-extra-${post.id}`}>
          {picks.extras.map((item) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={offer.extra === item}
              className="hp-chip"
              onClick={() => offer.setExtra(item)}
            >
              {item}
            </button>
          ))}
        </div>
      </div>
      <div className="fj-foot">
        <button
          type="button"
          className="hp-go"
          disabled={busy || !soonest || offer.extra == null}
          onClick={() =>
            soonest &&
            offer.extra != null &&
            onSend({
              pricePence: price * 100 + delta,
              day: soonest.day,
              slot: soonest.slot,
              extra: offer.extra,
              // A part timed past the route's limit goes without the times, not with a wrong one.
              ...(partMinutes.every((minutes) => minutes <= PART_MINUTES_MAX) ? { partMinutes } : {}),
              ...(changed.length > 0 ? { materials: changed } : {}),
            })
          }
        >
          Send
        </button>
        {refused ? (
          <p className="hp-err" role="alert">
            {OFFER_REFUSALS[refused] ?? 'That did not go in. Try again.'}
          </p>
        ) : (
          <p className="hp-note">
            The customer picks from up to three of you. Your offer holds for 24 hours.
          </p>
        )}
      </div>
    </>
  );
}
