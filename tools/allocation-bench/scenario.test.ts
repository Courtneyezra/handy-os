/**
 * Intent (HAO-1242 part 1): every new event is drawn from the matched per-job and per-handyman seeds,
 * so two runs of a month meet the same customers with the same bad luck, and adding an event never
 * moves a draw an older score depends on.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { drawMonth, Scenario } from './scenario';

const read = (name: string) =>
  Scenario.parse(JSON.parse(readFileSync(new URL(`./scenarios/${name}.json`, import.meta.url), 'utf8')));

it('draws the same month for the same seed, and another for another seed', () => {
  const busy = read('busy-month');
  expect(drawMonth(busy, 3)).toEqual(drawMonth(busy, 3));
  expect(drawMonth(busy, 3).jobs.map((j) => j.askedAtMinute)).not.toEqual(
    drawMonth(busy, 4).jobs.map((j) => j.askedAtMinute),
  );
});

it('draws the same customers and the same bad luck whether or not the new events are switched on', () => {
  const busy = read('busy-month');
  const bare = Scenario.parse({
    ...busy,
    events: {
      ...busy.events,
      todayShare: 0,
      priorityShare: 0,
      materialsShare: 0,
      benCancelsShare: 0,
      rescheduleLapsesShare: 0,
    },
  });
  const quietly = drawMonth(bare, 5).jobs;
  const withEvents = drawMonth(busy, 5).jobs;
  const older = (job: (typeof quietly)[number]) => [
    job.arrives,
    job.lines,
    job.overrun,
    job.moves,
    job.runsLate,
    job.handsBackLate,
    job.latitude,
  ];
  expect(withEvents.map(older)).toEqual(quietly.map(older));
  expect(quietly.every((job) => job.ask === 'normal' && job.counterDelay === 0 && !job.benCancels)).toBe(
    true,
  );
});

it('asks for today or Priority at a quarter hour between 07:00 and 16:30, in the share the month names', () => {
  const busy = read('busy-month');
  const jobs = Array.from({ length: 20 }, (_, seed) => drawMonth(busy, seed + 1).jobs).flat();
  const asks = jobs.filter((job) => job.ask !== 'normal');
  expect(
    asks.every((job) => job.askedAtMinute % 15 === 0 && job.askedAtMinute >= 420 && job.askedAtMinute <= 990),
  ).toBe(true);
  // 12% today and 8% priority over about 1,500 jobs: 20% of them, give or take sampling.
  expect(asks.length / jobs.length).toBeGreaterThan(0.15);
  expect(asks.length / jobs.length).toBeLessThan(0.25);
});

it('keeps a handyman ill on the days a case lists, whatever the draw', () => {
  const month = drawMonth(
    Scenario.parse({
      name: 'ill',
      start: '2027-03-01',
      weeks: 1,
      handymen: [{ name: 'Ash', district: 'NG9', does: ['general_fixing'], illOn: ['2027-03-08'] }],
    }),
    1,
  );
  expect([...month.sick.get('Ash')!]).toEqual(['2027-03-08']);
});
