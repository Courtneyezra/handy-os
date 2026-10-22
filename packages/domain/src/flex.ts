/**
 * The date tiers' arithmetic and rules (WP5, PRD requirement 21): Pick a Day at full price, Flex and
 * Relax at a discount for leaving the day to the route. The discount is on labour only, never on
 * materials for new quotes, and is shown as "−10% on labour" (call C6a, 22 Oct 2026): materials carry only their
 * markup, so a discount on them would sell them at about cost. The values are config
 * (`packages/quoting/flex-tiers.json`), ported from the old app's three-tier flex booking; the
 * discount is computed here, deterministically, and stored only by the one price writer. No model
 * ever sees or sets it (PRD section 7, non-negotiable 1).
 *
 * Proved by `flex.test.ts` and the journey `draft-quote-flex-dates-reach-handyman` (packages/evals/v1).
 */
/** A tier's id. Mirrors `FLEX_TIERS` in @handy-os/contracts, which this package may not import. */
export type FlexTier = 'pick_a_day' | 'flex' | 'relax';

/**
 * Who chooses the day within a tier's window. `exact_date`: the customer picks one day. `up_to_dates`:
 * the customer offers up to `maxDates` days within the window and the route picks one of them.
 * `business_picks`: the customer gives the window and the business picks the day, confirming it
 * `confirmNoticeHours` ahead.
 */
export type FlexChooser = 'exact_date' | 'up_to_dates' | 'business_picks';

export interface FlexTierRule {
  tier: FlexTier;
  /** The customer-facing name and the line under it. */
  label: string;
  summary: string;
  /** Off the labour, in basis points (1000 is 10%). */
  discountBps: number;
  /** The days the job may land in once chosen: 1 for an exact date (the old app's window). */
  windowDays: number;
  /** How far ahead, from the first bookable day, the days on offer reach. */
  horizonDays: number;
  chooser: FlexChooser;
  /** For `up_to_dates`: how many days the customer may offer. */
  maxDates: number;
  /** For `business_picks`: how far ahead the chosen day is confirmed to the customer. */
  confirmNoticeHours: number;
  /** Shown as the most popular choice. */
  popular: boolean;
}

export interface FlexConfig {
  /** A discounted price is rounded to whole pounds; a tier with no discount keeps the quote's total. */
  roundToWholePounds: boolean;
  tiers: FlexTierRule[];
}

export interface FlexTierPrice {
  tier: FlexTier;
  discountBps: number;
  basePence: number;
  discountPence: number;
  totalPence: number;
  /** How the discount is shown: "−10% on labour"; empty at full price. */
  discountLabel: string;
}

const wholePounds = (pence: number): number => Math.round(pence / 100) * 100;

/** How a tier's discount is shown to the customer. */
export function tierDiscountLabel(discountBps: number): string {
  if (discountBps <= 0) return '';
  const percent = discountBps / 100;
  return `\u2212${Number.isInteger(percent) ? percent : percent.toFixed(1)}% on labour`;
}

/**
 * Each tier's price for a quote whose total is `totalPence`, of which `labourPence` is labour (its
 * share of the job's adjustments included). The explicit legacy `total` basis preserves the original
 * discounted-total rounding; the default discounts labour only.
 */
export function flexTierPrices(
  config: FlexConfig,
  totalPence: number,
  labourPence: number,
  discountBasis: 'labour' | 'total' = 'labour',
): FlexTierPrice[] {
  const base = totalPence;
  const labour = Math.min(Math.max(0, labourPence), Math.max(0, base));
  return config.tiers.map((rule) => {
    const off = Math.round((labour * rule.discountBps) / 10_000);
    const discounted =
      discountBasis === 'total' ? Math.round((base * (10_000 - rule.discountBps)) / 10_000) : base - off;
    // A tier that takes nothing off is the quote's own price, to the penny: Pick a Day at full price,
    // and any tier on lines that are all materials.
    const hasDiscount = discountBasis === 'total' ? rule.discountBps > 0 : off > 0;
    const rounded = hasDiscount && config.roundToWholePounds ? wholePounds(discounted) : discounted;
    const total = Math.max(0, rounded);
    return {
      tier: rule.tier,
      discountBps: rule.discountBps,
      basePence: base,
      discountPence: Math.max(0, base - total),
      totalPence: total,
      discountLabel: tierDiscountLabel(rule.discountBps),
    };
  });
}
