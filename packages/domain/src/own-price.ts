/**
 * Handy's guide for a job (customer picks, 21 Nov 2026): Handy's own price moved by at most the
 * band's percentage either way (a business setting, 10% to start). The band is inclusive and in whole
 * pounds: its low end rounds up and its high end rounds down, so every figure inside it is a figure
 * the band allows. And whether a job's scope is confident enough to sell Handy's price at once.
 *
 * The band is on labour only (the founder's decision of 23 Nov 2026): materials are at cost plus the
 * business's mark-up whoever does the work, so the part of Handy's price that is materials does not
 * move with the band.
 */

export interface PriceBand {
  lowPence: number;
  highPence: number;
}

function assertPence(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} is a whole number of pence`);
}

/**
 * The band either side of Handy's price, in whole pounds. `handyMaterialsPence` is the part of
 * Handy's price that is materials: it is left out of what the band moves.
 */
export function priceBand(handyPricePence: number, bandPercent: number, handyMaterialsPence = 0): PriceBand {
  assertPence('the price', handyPricePence);
  assertPence('the materials', handyMaterialsPence);
  if (!Number.isInteger(bandPercent) || bandPercent < 0 || bandPercent > 100)
    throw new RangeError('the band is a whole percentage from 0 to 100');
  const fixed = Math.min(handyMaterialsPence, handyPricePence);
  const labour = handyPricePence - fixed;
  const low = Math.ceil((fixed * 100 + labour * (100 - bandPercent)) / 100 / 100) * 100;
  const high = Math.floor((fixed * 100 + labour * (100 + bandPercent)) / 100 / 100) * 100;
  // A price that is not in whole pounds with a band of 0 still allows Handy's own figure.
  return low <= high
    ? { lowPence: Math.max(0, low), highPence: high }
    : { lowPence: handyPricePence, highPence: handyPricePence };
}

// ---------------------------------------------------------------- own prices on record

/**
 * What a handyman's own times did on a price he made before they were retired, each read where such
 * a price is still read:
 *
 *   OWN_TIMES_MOVE_PAY         off: his pay is reckoned on Handy's time, so it moved with his price
 *                              and never with his tape.
 *   OWN_TIMES_SIZE_DIARY_HOLD  the day held in his diary fits his own total time, not Handy's.
 */
export const OWN_TIMES_MOVE_PAY = false;
export const OWN_TIMES_SIZE_DIARY_HOLD = true;

/** The least confidence a line may carry for its job to be sold at Handy's price at once. */
export const INSTANT_LINE_CONFIDENCE = 0.8;

export type InstantJudgedReason = 'confident_scope' | 'model_unsure' | 'open_questions' | 'line_unsure';

/**
 * Whether a job's scope is confident enough to sell Handy's price at once, as the first available
 * handyman. The quote agent judges; the rule only ever takes instant away from it: an unsure line or
 * an open question that could change the work or a material makes it unsure. The model's own doubt is
 * named first, as the most direct reason. Since 22 Nov 2026 Handy AI is always bookable: an unsure
 * verdict no longer keeps the job to the guide range, it sells it checked first, at the same price (the
 * fixed-price guarantee on top was dropped in Dec 2026; `instantPriceOf` in packages/quoting).
 */
export function judgeInstantPrice(input: {
  modelConfident: boolean;
  lineConfidences: readonly number[];
  openQuestionImpacts: ReadonlyArray<'high' | 'medium' | 'low'>;
}): { instant: boolean; reason: InstantJudgedReason } {
  if (!input.modelConfident) return { instant: false, reason: 'model_unsure' };
  if (input.openQuestionImpacts.some((impact) => impact !== 'low'))
    return { instant: false, reason: 'open_questions' };
  if (!input.lineConfidences.length || input.lineConfidences.some((c) => !(c >= INSTANT_LINE_CONFIDENCE)))
    return { instant: false, reason: 'line_unsure' };
  return { instant: true, reason: 'confident_scope' };
}
