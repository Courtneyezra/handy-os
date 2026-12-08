/** The captain's approved £50 steps (quote page plan, piece 4): a total from a step to £4 over comes down to £1 under. */
import { describe, expect, it } from 'vitest';
import { priceStepDropPence, totalAfterPriceStep } from './money';

describe('the £50 price step', () => {
  it.each([
    [20_000, 19_900],
    [20_300, 19_900],
    [20_400, 19_900],
    [25_000, 24_900],
    [25_400, 24_900],
    [30_300, 29_900],
  ])('shows %i as %i', (total, shown) => {
    expect(totalAfterPriceStep(total)).toBe(shown);
  });

  it.each([21_300, 27_400, 20_500, 20_401, 19_900, 4_900, 0])('leaves %i exact', (total) => {
    expect(priceStepDropPence(total)).toBe(0);
  });

  it('gives up at most £5', () => {
    for (let total = 5_000; total <= 40_000; total += 100)
      expect(priceStepDropPence(total)).toBeLessThanOrEqual(500);
  });
});
