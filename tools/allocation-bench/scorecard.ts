/**
 * A variant's scorecard over many seeds of a month: each seed's scores, and their mean, which is what
 * a later variant is judged against. Pure arithmetic over `Scores`; nothing here plays a month.
 */
import type { Scores } from './score';

export interface Scorecard {
  scenario: string;
  variant: string;
  seeds: Array<{ seed: number; scores: Scores }>;
  /** Mean of each score over the seeds that have one: a score null in some seeds is read only from the rest. */
  mean: Record<string, number | null>;
  /** Sum of each count score over the seeds, for rare events a mean would round away. */
  total: Record<string, number>;
}

const round = (value: number) => Math.round(value * 100) / 100;

export function scorecard(
  scenario: string,
  variant: string,
  seeds: ReadonlyArray<{ seed: number; scores: Scores }>,
): Scorecard {
  const keys = [...new Set(seeds.flatMap(({ scores }) => Object.keys(scores)))];
  const mean: Scorecard['mean'] = {};
  const total: Scorecard['total'] = {};
  for (const key of keys) {
    const values = seeds
      .map(({ scores }) => (scores as unknown as Record<string, number | null>)[key])
      .filter((value): value is number => typeof value === 'number');
    mean[key] = values.length ? round(values.reduce((sum, v) => sum + v, 0) / values.length) : null;
    total[key] = round(values.reduce((sum, v) => sum + v, 0));
  }
  return { scenario, variant, seeds: [...seeds], mean, total };
}

/** Scorecards of the same scenario and variant played in parts, put together in seed order. */
export function mergeScorecards(parts: readonly Scorecard[]): Scorecard {
  const [first] = parts;
  if (!first) throw new Error('nothing to merge');
  if (parts.some((part) => part.scenario !== first.scenario || part.variant !== first.variant))
    throw new Error('scorecards of different scenarios or variants cannot be merged');
  const seeds = parts.flatMap((part) => part.seeds).sort((a, b) => a.seed - b.seed);
  if (new Set(seeds.map((s) => s.seed)).size !== seeds.length) throw new Error('a seed was played twice');
  return scorecard(first.scenario, first.variant, seeds);
}
