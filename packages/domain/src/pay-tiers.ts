/**
 * The handyman's pay by trade tier: the old app's EVE pay model (docs/eve-pricing-research.md).
 *
 * Each line pays the larger of his tier's share of the line's labour price and his tier's hourly
 * floor on the line's time. The job then pays at least the visit minimum of the highest tier on it:
 * one visit, one minimum, at the most demanding trade it needs. Materials are never in it. The
 * customer's discounts never move it: the labour price is the line's, before any of them.
 *
 * `shareOf` says what the share is taken of. `labour_price` is EVE's own rule, the labour as the
 * customer is charged it. `labour_net_of_vat` takes the VAT inside that labour out first.
 */
import { roundToWholePounds } from './money';

export const PAY_TIERS = ['specialist', 'skilled', 'general', 'outdoor'] as const;
export type PayTier = (typeof PAY_TIERS)[number];

export const PAY_SHARE_BASES = ['labour_price', 'labour_net_of_vat'] as const;
export type PayShareBasis = (typeof PAY_SHARE_BASES)[number];

export interface PayTierRule {
  /** His share of the line's labour, in basis points. */
  shareBps: number;
  /** The least he is paid for an hour on the line. */
  floorHourlyPence: number;
  /** The least he is paid for a visit with this tier's work on it. */
  visitMinimumPence: number;
}

export interface PayTiersConfig {
  enabled: boolean;
  version: number;
  shareOf: PayShareBasis;
  tiers: Record<PayTier, PayTierRule>;
  /** The tier of each job category; a category not named is `fallbackTier`. */
  categoryTier: Partial<Record<string, PayTier>>;
  fallbackTier: PayTier;
}

/**
 * EVE's tiers, figure for figure: specialist 55% with a £28 floor and a £60 visit, skilled 50%, £22
 * and £50, general 45%, £18 and £40, outdoor 45%, £16 and £40, with EVE's own category map.
 */
export const DEFAULT_PAY_TIERS: PayTiersConfig = {
  enabled: true,
  version: 1,
  shareOf: 'labour_price',
  tiers: {
    specialist: { shareBps: 5_500, floorHourlyPence: 2_800, visitMinimumPence: 6_000 },
    skilled: { shareBps: 5_000, floorHourlyPence: 2_200, visitMinimumPence: 5_000 },
    general: { shareBps: 4_500, floorHourlyPence: 1_800, visitMinimumPence: 4_000 },
    outdoor: { shareBps: 4_500, floorHourlyPence: 1_600, visitMinimumPence: 4_000 },
  },
  categoryTier: {
    electrical_minor: 'specialist',
    plumbing_minor: 'specialist',
    bathroom_fitting: 'specialist',
    kitchen_fitting: 'specialist',
    carpentry: 'skilled',
    tiling: 'skilled',
    plastering: 'skilled',
    lock_change: 'skilled',
    door_fitting: 'skilled',
    general_fixing: 'general',
    shelving: 'general',
    flat_pack: 'general',
    curtain_blinds: 'general',
    painting: 'general',
    silicone_sealant: 'general',
    tv_mounting: 'general',
    furniture_repair: 'general',
    garden_maintenance: 'outdoor',
    waste_removal: 'outdoor',
    pressure_washing: 'outdoor',
    guttering: 'outdoor',
    fencing: 'outdoor',
    flooring: 'outdoor',
    windows: 'general',
    appliances: 'general',
    paving_decking: 'general',
    garden_buildings: 'general',
    other: 'general',
  },
  fallbackTier: 'general',
};

export interface TierPayLine {
  category: string;
  /** The line's labour as priced, with the VAT inside it, before any customer discount. */
  labourPence: number;
  /** The VAT inside that labour. */
  vatPence: number;
  /** The time he is paid for on the line. */
  minutes: number;
}

export type TierPayMethod = 'share' | 'floor';

export interface TierPay {
  /** His labour pay for the job, in whole pounds. */
  payPence: number;
  /** The visit minimum that applied: the highest tier's on the job, or 0 with no lines. */
  visitMinimumPence: number;
  /** What the visit minimum added. */
  visitTopUpPence: number;
  lines: Array<{
    tier: PayTier;
    sharePence: number;
    floorPence: number;
    payPence: number;
    method: TierPayMethod;
  }>;
}

export const payTierOf = (
  config: Pick<PayTiersConfig, 'categoryTier' | 'fallbackTier'>,
  category: string,
): PayTier => config.categoryTier[category] ?? config.fallbackTier;

function wholePence(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError(`${name} must be whole pence, zero or more`);
}

/** One line's pay: the larger of the share and the floor, to the penny. */
export function tierLinePay(line: TierPayLine, config: PayTiersConfig): TierPay['lines'][number] {
  wholePence('labour', line.labourPence);
  wholePence('vat', line.vatPence);
  if (line.vatPence > line.labourPence) throw new RangeError('the VAT is inside the labour');
  if (!Number.isFinite(line.minutes) || line.minutes < 0) throw new RangeError('minutes are zero or more');
  const tier = payTierOf(config, line.category);
  const rule = config.tiers[tier];
  const base = config.shareOf === 'labour_price' ? line.labourPence : line.labourPence - line.vatPence;
  const sharePence = Math.round((base * rule.shareBps) / 10_000);
  const floorPence = Math.round((rule.floorHourlyPence * line.minutes) / 60);
  return sharePence >= floorPence
    ? { tier, sharePence, floorPence, payPence: sharePence, method: 'share' }
    : { tier, sharePence, floorPence, payPence: floorPence, method: 'floor' };
}

/** The job's labour pay: its lines', held to the visit minimum, in whole pounds. */
export function tierPay(lines: readonly TierPayLine[], config: PayTiersConfig): TierPay {
  const paid = lines.map((line) => tierLinePay(line, config));
  const sum = paid.reduce((total, line) => total + line.payPence, 0);
  const visitMinimumPence = paid.reduce(
    (most, line) => Math.max(most, config.tiers[line.tier].visitMinimumPence),
    0,
  );
  const payPence = roundToWholePounds(Math.max(sum, visitMinimumPence));
  return { payPence, visitMinimumPence, visitTopUpPence: Math.max(0, visitMinimumPence - sum), lines: paid };
}
