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
}

export const BASELINE: Variant = { name: 'as_built', settings: {} };
export const VARIANTS: readonly Variant[] = [
  BASELINE,
  ...(['full_days', 'short_drives', 'soonest', 'fair_share'] as const).map((strategy) => ({
    name: strategy,
    settings: { 'allocation.strategy': strategy },
  })),
  // Against `full_days` with the charge off, so the two differ in the switch alone.
  {
    name: 'full_days_lone_charge',
    settings: { 'allocation.strategy': 'full_days', 'routing.lone_visit_charge': true },
  },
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
