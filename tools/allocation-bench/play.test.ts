/**
 * Intent: the bench's quotes carry the route bands the real quote page shows, so a customer who takes
 * the cheapest day can book another day than one who takes the soonest, and the lone-visit premium
 * can be scored. A first draft carries none, as the quote agent's first draft carries none.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openBench, type Bench } from './run';
import { Scenario } from './scenario';
import { BASELINE } from './variants';

let bench: Bench;
beforeAll(async () => {
  bench = await openBench();
});
afterAll(() => bench.close());

/**
 * One job, quoted on Wednesday 3 March by a handyman who works every day. She reads it on Thursday, so
 * her first Pick a day day past Priority's reach (Friday and Saturday) is Sunday 7 March, which adds
 * the weekend extra to a new day's band; Monday 8 March adds only the new day's.
 */
const oneJob = (takesSoonest: boolean, redrafted: boolean) =>
  bench.play(
    Scenario.parse({
      name: 'one-weekend-job',
      start: '2027-03-01',
      weeks: 1,
      handymen: [{ name: 'Ash', district: 'NG9', does: ['general_fixing'], weekdays: [0, 1, 2, 3, 4, 5, 6] }],
      jobs: [
        {
          arrives: '2027-03-03',
          district: 'NG9',
          lines: [{ category: 'general_fixing', minutes: 60 }],
          takesSoonest,
          redrafted,
        },
      ],
    }),
    1,
    BASELINE,
  );

it('books the same day for soonest-day and cheapest-day customers on a first draft, which has no route band', async () => {
  const soonest = await oneJob(true, false);
  const cheapest = await oneJob(false, false);
  expect(soonest.outcome.visits.map((v) => [v.day, v.premiumPence])).toEqual([['2027-03-07', 0]]);
  expect(cheapest.outcome.visits.map((v) => [v.day, v.premiumPence])).toEqual([['2027-03-07', 0]]);
  expect(cheapest.scores.loneVisitPremiumPounds).toBe(0);
}, 120_000);

it('books a cheaper later day for a cheapest-day customer on a redraft, and pays its band once', async () => {
  const unbanded = await oneJob(false, false);
  const soonest = await oneJob(true, true);
  const cheapest = await oneJob(false, true);
  expect(soonest.outcome.problems).toEqual([]);
  expect(cheapest.outcome.problems).toEqual([]);
  const [weekend] = soonest.outcome.visits;
  const [monday] = cheapest.outcome.visits;
  expect(weekend!.day).toBe('2027-03-07');
  expect(monday!.day).toBe('2027-03-08');
  expect(monday!.premiumPence).toBeGreaterThan(0);
  expect(weekend!.premiumPence).toBeGreaterThan(monday!.premiumPence);
  // The same work on another day pays the same, but for the band.
  expect(monday!.payPence - monday!.premiumPence).toBe(unbanded.outcome.visits[0]!.payPence);
  expect(cheapest.scores.loneVisitPremiumPounds).toBeGreaterThan(0);
}, 120_000);
