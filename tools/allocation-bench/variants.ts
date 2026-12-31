/**
 * What a month is played with: today's rules, and each strategy or switch compared against them.
 * A variant is founder settings written through the one settings writer before the month starts.
 *
 * Today's rules, and the day packer's strategies (Part 1). Each part of the allocation plan adds its switch here in the same pull
 * request that builds it (the strategies: `allocation.strategy`).
 */
import { BENCH_ROADS, type RoadTable } from './road-table';

export interface Variant {
  name: string;
  settings: Record<string, unknown>;
  /** Answer the app's road table from this invented one for the month; none means the straight-line estimate. */
  roads?: RoadTable;
}

export const BASELINE: Variant = { name: 'as_built', settings: {} };
export const VARIANTS: readonly Variant[] = [
  BASELINE,
  ...(['full_days', 'short_drives', 'soonest', 'fair_share'] as const).map((strategy) => ({
    name: strategy,
    settings: { 'allocation.strategy': strategy },
  })),
  // Part 6: the same strategy with and without our own road table, so the road times' own effect reads off the pair.
  { name: 'road_times', settings: { 'allocation.strategy': 'full_days' }, roads: BENCH_ROADS },
];

/** `name:key=value,key=value`, each value JSON, for comparing any founder setting by hand. */
export function parseVariant(text: string): Variant {
  const [name, rest] = text.split(/:(.*)/s);
  if (!name || !rest) throw new Error(`a variant reads name:key=value, not "${text}"`);
  const settings = Object.fromEntries(
    rest.split(/,(?=[a-z_]+\.[a-z_]+=)/).map((pair) => {
      const [key, value] = pair.split(/=(.*)/s);
      if (!key || value === undefined) throw new Error(`a setting reads key=value, not "${pair}"`);
      return [key, JSON.parse(value) as unknown];
    }),
  );
  return { name, settings };
}
