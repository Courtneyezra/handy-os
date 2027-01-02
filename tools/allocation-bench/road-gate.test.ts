/**
 * Intent (the road-times step, STRATEGY.md booking engine step 6): the comparison is read only when
 * every month, variant and seed it expects was scored once. A run that played fewer seeds, or none,
 * must fail rather than pass on what it has. The unverified road trace is a diagnostic the gate does
 * not read. Today's rules with the table named must never ask it (the goal: as_built never reaches
 * the road table); their scores need not equal today's rules played in another process, which on
 * the real images differed while asking the table nothing. The table prints that difference beside
 * each score, whatever the gate found, as an observation: never a bound, and never naming a better
 * variant.
 */
import { expect, it } from 'vitest';
import { gateFailures, readPlayed, roadTable, SHOWN, summarize, type Played } from './road-gate';
import type { Scores } from './score';

const scores = { lateUnannounced: 2, 'driveMinutesPerJob@1': 21.4 } as unknown as Scores;
/** The line `pnpm bench:allocation --roads` prints for one seed, as the summary reads it back. */
const line = (
  variant: string,
  seed: number,
  played: { scores?: Scores; roadTableAsks?: number; scoredOn?: string } = {},
) =>
  JSON.stringify({
    scenario: 'busy-month',
    variant,
    seed,
    scoredOn: played.scoredOn ?? 'road table',
    roadTableAsks: played.roadTableAsks ?? (variant === 'road_times' ? 412 : 0),
    roadTableFailed: 0,
    vroomReads: variant === 'road_times' ? 9 : 0,
    unverifiedRoadTrace: { reads: 0, first: null },
    daysOffPlan: 0,
    scores: played.scores ?? scores,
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

it("reads a month where today's rules with the table named scored unlike today's rules, and fails one where they asked it", () => {
  // A tenth of a drive minute apart, as busy month seed 1 was on the real images.
  const off = { lateUnannounced: 2, 'driveMinutesPerJob@1': 21.3 } as unknown as Scores;
  const others = month(1).filter((l) => l !== line('as_built_roads', 1));
  expect(
    gateFailures(read([...others, line('as_built_roads', 1, { scores: off })]), {
      scenarios: ['busy-month'],
      seeds: 1,
    }),
  ).toEqual([]);
  expect(
    gateFailures(read([...others, line('as_built_roads', 1, { roadTableAsks: 3 })]), {
      scenarios: ['busy-month'],
      seeds: 1,
    }),
  ).toEqual(['busy-month as_built_roads seed 1 asked the table 3 times']);
});

it("prints each variant's score and the difference the two runs of today's rules showed, naming no better variant, even when a seed is missing", () => {
  // The busy month's late-unannounced totals of the first real-image run, on one seed each.
  const late = (lateUnannounced: number) =>
    ({ lateUnannounced, 'driveMinutesPerJob@1': 15.2 }) as unknown as Scores;
  const lines = [
    line('as_built', 1, { scores: late(103) }),
    line('as_built_roads', 1, { scores: late(98) }),
    line('full_days', 1, { scores: late(116) }),
    line('road_times', 1, { scores: late(114) }),
  ];
  const table = roadTable(read(lines), 'busy-month', 2);
  expect(table.lines).toContain('| lateUnannounced (total) | 103 | 98 | 116 | 114 | -5 |');
  expect(table.lines).toContain('| driveMinutesPerJob@1 (mean) | 15.2 | 15.2 | 15.2 | 15.2 | 0 |');
  expect(table.lines).toContain(
    '| Score | as_built | as_built_roads | full_days | road_times | as_built_roads minus as_built, observed |',
  );
  expect(table.cards.map((card) => card.variant)).toEqual([...SHOWN]);
  expect(gateFailures(read(lines), { scenarios: ['busy-month'], seeds: 2 })).toHaveLength(4);
});

it("shows a failed month as rejected, with each variant's seeds, before any score, withholds the difference and keeps no scorecard", () => {
  const late = (lateUnannounced: number) =>
    ({ lateUnannounced, 'driveMinutesPerJob@1': 15.2 }) as unknown as Scores;
  // Today's rules with the table named lost its second seed, and the packer's second seed came back
  // scored on the estimate.
  const lines = [
    line('as_built', 1, { scores: late(12) }),
    line('as_built', 2, { scores: late(9) }),
    line('as_built_roads', 1, { scores: late(13) }),
    line('full_days', 1, { scores: late(11) }),
    line('full_days', 2, { scores: late(10), scoredOn: 'estimate' }),
    line('road_times', 1, { scores: late(11) }),
    line('road_times', 2, { scores: late(8) }),
  ];
  const summary = summarize(read(lines), { scenarios: ['busy-month'], seeds: 2 });
  const shown = summary.text.split('\n');
  const firstScore = shown.findIndex((l) => l.startsWith('| lateUnannounced'));
  expect(shown.slice(0, firstScore)).toEqual(
    expect.arrayContaining([
      '### Failed',
      '- busy-month as_built_roads seed 2 was not played',
      '- busy-month full_days seed 2 was scored on estimate',
      "### busy-month: rejected, not every seed 1 to 2 was accepted; the scores below are of each variant's accepted seeds only",
      '- as_built: seeds 1,2 accepted',
      '- as_built_roads: seeds 1 accepted; missing seeds 2',
      '- full_days: seeds 1 accepted; rejected seed 2 scored on estimate',
    ]),
  );
  expect(shown[firstScore]).toBe('| lateUnannounced (total) | 21 | 13 | 11 | 19 | – |');
  expect(summary.text).toContain('The last column is withheld');
  expect(summary.failed).toBe(true);
  expect(summary.cards).toEqual([]);
});
