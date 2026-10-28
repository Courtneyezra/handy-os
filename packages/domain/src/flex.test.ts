/**
 * The date tiers (WP5): the price per tier, the discount on labour only (call C6a). The
 * values are the old app's three-tier flex booking (0%, 10%, 15%; 1, 7 and 14 days), as
 * `packages/quoting/flex-tiers.json` carries them.
 */
import { describe, expect, it } from 'vitest';
import {
  flexTierPrices,
  routeBandLabel,
  routeBandOf,
  tierDiscountLabel,
  tierPremiumPence,
  type FlexConfig,
  type RouteBands,
} from './flex';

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
  it('preserves legacy whole-price rounding separately from labour-only rounding', () => {
    const unrounded = { ...CONFIG, roundToWholePounds: false };
    expect(flexTierPrices(CONFIG, 10_055, 10_055, 'total')[1]?.totalPence).toBe(9_100);
    expect(flexTierPrices(unrounded, 10_055, 10_055, 'total')[1]?.totalPence).toBe(9_050);
    expect(flexTierPrices(CONFIG, 10_055, 10_055, 'labour')[1]?.totalPence).toBe(9_000);
    expect(flexTierPrices(unrounded, 10_055, 10_055, 'labour')[1]?.totalPence).toBe(9_049);
    expect(flexTierPrices(CONFIG, 10_055, 10_055, 'total')[0]?.totalPence).toBe(10_055);
  });

  it('is full price for Pick a Day and 10% and 15% off labour for Flex and Relax, to the pound', () => {
    // All labour: the discount is on the whole of it.
    expect(
      flexTierPrices(CONFIG, 10_000, 10_000).map((p) => [p.tier, p.totalPence, p.discountPence]),
    ).toEqual([
      ['pick_a_day', 10_000, 0],
      ['flex', 9_000, 1_000],
      ['relax', 8_500, 1_500],
    ]);
    // £141.10, of which £67.50 is labour: Flex takes £6.75, so £134; Relax £10.13, so £131.
    expect(flexTierPrices(CONFIG, 14_110, 6_750).map((p) => p.totalPence)).toEqual([14_110, 13_400, 13_100]);
  });

  it('never discounts materials, and says so', () => {
    // Nothing but materials: no tier takes anything off.
    expect(flexTierPrices(CONFIG, 5_000, 0).map((p) => p.discountPence)).toEqual([0, 0, 0]);
    expect(flexTierPrices(CONFIG, 10_000, 4_000).map((p) => p.discountLabel)).toEqual([
      '',
      '\u221210% on labour',
      '\u221215% on labour',
    ]);
    expect(tierDiscountLabel(1250)).toBe('\u221212.5% on labour');
  });
});

describe('Priority', () => {
  const PRIORITY: FlexConfig = {
    roundToWholePounds: true,
    tiers: [
      ...CONFIG.tiers,
      {
        tier: 'priority',
        label: 'Priority',
        summary: 'Next working day or within 48 hours',
        discountBps: 0,
        windowDays: 1,
        horizonDays: 2,
        chooser: 'exact_date',
        maxDates: 1,
        confirmNoticeHours: 0,
        popular: false,
        premium: { labourBps: 2000, minPence: 2000, maxPence: 6000 },
      },
    ],
  };
  const premium = PRIORITY.tiers.at(-1)!.premium!;

  it('adds 20% of the labour, at least £20 and at most £60, to the pound', () => {
    // £150 of labour: £30.
    expect(tierPremiumPence(premium, 15_000, true)).toBe(3_000);
    // £67.50: 20% is £13.50, under the least, so £20.
    expect(tierPremiumPence(premium, 6_750, true)).toBe(2_000);
    // £500: 20% is £100, over the most, so £60.
    expect(tierPremiumPence(premium, 50_000, true)).toBe(6_000);
    // £122.50: £24.50, to the pound £25; unrounded, £24.50.
    expect(tierPremiumPence(premium, 12_250, true)).toBe(2_500);
    expect(tierPremiumPence(premium, 12_250, false)).toBe(2_450);
    // Work that is all materials still pays the least.
    expect(tierPremiumPence(premium, 0, true)).toBe(2_000);
  });

  it('is the quote plus the premium, with nothing taken off and the other tiers as they were', () => {
    const prices = flexTierPrices(PRIORITY, 14_110, 6_750);
    expect(prices.map((p) => [p.tier, p.totalPence, p.discountPence, p.premiumPence])).toEqual([
      ['pick_a_day', 14_110, 0, 0],
      ['flex', 13_400, 710, 0],
      ['relax', 13_100, 1_010, 0],
      ['priority', 16_110, 0, 2_000],
    ]);
    expect(prices.at(-1)!).toMatchObject({ discountLabel: '', premiumLabel: '+20% on labour' });
  });
});

describe("Pick a Day's route bands (hos-day-packer-strategy)", () => {
  const BANDS: RouteBands = {
    nearbyMaxAddedMinutes: 10,
    nearbyPence: 0,
    workedPence: 1000,
    newDayPence: 2000,
    farRoundTripMinutes: 40,
    farNewDayPence: 3000,
  };

  it('price a date by what it costs his route: nothing nearby, more further on a day he works, most to open a day', () => {
    expect(routeBandOf(BANDS, { jobsThatDay: 2, addedDriveMinutes: 4 })).toEqual({
      kind: 'nearby',
      pence: 0,
    });
    expect(routeBandOf(BANDS, { jobsThatDay: 1, addedDriveMinutes: 10 })).toEqual({
      kind: 'nearby',
      pence: 0,
    });
    expect(routeBandOf(BANDS, { jobsThatDay: 1, addedDriveMinutes: 11 })).toEqual({
      kind: 'worked',
      pence: 1000,
    });
    // A day he has no work on: the drive the job adds is the round trip from his base.
    expect(routeBandOf(BANDS, { jobsThatDay: 0, addedDriveMinutes: 4 })).toEqual({
      kind: 'new_day',
      pence: 2000,
    });
    expect(routeBandOf(BANDS, { jobsThatDay: 0, addedDriveMinutes: 40 })).toEqual({
      kind: 'new_day',
      pence: 2000,
    });
    expect(routeBandOf(BANDS, { jobsThatDay: 0, addedDriveMinutes: 41 })).toEqual({
      kind: 'new_day_far',
      pence: 3000,
    });
  });

  it('read on the day as the customer sees it, before they pick', () => {
    expect(routeBandLabel({ kind: 'nearby', pence: 0 })).toBe('We\u2019re nearby');
    expect(routeBandLabel({ kind: 'worked', pence: 1000 })).toBe('+\u00a310');
    expect(routeBandLabel({ kind: 'new_day', pence: 2000 })).toBe('+\u00a320');
    expect(routeBandLabel({ kind: 'new_day', pence: 1250 })).toBe('+\u00a312.50');
    // A band set to nothing on a day that is not nearby says nothing.
    expect(routeBandLabel({ kind: 'worked', pence: 0 })).toBe('');
  });
});
