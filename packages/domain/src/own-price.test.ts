/**
 * A handyman's own times on the Feed's send: what the tape allows, and the price his times suggest.
 * Invented jobs; no IO.
 */
import { describe, expect, it } from 'vitest';
import {
  checkOwnPartMinutes,
  OWN_TIMES_MOVE_PAY,
  OWN_TIMES_REPLACE_LINE_MINUTES,
  OWN_TIMES_SIZE_DIARY_HOLD,
  ownLabourPencePerMinute,
  priceBand,
  suggestOwnLabourPence,
} from './own-price';

describe('what Send sends', () => {
  it('is the recommended version until the founder says otherwise', () => {
    expect({ OWN_TIMES_REPLACE_LINE_MINUTES, OWN_TIMES_MOVE_PAY, OWN_TIMES_SIZE_DIARY_HOLD }).toEqual({
      OWN_TIMES_REPLACE_LINE_MINUTES: true,
      OWN_TIMES_MOVE_PAY: false,
      OWN_TIMES_SIZE_DIARY_HOLD: true,
    });
  });
});

describe('his times for the parts', () => {
  it('stand when there is one for each part, each on the tape', () => {
    expect(checkOwnPartMinutes([15, 1440, 90], 3)).toEqual({ ok: true });
  });

  it('are refused when there are too few or too many', () => {
    expect(checkOwnPartMinutes([60], 2)).toEqual({ ok: false, reason: 'wrong_length' });
    expect(checkOwnPartMinutes([60, 60, 60], 2)).toEqual({ ok: false, reason: 'wrong_length' });
    expect(checkOwnPartMinutes([], 1)).toEqual({ ok: false, reason: 'wrong_length' });
  });

  it('are refused off the tape: under 15 minutes, over 24 hours, or between quarter hours', () => {
    for (const minutes of [0, 10, 50, 1455, 60.5])
      expect(checkOwnPartMinutes([minutes], 1)).toEqual({ ok: false, reason: 'off_the_tape' });
  });
});

describe('the price his times suggest', () => {
  // A dripping tap and three shelves: £204 with an £11 cartridge at cost plus mark-up in it.
  const handyPricePence = 20_400;
  const materialsPence = 1_400;
  const handyLabourPence = handyPricePence - materialsPence;
  const handyParts = [90, 120];
  const handyMinutes = 210;

  it("is Handy's labour price when his times equal Handy's, however they are split", () => {
    expect(suggestOwnLabourPence(handyParts, handyLabourPence, handyMinutes)).toBe(handyLabourPence);
    expect(suggestOwnLabourPence([105, 105], handyLabourPence, handyMinutes)).toBe(handyLabourPence);
    // The per-minute figure the screen multiplies by lands on the same penny.
    const perMinute = ownLabourPencePerMinute(handyLabourPence, handyMinutes)!;
    expect(Math.round(handyMinutes * perMinute)).toBe(handyLabourPence);
  });

  it('moves in proportion to his time, and the band still decides what he may offer', () => {
    const quicker = suggestOwnLabourPence([60, 90], handyLabourPence, handyMinutes)!;
    const slower = suggestOwnLabourPence([120, 180], handyLabourPence, handyMinutes)!;
    expect(quicker).toBe(Math.round((150 * handyLabourPence) / handyMinutes));
    expect(quicker).toBeLessThan(handyLabourPence);
    expect(slower).toBeGreaterThan(handyLabourPence);
    // A suggestion is only a start: far more time suggests a price above the band, which clamps it.
    const band = priceBand(handyPricePence, 10, materialsPence);
    expect(materialsPence + slower).toBeGreaterThan(band.highPence);
  });

  it("carries a minimum charge and a discount, because it is worked from Handy's labour as sold", () => {
    // A 20-minute job on a £60 minimum: the card's rate on the time would be far less.
    expect(ownLabourPencePerMinute(6_000, 20)).toBe(300);
    expect(suggestOwnLabourPence([15], 6_000, 20)).toBe(4_500);
    expect(suggestOwnLabourPence([30], 6_000, 20)).toBe(9_000);
  });

  it('is nothing when Handy has no time on the job to measure from', () => {
    expect(ownLabourPencePerMinute(5_000, 0)).toBeNull();
    expect(suggestOwnLabourPence([60], 5_000, 0)).toBeNull();
  });
});
