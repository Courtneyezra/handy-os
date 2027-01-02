/**
 * What the road-times comparison requires of the lines `pnpm bench:allocation --roads` printed
 * (road-summary.ts): exactly one line for every month, variant and seed expected, each scored on the
 * road table; and as built, switched off, asking the table nothing. Its scores are not required to
 * equal today's rules': a quote read drops the routing sidecar's answer when it misses the app's
 * routing deadline, so two processes playing the same seeds need not meet the same months. The
 * difference the two showed is printed beside each score to be read, never as a bound on noise, and
 * it passes or fails nothing (`roadTable`).
 */
import type { Scores } from './score';
import { scorecard, type Scorecard } from './scorecard';

export interface Played {
  scenario: string;
  variant: string;
  seed: number;
  scoredOn: string;
  roadTableAsks: number;
  scores: Scores;
}

/** The variants the road-times step is judged on: today's rules, switched off, the packer alone, and the step. */
export const SHOWN = ['as_built', 'as_built_roads', 'full_days', 'road_times'] as const;

/** The scored lines of a bench log; anything else it printed is passed over. */
export function readPlayed(log: string): Played[] {
  return log
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Partial<Played>)
    .filter(
      (line): line is Played =>
        typeof line.variant === 'string' && typeof line.seed === 'number' && !!line.scores,
    );
}

/** Each way the lines fall short of the comparison, in words; none when it can be read. */
export function gateFailures(
  played: readonly Played[],
  expected: { scenarios: readonly string[]; seeds: number },
): string[] {
  const failures: string[] = [];
  if (!expected.scenarios.length || !Number.isInteger(expected.seeds) || expected.seeds < 1)
    return [
      `the comparison expects ${expected.seeds} seeds of ${expected.scenarios.length} months: none to compare`,
    ];
  const seeds = Array.from({ length: expected.seeds }, (_, i) => i + 1);
  for (const scenario of expected.scenarios)
    for (const variant of SHOWN)
      for (const seed of seeds) {
        const count = played.filter(
          (p) => p.scenario === scenario && p.variant === variant && p.seed === seed,
        ).length;
        if (count === 0) failures.push(`${scenario} ${variant} seed ${seed} was not played`);
        if (count > 1) failures.push(`${scenario} ${variant} seed ${seed} was played ${count} times`);
      }
  for (const p of played) {
    if (
      !expected.scenarios.includes(p.scenario) ||
      !(SHOWN as readonly string[]).includes(p.variant) ||
      !seeds.includes(p.seed)
    )
      failures.push(`${p.scenario} ${p.variant} seed ${p.seed} was not expected`);
    if (p.scoredOn !== 'road table')
      failures.push(`${p.scenario} ${p.variant} seed ${p.seed} was scored on ${p.scoredOn}`);
    if (p.variant === 'as_built_roads' && p.roadTableAsks !== 0)
      failures.push(`${p.scenario} as_built_roads seed ${p.seed} asked the table ${p.roadTableAsks} times`);
  }
  return failures;
}

/** The step's own scores, then the counts no step may worsen, then the one it must not raise; lower is better in each. */
const GATE: ReadonlyArray<{ key: string; read: 'mean' | 'total' }> = [
  { key: 'lateUnannounced', read: 'total' },
  { key: 'paidPromisesBroken', read: 'total' },
  { key: 'driveMinutesPerJob@1', read: 'mean' },
  { key: 'driveMinutesPerJob@1.3', read: 'mean' },
  { key: 'driveMinutesPerJob@1.6', read: 'mean' },
  { key: 'lateArrivals@1', read: 'total' },
  { key: 'lateArrivals@1.3', read: 'total' },
  { key: 'lateArrivals@1.6', read: 'total' },
  { key: 'silentMoves', read: 'total' },
  { key: 'duplicateCharges', read: 'total' },
  { key: 'doubleHolds', read: 'total' },
  { key: 'promiseMismatches', read: 'total' },
  { key: 'unsafeGapFills', read: 'total' },
  { key: 'sameDayTurnedAway', read: 'total' },
];

/**
 * The lines of one month and variant the table may read: on a seed expected, played once, scored on
 * the road table, and, for as_built_roads, asking the table nothing. The rest are rejected, each
 * with why, and a seed with no line is missing.
 */
function sampleOf(played: readonly Played[], scenario: string, variant: string, seeds: number) {
  const expected = Array.from({ length: seeds }, (_, i) => i + 1);
  const rows = played.filter((p) => p.scenario === scenario && p.variant === variant);
  const count = (seed: number) => rows.filter((p) => p.seed === seed).length;
  const why = (p: Played): string | null =>
    !expected.includes(p.seed)
      ? 'not expected'
      : count(p.seed) > 1
        ? `played ${count(p.seed)} times`
        : p.scoredOn !== 'road table'
          ? `scored on ${p.scoredOn}`
          : variant === 'as_built_roads' && p.roadTableAsks !== 0
            ? `asked the table ${p.roadTableAsks} times`
            : null;
  return {
    accepted: rows.filter((p) => why(p) === null).sort((a, b) => a.seed - b.seed),
    missing: expected.filter((seed) => count(seed) === 0),
    rejected: [...new Set(rows.flatMap((p) => (why(p) ? [`seed ${p.seed} ${why(p)}`] : [])))],
  };
}

/**
 * One month's scorecards and its table of the road-times gate, whatever the gate found: each
 * variant's score over its accepted seeds, and beside it the difference as_built_roads showed from
 * as_built, which play the same rules on the same seeds. It names no better variant: the months need
 * not replay the same way, so no difference in it is yet a result. A month with a seed missing or a
 * line rejected says so, and which seeds each variant holds, before any score; the difference is
 * given only where the two runs of today's rules hold the same accepted seeds.
 */
export function roadTable(
  played: readonly Played[],
  scenario: string,
  seeds: number,
): { cards: Scorecard[]; lines: string[] } {
  const sample = Object.fromEntries(
    SHOWN.map((variant) => [variant, sampleOf(played, scenario, variant, seeds)]),
  );
  const card = Object.fromEntries(
    SHOWN.map((variant) => [
      variant,
      scorecard(
        scenario,
        variant,
        sample[variant]!.accepted.map(({ seed, scores }) => ({ seed, scores })),
      ),
    ]),
  );
  const complete =
    Number.isInteger(seeds) &&
    seeds >= 1 &&
    SHOWN.every((variant) => sample[variant]!.accepted.length === seeds && !sample[variant]!.rejected.length);
  const seedsOf = (variant: string) => sample[variant]!.accepted.map((p) => p.seed).join(',');
  const matched = seedsOf('as_built') !== '' && seedsOf('as_built') === seedsOf('as_built_roads');
  const value = (variant: string, key: string, read: 'mean' | 'total') => card[variant]?.[read][key] ?? null;
  const lines = [
    complete
      ? `### ${scenario}: seeds 1 to ${seeds}, every variant driven on the road table`
      : `### ${scenario}: rejected, not every seed 1 to ${seeds} was accepted; the scores below are of each variant's accepted seeds only`,
    '',
    ...(complete
      ? []
      : [
          ...SHOWN.map((variant) => {
            const { accepted, missing, rejected } = sample[variant]!;
            const held = accepted.length ? `seeds ${seedsOf(variant)}` : 'no seed';
            return `- ${variant}: ${held} accepted${missing.length ? `; missing seeds ${missing.join(',')}` : ''}${rejected.length ? `; rejected ${rejected.join('; ')}` : ''}`;
          }),
          '',
        ]),
    `Road-table requests: ${SHOWN.map((v) => `${v} ${played.filter((p) => p.scenario === scenario && p.variant === v).reduce((sum, p) => sum + p.roadTableAsks, 0)}`).join(', ')}.`,
    '',
    `| Score | ${SHOWN.join(' | ')} | as_built_roads minus as_built, observed |`,
    `| --- | ${SHOWN.map(() => '---:').join(' | ')} | ---: |`,
    ...GATE.map(({ key, read }) => {
      const cells = SHOWN.map((variant) => String(value(variant, key, read) ?? '–'));
      const today = value('as_built', key, read);
      const off = value('as_built_roads', key, read);
      const apart = !matched || today === null || off === null ? null : Math.round((off - today) * 100) / 100;
      return `| ${key} (${read}) | ${cells.join(' | ')} | ${apart === null ? '–' : apart > 0 ? `+${apart}` : String(apart)} |`;
    }),
    '',
    matched
      ? 'The last column is what two runs of the same rules showed in this run: it bounds nothing and passes or fails nothing, and the table names no better variant.'
      : "The last column is withheld: the two runs of today's rules do not hold the same accepted seeds. The table names no better variant.",
    '',
  ];
  return { cards: Object.values(card), lines };
}

/**
 * The summary the Road table workflow prints, and the scorecards it keeps. A failed gate is shown
 * first, then every month's table; its scorecards are not kept, so a rejected sample never reads as
 * a normal one.
 */
export function summarize(
  played: readonly Played[],
  expected: { scenarios: readonly string[]; seeds: number },
): { text: string; cards: Scorecard[]; failed: boolean } {
  const failures = gateFailures(played, expected);
  const tables = expected.scenarios.map((scenario) => roadTable(played, scenario, expected.seeds));
  const lines = [
    ...(failures.length ? ['### Failed', '', ...failures.map((failure) => `- ${failure}`), ''] : []),
    ...tables.flatMap((table) => table.lines),
    ...(failures.length
      ? []
      : [
          'Every month was played on every seed by every variant once, and as_built_roads never asked the road table.',
          '',
        ]),
  ];
  return {
    text: lines.join('\n'),
    cards: failures.length ? [] : tables.flatMap((table) => table.cards),
    failed: failures.length > 0,
  };
}
