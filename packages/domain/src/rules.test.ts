/**
 * The small pure rules: the deposit, materials, the job's time allowance, the handyman's envelope
 * and VAT.
 */
import { describe, expect, it } from 'vitest';
import { depositFor } from './deposit';
import { allowedMinutes, checkEnvelope, DEFAULT_TIME_STEPS, stepMinutesFor } from './envelope';
import { materialsAtMargin, materialsCostPence } from './materials';
import { handymanPayPence } from './pay';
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
    timeSteps: DEFAULT_TIME_STEPS,
    maxSteps: 1,
    lines: [{ lineKey: 'a', aiMinutes: 60, minutes: 60 }],
  };

  it('steps by 15 minutes under 2 hours, 30 from 2 hours through 6, and an hour above', () => {
    expect(stepMinutesFor(119, DEFAULT_TIME_STEPS)).toBe(15);
    expect(stepMinutesFor(120, DEFAULT_TIME_STEPS)).toBe(30);
    expect(stepMinutesFor(360, DEFAULT_TIME_STEPS)).toBe(30);
    expect(stepMinutesFor(361, DEFAULT_TIME_STEPS)).toBe(60);
    // One hour, one step either way: 45, 60 or 75. A short line may move by more than 25%.
    expect(allowedMinutes(60, 15, 1)).toEqual([45, 60, 75]);
    expect(allowedMinutes(30, 15, 1)).toEqual([15, 30, 45]);
    for (const minutes of [45, 60, 75]) {
      expect(checkEnvelope({ ...input, lines: [{ lineKey: 'a', aiMinutes: 60, minutes }] }).check).toBe(
        'inside',
      );
    }
  });

  it.each([180, 420])('accepts quarter-hour edits within the range for %i minutes', (aiMinutes) => {
    const step = stepMinutesFor(aiMinutes, DEFAULT_TIME_STEPS);
    for (const direction of [-1, 1]) {
      for (let offset = 15; offset <= step; offset += 15) {
        expect(
          checkEnvelope({
            ...input,
            lines: [{ lineKey: 'a', aiMinutes, minutes: aiMinutes + direction * offset }],
          }).check,
        ).toBe('inside');
      }
      expect(
        checkEnvelope({
          ...input,
          lines: [{ lineKey: 'a', aiMinutes, minutes: aiMinutes + direction * (step + 15) }],
        }).check,
      ).toBe('outside');
    }
  });

  it('a time beyond the allowed range is outside and says what was allowed', () => {
    for (const minutes of [30, 90]) {
      expect(checkEnvelope({ ...input, lines: [{ lineKey: 'a', aiMinutes: 60, minutes }] })).toEqual({
        check: 'outside',
        breaches: [
          {
            kind: 'time_outside_steps',
            lineKey: 'a',
            aiMinutes: 60,
            minutes,
            stepMinutes: 15,
            allowedLowMinutes: 45,
            allowedHighMinutes: 75,
          },
        ],
      });
    }
  });

  it('drops a step that would land below one minute, and accepts times within the range', () => {
    expect(allowedMinutes(10, 15, 1)).toEqual([10, 25]);
    expect(
      checkEnvelope({
        ...input,
        lines: [{ lineKey: 'a', aiMinutes: 10, minutes: 15 }],
      }).check,
    ).toBe('inside');
    expect(
      checkEnvelope({
        ...input,
        lines: [{ lineKey: 'a', aiMinutes: 10, minutes: 25 }],
      }).check,
    ).toBe('inside');
  });

  it('a line nothing estimated is outside: there is no time for a step to be measured from', () => {
    const result = checkEnvelope({
      ...input,
      lines: [...input.lines, { lineKey: 'new', aiMinutes: null, minutes: 30 }],
    });
    expect(result.breaches).toEqual([{ kind: 'no_ai_estimate', lineKey: 'new' }]);
  });

  it('a line he sends to the operator is outside, whatever its time, and the breach names it', () => {
    const result = checkEnvelope({
      ...input,
      lines: [
        { lineKey: 'a', aiMinutes: 60, minutes: 60 },
        { lineKey: 'b', aiMinutes: 60, minutes: 75, sentToOperator: true },
      ],
    });
    expect(result).toEqual({ check: 'outside', breaches: [{ kind: 'sent_to_operator', lineKey: 'b' }] });
    // Sent over and stepped too far: both reasons stand, so the card can carry the times as well.
    expect(
      checkEnvelope({
        ...input,
        lines: [{ lineKey: 'a', aiMinutes: 60, minutes: 90, sentToOperator: true }],
      }).breaches.map((breach) => breach.kind),
    ).toEqual(['sent_to_operator', 'time_outside_steps']);
  });

  it('refuses a step table that is not one', () => {
    expect(() => stepMinutesFor(60, [])).toThrow(RangeError);
    expect(() => stepMinutesFor(60, [{ belowMinutes: 30, stepMinutes: 15 }])).toThrow(RangeError);
    expect(() => allowedMinutes(60, 15, -1)).toThrow(RangeError);
  });
});

describe('the handyman’s pay', () => {
  it('is his share of the labour, in whole pounds, plus a receipt at what it cost', () => {
    expect(
      handymanPayPence({ labourPence: 15_000, vatPence: 0, sharePercent: 50, receiptCostPence: 0 }),
    ).toBe(7_500);
    // £103.50 of labour at 50% is £51.75, which is £52, plus £4.50 he paid.
    expect(
      handymanPayPence({ labourPence: 10_350, vatPence: 0, sharePercent: 50, receiptCostPence: 450 }),
    ).toBe(5_650);
    expect(handymanPayPence({ labourPence: 0, vatPence: 0, sharePercent: 0, receiptCostPence: 200 })).toBe(
      200,
    );
  });

  it('takes his share of the labour net of VAT, and adds a receipt in full', () => {
    // £120 of labour with £20 of VAT inside it is £100 net; half of that is £50.
    expect(
      handymanPayPence({ labourPence: 12_000, vatPence: 2_000, sharePercent: 50, receiptCostPence: 0 }),
    ).toBe(5_000);
    expect(
      handymanPayPence({ labourPence: 12_000, vatPence: 2_000, sharePercent: 50, receiptCostPence: 450 }),
    ).toBe(5_450);
  });

  it('refuses a share that is not a whole percentage, and a negative amount', () => {
    expect(() =>
      handymanPayPence({ labourPence: 100, vatPence: 0, sharePercent: 50.5, receiptCostPence: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      handymanPayPence({ labourPence: 100, vatPence: 0, sharePercent: 101, receiptCostPence: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      handymanPayPence({ labourPence: -1, vatPence: 0, sharePercent: 50, receiptCostPence: 0 }),
    ).toThrow(RangeError);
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
