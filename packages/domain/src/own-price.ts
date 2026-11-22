/**
 * Customer picks (the founder's decision of 21 Nov 2026): the band a handyman's own price must sit
 * in, which is also the guide range a customer sees on an unclear job. Handy stays the seller, so a
 * handyman's price is what Handy charges for him: Handy's own price moved by at most the band's
 * percentage either way (a business setting, 10% to start). The band is inclusive and in whole pounds:
 * its low end rounds up and its high end rounds down, so every figure inside it is a figure the band
 * allows.
 */
import { foldDeltaIntoLines } from './cost-buckets';

export interface PriceBand {
  lowPence: number;
  highPence: number;
}

function assertPence(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} is a whole number of pence`);
}

/** The band either side of Handy's price, in whole pounds. */
export function priceBand(handyPricePence: number, bandPercent: number): PriceBand {
  assertPence('the price', handyPricePence);
  if (!Number.isInteger(bandPercent) || bandPercent < 0 || bandPercent > 100)
    throw new RangeError('the band is a whole percentage from 0 to 100');
  const low = Math.ceil((handyPricePence * (100 - bandPercent)) / 100 / 100) * 100;
  const high = Math.floor((handyPricePence * (100 + bandPercent)) / 100 / 100) * 100;
  // A price that is not in whole pounds with a band of 0 still allows Handy's own figure.
  return low <= high
    ? { lowPence: low, highPence: high }
    : { lowPence: handyPricePence, highPence: handyPricePence };
}

export type OwnPriceRefusal = 'below_band' | 'above_band' | 'not_whole_pounds';

export type OwnPriceCheck =
  { ok: true; deltaPence: number; band: PriceBand } | { ok: false; reason: OwnPriceRefusal; band: PriceBand };

/** Whether a handyman's own price may stand against Handy's, and by how much it moves it. */
export function checkOwnPrice(input: {
  handyPricePence: number;
  pricePence: number;
  bandPercent: number;
}): OwnPriceCheck {
  const band = priceBand(input.handyPricePence, input.bandPercent);
  const price = input.pricePence;
  if (!Number.isInteger(price) || price <= 0 || (price % 100 !== 0 && price !== input.handyPricePence))
    return { ok: false, reason: 'not_whole_pounds', band };
  if (price < band.lowPence) return { ok: false, reason: 'below_band', band };
  if (price > band.highPence) return { ok: false, reason: 'above_band', band };
  return { ok: true, deltaPence: price - input.handyPricePence, band };
}

/**
 * How a handyman's own price moves each line: the difference is labour (materials are at cost plus
 * the business's markup either way), spread over the lines by their labour so the lines still add up
 * to his price. A line with no labour takes none of it.
 */
export function ownPriceLineDeltas(deltaPence: number, lineLabourPence: readonly number[]): number[] {
  lineLabourPence.forEach((labour) => assertPence('a line labour', labour));
  if (!lineLabourPence.some((labour) => labour > 0)) {
    if (deltaPence !== 0) throw new RangeError('a price with no labour cannot move');
    return lineLabourPence.map(() => 0);
  }
  return foldDeltaIntoLines(deltaPence, lineLabourPence);
}

/** The least confidence a line may carry for its job to be sold at Handy's price at once. */
export const INSTANT_LINE_CONFIDENCE = 0.8;

export type InstantJudgedReason = 'confident_scope' | 'model_unsure' | 'open_questions' | 'line_unsure';

/**
 * Whether a job's scope is confident enough to sell Handy's price at once, as the first available
 * handyman. The quote agent judges; the rule only ever takes instant away from it: an unsure line or
 * an open question that could change the work or a material makes it unsure. The model's own doubt is
 * named first, as the most direct reason. Since 22 Nov 2026 Handy AI is always bookable: an unsure
 * verdict no longer keeps the job to the guide range, it sells it checked first with a fixed-price guarantee
 * (`instantPriceOf` in packages/quoting).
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
