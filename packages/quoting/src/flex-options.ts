/**
 * The date tiers a version offers, as the price writer stores them on `quote_versions.flex_options`
 * (WP5, PRD requirement 21): for each tier its rule from config, its total and deposit at the tier's
 * discount or premium, and the non-Priority days `suggest_slots` gave with their route reason.
 * Priority's days come from live diary capacity on the quote page. Computed here, from config and
 * the version's own total, so tier pricing is deterministic and no model touches it. This is what
 * the customer's date choice (WP7) reads: the tier's price to charge, the deposit to take, the days
 * to offer and who picks the day. Proved by `agent-quote.test.ts`.
 */
import { FLEX_TIERS, type FlexTier } from '@handy-os/contracts';
import { z } from 'zod';
import {
  depositFor,
  flexTierPrices,
  formatPence,
  PRICE_FACTOR_VERSIONS,
  tierCapacityDiscounts,
  tierDiscountLabel,
  tierPremiumLabel,
  type FlexChooser,
  type FlexConfig,
  type TierPremium,
} from '@handy-os/domain';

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
  /** Priority's published premium on labour; absent on every other tier. */
  premium?: TierPremium;
  totalPence: number;
  discountPence: number;
  /** What the premium adds; 0 without one. */
  premiumPence: number;
  premiumLabel: string;
  /** Customer label, qualified by the recorded basis; empty at full price. */
  discountLabel: string;
  discountBasis?: 'labour' | 'total';
  depositPence: number;
  days: FlexDay[];
}

export interface FlexOptions {
  /** The version's total before any tier: Pick a Day's full price. */
  baseTotalPence: number;
  tiers: FlexOption[];
}

/**
 * The tiers' prices on the explicitly supplied basis. Labour includes its share of job adjustments;
 * legacy successors keep the whole-price basis rather than changing an existing offer.
 */
export function flexOptionsFor(
  config: FlexConfig,
  totals: { finalPricePence: number; totalMaterialsWithMarginPence: number },
  depositPercent: number,
  days: FlexDays,
  discountBasis: 'labour' | 'total',
): FlexOptions {
  const labourPence = totals.finalPricePence - totals.totalMaterialsWithMarginPence;
  const prices = new Map(
    flexTierPrices(config, totals.finalPricePence, labourPence, discountBasis).map((p) => [p.tier, p]),
  );
  return {
    baseTotalPence: totals.finalPricePence,
    tiers: config.tiers.map((rule) => {
      const price = prices.get(rule.tier)!;
      return {
        ...rule,
        totalPence: price.totalPence,
        discountPence: price.discountPence,
        premiumPence: price.premiumPence,
        premiumLabel: price.premiumLabel,
        discountLabel:
          discountBasis === 'labour' ? price.discountLabel : price.discountLabel.replace(' on labour', ''),
        discountBasis,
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
    // Only Priority is priced by a premium, and Priority only by its own: one stored without it is not offered.
    const premium = o.tier === 'priority' ? premiumOf(o.premium) : undefined;
    if (o.tier === 'priority' && !premium) return [];
    const read = { ...(o as FlexOption) };
    delete read.premium;
    return [
      {
        ...read,
        ...(premium ? { premium } : {}),
        premiumPence: premium && Number.isInteger(o.premiumPence) ? o.premiumPence! : 0,
        premiumLabel: tierPremiumLabel(premium),
        popular: o.popular === true,
        discountLabel:
          o.discountBasis === 'labour'
            ? tierDiscountLabel(o.discountBps!)
            : tierDiscountLabel(o.discountBps!).replace(' on labour', ''),
        days: days[o.tier as FlexTier] ?? [],
      },
    ];
  });
  return { baseTotalPence: baseTotalPence as number, tiers: options };
}

/** A stored premium, when it is whole. */
function premiumOf(stored: unknown): TierPremium | undefined {
  if (!stored || typeof stored !== 'object') return undefined;
  const { labourBps, minPence, maxPence } = stored as Partial<TierPremium>;
  return [labourBps, minPence, maxPence].every((n) => Number.isInteger(n) && n! >= 0) &&
    minPence! <= maxPence!
    ? { labourBps: labourBps!, minPence: minPence!, maxPence: maxPence! }
    : undefined;
}

export function flexDiscountBasisOf(stored: unknown): 'labour' | 'total' {
  const options = flexOptionsOf(stored);
  return options?.tiers.some((option) => option.discountBasis !== 'labour') ? 'total' : 'labour';
}

/**
 * What the lines a customer keeps cost at a tier (WP7, PRD requirements 20 and 21): the tier's
 * discount on its recorded basis, rounded as the config rounds, or Priority's premium on their
 * labour. All lines kept, it is the tier's own stored price, so the page charges what the quote showed.
 */
export function keptTierPrice(
  options: FlexOptions,
  option: FlexOption,
  keptBasePence: number,
  keptLabourPence: number,
  roundToWholePounds: boolean,
): { totalPence: number; discountPence: number; premiumPence: number } {
  if (keptBasePence === options.baseTotalPence)
    return {
      totalPence: option.totalPence,
      discountPence: option.discountPence,
      premiumPence: option.premiumPence,
    };
  const [price] = flexTierPrices(
    { roundToWholePounds, tiers: [option] },
    keptBasePence,
    keptLabourPence,
    option.discountBasis === 'labour' ? 'labour' : 'total',
  );
  return {
    totalPence: price!.totalPence,
    discountPence: price!.discountPence,
    premiumPence: price!.premiumPence,
  };
}

const TierCapacityHook = z.object({
  enabled: z.boolean(),
  version: z.number(),
  lowUtilisationBps: z.number(),
  highUtilisationBps: z.number(),
  bounds: z.array(
    z.object({ tier: z.enum(['flex', 'relax']), minDiscountBps: z.number(), maxDiscountBps: z.number() }),
  ),
});
const PricedWithBasis = z.object({
  factorBasis: z.object({
    config: z.object({ tier_capacity: TierCapacityHook }),
    inputs: z.object({ diary: z.object({ utilisationBps: z.number().nullable() }).nullable() }),
  }),
});

/**
 * The date tiers a version offers: the business's, with the tier-capacity hook applied where the
 * version was priced with it on (call C1a). It reads the diary as the draft read it, never again,
 * so the version's tiers do not move under the customer.
 */
export function flexConfigForPricing(
  config: FlexConfig,
  pricing: unknown,
): { config: FlexConfig; utilisationBps: number | null; moved: boolean } {
  const parsed = PricedWithBasis.safeParse(pricing);
  if (!parsed.success) return { config, utilisationBps: null, moved: false };
  const hook = parsed.data.factorBasis.config.tier_capacity;
  const utilisationBps = parsed.data.factorBasis.inputs.diary?.utilisationBps ?? null;
  const { tiers, moved } = tierCapacityDiscounts(config.tiers, hook, utilisationBps);
  return { config: { ...config, tiers }, utilisationBps, moved };
}

/**
 * The date tier's entry on a version's price record: the customer's choice on its stored basis, with
 * each tier's effect and label. It moves nothing until the customer chooses, so its effect is 0.
 * Priority is not in it: its premium is its own entry (`priorityTierEntry`).
 */
export function dateTierEntry(
  all: FlexOptions,
  capacity: { utilisationBps: number | null; moved: boolean },
  settingsVersion: string,
) {
  const options = { ...all, tiers: all.tiers.filter((t) => !t.premium) };
  return {
    name: 'date_tier' as const,
    version: PRICE_FACTOR_VERSIONS.date_tier,
    stage: 'customer_choice' as const,
    appliesTo: flexDiscountBasisOf(options),
    inputs: {
      tiers: options.tiers.map((t) => ({ tier: t.tier, discountBps: t.discountBps })),
      utilisationBps: capacity.utilisationBps,
      capacityMoved: capacity.moved,
    },
    effectPence: 0,
    perLinePence: [] as number[],
    options: options.tiers.map((t) => ({
      tier: t.tier,
      effectPence: -t.discountPence,
      label: t.discountLabel,
    })),
    label: options.tiers
      .filter((t) => t.discountBps > 0)
      .map((t) => `${t.label} ${t.discountLabel}`)
      .join('; '),
    settingsVersion,
  };
}

/**
 * Priority's entry on a version's price record (`priority_tier@v1`, call C3a): the published premium
 * on labour, its least and its most, and what it would add to this quote. It moves nothing until the
 * customer chooses it, so its effect is 0; null when the version does not offer Priority.
 */
export function priorityTierEntry(options: FlexOptions, settingsVersion: string) {
  const option = options.tiers.find((t) => t.tier === 'priority' && t.premium);
  if (!option?.premium) return null;
  return {
    name: 'priority_tier' as const,
    version: PRICE_FACTOR_VERSIONS.priority_tier,
    stage: 'customer_choice' as const,
    appliesTo: 'labour' as const,
    inputs: { ...option.premium },
    effectPence: 0,
    perLinePence: [] as number[],
    options: [{ tier: option.tier, effectPence: option.premiumPence, label: option.premiumLabel }],
    label: `${option.label} ${option.premiumLabel}, at least ${formatPence(option.premium.minPence)} and at most ${formatPence(option.premium.maxPence)}`,
    settingsVersion,
  };
}
