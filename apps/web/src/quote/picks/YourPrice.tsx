/**
 * The customer-picks section with an instant price: one price chosen for her, and the handymen's
 * own prices as a calm, optional bonus (the founder's decision of 27 Nov 2026). She thinks she
 * contacted a handyman; the page does not ask her to understand a marketplace on first contact.
 *
 * - Her price, selected by default: the job, the price, what it takes to book, two trust lines and
 *   the promise. Handy AI appears only as its small byline and inside "How we priced this".
 * - While no handyman has priced: one quiet line that they may, and that we will message her.
 * - Once they have: one panel of a fixed shape. At most one offer inline, the one that beats her
 *   price most (`bestAlternative`), and the rest folded into one line that opens every price. Her
 *   price never changes or moves as offers arrive.
 *
 * The section decides nothing: every price and day is the API's. It reports what was tapped.
 */
import { Check, Clock3, Lock, RotateCcw, ScanSearch, ShieldCheck, Zap } from 'lucide-react';
import { useRef } from 'react';
import robot from '../../assets/robot-handyman.svg';
import { pounds } from '../format';
import { longDay } from '../express/choice';
import '../express/express.css';
import { bestAlternative, foldWords } from './alternative';
import type { PickOffer, PicksModel } from './model';
import { DayChips, Extra, HowWePriced, starsOf, versusWords, type WhyLine } from './parts';
import { useHoldPlace } from './useHoldPlace';
import type { PickSelection } from './usePicks';
import { HANDY_AI_WINDOW_DAYS } from './WeekWindow';
import './picks.css';

/** The header while her price is selected: Handy's, with no robot and no "priced" mark. */
export const HANDY_HEADER = { name: 'Your quote from Handy', tagline: 'Vetted local handymen', initial: 'H' };
/** Under her name in the hero. */
export const PRICE_READY = 'your price is ready';
/** The card's label. */
export const YOUR_PRICE = 'Your price';
/** Who priced it, said small: Handy AI is the machinery, not the face. */
export const BYLINE = 'by Handy AI · done by our handymen';
/** What fixed means, said as part of the promise, with the check on arrival. */
export const PROMISE_WORDS =
  'Fixed if the job is as your photos show. Your handyman checks on arrival; anything different, he tells you first and you can say no.';
/** While no handyman has priced: no animation, no clock, one quiet line. */
export const MAY_ALSO_WORDS =
  'Our handymen may also send their own price between jobs. We’ll message you if they do.';
/** Over the one handyman's price shown inline. */
export const ALSO_TITLE = 'Also priced by a local handyman';
/** In the slot when every handyman's price is dearer and later than hers. */
export const NONE_BETTER = 'None beats your price so far.';
/** "Book now, or take your time. Your price is held till Thu 11:00." */
export const heldWords = (heldUntil: string) =>
  `Book now, or take your time. Your price is held till ${heldUntil}.`;

const TRUST_ICONS = {
  instant: Zap,
  confirmed: Clock3,
  fixed: Lock,
  rebook: RotateCcw,
  check: ScanSearch,
};
type Trust = { icon: keyof typeof TRUST_ICONS; text: string };
const TRUST: Trust[] = [
  { icon: 'instant', text: `No visit needed · done within ${HANDY_AI_WINDOW_DAYS} days` },
  { icon: 'confirmed', text: 'A vetted local handyman, confirmed within 2 hours' },
];
/** An unsure scope: the top of the guide, and her photos checked before anyone goes. */
const TRUST_CHECK_FIRST: Trust[] = [
  { icon: 'instant', text: `Book and done within ${HANDY_AI_WINDOW_DAYS} days` },
  { icon: 'check', text: 'Price confirmed after a photo check' },
  { icon: 'fixed', text: 'Fixed price once confirmed' },
  { icon: 'rebook', text: 'If we can’t make it, we rebook free' },
];

/** Her default as the alternatives are measured against it: its price for the jobs she keeps, and its soonest day. */
export const defaultOf = (picks: PicksModel, pricePence: number) => ({
  pricePence,
  day: picks.instant?.days[0]?.day ?? null,
});

export function YourPrice({
  picks,
  selection,
  jobTitle,
  pricePence,
  todayPence,
  why = null,
  lines = [],
  fresh,
  heldUntil,
  onSeeAll,
}: {
  picks: PicksModel & { instant: NonNullable<PicksModel['instant']> };
  selection: PickSelection;
  jobTitle: string;
  /** Her price for the jobs she keeps, as the page priced it. */
  pricePence: number;
  /** What she pays today to book it; null when she is paying in full. */
  todayPence: number | null;
  why?: string | null;
  lines?: readonly WhyLine[];
  fresh?: ReadonlySet<string>;
  /** When her price stops being held, as she reads it ("Thu 11:00"); null when it is not. */
  heldUntil: string | null;
  /** Open every price for her job. */
  onSeeAll: () => void;
}) {
  const { instant, offers } = picks;
  const selected = selection.offer;
  const on = selected === null;
  const base = defaultOf(picks, pricePence);
  // The one shown inline: the handyman she picked, or the one who beats her price most.
  const inline = selected ?? bestAlternative(offers, base);
  const folded = offers.filter((offer) => offer.id !== inline?.id);
  const foldedFresh = folded.some((offer) => fresh?.has(offer.id));
  const panel = useRef<HTMLDivElement>(null);
  useHoldPlace(panel, true);
  return (
    <section className="pk pk-single" aria-label="Your price and the handymen’s">
      <div className="pk-card pk-default" data-on={on}>
        <button
          type="button"
          className="pk-pick"
          aria-pressed={on}
          aria-label={`${YOUR_PRICE}, ${pounds(pricePence)}, done within ${HANDY_AI_WINDOW_DAYS} days`}
          onClick={() => selection.select(null)}
        >
          <span className="pk-default-cap">
            <span className="pk-default-tick" aria-hidden="true">
              {on && <Check size={11} strokeWidth={3.5} />}
            </span>
            {YOUR_PRICE}
          </span>
          <span className="pk-default-head">
            <span className="pk-default-title">{jobTitle}</span>
            <span className="pk-default-price">{pounds(pricePence)}</span>
          </span>
          <span className="pk-default-fixed">
            <b>{instant.checkFirst ? 'Fixed once checked.' : 'Fixed price.'}</b>
            {todayPence !== null && <> Just {pounds(todayPence)} to book today.</>}
          </span>
          <ul className="pk-trust">
            {(instant.checkFirst ? TRUST_CHECK_FIRST : TRUST).map(({ icon, text }) => {
              const Icon = TRUST_ICONS[icon];
              return (
                <li key={text} data-icon={icon}>
                  <Icon size={14} strokeWidth={2.4} aria-hidden="true" />
                  {text}
                </li>
              );
            })}
          </ul>
        </button>
        <p className="pk-promise">
          <ShieldCheck size={16} strokeWidth={2.2} aria-hidden="true" />
          <span>{PROMISE_WORDS}</span>
        </p>
        <p className="pk-byline">
          <img src={robot} alt="" aria-hidden="true" />
          {BYLINE}
        </p>
        <HowWePriced why={why} lines={lines} fastTrack={instant.fastTrack} />
      </div>

      <div ref={panel}>
        {offers.length === 0 ? (
          <p className="pk-may">{MAY_ALSO_WORDS}</p>
        ) : (
          <section className="pk-also" aria-labelledby="pk-also-title">
            <h3 id="pk-also-title" className="pk-also-cap">
              {ALSO_TITLE}
            </h3>
            <div className="pk-also-slot">
              {inline ? (
                <OfferLine
                  key={inline.id}
                  offer={inline}
                  base={base}
                  selection={selection}
                  isNew={fresh?.has(inline.id) ?? false}
                  inline
                />
              ) : (
                <p className="pk-also-none">{NONE_BETTER}</p>
              )}
            </div>
            {folded.length > 0 ? (
              <button type="button" className="pk-fold" onClick={onSeeAll}>
                <span>{foldWords(folded.length, Boolean(inline))}</span>
                {foldedFresh && <span className="pk-new">Just in</span>}
                <span className="pk-fold-all">See all</span>
              </button>
            ) : (
              // The panel keeps its shape with one price or three.
              <p className="pk-fold" data-empty="true" aria-hidden="true" />
            )}
          </section>
        )}
        {heldUntil && <p className="pk-held">{heldWords(heldUntil)}</p>}
      </div>
    </section>
  );
}

/**
 * One handyman's price on one line: his face, name and stars, his price, and how it compares with
 * hers. Inline it offers "Book {name} instead"; in the sheet the whole line picks him. Picked, it
 * opens his days and his free extra.
 */
export function OfferLine({
  offer,
  base,
  selection,
  isNew,
  inline = false,
}: {
  offer: PickOffer;
  base: { pricePence: number };
  selection: PickSelection;
  isNew: boolean;
  inline?: boolean;
}) {
  const on = selection.offer?.id === offer.id;
  const day = on && selection.day ? selection.day : offer.day;
  const off = offer.unbookable ? `${offer.firstName}’s price is for all your jobs` : null;
  const name = `${offer.firstName}, ${longDay(day)}`;
  const pick = () => selection.select(offer.id, on ? day : undefined);
  const who = (
    <span className="pk-name">
      {offer.firstName}
      <span className="pk-stars">★ {starsOf(offer)}</span>
      {isNew && <span className="pk-new">Just in</span>}
    </span>
  );
  return (
    <div
      className="pk-card pk-line"
      data-compact={true}
      data-on={on}
      data-off={off ? 'true' : undefined}
      data-new={isNew ? 'true' : undefined}
    >
      <div className="pk-head">
        <span className="pk-face" aria-hidden="true">
          {offer.photoUrl ? <img src={offer.photoUrl} alt="" /> : offer.firstName.charAt(0).toUpperCase()}
          <span className="pk-tick">{on && <Check size={11} strokeWidth={3.5} />}</span>
        </span>
        <div className="pk-who">
          {inline ? (
            <p className="pk-line-name">{who}</p>
          ) : (
            <button
              type="button"
              className="pk-pick pk-row-pick"
              aria-pressed={on}
              aria-label={off ? `${name}: ${off}` : name}
              aria-disabled={off ? true : undefined}
              onClick={off ? undefined : pick}
            >
              {who}
            </button>
          )}
          <p className="pk-vs">{versusWords(offer, base)} · same guarantee</p>
        </div>
        <p className="pk-price">{pounds(offer.pricePence)}</p>
      </div>
      {off ? (
        <p className="pk-off">{off}</p>
      ) : on ? (
        <>
          <DayChips
            who={offer.firstName}
            days={offer.days.map((d) => d.day)}
            on={day}
            onPick={(picked) => selection.select(offer.id, picked)}
          />
          <Extra extra={offer.freeExtra} />
        </>
      ) : (
        inline && (
          <button type="button" className="pk-instead" onClick={pick}>
            Book {offer.firstName} instead
          </button>
        )
      )}
    </div>
  );
}
