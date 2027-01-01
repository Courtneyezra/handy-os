/**
 * `pnpm bench:allocation [scenario.json] [--seeds 3] [--variant name:key=value,...] [--first-seed 1] [--scorecard out.json]`
 * `pnpm bench:allocation --merge out.json part.json part.json ...` puts a scorecard played in parts together.
 * Plays the month once with today's rules and once per variant, then prints each one's scores. With
 * `--scorecard`, also writes each variant's scores over all its seeds, and their mean, to that file:
 * the baseline a later variant is judged against (`baselines/as_built.json`).
 *
 * `--roads http://127.0.0.1:5000` names our own road table (deploy/osrm): every variant is then scored
 * on its road times, and the road-times variants (`ROAD_VARIANTS`) are played too. `--only a,b` plays
 * only the variants named.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { mergeScorecards, scorecard, type Scorecard } from './scorecard';
import { flexRefreshFailed, type Scores } from './score';
import { Scenario } from './scenario';
import { openBench } from './run';
import { BASELINE, parseVariant, ROAD_VARIANTS, VARIANTS, type Variant } from './variants';

const args = process.argv.slice(2);
const flag = (name: string): string[] => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]!] : []));
const file =
  args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ??
  new URL('./scenarios/invented-month.json', import.meta.url).pathname;
/** A count or a seed given on the command line: a whole number of at least one, never a blank or a guess. */
function wholeFlag(name: string, fallback: number): number {
  const text = flag(name)[0];
  const value = text === undefined ? fallback : Number(text);
  if (!Number.isInteger(value) || value < 1)
    throw new Error(`--${name} must be a whole number of at least 1, not "${text}"`);
  return value;
}
const seeds = wholeFlag('seeds', 3);
const firstSeed = wholeFlag('first-seed', 1);
const [roads] = flag('roads');
const only = flag('only')[0]?.split(',');
const variants: Variant[] = [
  ...VARIANTS,
  ...(roads ? ROAD_VARIANTS : []),
  ...flag('variant').map(parseVariant),
].filter((variant) => !only || only.includes(variant.name));
for (const name of only ?? [])
  if (!variants.some((variant) => variant.name === name)) throw new Error(`no variant is named ${name}`);

const [mergeInto] = flag('merge');
if (mergeInto) {
  const parts = args
    .slice(args.indexOf('--merge') + 2)
    .flatMap((part) => JSON.parse(readFileSync(part, 'utf8')) as Scorecard[]);
  const variantsMerged = [...new Set(parts.map((part) => part.variant))].map((variant) =>
    mergeScorecards(parts.filter((part) => part.variant === variant)),
  );
  writeFileSync(mergeInto, `${JSON.stringify(variantsMerged, null, 2)}\n`);
  process.exit(0);
}

const played: Record<string, Array<{ seed: number; scores: Scores }>> = {};
const scenario = Scenario.parse(JSON.parse(readFileSync(file, 'utf8')));
const bench = await openBench({ roads });
try {
  for (const variant of variants.length ? variants : [BASELINE]) {
    for (let seed = firstSeed; seed < firstSeed + seeds; seed += 1) {
      const { scores, outcome, table } = await bench.play(scenario, seed, variant);
      console.log(
        JSON.stringify({
          scenario: scenario.name,
          variant: variant.name,
          seed,
          scoredOn: roads ? 'road table' : 'estimate',
          roadTableAsks: table.asks,
          roadTableFailed: table.failed,
          vroomReads: outcome.vroomReads,
          roadReads: outcome.roadReads,
          roadEvidence: outcome.roadQuotes[0] ?? null,
          daysOffPlan: Object.values(outcome.itineraries).filter((day) => day.stops === null).length,
          scores,
          problems: outcome.problems,
        }),
      );
      (played[variant.name] ??= []).push({ seed, scores });
      const unexpected = outcome.problems.filter((problem) => !flexRefreshFailed(problem));
      if (unexpected.length) throw new Error(`problems (seed ${seed}): ${unexpected.join('; ')}`);
      // As built never asks the road table, whatever HANDY_OSRM_URL names (packages/orchestration/src/travel.ts).
      const strategy = variant.settings['allocation.strategy'] ?? 'as_built';
      if (variant.roads && strategy === 'as_built' && table.asks > 0)
        throw new Error(`${variant.name} asked the road table ${table.asks} times (seed ${seed})`);
      // A variant that books with the table must have priced some quote on days VROOM placed on its
      // road times; a quote that fell back to the estimate is allowed, a month of them is not.
      if (variant.roads && strategy !== 'as_built' && outcome.roadReads === 0)
        throw new Error(
          `${variant.name} priced no quote on days VROOM placed on road times (seed ${seed}): ` +
            `${outcome.vroomReads} reads had VROOM days; is HANDY_VROOM_URL set?`,
        );
    }
    writeScorecard();
  }
} finally {
  await bench.close();
}

/**
 * Written after each variant's seeds, not only at the end, so a run stopped part-way keeps the variants
 * it finished; the file holds every variant played so far.
 */
function writeScorecard(): void {
  const card = flag('scorecard')[0];
  if (!card) return;
  writeFileSync(
    card,
    `${JSON.stringify(
      Object.entries(played).map(([variant, seedsPlayed]) => scorecard(scenario.name, variant, seedsPlayed)),
      null,
      2,
    )}\n`,
  );
}
