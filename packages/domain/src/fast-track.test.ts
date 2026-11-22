import { describe, expect, it } from 'vitest';
import { fastTrackPremiumPence } from './fast-track';

describe('the fast-track premium', () => {
  it('is its basis points of the base, to the nearest whole pound', () => {
    expect(fastTrackPremiumPence(20_000, 1000)).toBe(2_000);
    expect(fastTrackPremiumPence(18_540, 1000)).toBe(1_900);
    expect(fastTrackPremiumPence(18_449, 1000)).toBe(1_800);
    expect(fastTrackPremiumPence(9_999, 0)).toBe(0);
    expect(fastTrackPremiumPence(20_000, 5000)).toBe(10_000);
  });

  it('refuses a base or a premium out of range', () => {
    expect(() => fastTrackPremiumPence(-1, 1000)).toThrow(RangeError);
    expect(() => fastTrackPremiumPence(100.5, 1000)).toThrow(RangeError);
    expect(() => fastTrackPremiumPence(10_000, 5001)).toThrow(RangeError);
    expect(() => fastTrackPremiumPence(10_000, 10.5)).toThrow(RangeError);
  });
});
