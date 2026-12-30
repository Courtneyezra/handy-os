/** Intent (approved booking-engine plan): the as-built baseline measures the current found-work route, including a half with another booking. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openBench, type Bench } from './run';
import { Scenario } from './scenario';
import { BASELINE } from './variants';

let bench: Bench;
beforeAll(async () => {
  bench = await openBench();
});
afterAll(() => bench.close());
it('keeps extra work on the day when another job shares the half and capacity remains', async () => {
  const job = {
    arrives: '2027-03-01',
    district: 'NG9',
    lines: [{ category: 'general_fixing', minutes: 60 }],
    takesSoonest: true,
  };
  const result = await bench.play(
    Scenario.parse({
      name: 'empty-half',
      start: '2027-03-01',
      weeks: 2,
      handymen: [{ name: 'Ash', district: 'NG9', does: ['general_fixing'], weekdays: [1] }],
      jobs: [{ ...job, foundWork: { minutes: 30, answer: 'yes' } }, job],
    }),
    1,
    BASELINE,
  );
  expect(result.outcome.problems).toEqual([]);
  expect(result.outcome.visits.map(({ day, slot }) => [day, slot])).toEqual([
    ['2027-03-08', 'am'],
    ['2027-03-08', 'am'],
  ]);
  expect([result.scores.extraSameDay, result.scores.extraReturnVisits]).toEqual([1, 0]);
  expect([result.scores.extraLaterRetimed, result.scores.extraWindowsBroken]).toEqual([0, 0]);
}, 180_000);
