/**
 * `tsx tools/allocation-bench/road-summary.ts <out.json> --scenarios busy-month,quiet-month --seeds 10 <bench.log>...`
 * reads the lines `pnpm bench:allocation --roads` printed, one log per variant and part played in a
 * process of its own, and writes the scorecards to `out.json` and each month's table of the
 * road-times gate (README.md, "Engine step gates"; `roadTable` in road-gate.ts) to stdout and to the
 * run's summary on GitHub, whatever the gate found.
 *
 * It fails unless every month named was played on seeds 1 to `--seeds` by every variant compared,
 * once each, and the lines meet the rest of `gateFailures` (road-gate.ts). Each variant is played in
 * its own process because a seed's scores can still depend on the seeds played before it in the same
 * process. Even so, two processes that play the same seeds in the same order can meet different
 * months where the routing sidecar missed its deadline in one and not the other: the difference
 * as_built_roads showed from as_built is printed beside each score to be read, gating nothing.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { gateFailures, readPlayed, roadTable, type Played } from './road-gate';
import type { Scorecard } from './scorecard';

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

const failures = gateFailures(played, { scenarios, seeds });
const cards: Scorecard[] = [];
const lines: string[] = [];
for (const scenario of scenarios) {
  const table = roadTable(played, scenario, seeds);
  cards.push(...table.cards);
  lines.push(...table.lines);
}

if (failures.length) lines.push('### Failed', '', ...failures.map((failure) => `- ${failure}`), '');
else
  lines.push(
    'Every month was played on every seed by every variant once, and as_built_roads never asked the road table.',
    '',
  );
const text = lines.join('\n');
console.log(text);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
writeFileSync(out, `${JSON.stringify(cards, null, 2)}\n`);
process.exit(failures.length ? 1 : 0);
