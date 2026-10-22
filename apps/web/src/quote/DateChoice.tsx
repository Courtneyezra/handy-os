/**
 * The date choice (PRD requirement 21): Priority at its published premium, Pick a Day at the full
 * price, Flex and Relax at their discount, then the days each tier takes. Priority: the next working
 * day or one within 48 hours, and the customer's express request to start inside the cancellation
 * period. Pick a Day: one date and a part of it. Flex: up to its
 * number of dates, and the handyman's route picks one. Relax: no date; the business picks one in the
 * window and confirms it ahead.
 *
 * Ported from the old app's three-tier selector (handyservices-app `FlexTierSelector.tsx`: "How
 * flexible is your timing?", the discount pill, "Most popular", the line under the cards) and its
 * date grid (pick up to three, numbered, the oldest dropped for a fourth). The tiers, their prices
 * and their days are the API's; the page only shows them and says which the customer picked.
 */
import { EARLY_START_REQUEST, type DiarySlot, type FlexTier, type QuoteDateTier } from '@handy-os/contracts';
import { Button } from '@handy-os/ui';
import { useState } from 'react';
import { dayLabel, pounds, SLOT_LABELS } from './format';

/** How many dates are shown before the customer asks for more. The rest of the diary is one tap away. */
const DATES_SHOWN = 3;
const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th'];

export function TierCards({
  tiers,
  chosen,
  pricesExact,
  onChoose,
}: {
  tiers: QuoteDateTier[];
  chosen: string | null;
  /** Whether each tier's price is the price of what the customer is choosing: every line kept. */
  pricesExact: boolean;
  onChoose: (tier: FlexTier) => void;
}) {
  const full = tiers.find((tier) => tier.discountBps === 0 && tier.premiumPence === undefined)?.totalPence;
  return (
    <section aria-labelledby="tier-heading" className="hs-stack">
      <div className="hs-row hs-sp">
        <h2 id="tier-heading">How flexible is your timing?</h2>
        <span className="hs-tiny hs-mut">Choose to save</span>
      </div>
      <div role="radiogroup" aria-labelledby="tier-heading" className="hs-tiers">
        {tiers.map((tier) => (
          <button
            key={tier.tier}
            type="button"
            role="radio"
            aria-checked={tier.tier === chosen}
            onClick={() => onChoose(tier.tier)}
            className={tier.popular ? 'hs-tier hs-tier-popular' : 'hs-tier'}
          >
            {tier.popular && <span className="hs-tier-badge">Most popular</span>}
            <span className="hs-row hs-sp">
              <b>{tier.label}</b>
              <span className={tier.discountBps > 0 ? 'hs-pill hs-pill-save' : 'hs-pill'}>
                {tier.discountBps > 0
                  ? tier.discountLabel
                  : tier.premiumPence !== undefined
                    ? `+${pounds(tier.premiumPence)}`
                    : 'Full price'}
              </span>
            </span>
            <span className="hs-tiny hs-mut">{tier.summary}</span>
            {pricesExact && (
              <span>
                <b>{pounds(tier.totalPence)}</b>
                {tier.discountPence > 0 && full !== undefined && (
                  <s className="hs-tiny hs-mut"> {pounds(full)}</s>
                )}
              </span>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The line under the cards: what the chosen tier asks of the customer. */
export function tierHelp(tier: QuoteDateTier, handymanName: string | null): string {
  const who = handymanName ? `${handymanName}'s` : 'the handyman’s';
  if (tier.premiumPence !== undefined)
    return `The next working day or within 48 hours, for ${pounds(tier.premiumPence)} more (${tier.premiumLabel ?? 'on labour'}).`;
  if (tier.chooser === 'exact_date') return 'You pick one date, at the full price.';
  if (tier.chooser === 'up_to_dates')
    return `Pick up to ${tier.maxDates} dates within ${tier.windowDays} days. We hold the one that best fits ${who} route.`;
  return `Any day in the next ${tier.windowDays} days: we pick the one on ${who} round and confirm it ${tier.confirmNoticeHours} hours ahead.`;
}

/** One date and a part of it: Pick a Day, or a quote with no tiers. */
export function PickADay({
  days,
  day,
  slot,
  onPick,
}: {
  days: Array<{ day: string; slots: DiarySlot[]; reason?: string | null }>;
  day: string | null;
  slot: DiarySlot | null;
  onPick: (day: string, slot: DiarySlot | null) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? days : days.slice(0, DATES_SHOWN);
  const chosen = days.find((d) => d.day === day) ?? null;
  return (
    <>
      <ul className="hs-slots">
        {shown.map((date) => (
          <li key={date.day}>
            <button
              type="button"
              aria-pressed={date.day === day}
              // A day with one part on offer needs no second tap.
              onClick={() => onPick(date.day, date.slots.length === 1 ? date.slots[0]! : null)}
              className="hs-slot"
              style={{ width: '100%' }}
            >
              <b>{dayLabel(date.day)}</b>
              {date.reason && <div className="hs-tiny">{date.reason}</div>}
            </button>
          </li>
        ))}
      </ul>
      {!showAll && days.length > DATES_SHOWN && (
        <Button variant="ghost" block={false} onClick={() => setShowAll(true)}>
          More dates
        </Button>
      )}
      {chosen && (
        <div role="group" aria-label={`Time on ${dayLabel(chosen.day)}`} className="hs-slots">
          {chosen.slots.map((part) => (
            <button
              key={part}
              type="button"
              aria-pressed={part === slot}
              onClick={() => onPick(chosen.day, part)}
              className="hs-slot"
            >
              <b>{SLOT_LABELS[part].name}</b>
              <div className="hs-tiny">{SLOT_LABELS[part].hours}</div>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** Up to `max` dates, numbered in the order picked; a date past the limit drops the oldest. */
export function FlexDays({
  tier,
  picked,
  onPick,
}: {
  tier: QuoteDateTier;
  picked: readonly string[];
  onPick: (days: string[]) => void;
}) {
  const toggle = (day: string) =>
    onPick(picked.includes(day) ? picked.filter((d) => d !== day) : [...picked, day].slice(-tier.maxDates));
  const left = tier.maxDates - picked.length;
  return (
    <div className="hs-stack">
      <ul className="hs-slots" aria-label="Dates that suit you">
        {tier.days.map((date) => {
          const at = picked.indexOf(date.day);
          return (
            <li key={date.day}>
              <button
                type="button"
                aria-pressed={at >= 0}
                onClick={() => toggle(date.day)}
                className="hs-slot"
                style={{ width: '100%' }}
              >
                <b>{dayLabel(date.day)}</b>
                {at >= 0 && <span className="hs-pill hs-pill-save"> {ORDINALS[at]}</span>}
                {date.reason && <div className="hs-tiny">{date.reason}</div>}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="hs-tiny hs-mut">
        {picked.length === 0
          ? `Pick up to ${tier.maxDates} dates that suit you.`
          : left > 0
            ? `${picked.length} picked. You can add ${left} more.`
            : `${picked.length} picked.`}
      </p>
    </div>
  );
}

/** Priority's express request to start inside the 14-day cancellation period, in the words recorded. */
export function EarlyStart({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="cq-row cq-tiny">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{EARLY_START_REQUEST.wording}</span>
    </label>
  );
}
