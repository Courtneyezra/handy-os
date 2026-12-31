/**
 * Quiet date discounts (HAO-1822 part 7). Intent: the confirmed commercial bounds, at most 5% of
 * labour and 30 pounds, with a plain reason, and no rise for a busy date.
 */
import { describe, expect, it } from 'vitest';
import { datePriceFor, datePriceOf, dayFullnessBps } from './date-prices';

describe('how full a date is', () => {
  it('is booked minutes over open minutes across the handymen, in basis points', () => {
    // Two handymen: a full 8-hour day and one with 2 of 8 hours booked: 10 of 16 hours.
    expect(
      dayFullnessBps([
        { availableMinutes: 480, bookedMinutes: 480 },
        { availableMinutes: 480, bookedMinutes: 120 },
      ]),
    ).toBe(6250);
  });

  it('claims nothing where no handyman has open time', () => {
    expect(dayFullnessBps([])).toBeNull();
    expect(dayFullnessBps([{ availableMinutes: 0, bookedMinutes: 0 }])).toBeNull();
  });
});

describe('the discount a date asks', () => {
  it('falls on a quiet date, in whole pounds toward zero, and never rises on a busy one', () => {
    // £95 of labour: 5% is £4.75.
    expect(datePriceFor(9500, 1000)).toMatchObject({ pence: -400, fullnessBps: 1000 });
    expect(datePriceFor(9500, 3000)).toMatchObject({ pence: -200 });
    expect(datePriceFor(9500, 9500)).toBeNull();
  });

  it('is nothing for a date in the middle', () => {
    expect(datePriceFor(9500, 5500)).toBeNull();
  });

  it('never goes past 30 pounds, nor past 5% of the labour', () => {
    // £1,000 of labour: 5% is £50, so the 30 pound limit decides.
    expect(datePriceFor(100_000, 0)!.pence).toBe(-3000);
    // £200 of labour: 5% is £10, under the limit.
    expect(datePriceFor(20_000, 0)!.pence).toBe(-1000);
  });

  it('gives a plain reason that names a quiet day', () => {
    expect(datePriceFor(9500, 1000)!.reason).toMatch(/quiet day/i);
  });

  it('asks nothing on a job with no labour, or where whole pounds round it away', () => {
    expect(datePriceFor(0, 0)).toBeNull();
    // £15 of labour: 5% is 75p, under a whole pound.
    expect(datePriceFor(1500, 0)).toBeNull();
  });
});

describe('a stored date price', () => {
  it('reads back whole and refuses a zero or half-written one', () => {
    const whole = { pence: -900, reason: 'A quiet day', fullnessBps: 1000 };
    expect(datePriceOf(whole)).toEqual(whole);
    expect(datePriceOf({ ...whole, pence: 0 })).toBeUndefined();
    expect(datePriceOf({ ...whole, pence: 900 })).toBeUndefined();
    expect(datePriceOf({ pence: -900 })).toBeUndefined();
    expect(datePriceOf(null)).toBeUndefined();
  });
});
