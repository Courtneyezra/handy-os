/** Intent (approved booking-engine plan): score a customer told after sickness through the existing notification gate. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openBench, type Bench } from './run';
import { Scenario } from './scenario';
import { BASELINE } from './variants';
let bench: Bench;
beforeAll(async () => {
  bench = await openBench();
});
afterAll(() => bench.close());
it('counts the sick-day notice when the customer wrote on WhatsApp that morning', async () => {
  const result = await bench.play(
    Scenario.parse({
      name: 'sick-window',
      start: '2027-03-01',
      weeks: 2,
      handymen: [
        { name: 'Ash', district: 'NG9', does: ['general_fixing'], weekdays: [1], illTodayOn: ['2027-03-08'] },
      ],
      jobs: [
        {
          arrives: '2027-03-01',
          district: 'NG9',
          lines: [{ category: 'general_fixing', minutes: 60 }],
          takesSoonest: true,
          sickRecentMessage: true,
        },
      ],
    }),
    1,
    BASELINE,
  );
  expect(result.outcome.problems).toEqual([]);
  expect([result.scores.sickTodayMoved, result.scores.sickTodayTold]).toEqual([1, 1]);
}, 180_000);
