/**
 * `tsx tools/allocation-bench/road-summary.ts <out.json> --scenarios busy-month,quiet-month --seeds 10 <bench.log>...`
 * reads the lines `pnpm bench:allocation --roads` printed, one log per variant and part played in a
 * process of its own, and writes the scorecards to `out.json` and a table of the road-times gate
 * (README.md, "Engine step gates") to stdout and to the run's summary on GitHub.
 *
 * It fails unless every month named was played on seeds 1 to `--seeds` by every variant compared,
 * once each, and the lines meet the rest of `gateFailures` (road-gate.ts). Each variant is played in
 * its own process because a seed's scores can still depend on the seeds played before it in the same
 * process; two processes that play the same seeds in the same order meet the same months.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { gateFailures, readPlayed, SHOWN, type Played } from './road-gate';
import { scorecard, type Scorecard } from './scorecard';

const args = process.argv.slice(2);
const valueOf = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? undefined : args.splice(at, 2)[1];
};
const scenarios = valueOf('scenarios')?.split(',').filter(Boolean) ?? [];
const seeds = Number(valueOf('seeds'));
const [out, ...logs] = args;
if (!out || logs.length === 0) {
  console.error(
    'usage: tsx tools/allocation-bench/road-summary.ts <out.json> --scenarios a,b --seeds n <bench.log>...',
  );
  process.exit(2);
}

const played: Played[] = logs.flatMap((log) => readPlayed(readFileSync(log, 'utf8')));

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

const failures = gateFailures(played, { scenarios, seeds });
const cards: Scorecard[] = [];
const lines: string[] = [];
for (const scenario of failures.length ? [] : scenarios) {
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
  cards.push(...Object.values(card));
  const value = (variant: string, key: string, read: 'mean' | 'total') => card[variant]?.[read][key] ?? null;
  lines.push(
    `### ${scenario}: seeds 1 to ${seeds}, every variant driven on the road table`,
    '',
    `Road-table requests: ${SHOWN.map((v) => `${v} ${of(v).reduce((sum, p) => sum + p.roadTableAsks, 0)}`).join(', ')}.`,
    `Quotes priced on days VROOM placed on road times: ${SHOWN.map((v) => `${v} ${of(v).reduce((sum, p) => sum + p.roadReads, 0)}`).join(', ')}.`,
    '',
    `| Score | ${SHOWN.join(' | ')} | road_times against full_days |`,
    `| --- | ${SHOWN.map(() => '---:').join(' | ')} | --- |`,
    ...GATE.map(({ key, read }) => {
      const cells = SHOWN.map((variant) => String(value(variant, key, read) ?? '–'));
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
  lines.push(
    'Every month was played on every seed by every variant once; as_built_roads scored exactly as as_built ' +
      'and never asked the road table; road_times priced quotes on days VROOM placed on road times on every seed.',
    '',
  );
const text = lines.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
writeFileSync(out, `${JSON.stringify(cards, null, 2)}\n`);
process.exit(failures.length ? 1 : 0);
