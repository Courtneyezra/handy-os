/**
 * Which of Handy's own prices a person checks before the customer gets it (the founder's ruling 159:
 * big is £500 or more; complex is 5+ lines, 2+ days, a survey needed or 5+ separate jobs). Work
 * priced by area with no measurements counts as complex too: the size decides the price.
 *
 * It reads what the job is, never what the customer said they would pay. The one thing about who they
 * are that holds a price is that they rent the home: a tenant never pays.
 */

export type ReviewReason =
  | 'over_money_line'
  | 'many_lines'
  | 'two_days'
  | 'survey_needed'
  | 'many_jobs'
  | 'unmeasured_area'
  | 'tenant_home'
  /** Never read off a job: the restart of a stalled customer's draft marks it (`holdRestartedDraft`). */
  | 'restarted';

export const REVIEW_LINES_FROM = 5;
export const REVIEW_JOBS_FROM = 5;

export interface ReviewHoldInput {
  /** What the customer would pay booking this price now, VAT included. */
  pricePence: number;
  /** A price of this much or more is checked. */
  moneyLinePence: number;
  lines: ReadonlyArray<{ category: string; description: string }>;
  /** Every line's time on site, with the job's setup and cleanup. */
  onSiteMinutes: number;
  /** The working minutes one day holds. */
  dayMinutes: number;
  surveyNeeded: boolean;
  /** The jobs the customer asked for, however many lines price them. */
  separateJobs: number;
  /** What the customer wrote or said, where measurements are looked for. */
  customerWords: readonly string[];
  /** The customer rents the home the job is at: the landlord pays, so no price goes to them unchecked. */
  tenantHome?: boolean;
}

const AREA_CATEGORIES: readonly string[] = ['flooring', 'tiling'];
const AREA_WORDS = /\b(?:flooring|floorboards)\b/i;
// One named tile or board is a repair: its price does not turn on the size of a floor or wall.
const ONE_PIECE = /\b(?:a|one|single|1)\s+(?:[a-z-]+\s+){0,2}(?:tile|floorboard)\b/i;

const DIGITS = String.raw`\d+(?:[.,]\d+)?`;
// A video's words are written out as spoken, so a size may come with no digit in it.
const NUMBER_WORD = String.raw`(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)`;
const SPOKEN = String.raw`${NUMBER_WORD}(?:(?:\s+and\s+|[\s-]+)${NUMBER_WORD})*(?:\s+point(?:\s+(?:oh|nought|zero|${NUMBER_WORD}))+)?`;
const NUMBER = String.raw`(?:(?:${DIGITS}|${SPOKEN})(?:\s+and\s+a\s+(?:half|quarter))?)`;
// "A square metre" is a size; "a by two metres" is not, so these count only before an area unit.
const AMOUNT = String.raw`(?:${NUMBER}|(?:half\s+)?an?|a\s+couple(?:\s+of)?)`;
const LENGTH_UNIT = String.raw`(?:m|metres?|meters?|ft|feet|foot)`;
const MEASUREMENTS: readonly RegExp[] = [
  new RegExp(String.raw`\b${NUMBER}\s*(?:m2|m²|sqm|sq\.?\s?(?:m|ft)|sqft)(?![a-z0-9])`, 'i'),
  new RegExp(String.raw`\b${AMOUNT}\s*square\s+(?:metres?|meters?|feet|foot)\b`, 'i'),
  new RegExp(String.raw`\b${AMOUNT}\s*(?:metres?|meters?|feet|foot)\s+squared\b`, 'i'),
  // Two sides, the second in metres or feet. Millimetres are left out: they size a tile, not a floor.
  new RegExp(
    String.raw`\b${NUMBER}\s*(?:${LENGTH_UNIT})?\s*(?:x|×|by)\s*${NUMBER}\s*${LENGTH_UNIT}(?![a-z0-9])`,
    'i',
  ),
];

/** True when the words give an area, or both sides of one. */
export function givesAreaMeasurement(words: string): boolean {
  return MEASUREMENTS.some((pattern) => pattern.test(words));
}

function isAreaWork(line: { category: string; description: string }): boolean {
  if (ONE_PIECE.test(line.description)) return false;
  return AREA_CATEGORIES.includes(line.category) || AREA_WORDS.test(line.description);
}

/** Why this price is checked before it goes, in a fixed order; empty when it sells at once. */
export function reviewReasons(input: ReviewHoldInput): ReviewReason[] {
  const reasons: ReviewReason[] = [];
  if (input.pricePence >= input.moneyLinePence) reasons.push('over_money_line');
  if (input.lines.length >= REVIEW_LINES_FROM) reasons.push('many_lines');
  if (input.onSiteMinutes > input.dayMinutes) reasons.push('two_days');
  if (input.surveyNeeded) reasons.push('survey_needed');
  if (input.separateJobs >= REVIEW_JOBS_FROM) reasons.push('many_jobs');
  if (
    input.lines.some(isAreaWork) &&
    !givesAreaMeasurement(input.lines.map((line) => line.description).join('\n')) &&
    !input.customerWords.some(givesAreaMeasurement)
  )
    reasons.push('unmeasured_area');
  if (input.tenantHome) reasons.push('tenant_home');
  return reasons;
}
