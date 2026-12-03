/**
 * The job card's last slide (the founder, 24 Nov 2026).
 *
 *   Your quote        on a job open for offers: his quote as Handy hands it over, with his name on it,
 *                     each part and the time he set, the materials and the way to change them, and
 *                     what he earns for the time. He does not see or set the customer's price: his
 *                     times set it. His day is the soonest his diary has and his free extra the first
 *                     on Handy's list. It is sent by sliding, and only once every part has his time
 *                     and his diary has a day; until then the slide says what to do.
 *   Check and claim   on a paid job: the same card with his pay and the customer's booked day (never
 *                     the price she paid), claimed by sliding. It needs no times.
 *
 * The materials are changed here, not on a part's slide: the contract ties a materials line to the
 * quote's line, not to a part's number, and what a change does is move the price.
 */
import type { FeedOfferRequest, FeedPicksView, FeedPostView } from '@handy-os/contracts';
import { ownMaterialsDeltaPence } from '@handy-os/domain';
import { useEffect, useRef, useState } from 'react';
import { useRoute } from '../../api/hooks';
import handyMark from '../../assets/handy-mark.png';
import {
  MaterialsBlock,
  MaterialsEditor,
  OFFER_REFUSALS,
  SLOT_WORDS,
  changedLines,
  costAsEdited,
  chargedFor,
  dayOf,
  pounds,
  type MaterialEdits,
} from '../FeedPicks';
import { hoursWords, partName, soldMinutes } from './shared';

type OfferDay = NonNullable<FeedPicksView['soonest']>;
/** The day his offer is for: the soonest his diary has for the job. */
export const offerDay = (picks: FeedPicksView): OfferDay | null => picks.soonest ?? picks.days?.[0] ?? null;

/** His changes to the materials and his free extra, kept by the card so a look back at a part does not lose them. */
export function useOfferDraft(picks: FeedPicksView) {
  const [edits, setEdits] = useState<MaterialEdits>({});
  // The first on Handy's list, until a handyman's own free extra is kept on his profile.
  const extra = picks.extras[0] ?? null;
  return { edits, setEdits, extra };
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

/** His offer as it stands: the price his times suggest, what it pays him, and what his materials changes do. */
export function offerOf(picks: FeedPicksView, offer: OfferDraft, totalMinutes: number) {
  const { minPence, maxPence } = picks.band;
  const low = Math.ceil(minPence / 100);
  const high = Math.max(low, Math.floor(maxPence / 100));
  const price = Math.min(high, Math.max(low, startingPounds(picks, totalMinutes)));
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
  /** His pay at a price, worked by the server for each whole pound of the range. */
  const payAt = (pounds: number): number | null => picks.band.payByPound?.[pounds - low] ?? null;
  return { low, high, price, delta, changed, markup, payAt, pricePence: price * 100 + delta };
}

/** A paid job in his words: his pay and the customer's booked day. Never the price she paid. */
export function ClaimWords({ picks }: { picks: FeedPicksView }) {
  return (
    <p className="fj-pay">
      {picks.urgent && <span className="hp-paid">Urgent</span>}
      {picks.priority && <span className="hp-paid">Priority</span>}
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
      <SlideTo words="Slide to claim" busy={busy} onDone={onClaim} />
      {refused && (
        <p className="hp-err" role="alert">
          {refused === 'taken' ? 'Somebody was first.' : 'That did not go through.'}
        </p>
      )}
    </div>
  );
}

/**
 * Slide to send: a thumb dragged to the end of its track, in place of a button a thumb can brush by
 * accident. Enter or Space does the same for a keyboard. It springs back if he lets go short.
 */
function SlideTo({ words, busy, onDone }: { words: string; busy: boolean; onDone: () => void }) {
  const track = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(0);
  const at = useRef(0);
  const drag = useRef<{ id: number; from: number; max: number } | null>(null);
  const move = (to: number) => {
    at.current = to;
    setX(to);
  };
  // Refused, or done: the thumb goes home.
  useEffect(() => {
    if (!busy) move(0);
  }, [busy]);
  const end = () => {
    const held = drag.current;
    drag.current = null;
    if (!held) return;
    if (at.current >= held.max * 0.9) {
      move(held.max);
      onDone();
    } else move(0);
  };
  return (
    <div className="fj-slideto" ref={track} data-busy={busy || undefined}>
      <span className="fj-slideto-words" style={{ opacity: Math.max(0, 1 - x / 110) }} aria-hidden="true">
        {words}
      </span>
      <button
        type="button"
        className="fj-slideto-thumb"
        aria-label={words}
        disabled={busy}
        style={{ transform: `translateX(${x}px)` }}
        onPointerDown={(event) => {
          if (busy) return;
          event.stopPropagation();
          const width = track.current?.clientWidth ?? 0;
          drag.current = {
            id: event.pointerId,
            from: event.clientX - at.current,
            max: Math.max(0, width - 60),
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const held = drag.current;
          if (!held || held.id !== event.pointerId) return;
          event.stopPropagation();
          move(Math.max(0, Math.min(held.max, event.clientX - held.from)));
        }}
        onPointerUp={(event) => {
          event.stopPropagation();
          end();
        }}
        onPointerCancel={end}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onDone();
        }}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          aria-hidden="true"
        >
          <path d="M5 12h14M13 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}

/**
 * The one slide after the parts on a job open for offers (the founder, 24 Nov 2026): his quote as
 * Handy would hand it over, with his name on it, his price on the tape, and a slide to send. His day
 * is the soonest his diary has and his free extra is the first on Handy's list: neither is asked for
 * here. A paid job keeps `Confirm`.
 */
/** A time the way he would say it: 150 is "2½ hours", 45 is "45 minutes". */
function spokenTime(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const whole = Math.floor(minutes / 60);
  const part = { 0: '', 15: '¼', 30: '½', 45: '¾' }[minutes % 60];
  if (part === undefined) return hoursWords(minutes);
  return `${whole}${part} ${whole === 1 && part === '' ? 'hour' : 'hours'}`;
}

export function QuoteSlide({
  post,
  picks,
  times,
  offer,
  busy,
  settling,
  refused,
  onSend,
  onTime,
}: {
  post: FeedPostView;
  picks: FeedPicksView;
  times: readonly (number | null)[];
  offer: OfferDraft;
  busy: boolean;
  /** His last time is still on its way to the server: the price it suggests comes back with it. */
  settling: boolean;
  refused: string | null;
  onSend: (body: FeedOfferRequest | null) => void;
  /** Take him to a part's slide, by its place in the post, to set its time. */
  onTime: (index: number) => void;
}) {
  const me = useRoute('me');
  const first = me.data?.displayName.trim().split(/\s+/)[0] ?? null;
  const missing = post.parts.filter((_, index) => times[index] == null);
  const total = soldMinutes(post.parts, times);
  const { price, delta, changed, markup, payAt } = offerOf(picks, offer, total);
  const { materials } = picks;
  const day = offerDay(picks);
  const extra = offer.extra;
  const partMinutes = times.filter((minutes): minutes is number => minutes != null);
  const pay = payAt(price);
  const ready = missing.length === 0 && day != null && extra != null;

  return (
    <>
      <div className="fj-body">
        <div className="fj-quote">
          <p className="fj-quote-brand">
            <img src={handyMark} alt="" />
            <b>{first ? `${first}'s quote` : 'Your quote'}</b>
          </p>
          <p className="fj-quote-job">{post.title}</p>
          <ol className="fj-quote-lines">
            {/* A line takes him back to its part, to see it again or change its time. */}
            {post.parts.map((part, index) => (
              <li key={part.part}>
                <button
                  type="button"
                  className="fj-quote-line"
                  aria-label={`${partName(part)}: ${times[index] != null ? hoursWords(times[index]) : 'no time'}. Go to this part`}
                  onClick={() => onTime(index)}
                >
                  <span>{partName(part)}</span>
                  <b>{times[index] != null ? hoursWords(times[index]) : 'No time'}</b>
                </button>
              </li>
            ))}
          </ol>
          {materials.lines.length > 0 && (
            <details className="fj-quote-mat">
              <summary>
                <svg
                  className="fj-quote-mat-icon"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 8l-9-5-9 5v8l9 5 9-5V8z" />
                  <path d="M3 8l9 5 9-5M12 13v8" />
                </svg>
                <span>Materials</span>
                <b>{pounds(costAsEdited(materials.lines, offer.edits))}</b>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  aria-hidden="true"
                >
                  <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              {markup != null ? (
                <MaterialsEditor
                  materials={materials}
                  edits={offer.edits}
                  setEdits={offer.setEdits}
                  compact
                />
              ) : (
                <MaterialsBlock materials={materials} paid={false} />
              )}
            </details>
          )}
          <div className="fj-quote-sum" aria-live="polite" aria-busy={settling || undefined}>
            <i className="fj-quote-sum-who" aria-hidden="true">
              {(first ?? 'H').slice(0, 1).toUpperCase()}
            </i>
            {total === 0 ? (
              <p className="fj-quote-sum-none">No time yet</p>
            ) : (
              <>
                {pay != null && (
                  <>
                    <p className="fj-quote-sum-cap">You earn</p>
                    <p className="fj-quote-sum-pay">{pounds(pay)}</p>
                  </>
                )}
                <p className="fj-quote-sum-time">
                  {pay != null && 'for '}
                  <b>{spokenTime(total)}</b>
                </p>
              </>
            )}
          </div>
        </div>
        {missing.length > 0 ? (
          // One tap takes him to the first part with no time (the founder, 24 Nov 2026), not a line telling him to swipe.
          <button
            type="button"
            className="fj-fix fj-fix-go"
            onClick={() => onTime(post.parts.indexOf(missing[0]!))}
          >
            <span aria-hidden="true">←</span>
            <b>
              {missing.length === 1
                ? `${partName(missing[0]!)} still needs a time`
                : `${missing.length} parts still need a time`}
            </b>
            <small>{missing.length === post.parts.length ? 'Go to the start' : 'Go and set it'}</small>
          </button>
        ) : (
          <>
            {!ready && (
              <p className="fj-fix" role="note">
                {!day
                  ? 'Your diary has no free day for this job in the next fortnight, so there is nothing to send yet.'
                  : 'There is no free extra to offer just now, so there is nothing to send yet.'}
              </p>
            )}
          </>
        )}
      </div>
      {ready && (
        <div className="fj-foot">
          <SlideTo
            words="Slide to send"
            busy={busy}
            onDone={() =>
              onSend({
                pricePence: price * 100 + delta,
                day: day.day,
                slot: day.slot,
                extra,
                // The job is sold as other parts than the post shows: his offer goes as it would with no times.
                ...(picks.suggest && picks.suggest.parts !== partMinutes.length ? {} : { partMinutes }),
                ...(changed.length > 0 ? { materials: changed } : {}),
              })
            }
          />
          {refused && (
            <p className="hp-err" role="alert">
              {OFFER_REFUSALS[refused] ?? 'That did not go in. Try again.'}
            </p>
          )}
        </div>
      )}
    </>
  );
}

/**
 * The last slide of a paid job (the founder, 24 Nov 2026): the job as Handy hands it over, his pay and
 * the day she booked, and a slide to claim. No button on page one: he swipes across to get here.
 */
export function ClaimSlide({
  post,
  picks,
  times,
  busy,
  refused,
  onClaim,
}: {
  post: FeedPostView;
  picks: FeedPicksView;
  times: readonly (number | null)[];
  busy: boolean;
  refused: string | null;
  onClaim: () => void;
}) {
  const me = useRoute('me');
  const first = me.data?.displayName.trim().split(/\s+/)[0] ?? null;
  const { materials } = picks;
  return (
    <>
      <div className="fj-body">
        <div className="fj-quote" role="group" aria-label="Your job">
          <p className="fj-quote-brand">
            <img src={handyMark} alt="" />
            <b>{first ? `${first}'s job` : 'Your job'}</b>
            <span>
              {['Paid', picks.priority && 'Priority', picks.urgent && 'urgent'].filter(Boolean).join(' · ')}
            </span>
          </p>
          <p className="fj-quote-job">{post.title}</p>
          <ol className="fj-quote-lines">
            {post.parts.map((part, index) => (
              <li key={part.part}>
                <span>{partName(part)}</span>
                {times[index] != null && <b>{hoursWords(times[index])}</b>}
              </li>
            ))}
          </ol>
          {materials.lines.length > 0 && (
            <details className="fj-quote-mat">
              <summary>
                <svg
                  className="fj-quote-mat-icon"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 8l-9-5-9 5v8l9 5 9-5V8z" />
                  <path d="M3 8l9 5 9-5M12 13v8" />
                </svg>
                <span>Materials</span>
                <b>{pounds(materials.costPence)}</b>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  aria-hidden="true"
                >
                  <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </summary>
              <MaterialsBlock materials={materials} paid />
            </details>
          )}
          <div className="fj-quote-sum">
            <i className="fj-quote-sum-who" aria-hidden="true">
              {(first ?? 'H').slice(0, 1).toUpperCase()}
            </i>
            <p className="fj-quote-sum-cap">You earn</p>
            <p className="fj-quote-sum-pay">{pounds(picks.handyPayPence)}</p>
            {picks.day && (
              <p className="fj-quote-sum-time">
                <b>
                  {dayOf(picks.day)}
                  {picks.slot ? `, ${SLOT_WORDS[picks.slot]}` : ''}
                </b>
              </p>
            )}
          </div>
        </div>
      </div>
      <ClaimFoot busy={busy} refused={refused} onClaim={onClaim} />
    </>
  );
}
