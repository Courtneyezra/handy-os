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
 * One month's scorecards and its table of the road-times gate, whatever the gate found: each
 * variant's score, and beside it the difference as_built_roads showed from as_built, which play the
 * same rules on the same seeds. It names no better variant: the months need not replay the same way,
 * so no difference in it is yet a result.
 */
export function roadTable(
  played: readonly Played[],
  scenario: string,
  seeds: number,
): { cards: Scorecard[]; lines: string[] } {
  const of = (variant: string) =>
    played.filter((p) => p.scenario === scenario && p.variant === variant).sort((a, b) => a.seed - b.seed);
  const card = Object.fromEntries(
    SHOWN.map((variant) => [
      variant,
      scorecard(
        scenario,
        variant,
        of(variant).map(({ seed, scores }) => ({ seed, scores })),
      ),
    ]),
  );
  const value = (variant: string, key: string, read: 'mean' | 'total') => card[variant]?.[read][key] ?? null;
  const lines = [
    `### ${scenario}: seeds 1 to ${seeds}, every variant driven on the road table`,
    '',
    `Road-table requests: ${SHOWN.map((v) => `${v} ${of(v).reduce((sum, p) => sum + p.roadTableAsks, 0)}`).join(', ')}.`,
    '',
    `| Score | ${SHOWN.join(' | ')} | as_built_roads minus as_built, observed |`,
    `| --- | ${SHOWN.map(() => '---:').join(' | ')} | ---: |`,
    ...GATE.map(({ key, read }) => {
      const cells = SHOWN.map((variant) => String(value(variant, key, read) ?? '–'));
      const today = value('as_built', key, read);
      const off = value('as_built_roads', key, read);
      const apart = today === null || off === null ? null : Math.round((off - today) * 100) / 100;
      return `| ${key} (${read}) | ${cells.join(' | ')} | ${apart === null ? '–' : apart > 0 ? `+${apart}` : String(apart)} |`;
    }),
    '',
    'The last column is what two runs of the same rules showed in this run: it bounds nothing and passes or fails nothing, and the table names no better variant.',
    '',
  ];
  return { cards: Object.values(card), lines };
}
