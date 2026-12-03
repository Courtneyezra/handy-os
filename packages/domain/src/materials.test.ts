import { describe, expect, it } from 'vitest';
import { materialsCostPence, receiptOverspendPence } from './materials';
import { priceBand } from './own-price';
import { DEFAULT_PRICE_FACTORS, NO_FACTOR_INPUTS, priceWithFactors } from './price-factors';
import { lineMaterialsAtMarkup, lineMaterialsCost, priceAtRateCard } from './rate-card';

describe('materials on a line', () => {
  const tap = { ref: 'sku:tap', quantity: 1, unitCostPence: 4500 };
  const valve = { ref: 'allowance:valve', quantity: 2, unitCostPence: 450 };

  it('charges cost plus the mark-up, a receipt at cost, and nothing for what the customer supplies', () => {
    expect(lineMaterialsCost([tap, valve])).toBe(5400);
    expect(lineMaterialsAtMarkup([tap, valve], 2700)).toBe(5715 + 1143);
    expect(lineMaterialsAtMarkup([{ ...tap, atCost: true }], 2700)).toBe(4500);
    expect(lineMaterialsCost([{ ...tap, customerSupplies: true }, valve])).toBe(900);
    expect(lineMaterialsAtMarkup([{ ...tap, customerSupplies: true }, valve], 2700)).toBe(1143);
    expect(materialsCostPence([{ ...tap, customerSupplies: true }, valve])).toBe(900);
    const priced = priceAtRateCard(
      [{ key: 'a', minutes: 60, materials: [{ ...tap, customerSupplies: true }] }],
      { hourlyPence: 6000, minimumChargePence: 0, materialsMarkupBps: 2700 },
    );
    expect(priced.materialsPence).toBe(0);
    expect(priced.totalPence).toBe(6000);
  });
});

// Intent: the founder's ruling of 23 Nov 2026, that the guide band is on labour only.
describe('the band on labour only', () => {
  it('leaves the materials in the price where they are', () => {
    // £200 of which £50 is materials: 10% of the £150 labour is £15 either way.
    expect(priceBand(20_000, 10, 5_000)).toEqual({ lowPence: 18_500, highPence: 21_500 });
    // With no materials it is the whole price, as before.
    expect(priceBand(20_000, 10)).toEqual({ lowPence: 18_000, highPence: 22_000 });
  });
});

describe('a receipt against what the quote allowed', () => {
  it("is within the quote until the line's materials are used up, then the rest is overspend", () => {
    expect(receiptOverspendPence({ quotedCostPence: 5_000, alreadySpentPence: 0, receiptPence: 4_800 })).toBe(
      0,
    );
    expect(receiptOverspendPence({ quotedCostPence: 5_000, alreadySpentPence: 0, receiptPence: 5_000 })).toBe(
      0,
    );
    expect(
      receiptOverspendPence({ quotedCostPence: 5_000, alreadySpentPence: 3_000, receiptPence: 2_600 }),
    ).toBe(600);
    expect(receiptOverspendPence({ quotedCostPence: 0, alreadySpentPence: 0, receiptPence: 1_250 })).toBe(
      1_250,
    );
    expect(
      receiptOverspendPence({ quotedCostPence: 5_000, alreadySpentPence: 9_000, receiptPence: 100 }),
    ).toBe(100);
  });
});

describe('a line of materials alone', () => {
  it('carries no labour minimum: a receipt over the quote is charged as the receipt, not as a job', () => {
    const card = {
      version: 1,
      hourlyPence: 6000,
      minimumChargePence: 0,
      materialsMarkupBps: 2700,
      categoryHourlyPence: {},
      categoryMinimumPence: {},
      areas: { enabled: false, rules: [] },
    };
    const price = priceWithFactors(
      [
        { key: 'work', category: 'plumbing_minor', minutes: 60, materials: [], categoryMinimumPence: 8000 },
        {
          key: 'materials-1',
          category: 'plumbing_minor',
          minutes: 0,
          materials: [{ ref: 'receipt', quantity: 1, unitCostPence: 300, atCost: true }],
          categoryMinimumPence: 8000,
        },
      ],
      card,
      DEFAULT_PRICE_FACTORS,
      NO_FACTOR_INPUTS,
    );
    // The worked line is held up to its category's minimum; the materials line is its receipt and nothing more.
    expect(price.lines[0]!.labourPence + price.lines[0]!.adjustmentPence).toBeGreaterThanOrEqual(8000);
    expect(price.lines[1]!.labourPence).toBe(0);
    expect(price.lines[1]!.materialsPence).toBe(300);
  });
});
