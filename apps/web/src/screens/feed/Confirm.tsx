/**
 * The job card's last slides. On a job open for offers there are two:
 *
 *   Your price and day   his price, starting from what his own times suggest and set on the same
 *                        tape as a time (whole pounds, the ends of Handy's range as the tape's ends),
 *                        with what he earns beside it; the materials and the way to change them; his
 *                        soonest day from his diary; his free extra. Letting go of this tape does not
 *                        move the card on: he may set the rest, then swipes.
 *   Check and send       a calm summary: his times and total, his price and what he earns, his day
 *                        and his free extra, and the one button. It is there only once every part
 *                        has his time and his diary has a day; until then the slide says what to do.
 *
 * A paid job has no price slide and needs no times: it is claimed from page one, with his pay and
 * the customer's booked day (never the price she paid), and the same claim is on the slide after
 * its parts for a handyman who timed them first.
 *
 * The materials are changed on the price slide, not on a part's: the contract ties a materials line
 * to the quote's line, not to a part's number, and what a change does is move the price.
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
import { Tape, timeWords, type TapeTick } from '../QuoteTape';
import { hoursWords } from './shared';

type OfferDay = NonNullable<FeedPicksView['soonest']>;
const sameDay = (a: OfferDay, b: OfferDay) => a.day === b.day && a.slot === b.slot;
const dayWordsOf = (at: OfferDay) => `${dayOf(at.day)}, ${SLOT_WORDS[at.slot]}`;

/** The days his diary has for the job, soonest first. An older API sends the soonest alone. */
const daysOf = (picks: FeedPicksView): OfferDay[] =>
  picks.days?.length ? picks.days : picks.soonest ? [picks.soonest] : [];

/** The day his offer is for: the one he chose while his diary still has it, else his soonest. */
export function offerDay(picks: FeedPicksView, offer: OfferDraft): OfferDay | null {
  const days = daysOf(picks);
  return (offer.day && days.find((free) => sameDay(free, offer.day!))) ?? days[0] ?? null;
}

/** What he has chosen for his offer, kept by the card so a look back at a part does not lose it. */
export function useOfferDraft(picks: FeedPicksView) {
  const [chosen, setChosen] = useState<number | null>(null);
  const [edits, setEdits] = useState<MaterialEdits>({});
  const [extra, setExtra] = useState<string | null>(picks.extras[0] ?? null);
  const [day, setDay] = useState<OfferDay | null>(null);
  return { chosen, setChosen, edits, setEdits, extra, setExtra, day, setDay };
}
export type OfferDraft = ReturnType<typeof useOfferDraft>;

/**
 * The price his offer starts at, in whole pounds, as the contract gives it (`FeedPicksView.suggest`):
 * Handy's price with its labour swapped for his own time at Handy's labour price per minute, kept
 * inside his range. So times that add up to Handy's start him on Handy's price. The suggestion comes
 * with the post once he has timed every part; until it does, and on a job Handy has no time for, the
 * middle of the range.
 */
export function startingPounds(picks: FeedPicksView, totalMinutes: number): number {
  const { minPence, maxPence } = picks.band;
  const low = Math.ceil(minPence / 100);
  const high = Math.floor(maxPence / 100);
  const rate = picks.suggest?.labourPencePerMinute ?? null;
  const start =
    picks.suggest && rate != null && picks.handyPricePence != null && totalMinutes > 0
      ? picks.handyPricePence - picks.suggest.handyLabourPence + Math.round(totalMinutes * rate)
      : (minPence + maxPence) / 2;
  return Math.min(high, Math.max(low, Math.round(start / 100)));
}

/** His offer as it stands: the price under the tape, what it pays him, and what his materials changes do. */
export function offerOf(picks: FeedPicksView, offer: OfferDraft, totalMinutes: number) {
  const { minPence, maxPence } = picks.band;
  const low = Math.ceil(minPence / 100);
  const high = Math.max(low, Math.floor(maxPence / 100));
  const price = Math.min(high, Math.max(low, offer.chosen ?? startingPounds(picks, totalMinutes)));
  // Materials as he has them: the range is for Handy's, so his changes move the price by the whole-pound difference.
  const { materials } = picks;
  const changed = changedLines(materials.lines, offer.edits);
  const markup = materials.markupBps;
  const delta =
    markup == null || changed.length === 0
      ? 0
      : ownMaterialsDeltaPence(
          chargedFor(materials.lines, {}, markup),
          chargedFor(materials.lines, offer.edits, markup),
        );
  /** His pay at a price on the tape, worked by the server for each whole pound of the range. */
  const payAt = (pounds: number): number | null => picks.band.payByPound?.[pounds - low] ?? null;
  return { low, high, price, delta, changed, markup, payAt, pricePence: price * 100 + delta };
}

/** How far apart two pounds sit on the price tape: the whole range is about one drag of the thumb. */
const poundPx = (low: number, high: number) => Math.min(14, Math.max(4, 300 / Math.max(1, high - low)));

export function PriceAndDay({
  post,
  picks,
  times,
  offer,
  settling,
}: {
  post: FeedPostView;
  picks: FeedPicksView;
  times: readonly (number | null)[];
  offer: OfferDraft;
  /** His last time is still on its way to the server: the price it suggests comes back with it. */
  settling: boolean;
}) {
  const total = times.reduce<number>((sum, minutes) => sum + (minutes ?? 0), 0);
  const { low, high, price, delta, markup, payAt } = offerOf(picks, offer, total);
  const { materials } = picks;
  const days = daysOf(picks);
  const day = offerDay(picks, offer);
  /** The price under the pointer while he drags. */
  const [live, setLive] = useState<number | null>(null);
  /** The one list of choices that is open: his days, or his free extras. */
  const [choosing, setChoosing] = useState<'day' | 'extra' | null>(null);
  const shown = live ?? price;
  const pay = payAt(shown);
  const px = poundPx(low, high);
  const steps = Array.from({ length: high - low + 1 }, (_, index) => low + index);
  // A label every ten pounds, or every twenty where tens would touch; the ends are always named.
  const every = px * 10 >= 44 ? 10 : 20;
  const tickOf = (pounds: number): TapeTick => {
    const end = pounds === low || pounds === high;
    const nearEnd = Math.min(pounds - low, high - pounds) * px < 40;
    return {
      weight: end || pounds % 10 === 0 ? 'major' : pounds % 5 === 0 ? 'half' : 'minor',
      label: end || (pounds % every === 0 && !nearEnd) ? `£${pounds}` : '',
    };
  };

  return (
    <div className="fj-body">
      <h2 className="fj-title">Your price and day</h2>
      <p className="hp-price" aria-live="polite" aria-busy={settling || undefined}>
        {pounds(shown * 100 + delta)}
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
      <div className="fj-tape fj-pricetape">
        <Tape
          name="Your price"
          value={price}
          steps={steps}
          offsetOf={(value) => (Math.min(high, Math.max(low, value)) - low) * px}
          tickOf={tickOf}
          wordsOf={(value) => `£${value}`}
          band={null}
          usual={null}
          disabled={false}
          onLive={setLive}
          onCommit={(value) => {
            setLive(null);
            offer.setChosen(value);
          }}
        />
      </div>
      <p className="hp-note">
        Handy&apos;s range: {pounds(low * 100)} to {pounds(high * 100)}
      </p>
      {delta !== 0 && (
        <p className="hp-note" role="status">
          Materials changed: customer pays {pounds(shown * 100 + delta)}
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
      {/* One line for the day he has chosen, his soonest to start with; his other free days open when he asks. */}
      <p className="fj-row">
        <span id={`fj-day-${post.id}`}>Your day</span>
        <b>{day ? dayWordsOf(day) : 'Your diary cannot take this job'}</b>
        {days.length > 1 && (
          <button
            type="button"
            className="fj-change"
            aria-label={choosing === 'day' ? 'Done choosing your day' : 'Change your day'}
            aria-expanded={choosing === 'day'}
            onClick={() => setChoosing((was) => (was === 'day' ? null : 'day'))}
          >
            {choosing === 'day' ? 'Done' : 'Change'}
          </button>
        )}
      </p>
      {choosing === 'day' && (
        <div className="hp-chips" role="radiogroup" aria-labelledby={`fj-day-${post.id}`}>
          {days.map((free) => (
            <button
              key={`${free.day}:${free.slot}`}
              type="button"
              role="radio"
              aria-checked={day != null && sameDay(free, day)}
              className="hp-chip"
              onClick={() => {
                offer.setDay(free);
                setChoosing(null);
              }}
            >
              {dayWordsOf(free)}
            </button>
          ))}
        </div>
      )}
      {/* One line for the extra he has chosen; the choices open only when he asks for them. */}
      <p className="fj-row">
        <span id={`fj-extra-${post.id}`}>Your free extra</span>
        <b>{offer.extra ?? 'None to offer'}</b>
        {picks.extras.length > 1 && (
          <button
            type="button"
            className="fj-change"
            aria-label={choosing === 'extra' ? 'Done choosing your free extra' : 'Change your free extra'}
            aria-expanded={choosing === 'extra'}
            onClick={() => setChoosing((was) => (was === 'extra' ? null : 'extra'))}
          >
            {choosing === 'extra' ? 'Done' : 'Change'}
          </button>
        )}
      </p>
      {choosing === 'extra' && (
        <div className="hp-chips" role="radiogroup" aria-labelledby={`fj-extra-${post.id}`}>
          {picks.extras.map((item) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={offer.extra === item}
              className="hp-chip"
              onClick={() => {
                offer.setExtra(item);
                setChoosing(null);
              }}
            >
              {item}
            </button>
          ))}
        </div>
      )}
      <p className="fj-hint">
        Swipe to check and send <span aria-hidden="true">→</span>
      </p>
    </div>
  );
}

/** A paid job in his words: his pay and the customer's booked day. Never the price she paid. */
export function ClaimWords({ picks }: { picks: FeedPicksView }) {
  return (
    <p className="fj-pay">
      <span className="hp-paid">{picks.urgent ? 'Paid · urgent' : 'Paid'}</span>
      <b>{pounds(picks.handyPayPence)}</b> for you
      {picks.day && (
        <span className="fj-payday">
          {dayOf(picks.day)}
          {picks.slot ? `, ${SLOT_WORDS[picks.slot]}` : ''}
        </span>
      )}
    </p>
  );
}

/** The claim, by the existing route: one tap, and the refusal in a word when somebody was first. */
export function ClaimFoot({
  busy,
  refused,
  onClaim,
}: {
  busy: boolean;
  refused: string | null;
  onClaim: () => void;
}) {
  return (
    <div className="fj-foot">
      <button type="button" className="hp-go" disabled={busy} onClick={onClaim}>
        Claim this job
      </button>
      {refused && (
        <p className="hp-err" role="alert">
          {refused === 'taken' ? 'Somebody was first.' : 'That did not go through.'}
        </p>
      )}
    </div>
  );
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
  const { price, changed, payAt, pricePence } = offerOf(picks, offer, total);
  const pay = payAt(price);
  const soonest = offerDay(picks, offer);
  const partMinutes = times.filter((minutes): minutes is number => minutes != null);
  const title = action === 'claim' ? 'Check and claim' : 'Check and send';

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

  // A paid job is claimed with or without his times: the first suitable handyman to claim gets it.
  if (action === 'claim')
    return (
      <>
        <div className="fj-body">
          <h2 className="fj-title">{title}</h2>
          {total > 0 && list}
          <ClaimWords picks={picks} />
          {picks.materials.lines.length > 0 && (
            <details className="fj-fold">
              <summary>
                Materials at cost <b>{pounds(picks.materials.costPence)}</b>
              </summary>
              <MaterialsBlock materials={picks.materials} paid />
            </details>
          )}
        </div>
        <ClaimFoot busy={busy} refused={refused} onClaim={() => onSend(null)} />
      </>
    );

  if (missing.length > 0)
    return (
      <div className="fj-body">
        <h2 className="fj-title">{title}</h2>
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

  const extra = offer.extra;
  return (
    <>
      <div className="fj-body">
        <h2 className="fj-title">{title}</h2>
        {list}
        <dl className="fj-sum" aria-label="Your offer">
          <div>
            <dt>Your price</dt>
            <dd>
              <b>{pounds(pricePence)}</b> <small>to the customer</small>
            </dd>
          </div>
          {pay != null && (
            <div>
              <dt>You earn</dt>
              <dd className="earn">
                <b>{pounds(pay)}</b>
              </dd>
            </div>
          )}
          <div>
            <dt>Your day</dt>
            <dd>
              <b>{soonest ? dayWordsOf(soonest) : 'No free day'}</b>
            </dd>
          </div>
          {extra != null && (
            <div>
              <dt>Free extra</dt>
              <dd>
                <b>{extra}</b>
              </dd>
            </div>
          )}
        </dl>
        {(!soonest || extra == null) && (
          <p className="fj-fix" role="note">
            {!soonest
              ? 'Your diary has no free day for this job in the next fortnight, so there is nothing to send yet.'
              : 'There is no free extra to offer just now, so there is nothing to send yet.'}
          </p>
        )}
      </div>
      {soonest && extra != null && (
        <div className="fj-foot">
          <button
            type="button"
            className="hp-go"
            disabled={busy}
            onClick={() =>
              onSend({
                pricePence,
                day: soonest.day,
                slot: soonest.slot,
                extra,
                // The job is sold as other parts than the post shows: his offer goes as it would with no times.
                ...(picks.suggest && picks.suggest.parts !== partMinutes.length ? {} : { partMinutes }),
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
      )}
    </>
  );
}
