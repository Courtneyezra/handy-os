/**
 * Intent (the road-times step, STRATEGY.md booking engine step 6): the comparison is read only when
 * every month, variant and seed it expects was scored once. A run that played fewer seeds, or none,
 * must fail rather than pass on what it has. The unverified road trace is a diagnostic the gate does
 * not read.
 */
import { expect, it } from 'vitest';
import { gateFailures, readPlayed, SHOWN, type Played } from './road-gate';
import type { Scores } from './score';

const scores = { lateUnannounced: 2, 'driveMinutesPerJob@1': 21.4 } as unknown as Scores;
/** The line `pnpm bench:allocation --roads` prints for one seed, as the summary reads it back. */
const line = (variant: string, seed: number) =>
  JSON.stringify({
    scenario: 'busy-month',
    variant,
    seed,
    scoredOn: 'road table',
    roadTableAsks: variant === 'road_times' ? 412 : 0,
    roadTableFailed: 0,
    vroomReads: variant === 'road_times' ? 9 : 0,
    unverifiedRoadTrace: { reads: 0, first: null },
    daysOffPlan: 0,
    scores,
    problems: [],
  });
const month = (seeds: number) =>
  SHOWN.flatMap((variant) => Array.from({ length: seeds }, (_, i) => line(variant, i + 1)));
const read = (lines: string[]): Played[] => readPlayed(lines.join('\n'));

it('reads a month every variant played on both seeds once', () => {
  expect(gateFailures(read(month(2)), { scenarios: ['busy-month'], seeds: 2 })).toEqual([]);
});

it('fails a month missing a seed of the step, and one with a seed played twice', () => {
  const lines = month(2).filter((l) => l !== line('road_times', 2));
  expect(
    gateFailures(read([...lines, line('full_days', 1)]), { scenarios: ['busy-month'], seeds: 2 }),
  ).toEqual([
    'busy-month full_days seed 1 was played 2 times',
    'busy-month road_times seed 2 was not played',
  ]);
});

it('fails a run that expected no seeds, and a month that was never played', () => {
  expect(gateFailures([], { scenarios: ['busy-month'], seeds: 0 })).toHaveLength(1);
  expect(gateFailures(read(month(1)), { scenarios: ['busy-month', 'quiet-month'], seeds: 1 })).toEqual(
    SHOWN.map((variant) => `quiet-month ${variant} seed 1 was not played`),
  );
});
