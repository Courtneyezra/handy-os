/**
 * `tsx tools/allocation-bench/road-summary.ts <out.json> <bench.log>...` reads the lines
 * `pnpm bench:allocation --roads` printed, one log per variant played in a process of its own, and
 * writes the scorecards to `out.json` and a table of the road-times gate (README.md, "Engine step
 * gates") to stdout and to the run's summary on GitHub.
 *
 * It fails when `as_built_roads` scored anything other than `as_built` on any seed, or asked the
 * table at all: switched off, the road-times step must play exactly as today's rules. Each variant is
 * played in its own process because a seed's scores can still depend on the seeds played before it in
 * the same process; two processes that play the same seeds in the same order meet the same months.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { scorecard, type Scorecard } from './scorecard';
import type { Scores } from './score';

interface Played {
  scenario: string;
  variant: string;
  seed: number;
  scoredOn: string;
  roadTableAsks: number;
  scores: Scores;
}

const [out, ...logs] = process.argv.slice(2);
if (!out || logs.length === 0) {
  console.error('usage: tsx tools/allocation-bench/road-summary.ts <out.json> <bench.log>...');
  process.exit(2);
}

const played: Played[] = logs.flatMap((log) =>
  readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Partial<Played>)
    .filter(
      (line): line is Played =>
        typeof line.variant === 'string' && typeof line.seed === 'number' && !!line.scores,
    ),
);

/** The variants the road-times step is judged on: today's rules, switched off, the packer alone, and the step. */
const SHOWN = ['as_built', 'as_built_roads', 'full_days', 'road_times'] as const;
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

const failures: string[] = [];
const cards: Scorecard[] = [];
const lines: string[] = [];
for (const scenario of [...new Set(played.map((p) => p.scenario))]) {
  const of = (variant: string) =>
    played.filter((p) => p.scenario === scenario && p.variant === variant).sort((a, b) => a.seed - b.seed);
  for (const p of played.filter((p) => p.scenario === scenario))
    if (p.scoredOn !== 'road table')
      failures.push(`${scenario} ${p.variant} seed ${p.seed} was scored on ${p.scoredOn}`);

  const off = of('as_built_roads');
  const today = of('as_built');
  if (!off.length || !today.length)
    failures.push(`${scenario}: as_built and as_built_roads must both be played`);
  if (off.map((p) => p.seed).join() !== today.map((p) => p.seed).join())
    failures.push(`${scenario}: as_built and as_built_roads played different seeds`);
  for (const p of off) {
    if (p.roadTableAsks !== 0)
      failures.push(`${scenario} as_built_roads seed ${p.seed} asked the table ${p.roadTableAsks} times`);
    const same = today.find((t) => t.seed === p.seed);
    if (same && !isDeepStrictEqual(same.scores, p.scores)) {
      const keys = Object.keys(p.scores).filter(
        (key) =>
          !isDeepStrictEqual(
            (same.scores as unknown as Record<string, unknown>)[key],
            (p.scores as unknown as Record<string, unknown>)[key],
          ),
      );
      failures.push(`${scenario} seed ${p.seed}: as_built_roads scored ${keys.join(', ')} unlike as_built`);
    }
  }

  const shown = SHOWN.filter((variant) => of(variant).length);
  const card = Object.fromEntries(
    shown.map((variant) => [
      variant,
      scorecard(
        scenario,
        variant,
        of(variant).map(({ seed, scores }) => ({ seed, scores })),
      ),
    ]),
  );
  cards.push(...Object.values(card));
  const value = (variant: string, key: string, read: 'mean' | 'total') => card[variant]?.[read][key] ?? null;
  const seeds = of(shown[0]!).map((p) => p.seed);
  lines.push(
    `### ${scenario}: seeds ${seeds.join(', ')}, every variant driven on the road table`,
    '',
    `Road-table requests: ${shown.map((v) => `${v} ${of(v).reduce((sum, p) => sum + p.roadTableAsks, 0)}`).join(', ')}.`,
    '',
    `| Score | ${shown.join(' | ')} | road_times against full_days |`,
    `| --- | ${shown.map(() => '---:').join(' | ')} | --- |`,
    ...GATE.map(({ key, read }) => {
      const cells = shown.map((variant) => String(value(variant, key, read) ?? '–'));
      const step = value('road_times', key, read);
      const packer = value('full_days', key, read);
      const against =
        step === null || packer === null ? '–' : step < packer ? 'better' : step > packer ? 'worse' : 'same';
      return `| ${key} (${read}) | ${cells.join(' | ')} | ${against} |`;
    }),
    '',
  );
}

if (failures.length) lines.push('### Failed', '', ...failures.map((failure) => `- ${failure}`), '');
else
  lines.push('as_built_roads scored exactly as as_built on every seed and never asked the road table.', '');
const text = lines.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
writeFileSync(out, `${JSON.stringify(cards, null, 2)}\n`);
process.exit(failures.length ? 1 : 0);
