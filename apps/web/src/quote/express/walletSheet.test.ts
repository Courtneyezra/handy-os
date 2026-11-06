/**
 * What the wallet sheet shows (the handoff's section 3.5): rows that add up to what is taken
 * today, and the visits it may offer. Section 9: a day change in the sheet updates the total, what
 * is paid today and what is due after the job, all from amounts the API already answered.
 */
import { describe, expect, it } from 'vitest';
import { priceRows, tierNamed, type VisitChoice } from './choice';
import { EXPRESS_VIEW } from './fixtures';
import { rowsAtTier, walletLineItems, walletVisitOptions } from './walletSheet';

const TIERS = EXPRESS_VIEW.quote!.dateTiers;
const FLEX = tierNamed(TIERS, 'flex')!;
const PARTS = {
  jobs: { count: 3, pence: 19_900 },
  options: [],
  discountPence: FLEX.discountPence,
  premiumPence: 0,
  routeBandPence: 0,
  tierLabel: 'Flex',
  giftLabel: 'Reseal your bath',
};
const NEARBY: VisitChoice = { kind: 'nearby', days: ['2026-10-14'] };
const ROWS = priceRows(PARTS, NEARBY);
const DUE = { totalPence: 18_000, todayPence: 5_400, balancePence: 12_600 };
const sum = (items: { amount: number }[]) => items.reduce((total, item) => total + item.amount, 0);
const options = (
  choice: VisitChoice = NEARBY,
  paymentOption: 'deposit_then_balance' | 'pay_in_full' = 'deposit_then_balance',
) =>
  walletVisitOptions({
    choice,
    due: DUE,
    rows: ROWS,
    tiers: TIERS,
    paymentOption,
    handymanName: 'Alex',
    rowsFor: (c, tier) => rowsAtTier(PARTS, c, tier),
  });

describe('the wallet’s rows', () => {
  it('add up to the deposit taken today, with what is due after the job named', () => {
    const items = walletLineItems(ROWS, DUE, 'deposit_then_balance');
    expect(items).toEqual([
      { name: '3 jobs, standard price', amount: 19_900 },
      { name: 'Flexible day saving', amount: -1_900 },
      { name: 'Reseal your bath · welcome gift', amount: 0 },
      { name: 'Due after the job', amount: -12_600 },
    ]);
    expect(sum(items)).toBe(DUE.todayPence);
  });

  it('add up to the amount paid in full, with its saving named', () => {
    const full = { totalPence: 18_000, todayPence: 17_500, balancePence: 0 };
    const items = walletLineItems(ROWS, full, 'pay_in_full');
    expect(items.at(-1)).toEqual({ name: 'Pay in full saving', amount: -500 });
    expect(sum(items)).toBe(17_500);
  });
});

describe('the visits the wallet sheet offers', () => {
  it('opens on the customer’s own choice, then the other nearby days and "let us pick"', () => {
    expect(options().map((o) => [o.id, o.displayName])).toEqual([
      ['current', 'Wed 14 Oct · £180'],
      ['nearby:2026-10-16', 'Fri 16 Oct · £180'],
      ['nearby:2026-10-20', 'Tue 20 Oct · £180'],
      ['relax', 'Let us pick the day · £171'],
    ]);
  });

  it('prices each alternative from its own tier: the total, today and after the job all move', () => {
    const relax = options().find((o) => o.id === 'relax')!;
    expect(relax.due).toEqual({ totalPence: 17_100, todayPence: 5_100, balancePence: 12_000 });
    const items = walletLineItems(relax.rows, relax.due, 'deposit_then_balance');
    expect(items).toContainEqual({ name: 'Let us pick saving', amount: -2_800 });
    expect(items).toContainEqual({ name: 'Due after the job', amount: -12_000 });
    expect(sum(items)).toBe(5_100);
    const full = options(NEARBY, 'pay_in_full').find((o) => o.id === 'relax')!;
    expect(full.due).toEqual({ totalPence: 17_100, todayPence: 16_600, balancePence: 0 });
  });

  it('uses each tier’s server-priced percentage option in its rows', () => {
    const parts = {
      ...PARTS,
      options: [{ option: 'arrival_window' as const, label: 'Arrival window', pence: 4080 }],
    };
    const tiers = TIERS.map((tier) => ({
      ...tier,
      serviceOptions: [
        { option: 'arrival_window' as const, pricePence: tier.tier === 'relax' ? 4026 : 4080 },
      ],
    }));
    const visits = walletVisitOptions({
      choice: NEARBY,
      due: DUE,
      rows: priceRows(parts, NEARBY),
      tiers,
      paymentOption: 'deposit_then_balance',
      handymanName: 'Alex',
      rowsFor: (choice, tier) => rowsAtTier(parts, choice, tier),
    });
    for (const visit of visits.slice(1)) {
      const tier = tiers.find((tier) => tier.tier === (visit.choice.kind === 'relax' ? 'relax' : 'flex'))!;
      expect(visit.rows.find((row) => row.label === 'Arrival window')!.pence).toBe(
        tier.serviceOptions[0]!.pricePence,
      );
    }
  });

  it('offers the other part of an exact day, and never a day with a route band', () => {
    const morning = options({ kind: 'day', day: '2026-10-12', slot: 'am' });
    expect(morning.map((o) => o.id)).toContain('day:2026-10-12:pm');
    expect(morning.find((o) => o.id === 'day:2026-10-12:pm')!.displayName).toBe(
      'Mon 12 Oct · Afternoon · £199',
    );
    const banded = options({ kind: 'day', day: '2026-10-19', slot: 'am' });
    expect(banded.map((o) => o.id).filter((id) => id.startsWith('day:'))).toEqual([]);
  });

  it('never offers Priority: it needs a ticked request the sheet cannot show', () => {
    for (const choice of [
      NEARBY,
      { kind: 'relax' },
      { kind: 'day', day: '2026-10-12', slot: 'am' },
    ] satisfies VisitChoice[])
      for (const option of options(choice)) expect(option.choice.kind).not.toBe('priority');
    // Chosen on the page with its tick, it is the sheet's own first option and the only Priority there.
    const chosen = options({ kind: 'priority', day: '2026-10-07', slot: 'am' });
    expect(chosen.filter((o) => o.choice.kind === 'priority').map((o) => o.id)).toEqual(['current']);
  });

  it('charges nothing for delivery: the price is in the name', () => {
    for (const option of options()) expect(option.displayName).toMatch(/£\d+$/);
  });
});
