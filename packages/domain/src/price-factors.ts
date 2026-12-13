/**
 * The price factors: the customer's price for a quote agent draft, from Handy's own versioned price
 * card, through a fixed pipeline of named, versioned, deterministic rules, each switched on and
 * configured per business. Every rule that runs, the base ones included, is an entry of the record a
 * version keeps (`pricing.factors`): its name, version, stage, what it applies to, the inputs it
 * read (ids, enums and numbers only), its effect and its effect on each line. The basis it kept
 * prices the same again (`replayPriceFactors`).
 *
 * Commercial movements use only confirmed operational facts and resolver measurements, under the
 * initial/stretch policy approved 4 November 2026. Protected traits, proxies and inferred willingness
 * to pay are excluded. The handyman's own rate card sets pay, never this customer price.
 *
 * The stages run in this order, and the order is the rule:
 *
 *   base         rate_card_labour   each line's minutes at the price card's rate for its category
 *                area_rate          the rate for the area the work is in (a hook, off)
 *                category_floor     the visit's labour at least its highest category minimum, extras on top
 *                                   (version 1: each line at its own category's minimum)
 *                minimum_margin     and at least the least an hour the business works for
 *                job_context        the account or contract the job is booked under (a hook, off)
 *   line         materials_markup   price-list materials at the card's markup; a receipt at cost
 *   structural   structural_costs   attendance per visit, one collection trip, travel by distance
 *   bundle       time_block         a percentage off labour for a long job: 4 hours, 8 hours
 *   bundle       commercial        confirmed discounts and demand, bounded by the frozen policy
 *   bundle       customer_factor   the customer's cell's factor on labour, from the measuring agent
 *   base         minimum_charge     the card's least a job is charged
 *   protection   returning_cap      at most a set percentage above what the customer paid before
 *   rounding     whole_pounds       the total in whole pounds
 *
 * The date tier (Flex, Relax) is the customer's choice, applied after this to labour only
 * (`flexTierPrices` in ./flex.ts) and recorded beside these entries by the price writer. So is the
 * Priority tier's premium (`priority_tier`): a published share of labour within a least and a most,
 * offered only when the diary has room. Commercial date-product overrides are composed by quoting.
 * Also recorded are the
 * service options the customer adds (`serviceOptionPence` in ./service-options.ts): lines of their
 * own at the business's one price for each, after the tier.
 *
 * With every switchable rule off and no per-category rates, the price is `priceAtRateCard`'s at the
 * card, penny for penny. Proved by `price-factors.test.ts`.
 */
import {
  DEFAULT_COMMERCIAL_POLICY,
  commercialBounds,
  commercialIsActive,
  commercialLimits,
  customerDiscountFactor,
  demandBps,
  type CommercialPolicy,
  type CommercialSnapshot,
} from './commercial-pricing';
import { allocateBucketsToLines, computeStructuralBuckets, type TravelBand } from './cost-buckets';
import { formatPence, roundToWholePounds } from './money';
import { labourAtRate, lineMaterialsAtMarkup, lineMaterialsCost, type RateCardMaterial } from './rate-card';

/** The pipeline's own version: a basis from another pipeline is not replayed by this one. */
export const PRICE_FACTOR_PIPELINE = 2;

/** The rules a business can switch on or configure. A closed list: nothing else prices. */
export const PRICE_FACTOR_NAMES = [
  'category_floor',
  'minimum_margin',
  'job_context',
  'structural_costs',
  'time_block',
  'returning_cap',
  'whole_pounds',
  'tier_capacity',
  'commercial',
] as const;
export type PriceFactorName = (typeof PRICE_FACTOR_NAMES)[number];

/** Every entry a record can carry: the switchable rules and the price card's own. */
export type PriceFactorEntryName =
  | Exclude<PriceFactorName, 'tier_capacity'>
  | 'commercial_bundle'
  | 'commercial_portfolio'
  | 'commercial_demand'
  | 'commercial_limit'
  | 'customer_factor'
  | 'rate_card_labour'
  | 'area_rate'
  | 'materials_markup'
  | 'minimum_charge'
  | 'carried_forward'
  | 'reissue_uplift'
  | 'economics_discount_limit'
  | 'typed_price';

export type PriceFactorStage =
  'base' | 'line' | 'structural' | 'bundle' | 'customer_choice' | 'protection' | 'rounding';

/** The version of each rule this code implements. A record of another is not replayed, except the older versions listed in `PRICE_FACTOR_REPLAYABLE_VERSIONS`. */
export const PRICE_FACTOR_VERSIONS: Readonly<
  Record<
    PriceFactorEntryName | 'tier_capacity' | 'date_tier' | 'priority_tier' | 'date_route' | 'service_option',
    number
  >
> = {
  commercial: 1,
  commercial_bundle: 1,
  commercial_portfolio: 1,
  commercial_demand: 1,
  commercial_limit: 1,
  customer_factor: 1,
  rate_card_labour: 1,
  area_rate: 1,
  category_floor: 2,
  minimum_margin: 1,
  job_context: 1,
  materials_markup: 1,
  structural_costs: 1,
  time_block: 1,
  minimum_charge: 1,
  returning_cap: 1,
  whole_pounds: 1,
  tier_capacity: 1,
  date_tier: 1,
  priority_tier: 1,
  date_route: 1,
  service_option: 1,
  carried_forward: 1,
  reissue_uplift: 1,
  economics_discount_limit: 1,
  typed_price: 1,
};

/** What kind of account the job is booked under: a contract relationship, never a guess. */
export const JOB_ACCOUNT_TYPES = ['individual', 'landlord', 'letting_agent', 'commercial'] as const;
export type JobAccountType = (typeof JOB_ACCOUNT_TYPES)[number];

// ---------------------------------------------------------------- Handy's price card

/**
 * Handy's own price card: what the customer pays, the same whoever does the work (call C5a). One
 * rate and minimum for the business, a rate per category where it differs, and the per-area hook.
 */
export interface PriceCard {
  /** Bumped when the card changes; a version keeps the version it was priced at. */
  version: number;
  hourlyPence: number;
  minimumChargePence: number;
  materialsMarkupBps: number;
  /** A category's own rate, where it is not the card's. */
  categoryHourlyPence: Partial<Record<string, number>>;
  /** A category's own minimum for the category floor, where it is not the market's. */
  categoryMinimumPence: Partial<Record<string, number>>;
  /** The per-area hook: a percentage on the rate in a named area. Off until an area's costs differ. */
  areas: {
    enabled: boolean;
    rules: Array<{ area: string; postcodePrefixes: string[]; hourlyPercent: number }>;
  };
}

// ---------------------------------------------------------------- configuration

interface FactorSwitch {
  enabled: boolean;
  /** The version of the rule this configuration is for. */
  version: number;
}

export interface JobContextRule {
  percent: number;
  accountTypes?: JobAccountType[];
  underContract?: boolean;
}

/** A date tier's discount bounds for the capacity hook. Pick a Day is never in it: it never rises. */
export interface TierCapacityBound {
  tier: 'flex' | 'relax';
  minDiscountBps: number;
  maxDiscountBps: number;
}

export interface PriceFactorsConfig {
  /** Absent on historical replay bases; off until explicitly enabled. */
  commercial?: CommercialPolicy;
  category_floor: FactorSwitch;
  minimum_margin: FactorSwitch & { pencePerHour: number };
  /** Every matching rule's percentage on labour, summed, held within plus or minus `maxPercent`. */
  job_context: FactorSwitch & { rules: JobContextRule[]; maxPercent: number };
  structural_costs: FactorSwitch & {
    attendanceFeePence: number;
    materialCollectionFeePence: number;
    travelBands: TravelBand[];
  };
  /** The highest block the job's minutes reach, off labour; never above `maxPercent`. */
  time_block: FactorSwitch & { blocks: Array<{ minMinutes: number; percent: number }>; maxPercent: number };
  returning_cap: FactorSwitch & { percentAbovePrevious: number };
  whole_pounds: FactorSwitch;
  /**
   * The Flex and Relax discounts move within their bounds with the diary's forward utilisation:
   * deepest when it is under `lowUtilisationBps`, shallowest when over `highUtilisationBps`.
   */
  tier_capacity: FactorSwitch & {
    lowUtilisationBps: number;
    highUtilisationBps: number;
    bounds: TierCapacityBound[];
  };
}

/**
 * The launch set (the pricing-strategy calls of 22 Oct 2026, all answered (a)): the category floor
 * and the time-block discount on. The old app's EVE rounding is on with them
 * (docs/eve-pricing-research.md, awaiting the founder's sign-off): the total in whole pounds. EVE's
 * £60 an hour floor is in the default price card's rates, so `minimum_margin` stays off and a
 * business's own card is priced as written. Everything else is off at the figures it runs at once
 * switched on.
 * The account hook has empty rules until the business publishes them. The tier-capacity hook
 * (hos-day-packer-strategy, 27 Oct 2026) is off since 14 Nov 2026: Flex and Relax stay at their
 * published depths, because EVE's pay is a share of the full price and the deeper discounts did
 * not clear the contribution floor.
 */
export const DEFAULT_PRICE_FACTORS: PriceFactorsConfig = {
  category_floor: { enabled: true, version: 2 },
  minimum_margin: { enabled: false, version: 1, pencePerHour: 6_000 },
  job_context: { enabled: false, version: 1, rules: [], maxPercent: 0 },
  structural_costs: {
    enabled: false,
    version: 1,
    attendanceFeePence: 2_500,
    materialCollectionFeePence: 2_000,
    travelBands: [
      { maxMiles: 8, feePence: 0 },
      { maxMiles: 14, feePence: 2_000 },
      { maxMiles: 20, feePence: 4_000 },
      { maxMiles: 9999, feePence: 6_000 },
    ],
  },
  time_block: {
    enabled: true,
    version: 1,
    blocks: [
      { minMinutes: 240, percent: 5 },
      { minMinutes: 480, percent: 10 },
    ],
    maxPercent: 15,
  },
  returning_cap: { enabled: false, version: 1, percentAbovePrevious: 15 },
  whole_pounds: { enabled: true, version: 1 },
  // Published depths only (the founder's decision of 14 Nov 2026, docs/eve-pricing-research.md):
  // Flex is 10% off labour and Relax 15%, whatever the diary. Flex while thin
  // (hos-day-packer-strategy, 27 Oct 2026) is switched off, not removed: switched on, under 60%
  // forward utilisation Flex is -15% and Relax -20%, and the bounds' least holds once diaries fill.
  tier_capacity: {
    enabled: false,
    version: 1,
    lowUtilisationBps: 6_000,
    highUtilisationBps: 8_500,
    bounds: [
      { tier: 'flex', minDiscountBps: 1_000, maxDiscountBps: 1_500 },
      { tier: 'relax', minDiscountBps: 1_500, maxDiscountBps: 2_000 },
    ],
  },
  commercial: DEFAULT_COMMERCIAL_POLICY,
};

/** Every switchable rule off: the price card's arithmetic alone. */
export const NO_PRICE_FACTORS: PriceFactorsConfig = Object.fromEntries(
  Object.entries(DEFAULT_PRICE_FACTORS).map(([name, factor]) => [name, { ...factor, enabled: false }]),
) as unknown as PriceFactorsConfig;

// ---------------------------------------------------------------- inputs

export interface PriceFactorInputs {
  commercial?: CommercialSnapshot;
  /**
   * The factor on labour the customer's cell was priced at (HAO-611 piece 12), frozen with the cell's
   * name and the reach it was held within. Absent while the setting is off, so no price moves.
   */
  customerPrice?: { cell: string; bps: number; reachBps: number };
  /** The area the property is in, as the price card names it; null when none matched. */
  area: string | null;
  /** Separate visits the job needs. */
  visitCount: number;
  /** Miles from the handyman's base to the property; null when not measured, which charges no travel. */
  travelDistanceMiles: number | null;
  /** A line needs a trip to collect materials. */
  materialCollection: boolean;
  /** The customer's earlier jobs' standing quotes; null for a first job, or when the cap is off. */
  returning: { previousJobCount: number; previousAvgPricePence: number } | null;
  /** The diary's booked share over the coming fortnight, when the tier-capacity hook is on. */
  diary: { utilisationBps: number | null } | null;
  /** What the job is booked under, when the account hook is on. */
  jobContext: { accountType: JobAccountType | null; underContract: boolean } | null;
}

export const NO_FACTOR_INPUTS: PriceFactorInputs = {
  area: null,
  visitCount: 1,
  travelDistanceMiles: null,
  materialCollection: false,
  returning: null,
  diary: null,
  jobContext: null,
};

export interface FactorLineInput {
  key: string;
  category: string;
  minutes: number;
  /**
   * How many of `minutes` are extras on the line's main work (a TV mount's cable work): the category
   * minimum holds the rest, and these are charged at the line's rate on top of it.
   */
  extraMinutes?: number;
  materials: readonly RateCardMaterial[];
  /** The category's minimum, as read when the quote was priced: the card's, else the market's. */
  categoryMinimumPence: number | null;
  /**
   * The operator's own price for the line, parts included: what the customer pays for it, whatever
   * the card and the job's rules would make it. Labour is what is left after the parts' charge.
   */
  typedPricePence?: number;
}

// ---------------------------------------------------------------- output

export interface PriceFactorEntry {
  name: PriceFactorEntryName;
  version: number;
  stage: PriceFactorStage;
  appliesTo: 'labour' | 'materials' | 'total';
  /** What the rule read: ids, enums and numbers only, never words a person wrote. */
  inputs: Record<string, unknown>;
  /** What it put on the total (negative takes off). */
  effectPence: number;
  /** What it put on each line, in the lines' order. */
  perLinePence: number[];
  /** In words, for whoever reads the record. */
  label: string;
}

export interface FactoredLinePrice {
  key: string;
  /** Labour at the card's rate for the line's category, before any rule. */
  baseLabourPence: number;
  /** Labour after the base rules. */
  labourPence: number;
  materialsCostPence: number;
  materialsPence: number;
  /** The line's share of the job's rules: structural costs, the time block, the minimum, the cap, rounding. */
  adjustmentPence: number;
  totalPence: number;
}

export interface FactoredPrice {
  lines: FactoredLinePrice[];
  baseLabourPence: number;
  labourPence: number;
  materialsPence: number;
  /** The time-block discount taken off labour. */
  discountPence: number;
  discountPercent: number;
  structural: {
    attendancePence: number;
    visitCount: number;
    travelPence: number;
    travelDistanceMiles: number;
    materialCollectionPence: number;
    totalBucketsPence: number;
  } | null;
  minimumTopUpPence: number;
  returningCapTriggered: boolean;
  totalPence: number;
  /** Every rule that ran; their effects add up to the total. */
  entries: PriceFactorEntry[];
}

/** What a version keeps so its price can be computed again. */
export interface PriceFactorBasis {
  pipeline: number;
  card: PriceCard;
  config: PriceFactorsConfig;
  inputs: PriceFactorInputs;
  lines: FactorLineInput[];
  lineOrder?: string[];
  adjustments?: PriceFactorAdjustment[];
  /** The either-or options the price does not count. */
  alternatives?: PriceFactorAlternative[];
}

export interface PriceFactorAdjustment {
  name: 'carried_forward' | 'reissue_uplift' | 'economics_discount_limit';
  version: number;
  priorVersionId: string;
  lineKey: string;
  amountPence: number;
}

/** An either-or option a basis does not count: the line it would replace, and what prices it there. */
export interface PriceFactorAlternative {
  replaces: string;
  line: FactorLineInput;
  /** The adjustments of its own line, such as its share of a reissue. */
  adjustments?: PriceFactorAdjustment[];
}

/**
 * The basis of the selection that counts the alternatives `taken` (their line keys) in place of the
 * lines they replace. Each takes the replaced line's place in the order, because the minimum charge
 * tops up the first line, and the replaced line becomes the alternative.
 */
export function withAlternatives(basis: PriceFactorBasis, taken: readonly string[]): PriceFactorBasis {
  const lineOf = new Map(basis.lines.map((line) => [line.key, line]));
  const swaps = new Map(
    (basis.alternatives ?? [])
      .filter((option) => taken.includes(option.line.key) && lineOf.has(option.replaces))
      .map((option) => [option.replaces, option]),
  );
  if (!swaps.size) return basis;
  const adjustments = basis.adjustments ?? [];
  return {
    ...basis,
    lines: basis.lines.map((line) => swaps.get(line.key)?.line ?? line),
    ...(basis.lineOrder ? { lineOrder: basis.lineOrder.map((key) => swaps.get(key)?.line.key ?? key) } : {}),
    adjustments: [
      ...adjustments.filter((item) => !swaps.has(item.lineKey)),
      ...[...swaps.values()].flatMap((option) => option.adjustments ?? []),
    ],
    alternatives: basis.alternatives!.map((option) => {
      if (swaps.get(option.replaces) !== option) return option;
      return {
        replaces: option.line.key,
        line: lineOf.get(option.replaces)!,
        adjustments: adjustments.filter((item) => item.lineKey === option.replaces),
      };
    }),
  };
}

/**
 * Versions older than the current one that replay still prices. category_floor 1 raised each
 * line to its own category's minimum; 2 holds the whole visit to one minimum. A quote priced
 * under 1 keeps its price only if its basis replays under 1.
 */
export const PRICE_FACTOR_REPLAYABLE_VERSIONS: Readonly<
  Partial<Record<keyof typeof PRICE_FACTOR_VERSIONS, readonly number[]>>
> = {
  category_floor: [1, 2],
};

const factorVersionKnown = (name: keyof typeof PRICE_FACTOR_VERSIONS, version: number) =>
  PRICE_FACTOR_VERSIONS[name] === version ||
  (PRICE_FACTOR_REPLAYABLE_VERSIONS[name]?.includes(version) ?? false);

export class PriceFactorVersionError extends Error {
  constructor(factor: string, version: number) {
    super(`price factor ${factor} has no rule at version ${version}`);
    this.name = 'PriceFactorVersionError';
  }
}

// ---------------------------------------------------------------- the pipeline

const percentOf = (pence: number, percent: number) => Math.round((pence * percent) / 100);

/** A delta shared over the lines by weight, to the penny, summing exactly. */
function shareOut(delta: number, weights: readonly number[]): number[] {
  const shares = allocateBucketsToLines(Math.abs(delta), [...weights]);
  return delta < 0 ? shares.map((s) => -s) : shares;
}

/** The rate a line is priced at: the card's for its category, then the area's percentage on it. */
export function lineHourlyPence(card: PriceCard, category: string, area: string | null): number {
  const base = card.categoryHourlyPence[category] ?? card.hourlyPence;
  const rule = card.areas.enabled && area ? card.areas.rules.find((r) => r.area === area) : undefined;
  return rule ? Math.round((base * (100 + rule.hourlyPercent)) / 100) : base;
}

/** The area a postcode is in, by the card's prefixes, longest first; null when the hook is off or none match. */
export function areaOf(card: PriceCard, postcode: string | null): string | null {
  if (!card.areas.enabled || !postcode) return null;
  const code = postcode.replace(/\s+/g, '').toUpperCase();
  let best: { area: string; length: number } | null = null;
  for (const rule of card.areas.rules)
    for (const prefix of rule.postcodePrefixes) {
      const p = prefix.replace(/\s+/g, '').toUpperCase();
      if (p && code.startsWith(p) && (!best || p.length > best.length))
        best = { area: rule.area, length: p.length };
    }
  return best?.area ?? null;
}

/** Work of the same visit that this pricing does not price: it still counts towards the visit. */
interface Beside {
  minutes: number;
  pence: number;
  /** The labour in `pence`: it counts towards the visit minimum (category_floor version 2). */
  labourPence?: number;
}

/**
 * A typed line takes none of the job's rules, so the others are priced without it. Its time still
 * makes the visit long, and its price still counts towards the minimum charge.
 */
function withTypedPrices(
  input: readonly FactorLineInput[],
  card: PriceCard,
  config: PriceFactorsConfig,
  factorInputs: PriceFactorInputs,
): FactoredPrice {
  const typed = input.filter((line) => line.typedPricePence !== undefined);
  const rest = priceWithFactors(
    input.filter((line) => line.typedPricePence === undefined),
    card,
    config,
    factorInputs,
    {
      minutes: typed.reduce((sum, line) => sum + Math.max(0, line.minutes), 0),
      pence: typed.reduce((sum, line) => sum + line.typedPricePence!, 0),
      labourPence: typed.reduce(
        (sum, line) =>
          sum +
          Math.max(0, line.typedPricePence! - lineMaterialsAtMarkup(line.materials, card.materialsMarkupBps)),
        0,
      ),
    },
  );
  let next = 0;
  const lines = input.map((line): FactoredLinePrice => {
    if (line.typedPricePence === undefined) return rest.lines[next++]!;
    const materialsPence = lineMaterialsAtMarkup(line.materials, card.materialsMarkupBps);
    return {
      key: line.key,
      baseLabourPence: labourAtRate(line.minutes, lineHourlyPence(card, line.category, factorInputs.area)),
      labourPence: line.typedPricePence - materialsPence,
      materialsCostPence: lineMaterialsCost(line.materials),
      materialsPence,
      adjustmentPence: 0,
      totalPence: line.typedPricePence,
    };
  });
  const entries = rest.entries.map((entry) => {
    let at = 0;
    return {
      ...entry,
      perLinePence: input.map((line) =>
        line.typedPricePence === undefined ? (entry.perLinePence[at++] ?? 0) : 0,
      ),
    };
  });
  const perLinePence = input.map((line) => line.typedPricePence ?? 0);
  const typedPence = perLinePence.reduce((sum, pence) => sum + pence, 0);
  entries.push({
    name: 'typed_price',
    version: PRICE_FACTOR_VERSIONS.typed_price,
    stage: 'protection',
    appliesTo: 'total',
    inputs: { lineKeys: typed.map((line) => line.key) },
    effectPence: typedPence,
    perLinePence,
    label: `Typed price: ${formatPence(typedPence)}`,
  });
  return {
    ...rest,
    lines,
    baseLabourPence: lines.reduce((sum, l) => sum + l.baseLabourPence, 0),
    labourPence: lines.reduce((sum, l) => sum + l.labourPence, 0),
    materialsPence: lines.reduce((sum, l) => sum + l.materialsPence, 0),
    totalPence: lines.reduce((sum, l) => sum + l.totalPence, 0),
    entries,
  };
}

export function priceWithFactors(
  input: readonly FactorLineInput[],
  card: PriceCard,
  config: PriceFactorsConfig,
  factorInputs: PriceFactorInputs,
  beside: Beside = { minutes: 0, pence: 0 },
): FactoredPrice {
  if (input.some((line) => line.typedPricePence !== undefined))
    return withTypedPrices(input, card, config, factorInputs);
  for (const name of PRICE_FACTOR_NAMES) {
    const f = config[name];
    if (f?.enabled && !factorVersionKnown(name, f.version))
      throw new PriceFactorVersionError(name, f.version);
  }
  const entries: PriceFactorEntry[] = [];
  const lines: FactoredLinePrice[] = input.map((line) => ({
    key: line.key,
    baseLabourPence: 0,
    labourPence: 0,
    materialsCostPence: 0,
    materialsPence: 0,
    adjustmentPence: 0,
    totalPence: 0,
  }));
  const total = () => lines.reduce((sum, l) => sum + l.labourPence + l.materialsPence + l.adjustmentPence, 0);
  const lineTotals = () => lines.map((l) => l.labourPence + l.materialsPence + l.adjustmentPence);
  const record = (
    name: PriceFactorEntryName,
    stage: PriceFactorStage,
    appliesTo: PriceFactorEntry['appliesTo'],
    inputs: Record<string, unknown>,
    perLinePence: number[],
    label: string,
  ) =>
    entries.push({
      name,
      version: name === 'category_floor' ? config.category_floor.version : PRICE_FACTOR_VERSIONS[name],
      stage,
      appliesTo,
      inputs,
      effectPence: perLinePence.reduce((sum, d) => sum + d, 0),
      perLinePence,
      label,
    });
  /** A base rule on each line's labour. */
  const onLabour = (
    name: PriceFactorEntryName,
    inputs: Record<string, unknown>,
    by: (line: FactoredLinePrice, i: number) => number,
    label: (delta: number) => string,
  ) => {
    const moved = lines.map((line, i) => {
      const delta = Math.max(-line.labourPence, by(line, i));
      line.labourPence += delta;
      return delta;
    });
    record(name, 'base', 'labour', inputs, moved, label(moved.reduce((sum, d) => sum + d, 0)));
  };
  /** A job rule: the delta shared over the lines by weight, into their adjustments. */
  const onJob = (
    name: PriceFactorEntryName,
    stage: PriceFactorStage,
    appliesTo: PriceFactorEntry['appliesTo'],
    inputs: Record<string, unknown>,
    delta: number,
    weights: number[],
    label: string,
  ) => {
    const moved = shareOut(delta, weights);
    lines.forEach((line, i) => (line.adjustmentPence += moved[i] ?? 0));
    record(name, stage, appliesTo, inputs, moved, label);
  };

  // ------------------------------------------------ base: labour
  const cardRates = input.map((line) => card.categoryHourlyPence[line.category] ?? card.hourlyPence);
  onLabour(
    'rate_card_labour',
    {
      cardVersion: card.version,
      minutes: input.map((l) => l.minutes),
      hourlyPence: cardRates,
    },
    (_, i) => labourAtRate(input[i]!.minutes, cardRates[i]!),
    (d) => `Labour at price card v${card.version}: ${formatPence(d)}`,
  );
  lines.forEach((line) => (line.baseLabourPence = line.labourPence));
  if (card.areas.enabled) {
    const rule = factorInputs.area ? card.areas.rules.find((r) => r.area === factorInputs.area) : undefined;
    onLabour(
      'area_rate',
      { area: factorInputs.area, hourlyPercent: rule?.hourlyPercent ?? 0 },
      (_, i) =>
        labourAtRate(input[i]!.minutes, lineHourlyPence(card, input[i]!.category, factorInputs.area)) -
        labourAtRate(input[i]!.minutes, cardRates[i]!),
      (d) =>
        d
          ? `Area rate for ${factorInputs.area}: ${d > 0 ? '+' : '-'}${formatPence(Math.abs(d))}`
          : 'Area rate: none',
    );
  }
  if (config.category_floor.enabled) {
    // A line with no time is materials alone (a receipt above what the quote allowed): it has no
    // labour for a minimum to hold up. An edit can take a line's time below its recorded extras.
    const heldLabour = input.map((l) =>
      l.minutes <= 0
        ? 0
        : labourAtRate(
            l.minutes - Math.min(l.extraMinutes ?? 0, l.minutes),
            lineHourlyPence(card, l.category, factorInputs.area),
          ),
    );
    const extrasInputs = input.some((l) => l.extraMinutes)
      ? { extraMinutes: input.map((l) => l.extraMinutes ?? 0) }
      : {};
    if (config.category_floor.version === 1) {
      onLabour(
        'category_floor',
        { categoryMinimumPence: input.map((l) => l.categoryMinimumPence), ...extrasInputs },
        (_, i) =>
          input[i]!.minutes <= 0 ? 0 : Math.max(0, (input[i]!.categoryMinimumPence ?? 0) - heldLabour[i]!),
        (d) =>
          d
            ? `Category floor: labour raised by ${formatPence(d)} to each category's minimum`
            : 'Category floor: every line is above its minimum',
      );
    } else {
      // One minimum for the visit: the highest of its tasks' category minimums, held against all
      // their labour together and any shortfall shared over the tasks by their labour.
      const visitMinimum = Math.max(
        0,
        ...input.map((l) => (l.minutes > 0 ? (l.categoryMinimumPence ?? 0) : 0)),
      );
      const shortfall = Math.max(
        0,
        visitMinimum - (beside.labourPence ?? 0) - heldLabour.reduce((sum, d) => sum + d, 0),
      );
      const share = shareOut(
        shortfall,
        heldLabour.some((d) => d > 0) ? heldLabour : input.map((l) => (l.minutes > 0 ? 1 : 0)),
      );
      onLabour(
        'category_floor',
        {
          visitMinimumPence: visitMinimum,
          categoryMinimumPence: input.map((l) => l.categoryMinimumPence),
          ...extrasInputs,
        },
        (_, i) => (input[i]!.minutes <= 0 ? 0 : (share[i] ?? 0)),
        (d) =>
          d
            ? `Visit minimum: labour raised by ${formatPence(d)} to ${formatPence(visitMinimum)} for the visit`
            : 'Visit minimum: the visit is above its minimum',
      );
    }
  }
  if (config.minimum_margin.enabled) {
    const { pencePerHour } = config.minimum_margin;
    onLabour(
      'minimum_margin',
      { pencePerHour },
      (line, i) => Math.max(0, labourAtRate(input[i]!.minutes, pencePerHour) - line.labourPence),
      (d) =>
        d
          ? `Minimum margin: labour raised by ${formatPence(d)} to ${formatPence(pencePerHour)}/hr`
          : `Minimum margin: every line earns ${formatPence(pencePerHour)}/hr`,
    );
  }
  if (config.job_context.enabled) {
    const c = factorInputs.jobContext;
    const matched = c
      ? config.job_context.rules.filter(
          (r) =>
            (!r.accountTypes?.length || (c.accountType != null && r.accountTypes.includes(c.accountType))) &&
            (r.underContract == null || r.underContract === c.underContract),
        )
      : [];
    const cap = Math.max(0, config.job_context.maxPercent);
    const percent = Math.max(
      -cap,
      Math.min(
        cap,
        matched.reduce((sum, r) => sum + r.percent, 0),
      ),
    );
    onLabour(
      'job_context',
      { jobContext: c, matchedRules: matched.length, percent },
      (line) => percentOf(line.labourPence, percent),
      (d) =>
        d
          ? `Account terms: ${percent}% on labour, ${d > 0 ? '+' : '-'}${formatPence(Math.abs(d))}`
          : 'Account terms: none apply',
    );
  }

  // ------------------------------------------------ line: materials
  const materials = input.map((line, i) => {
    lines[i]!.materialsCostPence = lineMaterialsCost(line.materials);
    lines[i]!.materialsPence = lineMaterialsAtMarkup(line.materials, card.materialsMarkupBps);
    return lines[i]!.materialsPence;
  });
  record(
    'materials_markup',
    'line',
    'materials',
    {
      markupBps: card.materialsMarkupBps,
      receipts: input.map((l) => l.materials.filter((m) => m.atCost).length),
    },
    materials,
    `Materials at ${card.materialsMarkupBps / 100}% on cost; receipts at cost`,
  );

  // ------------------------------------------------ structural
  let structural: FactoredPrice['structural'] = null;
  if (config.structural_costs.enabled) {
    structural = computeStructuralBuckets(
      { ...config.structural_costs, bracketCeilingMultiplier: 0 },
      {
        visitCount: factorInputs.visitCount,
        travelDistanceMiles: factorInputs.travelDistanceMiles ?? 0,
        anyLineNeedsCollection: factorInputs.materialCollection,
      },
    );
    onJob(
      'structural_costs',
      'structural',
      'total',
      {
        visitCount: factorInputs.visitCount,
        travelDistanceMiles: factorInputs.travelDistanceMiles,
        materialCollection: factorInputs.materialCollection,
      },
      structural.totalBucketsPence,
      lineTotals(),
      `Structural costs: +${formatPence(structural.totalBucketsPence)} (attendance ${formatPence(structural.attendancePence)} for ${structural.visitCount} visit(s), travel ${formatPence(structural.travelPence)}, collection ${formatPence(structural.materialCollectionPence)})`,
    );
  }

  // ------------------------------------------------ bundle: time block
  let discountPence = 0;
  let discountPercent = 0;
  if (config.time_block.enabled) {
    const minutes = beside.minutes + input.reduce((sum, l) => sum + Math.max(0, l.minutes), 0);
    const block = [...config.time_block.blocks]
      .filter((b) => minutes >= b.minMinutes)
      .sort((a, b) => b.minMinutes - a.minMinutes)[0];
    discountPercent = Math.min(Math.max(0, block?.percent ?? 0), Math.max(0, config.time_block.maxPercent));
    const labour = lines.reduce((sum, l) => sum + l.labourPence, 0);
    discountPence = roundToWholePounds(labour * (discountPercent / 100));
    onJob(
      'time_block',
      'bundle',
      'labour',
      { minutes, percent: discountPercent },
      -discountPence,
      lines.map((l) => l.labourPence),
      discountPence
        ? `Time block: ${discountPercent}% off labour for ${minutes} minutes on site, -${formatPence(discountPence)}`
        : `Time block: none for ${minutes} minutes`,
    );
  }

  // Commercial causes share one neutral baseline after the deterministic time block. Never compound
  // the segment discounts or charge again for urgency (Priority is the sole urgency product).
  const policy = config.commercial;
  const snapshot = factorInputs.commercial;
  if (commercialIsActive(policy, snapshot) && policy && snapshot) {
    const baseline = Math.max(0, lines.reduce((sum, line) => sum + line.labourPence, 0) - discountPence);
    const limits = commercialLimits(snapshot.profile);
    const weights = lines.map((line) => line.labourPence);
    const scale = (name: 'bundle' | 'portfolio' | 'demand', amount: number) =>
      policy.factors[name]
        ? Math.round(
            (((amount * policy.scalesBps[name]) / 10_000) * (snapshot.envelopeScaleBps ?? 10000)) / 10000,
          )
        : 0;
    const segment = Math.min(limits.segmentPence, Math.round((baseline * limits.segmentBps) / 10_000));
    const bundle = snapshot.projection.bundle;
    // A partial acceptance or added-work-only calculation must not retain a vanished bundle.
    const bundleEligible =
      bundle &&
      bundle.visitCount === 1 &&
      factorInputs.visitCount === 1 &&
      new Set(bundle.lineKeys).size >= 2 &&
      bundle.lineKeys.every((key) => input.some((line) => line.key === key));
    const customerFactor = customerDiscountFactor(policy, {
      bundle: !!bundleEligible,
      portfolio: !!snapshot.projection.portfolio,
    });
    const busyBps = demandBps(snapshot.demand, snapshot.profile, snapshot.capturedAt);
    const causes = [
      {
        name: 'commercial_bundle' as const,
        amount: customerFactor === 'bundle' ? -scale('bundle', segment) : 0,
        evidenceId: bundleEligible ? bundle.evidenceId : null,
        label: 'Several jobs in one visit',
      },
      {
        name: 'commercial_portfolio' as const,
        amount: customerFactor === 'portfolio' ? -scale('portfolio', segment) : 0,
        evidenceId: snapshot.projection.portfolio?.evidenceId ?? null,
        label: 'Confirmed portfolio discount',
      },
      {
        name: 'commercial_demand' as const,
        amount: scale('demand', Math.min(limits.demandPence, Math.round((baseline * busyBps) / 10_000))),
        evidenceId: null,
        label: 'Busy week',
      },
    ];
    for (const cause of causes)
      onJob(
        cause.name,
        'bundle',
        'labour',
        {
          baselineLabourPence: baseline,
          profile: snapshot.profile,
          evidenceId: cause.evidenceId,
          envelopeScaleBps: snapshot.envelopeScaleBps ?? 10000,
          customerFactor,
          ...(cause.name === 'commercial_demand'
            ? { measurement: snapshot.demand, requestedBps: busyBps }
            : {}),
        },
        cause.amount,
        weights,
        `${cause.label}${cause.amount ? ` ${cause.amount > 0 ? '+' : '−'}${Number(((Math.abs(cause.amount) * 100) / Math.max(1, baseline)).toFixed(1))}%` : ': no adjustment'}`,
      );
    const movement = causes.reduce((sum, cause) => sum + cause.amount, 0);
    const bounds = commercialBounds(baseline, snapshot.profile);
    const allowed = Math.max(bounds.minPence, Math.min(bounds.maxPence, movement));
    if (allowed !== movement)
      onJob(
        'commercial_limit',
        'protection',
        'labour',
        { baselineLabourPence: baseline, ...bounds, requestedPence: movement },
        allowed - movement,
        weights,
        'Combined adjustment limit',
      );
  }

  // The customer's cell's factor on labour. The inputs hold a cell name and a number, never a reading
  // or words; the contribution floor is checked on the total after this, as for any discount.
  const cp = factorInputs.customerPrice;
  if (cp && cp.bps !== 0) {
    const reach = Math.max(0, cp.reachBps);
    const bps = Math.max(-reach, Math.min(reach, cp.bps), -10_000);
    const labour = lines.reduce((sum, l) => sum + l.labourPence, 0);
    const delta = Math.max(-labour, Math.round((labour * bps) / 10_000));
    onJob(
      'customer_factor',
      'bundle',
      'labour',
      { cell: cp.cell, bps, reachBps: reach },
      delta,
      lines.map((l) => l.labourPence),
      delta
        ? `Customer factor ${bps / 100}% on labour, ${delta > 0 ? '+' : '-'}${formatPence(Math.abs(delta))}`
        : 'Customer factor: none',
    );
  }

  // ------------------------------------------------ the minimum, the cap, rounding
  const minimumTopUpPence = lines.length ? Math.max(0, card.minimumChargePence - beside.pence - total()) : 0;
  if (minimumTopUpPence > 0) lines[0]!.adjustmentPence += minimumTopUpPence;
  record(
    'minimum_charge',
    'base',
    'total',
    { minimumChargePence: card.minimumChargePence },
    lines.map((_, i) => (i === 0 ? minimumTopUpPence : 0)),
    minimumTopUpPence ? `topped up to the minimum charge of ${card.minimumChargePence}p` : '',
  );
  let returningCapTriggered = false;
  if (config.returning_cap.enabled) {
    const r = factorInputs.returning;
    const { percentAbovePrevious } = config.returning_cap;
    const cap =
      r && r.previousJobCount > 0 && r.previousAvgPricePence > 0
        ? Math.max(
            card.minimumChargePence,
            Math.round((r.previousAvgPricePence * lines.length * (100 + percentAbovePrevious)) / 100),
          )
        : null;
    const before = total();
    const over = cap != null ? Math.max(0, before - cap) : 0;
    returningCapTriggered = over > 0;
    onJob(
      'returning_cap',
      'protection',
      'total',
      { returning: r, percentAbovePrevious, capPence: cap },
      -over,
      lineTotals(),
      over
        ? `Returning customer cap: ${formatPence(before)} held to ${formatPence(cap!)} (${percentAbovePrevious}% above ${lines.length}x their average)`
        : 'Returning customer cap: the price is inside it',
    );
  }
  if (config.whole_pounds.enabled) {
    const before = total();
    const delta = roundToWholePounds(before) - before;
    const totals = lineTotals();
    const heaviest = totals.reduce((best, t, i) => (t > (totals[best] ?? 0) ? i : best), 0);
    if (lines.length) lines[heaviest]!.adjustmentPence += delta;
    record(
      'whole_pounds',
      'rounding',
      'total',
      {},
      lines.map((_, i) => (i === heaviest ? delta : 0)),
      delta
        ? `Whole pounds: ${formatPence(before)} to ${formatPence(before + delta)}`
        : 'Whole pounds: already whole',
    );
  }

  for (const line of lines) line.totalPence = line.labourPence + line.materialsPence + line.adjustmentPence;
  return {
    lines,
    baseLabourPence: lines.reduce((sum, l) => sum + l.baseLabourPence, 0),
    labourPence: lines.reduce((sum, l) => sum + l.labourPence, 0),
    materialsPence: lines.reduce((sum, l) => sum + l.materialsPence, 0),
    discountPence,
    discountPercent,
    structural,
    minimumTopUpPence,
    returningCapTriggered,
    totalPence: lines.reduce((sum, l) => sum + l.totalPence, 0),
    entries,
  };
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** What a version keeps to price the same again: the card, the configuration, the inputs and the lines. */
export function priceFactorBasis(
  lines: readonly FactorLineInput[],
  card: PriceCard,
  config: PriceFactorsConfig,
  inputs: PriceFactorInputs,
): PriceFactorBasis {
  return {
    pipeline: PRICE_FACTOR_PIPELINE,
    card: copy(card),
    config: copy(config),
    inputs: copy(inputs),
    lines: lines.map((l) => ({ ...l, materials: l.materials.map((m) => ({ ...m })) })),
  };
}

/**
 * Price a basis again: the same lines, card, configuration and inputs give the same price, entry for
 * entry. Refuses a basis from another pipeline, or entries of a rule version this code does not have.
 */
export function replayPriceFactors(
  basis: PriceFactorBasis,
  entries: readonly Pick<PriceFactorEntry, 'name' | 'version'>[] = [],
): FactoredPrice {
  if (basis.pipeline !== PRICE_FACTOR_PIPELINE) throw new PriceFactorVersionError('pipeline', basis.pipeline);
  for (const entry of entries)
    if (!factorVersionKnown(entry.name, entry.version))
      throw new PriceFactorVersionError(entry.name, entry.version);
  const price = priceWithFactors(basis.lines, basis.card, basis.config, basis.inputs);
  for (const adjustment of basis.adjustments ?? []) {
    if (PRICE_FACTOR_VERSIONS[adjustment.name] !== adjustment.version)
      throw new PriceFactorVersionError(adjustment.name, adjustment.version);
    let line = price.lines.find((item) => item.key === adjustment.lineKey);
    if (!line) {
      line = {
        key: adjustment.lineKey,
        baseLabourPence: 0,
        labourPence: 0,
        materialsCostPence: 0,
        materialsPence: 0,
        adjustmentPence: 0,
        totalPence: 0,
      };
      price.lines.push(line);
    }
    line.adjustmentPence += adjustment.amountPence;
    line.totalPence += adjustment.amountPence;
    price.totalPence += adjustment.amountPence;
    price.entries.push({
      name: adjustment.name,
      version: adjustment.version,
      stage: 'protection',
      appliesTo: 'total',
      inputs: {
        priorVersionId: adjustment.priorVersionId,
        lineKey: adjustment.lineKey,
        amountPence: adjustment.amountPence,
      },
      effectPence: adjustment.amountPence,
      perLinePence: price.lines.map((item) => (item.key === adjustment.lineKey ? adjustment.amountPence : 0)),
      label:
        adjustment.name === 'carried_forward'
          ? 'Carried forward'
          : adjustment.name === 'economics_discount_limit'
            ? 'Discount limited by contribution floor'
            : 'Reissue uplift',
    });
  }
  for (const entry of price.entries)
    while (entry.perLinePence.length < price.lines.length) entry.perLinePence.push(0);
  if (basis.lineOrder) {
    if (
      new Set(basis.lineOrder).size !== basis.lineOrder.length ||
      price.lines.some((line) => !basis.lineOrder!.includes(line.key))
    )
      throw new Error('price factor line order must include every priced line exactly once');
    const positions = new Map(price.lines.map((line, index) => [line.key, index]));
    price.lines = basis.lineOrder.map((key) => {
      const index = positions.get(key);
      return index !== undefined
        ? price.lines[index]!
        : {
            key,
            baseLabourPence: 0,
            labourPence: 0,
            materialsCostPence: 0,
            materialsPence: 0,
            adjustmentPence: 0,
            totalPence: 0,
          };
    });
    for (const entry of price.entries)
      entry.perLinePence = basis.lineOrder.map((key) => {
        const index = positions.get(key);
        return index !== undefined ? entry.perLinePence[index]! : 0;
      });
  }
  return price;
}

/**
 * The tier-capacity hook (call C1a): with the diary's forward utilisation, each bounded tier's
 * discount moves to the deepest of its bounds when the diary is quiet and the shallowest when it is
 * full; in between, the published discount stands. Pick a Day and Priority are never touched, so
 * no price rises.
 * Off, or with no utilisation read, every tier keeps its configured discount.
 */
export function tierCapacityDiscounts<T extends { tier: string; discountBps: number }>(
  tiers: readonly T[],
  hook: PriceFactorsConfig['tier_capacity'],
  utilisationBps: number | null,
): { tiers: T[]; moved: boolean } {
  if (!hook.enabled || utilisationBps == null) return { tiers: tiers.map((t) => ({ ...t })), moved: false };
  let moved = false;
  const next = tiers.map((t) => {
    const bound = hook.bounds.find((b) => b.tier === t.tier);
    // This capacity hook bounds only Flex/Relax; commercial date pricing is applied separately.
    if (!bound || t.tier === 'pick_a_day' || t.tier === 'priority') return { ...t };
    const bps =
      utilisationBps < hook.lowUtilisationBps
        ? bound.maxDiscountBps
        : utilisationBps > hook.highUtilisationBps
          ? bound.minDiscountBps
          : Math.min(bound.maxDiscountBps, Math.max(bound.minDiscountBps, t.discountBps));
    if (bps !== t.discountBps) moved = true;
    return { ...t, discountBps: bps };
  });
  return { tiers: next, moved };
}
