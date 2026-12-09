/** The price-first comparison at the founder's 5%, 10% and 20% lines (HAO-846). */
import { expect, it } from 'vitest';
import { priceFirstComparison, priceFirstReport, type PriceFirstQuestion } from './price-first';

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

// Intent: HAO-846, the founder's weekly comparison says whether the skipped questions' answers moved the price.
it('counts a draft with a skipped question as moved only when a later version reached the line', () => {
  const skippable: PriceFirstQuestion = { swingBp: 300, twoAnswers: false, asked: true };
  const report = priceFirstReport(
    [
      { questions: [skippable], movedBp: 1_200 },
      { questions: [skippable], movedBp: 400 },
      { questions: [skippable], movedBp: null },
      { questions: [{ swingBp: 3_000, twoAnswers: false, asked: true }], movedBp: 5_000 },
    ],
    [0.05, 0.1],
  );
  // At 5% the 3% question is skipped in three drafts: one moved 12%, one 4%, one unread.
  expect(report[0]).toMatchObject({ line: 0.05, skippedDrafts: 3, skippedMoved: 1, skippedUnread: 1 });
  // At 10% the 12% move still counts; the 30% question is asked, never skipped.
  expect(report[1]).toMatchObject({ line: 0.1, skippedDrafts: 3, skippedMoved: 1, skippedUnread: 1 });
});
