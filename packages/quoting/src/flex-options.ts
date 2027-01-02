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
import { labourPayOf, payRateCardOf } from './pay';
import { z } from 'zod';
import {
  DEFAULT_FLEX_CONFIG,
  PriceFactorsConfigSchema,
  PriceFactorInputsSchema,
} from './quote-agent-settings';
import {
  commercialBounds,
  commercialIsActive,
  demandBps,
  CommercialEnvelopeError,
  replayPriceFactors,
  type PriceFactorBasis,
  depositFor,
  flexTierPrices,
  formatPence,
  PRICE_FACTOR_VERSIONS,
  routeBandLabel,
  routeBandOf,
  visitExtraPence,
  tierCapacityDiscounts,
  tierDiscountLabel,
  tierPremiumLabel,
  vatWithin,
  type FlexChooser,
  type FlexConfig,
  type RouteBand,
  type RouteBandKind,
  type RouteBands,
  type TierPremium,
} from '@handy-os/domain';

/**
 * A visit alone on a day must pay the handyman at least `floorPence`: his `payPence` for the work the
 * customer keeps, by the quote's pay rule, plus the day's band net of the VAT inside it at `vatRateBps`.
 */
export interface LoneVisit {
  payPence: number;
  floorPence: number;
  vatRateBps: number;
  /** Each line's own VAT rate by line key: a neutral pay reckoning reads it, never the highest rate on every line. */
  lineVatRateBps?: Record<string, number>;
  /** The time each line carries beyond its minutes, by line key. */
  allowanceMinutes?: Record<string, number>;
}

/**
 * What a visit alone on a day adds to `bandPence` (the band and its time extras, VAT included) so the
 * handyman keeps the floor: agreed pay credits the band net of its VAT, so the shortfall is grossed up.
 */
export function loneFloorBandPence(lone: LoneVisit): number {
  const shortfall = lone.floorPence - lone.payPence;
  if (shortfall <= 0) return 0;
  const netOf = (gross: number) => gross - vatWithin(gross, lone.vatRateBps);
  let gross = Math.max(shortfall, Math.ceil((shortfall * (10_000 + lone.vatRateBps)) / 10_000) - 2);
  // The VAT inside a gross figure is rounded, so the least gross whose net reaches the shortfall is found by stepping up from just under the estimate.
  while (netOf(gross) < shortfall) gross++;
  return gross;
}

export interface FlexDay {
  date: string;
  slot?: string;
  routeReason: string;
  /** Whether the routing sidecar or the estimate measured the drive. */
  source?: 'vroom' | 'estimate';
  /** What the route measured: the driving the job adds to the day, and his jobs already on it. */
  addedDriveMinutes?: number;
  jobsThatDay?: number;
  /** Pick a Day's route band for the day, priced when the day was stored and held from then. */
  band?: RouteBand;
  /** An evening visit: the day's evening part, which adds the evening extra. */
  evening?: boolean;
  /** Where the day packer is on: the handyman whose route this day's band was read from (HAO-876). */
  handyman?: string;
  /** Set by the price writer while the lone-visit charge is on: what a visit alone on this day must pay him. */
  lone?: LoneVisit;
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
  /** Pick a Day's published route bands; absent on every other tier, and on versions stored before them. */
  routeBands?: RouteBands;
  /** Every band Pick a Day has priced on this version, by date: kept when a day leaves the offer, never dropped. */
  pricedBands?: Record<string, RouteBand>;
  /** The handyman each date was priced for, by date, kept as `pricedBands` is: checkout prefers him that day. */
  pricedHandymen?: Record<string, string>;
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
      const tierDays = bandedDays(rule.routeBands, days[rule.tier] ?? []);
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
        days: tierDays,
        ...(rule.routeBands ? { pricedBands: pricedBands({}, tierDays) } : {}),
        ...pricedHandymenFor(undefined, tierDays),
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
                  ...(wholeAtLeastZero(d.addedDriveMinutes)
                    ? { addedDriveMinutes: d.addedDriveMinutes }
                    : {}),
                  ...(wholeAtLeastZero(d.jobsThatDay) ? { jobsThatDay: d.jobsThatDay } : {}),
                  ...(bandOf(d.band) ? { band: bandOf(d.band)! } : {}),
                  // Kept with the band: an edit or renewal keeps whom the day was priced for.
                  ...(typeof d.handyman === 'string' ? { handyman: d.handyman } : {}),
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
    // Only Pick a Day is priced by route bands; one that is not whole is not trusted.
    const routeBands = o.tier === 'pick_a_day' ? routeBandsOf(o.routeBands) : undefined;
    const read = { ...(o as FlexOption) };
    delete read.premium;
    delete read.routeBands;
    delete read.pricedBands;
    delete read.pricedHandymen;
    const tierDays = days[o.tier as FlexTier] ?? [];
    return [
      {
        ...read,
        ...(premium ? { premium } : {}),
        ...(routeBands
          ? { routeBands, pricedBands: pricedBands(pricedBandsOf(o.pricedBands), tierDays) }
          : {}),
        ...pricedHandymenFor(o.pricedHandymen, tierDays),
        premiumPence: premium && Number.isInteger(o.premiumPence) ? o.premiumPence! : 0,
        premiumLabel: tierPremiumLabel(premium),
        popular: o.popular === true,
        discountLabel:
          o.discountBasis === 'labour'
            ? tierDiscountLabel(o.discountBps!)
            : tierDiscountLabel(o.discountBps!).replace(' on labour', ''),
        days: tierDays,
      },
    ];
  });
  return { baseTotalPence: baseTotalPence as number, tiers: options };
}

/** A stored premium, when it is whole. */
function premiumOf(stored: unknown): TierPremium | undefined {
  if (!stored || typeof stored !== 'object') return undefined;
  const { labourBps, minPence, maxPence, pullback } = stored as Partial<TierPremium>;
  if (![labourBps, minPence, maxPence].every((n) => Number.isInteger(n) && n! >= 0) || minPence! > maxPence!)
    return undefined;
  const premium: TierPremium = { labourBps: labourBps!, minPence: minPence!, maxPence: maxPence! };
  if (pullback !== undefined) {
    if (
      !pullback ||
      typeof pullback !== 'object' ||
      !Number.isInteger(pullback.scaleBps) ||
      pullback.scaleBps < 0 ||
      pullback.scaleBps > 10000
    )
      return undefined;
    const neutral = premiumOf(pullback.neutral);
    if (!neutral || neutral.pullback) return undefined;
    premium.pullback = { neutral, scaleBps: pullback.scaleBps };
  }
  return premium;
}

const wholeAtLeastZero = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;

const ROUTE_BAND_KINDS: readonly RouteBandKind[] = ['nearby', 'worked', 'new_day', 'new_day_far'];

/** A stored day's band, when it is one. */
function bandOf(stored: unknown): RouteBand | undefined {
  if (!stored || typeof stored !== 'object') return undefined;
  const { kind, pence, lonePence, loneDate, loneVisit } = stored as Partial<RouteBand>;
  return ROUTE_BAND_KINDS.includes(kind as RouteBandKind) && wholeAtLeastZero(pence)
    ? {
        kind: kind as RouteBandKind,
        pence,
        ...(wholeAtLeastZero(lonePence) && lonePence > 0 ? { lonePence } : {}),
        ...(loneDate &&
        typeof loneDate.weekend === 'boolean' &&
        typeof loneDate.evening === 'boolean' &&
        Number.isInteger(loneDate.visits) &&
        loneDate.visits > 0
          ? { loneDate: { weekend: loneDate.weekend, evening: loneDate.evening, visits: loneDate.visits } }
          : {}),
        ...(loneVisit &&
        wholeAtLeastZero(loneVisit.payPence) &&
        wholeAtLeastZero(loneVisit.floorPence) &&
        wholeAtLeastZero(loneVisit.vatRateBps)
          ? {
              loneVisit: {
                payPence: loneVisit.payPence,
                floorPence: loneVisit.floorPence,
                vatRateBps: loneVisit.vatRateBps,
                ...(figuresByLine(loneVisit.lineVatRateBps, true)
                  ? { lineVatRateBps: figuresByLine(loneVisit.lineVatRateBps, true) }
                  : {}),
                ...(figuresByLine(loneVisit.allowanceMinutes)
                  ? { allowanceMinutes: figuresByLine(loneVisit.allowanceMinutes) }
                  : {}),
              },
            }
          : {}),
      }
    : undefined;
}

/** A stored figure by line key, keeping each whole one; zero is a rate, never extra time. */
const figuresByLine = (stored: unknown, zeroKept = false): Record<string, number> | undefined => {
  const kept = Object.entries(
    (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>,
  ).filter((entry): entry is [string, number] => wholeAtLeastZero(entry[1]) && (zeroKept || entry[1] > 0));
  return kept.length ? Object.fromEntries(kept) : undefined;
};

/** A stored record of priced bands, keeping each date whose band is one. */
function pricedBandsOf(stored: unknown): Record<string, RouteBand> {
  if (!stored || typeof stored !== 'object') return {};
  return Object.fromEntries(
    Object.entries(stored).flatMap(([date, band]) => (bandOf(band) ? [[date, bandOf(band)!]] : [])),
  );
}

/** Stored route bands, when every figure is whole. */
function routeBandsOf(stored: unknown): RouteBands | undefined {
  if (!stored || typeof stored !== 'object') return undefined;
  const b = stored as Partial<RouteBands>;
  const figures = [
    b.nearbyMaxAddedMinutes,
    b.nearbyPence,
    b.workedPence,
    b.newDayPence,
    b.farRoundTripMinutes,
    b.farNewDayPence,
  ];
  return figures.every(wholeAtLeastZero)
    ? {
        nearbyMaxAddedMinutes: b.nearbyMaxAddedMinutes!,
        nearbyPence: b.nearbyPence!,
        workedPence: b.workedPence!,
        newDayPence: b.newDayPence!,
        farRoundTripMinutes: b.farRoundTripMinutes!,
        farNewDayPence: b.farNewDayPence!,
        ...(wholeAtLeastZero(b.weekendPence) ? { weekendPence: b.weekendPence } : {}),
        ...(wholeAtLeastZero(b.eveningPence) ? { eveningPence: b.eveningPence } : {}),
      }
    : undefined;
}

const weekendReason = (weekend: boolean, evening: boolean): string =>
  weekend && evening ? 'Weekend evening service' : evening ? 'Evening service' : 'Weekend service';

/**
 * Pick a Day's days with their route bands: a date the version has priced keeps that band, so a date
 * the customer has seen holds its price (the price lock) even after it left the offer and came back;
 * `priced` is the version's record of them. A new day is priced from what the route measured; one
 * the route did not measure has no band, and a banded tier does not offer it. A tier without bands
 * keeps its days as they are. A weekend or evening day adds its extra once for each of the job's `visits`.
 */
export function bandedDays(
  bands: RouteBands | undefined,
  days: readonly FlexDay[],
  priced: Readonly<Record<string, RouteBand>> = {},
  visits = 1,
): FlexDay[] {
  if (!bands) return days.map(({ lone: _lone, ...d }) => ({ ...d }));
  return days.map(({ lone, ...d }) => {
    const kept = priced[d.date] ?? d.band;
    if (kept) return { ...d, band: { ...kept } };
    if (d.addedDriveMinutes === undefined || d.jobsThatDay === undefined) return { ...d };
    const weekend = [0, 6].includes(new Date(`${d.date}T12:00:00Z`).getUTCDay());
    // Every visit of the job pays the time extra, so a job of several visits pays it that many times.
    const extraPence = visitExtraPence(bands, { weekend, evening: Boolean(d.evening) }) * visits;
    const reasons = [
      d.routeReason,
      ...(extraPence ? [`${weekendReason(weekend, Boolean(d.evening))} +${formatPence(extraPence)}`] : []),
    ];
    const band = routeBandOf(bands, {
      jobsThatDay: d.jobsThatDay,
      addedDriveMinutes: d.addedDriveMinutes,
    });
    const floorBand = lone && d.jobsThatDay === 0 ? loneFloorBandPence(lone) : 0;
    const lift = Math.max(0, floorBand - (band.pence + extraPence));
    return {
      ...d,
      routeReason: reasons.join('. '),
      band: {
        ...band,
        pence: band.pence + extraPence + lift,
        ...(lift > 0 ? { lonePence: lift } : {}),
        // Stamped on every empty day, lifted or not: a gift is refused on a lone date whatever its band.
        ...(lone && d.jobsThatDay === 0
          ? { loneDate: { weekend, evening: Boolean(d.evening), visits } }
          : {}),
        // The visit the floor was worked from, so a neutral price can reckon the same one on its own tariff.
        ...(lone && d.jobsThatDay === 0 ? { loneVisit: { ...lone } } : {}),
      },
    };
  });
}

/** The version's record of priced bands with `days`' bands added: a date already recorded keeps its band. */
export function pricedBands(
  priced: Readonly<Record<string, RouteBand>> | undefined,
  days: readonly FlexDay[],
): Record<string, RouteBand> {
  const record: Record<string, RouteBand> = { ...priced };
  for (const d of days) if (d.band && !record[d.date]) record[d.date] = { ...d.band };
  return record;
}

/** The handyman each date was priced for: a date already recorded keeps its handyman. Empty when none is named. */
export function pricedHandymenFor(
  stored: unknown,
  days: readonly FlexDay[],
): { pricedHandymen: Record<string, string> } | Record<string, never> {
  const record: Record<string, string> = {};
  if (stored && typeof stored === 'object')
    for (const [date, partyId] of Object.entries(stored))
      if (typeof partyId === 'string') record[date] = partyId;
  for (const d of days) if (d.handyman && !record[d.date]) record[d.date] = d.handyman;
  return Object.keys(record).length ? { pricedHandymen: record } : {};
}

/**
 * Whether a tier's days are priced by route bands: it has the bands and has ever priced a day by
 * them, so it stays banded with no day left on offer. A version that never priced one (written
 * before the bands, or without the route) offers Pick a Day as before, every day the diary takes at
 * full price.
 */
export const routeBanded = (option: Pick<FlexOption, 'routeBands' | 'pricedBands'>): boolean =>
  !!option.routeBands && Object.keys(option.pricedBands ?? {}).length > 0;

/**
 * The band a version charges for Pick a Day on `date`: null when its days are not banded, and
 * `unpriced` for a day a banded tier holds no band for (it does not offer that day).
 */
export function routeBandFor(option: FlexOption, date: string): RouteBand | null | 'unpriced' {
  if (!routeBanded(option)) return null;
  return option.days.find((d) => d.date === date)?.band ?? 'unpriced';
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

const PricedWithBasis = z.object({
  factorBasis: z.object({ config: PriceFactorsConfigSchema, inputs: PriceFactorInputsSchema }),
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
  const basis = parsed.data.factorBasis;
  config = basis.inputs.commercial?.neutralDateConfig ?? config;
  const hook = basis.config.tier_capacity;
  const utilisationBps = basis.inputs.diary?.utilisationBps ?? null;
  const normal = tierCapacityDiscounts(config.tiers, hook, utilisationBps);
  const policy = basis.config.commercial;
  const snapshot = basis.inputs.commercial;
  if (!commercialIsActive(policy, snapshot) || !policy || !snapshot || !policy.factors.date_product)
    return { config: { ...config, tiers: normal.tiers }, utilisationBps, moved: normal.moved };
  const stretch = snapshot.profile === 'stretch';
  const scale = policy.scalesBps.date_product / 10000;
  const routeScale = (scale * (snapshot.envelopeScaleBps ?? 10000)) / 10000;
  const routeMix = (initial: number, next: number) => Math.round(initial + (next - initial) * routeScale);
  const mix = (initial: number, next: number) => Math.round(initial + (next - initial) * scale);
  const busy = demandBps(snapshot.demand, snapshot.profile, snapshot.capturedAt) > 0;
  const tiers = normal.tiers.map((rule) => {
    if (!stretch) return rule;
    if (rule.tier === 'priority' && rule.premium)
      return {
        ...rule,
        premium: {
          labourBps: policy.priorityBps,
          minPence: 2500,
          maxPence: 9000,
          ...(scale < 1
            ? { pullback: { neutral: rule.premium, scaleBps: policy.scalesBps.date_product } }
            : {}),
        },
      };
    if (rule.tier === 'pick_a_day' && rule.routeBands)
      return {
        ...rule,
        routeBands: {
          ...rule.routeBands,
          farNewDayPence: routeMix(rule.routeBands.farNewDayPence, 4000),
          weekendPence: routeMix(0, policy.weekendPence),
          eveningPence: routeMix(0, policy.eveningPence),
        },
      };
    if (busy && (rule.tier === 'flex' || rule.tier === 'relax'))
      return {
        ...rule,
        discountBps: mix(rule.discountBps, rule.tier === 'flex' ? 500 : 1000),
      };
    return rule;
  });
  return {
    config: { ...config, tiers },
    utilisationBps,
    moved: normal.moved || JSON.stringify(tiers) !== JSON.stringify(normal.tiers),
  };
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
    label: option.premium.pullback
      ? `${option.label} ${option.premiumLabel}`
      : `${option.label} ${option.premiumLabel}, at least ${formatPence(option.premium.minPence)} and at most ${formatPence(option.premium.maxPence)}`,
    settingsVersion,
  };
}

/**
 * Pick a Day's route bands on a version's price record (`date_route@v1`, hos-day-packer-strategy):
 * the published bands and each day's band as stored. It moves nothing until the customer picks a
 * day, so its effect is 0; null when the version's Pick a Day has no bands.
 */
export function dateRouteEntry(options: FlexOptions, settingsVersion: string) {
  const option = options.tiers.find((t) => t.tier === 'pick_a_day' && t.routeBands);
  if (!option?.routeBands) return null;
  const bands = option.routeBands;
  return {
    name: 'date_route' as const,
    version: PRICE_FACTOR_VERSIONS.date_route,
    stage: 'customer_choice' as const,
    appliesTo: 'labour' as const,
    inputs: { ...bands },
    effectPence: 0,
    perLinePence: [] as number[],
    options: option.days.flatMap((d) =>
      d.band ? [{ tier: option.tier, day: d.date, band: d.band.kind, effectPence: d.band.pence }] : [],
    ),
    label: [
      `${option.label}: ${routeBandLabel({ kind: 'nearby', pence: bands.nearbyPence }) || formatPence(bands.nearbyPence)} within ${bands.nearbyMaxAddedMinutes} minutes of his work that day`,
      `${formatPence(bands.workedPence)} further on a day he works`,
      `${formatPence(bands.newDayPence)} to open a day (${formatPence(bands.farNewDayPence)} over a ${bands.farRoundTripMinutes}-minute round trip)`,
    ].join('; '),
    settingsVersion,
  };
}

/**
 * The floor band the neutral tariff's own price would have set for a lone day the treatment price lifted. Pay that
 * follows time (an hourly card) is the same on either tariff, so the stored visit's pay stands; pay that follows
 * the price (tiers, or a share of labour) is reckoned again on the neutral tariff's own labour by the one reckoning,
 * at each line's own VAT rate.
 */
export function neutralLoneFloorPence(
  pricing: unknown,
  visit: LoneVisit | undefined,
  neutralLines: ReadonlyArray<{ key: string; labourPence: number }>,
  basisLines: ReadonlyArray<{ key: string; category: string; minutes: number }>,
): number {
  // A lifted date without its stored visit cannot be compared: it is refused, never passed without the floor.
  if (!visit) throw new CommercialEnvelopeError('lone_visit', 0);
  const share = (pricing as { handymanLabourSharePercent?: unknown } | null)?.handymanLabourSharePercent;
  const rates = visit.lineVatRateBps;
  // Pay that follows the price is reckoned net of each line's own VAT; the band's highest rate only grosses the band up.
  // A date stored without its lines' rates cannot be compared, so it is refused rather than reckoned at another rate.
  if (!rates && !payRateCardOf(pricing)) throw new CommercialEnvelopeError('lone_visit_rates', 0);
  const payPence = payRateCardOf(pricing)
    ? visit.payPence
    : labourPayOf(
        pricing,
        typeof share === 'number' ? share : 0,
        neutralLines.map((line) => {
          const basis = basisLines.find((l) => l.key === line.key);
          // Each line of his pay carries its own stored rate; one without it is refused, never dropped from his pay.
          if (rates![line.key] === undefined) throw new CommercialEnvelopeError('lone_visit_rates', 0);
          return {
            lineKey: line.key,
            category: basis?.category ?? '',
            minutes: basis?.minutes ?? 0,
            allowanceMinutes: visit.allowanceMinutes?.[line.key] ?? 0,
            labourPence: line.labourPence,
            vatRateBps: rates![line.key]!,
            materials: [],
          };
        }),
      );
  return loneFloorBandPence({ ...visit, payPence });
}

/** Compare exact rounded outcomes with the same neutral scope, date product, route and payment
 * basis. A renamed date premium cannot escape the combined commercial bounds. */
export function assertCommercialEnvelope(
  pricing: unknown,
  candidate: FlexOptions,
  neutralConfig: FlexConfig,
  depositPercent: number,
  days: FlexDays,
): void {
  const parsed = PricedWithBasis.safeParse(pricing);
  if (!parsed.success) return;
  const { config, inputs } = parsed.data.factorBasis;
  if (!commercialIsActive(config.commercial, inputs.commercial)) return;
  const basis = (pricing as { factorBasis: PriceFactorBasis }).factorBasis;
  // The established one-time reissue uplift has its own price-lock policy. It reuses the frozen
  // commercial basis, never resamples it, and must not be refused by fresh-offer commercial caps.
  if (basis.adjustments?.some((adjustment) => adjustment.name === 'reissue_uplift')) return;
  const neutralBasis: PriceFactorBasis = {
    ...basis,
    config: { ...basis.config, commercial: { ...basis.config.commercial!, enabled: false } },
  };
  neutralConfig = inputs.commercial?.neutralDateConfig ?? neutralConfig;
  const neutral = replayPriceFactors(neutralBasis);
  const neutralPricing = { factorBasis: neutralBasis };
  const neutralTiers = flexConfigForPricing(neutralConfig, neutralPricing);
  const standard = flexOptionsFor(
    neutralTiers.config,
    { finalPricePence: neutral.totalPence, totalMaterialsWithMarginPence: neutral.materialsPence },
    depositPercent,
    Object.fromEntries(
      Object.entries(days).map(([tier, list]) => [
        tier,
        list?.map((day) => {
          const copy = { ...day };
          delete copy.band;
          // The neutral price is the unlifted one; the stored day's floor is applied below, on both sides alike.
          delete copy.lone;
          return copy;
        }),
      ]),
    ),
    'labour',
  );
  const baselineLabour = Math.max(0, neutral.labourPence - neutral.discountPence);
  const bounds = commercialBounds(baselineLabour, inputs.commercial!.profile);
  const check = (tier: string, proposed: number, control: number) => {
    const movement = proposed - control;
    if (movement < bounds.minPence || movement > bounds.maxPence)
      throw new CommercialEnvelopeError(tier, movement);
    // Fixed option charges cancel. Percentage extras consume the same envelope; all chosen is the
    // largest absolute movement, so every subset is bounded too. Use exact per-option rounding.
    const withExtras =
      movement +
      (inputs.commercial?.serviceOptions ?? []).reduce(
        (sum, option) =>
          sum +
          Math.round((proposed * option.percentBps) / 10000) -
          Math.round((control * option.percentBps) / 10000),
        0,
      );
    if (withExtras < bounds.minPence || withExtras > bounds.maxPence)
      throw new CommercialEnvelopeError(`${tier}:extras`, withExtras);
  };
  check('base', candidate.baseTotalPence, standard.baseTotalPence);
  for (const option of candidate.tiers) {
    const control = standard.tiers.find((t) => t.tier === option.tier);
    if (!control) throw new CommercialEnvelopeError(option.tier, option.totalPence);
    check(option.tier, option.totalPence, control.totalPence);
    if (option.routeBands && control.routeBands) {
      const c = option.routeBands;
      const n = control.routeBands;
      for (const key of ['nearbyPence', 'workedPence', 'newDayPence', 'farNewDayPence'] as const)
        check(
          option.tier,
          option.totalPence + c[key] + (c.weekendPence ?? 0),
          control.totalPence + n[key] + (n.weekendPence ?? 0),
        );
    }
    for (const day of option.days) {
      if (!day.band) continue;
      const band = control.days.find((d) => d.date === day.date)?.band;
      // The neutral date carries the day's stored floor too, over its own tariff's time extras.
      if (band)
        check(
          option.tier,
          option.totalPence + day.band.pence,
          control.totalPence +
            Math.max(
              band.pence,
              day.band.lonePence
                ? neutralLoneFloorPence(pricing, day.band.loneVisit, neutral.lines, basis.lines)
                : 0,
            ),
        );
    }
  }
}

/**
 * `options` without the lifted lone dates the neutral price would not carry. A date already priced (in `priced`) keeps
 * the price it was shown; a fresh lift is checked alone by the draft comparator and left off, never stored, when it
 * breaks the envelope. Anything else is the caller's, unchanged.
 */
export function withoutUnfitLifts(
  pricing: unknown,
  options: FlexOptions,
  priced: FlexOptions | null,
  neutralConfig: FlexConfig,
  depositPercent: number,
): FlexOptions {
  return {
    ...options,
    tiers: options.tiers.map((tier) => {
      const shown = priced?.tiers.find((t) => t.tier === tier.tier)?.pricedBands ?? {};
      const fits = (day: FlexDay) => {
        if (!day.band?.lonePence || shown[day.date]) return true;
        try {
          assertCommercialEnvelope(
            pricing,
            { baseTotalPence: options.baseTotalPence, tiers: [{ ...tier, days: [day] }] },
            neutralConfig,
            depositPercent,
            { [tier.tier]: [day] },
          );
          return true;
        } catch (error) {
          if (error instanceof CommercialEnvelopeError) return false;
          throw error;
        }
      };
      const days = tier.days.filter(fits);
      if (days.length === tier.days.length) return tier;
      const left = new Set(tier.days.filter((day) => !days.includes(day)).map((day) => day.date));
      return {
        ...tier,
        days,
        ...(tier.pricedBands
          ? {
              pricedBands: Object.fromEntries(
                Object.entries(tier.pricedBands).filter(([date]) => !left.has(date)),
              ),
            }
          : {}),
      };
    }),
  };
}

/** What the accepted-choice check needs of a day the lone-visit floor was applied to; undefined on any other day. */
export function loneEnvelopeOf(band: RouteBand | 'unpriced' | null | undefined) {
  if (!band || band === 'unpriced' || !band.loneDate) return undefined;
  return {
    ...(band.loneVisit ? { visit: band.loneVisit } : {}),
    lifted: Boolean(band.lonePence),
    ...band.loneDate,
  };
}

export function assertAcceptedCommercialEnvelope(
  pricing: unknown,
  accepted: readonly string[],
  proposedWorkPence: number,
  tier: FlexTier | null = null,
  bandKind?: RouteBandKind,
  /**
   * A day the lone-visit floor was applied to: the neutral price carries the floor too, so its band is the larger of
   * its own (its own time extras for the date included, never the treatment's) and the floor's.
   */
  lone?: { visit?: LoneVisit; lifted?: boolean; weekend: boolean; evening: boolean; visits: number },
): void {
  const parsed = PricedWithBasis.safeParse(pricing);
  if (!parsed.success) return;
  const { config, inputs } = parsed.data.factorBasis;
  if (!commercialIsActive(config.commercial, inputs.commercial)) return;
  const basis = (pricing as { factorBasis: PriceFactorBasis }).factorBasis;
  if (basis.adjustments?.some((a) => a.name === 'reissue_uplift')) return;
  const neutralBasis = {
    ...basis,
    config: { ...basis.config, commercial: { ...basis.config.commercial!, enabled: false } },
  };
  const neutral = replayPriceFactors(neutralBasis);
  const kept = neutral.lines.filter((line) => accepted.includes(line.key));
  const base = kept.reduce((sum, line) => sum + line.totalPence, 0);
  const tierLabour = kept.reduce((sum, line) => sum + line.totalPence - line.materialsPence, 0);
  const timeBlock = neutral.entries.find((entry) => entry.name === 'time_block');
  const baselineLabour = neutral.lines.reduce(
    (sum, line, index) =>
      accepted.includes(line.key) ? sum + line.labourPence + (timeBlock?.perLinePence[index] ?? 0) : sum,
    0,
  );
  const dateConfig = inputs.commercial?.neutralDateConfig ?? DEFAULT_FLEX_CONFIG;
  const options = flexOptionsFor(
    flexConfigForPricing(dateConfig, { factorBasis: neutralBasis }).config,
    { finalPricePence: neutral.totalPence, totalMaterialsWithMarginPence: neutral.materialsPence },
    0,
    {},
    'labour',
  );
  let control = base;
  const option = options.tiers.find((o) => o.tier === tier);
  if (option) {
    control = keptTierPrice(options, option, base, tierLabour, dateConfig.roundToWholePounds).totalPence;
    if (tier === 'pick_a_day' && bandKind && option.routeBands) {
      const key = {
        nearby: 'nearbyPence',
        worked: 'workedPence',
        new_day: 'newDayPence',
        new_day_far: 'farNewDayPence',
      } as const;
      const neutralBand = option.routeBands[key[bandKind]];
      const neutralExtra = lone
        ? visitExtraPence(option.routeBands, { weekend: lone.weekend, evening: lone.evening }) * lone.visits
        : 0;
      control += lone
        ? Math.max(
            neutralBand + neutralExtra,
            lone.lifted ? neutralLoneFloorPence(pricing, lone.visit, kept, basis.lines) : 0,
          )
        : neutralBand;
    }
  }
  const bounds = commercialBounds(Math.max(0, baselineLabour), inputs.commercial!.profile);
  const movement = proposedWorkPence - control;
  const extras = (inputs.commercial?.serviceOptions ?? []).reduce(
    (sum, option) =>
      sum +
      Math.round((proposedWorkPence * option.percentBps) / 10000) -
      Math.round((control * option.percentBps) / 10000),
    0,
  );
  if (
    movement < bounds.minPence ||
    movement > bounds.maxPence ||
    movement + extras < bounds.minPence ||
    movement + extras > bounds.maxPence
  )
    throw new CommercialEnvelopeError(tier ?? 'base', movement + extras);
}
