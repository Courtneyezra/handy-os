/**
 * The date tiers (WP5): the price per tier. The
 * values are the old app's three-tier flex booking (0%, 10%, 15%; 1, 7 and 14 days), as
 * `packages/quoting/flex-tiers.json` carries them.
 */
import { describe, expect, it } from 'vitest';
import { flexTierPrices, type FlexConfig } from './flex';

const CONFIG: FlexConfig = {
  roundToWholePounds: true,
  tiers: [
    {
      tier: 'pick_a_day',
      label: 'Pick a Day',
      summary: 'Pick the exact date',
      discountBps: 0,
      windowDays: 1,
      horizonDays: 14,
      chooser: 'exact_date',
      maxDates: 1,
      confirmNoticeHours: 0,
      popular: false,
    },
    {
      tier: 'flex',
      label: 'Flex',
      summary: 'Up to 3 dates within 7 days',
      discountBps: 1000,
      windowDays: 7,
      horizonDays: 7,
      chooser: 'up_to_dates',
      maxDates: 3,
      confirmNoticeHours: 0,
      popular: true,
    },
    {
      tier: 'relax',
      label: 'Relax',
      summary: 'Any 14-day window, we pick',
      discountBps: 1500,
      windowDays: 14,
      horizonDays: 14,
      chooser: 'business_picks',
      maxDates: 1,
      confirmNoticeHours: 24,
      popular: false,
    },
  ],
};

describe('the price of each tier', () => {
  it('is full price for Pick a Day and 10% and 15% off for Flex and Relax, to the pound', () => {
    expect(flexTierPrices(CONFIG, 10_000).map((p) => [p.tier, p.totalPence, p.discountPence])).toEqual([
      ['pick_a_day', 10_000, 0],
      ['flex', 9_000, 1_000],
      ['relax', 8_500, 1_500],
    ]);
    // £141.10: Pick a Day stays £141.10; Flex is £126.99, so £127; Relax is £119.94, so £120.
    expect(flexTierPrices(CONFIG, 14_110).map((p) => p.totalPence)).toEqual([14_110, 12_700, 12_000]);
  });
});
