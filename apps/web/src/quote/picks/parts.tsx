/**
 * The pieces the two picks layouts share: a handyman's days as chips, his free extra, his stars,
 * how his price compares with her default, and how Handy priced its own price.
 */
import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { pounds } from '../format';
import { longDay, shortDay } from '../express/choice';
import type { PickOffer } from './model';

/** The one line "How we priced this" adds when sold fast-track. */
export const FAST_TRACK_WHY = 'Includes fast-track booking: book now, no waiting for quotes';

/** "★ 4.9", or "★ New" for a handyman new to Handy: the stars part only, after the star. */
export const starsOf = (offer: Pick<PickOffer, 'newToHandy' | 'rating'>) =>
  offer.newToHandy || offer.rating === null ? 'New' : offer.rating.toFixed(1);

/** "£10 less · Thu 22": a handyman's price against her default, honestly either way, and his day. */
export function versusWords(offer: { pricePence: number; day: string }, instant: { pricePence: number }) {
  const diff = offer.pricePence - instant.pricePence;
  const price = diff === 0 ? 'Same price' : `${pounds(Math.abs(diff))} ${diff < 0 ? 'less' : 'more'}`;
  return `${price} · ${shortDay(offer.day)}`;
}

export function Extra({ extra }: { extra: string }) {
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
export function DayChips({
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

/** The promises every price of Handy's own carries. */
export const AI_PRICE_PROMISES = [
  'Fixed price: it will not change on the day',
  'Fix-it-free if anything is not right',
  'A vetted Handy handyman, insured to £2M',
];

/**
 * "How we priced this", opened from her price's card: what we understood of her job, what is
 * included and what is guaranteed. All of it is the quote's own words; no figure, rate or split of
 * the price is shown, so nothing of how Handy prices is given away.
 */
export function HowWePriced({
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
        How we priced this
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
        </div>
      )}
    </div>
  );
}
