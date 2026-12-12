/**
 * The price factors: Handy's price card through the fixed pipeline. With every rule off the price
 * is the rate card's arithmetic; the launch set (category floor, time block, whole pounds) is on by default; each
 * rule moves what it says, in the registry's order; the entries add up to the total; a basis prices
 * the same again; the tier-capacity hook only ever moves a discount. No rule reads who the customer is.
 */
import { describe, expect, it } from 'vitest';
import {
  areaOf,
  DEFAULT_PRICE_FACTORS,
  lineHourlyPence,
  NO_FACTOR_INPUTS,
  NO_PRICE_FACTORS,
  PRICE_FACTOR_NAMES,
  PriceFactorVersionError,
  priceFactorBasis,
  priceWithFactors,
  replayPriceFactors,
  tierCapacityDiscounts,
  type FactorLineInput,
  type PriceCard,
  type PriceFactorInputs,
  type PriceFactorsConfig,
} from './price-factors';
import { priceAtRateCard } from './rate-card';

const RATE = { hourlyPence: 4500, minimumChargePence: 6000, materialsMarkupBps: 1500 };
const CARD: PriceCard = {
  version: 1,
  ...RATE,
  categoryHourlyPence: {},
  categoryMinimumPence: {},
  areas: { enabled: false, rules: [] },
};

const TAP: FactorLineInput = {
  key: 'tap',
  category: 'plumbing_minor',
  minutes: 90,
  materials: [
    { ref: 'sku:mixer-tap-chrome', quantity: 1, unitCostPence: 5500 },
    { ref: 'sku:flexi-tap-connector-pair', quantity: 1, unitCostPence: 900 },
  ],
  categoryMinimumPence: 6000,
};
const SHELF: FactorLineInput = {
  key: 'shelf',
  category: 'shelving',
  minutes: 30,
  materials: [],
  categoryMinimumPence: 5500,
};
const PATCH: FactorLineInput = {
  key: 'patch',
  category: 'plastering',
  minutes: 60,
  materials: [{ ref: 'receipt', quantity: 1, unitCostPence: 1234, atCost: true }],
  categoryMinimumPence: 7000,
};
const FENCE: FactorLineInput = {
  key: 'fence',
  category: 'fencing',
  minutes: 300,
  materials: [{ ref: 'sku:fence-panel-6x6', quantity: 3, unitCostPence: 3800 }],
  categoryMinimumPence: 5000,
};

const on = (patch: Partial<{ [K in keyof PriceFactorsConfig]: Partial<PriceFactorsConfig[K]> }>) =>
  Object.fromEntries(
    Object.entries(NO_PRICE_FACTORS).map(([name, factor]) => [
      name,
      { ...factor, ...(patch as Record<string, object>)[name] },
    ]),
  ) as unknown as PriceFactorsConfig;

const inputs = (patch: Partial<PriceFactorInputs> = {}): PriceFactorInputs => ({
  ...NO_FACTOR_INPUTS,
  ...patch,
});

const addsUp = (price: ReturnType<typeof priceWithFactors>) => {
  expect(price.lines.reduce((sum, l) => sum + l.totalPence, 0)).toBe(price.totalPence);
  for (const [i, line] of price.lines.entries()) {
    expect(line.totalPence).toBe(line.labourPence + line.materialsPence + line.adjustmentPence);
    expect(line.totalPence).toBeGreaterThanOrEqual(0);
    expect(price.entries.reduce((sum, e) => sum + (e.perLinePence[i] ?? 0), 0)).toBe(line.totalPence);
  }
  expect(price.entries.reduce((sum, e) => sum + e.effectPence, 0)).toBe(price.totalPence);
};

describe('the price factors', () => {
  it('price exactly as the rate card does with every rule off', () => {
    for (const lines of [[TAP], [SHELF], [SHELF, PATCH], [TAP, SHELF, PATCH]]) {
      const factored = priceWithFactors(lines, CARD, NO_PRICE_FACTORS, NO_FACTOR_INPUTS);
      const plain = priceAtRateCard(lines, RATE);
      expect(factored.totalPence).toBe(plain.totalPence);
      expect(factored.minimumTopUpPence).toBe(plain.minimumTopUpPence);
      expect(
        factored.lines.map(
          ({ key, labourPence, materialsPence, materialsCostPence, adjustmentPence, totalPence }) => ({
            key,
            labourPence,
            materialsPence,
            materialsCostPence,
            adjustmentPence,
            totalPence,
          }),
        ),
      ).toEqual(plain.lines);
      // The card's own rules are on the record too.
      expect(factored.entries.map((e) => e.name)).toEqual([
        'rate_card_labour',
        'materials_markup',
        'minimum_charge',
      ]);
      addsUp(factored);
    }
  });

  it('switch the launch set on by default: the category floor, the time block and whole pounds, nothing else', () => {
    const switchedOn = PRICE_FACTOR_NAMES.filter((name) => DEFAULT_PRICE_FACTORS[name]?.enabled);
    expect(switchedOn).toEqual(['category_floor', 'time_block', 'whole_pounds']);
    const price = priceWithFactors([FENCE, SHELF], CARD, DEFAULT_PRICE_FACTORS, NO_FACTOR_INPUTS);
    expect(price.entries.map((e) => [e.name, e.stage, e.appliesTo])).toEqual([
      ['rate_card_labour', 'base', 'labour'],
      ['category_floor', 'base', 'labour'],
      ['materials_markup', 'line', 'materials'],
      ['time_block', 'bundle', 'labour'],
      ['minimum_charge', 'base', 'total'],
      ['whole_pounds', 'rounding', 'total'],
    ]);
    // The visit's £247.50 of labour is above its highest minimum (£55), so the floor adds nothing;
    // five and a half hours on site take 5% off labour.
    expect(price.entries[1]).toMatchObject({ version: 2, effectPence: 0, perLinePence: [0, 0] });
    expect(price.entries[3]).toMatchObject({ inputs: { minutes: 330, percent: 5 } });
    expect(price.discountPence).toBe(1200);
    // £366.60 comes to £367, the 40p on the heavier line.
    expect(price.entries[5]).toMatchObject({ effectPence: 40, perLinePence: [40, 0] });
    expect(price.totalPence).toBe(36_700);
    addsUp(price);
  });

  it('take the time block off labour by the minutes on site, however the work is split into lines', () => {
    const config = on({ time_block: { ...DEFAULT_PRICE_FACTORS.time_block, enabled: true } });
    const hour = (key: string, minutes = 60): FactorLineInput => ({ ...SHELF, key, minutes });
    const percent = (lines: FactorLineInput[]) =>
      priceWithFactors(lines, CARD, config, NO_FACTOR_INPUTS).discountPercent;
    expect(percent([hour('a'), hour('b'), hour('c')])).toBe(0);
    expect(percent([hour('a', 240)])).toBe(5);
    expect(percent([hour('a'), hour('b'), hour('c'), hour('d')])).toBe(5);
    expect(percent([hour('a', 480)])).toBe(10);
    expect(percent([hour('a', 240), hour('b', 240)])).toBe(10);
    // Never above its cap, whatever a block says.
    const greedy = on({
      time_block: { enabled: true, version: 1, blocks: [{ minMinutes: 60, percent: 40 }], maxPercent: 15 },
    });
    expect(priceWithFactors([hour('a')], CARD, greedy, NO_FACTOR_INPUTS).discountPercent).toBe(15);
  });

  it('price each line at the card’s rate for its category, and the area’s rate once the hook is on', () => {
    const card: PriceCard = {
      ...CARD,
      version: 3,
      categoryHourlyPence: { plumbing_minor: 5500 },
      areas: {
        enabled: true,
        rules: [{ area: 'outer', postcodePrefixes: ['NG16', 'DE7'], hourlyPercent: 10 }],
      },
    };
    expect(lineHourlyPence(card, 'plumbing_minor', null)).toBe(5500);
    expect(lineHourlyPence(card, 'shelving', 'outer')).toBe(4950);
    expect(areaOf(card, 'ng16 2aa')).toBe('outer');
    expect(areaOf(card, 'NG1 1AA')).toBeNull();
    expect(areaOf({ ...card, areas: { ...card.areas, enabled: false } }, 'NG16 2AA')).toBeNull();
    const inside = priceWithFactors([TAP, SHELF], card, NO_PRICE_FACTORS, NO_FACTOR_INPUTS);
    // 90 minutes at £55 and 30 at £45.
    expect(inside.lines.map((l) => l.labourPence)).toEqual([8250, 2250]);
    expect(inside.entries[0]).toMatchObject({ inputs: { cardVersion: 3, hourlyPence: [5500, 4500] } });
    const outer = priceWithFactors([TAP, SHELF], card, NO_PRICE_FACTORS, inputs({ area: 'outer' }));
    expect(outer.entries.find((e) => e.name === 'area_rate')).toMatchObject({
      inputs: { area: 'outer', hourlyPercent: 10 },
      perLinePence: [825, 225],
    });
    addsUp(outer);
  });

  it('hold a returning customer to the cap above what they paid before, never under the minimum charge', () => {
    const config = on({ returning_cap: { enabled: true } });
    const capped = priceWithFactors(
      [TAP],
      CARD,
      config,
      inputs({ returning: { previousJobCount: 2, previousAvgPricePence: 10_000 } }),
    );
    expect(capped.returningCapTriggered).toBe(true);
    expect(capped.totalPence).toBe(11_500);
    addsUp(capped);
    expect(priceWithFactors([TAP], CARD, config, NO_FACTOR_INPUTS).totalPence).toBe(14_110);
    const tiny = priceWithFactors(
      [SHELF],
      CARD,
      config,
      inputs({ returning: { previousJobCount: 1, previousAvgPricePence: 1000 } }),
    );
    expect(tiny.totalPence).toBe(6000);
  });

  it('add the structural costs and round to whole pounds when switched on', () => {
    const config = on({ structural_costs: { enabled: true }, whole_pounds: { enabled: true } });
    const price = priceWithFactors([TAP], CARD, config, inputs({ travelDistanceMiles: 12 }));
    expect(price.structural).toMatchObject({
      attendancePence: 2500,
      travelPence: 2000,
      totalBucketsPence: 4500,
    });
    expect(price.totalPence).toBe(18_600);
    addsUp(price);
  });

  it('leave the account hook off by default, and apply only the account terms that match once on', () => {
    const booked = inputs({ jobContext: { accountType: 'letting_agent', underContract: true } });
    expect(priceWithFactors([TAP], CARD, DEFAULT_PRICE_FACTORS, booked).totalPence).toBe(
      priceWithFactors([TAP], CARD, DEFAULT_PRICE_FACTORS, NO_FACTOR_INPUTS).totalPence,
    );
    const config = on({
      job_context: { enabled: true, rules: [{ percent: -10, underContract: true }], maxPercent: 10 },
    });
    expect(priceWithFactors([TAP], CARD, config, booked).lines[0]!.labourPence).toBe(6075);
    expect(priceWithFactors([TAP], CARD, config, NO_FACTOR_INPUTS).lines[0]!.labourPence).toBe(6750);
  });

  it('price a basis again, entry for entry, and refuse a rule version this code does not have', () => {
    const config = on({
      category_floor: { enabled: true },
      time_block: { ...DEFAULT_PRICE_FACTORS.time_block, enabled: true },
      structural_costs: { enabled: true },
      whole_pounds: { enabled: true },
    });
    const factorInputs = inputs({ travelDistanceMiles: 18, materialCollection: true });
    const lines = [TAP, SHELF, PATCH, FENCE];
    const price = priceWithFactors(lines, CARD, config, factorInputs);
    const basis = priceFactorBasis(lines, CARD, config, factorInputs);
    const again = replayPriceFactors(JSON.parse(JSON.stringify(basis)), price.entries);
    expect(again).toEqual(price);

    expect(() => replayPriceFactors({ ...basis, pipeline: 1 })).toThrow(PriceFactorVersionError);
    expect(() =>
      replayPriceFactors(
        basis,
        price.entries.map((e) => ({ ...e, version: e.version + 1 })),
      ),
    ).toThrow(PriceFactorVersionError);
    expect(() =>
      priceWithFactors(
        lines,
        CARD,
        on({ time_block: { ...DEFAULT_PRICE_FACTORS.time_block, enabled: true, version: 2 } }),
        factorInputs,
      ),
    ).toThrow(PriceFactorVersionError);
  });

  // The captain's choice at review: a mount keeps its £120, its extras' time is charged on top.
  it.each([
    // An hour of mounting held at £120, and 30 minutes of cables at £67 an hour on top.
    ['an hour’s mount and 30 minutes of cables', 90, 30, 15_350],
    // Two hours of mounting is £134, above the minimum, and the cables add their £33.50.
    ['two hours’ mount and 30 minutes of cables', 150, 30, 16_750],
    ['a plain two-hour mount', 120, 0, 13_400],
    // An edit left less time than the extras recorded: all of it is charged on top.
    ['a line cut below its extras', 15, 30, 13_675],
  ])('charge a line’s extras on top of its category minimum: %s', (_, minutes, extraMinutes, labour) => {
    const mount: FactorLineInput = {
      key: 'mount',
      category: 'tv_mounting',
      minutes,
      extraMinutes,
      materials: [],
      categoryMinimumPence: 12_000,
    };
    const config = on({ category_floor: { enabled: true } });
    const card = { ...CARD, hourlyPence: 6700 };
    const price = priceWithFactors([mount], card, config, NO_FACTOR_INPUTS);
    expect(price.labourPence).toBe(labour);
    addsUp(price);
    const basis = priceFactorBasis([mount], card, config, NO_FACTOR_INPUTS);
    expect(replayPriceFactors(JSON.parse(JSON.stringify(basis))).labourPence).toBe(labour);
  });

  // HAO-1046 part 1: a visit of small tasks was charged each task's own minimum, so two tasks
  // worth £67.50 of labour went out at £125.
  describe('the category floor on a visit of several tasks', () => {
    const labour = (version: 1 | 2, lines: FactorLineInput[]) => {
      const config = on({ category_floor: { enabled: true, version } });
      return priceWithFactors(lines, CARD, config, NO_FACTOR_INPUTS);
    };

    it('version 2 holds the whole visit to its highest minimum, shared over the tasks by their labour', () => {
      // Shelf 30 min (£22.50, minimum £55) and patch 60 min (£45, minimum £70): £67.50 of work.
      const price = labour(2, [SHELF, PATCH]);
      expect(price.labourPence).toBe(7000);
      expect(price.lines.map((l) => l.labourPence)).toEqual([2333, 4667]);
      expect(price.entries.find((e) => e.name === 'category_floor')!.version).toBe(2);
      addsUp(price);
    });

    it('version 2 raises nothing when the visit’s labour is above its highest minimum', () => {
      const price = labour(2, [TAP, SHELF]);
      expect(price.labourPence).toBe(6750 + 2250);
      addsUp(price);
    });

    it('version 2 charges a lone task as version 1 does', () => {
      expect(labour(2, [SHELF]).labourPence).toBe(labour(1, [SHELF]).labourPence);
      expect(labour(2, [SHELF]).labourPence).toBe(5500);
    });

    it('version 1 is kept: each task is raised to its own minimum, and a stored basis replays at it', () => {
      const config = on({ category_floor: { enabled: true, version: 1 } });
      const price = priceWithFactors([SHELF, PATCH], CARD, config, NO_FACTOR_INPUTS);
      expect(price.labourPence).toBe(5500 + 7000);
      expect(price.entries.find((e) => e.name === 'category_floor')!.version).toBe(1);
      const basis = priceFactorBasis([SHELF, PATCH], CARD, config, NO_FACTOR_INPUTS);
      const again = replayPriceFactors(JSON.parse(JSON.stringify(basis)), price.entries);
      expect(again).toEqual(price);
    });

    it('version 2 counts a typed line’s labour towards the visit minimum', () => {
      // Ben typed £200 for a mount; a 15-minute shelf beside it is not raised to its own £55.
      const mount: FactorLineInput = {
        key: 'mount',
        category: 'tv_mounting',
        minutes: 90,
        materials: [],
        categoryMinimumPence: 12_000,
        typedPricePence: 20_000,
      };
      const shelf = { ...SHELF, minutes: 15 };
      const price = labour(2, [mount, shelf]);
      expect(price.lines.map((l) => l.labourPence)).toEqual([20_000, 1125]);
      expect(labour(1, [mount, shelf]).lines[1]!.labourPence).toBe(5500);
    });

    it('is version 2 by default', () => {
      expect(DEFAULT_PRICE_FACTORS.category_floor.version).toBe(2);
      expect(() => labour(2, [SHELF])).not.toThrow();
      expect(() =>
        priceWithFactors(
          [SHELF],
          CARD,
          on({ category_floor: { enabled: true, version: 3 } }),
          NO_FACTOR_INPUTS,
        ),
      ).toThrow(PriceFactorVersionError);
    });
  });

  it('replays carried work and uplifts with balanced lines and versioned entries', () => {
    const basis = priceFactorBasis([TAP], CARD, NO_PRICE_FACTORS, NO_FACTOR_INPUTS);
    basis.adjustments = [
      { name: 'carried_forward', version: 1, priorVersionId: 'previous', lineKey: 'kept', amountPence: 6750 },
      { name: 'reissue_uplift', version: 1, priorVersionId: 'previous', lineKey: TAP.key, amountPence: 350 },
      { name: 'reissue_uplift', version: 1, priorVersionId: 'previous', lineKey: 'kept', amountPence: 350 },
    ];
    basis.lineOrder = ['kept', 'declined', TAP.key];
    const price = replayPriceFactors(JSON.parse(JSON.stringify(basis)));
    expect(price.lines.map((line) => line.key)).toEqual(basis.lineOrder);
    expect(price.lines[1]!.totalPence).toBe(0);
    expect(price.totalPence).toBe(
      priceWithFactors([TAP], CARD, NO_PRICE_FACTORS, NO_FACTOR_INPUTS).totalPence + 7450,
    );
    expect(price.lines.reduce((sum, line) => sum + line.totalPence, 0)).toBe(price.totalPence);
    expect(price.entries.reduce((sum, entry) => sum + entry.effectPence, 0)).toBe(price.totalPence);
    for (const [index, line] of price.lines.entries())
      expect(price.entries.reduce((sum, entry) => sum + entry.perLinePence[index]!, 0)).toBe(line.totalPence);
    expect(replayPriceFactors(basis, price.entries)).toEqual(price);
    expect(() => replayPriceFactors({ ...basis, lineOrder: [TAP.key] })).toThrow();
    expect(() => replayPriceFactors({ ...basis, lineOrder: [TAP.key, 'kept', 'kept'] })).toThrow();
    for (const adjustment of basis.adjustments) {
      adjustment.version = 2;
      expect(() => replayPriceFactors(basis)).toThrow(PriceFactorVersionError);
      adjustment.version = 1;
    }
  });

  it('move the Flex and Relax discounts with the diary within their bounds, and never Pick a Day or Priority', () => {
    const tiers = [
      { tier: 'pick_a_day', discountBps: 0 },
      { tier: 'flex', discountBps: 1000 },
      { tier: 'relax', discountBps: 1500 },
    ];
    // Priority's premium never moves with demand, even under a bound naming it.
    const priority = [{ tier: 'priority', discountBps: 0 }];
    const named = {
      ...DEFAULT_PRICE_FACTORS.tier_capacity,
      enabled: true,
      bounds: [{ tier: 'priority' as never, minDiscountBps: 0, maxDiscountBps: 5000 }],
    };
    for (const bps of [0, 9999])
      expect(tierCapacityDiscounts(priority, named, bps)).toEqual({ tiers: priority, moved: false });
    const hook = { ...DEFAULT_PRICE_FACTORS.tier_capacity, enabled: true };
    const at = (bps: number | null, h = hook) =>
      tierCapacityDiscounts(tiers, h, bps).tiers.map((t) => t.discountBps);
    // Switched off, the published discounts stand whatever the diary.
    expect(at(2000, { ...hook, enabled: false })).toEqual([0, 1000, 1500]);
    expect(at(null)).toEqual([0, 1000, 1500]);
    // Flex while thin (hos-day-packer-strategy) is off by default since 14 Nov 2026: published
    // depths only. Switched on, a quiet diary deepens them to -15% and -20%; from 60% the published
    // -10% and -15% stand, and a full diary keeps them there.
    expect(DEFAULT_PRICE_FACTORS.tier_capacity.enabled).toBe(false);
    expect(at(2000, DEFAULT_PRICE_FACTORS.tier_capacity)).toEqual([0, 1000, 1500]);
    expect(at(4000)).toEqual([0, 1500, 2000]);
    expect(at(5999)).toEqual([0, 1500, 2000]);
    expect(at(6000)).toEqual([0, 1000, 1500]);
    expect(at(7000)).toEqual([0, 1000, 1500]);
    expect(at(9000)).toEqual([0, 1000, 1500]);
    expect(tierCapacityDiscounts(tiers, hook, 4000).moved).toBe(true);
    expect(tierCapacityDiscounts(tiers, hook, 9000).moved).toBe(false);
    // Wider bounds still make a full diary's discounts shallow.
    const wide = {
      ...hook,
      bounds: [
        { tier: 'flex' as const, minDiscountBps: 500, maxDiscountBps: 1_000 },
        { tier: 'relax' as const, minDiscountBps: 0, maxDiscountBps: 2_000 },
      ],
    };
    expect(at(9000, wide)).toEqual([0, 500, 0]);
    expect(tierCapacityDiscounts(tiers, wide, 9000).moved).toBe(true);
  });

  it('have a closed list including only the typed commercial policy', () => {
    expect(PRICE_FACTOR_NAMES).toEqual([
      'category_floor',
      'minimum_margin',
      'job_context',
      'structural_costs',
      'time_block',
      'returning_cap',
      'whole_pounds',
      'tier_capacity',
      'commercial',
    ]);
    expect(Object.keys(DEFAULT_PRICE_FACTORS)).toEqual(PRICE_FACTOR_NAMES);
    // The inputs are the work, the area, the diary and the account: nothing about a person.
    expect(Object.keys(NO_FACTOR_INPUTS).sort()).toEqual([
      'area',
      'diary',
      'jobContext',
      'materialCollection',
      'returning',
      'travelDistanceMiles',
      'visitCount',
    ]);
    expect(JSON.stringify(DEFAULT_PRICE_FACTORS)).not.toMatch(
      /age|gender|segment|owner|tenant|property|urgen|surge/i,
    );
  });
});

/** The captain's answer on hand-made quotes: Ben types a job's price over Handy's, and it holds. */
describe('a typed line price', () => {
  const config = on({ time_block: { enabled: true }, whole_pounds: { enabled: true } });
  const typedTap: FactorLineInput = { ...TAP, typedPricePence: 20_050 };
  const longShelf: FactorLineInput = { ...SHELF, minutes: 180 };

  it('is what the line costs, parts included, while its time still makes the visit long', () => {
    const price = priceWithFactors([typedTap, longShelf], CARD, config, inputs());
    // The parts are £64 at cost and 15% on top; labour is the rest of the typed £200.50.
    expect(price.lines[0]).toMatchObject({ materialsPence: 7360, labourPence: 12_690, totalPence: 20_050 });
    // 270 minutes reach the 5% block, taken off the shelf's £135 alone and rounded to £7.
    expect(price.discountPence).toBe(700);
    expect(price.lines[1]!.totalPence).toBe(12_800);
    expect(price.totalPence).toBe(32_850);
    expect(price.entries.reduce((sum, entry) => sum + entry.effectPence, 0)).toBe(32_850);
    expect(price.entries.map((entry) => entry.perLinePence.length)).toEqual(price.entries.map(() => 2));
  });

  it('holds when the other job is taken off, and counts towards the minimum charge', () => {
    const basis = priceFactorBasis([typedTap, SHELF], CARD, config, inputs());
    // Half an hour of shelving is £22.50: the typed job already covers the £60 minimum charge.
    expect(replayPriceFactors(basis).lines.map((line) => line.totalPence)).toEqual([20_050, 2300]);
    expect(replayPriceFactors({ ...basis, lines: [typedTap] }).totalPence).toBe(20_050);
    expect(replayPriceFactors({ ...basis, lines: [SHELF] }).totalPence).toBe(6000);
  });
});
