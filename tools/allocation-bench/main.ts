/**
 * `pnpm bench:allocation [scenario.json] [--seeds 3] [--variant name:key=value,...] [--first-seed 1] [--scorecard out.json]`
 * `pnpm bench:allocation --merge out.json part.json part.json ...` puts a scorecard played in parts together.
 * Plays the month once with today's rules and once per variant, then prints each one's scores. With
 * `--scorecard`, also writes each variant's scores over all its seeds, and their mean, to that file:
 * the baseline a later variant is judged against (`baselines/as_built.json`).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { mergeScorecards, scorecard, type Scorecard } from './scorecard';
import { flexRefreshFailed, type Scores } from './score';
import { Scenario } from './scenario';
import { openBench } from './run';
import { BASELINE, parseVariant, VARIANTS, type Variant } from './variants';

const args = process.argv.slice(2);
const flag = (name: string): string[] => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]!] : []));
const file =
  args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ??
  new URL('./scenarios/invented-month.json', import.meta.url).pathname;
const seeds = Number(flag('seeds')[0] ?? 3);
const firstSeed = Number(flag('first-seed')[0] ?? 1);
const variants: Variant[] = [...VARIANTS, ...flag('variant').map(parseVariant)];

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
const bench = await openBench();
try {
  for (const variant of variants.length ? variants : [BASELINE]) {
    for (let seed = firstSeed; seed < firstSeed + seeds; seed += 1) {
      const { scores, outcome } = await bench.play(scenario, seed, variant);
      console.log(
        JSON.stringify({
          scenario: scenario.name,
          variant: variant.name,
          seed,
          scores,
          problems: outcome.problems,
        }),
      );
      (played[variant.name] ??= []).push({ seed, scores });
      const unexpected = outcome.problems.filter((problem) => !flexRefreshFailed(problem));
      if (unexpected.length) throw new Error(`problems (seed ${seed}): ${unexpected.join('; ')}`);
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
