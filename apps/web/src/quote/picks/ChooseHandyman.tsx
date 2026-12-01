/**
 * "How would you like it done?": each card is one whole choice, who, when and how much. With an
 * instant price the first card is Handy's own price on its soonest day, labelled with what it is best
 * at (soonest, cheapest), the handyman named once she books; up to three named offers fill in under
 * it as slim rows, soonest date first. A row shows his price, his day, one trust signal (his rating
 * and jobs, or New to Handy) and his free extra, and nothing else; that every handyman is vetted is
 * said once, under the divider.
 *
 * Sold fast-track (the founder's decision of 22 Nov 2026) the instant card is the fast-track price
 * and the divider says waiting saves; otherwise it reads as before.
 *
 * Where Priority is offered, Handy's card holds two promises with a price each, the standard window
 * and 48 hours, and no day to pick under either.
 *
 * The section decides nothing: the offers, their order's inputs, every price and every day are what
 * the API answered. It reports which card was tapped.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { Check, ChevronDown, Clock3, Lock, RotateCcw, ScanSearch, ShieldCheck, Zap } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { pounds } from '../format';
import { longDay, shortDay } from '../express/choice';
import '../express/express.css';
import { HANDY_AI_WINDOW_DAYS, type HandyAiWindow } from './WeekWindow';
import { Reviewing } from './Reviewing';
import { useHoldPlace } from './useHoldPlace';
import './picks.css';
import type { PicksModel } from './model';
import type { PickSelection } from './usePicks';

/** The icons of the instant price's promises. */
const TRUST_ICONS = {
  instant: Zap,
  confirmed: Clock3,
  fixed: Lock,
  rebook: RotateCcw,
  vetted: ShieldCheck,
  check: ScanSearch,
};
/** Priority's promise on Handy's card. */
export const PRIORITY_PROMISE = 'Priority · within 48 hours';

/** Priority on Handy's price: whether it is the one chosen, each promise's price, and a change. */
export interface PriorityPromise {
  on: boolean;
  /** Each price is null while the API is pricing it. */
  standardPence: number | null;
  pricePence: number | null;
  onChoose: (priority: boolean) => void;
}

/** The most named offers a job shows. */
const JOB_OFFER_CAP_SHOWN = 3;

/**
 * Handy's own price is named for the business and says nothing of what or who worked it out: AI is
 * named only to a customer who asks (the founder's choice of 30 Nov 2026).
 */
export const HANDY_PRICE_NAME = 'Handy’s fixed price';
/** An unsure scope's price is fixed only once her photos are checked, so its name does not say fixed. */
export const HANDY_PRICE_CHECK_NAME = 'Handy’s price';
export const handyPriceName = (checkFirst: boolean) =>
  checkFirst ? HANDY_PRICE_CHECK_NAME : HANDY_PRICE_NAME;
/** The range the handymen price within, on a job with no price of Handy's own to book. */
export const HANDY_GUIDE_NAME = 'Handy’s guide';
export const HANDY_PRICE_TAGLINE = 'Vetted local handymen';
/**
 * The founder's chosen words: they open like the privacy notice's section of the same heading, which
 * goes on to name the date option and how full the diary is.
 */
export const HOW_PRICED_WORDS =
  'Our systems work out your price automatically from the work itself: the kind of job and the time and materials it needs.';
/** What the lobby says while no handyman has priced yet. */
export const REVIEW_TITLE = 'Handymen are pricing your job';
/**
 * Under the lobby's animation: when prices come, honestly and with no clock. Handymen are on the
 * tools, so no countdown or timing promise is ever shown (the founder's decision of 23 Nov 2026).
 */
export const REVIEW_NOTE = 'Our handymen send their prices between jobs, usually the same day.';
/** The heading over the handymen's prices: they may come in lower or higher, sooner or later. */
export const LOBBY_TITLE = 'Prices from the Handy team';
/** Where a customer need not wait: the page and the message both bring her each price. */
export const MESSAGE_WORDS = 'We’ll message you when a price arrives, so you don’t need to wait here.';

/** "£30 less · 10 days later": a handyman's price and day against the instant price's, honestly either way. */
export function versusWords(
  offer: { pricePence: number; day: string },
  instant: { pricePence: number; day: string | null },
): string {
  const diff = offer.pricePence - instant.pricePence;
  const price = diff === 0 ? 'Same price' : `${pounds(Math.abs(diff))} ${diff < 0 ? 'less' : 'more'}`;
  if (!instant.day) return price;
  const days = Math.round(
    (Date.parse(`${offer.day}T12:00:00Z`) - Date.parse(`${instant.day}T12:00:00Z`)) / 86_400_000,
  );
  const when =
    days === 0
      ? 'same day'
      : `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} ${days > 0 ? 'later' : 'sooner'}`;
  return `${price} · ${when}`;
}
/** Said once for every handyman on the page, under the divider: each is vetted. */
export const VETTED_WORDS = 'Every handyman is ID-checked, insured and backed by Handy’s guarantee';
/** The one line "Why this price?" adds when sold fast-track. */
export const FAST_TRACK_WHY = 'Includes fast-track booking: book now, no waiting for quotes';

/** "Handy's guide for this job: £185 to £225". */
export const guideWords = (guide: NonNullable<PicksModel['guide']>) =>
  `Handy's guide for this job: ${pounds(guide.lowPence)} to ${pounds(guide.highPence)}`;

export function ChooseHandyman({
  picks,
  selection,
  windowOpen,
  why = null,
  lines = [],
  instantPricePence = null,
  instantWindow,
  priority = null,
  media = [],
}: {
  picks: PicksModel;
  selection: PickSelection;
  /**
   * The offer window has not ended: more prices may still come. Never shown as a time; the lobby
   * stands whatever it says while no handyman has priced.
   */
  windowOpen: boolean;
  /** The quote agent's own words on what the work is and why it costs what it does. */
  why?: string | null;
  /** The jobs the customer is keeping, as the price is built from them. */
  lines?: readonly WhyLine[];
  /** The instant price for the jobs she is keeping, as the page priced it: crossing one off moves it. */
  instantPricePence?: number | null;
  /**
   * The days the instant price would be booked on, as the API offers them (`handyAiWindow`): its
   * promise is worded from them. Null when no day is offered; absent where the page does not say.
   */
  instantWindow?: HandyAiWindow | null;
  /** Null where Priority is not offered: the card then has its one price. */
  priority?: PriorityPromise | null;
  /** Her own photos and videos of the job: the lobby's frames show them while it waits. */
  media?: NonNullable<QuotePageView['customerMedia']>;
}) {
  const offers = picks.offers;
  // The instant price's promise, only as far as the offered days keep it.
  const within = instantWindow === undefined || instantWindow?.withinPromise === true;
  const when = within
    ? `done within ${HANDY_AI_WINDOW_DAYS} days`
    : instantWindow
      ? `earliest start ${instantWindow.firstWords}`
      : null;
  const promise = !when
    ? 'No dates online yet: message us to book'
    : within
      ? `Book and ${when}`
      : `Book now, ${when}`;
  const fastTrack = picks.instant?.fastTrack ?? false;
  const { offer: selected, day: selectedDay } = selection;
  // With no day outside Priority's 48 hours, there is no standard promise to put beside it.
  const promises: CardPromise[] | undefined = priority
    ? [
        ...(instantWindow === null
          ? []
          : [
              {
                label: instantWindow?.short ?? `Within ${HANDY_AI_WINDOW_DAYS} days`,
                pricePence: priority.standardPence ?? picks.instant?.pricePence ?? instantPricePence ?? null,
                on: selected === null && !priority.on,
                onTap: () => {
                  selection.select(null);
                  if (priority.on) priority.onChoose(false);
                },
              },
            ]),
        {
          label: PRIORITY_PROMISE,
          pricePence: priority.pricePence,
          on: selected === null && priority.on,
          onTap: () => {
            selection.select(null);
            if (!priority.on) priority.onChoose(true);
          },
        },
      ]
    : undefined;
  const waiting = offers.length === 0;
  const lobby = useRef<HTMLUListElement>(null);
  useHoldPlace(lobby, true);
  return (
    <section className="pk" aria-labelledby="pk-title">
      <h2 id="pk-title" className="pk-cap">
        How would you like it done?
      </h2>
      <ul className="pk-list" aria-label="Handymen">
        {!picks.instant && picks.guide && (
          // No instant price on this job: its guide, which the handymen price within. Not bookable.
          <li>
            <div className="pk-card pk-ai-guide" role="note" aria-label={HANDY_GUIDE_NAME}>
              <div className="pk-head">
                <span className="pk-face" aria-hidden="true">
                  H
                </span>
                <div className="pk-who">
                  <p className="pk-name">{HANDY_GUIDE_NAME}</p>
                  <p className="pk-sub">
                    {pounds(picks.guide.lowPence)} to {pounds(picks.guide.highPence)}. Our handymen price
                    within it.
                  </p>
                </div>
              </div>
            </div>
          </li>
        )}
        {picks.instant && (
          <li>
            <Card
              on={selected === null}
              name={`${handyPriceName(picks.instant.checkFirst)}, ${
                priority?.on ? 'priority within 48 hours' : (when ?? 'no dates online yet')
              }`}
              title={handyPriceName(picks.instant.checkFirst)}
              pricePence={instantPricePence ?? picks.instant.pricePence}
              promises={promises}
              sub={HANDY_PRICE_TAGLINE}
              trust={
                picks.instant.checkFirst
                  ? // An unsure scope: the top of the guide, and her photos checked before anyone goes.
                    [
                      { icon: 'instant', text: promise },
                      { icon: 'check', text: 'Price confirmed after a photo check' },
                      { icon: 'fixed', text: 'Fixed price once confirmed' },
                      { icon: 'rebook', text: 'If we can’t make it, we rebook free' },
                    ]
                  : [
                      { icon: 'instant', text: promise },
                      { icon: 'confirmed', text: 'Handyman confirmed within 2 hours' },
                      { icon: 'fixed', text: 'Won’t change on the day' },
                      { icon: 'rebook', text: 'If we can’t make it, we rebook free' },
                    ]
              }
              picture={null}
              initial="H"
              onTap={() => selection.select(null)}
            >
              <WhyThisPrice why={why} lines={lines} fastTrack={fastTrack} />
            </Card>
          </li>
        )}
        {/* One open panel, always: until the first price it is the handymen at work on her job. */}
        <li className="pk-box-wrap">
          <ul ref={lobby} className="pk-box" aria-label={LOBBY_TITLE}>
            {offers.map((offer) => {
              const on = selected?.id === offer.id;
              // His held day until she picks another of his days on this row.
              const day = on && selectedDay ? selectedDay : offer.day;
              return (
                <li key={offer.id}>
                  <HandymanRow
                    on={on}
                    name={`${offer.firstName}, ${longDay(day)}`}
                    firstName={offer.firstName}
                    stars={offer.newToHandy || offer.rating === null ? 'New' : offer.rating.toFixed(1)}
                    pricePence={offer.pricePence}
                    extra={offer.freeExtra}
                    picture={offer.photoUrl}
                    initial={offer.firstName.charAt(0).toUpperCase()}
                    onTap={() => selection.select(offer.id, on ? day : undefined)}
                    off={offer.unbookable ? `${offer.firstName}’s price is for all your jobs` : null}
                  >
                    <DayChips
                      who={offer.firstName}
                      days={offer.days.map((d) => d.day)}
                      on={day}
                      onPick={(picked) => selection.select(offer.id, picked)}
                    />
                  </HandymanRow>
                </li>
              );
            })}
            {waiting && (
              <li>
                <Reviewing title={REVIEW_TITLE} note={REVIEW_NOTE} media={media} />
              </li>
            )}
            {/* After the first price, how many more may come; never when, and only while they may. */}
            {!waiting && windowOpen && offers.length < JOB_OFFER_CAP_SHOWN && (
              <li className="pk-loading" role="status">
                <span className="pk-loading-words">
                  {comingWords(JOB_OFFER_CAP_SHOWN - offers.length, offers.length)}
                  <span className="pk-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                </span>
              </li>
            )}
          </ul>
        </li>
      </ul>
    </section>
  );
}

/** One of the card's promises, as a row to choose it by. */
interface CardPromise {
  label: string;
  pricePence: number | null;
  on: boolean;
  onTap: () => void;
}

/** One whole choice: who, when and how much, in one tap; or one tap on a promise where it has two. */
function Card({
  on,
  name,
  title,
  pricePence,
  sub,
  extra,
  dateLine,
  versus,
  trust,
  promises,
  children,
  picture,
  initial,
  onTap,
}: {
  on: boolean;
  /** What a screen reader calls the card, beginning with who. */
  name: string;
  title: string;
  pricePence: number;
  sub: ReactNode;
  extra?: string;
  /** The day on a line of its own, under a title too long to share it. */
  dateLine?: string;
  /** His price and day against the instant price's: "£30 less · 10 days later". */
  versus?: string;
  /** Short promises with an icon each, in place of the line under the name: the instant price's. */
  trust?: { icon: keyof typeof TRUST_ICONS; text: string }[];
  /** Rows that take the place of the card's one price and its promise of when. */
  promises?: CardPromise[] | undefined;
  /** What sits inside the card under the choice itself: the instant price's reasons. */
  children?: ReactNode;
  /** His photo; null for the instant price and a handyman with none, who show the initial. */
  picture: string | null;
  initial: string;
  onTap: () => void;
}) {
  // The rows say when, so the list keeps only the other promises.
  const shownTrust = promises ? trust?.filter((item) => item.icon !== 'instant') : trust;
  const trustList = shownTrust && (
    <ul className="pk-trust">
      {shownTrust.map(({ icon, text }) => {
        const Icon = TRUST_ICONS[icon];
        return (
          <li key={text} data-icon={icon}>
            <Icon size={14} strokeWidth={2.4} aria-hidden="true" />
            {text}
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className="pk-card" data-on={on} data-compact={false}>
      <button type="button" className="pk-pick" aria-pressed={on} aria-label={name} onClick={onTap}>
        <div className="pk-head">
          <span className="pk-face" aria-hidden="true">
            {picture ? <img src={picture} alt="" /> : initial}
            <span className="pk-tick">{on && <Check size={11} strokeWidth={3.5} />}</span>
          </span>
          <div className="pk-who">
            <p className="pk-name">{title}</p>
            {dateLine && <p className="pk-day">{dateLine}</p>}
            {sub && <p className="pk-sub">{sub}</p>}
            {versus && <p className="pk-vs">{versus}</p>}
          </div>
          {!promises && <p className="pk-price">{pounds(pricePence)}</p>}
        </div>
        {!promises && trustList}
        {extra && <Extra extra={extra} />}
      </button>
      {promises && (
        <>
          <div className="pk-promises" role="radiogroup" aria-label={`${title}: how soon`}>
            {promises.map((promise) => (
              <button
                key={promise.label}
                type="button"
                role="radio"
                className="pk-promise"
                aria-checked={promise.on}
                onClick={promise.onTap}
              >
                <span className="pk-promise-ring" aria-hidden="true" />
                <span className="pk-promise-words">{promise.label}</span>
                <span className="pk-promise-price">
                  {promise.pricePence === null ? '…' : pounds(promise.pricePence)}
                </span>
              </button>
            ))}
          </div>
          {trustList}
        </>
      )}
      {children}
    </div>
  );
}

/**
 * A handyman's slim row: his name with his stars ("★ 4.9", or "★ New" for one new to Handy) on one
 * line, his days as chips directly under it, his price on the right and his free extra below. The
 * whole row picks him on the day lit; a chip picks him on that day.
 */
function HandymanRow({
  on,
  name,
  firstName,
  stars,
  pricePence,
  extra,
  picture,
  initial,
  onTap,
  children,
  off = null,
}: {
  /** Why he cannot be picked as things stand, said on his row in place of his free extra; null when he can. */
  off?: string | null;
  on: boolean;
  /** What a screen reader calls the row: who, and the day picked. */
  name: string;
  firstName: string;
  stars: string;
  pricePence: number;
  extra: string;
  picture: string | null;
  initial: string;
  onTap: () => void;
  /** His days, as chips. */
  children: ReactNode;
}) {
  return (
    <div className="pk-card" data-on={on} data-compact={true} data-off={off ? 'true' : undefined}>
      <div className="pk-head">
        <span className="pk-face" aria-hidden="true">
          {picture ? <img src={picture} alt="" /> : initial}
          <span className="pk-tick">{on && <Check size={11} strokeWidth={3.5} />}</span>
        </span>
        <div className="pk-who">
          {/* The row's one choice: stretched over the whole row, under his day chips. */}
          <button
            type="button"
            className="pk-pick pk-row-pick"
            aria-pressed={on}
            aria-label={off ? `${name}: ${off}` : name}
            aria-disabled={off ? true : undefined}
            onClick={off ? undefined : onTap}
          >
            <span className="pk-name">
              {firstName}
              <span className="pk-stars">★ {stars}</span>
            </span>
          </button>
          {children}
        </div>
        <p className="pk-price">{pounds(pricePence)}</p>
      </div>
      {off ? <p className="pk-off">{off}</p> : <Extra extra={extra} />}
    </div>
  );
}

function Extra({ extra }: { extra: string }) {
  return (
    <p className="pk-extra">
      <span>+ Free:</span> {extra}
    </p>
  );
}

/**
 * A handyman's free days from his diary, soonest first (his held day alone when he has no other): one line of small chips, scrolled sideways
 * when they overflow, never wrapped. His held day is lit until she picks another; a tap picks him on it.
 */
function DayChips({
  who,
  days,
  on,
  onPick,
}: {
  who: string;
  days: readonly string[];
  on: string;
  onPick: (day: string) => void;
}) {
  // The lit day is always in view: the row scrolls itself to it, sideways only.
  const row = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = row.current;
    const lit = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (list && lit)
      list.scrollLeft = Math.max(0, lit.offsetLeft - list.clientWidth / 2 + lit.offsetWidth / 2);
  }, [on]);
  return (
    <ul ref={row} className="pk-days" aria-label={`${who}’s days`}>
      {days.map((day) => (
        <li key={day}>
          <button
            type="button"
            className="pk-day-chip"
            aria-pressed={on === day}
            aria-label={`${longDay(day)} with ${who}`}
            onClick={() => onPick(day)}
          >
            {shortDay(day)}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** One job of the quote, as the reasons read it: what it is and what it takes, never what it costs. */
export interface WhyLine {
  key: string;
  description: string;
  steps?: string[];
  materials?: { name: string; quantity: number; estimate?: boolean; customerSupplies?: boolean }[];
  assumptions?: string[];
}

/** The promises every instant price carries. */
export const AI_PRICE_PROMISES = [
  'Fixed price: it will not change on the day',
  'Fix-it-free if anything is not right',
  'A vetted Handy handyman, insured to £2M',
];

/**
 * Why a customer can trust the instant price, opened from its card: what we understood of their job,
 * what is included, what is guaranteed and that it is worked out automatically. No figure, rate or
 * split of the price is shown, so Handy's rates are not given away.
 */
function WhyThisPrice({
  why,
  lines,
  fastTrack,
}: {
  why: string | null;
  lines: readonly WhyLine[];
  fastTrack: boolean;
}) {
  const [open, setOpen] = useState(false);
  const materials = lines.flatMap((line) => line.materials ?? []);
  return (
    <div className="pk-why">
      <button type="button" className="pk-why-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Why this price?
        <ChevronDown size={16} strokeWidth={2.5} aria-hidden="true" />
      </button>
      {open && (
        <div className="pk-why-body">
          <section aria-labelledby="pk-why-understood">
            <h3 id="pk-why-understood">What we understood</h3>
            {why?.split(/\n{2,}/).map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
            {fastTrack && <p>{FAST_TRACK_WHY}</p>}
            <ul>
              {lines.map((line) => {
                const detail = line.steps?.length ? line.steps : (line.assumptions ?? []);
                return (
                  <li key={line.key}>
                    <b>{line.description}</b>
                    {detail.length > 0 && `: ${detail.slice(0, 3).join('; ')}`}
                  </li>
                );
              })}
            </ul>
          </section>
          {materials.length > 0 && (
            <section aria-labelledby="pk-why-included">
              <h3 id="pk-why-included">What is included</h3>
              <ul>
                <li>
                  All materials supplied:{' '}
                  {materials
                    .map(
                      (m) =>
                        (m.quantity > 1 ? `${m.quantity} × ${m.name}` : m.name) +
                        (m.estimate ? ' (Estimate)' : '') +
                        (m.customerSupplies ? ' (You supply)' : ''),
                    )
                    .join(', ')}
                </li>
              </ul>
            </section>
          )}
          <section aria-labelledby="pk-why-guaranteed">
            <h3 id="pk-why-guaranteed">What is guaranteed</h3>
            <ul>
              {AI_PRICE_PROMISES.map((promise) => (
                <li key={promise}>{promise}</li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="pk-why-how">
            <h3 id="pk-why-how">How your price is worked out</h3>
            <p>{HOW_PRICED_WORDS}</p>
          </section>
        </div>
      )}
    </div>
  );
}

/**
 * What the loading line says of the places still open: at most three prices show, so it counts
 * down as they arrive. "Up to 3 prices coming", "Up to 2 more coming", "1 more may come".
 */
export function comingWords(open: number, arrived: number): string {
  if (open <= 0) return '';
  if (arrived === 0) return `Up to ${open} prices coming`;
  return open === 1 ? '1 more may come' : `Up to ${open} more coming`;
}
