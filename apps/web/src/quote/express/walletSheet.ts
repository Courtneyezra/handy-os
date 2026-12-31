/**
 * What the wallet sheet shows (the handoff's section 3.5), as pure rules: the rows of the price,
 * and, where the business has switched it on, the visits the sheet offers in its delivery options.
 *
 * Every amount is one the API gave the page. The rows add up to what is taken today: the price of
 * the visit, less what is due after the job (a deposit) or the pay-in-full saving.
 */
import type { PaymentOption } from '@handy-os/contracts';
import { pounds, SLOT_LABELS } from '../format';
import {
  bandAdjusts,
  longDay,
  priceRows,
  shortDay,
  tierNamed,
  type PriceRow,
  type Tier,
  type VisitChoice,
} from './choice';
import type { Due } from './useExpressChoice';
import type { WalletLineItem, WalletVisitDay } from './wallet';

/** As many alternative nearby days as the sheet offers beside the customer's own choice. */
const NEARBY_ALTERNATIVES = 3;

export function walletLineItems(
  rows: readonly PriceRow[],
  due: Due,
  paymentOption: PaymentOption,
): WalletLineItem[] {
  const items = rows.map((row) => ({ name: row.label, amount: row.pence }));
  if (paymentOption === 'pay_in_full') {
    const saving = due.totalPence - due.todayPence;
    return saving > 0 ? [...items, { name: 'Pay in full saving', amount: -saving }] : items;
  }
  return due.balancePence > 0 ? [...items, { name: 'Due after the job', amount: -due.balancePence }] : items;
}

/** A visit the sheet can book: the choice, what it is called there, and what it comes to. */
export interface VisitOption extends WalletVisitDay {
  choice: VisitChoice;
  due: Due;
  rows: PriceRow[];
}

/** What a tier comes to for the lines kept and the options added, by the way of paying. Null when not offered. */
function dueAt(tier: Tier, paymentOption: PaymentOption): Due | null {
  if (paymentOption === 'pay_in_full')
    return tier.payInFull
      ? { totalPence: tier.totalPence, todayPence: tier.payInFull.duePence, balancePence: 0 }
      : null;
  return {
    totalPence: tier.totalPence,
    todayPence: tier.depositPence,
    balancePence: tier.totalPence - tier.depositPence,
  };
}

/**
 * The visits the wallet sheet offers: the customer's own choice first (the wallet opens on its
 * first option), then the other days the handyman is nearby, the other part of an exact day, and
 * "let us pick". Each alternative is priced from the tier the API already answered, so nothing is
 * asked of the network while the sheet is open.
 *
 * Priority is never an alternative: it is booked only with the customer's ticked request to start
 * inside the cancellation period, which the sheet cannot show. Nor is an exact day with a route
 * band, whose total only the API works out.
 */
export function walletVisitOptions(input: {
  choice: VisitChoice;
  due: Due;
  rows: PriceRow[];
  tiers: readonly Tier[];
  paymentOption: PaymentOption;
  handymanName: string | null;
  /** The rows of an alternative, given what its tier takes off or adds. */
  rowsFor: (choice: VisitChoice, tier: Tier) => PriceRow[] | null;
}): VisitOption[] {
  const { choice, due, tiers, paymentOption } = input;
  const who = input.handymanName ?? 'Your handyman';
  const named = (c: VisitChoice): Pick<VisitOption, 'displayName' | 'detail'> => {
    switch (c.kind) {
      case 'nearby':
        return c.days.length === 1
          ? { displayName: longDay(c.days[0]!), detail: `${who} is nearby and confirms the time` }
          : {
              displayName: [...c.days].sort().map(shortDay).join(', '),
              detail: `${who} picks one of your days`,
            };
      case 'day':
        return {
          displayName: `${longDay(c.day)} · ${SLOT_LABELS[c.slot].name}`,
          detail: `${who} arrives ${SLOT_LABELS[c.slot].hours}`,
        };
      case 'priority':
        return { displayName: `Priority · ${longDay(c.day)}`, detail: SLOT_LABELS[c.slot].name };
      case 'priority_48h':
        return { displayName: 'Priority · within 48 hours', detail: 'Your handyman confirms the day' };
      case 'today':
        return {
          displayName: `Today, ${longDay(c.day)} · ${SLOT_LABELS[c.slot].name}`,
          detail: `Arrives ${SLOT_LABELS[c.slot].hours}`,
        };
      case 'relax':
        return { displayName: 'Let us pick the day', detail: 'We tell you the day ahead' };
      default:
        return { displayName: 'No day', detail: '' };
    }
  };
  const priced = (text: Pick<VisitOption, 'displayName' | 'detail'>, d: Due) => ({
    displayName: `${text.displayName} · ${pounds(d.totalPence)}`,
    detail: text.detail,
  });
  const options: VisitOption[] = [
    { id: 'current', choice, due, rows: input.rows, ...priced(named(choice), due) },
  ];
  const add = (id: string, c: VisitChoice, tier: Tier | null) => {
    const d = tier ? dueAt(tier, paymentOption) : null;
    const rows = tier ? input.rowsFor(c, tier) : null;
    if (d && rows) options.push({ id, choice: c, due: d, rows, ...priced(named(c), d) });
  };

  if (choice.kind === 'day') {
    const pick = tierNamed(tiers, 'pick_a_day');
    const day = pick?.days.find((d) => d.day === choice.day);
    // The other daytime part of the same day costs the same: only a day with no route band is offered,
    // and never the evening, which adds its fee.
    if (day && !bandAdjusts(day.band))
      for (const slot of day.slots)
        if (slot !== choice.slot && slot !== 'evening')
          add(`day:${choice.day}:${slot}`, { kind: 'day', day: choice.day, slot }, pick);
  }
  const flex = tierNamed(tiers, 'flex');
  const mine = choice.kind === 'nearby' && choice.days.length === 1 ? choice.days[0] : null;
  for (const day of (flex?.days ?? []).filter((d) => d.day !== mine).slice(0, NEARBY_ALTERNATIVES))
    add(`nearby:${day.day}`, { kind: 'nearby', days: [day.day] }, flex);
  if (choice.kind !== 'relax') add('relax', { kind: 'relax' }, tierNamed(tiers, 'relax'));
  return options;
}

/** The rows of the price for a visit at a tier: the jobs and options as they are, the tier's own saving or premium. */
export function rowsAtTier(
  base: Parameters<typeof priceRows>[0],
  choice: VisitChoice,
  tier: Tier,
): PriceRow[] | null {
  if (
    base.options.some(
      (item) => item.option && !tier.serviceOptions?.some((price) => price.option === item.option),
    )
  )
    return null;
  return priceRows(
    {
      ...base,
      options: base.options.map((item) => ({
        ...item,
        pence: item.option
          ? tier.serviceOptions!.find((price) => price.option === item.option)!.pricePence
          : item.pence,
      })),
      discountPence: tier.discountPence,
      premiumPence: tier.premiumPence ?? 0,
      routeBandPence: 0,
      stepPence: tier.stepPence ?? 0,
      tierLabel: tier.label,
    },
    choice,
  );
}
