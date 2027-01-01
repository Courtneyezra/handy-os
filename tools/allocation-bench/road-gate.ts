/**
 * What the road-times comparison requires of the lines `pnpm bench:allocation --roads` printed
 * before any score is compared (road-summary.ts): exactly one line for every month, variant and seed
 * expected, each scored on the road table; as built, switched off, asking the table nothing and
 * scoring exactly as today's rules; and the step pricing some quote on days VROOM placed on road times.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Scores } from './score';

export interface Played {
  scenario: string;
  variant: string;
  seed: number;
  scoredOn: string;
  roadTableAsks: number;
  roadReads: number;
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
    if (p.variant === 'road_times' && !(p.roadReads >= 1))
      failures.push(
        `${p.scenario} road_times seed ${p.seed} priced no quote on days VROOM placed on road times`,
      );
    if (p.variant !== 'as_built_roads') continue;
    const today = played.find(
      (t) => t.scenario === p.scenario && t.variant === 'as_built' && t.seed === p.seed,
    );
    if (!today || isDeepStrictEqual(today.scores, p.scores)) continue;
    const keys = Object.keys(p.scores).filter(
      (key) =>
        !isDeepStrictEqual(
          (today.scores as unknown as Record<string, unknown>)[key],
          (p.scores as unknown as Record<string, unknown>)[key],
        ),
    );
    failures.push(`${p.scenario} seed ${p.seed}: as_built_roads scored ${keys.join(', ')} unlike as_built`);
  }
  return failures;
}
