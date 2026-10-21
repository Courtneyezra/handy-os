/**
 * Whether a customer's choice of day keeps to its date tier (PRD requirement 21). Pick a Day
 * (`exact_date`): one day the diary offers. Flex (`up_to_dates`): one to `maxDates` days, each
 * offered; the route picks among them. Relax (`business_picks`): no day; the business picks one in
 * the window. Every day named is within the tier's horizon from the first bookable day.
 *
 * The tiers' values are config owned by the quoting package (WP5); this is the customer's side, the
 * quote page's (WP7). Proved by `flex-choice.test.ts` and the journey
 * `customer-picks-flex-and-hold-confirms` (packages/evals/v1).
 */

/** What the check reads of a tier: its id, its name for the reasons, who picks the day and how far. */
export interface FlexChoiceRule {
  tier: string;
  label: string;
  chooser: 'exact_date' | 'up_to_dates' | 'business_picks';
  /** For `up_to_dates`: how many days the customer may offer. */
  maxDates: number;
  /** How far ahead, from the first bookable day, the days on offer reach. */
  horizonDays: number;
}

export interface FlexDayChoice {
  tier: string;
  /** The days the customer chose (`YYYY-MM-DD`): one for Pick a Day, up to the tier's number for Flex, none for Relax. */
  dates: readonly string[];
}

export type FlexChoiceCheck = { ok: true } | { ok: false; reasons: string[] };

const DAY_MS = 86_400_000;
const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/** Whether `choice` keeps to `rule`, given the days the tier offers. Reasons in words a person reads. */
export function checkFlexChoice(
  rule: FlexChoiceRule,
  choice: FlexDayChoice,
  offeredDays: readonly string[],
  firstBookableDay: string,
): FlexChoiceCheck {
  const reasons: string[] = [];
  if (choice.tier !== rule.tier) reasons.push(`the choice is for ${choice.tier}, not ${rule.tier}`);
  const dates = [...new Set(choice.dates)];
  if (rule.chooser === 'business_picks') {
    if (dates.length) reasons.push(`${rule.label} takes no day: the business picks one`);
    return reasons.length ? { ok: false, reasons } : { ok: true };
  }
  if (dates.length === 0) reasons.push('no day was chosen');
  if (rule.chooser === 'exact_date' && dates.length > 1) reasons.push(`${rule.label} takes one day`);
  if (rule.chooser === 'up_to_dates' && dates.length > rule.maxDates)
    reasons.push(`${rule.label} takes at most ${rule.maxDates} days`);
  const start = dayNumber(firstBookableDay);
  const offered = new Set(offeredDays);
  for (const date of dates) {
    const n = dayNumber(date);
    if (!Number.isFinite(n)) reasons.push(`${date} is not a date`);
    else if (n < start || n >= start + rule.horizonDays)
      reasons.push(`${date} is outside the ${rule.horizonDays}-day window`);
    else if (!offered.has(date)) reasons.push(`${date} is not offered`);
  }
  return reasons.length ? { ok: false, reasons } : { ok: true };
}
