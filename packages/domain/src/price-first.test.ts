/** The price-first comparison at the founder's 5%, 10% and 20% lines (HAO-846). */
import { expect, it } from 'vitest';
import { priceFirstComparison, type PriceFirstQuestion } from './price-first';

// Four recorded questions: the count-based desk asked the first two.
const questions: PriceFirstQuestion[] = [
  { swingBp: 2500, twoAnswers: false, asked: true },
  { swingBp: 700, twoAnswers: false, asked: true },
  { swingBp: 1200, twoAnswers: true, asked: false },
  { swingBp: null, twoAnswers: false, asked: false },
];

it('counts what price-first would ask, skip and price both ways at each line', () => {
  const [five, ten, twenty] = priceFirstComparison(questions);
  expect(five).toMatchObject({ line: 0.05, wouldAsk: 3, asked: 2, skipped: 0, pricedBothWays: 1 });
  expect(ten).toMatchObject({ line: 0.1, wouldAsk: 2, asked: 2, skipped: 1, pricedBothWays: 1 });
  expect(twenty).toMatchObject({ line: 0.2, wouldAsk: 2, skipped: 1, pricedBothWays: 0 });
  expect(five!.addedByPriceFirst).toBe(1);
});

it('never takes a missing estimate as a small swing', () => {
  const [ten] = priceFirstComparison([{ swingBp: null, twoAnswers: false, asked: false }], [0.1]);
  expect(ten).toMatchObject({ wouldAsk: 1, skipped: 0 });
});
