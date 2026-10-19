/**
 * The date tiers (WP5): the price per tier and whether a customer's choice keeps to its tier. The
 * values are the old app's three-tier flex booking (0%, 10%, 15%; 1, 7 and 14 days), as
 * `packages/quoting/flex-tiers.json` carries them.
 */
import { describe, expect, it } from 'vitest';
import { checkFlexChoice, flexTierPrices, type FlexConfig } from './flex';

const CONFIG: FlexConfig = {
  roundToWholePounds: true,
  baseMultiplier: 1,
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

  it('lifts the base first when a multiplier is configured', () => {
    const lifted = flexTierPrices({ ...CONFIG, baseMultiplier: 1 / 0.9 }, 9_000);
    expect(lifted.map((p) => p.totalPence)).toEqual([10_000, 9_000, 8_500]);
  });
});

describe('a customer’s choice of day', () => {
  const [pick, flex, relax] = CONFIG.tiers as [
    FlexConfig['tiers'][0],
    FlexConfig['tiers'][0],
    FlexConfig['tiers'][0],
  ];
  const offered = ['2026-11-09', '2026-11-10', '2026-11-12', '2026-11-13'];

  it('takes one offered day for Pick a Day', () => {
    expect(
      checkFlexChoice(pick, { tier: 'pick_a_day', dates: ['2026-11-09'] }, offered, '2026-11-09'),
    ).toEqual({
      ok: true,
    });
    const two = checkFlexChoice(
      pick,
      { tier: 'pick_a_day', dates: ['2026-11-09', '2026-11-10'] },
      offered,
      '2026-11-09',
    );
    expect(two.ok).toBe(false);
  });

  it('takes up to three offered days within seven for Flex', () => {
    expect(
      checkFlexChoice(
        flex,
        { tier: 'flex', dates: ['2026-11-09', '2026-11-10', '2026-11-12'] },
        offered,
        '2026-11-09',
      ),
    ).toEqual({ ok: true });
    const four = checkFlexChoice(flex, { tier: 'flex', dates: offered }, offered, '2026-11-09');
    expect(four).toEqual({ ok: false, reasons: ['Flex takes at most 3 days'] });
    const unoffered = checkFlexChoice(flex, { tier: 'flex', dates: ['2026-11-11'] }, offered, '2026-11-09');
    expect(unoffered).toEqual({ ok: false, reasons: ['2026-11-11 is not offered'] });
    const late = checkFlexChoice(
      flex,
      { tier: 'flex', dates: ['2026-11-16'] },
      [...offered, '2026-11-16'],
      '2026-11-09',
    );
    expect(late).toEqual({ ok: false, reasons: ['2026-11-16 is outside the 7-day window'] });
  });

  it('takes the window for Relax and leaves the day to the business', () => {
    expect(checkFlexChoice(relax, { tier: 'relax', dates: ['2026-11-09'] }, [], '2026-11-09')).toEqual({
      ok: true,
    });
  });
});
