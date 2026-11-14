/**
 * EVE's pay tiers: each line pays the larger of the tier's share and its hourly floor, and the job
 * at least the highest tier's visit minimum. The cases are the old app's rules at its own figures.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAY_TIERS,
  PAY_TIERS,
  payTierOf,
  tierLinePay,
  tierPay,
  type PayTiersConfig,
} from './pay-tiers';

const line = (category: string, labourPence: number, minutes: number, vatPence = 0) => ({
  category,
  labourPence,
  vatPence,
  minutes,
});

describe("EVE's pay tiers", () => {
  it("are the old app's figures", () => {
    expect(PAY_TIERS.map((tier) => [tier, DEFAULT_PAY_TIERS.tiers[tier]])).toEqual([
      ['specialist', { shareBps: 5500, floorHourlyPence: 2800, visitMinimumPence: 6000 }],
      ['skilled', { shareBps: 5000, floorHourlyPence: 2200, visitMinimumPence: 5000 }],
      ['general', { shareBps: 4500, floorHourlyPence: 1800, visitMinimumPence: 4000 }],
      ['outdoor', { shareBps: 4500, floorHourlyPence: 1600, visitMinimumPence: 4000 }],
    ]);
    expect(DEFAULT_PAY_TIERS.shareOf).toBe('labour_price');
    expect(payTierOf(DEFAULT_PAY_TIERS, 'electrical_minor')).toBe('specialist');
    expect(payTierOf(DEFAULT_PAY_TIERS, 'lock_change')).toBe('skilled');
    expect(payTierOf(DEFAULT_PAY_TIERS, 'flooring')).toBe('outdoor');
    expect(payTierOf(DEFAULT_PAY_TIERS, 'other')).toBe('general');
    expect(payTierOf(DEFAULT_PAY_TIERS, 'a category nobody named')).toBe('general');
  });

  it('pay the share where it beats the floor, and the floor where it does not', () => {
    // Two hours of plumbing at £77: 55% of £154 is £84.70, over the £56 floor.
    expect(tierLinePay(line('plumbing_minor', 15_400, 120), DEFAULT_PAY_TIERS)).toEqual({
      tier: 'specialist',
      sharePence: 8470,
      floorPence: 5600,
      payPence: 8470,
      method: 'share',
    });
    // Three hours of general work sold for £100: 45% is £45, under the £54 floor.
    expect(tierLinePay(line('general_fixing', 10_000, 180), DEFAULT_PAY_TIERS)).toMatchObject({
      sharePence: 4500,
      floorPence: 5400,
      payPence: 5400,
      method: 'floor',
    });
  });

  it('pay the job in whole pounds, and at least the visit minimum of its highest tier', () => {
    // An hour of general work at £62: 45% is £27.90, topped up to the £40 visit.
    expect(tierPay([line('general_fixing', 6200, 60)], DEFAULT_PAY_TIERS)).toMatchObject({
      payPence: 4000,
      visitMinimumPence: 4000,
      visitTopUpPence: 1210,
    });
    // A shelf and a socket in one visit: one minimum, the specialist's.
    const mixed = tierPay(
      [line('shelving', 5500, 30), line('electrical_minor', 6500, 30)],
      DEFAULT_PAY_TIERS,
    );
    expect(mixed.lines.map((l) => l.payPence)).toEqual([2475, 3575]);
    expect(mixed).toMatchObject({ payPence: 6100, visitMinimumPence: 6000, visitTopUpPence: 0 });
    // Eight hours of carpentry at £72: half of £576.
    expect(tierPay([line('carpentry', 57_600, 480)], DEFAULT_PAY_TIERS).payPence).toBe(28_800);
    expect(tierPay([], DEFAULT_PAY_TIERS)).toMatchObject({ payPence: 0, visitMinimumPence: 0 });
  });

  it('take the VAT out first only when the share is of the labour net of VAT', () => {
    const net: PayTiersConfig = { ...DEFAULT_PAY_TIERS, shareOf: 'labour_net_of_vat' };
    const tiling = line('tiling', 28_800, 240, 4800);
    expect(tierPay([tiling], DEFAULT_PAY_TIERS).payPence).toBe(14_400);
    expect(tierPay([tiling], net).payPence).toBe(12_000);
  });

  it('refuse figures that are not whole pence, or VAT larger than the labour', () => {
    expect(() => tierPay([line('tiling', 100.5, 60)], DEFAULT_PAY_TIERS)).toThrow(RangeError);
    expect(() => tierPay([line('tiling', 100, 60, 200)], DEFAULT_PAY_TIERS)).toThrow(RangeError);
    expect(() => tierPay([line('tiling', 100, -1)], DEFAULT_PAY_TIERS)).toThrow(RangeError);
  });
});
