/**
 * The engine's orchestrator, end to end over a fake model and the fixture price list: the test it
 * never had. No model is called and nothing is stored.
 */
import { describe, expect, it } from 'vitest';
import {
  price,
  PricingRequestError,
  reprice,
  SkuResolutionError,
  UnknownMaterialError,
  type PriceDeps,
} from './engine';
import { STANDARD_SIGNALS, type JobLine, type PriceRequest, type PricedLine } from './engine-types';
import { APPROVED_CLAIMS, BANNED_PHRASES } from './pricing-model';
import { DEFAULT_PRICING_SETTINGS, type PricingSettings } from './settings';
import { createFakeModel, createFixtureSkuLookup, type FakeModelScript } from './testing';

const skuLookup = createFixtureSkuLookup();

function setup(script: FakeModelScript = {}, settings: Partial<PricingSettings> = {}) {
  const llm = createFakeModel(script);
  const deps: PriceDeps = {
    settings: { ...DEFAULT_PRICING_SETTINGS, ...settings },
    skuLookup,
    llm,
    retryDelayMs: 0,
  };
  return { llm, deps };
}

const tap: JobLine = {
  id: 'tap',
  description: 'fix dripping kitchen tap',
  category: 'plumbing_minor',
  timeEstimateMinutes: 60,
};
const shelves: JobLine = {
  id: 'shelves',
  description: 'put up 3 shelves in the lounge',
  category: 'shelving',
  timeEstimateMinutes: 90,
};
const request = (lines: JobLine[], over: Partial<PriceRequest> = {}): PriceRequest => ({
  lines,
  signals: STANDARD_SIGNALS,
  ...over,
});

describe('price: the layers, in order', () => {
  it('references each line, asks the model once for all of them, guards each price and totals them', async () => {
    const { llm, deps } = setup({ priceFor: (id) => (id === 'tap' ? 8_940 : 12_010) });
    const result = await price(
      request([{ ...tap, materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 2 }] }, shelves]),
      deps,
    );

    // One pricing call carrying both lines; one tidy-up call per free-text line.
    expect(llm.callsFor('price_lines')).toHaveLength(1);
    expect(llm.callsFor('polish_description')).toHaveLength(2);
    const [call] = llm.callsFor('price_lines');
    expect(call?.system).toContain('Line "tap" (plumbing_minor): Reference £60.00 (6000p), hourly £45.00/hr');
    expect(call?.system).toContain('Line "shelves" (shelving): Reference £55.00 (5500p)');
    expect(call?.system).toContain('PER-UNIT category (per shelf)');
    expect(call?.system).toContain('TIME-BASED category');
    expect(call?.system).toContain("OWNER'S PRICING EXPERIENCE");
    expect(call?.user).toContain('[tap] fix dripping kitchen tap — category: plumbing_minor, est: 60min');

    const [a, b] = result.lineItems;
    // Whole pounds, inside the stored guardrails.
    expect(a).toMatchObject({
      lineId: 'tap',
      priceBasis: 'model',
      referencePricePence: 6_000,
      suggestedPricePence: 8_940,
      guardedPricePence: 8_900,
      floorPence: 6_000,
      ceilingPence: 18_000,
      // Two cartridges at 8.99 cost, plus 27%, to the pound.
      materialsCostPence: 1_798,
      materialsWithMarginPence: 2_300,
    });
    expect(a?.materials).toEqual([
      expect.objectContaining({ skuCode: 'MAT-TAP-CART-35', quantity: 2, unitCostPence: 899 }),
    ]);
    // 90 minutes: the margin floor (60 an hour) is 90; the ceiling is three times the 55 minimum.
    expect(b).toMatchObject({
      lineId: 'shelves',
      guardedPricePence: 12_000,
      floorPence: 9_000,
      ceilingPence: 16_500,
    });

    // Labour 209, less 8% of the labour (to the pound), plus materials.
    expect(result.subtotalPence).toBe(20_900);
    expect(result.batchDiscount).toMatchObject({ applied: true, discountPercent: 8, savingsPence: 1_700 });
    expect(result.totalMaterialsWithMarginPence).toBe(2_300);
    expect(result.finalPricePence).toBe(20_900 - 1_700 + 2_300);
    expect(result.finalPricePence % 100).toBe(0);
    expect(result.layerBreakdown).toEqual({
      layer1ReferencePence: 11_500,
      layer3SuggestedPence: 20_950,
      layer4FinalPence: 21_500,
    });
    expect(result.modelFallback).toBe(false);
    expect(result.priceBuckets).toBeUndefined();
    expect(result.messaging.layoutTier).toBe('standard');
    expect(result.messaging.bookingModes).toEqual(['standard_date', 'flexible_discount', 'deposit_split']);
  });

  it('raises a suggestion under the floor, the minimum or the margin, and caps one over the ceiling', async () => {
    const low = setup({ priceFor: () => 1_000 });
    const raised = await price(request([{ ...tap, timeEstimateMinutes: 120 }]), low.deps);
    // 120 minutes at 45 an hour is 90; the margin floor of 60 an hour is 120.
    expect(raised.lineItems[0]?.guardedPricePence).toBe(12_000);
    expect(raised.guardrails).toMatchObject({ floorTriggered: true, marginCheckPassed: false });

    const high = setup({ priceFor: () => 90_000 });
    const capped = await price(request([tap]), high.deps);
    expect(capped.lineItems[0]?.guardedPricePence).toBe(18_000);
    expect(capped.guardrails.ceilingTriggered).toBe(true);
    const emergency = await price(
      request([tap], { signals: { ...STANDARD_SIGNALS, urgency: 'emergency' } }),
      setup({ priceFor: () => 90_000 }).deps,
    );
    expect(emergency.lineItems[0]?.guardedPricePence).toBe(24_000);
    expect(emergency.messaging.bookingModes).toEqual(['standard_date', 'urgent_premium', 'deposit_split']);
  });

  it('a single line gets no batch discount, and the discount is capped by the settings', async () => {
    const single = await price(request([tap]), setup({ answer: { batchDiscountPercent: 12 } }).deps);
    expect(single.batchDiscount).toMatchObject({ applied: false, discountPercent: 0, savingsPence: 0 });

    const greedy = await price(request([tap, shelves]), setup({ answer: { batchDiscountPercent: 40 } }).deps);
    expect(greedy.batchDiscount.discountPercent).toBe(15);
    const tighter = await price(
      request([tap, shelves]),
      setup({ answer: { batchDiscountPercent: 40 } }, { maxBatchDiscountPercent: 5 }).deps,
    );
    expect(tighter.batchDiscount.discountPercent).toBe(5);
    const pinned = await price(
      request([tap, shelves], { batchDiscountPercentOverride: 3 }),
      setup({ answer: { batchDiscountPercent: 12 } }).deps,
    );
    expect(pinned.batchDiscount.discountPercent).toBe(3);
  });

  it('caps a returning customer’s total at 15% over what they paid before, scaled by the lines', async () => {
    const { deps } = setup({ priceFor: () => 15_000 });
    const result = await price(
      request([tap, shelves], {
        signals: {
          ...STANDARD_SIGNALS,
          isReturningCustomer: true,
          previousJobCount: 2,
          previousAvgPricePence: 8_000,
        },
      }),
      deps,
    );
    expect(result.finalPricePence).toBe(18_400);
    expect(result.guardrails.returningCapTriggered).toBe(true);
  });

  it('a reference contingency lifts the floor and leaves the time alone', async () => {
    const { deps } = setup(
      { priceFor: () => 1_000 },
      { referenceContingencyPercent: 10, minMarginPencePerHour: 0 },
    );
    const result = await price(request([{ ...tap, timeEstimateMinutes: 180 }]), deps);
    expect(result.lineItems[0]).toMatchObject({ timeEstimateMinutes: 180, guardedPricePence: 14_900 });
  });
});

describe('price: the catalogue', () => {
  it('prices a service SKU from its row, whatever the model would say, with no model call when every line is one', async () => {
    const { llm, deps } = setup();
    const result = await price(
      request([
        {
          id: 'a',
          description: 'Replace a tap cartridge',
          category: 'plumbing_minor',
          timeEstimateMinutes: 0,
          skuCode: 'TAP-CARTRIDGE-01',
        },
        {
          id: 'b',
          description: 'Fit shelves',
          category: 'shelving',
          timeEstimateMinutes: 0,
          skuCode: 'SHELF-FIT-01',
          unitCount: 1,
        },
        {
          id: 'c',
          description: 'Take away rubbish',
          category: 'waste_removal',
          timeEstimateMinutes: 0,
          skuCode: 'WASTE-LOAD-01',
          selectedTier: 'Medium van load',
        },
      ]),
      deps,
    );
    expect(llm.calls).toEqual([]);
    expect(result.lineItems.map((l) => [l.priceBasis, l.guardedPricePence, l.timeEstimateMinutes])).toEqual([
      ['catalogue', 8_500, 45],
      // One shelf asked for; the SKU's minimum of two is charged and booked.
      ['catalogue', 7_000, 55],
      ['catalogue', 16_000, 75],
    ]);
    expect(result.lineItems[1]?.sku).toMatchObject({ code: 'SHELF-FIT-01', unitCount: 2 });
    expect(result.lineItems[0]).toMatchObject({ floorPence: null, ceilingPence: null });
    // Three jobs in one visit: the deterministic 10%.
    expect(result.batchDiscount.discountPercent).toBe(10);
    expect(result.messaging.contextualHeadline).toBe('3 Jobs, One Visit');
    expect(result.messaging.requiresHumanReview).toBe(false);
    for (const bullet of result.messaging.valueBullets) expect(APPROVED_CLAIMS).toContain(bullet);
  });

  it('adds the Saturday premium once, and only on a Saturday', async () => {
    const tv: JobLine = {
      id: 'tv',
      description: 'Mount a TV on the wall',
      category: 'tv_mounting',
      timeEstimateMinutes: 0,
      skuCode: 'TV-MOUNT-01',
    };
    const { deps } = setup();
    const saturday = await price(request([tv], { scheduledDate: '2026-10-10' }), deps);
    expect(saturday.lineItems[0]).toMatchObject({ guardedPricePence: 8_500 });
    expect(saturday.lineItems[0]?.sku?.offPeakPremiumAppliedPence).toBe(1_000);
    const monday = await price(request([tv], { scheduledDate: '2026-10-12' }), deps);
    expect(monday.lineItems[0]?.guardedPricePence).toBe(7_500);
  });

  it('refuses the whole request when a SKU cannot be resolved, and asks the model nothing', async () => {
    const { llm, deps } = setup();
    const bad = price(
      request([
        tap,
        { id: 'x', description: 'x', category: 'other', timeEstimateMinutes: 30, skuCode: 'NO-SUCH-SKU' },
        { id: 'y', description: 'y', category: 'other', timeEstimateMinutes: 30, skuCode: 'OLD-SERVICE-01' },
        {
          id: 'z',
          description: 'z',
          category: 'waste_removal',
          timeEstimateMinutes: 30,
          skuCode: 'WASTE-LOAD-01',
          selectedTier: 'Enormous',
        },
      ]),
      deps,
    );
    await expect(bad).rejects.toBeInstanceOf(SkuResolutionError);
    await expect(bad).rejects.toThrow(
      /line x: NO-SUCH-SKU; line y: OLD-SERVICE-01; line z: WASTE-LOAD-01, tier Enormous/,
    );
    expect(llm.calls).toEqual([]);
  });

  it('prices materials only from the price list: an unknown or withdrawn item refuses the request', async () => {
    const { llm, deps } = setup();
    const unknown = price(
      request([
        {
          ...tap,
          materials: [
            { skuCode: 'MAT-PTFE', quantity: 1 },
            { skuCode: 'MAT-MADE-UP', quantity: 1 },
          ],
        },
      ]),
      deps,
    );
    await expect(unknown).rejects.toBeInstanceOf(UnknownMaterialError);
    await expect(unknown).rejects.toThrow(/MAT-MADE-UP \(line tap\)/);
    await expect(
      price(request([{ ...tap, materials: [{ skuCode: 'MAT-DISCONTINUED', quantity: 1 }] }]), deps),
    ).rejects.toBeInstanceOf(UnknownMaterialError);
    await expect(
      price(request([{ ...tap, materials: [{ skuCode: 'MAT-PTFE', quantity: 0 }] }]), deps),
    ).rejects.toBeInstanceOf(PricingRequestError);
    expect(llm.calls).toEqual([]);
  });

  it('prices a fixed-fee tier at the tier, and an unmeasured line from its time at the reference rate', async () => {
    const { llm, deps } = setup({ priceFor: () => 99_900 });
    const result = await price(
      request([
        {
          id: 'waste',
          description: 'clear the garage',
          category: 'waste_removal',
          timeEstimateMinutes: 30,
          fixedTier: 'full',
        },
        {
          id: 'misc',
          description: 'something nobody measured',
          category: 'general_fixing',
          timeEstimateMinutes: 60,
          priceFromTime: true,
        },
      ]),
      deps,
    );
    // Neither line needs the model's price, so it is not asked.
    expect(llm.calls).toEqual([]);
    expect(result.lineItems[0]).toMatchObject({
      priceBasis: 'fixed_tier',
      guardedPricePence: 28_000,
      timeEstimateMinutes: 90,
      fixedTier: 'full',
    });
    // 60 minutes at 30 an hour is under the 55 minimum, and under the 60-an-hour margin floor.
    expect(result.lineItems[1]).toMatchObject({
      priceBasis: 'reference',
      suggestedPricePence: 5_500,
      guardedPricePence: 6_000,
    });
  });
});

describe('price: the model, held', () => {
  it('asks again when the answer misses a line or carries no real price, then uses the second answer', async () => {
    const { llm, deps } = setup({
      priceLines: (_request, call) =>
        call === 1
          ? { lineItems: [{ lineId: 'tap', suggestedPricePence: 9_000 }] }
          : {
              lineItems: [
                { lineId: 'tap', suggestedPricePence: 9_000 },
                { lineId: 'shelves', suggestedPricePence: 11_000 },
              ],
              proposalSummary: 'x',
            },
    });
    const result = await price(request([tap, shelves]), deps);
    expect(llm.callsFor('price_lines')).toHaveLength(2);
    expect(result.modelFallback).toBe(false);
    expect(result.lineItems.map((l) => l.guardedPricePence)).toEqual([9_000, 11_000]);
    // A thin summary is asked for again on its own.
    expect(llm.callsFor('proposal_summary')).toHaveLength(1);
    expect(result.messaging.proposalSummary).toMatch(/^We'll take care of everything/);
  });

  it('when the model cannot be used at all, prices at the reference plus 30% and says so', async () => {
    const { llm, deps } = setup({
      priceLines: () => {
        throw new Error('the model is down');
      },
      summary: () => {
        throw new Error('still down');
      },
    });
    const result = await price(request([tap, shelves]), deps);
    expect(llm.callsFor('price_lines')).toHaveLength(2);
    expect(result.modelFallback).toBe(true);
    expect(result.confidence).toBe('low');
    expect(result.lineItems.map((l) => l.suggestedPricePence)).toEqual([7_800, 7_150]);
    expect(result.batchDiscount.applied).toBe(false);
    expect(result.messaging).toMatchObject({ requiresHumanReview: true });
    expect(result.reasoning).toContain(
      'The pricing model could not be used (the model is down; the model is down)',
    );
  });

  it('keeps only approved claims, drops banned phrases and exclamation marks', async () => {
    const { deps } = setup({
      answer: {
        contextualHeadline: 'Cheapest In Town!',
        contextualMessage: 'All sorted for you!',
        whatsappClosing: 'Let me know when suits',
        valueBullets: ['Fixed price — no surprises', 'Gas Safe certified', 'We never sleep'],
        whatsappValueLines: ['We never sleep'],
      },
    });
    const { messaging } = await price(request([tap]), deps);
    expect(messaging.contextualHeadline).toBe('Your Job, Sorted');
    expect(messaging.contextualMessage).toBe('All sorted for you');
    expect(messaging.whatsappClosing).toBe("Just tap the link when you're ready to book.");
    expect(messaging.valueBullets).toEqual([
      'Fixed price — no surprises',
      '£2M insured',
      'Full cleanup included',
    ]);
    expect(messaging.whatsappValueLines).toEqual(['Fixed price — no surprises', '£2M insured']);
    for (const words of Object.values(messaging).filter((v): v is string => typeof v === 'string'))
      for (const banned of BANNED_PHRASES) expect(words.toLowerCase()).not.toContain(banned.toLowerCase());
  });

  it('refuses a request it cannot price', async () => {
    const { deps } = setup();
    await expect(price(request([]), deps)).rejects.toThrow(/at least one line/);
    await expect(price(request([tap, tap]), deps)).rejects.toThrow(/appears twice/);
    await expect(price(request([{ ...tap, timeEstimateMinutes: -5 }]), deps)).rejects.toBeInstanceOf(
      PricingRequestError,
    );
  });
});

describe('price: the structural cost buckets', () => {
  const decomposed: Partial<PricingSettings> = {
    decomposedPricingEnabled: true,
    bracketCeilingMultiplier: 1,
  };

  it('off, they add nothing; on, they are folded into the lines, which reconcile to the discounted total exactly', async () => {
    const lines = [{ ...tap, requiresMaterialCollection: true }, shelves];
    const off = await price(request(lines, { visitCount: 2, travelDistanceMiles: 12 }), setup().deps);
    const on = await price(
      request(lines, { visitCount: 2, travelDistanceMiles: 12 }),
      setup({}, decomposed).deps,
    );

    expect(off.priceBuckets).toBeUndefined();
    // Two visits at 25, the 8-to-14 mile band at 20, one collection trip at 20.
    expect(on.priceBuckets).toMatchObject({
      attendancePence: 5_000,
      travelPence: 2_000,
      materialCollectionPence: 2_000,
      totalBucketsPence: 9_000,
    });
    expect(on.finalPricePence).toBe(off.finalPricePence + 9_000);
    // Labour stays pure; the shares are whole pounds and sum to what was added.
    expect(on.lineItems.map((l) => l.guardedPricePence)).toEqual(
      off.lineItems.map((l) => l.guardedPricePence),
    );
    const lineTotal = (l: PricedLine) => l.guardedPricePence + l.materialsWithMarginPence + l.adjustmentPence;
    for (const priced of [off, on]) {
      expect(priced.batchDiscount.savingsPence).toBeGreaterThan(0);
      expect(priced.lineItems.reduce((s, l) => s + lineTotal(l), 0)).toBe(priced.finalPricePence);
      expect(priced.lineItems.every((l) => l.adjustmentPence % 100 === 0)).toBe(true);
    }
    const added = on.lineItems.map((l, i) => l.adjustmentPence - (off.lineItems[i]?.adjustmentPence ?? 0));
    expect(added.reduce((s, x) => s + x, 0)).toBe(9_000);
    // The soft bracket flags and never clamps.
    expect(on.priceBuckets?.bracketCeilingExceeded).toBe(true);
    expect(on.guardrails.adjustments.join(' ')).toMatch(/flagged for review, NOT clamped/);
  });
});

describe('reprice: the same arithmetic, with no model to call', () => {
  it('gives the engine’s own price back when nothing changed, and moves labour with the time', async () => {
    const { deps } = setup({ priceFor: (id) => (id === 'tap' ? 9_000 : 12_000) });
    const drafted = await price(
      request([{ ...tap, materials: [{ skuCode: 'MAT-PTFE', quantity: 3 }] }, shelves]),
      deps,
    );
    const lines = drafted.lineItems.map((l) => ({
      lineId: l.lineId,
      description: l.description,
      category: l.category,
      timeEstimateMinutes: l.timeEstimateMinutes,
      labour: {
        kind: 'scaled' as const,
        pricedLabourPence: l.guardedPricePence,
        pricedMinutes: l.timeEstimateMinutes,
      },
      materials: l.materials,
    }));
    const base = { signals: STANDARD_SIGNALS, batchDiscountPercent: drafted.batchDiscount.discountPercent };

    const same = reprice({ ...base, lines }, deps.settings);
    expect(same.finalPricePence).toBe(drafted.finalPricePence);
    expect(same.lineItems.map((l) => [l.priceBasis, l.guardedPricePence])).toEqual([
      ['model', 9_000],
      ['model', 12_000],
    ]);

    // The tap takes 75 minutes, not 60: the same rate a minute, to the pound.
    const longer = reprice(
      { ...base, lines: [{ ...lines[0]!, timeEstimateMinutes: 75 }, lines[1]!] },
      deps.settings,
    );
    expect(longer.lineItems[0]).toMatchObject({
      priceBasis: 'scaled',
      suggestedPricePence: 11_250,
      guardedPricePence: 11_300,
    });
    expect(longer.finalPricePence).toBeGreaterThan(drafted.finalPricePence);

    // A much shorter time cannot take the line under its floor.
    const shorter = reprice(
      { ...base, lines: [{ ...lines[0]!, timeEstimateMinutes: 10 }, lines[1]!] },
      deps.settings,
    );
    expect(shorter.lineItems[0]).toMatchObject({
      suggestedPricePence: 1_500,
      guardedPricePence: 6_000,
      floorPence: 6_000,
    });
  });

  it('holds a catalogue line’s price when its time changes, and prices an unmeasured line from its time', () => {
    const totals = reprice(
      {
        signals: STANDARD_SIGNALS,
        batchDiscountPercent: 0,
        lines: [
          {
            lineId: 'a',
            description: 'Replace a tap cartridge',
            category: 'plumbing_minor',
            timeEstimateMinutes: 70,
            labour: { kind: 'held', basis: 'catalogue', labourPence: 8_500 },
            materials: [],
          },
          {
            lineId: 'b',
            description: 'ease a sticking door',
            category: 'door_fitting',
            timeEstimateMinutes: 120,
            labour: { kind: 'reference' },
            materials: [],
          },
        ],
      },
      DEFAULT_PRICING_SETTINGS,
    );
    expect(totals.lineItems[0]).toMatchObject({
      priceBasis: 'catalogue',
      guardedPricePence: 8_500,
      floorPence: null,
    });
    // 120 minutes at 35 an hour is 70; the margin floor of 60 an hour makes it 120.
    expect(totals.lineItems[1]).toMatchObject({ priceBasis: 'reference', guardedPricePence: 12_000 });
    expect(totals.finalPricePence).toBe(20_500);
  });
});

it('keeps emergency labour at its published rate across time edits and added lines', () => {
  const line = (lineId: string, minutes: number) => ({
    lineId,
    description: 'Stop a leak',
    category: 'plumbing_minor' as const,
    timeEstimateMinutes: minutes,
    labour: { kind: 'reference' as const },
    materials: [],
  });
  for (const [lines, expected] of [
    [[line('a', 30)], 9000],
    [[line('a', 60)], 9000],
    [[line('a', 30), line('b', 30)], 9000],
    [[line('a', 60), line('b', 60)], 18000],
    [[line('a', 1)], 9000],
  ] as const) {
    const result = reprice(
      {
        lines: [...lines],
        signals: { ...STANDARD_SIGNALS, isReturningCustomer: true, previousAvgPricePence: 100 },
        batchDiscountPercent: 15,
        emergencyRate: { hourlyPence: 9000, minimumChargePence: 9000 },
      },
      DEFAULT_PRICING_SETTINGS,
    );
    expect(result.finalPricePence).toBe(expected);
    expect(result.lineItems.map((item) => item.guardedPricePence)).toEqual(
      lines.map((item) => Math.round((item.timeEstimateMinutes * 9000) / 60)),
    );
    expect(
      result.lineItems.reduce((sum, item) => sum + item.guardedPricePence + item.adjustmentPence, 0),
    ).toBe(expected);
  }
});
