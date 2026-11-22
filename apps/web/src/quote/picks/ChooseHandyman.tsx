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
 * The section decides nothing: the offers, their order's inputs, every price and every day are what
 * the API answered. It reports which card was tapped.
 */
import { JOB_OFFER_WINDOW_MINUTES } from '@handy-os/contracts';
import { Check, ChevronDown, Clock3, Lock, RotateCcw, ShieldCheck, Zap } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNow } from '../../lib/clock';
import robot from '../../assets/robot-handyman.svg';
import { pounds } from '../format';
import { longDay, shortDay } from '../express/choice';
import '../express/express.css';
import './picks.css';
import type { PicksModel } from './model';
import type { PickSelection } from './usePicks';

export const NEW_TO_HANDY = 'New to Handy';
/** The icons of Handy AI price's promises. */
const TRUST_ICONS = { instant: Zap, confirmed: Clock3, fixed: Lock, rebook: RotateCcw, vetted: ShieldCheck };
/** The most named offers a job shows. */
const JOB_OFFER_CAP_SHOWN = 3;

/** What Handy's instant price is called on the page, and who priced it. */
export const HANDY_AI_PRICE = 'Instant price';
/** Its name when sold fast-track (22 Nov 2026): a premium for booking now. */
export const FAST_TRACK_PRICE = 'Fast-track price';
/** The divider above the handymen's rows, as before and when sold fast-track. */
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

/** What a card is best at, at most one each: the soonest, the cheapest, the best rated, or new. */
type Label = 'Soonest' | 'Cheapest' | 'Top rated' | typeof NEW_TO_HANDY;

interface Option {
  id: string | null;
  day: string | null;
  pricePence: number;
  rating: number | null;
  fresh: boolean;
}

/** Labels go to the soonest, then the cheapest, then the best rated; a card holds one. */
export function labelsFor(options: readonly Option[]): Map<string | null, Label> {
  const labels = new Map<string | null, Label>();
  if (options.length < 2) return labels;
  const give = (label: Label, pick: Option | undefined) => {
    if (pick && !labels.has(pick.id)) labels.set(pick.id, label);
  };
  const dated = options.filter((o) => o.day);
  const soonest = [...dated].sort((a, b) => a.day!.localeCompare(b.day!))[0];
  if (soonest && dated.filter((o) => o.day === soonest.day).length === 1) give('Soonest', soonest);
  const cheapest = [...options].sort((a, b) => a.pricePence - b.pricePence)[0]!;
  if (options.filter((o) => o.pricePence === cheapest.pricePence).length === 1) give('Cheapest', cheapest);
  const rated = options.filter((o) => (o.rating ?? 0) >= 4.5).sort((a, b) => b.rating! - a.rating!)[0];
  give('Top rated', rated);
  for (const o of options) if (o.fresh) give(NEW_TO_HANDY, o);
  return labels;
}

export function ChooseHandyman({
  picks,
  selection,
  windowOpen,
  firstAvailableDay = null,
  why = null,
  lines = [],
}: {
  picks: PicksModel;
  selection: PickSelection;
  /** The fifteen minutes for offers have not ended. */
  windowOpen: boolean;
  /** The day the first available handyman comes, as the page's own diary has it chosen. */
  firstAvailableDay?: string | null;
  /** The quote agent's own words on what the work is and why it costs what it does. */
  why?: string | null;
  /** The jobs the customer is keeping, as the price is built from them. */
  lines?: readonly WhyLine[];
}) {
  const offers = picks.offers;
  const fastTrack = picks.instant?.fastTrack ?? false;
  const instantTitle = fastTrack ? FAST_TRACK_PRICE : HANDY_AI_PRICE;
  const { offer: selected, day: selectedDay } = selection;
  const waiting = offers.length === 0;
  const handyDay = firstAvailableDay ?? picks.instant?.days[0]?.day ?? null;
  const labels = labelsFor([
    ...(picks.instant
      ? [{ id: null, day: handyDay, pricePence: picks.instant.pricePence, rating: null, fresh: false }]
      : []),
    ...offers.map((o) => ({
      id: o.id,
      day: o.day,
      pricePence: o.pricePence,
      rating: o.rating,
      fresh: o.newToHandy,
    })),
  ]);
  return (
    <section className="pk" aria-labelledby="pk-title">
      <h2 id="pk-title" className="pk-cap">
        How would you like it done?
      </h2>
      {waiting && !picks.instant && (
        <div className="pk-coming" role="status">
          <span className="pk-pulse" aria-hidden="true" />
          <div>
            <b>Prices are coming</b>
            <p>
              {picks.pricesComing
                ? 'Prices from our handymen are on their way. This page fills in by itself, so you can leave it open.'
                : 'Handymen near you are looking at your job now. This page fills in by itself, so you can leave it open.'}
            </p>
          </div>
        </div>
      )}
      <ul className="pk-list" aria-label="Handymen">
        {picks.instant && (
          <li>
            <Card
              label={labels.get(null)}
              on={selected === null}
              name={`${instantTitle}${handyDay ? `, ${longDay(handyDay)}` : ''}`}
              title={instantTitle}
              pricePence={picks.instant.pricePence}
              sub={
                <>
                  Priced by <b className="pk-ai">Handy AI</b>
                </>
              }
              trust={[
                { icon: 'instant', text: 'Book now · pick your day' },
                { icon: 'confirmed', text: 'Handyman confirmed within 2 hours' },
                { icon: 'fixed', text: 'Fixed price · won’t change on the day' },
                { icon: 'rebook', text: 'If we can’t make it, we rebook free' },
              ]}
              picture={robot}
              initial="H"
              onTap={() => selection.select(null)}
            >
              <WhyThisPrice why={why} lines={lines} fastTrack={fastTrack} />
            </Card>
          </li>
        )}
        {(offers.length > 0 || windowOpen) && (
          <li className="pk-box-wrap">
            {/* One open panel under the instant price: handymen's prices arrive inside it. */}
            <ul className="pk-box" aria-label={LOBBY_TITLE}>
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
              {windowOpen && offers.length < JOB_OFFER_CAP_SHOWN && picks.offersCloseAt && (
                <li className="pk-loading" role="status">
                  <TimeLeft closesAt={picks.offersCloseAt} />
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
        )}
      </ul>
    </section>
  );
}

/** One whole choice: who, when and how much, in one tap. */
function Card({
  label,
  on,
  name,
  title,
  pricePence,
  sub,
  extra,
  dateLine,
  versus,
  trust,
  children,
  picture,
  initial,
  onTap,
}: {
  label: Label | undefined;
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
  /** Short promises with an icon each, in place of the line under the name: Handy AI price's. */
  trust?: { icon: keyof typeof TRUST_ICONS; text: string }[];
  /** What sits inside the card under the choice itself: Handy AI price's reasons. */
  children?: ReactNode;
  /** His photo, or the robot for Handy's instant price; his initial when he has none. */
  picture: string | null;
  initial: string;
  onTap: () => void;
}) {
  return (
    <div className="pk-card" data-on={on} data-compact={false}>
      <button type="button" className="pk-pick" aria-pressed={on} aria-label={name} onClick={onTap}>
        {label && <span className="pk-label">{label}</span>}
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
          <p className="pk-price">{pounds(pricePence)}</p>
        </div>
        {trust && (
          <ul className="pk-trust">
            {trust.map(({ icon, text }) => {
              const Icon = TRUST_ICONS[icon];
              return (
                <li key={text} data-icon={icon}>
                  <Icon size={14} strokeWidth={2.4} aria-hidden="true" />
                  {text}
                </li>
              );
            })}
          </ul>
        )}
        {extra && <Extra extra={extra} />}
      </button>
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
}: {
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
    <div className="pk-card" data-on={on} data-compact={true}>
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
            aria-label={name}
            onClick={onTap}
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
      <Extra extra={extra} />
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
  materials?: { name: string; quantity: number }[];
  assumptions?: string[];
}

/** The promises every Handy AI price carries. */
export const AI_PRICE_PROMISES = [
  'Fixed price: it will not change on the day',
  'Fix-it-free if anything is not right',
  'A vetted Handy handyman, insured to £2M',
];

/**
 * Why a customer can trust Handy AI's price, opened from its card: what we understood of their job,
 * what is included and what is guaranteed. All of it is the quote's own words; no figure, rate or
 * split of the price is shown, so nothing of how Handy prices is given away.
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
                  {materials.map((m) => (m.quantity > 1 ? `${m.quantity} × ${m.name}` : m.name)).join(', ')}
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

/**
 * How long handymen's prices stay open: a stopwatch ring that empties over the window and carries
 * the minutes left inside it (the seconds when under one).
 */
function TimeLeft({ closesAt }: { closesAt: string }) {
  const now = useNow(1_000);
  const left = Math.max(0, Date.parse(closesAt) - now.getTime());
  const share = Math.min(1, left / (JOB_OFFER_WINDOW_MINUTES * 60_000));
  // Never more than the window: a close a few milliseconds past it still reads 15:00.
  const shown = Math.min(JOB_OFFER_WINDOW_MINUTES * 60_000, left);
  const minutes = Math.floor(shown / 60_000);
  const seconds = Math.floor((shown % 60_000) / 1_000);
  const figure = `${minutes}:${String(seconds).padStart(2, '0')}`;
  const label = `${minutes} minutes ${seconds} seconds left`;
  const r = 21;
  const round = 2 * Math.PI * r;
  return (
    <span className="pk-watch" role="timer" aria-label={label}>
      <svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">
        <circle cx="24" cy="24" r={r} className="pk-watch-track" />
        <circle
          cx="24"
          cy="24"
          r={r}
          className="pk-watch-left"
          strokeDasharray={round}
          strokeDashoffset={round * (1 - share)}
          transform="rotate(-90 24 24)"
        />
      </svg>
      <b className="pk-wait-time" aria-hidden="true">
        {figure}
      </b>
    </span>
  );
}
