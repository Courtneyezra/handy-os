/**
 * The Express page's rules for a visit, with no browser: what is chosen on arrival, what a tap
 * does, what the API is asked to book. The handoff's section 9: no paid item is ever pre-selected.
 */
import { describe, expect, it } from 'vitest';
import {
  bandAdds,
  bandAdjusts,
  calendarDays,
  checkoutRequestFor,
  choiceShort,
  defaultChoice,
  noDayOnOffer,
  impliedStepPence,
  payingChoice,
  priceRows,
  priceTierOf,
  tapDay,
  tierNamed,
  stepsAfterBooking,
  validChoice,
  waysToBook,
  advisedChoice,
  firstDaytimeDay,
  recommendedWayId,
  wayNote,
  wayOfChoice,
  type Tier,
  type VisitChoice,
} from './choice';
import { firstSlot } from '../format';
import { EXPRESS_VIEW } from './fixtures';

const TIERS = EXPRESS_VIEW.quote!.dateTiers;
const DATES = EXPRESS_VIEW.dates;
const without = (...names: string[]) => TIERS.filter((tier) => !names.includes(tier.tier));
const EXTRAS = { paymentOption: 'deposit_then_balance' as const, declined: [], gift: null, options: [] };

describe('the visit chosen on arrival', () => {
  it('is the nearest day the handyman is nearby, by date, at the cheaper price', () => {
    expect(defaultChoice(TIERS, DATES)).toEqual({ kind: 'nearby', days: ['2026-10-14'] });
  });

  it('is never Priority, even when a business marks Priority as its popular tier', () => {
    const popular = TIERS.map((tier) => ({ ...tier, popular: tier.tier === 'priority' }));
    expect(defaultChoice(popular, DATES).kind).toBe('nearby');
    const onlyPriority = popular.filter((tier) => tier.tier === 'priority');
    expect(defaultChoice(onlyPriority, DATES)).toEqual({ kind: 'none' });
  });

  it('falls back to the first exact day that adds nothing, never one with a route band', () => {
    expect(defaultChoice(without('flex'), DATES)).toEqual({ kind: 'day', day: '2026-10-12', slot: 'am' });
    const banded: Tier[] = without('flex').map((tier) =>
      tier.tier === 'pick_a_day'
        ? {
            ...tier,
            days: tier.days.map((day, i) => ({
              ...day,
              band: {
                kind: 'new_day' as const,
                pence: i === 2 ? 0 : 2_000,
                label: i === 2 ? 'Nearby' : '+£20',
              },
            })),
          }
        : tier,
    );
    expect(defaultChoice(banded, DATES)).toEqual({ kind: 'day', day: '2026-10-15', slot: 'am' });
    const allBanded = banded.map((tier) =>
      tier.tier === 'pick_a_day'
        ? {
            ...tier,
            days: tier.days.map((d) => ({
              ...d,
              band: { kind: 'new_day' as const, pence: 2_000, label: '+£20' },
            })),
          }
        : tier,
    );
    expect(defaultChoice(allBanded, DATES)).toEqual({ kind: 'none' });
  });

  it('never chooses a Flex tier that costs more than the standard price', () => {
    const dear = TIERS.map((tier) => (tier.tier === 'flex' ? { ...tier, premiumPence: 500 } : tier));
    expect(defaultChoice(dear, DATES)).toEqual({ kind: 'day', day: '2026-10-12', slot: 'am' });
  });

  it('is the quote’s first date where it offers no tiers, and nothing where there is no day at all', () => {
    expect(defaultChoice([], DATES)).toEqual({ kind: 'day', day: '2026-10-12', slot: 'am' });
    expect(defaultChoice([], [])).toEqual({ kind: 'none' });
    expect(defaultChoice(without('flex', 'pick_a_day'), [])).toEqual({ kind: 'none' });
  });
});

// Intent (approved plan for evening booking, piece 2): the evening costs extra, so it is never what
// a tap or the arrival choice books where the day has a daytime part.
describe('a day that offers an evening', () => {
  it('books the daytime part on arrival and on a tap, and skips a day with only an evening', () => {
    const eveningFirst = [
      { day: '2026-10-12', slots: ['evening' as const] },
      { day: '2026-10-13', slots: ['evening' as const, 'pm' as const] },
    ];
    expect(defaultChoice([], eveningFirst)).toEqual({ kind: 'day', day: '2026-10-13', slot: 'pm' });
    expect(firstSlot(['evening', 'am'])).toBe('am');
    expect(firstSlot(['evening'])).toBe('evening');
  });
});

describe('the price the page shows', () => {
  it('is the choice’s own tier, and the standard price while nothing is chosen', () => {
    expect(priceTierOf({ kind: 'nearby', days: ['2026-10-14'] }, TIERS)?.tier).toBe('flex');
    expect(priceTierOf({ kind: 'relax' }, TIERS)?.tier).toBe('relax');
    expect(priceTierOf({ kind: 'none' }, TIERS)?.tier).toBe('pick_a_day');
    expect(priceTierOf({ kind: 'none' }, [])).toBeNull();
  });
});

describe('the calendar', () => {
  const cells = calendarDays(TIERS, DATES);
  const cell = (day: string) => cells.find((c) => c.day === day)!;

  it('runs whole weeks from the Monday of the first day on offer', () => {
    expect(cells).toHaveLength(14);
    expect(cells[0]!.day).toBe('2026-10-12');
    expect(cells.at(-1)!.day).toBe('2026-10-25');
  });

  it('marks nearby days at the Flex price and exact days at the standard price plus their band', () => {
    expect(cell('2026-10-14')).toMatchObject({ nearby: true, pricePence: 18_000 });
    expect(cell('2026-10-12')).toMatchObject({
      nearby: false,
      pricePence: 19_900,
      standard: { bandPence: 0 },
    });
    expect(cell('2026-10-19')).toMatchObject({ pricePence: 21_900, standard: { bandPence: 2_000 } });
    expect(cell('2026-10-18')).toMatchObject({ nearby: false, standard: null, pricePence: null });
  });

  it('is empty when no day is on offer', () => {
    expect(calendarDays(without('flex', 'pick_a_day'), [])).toEqual([]);
  });
});

describe('no day on offer', () => {
  it('is when no tier has a day, or a quote without tiers has no date', () => {
    expect(noDayOnOffer(TIERS, DATES)).toBe(false);
    expect(
      noDayOnOffer(
        TIERS.map((tier) => ({ ...tier, days: [] })),
        DATES,
      ),
    ).toBe(true);
    expect(noDayOnOffer([], DATES)).toBe(false);
    expect(noDayOnOffer([], [])).toBe(true);
  });
});

describe('a tap on a day', () => {
  const cells = calendarDays(TIERS, DATES);
  const cell = (day: string) => cells.find((c) => c.day === day)!;
  const start: VisitChoice = { kind: 'nearby', days: ['2026-10-14'] };

  it('adds and removes nearby days, up to the tier’s limit', () => {
    const two = tapDay(start, cell('2026-10-16'), 3);
    expect(two).toEqual({ kind: 'nearby', days: ['2026-10-14', '2026-10-16'] });
    const three = tapDay(two, cell('2026-10-20'), 3);
    expect(tapDay(three, cell('2026-10-14'), 3)).toEqual({
      kind: 'nearby',
      days: ['2026-10-16', '2026-10-20'],
    });
    expect(tapDay(start, cell('2026-10-14'), 3)).toEqual({ kind: 'none' });
    expect(tapDay(two, cell('2026-10-20'), 2)).toEqual({
      kind: 'nearby',
      days: ['2026-10-16', '2026-10-20'],
    });
  });

  it('makes any other day the one exact day, keeping the part of the day where it can', () => {
    expect(tapDay(start, cell('2026-10-13'), 3)).toEqual({ kind: 'day', day: '2026-10-13', slot: 'am' });
    const afternoon: VisitChoice = { kind: 'day', day: '2026-10-13', slot: 'pm' };
    expect(tapDay(afternoon, cell('2026-10-12'), 3)).toEqual({ kind: 'day', day: '2026-10-12', slot: 'pm' });
    expect(tapDay(afternoon, cell('2026-10-15'), 3)).toEqual({ kind: 'day', day: '2026-10-15', slot: 'am' });
    expect(tapDay(start, cell('2026-10-18'), 3)).toBe(start);
  });
});

describe('a choice the diary no longer offers', () => {
  it('drops the days that have gone and keeps the rest', () => {
    const gone = TIERS.map((tier) =>
      tier.tier === 'flex' ? { ...tier, days: tier.days.filter((d) => d.day !== '2026-10-14') } : tier,
    );
    expect(validChoice({ kind: 'nearby', days: ['2026-10-14', '2026-10-16'] }, gone, DATES)).toEqual({
      kind: 'nearby',
      days: ['2026-10-16'],
    });
    expect(validChoice({ kind: 'nearby', days: ['2026-10-14'] }, gone, DATES)).toEqual({ kind: 'none' });
    expect(validChoice({ kind: 'relax' }, without('relax'), DATES)).toEqual({ kind: 'none' });
    expect(validChoice({ kind: 'day', day: '2026-10-15', slot: 'pm' }, TIERS, DATES)).toEqual({
      kind: 'day',
      day: '2026-10-15',
      slot: 'am',
    });
    const same: VisitChoice = { kind: 'day', day: '2026-10-12', slot: 'pm' };
    expect(validChoice(same, TIERS, DATES)).toBe(same);
  });
});

describe('what the API is asked to book', () => {
  it('names the tier and its dates, and nothing that was not chosen', () => {
    expect(checkoutRequestFor({ kind: 'nearby', days: ['2026-10-16', '2026-10-14'] }, TIERS, EXTRAS)).toEqual(
      {
        paymentOption: 'deposit_then_balance',
        tier: 'flex',
        days: ['2026-10-14', '2026-10-16'],
      },
    );
    expect(checkoutRequestFor({ kind: 'day', day: '2026-10-13', slot: 'pm' }, TIERS, EXTRAS)).toEqual({
      paymentOption: 'deposit_then_balance',
      tier: 'pick_a_day',
      day: '2026-10-13',
      slot: 'pm',
    });
    expect(checkoutRequestFor({ kind: 'relax' }, TIERS, EXTRAS)).toEqual({
      paymentOption: 'deposit_then_balance',
      tier: 'relax',
    });
    expect(checkoutRequestFor({ kind: 'none' }, TIERS, EXTRAS)).toBeNull();
  });

  // Intent: the paid 2-hour window is two hours inside the part she picked, so only Pick a day sends it.
  it('sends the two hours she picked only with Pick a day and a window inside her part', () => {
    const window = { ...EXTRAS, options: ['arrival_window' as const] };
    const morning: VisitChoice = { kind: 'day', day: '2026-10-13', slot: 'am' };
    expect(checkoutRequestFor(morning, TIERS, { ...window, arrivalWindow: '10:00' })).toMatchObject({
      options: ['arrival_window'],
      arrivalWindow: '10:00',
    });
    for (const unsent of [
      checkoutRequestFor(morning, TIERS, { ...window, arrivalWindow: '15:00' }),
      checkoutRequestFor(morning, TIERS, window),
      checkoutRequestFor({ kind: 'relax' }, TIERS, { ...window, arrivalWindow: '10:00' }),
      checkoutRequestFor(morning, TIERS, { ...EXTRAS, arrivalWindow: '10:00' }),
    ])
      expect(unsent).not.toHaveProperty('arrivalWindow');
  });

  it('carries Priority with no early-start flag, the gift, the add-ons and the lines left out', () => {
    expect(
      checkoutRequestFor({ kind: 'priority', day: '2026-10-07', slot: 'am' }, TIERS, {
        paymentOption: 'pay_in_full',
        declined: ['door'],
        gift: 'gift-id',
        options: ['photo_report'],
      }),
    ).toEqual({
      paymentOption: 'pay_in_full',
      tier: 'priority',
      day: '2026-10-07',
      slot: 'am',
      declined: ['door'],
      gift: 'gift-id',
      options: ['photo_report'],
    });
  });

  it('books a quote with no tiers on its day alone', () => {
    expect(checkoutRequestFor({ kind: 'day', day: '2026-10-12', slot: 'am' }, [], EXTRAS)).toEqual({
      paymentOption: 'deposit_then_balance',
      day: '2026-10-12',
      slot: 'am',
    });
  });
});

describe('the words and rows for a choice', () => {
  it('fits the bar', () => {
    expect(choiceShort({ kind: 'nearby', days: ['2026-10-16', '2026-10-14'] })).toBe('Wed 14, Fri 16');
    expect(choiceShort({ kind: 'none' })).toBe('Pick a day');
    expect(choiceShort({ kind: 'relax' })).toBe('We pick the day');
  });

  it('reads the price back in the API’s own amounts', () => {
    const flex = tierNamed(TIERS, 'flex')!;
    expect(
      priceRows(
        {
          jobs: { count: 3, pence: 19_900 },
          options: [{ label: 'Photo report', pence: 1_500 }],
          discountPence: flex.discountPence,
          premiumPence: 0,
          routeBandPence: 0,
          tierLabel: flex.label,
          giftLabel: 'Reseal your bath',
        },
        { kind: 'nearby', days: ['2026-10-14'] },
      ),
    ).toEqual([
      { label: '3 jobs, standard price', pence: 19_900, listed: true },
      { label: 'Photo report', pence: 1_500 },
      { label: 'Flexible day saving', pence: -1_900, good: true },
      { label: 'Reseal your bath · welcome gift', pence: 0, good: true, free: true, listed: true },
    ]);
  });

  it('reads the £50 step back as its own row, so the rows add up to the total', () => {
    const rows = priceRows(
      {
        jobs: { count: 1, pence: 20_300 },
        options: [],
        discountPence: 0,
        premiumPence: 0,
        routeBandPence: 0,
        stepPence: 400,
        tierLabel: null,
        giftLabel: null,
      },
      { kind: 'day', day: '2026-10-14', slot: 'am' },
    );
    expect(rows.at(-1)).toEqual({ label: 'Rounded down for you', pence: -400, good: true });
    expect(rows.reduce((sum, row) => sum + row.pence, 0)).toBe(19_900);
  });

  it('infers the step only where the rows exceed the total by exactly the step', () => {
    expect(impliedStepPence(20_300, 19_900)).toBe(400);
    expect(impliedStepPence(20_300, 20_000)).toBe(0);
    expect(impliedStepPence(19_900, 19_900)).toBe(0);
    expect(impliedStepPence(21_300, 21_300)).toBe(0);
  });

  it('reads a busy or quiet date back as its own row with its reason, so the rows add up to the total (HAO-1831)', () => {
    const rows = priceRows(
      {
        jobs: { count: 1, pence: 20_000 },
        options: [],
        discountPence: 0,
        premiumPence: 0,
        routeBandPence: 0,
        datePricePence: -1_000,
        dateReason: 'A quiet day for us, so a little off',
        tierLabel: null,
        giftLabel: null,
      },
      { kind: 'day', day: '2026-10-14', slot: 'am' },
    );
    expect(rows.at(-1)).toEqual({ label: 'A quiet day for us, so a little off', pence: -1_000, good: true });
    expect(rows.reduce((sum, row) => sum + row.pence, 0)).toBe(19_000);
  });

  it('treats a day with no route fee but a busy or quiet price as one the API alone totals (HAO-1831)', () => {
    expect(bandAdjusts({ pence: 0, date: { pence: -1_000 } })).toBe(true);
    expect(bandAdjusts({ pence: 0 })).toBe(false);
    expect(bandAdjusts({ pence: 1_500 })).toBe(true);
    expect(bandAdds({ pence: 1_500, date: { pence: 1_000 } })).toBe(2_500);
    expect(bandAdds({ pence: 0, date: { pence: -1_000 } })).toBe(-1_000);
  });

  it('reads the fast-track booking back as its own row, so the rows add up to the total', () => {
    expect(
      priceRows(
        {
          jobs: { count: 2, pence: 20_400 },
          options: [],
          discountPence: 0,
          premiumPence: 0,
          routeBandPence: 0,
          fastTrackPence: 2_000,
          tierLabel: null,
          giftLabel: null,
        },
        { kind: 'day', day: '2026-10-14', slot: 'am' },
      ),
    ).toEqual([
      { label: '2 jobs, standard price', pence: 20_400, listed: true },
      { label: 'Fast-track booking', pence: 2_000 },
    ]);
  });
});

describe('the three ways to book', () => {
  const standard = defaultChoice(TIERS, DATES);
  const input = (over: Partial<Parameters<typeof waysToBook>[0]> = {}) => ({
    choice: standard,
    standard,
    dateTiers: TIERS,
    tiers: TIERS,
    duePence: 18_000,
    offers: null,
    ...over,
  });

  it('lists Let us pick, Pick a day and Priority at the tiers’ prices, the chosen one at the visit’s own price', () => {
    expect(waysToBook(input()).map((w) => [w.id, w.pricePence, w.savePence])).toEqual([
      ['relax', 17_100, 900],
      ['day', 18_000, 0],
      ['priority', 23_700, 0],
    ]);
  });

  it('prices a way as unknown, and keeps its place, while the API is pricing', () => {
    expect(waysToBook(input({ tiers: [], duePence: null })).map((w) => [w.id, w.pricePence])).toEqual([
      ['relax', null],
      ['day', null],
      ['priority', null],
    ]);
  });

  it('leaves out a way the quote cannot book, and shows no choice for fewer than two', () => {
    expect(waysToBook(input({ dateTiers: without('priority', 'relax') }))).toEqual([]);
  });

  // A reprice can open days on a Pick a day tier the quote listed with none, so the tile follows the tier, not its days.
  it('keeps Pick a day as a way where its tier is listed with no day yet', () => {
    const emptied = TIERS.map((t) => (t.tier === 'pick_a_day' || t.tier === 'flex' ? { ...t, days: [] } : t));
    expect(waysToBook(input({ dateTiers: emptied })).map((w) => w.id)).toContain('day');
  });

  // HAO-824 q7: the captain chose a greyed Priority box over a missing one.
  it('keeps Priority as a greyed box, full until the earliest day the diary has, when no day is in its reach', () => {
    const ways = waysToBook(input({ dateTiers: without('priority') }));
    expect(ways.map((w) => w.id)).toEqual(['relax', 'day', 'priority']);
    expect(ways[2]).toMatchObject({ pricePence: null, fullUntil: '2026-10-12' });
    expect(wayNote('priority', null, '2026-10-12')).toBe('Full until Mon 12 Oct');
    // Priority on offer is a way to book, not a full box.
    expect(waysToBook(input()).some((w) => w.fullUntil)).toBe(false);
  });

  // HAO-611 piece 5: the advised way is recommended and picked only where it can be booked.
  it('drops the full box on a job sold no Priority', () => {
    const ways = waysToBook(input({ dateTiers: without('priority'), priorityWithheld: true }));
    expect(ways.map((w) => w.id)).toEqual(['relax', 'day']);
  });

  it('recommends the advised way only while it can be booked, else Pick a day', () => {
    const open = waysToBook(input());
    expect(recommendedWayId(undefined, open)).toBe('day');
    expect(recommendedWayId({ recommend: 'priority' }, open)).toBe('priority');
    expect(recommendedWayId({ recommend: 'let_us_pick' }, open)).toBe('relax');
    const full = waysToBook(input({ dateTiers: without('priority') }));
    expect(recommendedWayId({ recommend: 'priority' }, full)).toBe('day');
  });

  it('picks the advised way on arrival from what can be booked', () => {
    const urgent = { recommend: 'priority' as const };
    expect(advisedChoice(urgent, TIERS, null)).toMatchObject({ kind: 'priority' });
    expect(advisedChoice(urgent, without('priority'), null)).toBeNull();
    // Handy's price: the offers say what can be booked, not the tiers.
    expect(advisedChoice(urgent, TIERS, { priorityPence: 25_200, flexible: null })).toEqual({
      kind: 'priority_48h',
    });
    expect(advisedChoice(urgent, TIERS, { priorityPence: null, flexible: null })).toBeNull();
    // The evening costs extra, so a Priority day with only an evening is not opened on.
    const eveningOnlyPriority = TIERS.map((tier) =>
      tier.tier === 'priority'
        ? { ...tier, days: tier.days.map((day) => ({ ...day, slots: ['evening' as const] })) }
        : tier,
    );
    expect(advisedChoice(urgent, eveningOnlyPriority, null)).toBeNull();
    const cheap = { recommend: 'let_us_pick' as const };
    expect(advisedChoice(cheap, TIERS, null)).toEqual({ kind: 'relax' });
    expect(advisedChoice(cheap, TIERS, { priorityPence: null, flexible: null })).toBeNull();
    expect(advisedChoice({ recommend: 'pick_a_day' }, TIERS, null)).toBeNull();
  });

  // The page's own account of the bug: a way not chosen showed the tier's price while its tap booked
  // the standard choice, which is the cheaper nearby day, so the saving moved after a tap.
  it('prices a way not chosen where its tap books it, so nothing shifts when another way is chosen', () => {
    const priority: VisitChoice = { kind: 'priority_48h' };
    const chosen = waysToBook(input({ choice: priority, duePence: 23_700 }));
    expect(chosen.map((w) => [w.id, w.pricePence, w.savePence])).toEqual([
      ['relax', 17_100, 900],
      ['day', 18_000, 0],
      ['priority', 23_700, 0],
    ]);
    // Not Pick a Day's own tier, which the standard choice (a nearby day) is not booked at.
    expect(tierNamed(TIERS, 'pick_a_day')?.totalPence).not.toBe(18_000);
  });

  it('takes which ways Handy’s instant price offers from its offers, and prices them at the tiers with the extras added', () => {
    // The offers leave out the extras the customer added; the tiers as priced now carry them.
    const extra = 1_500;
    const withExtra = TIERS.map((tier) => ({ ...tier, totalPence: tier.totalPence + extra }));
    const offers = { priorityPence: 21_000, flexible: { totalPence: 16_000 } };
    expect(
      waysToBook(input({ offers, tiers: withExtra, duePence: 18_000 + extra })).map((w) => [
        w.id,
        w.pricePence,
        w.savePence,
        w.choice.kind,
      ]),
    ).toEqual([
      ['relax', 18_600, 900, 'relax'],
      ['day', 19_500, 0, 'nearby'],
      ['priority', 25_200, 0, 'priority_48h'],
    ]);
    expect(waysToBook(input({ offers: { priorityPence: null, flexible: null } }))).toEqual([]);
  });

  it('puts each kind of choice in its way, and nothing chosen in Pick a day', () => {
    const kinds: [VisitChoice, string][] = [
      [{ kind: 'none' }, 'day'],
      [{ kind: 'nearby', days: ['2026-10-14'] }, 'day'],
      [{ kind: 'day', day: '2026-10-12', slot: 'am' }, 'day'],
      [{ kind: 'relax' }, 'relax'],
      [{ kind: 'priority', day: '2026-10-07', slot: 'am' }, 'priority'],
      [{ kind: 'priority_48h' }, 'priority'],
      [{ kind: 'today', day: '2026-10-06', slot: 'pm' }, 'priority'],
    ];
    for (const [choice, id] of kinds) expect(wayOfChoice(choice)).toBe(id);
  });

  it('tells the customer what follows booking: the payment, what becomes of the day, and the free move', () => {
    const steps = (
      choice: VisitChoice,
      paymentOption: 'deposit_then_balance' | 'pay_in_full' = 'deposit_then_balance',
      noticeHours = 48,
    ) => stepsAfterBooking({ choice, who: null, todayPence: 5_400, paymentOption, noticeHours });
    expect(steps({ kind: 'day', day: '2026-10-12', slot: 'am' })).toEqual([
      'Pay £54 today to secure your visit',
      'Your handyman is booked for Mon 12 Oct',
      'Move it free up to 24 hours before',
    ]);
    expect(steps({ kind: 'relax' })[1]).toBe('We tell you the day at least 48 hours before');
    expect(steps({ kind: 'relax' }, 'deposit_then_balance', 24)[1]).toBe(
      'We tell you the day at least 24 hours before',
    );
    expect(steps({ kind: 'priority_48h' })[1]).toBe('Your handyman is booked within 48 hours');
    expect(steps({ kind: 'day', day: '2026-10-12', slot: 'am' }, 'pay_in_full')[0]).toBe(
      'Pay £54 in full today to secure your visit',
    );
    // Today is booked the same day: there is nothing to move.
    expect(steps({ kind: 'today', day: '2026-10-06', slot: 'pm' })).toHaveLength(2);
  });
});

// Intent (the evening plan): nothing that costs extra is taken by a generic tap, and Let us pick says
// it is daytime where evenings are offered.
describe('evenings and the generic taps', () => {
  it('takes the first day that has a daytime part, never an evening-only one', () => {
    const days = [
      { day: '2026-10-07', slots: ['evening' as const] },
      { day: '2026-10-08', slots: ['am' as const, 'evening' as const] },
    ];
    expect(firstDaytimeDay(days)?.day).toBe('2026-10-08');
    expect(firstDaytimeDay([days[0]!])).toBeUndefined();
  });

  it('says Let us pick is daytime only where evenings are offered', () => {
    expect(wayNote('relax', { windowDays: 7 }, undefined, true)).toBe('We pick a day within 7 days, daytime');
    expect(wayNote('relax', { windowDays: 7 })).toBe('We pick a day within 7 days');
  });
});

// A payment whose tier the API could not read back reports the original payment: no way to book is named.
describe('the visit a payment in progress is read back as', () => {
  const held = { day: '2026-10-07', slot: 'evening' as const };

  it('names no way to book for a tier that was not read, and the way for one that was', () => {
    expect(payingChoice(null, held, true)).toEqual({ kind: 'none' });
    expect(payingChoice('priority', held)).toEqual({ kind: 'priority', ...held });
  });
});
