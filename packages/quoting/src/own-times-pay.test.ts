/**
 * His pay does not move with his own times (the Feed's send, 24 Nov 2026): the lines his pay is
 * reckoned on carry the labour as he priced it and the time as Handy had it. Invented lines; no IO.
 */
import { describe, expect, it } from 'vitest';
import { labourAsPriced, payAtRateCard } from './pay';

const line = (lineKey: string, minutes: number, labourPence: number) => ({
  lineKey,
  minutes,
  allowanceMinutes: 15,
  labourPence,
  materials: [],
});
const ownPrice = { handyVersionId: 'v1', handyPricePence: 20_400, lineDeltas: { tap: 400, shelves: 600 } };

describe('the lines his pay is reckoned on', () => {
  it("keep Handy's time where his own version carries his", () => {
    // His version: 45 and 240 minutes on the lines, against Handy's 90 and 120.
    const his = [line('tap', 45, 9_000), line('shelves', 240, 12_000)];
    const pricing = { ownPrice: { ...ownPrice, handyMinutes: { tap: 90, shelves: 120 } } };
    const paidOn = labourAsPriced(pricing, his);
    expect(paidOn.map((l) => l.minutes)).toEqual([90, 120]);
    expect(paidOn.map((l) => l.labourPence)).toEqual([9_400, 12_600]);
    // An hourly pay card pays Handy's time, not the time he put on the tape.
    const card = { hourlyPence: 3_000 };
    expect(payAtRateCard(paidOn, card)).toBe(
      payAtRateCard([line('tap', 90, 0), line('shelves', 120, 0)], card),
    );
    expect(payAtRateCard(paidOn, card)).not.toBe(payAtRateCard(his, card));
  });

  it('are untouched by an own price sent with no times, and by a version at Handy’s price', () => {
    const lines = [line('tap', 90, 9_000), line('shelves', 120, 12_000)];
    expect(labourAsPriced({ ownPrice }, lines).map((l) => l.minutes)).toEqual([90, 120]);
    expect(labourAsPriced({}, lines)).toEqual(lines);
  });
});
