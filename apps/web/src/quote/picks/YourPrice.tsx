/**
 * The customer-picks section with an instant price, under the page's centred price: her price is
 * the one the page leads with (the founder's decision of 27 Nov 2026), and the handymen's own
 * prices are a calm, optional bonus. She thinks she contacted a handyman; the page does not ask her
 * to understand a marketplace on first contact.
 *
 * - Under the centred price, while it is hers: two trust lines, the promise, Handy AI as a small
 *   byline only, and "How we priced this". Set on the price card itself, with no box of their own.
 * - While no handyman has priced: the handymen at work on her job, as before.
 * - Once they have: one panel of a fixed shape. At most one offer inline, the one that beats her
 *   price most (`bestAlternative`), and the rest folded into one line that opens every price.
 *
 * The section decides nothing: every price and day is the API's. It reports what was tapped.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Check, Clock3, Lock, RotateCcw, ScanSearch, ShieldCheck, Zap } from 'lucide-react';
import { useRef } from 'react';
import robot from '../../assets/robot-handyman.svg';
import { pounds } from '../format';
import { longDay } from '../express/choice';
import '../express/express.css';
import { bestAlternative, foldWords } from './alternative';
import { HANDY_AI_NAME, REVIEW_NOTE, REVIEW_TITLE } from './ChooseHandyman';
import type { PickOffer, PicksModel } from './model';
import { DayChips, Extra, HowWePriced, starsOf, versusWords, type WhyLine } from './parts';
import { Reviewing } from './Reviewing';
import { useHoldPlace } from './useHoldPlace';
import type { PickSelection } from './usePicks';
import { HANDY_AI_WINDOW_DAYS } from './WeekWindow';
import './picks.css';

/** The header while her price is selected: Handy's, with no robot and no "priced" mark. */
export const HANDY_HEADER = { name: 'Your quote from Handy', tagline: 'Vetted local handymen', initial: 'H' };
/** Under her name in the hero. */
export const PRICE_READY = 'your price is ready';
/** Her price, as the sheet of every price names it. */
export const YOUR_PRICE = 'Your price';
/** Who priced it, said small: Handy AI is the machinery, not the face. */
export const BYLINE = 'by Handy AI · done by our handymen';
/** What fixed means, said as part of the promise, with the check on arrival. */
export const PROMISE_WORDS =
  'Fixed if the job is as your photos show. Your handyman checks on arrival; anything different, he tells you first and you can say no.';
/** Over the one handyman's price shown inline. */
export const ALSO_TITLE = 'Also priced by a local handyman';
/** In the slot when every handyman's price is dearer and later than hers. */
export const NONE_BETTER = 'None beats your price so far.';
/** On the inline line once she has picked him: back to her own price. */
export const BACK_TO_YOURS = 'Back to your price';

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
/** On Handy AI's card: its price can be booked now, with no wait for anyone. */
export const READY_TO_BOOK = 'Ready to book';
/** Under Handy AI's name on its card. */
export const HANDY_AI_SUB = 'Priced your job · done by our vetted handymen';

/**
 * Handy AI's card, where the welcome gift used to sit under the centred price: who priced it, what
 * the price promises, and "How we priced this". Shown while her price is the one she has. It
 * is not a choice: the centred price above is hers, and Book books it.
 */
export function HandyAiCard({
  instant,
  why = null,
  lines = [],
}: {
  instant: NonNullable<PicksModel['instant']>;
  why?: string | null;
  lines?: readonly WhyLine[];
}) {
  return (
    <section className="pk-card pk-ai-card" aria-label={HANDY_AI_NAME} data-testid="your-price-details">
      <div className="pk-head">
        <span className="pk-face" aria-hidden="true">
          <img src={robot} alt="" />
        </span>
        <div className="pk-who">
          <p className="pk-name">
            {HANDY_AI_NAME}
            <span className="pk-ready">
              <Check size={10} strokeWidth={3.2} aria-hidden="true" />
              {READY_TO_BOOK}
            </span>
          </p>
          <p className="pk-sub">{HANDY_AI_SUB}</p>
        </div>
      </div>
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
        {/* The promise, as one more line of the list: no box of its own. */}
        <li data-icon="promise">
          <ShieldCheck size={14} strokeWidth={2.4} aria-hidden="true" />
          {PROMISE_WORDS}
        </li>
      </ul>
      <HowWePriced why={why} lines={lines} fastTrack={instant.fastTrack} />
    </section>
  );
}

export const defaultOf = (picks: PicksModel, pricePence: number) => ({
  pricePence,
  day: picks.instant?.days[0]?.day ?? null,
});

export function YourPrice({
  picks,
  selection,
  pricePence,
  media = [],
  fresh,
  onSeeAll,
}: {
  picks: PicksModel & { instant: NonNullable<PicksModel['instant']> };
  selection: PickSelection;
  /** Her price for the jobs she keeps, as the page priced it. */
  pricePence: number;
  /** Her own photos and videos of the job: the lobby's frames show them while it waits. */
  media?: NonNullable<QuotePageView['customerMedia']>;
  fresh?: ReadonlySet<string>;
  /** Open every price for her job. */
  onSeeAll: () => void;
}) {
  const { offers } = picks;
  const selected = selection.offer;
  const base = defaultOf(picks, pricePence);
  // The one shown inline: the handyman she picked, or the one who beats her price most.
  const inline = selected ?? bestAlternative(offers, base);
  const folded = offers.filter((offer) => offer.id !== inline?.id);
  const foldedFresh = folded.some((offer) => fresh?.has(offer.id));
  const panel = useRef<HTMLDivElement>(null);
  useHoldPlace(panel, true);
  return (
    <section className="pk pk-single" aria-label="Your price and the handymen’s">
      <div ref={panel}>
        {offers.length === 0 ? (
          // Until the first price: the handymen at work on her job, with no clock.
          <div className="pk-also">
            <Reviewing title={REVIEW_TITLE} note={REVIEW_NOTE} media={media} />
          </div>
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
      </div>
    </section>
  );
}

/**
 * One handyman's price on one line: his face, name and stars, his price, and how it compares with
 * hers. Inline it offers "Book {name} instead"; in the sheet the whole line picks him. Picked, it
 * opens his days and his free extra, and inline a way back to her own price.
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
          {inline && (
            <button type="button" className="pk-back" onClick={() => selection.select(null)}>
              {BACK_TO_YOURS}
            </button>
          )}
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
