/**
 * The date tiers a version offers, as the price writer stores them on `quote_versions.flex_options`
 * (WP5, PRD requirement 21): for each tier its rule from config, its total and deposit at the tier's
 * discount, and the days `suggest_slots` gave with their route reason. Computed here, from config and
 * the version's own total, so the discount is deterministic and no model touches it. This is what
 * the customer's date choice (WP7) reads: the tier's price to charge, the deposit to take, the days
 * to offer and who picks the day. Proved by `agent-quote.test.ts`.
 */
import { FLEX_TIERS, type FlexTier } from '@handy-os/contracts';
import { depositFor, flexTierPrices, type FlexChooser, type FlexConfig } from '@handy-os/domain';

export interface FlexDay {
  date: string;
  slot?: string;
  routeReason: string;
  /** Whether the routing sidecar or the estimate measured the drive. */
  source?: 'vroom' | 'estimate';
}

/** The days each tier offers, as `suggest_slots` gave them. */
export type FlexDays = Partial<Record<FlexTier, FlexDay[]>>;

export interface FlexOption {
  tier: FlexTier;
  label: string;
  summary: string;
  discountBps: number;
  windowDays: number;
  horizonDays: number;
  chooser: FlexChooser;
  maxDates: number;
  confirmNoticeHours: number;
  popular: boolean;
  totalPence: number;
  discountPence: number;
  depositPence: number;
  days: FlexDay[];
}

export interface FlexOptions {
  /** The version's total before any tier: Pick a Day's price when the multiplier is 1. */
  baseTotalPence: number;
  tiers: FlexOption[];
}

export function flexOptionsFor(
  config: FlexConfig,
  totals: { finalPricePence: number; totalMaterialsWithMarginPence: number },
  depositPercent: number,
  days: FlexDays,
): FlexOptions {
  const prices = new Map(flexTierPrices(config, totals.finalPricePence).map((p) => [p.tier, p]));
  return {
    baseTotalPence: totals.finalPricePence,
    tiers: config.tiers.map((rule) => {
      const price = prices.get(rule.tier)!;
      return {
        ...rule,
        totalPence: price.totalPence,
        discountPence: price.discountPence,
        depositPence: depositFor(price.totalPence, totals.totalMaterialsWithMarginPence, depositPercent),
        days: (days[rule.tier] ?? []).map((d) => ({ ...d })),
      };
    }),
  };
}

/** The days a stored `flex_options` offered, so an edited version keeps them; null when it offered none. */
export function flexDaysOf(stored: unknown): FlexDays | null {
  if (!stored || typeof stored !== 'object') return null;
  const tiers = (stored as { tiers?: unknown }).tiers;
  if (!Array.isArray(tiers)) return null;
  const days: FlexDays = {};
  for (const option of tiers) {
    const tier = (option as { tier?: unknown })?.tier;
    if (typeof tier !== 'string' || !(FLEX_TIERS as readonly string[]).includes(tier)) continue;
    const list = (option as { days?: unknown }).days;
    days[tier as FlexTier] = Array.isArray(list)
      ? list.flatMap((d) =>
          d && typeof d.date === 'string' && typeof d.routeReason === 'string'
            ? [
                {
                  date: d.date,
                  routeReason: d.routeReason,
                  ...(typeof d.slot === 'string' ? { slot: d.slot } : {}),
                  ...(d.source === 'vroom' || d.source === 'estimate' ? { source: d.source } : {}),
                },
              ]
            : [],
        )
      : [];
  }
  return days;
}
