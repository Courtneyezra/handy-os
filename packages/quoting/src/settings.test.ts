import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRICING_SETTINGS,
  PRICING_SETTING_NAMES,
  pricingSettingKey,
  resolvePricingSettings,
} from './settings';

describe('pricing settings', () => {
  it('each has a key of its own under pricing., and the defaults are the values the business prices on', () => {
    expect(pricingSettingKey('materialsMarginPercent')).toBe('pricing.materials_margin_percent');
    expect(pricingSettingKey('timeSteps')).toBe('pricing.time_steps');
    expect(pricingSettingKey('handymanMaxSteps')).toBe('pricing.handyman_max_steps');
    expect(pricingSettingKey('handymanLabourSharePercent')).toBe('pricing.handyman_labour_share_percent');
    expect(new Set(PRICING_SETTING_NAMES.map(pricingSettingKey)).size).toBe(PRICING_SETTING_NAMES.length);
    expect([...PRICING_SETTING_NAMES].sort()).toEqual(Object.keys(DEFAULT_PRICING_SETTINGS).sort());
    expect(DEFAULT_PRICING_SETTINGS).toMatchObject({
      materialsMarginPercent: 27,
      depositPercent: 30,
      maxBatchDiscountPercent: 15,
      minMarginPencePerHour: 6_000,
      decomposedPricingEnabled: false,
      handymanMaxSteps: 1,
      handymanLabourSharePercent: 50,
      timeSteps: [
        { belowMinutes: 120, stepMinutes: 15 },
        { belowMinutes: 361, stepMinutes: 30 },
        { belowMinutes: null, stepMinutes: 60 },
      ],
    });
    expect(resolvePricingSettings({})).toEqual({ settings: DEFAULT_PRICING_SETTINGS, ignored: [] });
  });

  it('a valid row replaces its default; a row that is not valid is ignored, and said to be', () => {
    const { settings, ignored } = resolvePricingSettings({
      'pricing.materials_margin_percent': 30,
      'pricing.handyman_max_steps': 2,
      'pricing.handyman_time_band_percent': 10,
      'pricing.travel_bands': [{ maxMiles: 10, feePence: 0 }],
      'pricing.deposit_percent': 140,
      'pricing.min_margin_pence_per_hour': 'sixty pounds',
      'pricing.decomposed_pricing_enabled': 'yes',
      'pricing.not_a_setting': 1,
    });
    expect(settings).toMatchObject({
      materialsMarginPercent: 30,
      handymanMaxSteps: 2,
      travelBands: [{ maxMiles: 10, feePence: 0 }],
      // The three bad rows price nothing: their defaults stand.
      depositPercent: 30,
      minMarginPencePerHour: 6_000,
      decomposedPricingEnabled: false,
    });
    expect(ignored).toEqual([
      'pricing.decomposed_pricing_enabled',
      'pricing.deposit_percent',
      'pricing.handyman_time_band_percent',
      'pricing.min_margin_pence_per_hour',
      'pricing.not_a_setting',
    ]);
  });
});
