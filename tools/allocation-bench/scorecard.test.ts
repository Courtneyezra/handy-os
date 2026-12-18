/** Intent (HAO-1242 part 1): the baseline is the mean of each score over 20 seeds, kept as a file. */
import { expect, it } from 'vitest';
import { mergeScorecards, scorecard } from './scorecard';
import type { Scores } from './score';

const seed = (n: number, scores: Record<string, number | null>) => ({
  seed: n,
  scores: scores as unknown as Scores,
});

it('averages each score over the seeds that have it and totals the counts, worked by hand', () => {
  const card = scorecard('quiet-month', 'as_built', [
    seed(1, { sameDayAsked: 2, sameDaySold: 1, daysToFirstDate: 1 }),
    seed(2, { sameDayAsked: 4, sameDaySold: 3, daysToFirstDate: null }),
    seed(3, { sameDayAsked: 3, sameDaySold: 2, daysToFirstDate: 3 }),
  ]);
  expect(card.mean).toEqual({ sameDayAsked: 3, sameDaySold: 2, daysToFirstDate: 2 });
  expect(card.total).toEqual({ sameDayAsked: 9, sameDaySold: 6, daysToFirstDate: 4 });
  expect(card.seeds.map((s) => s.seed)).toEqual([1, 2, 3]);
});

it('puts a month played in two parts together as one, in seed order, and refuses a seed played twice', () => {
  const low = scorecard('busy-month', 'as_built', [
    seed(1, { sameDayAsked: 1 }),
    seed(2, { sameDayAsked: 3 }),
  ]);
  const high = scorecard('busy-month', 'as_built', [seed(3, { sameDayAsked: 8 })]);
  const merged = mergeScorecards([high, low]);
  expect(merged.seeds.map((s) => s.seed)).toEqual([1, 2, 3]);
  expect(merged.mean).toEqual({ sameDayAsked: 4 });
  expect(() => mergeScorecards([low, low])).toThrow('a seed was played twice');
});
