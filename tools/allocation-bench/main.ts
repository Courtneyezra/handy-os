/**
 * `pnpm bench:allocation [scenario.json] [--seeds 3] [--variant name:key=value,...]`
 * Plays the month once with today's rules and once per variant, then prints each one's scores.
 */
import { readFileSync } from 'node:fs';
import { Scenario } from './scenario';
import { openBench } from './run';
import { BASELINE, parseVariant, VARIANTS, type Variant } from './variants';

const args = process.argv.slice(2);
const flag = (name: string): string[] => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]!] : []));
const file =
  args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ??
  new URL('./scenarios/invented-month.json', import.meta.url).pathname;
const seeds = Number(flag('seeds')[0] ?? 3);
const variants: Variant[] = [...VARIANTS, ...flag('variant').map(parseVariant)];

const scenario = Scenario.parse(JSON.parse(readFileSync(file, 'utf8')));
const bench = await openBench();
try {
  for (const variant of variants.length ? variants : [BASELINE]) {
    for (let seed = 1; seed <= seeds; seed += 1) {
      const { scores, outcome } = await bench.play(scenario, seed, variant);
      console.log(JSON.stringify({ scenario: scenario.name, variant: variant.name, seed, scores }));
      if (outcome.problems.length) console.error(`problems (seed ${seed}):`, outcome.problems);
    }
  }
} finally {
  await bench.close();
}
