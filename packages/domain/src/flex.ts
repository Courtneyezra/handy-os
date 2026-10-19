/**
 * The date tiers' arithmetic and rules (WP5, PRD requirement 21): Pick a Day at full price, Flex and
 * Relax at a discount for leaving the day to the route. The values are config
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
  /** Off the price, in basis points (1000 is 10%). */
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
  /**
   * Multiplies the base before any tier's discount. 1 leaves Pick a Day at the full price
   * (PRD requirement 21); the old app could raise it to protect margin.
   */
  baseMultiplier: number;
  tiers: FlexTierRule[];
}

export interface FlexTierPrice {
  tier: FlexTier;
  discountBps: number;
  basePence: number;
  discountPence: number;
  totalPence: number;
}

const wholePounds = (pence: number): number => Math.round(pence / 100) * 100;

/** Each tier's price for a quote whose total is `totalPence`. The discount is on the whole price, as the old app's was. */
export function flexTierPrices(config: FlexConfig, totalPence: number): FlexTierPrice[] {
  const base = Math.round(totalPence * config.baseMultiplier);
  return config.tiers.map((rule) => {
    const discounted = Math.round((base * (10_000 - rule.discountBps)) / 10_000);
    // A tier with no discount is the quote's own price, to the penny: Pick a Day at full price.
    const rounded = rule.discountBps > 0 && config.roundToWholePounds ? wholePounds(discounted) : discounted;
    const total = Math.max(0, rounded);
    return {
      tier: rule.tier,
      discountBps: rule.discountBps,
      basePence: base,
      discountPence: Math.max(0, base - total),
      totalPence: total,
    };
  });
}

export interface FlexChoice {
  tier: FlexTier;
  /** The days the customer chose (`YYYY-MM-DD`): one for `exact_date`, up to `maxDates` for `up_to_dates`, the window's first day for `business_picks`. */
  dates: string[];
}

const DAY_MS = 86_400_000;
const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/**
 * Whether a customer's choice keeps to its tier: the right number of days, each one the diary offered,
 * all within the tier's horizon from the first bookable day. Reasons in words a person reads.
 */
export function checkFlexChoice(
  rule: FlexTierRule,
  choice: FlexChoice,
  offeredDays: readonly string[],
  firstBookableDay: string,
): { ok: true } | { ok: false; reasons: string[] } {
  const reasons: string[] = [];
  if (choice.tier !== rule.tier) reasons.push(`the choice is for ${choice.tier}, not ${rule.tier}`);
  const dates = [...new Set(choice.dates)];
  if (dates.length === 0) reasons.push('no day was chosen');
  if (rule.chooser !== 'up_to_dates' && dates.length > 1) reasons.push(`${rule.label} takes one day`);
  if (rule.chooser === 'up_to_dates' && dates.length > rule.maxDates)
    reasons.push(`${rule.label} takes at most ${rule.maxDates} days`);
  const start = dayNumber(firstBookableDay);
  const offered = new Set(offeredDays);
  for (const date of dates) {
    const n = dayNumber(date);
    if (!Number.isFinite(n)) {
      reasons.push(`${date} is not a date`);
      continue;
    }
    if (n < start || n >= start + rule.horizonDays)
      reasons.push(`${date} is outside the ${rule.horizonDays}-day window`);
    // The window's first day stands for the whole window when the business picks.
    else if (rule.chooser !== 'business_picks' && !offered.has(date)) reasons.push(`${date} is not offered`);
  }
  return reasons.length ? { ok: false, reasons } : { ok: true };
}
