/**
 * The small pure rules: the deposit, materials, the job's time allowance, the handyman's envelope
 * and VAT.
 */
import { describe, expect, it } from 'vitest';
import { depositFor } from './deposit';
import { checkEnvelope, timeBand } from './envelope';
import { materialsAtMargin, materialsCostPence } from './materials';
import {
  nextReissue,
  priceLockExpiry,
  priceLockHours,
  priceLockState,
  reissuedTotalPence,
} from './price-lock';
import { allocateAllowance, labourBandFromMinutes, scaleLabourToMinutes } from './time-allowance';
import { vatWithin } from './vat';

describe('the deposit rule', () => {
  it('is all of the materials plus the share of the labour, to the pound', () => {
    // 157 total, 19 of it materials: 19 + 30% of 138 = 60.40.
    expect(depositFor(15_700, 1_900, 30)).toBe(6_000);
    expect(depositFor(10_000, 0, 30)).toBe(3_000);
    expect(depositFor(10_000, 10_000, 30)).toBe(10_000);
  });

  it('never exceeds the total, takes nothing from nothing, and refuses a percentage that is not one', () => {
    expect(depositFor(5_000, 9_000, 30)).toBe(5_000);
    expect(depositFor(0, 0, 30)).toBe(0);
    expect(() => depositFor(10_000, 0, Number.NaN)).toThrow(RangeError);
    expect(() => depositFor(10_000, 0, 130)).toThrow(RangeError);
  });
});

describe('materials', () => {
  it('cost is unit cost times quantity; the customer pays cost plus margin in whole pounds', () => {
    const cost = materialsCostPence([
      { unitCostPence: 899, quantity: 2 },
      { unitCostPence: 99, quantity: 3 },
    ]);
    expect(cost).toBe(2_095);
    expect(materialsAtMargin(cost, 27)).toBe(2_700);
    expect(materialsAtMargin(0, 27)).toBe(0);
    expect(materialsCostPence(null)).toBe(0);
  });
});

describe('the job’s time allowance', () => {
  it('is shared by minutes, in whole minutes that sum to the allowance, remainder on the first line', () => {
    expect(allocateAllowance([{ minutes: 60 }, { minutes: 30 }], 30)).toEqual([20, 10]);
    expect(allocateAllowance([{ minutes: 50 }, { minutes: 50 }, { minutes: 50 }], 31)).toEqual([11, 10, 10]);
    expect(allocateAllowance([{ minutes: 0 }, { minutes: 0 }], 30)).toEqual([15, 15]);
    expect(allocateAllowance([{ minutes: 60 }], 0)).toEqual([0]);
    expect(allocateAllowance([], 30)).toEqual([]);
  });

  it('labour scales with time at the rate it was priced at, and a band is never narrower than the point', () => {
    expect(scaleLabourToMinutes(9_000, 60, 75)).toBe(11_250);
    expect(scaleLabourToMinutes(9_000, 0, 75)).toBe(9_000);
    expect(
      labourBandFromMinutes({ labourPence: 9_000, minutes: 60, minutesLow: 45, minutesHigh: 90 }),
    ).toEqual({
      low: 6_750,
      high: 13_500,
    });
    expect(
      labourBandFromMinutes({ labourPence: 9_000, minutes: 60, minutesLow: 80, minutesHigh: 50 }),
    ).toEqual({
      low: 9_000,
      high: 9_000,
    });
  });
});

describe('the handyman’s envelope', () => {
  const input = {
    timeBandPercent: 25,
    jobEnvelopePercent: 25,
    engineTotalPence: 20_000,
    totalPence: 20_000,
    lines: [{ lineKey: 'a', aiMinutes: 60, minutes: 60 }],
  };

  it('a band of 25% either way is inclusive, in whole minutes', () => {
    expect(timeBand(60, 25)).toEqual({ low: 45, high: 75 });
    expect(timeBand(50, 25)).toEqual({ low: 38, high: 62 });
    for (const minutes of [45, 60, 75])
      expect(checkEnvelope({ ...input, lines: [{ lineKey: 'a', aiMinutes: 60, minutes }] }).check).toBe(
        'inside',
      );
  });

  it('a time beyond the band is outside, and says which line and what was allowed', () => {
    for (const minutes of [44, 76]) {
      expect(checkEnvelope({ ...input, lines: [{ lineKey: 'a', aiMinutes: 60, minutes }] })).toEqual({
        check: 'outside',
        breaches: [
          {
            kind: 'time_outside_band',
            lineKey: 'a',
            aiMinutes: 60,
            minutes,
            allowedLowMinutes: 45,
            allowedHighMinutes: 75,
          },
        ],
      });
    }
  });

  it('a line nothing estimated is outside: there is no AI time to be within 25% of', () => {
    const result = checkEnvelope({
      ...input,
      lines: [...input.lines, { lineKey: 'new', aiMinutes: null, minutes: 30 }],
    });
    expect(result.breaches).toEqual([{ kind: 'no_ai_estimate', lineKey: 'new' }]);
  });

  it('a total beyond the job envelope of the engine’s own total is outside, either way, give or take the rounding', () => {
    // One line: 50p of its own rounding and £1.50 for the discount's, either side.
    expect(checkEnvelope({ ...input, totalPence: 25_200 }).check).toBe('inside');
    expect(checkEnvelope({ ...input, totalPence: 14_800 }).check).toBe('inside');
    expect(checkEnvelope({ ...input, totalPence: 25_300 }).breaches).toEqual([
      {
        kind: 'total_outside_envelope',
        engineTotalPence: 20_000,
        totalPence: 25_300,
        allowedLowPence: 14_800,
        allowedHighPence: 25_200,
      },
    ]);
    expect(checkEnvelope({ ...input, totalPence: 14_700 }).check).toBe('outside');
    // Extra work is a new price. The time band still applies; this total does not hold it.
    expect(checkEnvelope({ ...input, totalPence: 80_000, enforceTotalEnvelope: false }).check).toBe('inside');
  });

  it('a time inside the band never takes the total outside through the whole-pound rounding', () => {
    // £90 for 60 minutes, moved to 75: £112.50 at the same rate, rounded to £113.
    expect(
      checkEnvelope({
        ...input,
        engineTotalPence: 9_000,
        totalPence: 11_300,
        lines: [{ lineKey: 'a', aiMinutes: 60, minutes: 75 }],
      }).check,
    ).toBe('inside');
  });
});

describe('VAT inside a price', () => {
  it('is the rate’s share of the gross, and nothing at a zero rate', () => {
    expect(vatWithin(12_000, 2000)).toBe(2_000);
    expect(vatWithin(9_900, 2000)).toBe(1_650);
    expect(vatWithin(12_000, 0)).toBe(0);
  });
});

describe('the price lock', () => {
  const opened = new Date('2026-10-06T10:00:00Z');

  it('holds a price longer the bigger the job: two days, three days, a week', () => {
    expect(priceLockHours(24_900)).toBe(48);
    expect(priceLockHours(25_000)).toBe(72);
    expect(priceLockHours(99_900)).toBe(72);
    expect(priceLockHours(100_000)).toBe(168);
    expect(priceLockExpiry(opened, 15_700).toISOString()).toBe('2026-10-08T10:00:00.000Z');
  });

  it('runs from the first open: an unopened quote never lapses', () => {
    const lock = { lockedUntil: priceLockExpiry(opened, 15_700) };
    expect(priceLockState(null, new Date('2027-01-01T00:00:00Z'))).toBe('unopened');
    expect(priceLockState(lock, new Date('2026-10-08T09:59:59Z'))).toBe('live');
    expect(priceLockState(lock, new Date('2026-10-08T10:00:00Z'))).toBe('lapsed');
  });

  it('reissues once at five per cent, rounded up to the pound, then renews once at that price', () => {
    expect(nextReissue(null)).toBe('uplift');
    expect(nextReissue(null, true)).toBe('held');
    expect(nextReissue('uplift')).toBe('renewal');
    expect(nextReissue('held')).toBe('renewal');
    expect(nextReissue('renewal')).toBeNull();

    // 157 + 5% = 164.85, up to 165.
    expect(reissuedTotalPence(15_700, 'uplift')).toBe(16_500);
    expect(reissuedTotalPence(10_000, 'uplift')).toBe(10_500);
    expect(reissuedTotalPence(15_700, 'held')).toBe(15_700);
    expect(reissuedTotalPence(16_500, 'renewal')).toBe(16_500);
    expect(() => reissuedTotalPence(10.5, 'uplift')).toThrow(RangeError);
  });
});
