import { describe, expect, it } from 'vitest';
import { JOB_CATEGORIES } from '@handy-os/contracts';
import { getCategoriesByModel, getPricingConfig, PRICING_MODELS } from './pricing-models';
import { CATEGORY_RATES, getReferencePrice } from './reference-rates';

describe('one vocabulary', () => {
  it('every job category has a reference rate and a pricing model, and nothing else does', () => {
    expect(Object.keys(CATEGORY_RATES).sort()).toEqual([...JOB_CATEGORIES].sort());
    expect(Object.keys(PRICING_MODELS).sort()).toEqual([...JOB_CATEGORIES].sort());
    for (const category of JOB_CATEGORIES) {
      const rate = CATEGORY_RATES[category];
      expect(rate.low, category).toBeLessThanOrEqual(rate.hourly);
      expect(rate.hourly, category).toBeLessThanOrEqual(rate.high);
      expect(rate.min, category).toBeGreaterThan(0);
    }
    const byModel = (['time', 'per_unit', 'fixed'] as const).flatMap(getCategoriesByModel);
    expect(byModel.sort()).toEqual([...JOB_CATEGORIES].sort());
    expect(getPricingConfig('waste_removal').fixedTiers?.map((t) => t.id)).toEqual([
      'small',
      'medium',
      'full',
    ]);
  });
});

describe('getReferencePrice', () => {
  it('pro-rates the hourly rate and never goes under the minimum charge', () => {
    expect(getReferencePrice('plumbing_minor', 120)).toMatchObject({
      hourlyRatePence: 4500,
      minimumChargePence: 6000,
      calculatedReferencePence: 9000,
      marketRange: { lowPence: 4000, highPence: 6500 },
    });
    expect(getReferencePrice('plumbing_minor', 15).calculatedReferencePence).toBe(6000);
  });
});

// The reference contingency is a uniform uplift baked into the reference anchor (the hourly rate and
// the minimum charge). Because the reference both anchors the model's price and sets the per-line
// floor, the buffer flows into every quote WITHOUT padding time, so the time stays honest.
describe('getReferencePrice: the reference contingency', () => {
  const CAT = 'tv_mounting' as const;

  it('0% is an exact no-op', () => {
    expect(getReferencePrice(CAT, 60, 0)).toEqual(getReferencePrice(CAT, 60));
  });

  it('uplifts the hourly rate and the minimum charge by the contingency', () => {
    const base = getReferencePrice(CAT, 60, 0);
    const buffered = getReferencePrice(CAT, 60, 10);
    expect(buffered.hourlyRatePence).toBe(Math.round(base.hourlyRatePence * 1.1));
    expect(buffered.minimumChargePence).toBe(Math.round(base.minimumChargePence * 1.1));
  });

  it('lifts the calculated reference about 10% for a line above its minimum', () => {
    const ratio =
      getReferencePrice(CAT, 180, 10).calculatedReferencePence /
      getReferencePrice(CAT, 180, 0).calculatedReferencePence;
    expect(ratio).toBeGreaterThan(1.08);
    expect(ratio).toBeLessThan(1.12);
  });

  it('leaves the market range raw: the buffer is the business’s, not the market’s', () => {
    expect(getReferencePrice(CAT, 60, 10).marketRange).toEqual(getReferencePrice(CAT, 60, 0).marketRange);
  });

  it('ignores a negative contingency: the reference is never discounted', () => {
    const base = getReferencePrice(CAT, 60, 0);
    const negative = getReferencePrice(CAT, 60, -20);
    expect(negative.hourlyRatePence).toBe(base.hourlyRatePence);
    expect(negative.minimumChargePence).toBe(base.minimumChargePence);
  });
});
