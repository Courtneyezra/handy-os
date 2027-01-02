/**
 * What a month is played with: today's rules, and each strategy or switch compared against them.
 * A variant is founder settings written through the one settings writer before the month starts.
 *
 * Today's rules, and the day packer's strategies (Part 1). Each part of the allocation plan adds its switch here in the same pull
 * request that builds it (the strategies: `allocation.strategy`).
 */
export interface Variant {
  name: string;
  settings: Record<string, unknown>;
  /** Books with our own road table (`HANDY_OSRM_URL` set to `--roads`) in place of the straight-line estimate. */
  roads?: boolean;
}

export const BASELINE: Variant = { name: 'as_built', settings: {} };
export const VARIANTS: readonly Variant[] = [
  BASELINE,
  ...(['full_days', 'short_drives', 'soonest', 'fair_share'] as const).map((strategy) => ({
    name: strategy,
    settings: { 'allocation.strategy': strategy },
  })),
];

/**
 * The road-times step (STRATEGY.md, booking engine step 6), played only with a real table (`--roads`):
 * as built with the table named, which must never ask it, its difference from `as_built` printed to
 * be read, and Full days booking with the table, read against `full_days` for the road times' own
 * effect.
 */
export const ROAD_VARIANTS: readonly Variant[] = [
  { name: 'as_built_roads', settings: {}, roads: true },
  { name: 'road_times', settings: { 'allocation.strategy': 'full_days' }, roads: true },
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
