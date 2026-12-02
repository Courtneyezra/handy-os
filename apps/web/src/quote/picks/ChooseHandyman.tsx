/**
 * "How would you like it done?": Handy's own price on its soonest day, the handyman named once she
 * books. Where Priority is offered, the card holds two promises with a price each, the standard
 * window and 48 hours, and no day to pick under either. A job with no price to book shows Handy's
 * guide range alone.
 *
 * The section decides nothing: every price and every day are what the API answered.
 */
import { Check, ChevronDown, Clock3, Lock, RotateCcw, ScanSearch, ShieldCheck, Zap } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { pounds } from '../format';
import '../express/express.css';
import { HANDY_AI_WINDOW_DAYS, type HandyAiWindow } from './WeekWindow';
import './picks.css';
import type { PicksModel } from './model';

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
  /** Null while the API is pricing it. */
  standardPence: number | null;
  pricePence: number;
  onChoose: (priority: boolean) => void;
}

/**
 * Handy's own price is named for the business and says nothing of what or who worked it out: AI is
 * named only to a customer who asks (the founder's choice of 30 Nov 2026).
 */
export const HANDY_PRICE_NAME = 'Handy’s fixed price';
/** An unsure scope's price is fixed only once her photos are checked, so its name does not say fixed. */
export const HANDY_PRICE_CHECK_NAME = 'Handy’s price';
export const handyPriceName = (checkFirst: boolean) =>
  checkFirst ? HANDY_PRICE_CHECK_NAME : HANDY_PRICE_NAME;
/** The range shown on a job with no price of Handy's own to book. */
export const HANDY_GUIDE_NAME = 'Handy’s guide';
export const HANDY_PRICE_TAGLINE = 'Vetted local handymen';
/**
 * The founder's chosen words: they open like the privacy notice's section of the same heading, which
 * goes on to name the date option and how full the diary is.
 */
export const HOW_PRICED_WORDS =
  'Our systems work out your price automatically from the work itself: the kind of job and the time and materials it needs.';
/** The one line "Why this price?" adds when sold fast-track. */
export const FAST_TRACK_WHY = 'Includes fast-track booking: book now, no waiting for quotes';

export function ChooseHandyman({
  picks,
  why = null,
  lines = [],
  instantPricePence = null,
  instantWindow,
  priority = null,
}: {
  picks: PicksModel;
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
}) {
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
  // With no day outside Priority's 48 hours, there is no standard promise to put beside it.
  const promises: CardPromise[] | undefined = priority
    ? [
        ...(instantWindow === null
          ? []
          : [
              {
                label: instantWindow?.short ?? `Within ${HANDY_AI_WINDOW_DAYS} days`,
                pricePence: priority.standardPence ?? picks.instant?.pricePence ?? instantPricePence ?? null,
                on: !priority.on,
                onTap: () => {
                  if (priority.on) priority.onChoose(false);
                },
              },
            ]),
        {
          label: PRIORITY_PROMISE,
          pricePence: priority.pricePence,
          on: priority.on,
          onTap: () => {
            if (!priority.on) priority.onChoose(true);
          },
        },
      ]
    : undefined;
  return (
    <section className="pk" aria-labelledby="pk-title">
      <h2 id="pk-title" className="pk-cap">
        How would you like it done?
      </h2>
      <ul className="pk-list" aria-label="Your price">
        {!picks.instant && picks.guide && (
          // No instant price on this job: its guide only. Not bookable.
          <li>
            <div className="pk-card pk-ai-guide" role="note" aria-label={HANDY_GUIDE_NAME}>
              <div className="pk-head">
                <span className="pk-face" aria-hidden="true">
                  H
                </span>
                <div className="pk-who">
                  <p className="pk-name">{HANDY_GUIDE_NAME}</p>
                  <p className="pk-sub">
                    {pounds(picks.guide.lowPence)} to {pounds(picks.guide.highPence)}. A guide, not a price to
                    book.
                  </p>
                </div>
              </div>
            </div>
          </li>
        )}
        {picks.instant && (
          <li>
            <Card
              name={`${handyPriceName(picks.instant.checkFirst)}, ${
                priority?.on ? 'priority within 48 hours' : (when ?? 'no dates online yet')
              }`}
              title={handyPriceName(picks.instant.checkFirst)}
              pricePence={instantPricePence ?? picks.instant.pricePence}
              promises={promises}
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
            >
              <WhyThisPrice why={why} lines={lines} fastTrack={fastTrack} />
            </Card>
          </li>
        )}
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

/** Handy's price: who, when and how much; or a tap on a promise where it has two. */
function Card({
  name,
  title,
  pricePence,
  trust,
  promises,
  children,
}: {
  /** What a screen reader calls the card, beginning with who. */
  name: string;
  title: string;
  pricePence: number;
  /** Short promises with an icon each, under the name. */
  trust: { icon: keyof typeof TRUST_ICONS; text: string }[];
  /** Rows that take the place of the card's one price and its promise of when. */
  promises?: CardPromise[] | undefined;
  /** What sits inside the card under the price: its reasons. */
  children?: ReactNode;
}) {
  // The rows say when, so the list keeps only the other promises.
  const shownTrust = promises ? trust.filter((item) => item.icon !== 'instant') : trust;
  const trustList = (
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
    <div className="pk-card" data-on="true">
      <div role="group" aria-label={name}>
        <div className="pk-head">
          <span className="pk-face" aria-hidden="true">
            H
            <span className="pk-tick">
              <Check size={11} strokeWidth={3.5} />
            </span>
          </span>
          <div className="pk-who">
            <p className="pk-name">{title}</p>
            <p className="pk-sub">{HANDY_PRICE_TAGLINE}</p>
          </div>
          {!promises && <p className="pk-price">{pounds(pricePence)}</p>}
        </div>
        {!promises && trustList}
      </div>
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
