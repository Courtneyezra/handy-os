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
  /** The version's total before any tier: Pick a Day's full price. */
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

/**
 * A stored `flex_options` read back: each tier with its rule, price and days, in config order; null
 * when the version offered none, or what is stored is not that shape. What the customer's date
 * choice (WP7) reads.
 */
export function flexOptionsOf(stored: unknown): FlexOptions | null {
  if (!stored || typeof stored !== 'object') return null;
  const { baseTotalPence, tiers } = stored as { baseTotalPence?: unknown; tiers?: unknown };
  if (!Number.isInteger(baseTotalPence) || !Array.isArray(tiers)) return null;
  const days = flexDaysOf(stored) ?? {};
  const options = tiers.flatMap((option): FlexOption[] => {
    const o = option as Partial<FlexOption> | null;
    if (!o || typeof o.tier !== 'string' || !(FLEX_TIERS as readonly string[]).includes(o.tier)) return [];
    const whole = [
      o.discountBps,
      o.windowDays,
      o.horizonDays,
      o.maxDates,
      o.confirmNoticeHours,
      o.totalPence,
      o.discountPence,
      o.depositPence,
    ];
    if (!whole.every((n) => Number.isInteger(n))) return [];
    if (typeof o.label !== 'string' || typeof o.summary !== 'string') return [];
    if (o.chooser !== 'exact_date' && o.chooser !== 'up_to_dates' && o.chooser !== 'business_picks')
      return [];
    return [{ ...(o as FlexOption), popular: o.popular === true, days: days[o.tier as FlexTier] ?? [] }];
  });
  return { baseTotalPence: baseTotalPence as number, tiers: options };
}

/**
 * What the lines a customer keeps cost at a tier (WP7, PRD requirements 20 and 21): the tier's
 * discount, as stored on the version, off the kept lines' total, rounded as the config rounds. All
 * lines kept, it is the tier's own stored price, so the page charges what the quote showed.
 */
export function keptTierPrice(
  options: FlexOptions,
  option: FlexOption,
  keptBasePence: number,
  roundToWholePounds: boolean,
): { totalPence: number; discountPence: number } {
  if (keptBasePence === options.baseTotalPence)
    return { totalPence: option.totalPence, discountPence: option.discountPence };
  const [price] = flexTierPrices({ roundToWholePounds, tiers: [option] }, keptBasePence);
  return { totalPence: price!.totalPence, discountPence: price!.discountPence };
}
