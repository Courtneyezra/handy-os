import { describe, expect, it } from 'vitest';
import { applyPerLineGuardrails, type GuardrailInput } from './guardrails';

const guard = (over: Partial<GuardrailInput>) =>
  applyPerLineGuardrails({
    suggestedPricePence: 0,
    hourlyRatePence: 3500,
    minimumChargePence: 6000,
    timeEstimateMinutes: 15,
    urgency: 'standard',
    minMarginPencePerHour: 6000,
    ...over,
  });

// The ceiling is anchored to the FLOORED reference (the time floor or the minimum charge, whichever
// is higher), never to the raw rate times time. A ceiling built on time alone collapses on a short
// job: a fifteen-minute door at 35 an hour gave 35 x 0.25h x 3 = 26.25, which sat below its own 60
// minimum charge and capped a 90 line down to 26. A ceiling beneath its own floor is incoherent.
describe('applyPerLineGuardrails: the ceiling never collapses below the floor', () => {
  it('does not cap a short, high-value line below its minimum charge', () => {
    const { guardedPricePence } = guard({ suggestedPricePence: 9000 });
    // 90 is well under three times the 60 floor (180), so it stands untouched.
    expect(guardedPricePence).toBe(9000);
  });

  it('caps an absurd overshoot on a short job at three times the minimum, never below it', () => {
    const { guardedPricePence, adjustments, ceilingPence } = guard({ suggestedPricePence: 50000 });
    expect(guardedPricePence).toBe(18000);
    expect(ceilingPence).toBe(18000);
    expect(adjustments.some((a) => a.startsWith('Ceiling'))).toBe(true);
  });

  it('still caps a genuinely over-priced long job at three times the reference', () => {
    // 3h: the floor is 35 x 3 = 105 (above the 60 minimum), so the ceiling is 315.
    const { guardedPricePence, adjustments } = guard({
      suggestedPricePence: 50000,
      timeEstimateMinutes: 180,
    });
    expect(guardedPricePence).toBe(31500);
    expect(adjustments.some((a) => a.startsWith('Ceiling'))).toBe(true);
  });

  it('uses a four-times ceiling for an emergency', () => {
    expect(guard({ suggestedPricePence: 50000, urgency: 'emergency' }).guardedPricePence).toBe(24000);
  });

  it('leaves an in-band mid-range price untouched', () => {
    // 2h general job: floor 70, minimum 55, ceiling 210; 150 sits cleanly between.
    const { guardedPricePence, adjustments } = guard({
      suggestedPricePence: 15000,
      minimumChargePence: 5500,
      timeEstimateMinutes: 120,
    });
    expect(guardedPricePence).toBe(15000);
    expect(adjustments).toHaveLength(0);
  });
});

describe('applyPerLineGuardrails: the order of the rules', () => {
  it('raises to the time floor, then the minimum, then the margin, and says each', () => {
    const floor = guard({ suggestedPricePence: 1000, timeEstimateMinutes: 240, minMarginPencePerHour: 0 });
    expect(floor).toMatchObject({ guardedPricePence: 14000, floorPence: 14000 });
    expect(floor.adjustments.map((a) => a.split(':')[0])).toEqual(['Floor']);

    const minimum = guard({ suggestedPricePence: 1000, timeEstimateMinutes: 30, minMarginPencePerHour: 0 });
    expect(minimum.guardedPricePence).toBe(6000);
    expect(minimum.adjustments.map((a) => a.split(':')[0])).toEqual(['Floor', 'Minimum']);

    const margin = guard({ suggestedPricePence: 1000, timeEstimateMinutes: 240 });
    expect(margin).toMatchObject({ guardedPricePence: 24000, floorPence: 24000 });
    expect(margin.adjustments.map((a) => a.split(':')[0])).toEqual(['Floor', 'Margin']);
  });

  it('rounds to whole pounds', () => {
    expect(guard({ suggestedPricePence: 8949 }).guardedPricePence).toBe(8900);
    expect(guard({ suggestedPricePence: 8950 }).guardedPricePence).toBe(9000);
  });

  it('holds a line with no time to its minimum charge', () => {
    expect(guard({ suggestedPricePence: 100, timeEstimateMinutes: 0 })).toMatchObject({
      guardedPricePence: 6000,
      floorPence: 6000,
      ceilingPence: 18000,
    });
  });

  it('always lands in whole pounds between the floor and the ceiling it reports', () => {
    let seed = 20261006;
    const next = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    for (let i = 0; i < 2000; i++) {
      const out = applyPerLineGuardrails({
        suggestedPricePence: next(200_000),
        hourlyRatePence: 2000 + next(4000),
        minimumChargePence: 4000 + next(17_000),
        timeEstimateMinutes: next(900),
        urgency: (['standard', 'priority', 'emergency'] as const)[next(3)] ?? 'standard',
        minMarginPencePerHour: next(9000),
      });
      expect(out.guardedPricePence % 100).toBe(0);
      expect(out.floorPence).toBeLessThanOrEqual(out.ceilingPence);
      expect(out.guardedPricePence).toBeGreaterThanOrEqual(out.floorPence);
      expect(out.guardedPricePence).toBeLessThanOrEqual(out.ceilingPence);
    }
  });
});
