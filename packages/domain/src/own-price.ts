/**
 * Customer picks (the founder's decision of 21 Nov 2026): the band a handyman's own price must sit
 * in, which is also the guide range a customer sees on an unclear job. Handy stays the seller, so a
 * handyman's price is what Handy charges for him: Handy's own price moved by at most the band's
 * percentage either way (a business setting, 10% to start). The band is inclusive and in whole pounds:
 * its low end rounds up and its high end rounds down, so every figure inside it is a figure the band
 * allows.
 *
 * The band is on labour only (the founder's decision of 23 Nov 2026): materials are at cost plus the
 * business's mark-up whoever does the work, so the part of Handy's price that is materials does not
 * move with the band. When he changes the materials themselves (adds or removes a part, or marks one
 * as the customer's to supply), the whole band moves by that change, in whole pounds.
 */
import { foldDeltaIntoLines } from './cost-buckets';

export interface PriceBand {
  lowPence: number;
  highPence: number;
}

function assertPence(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} is a whole number of pence`);
}

/**
 * The band either side of Handy's price, in whole pounds. `handyMaterialsPence` is the part of
 * Handy's price that is materials: it is left out of what the band moves. `materialsDeltaPence` is
 * what his own changes to the materials add to or take off the price; the band moves with it.
 */
export function priceBand(
  handyPricePence: number,
  bandPercent: number,
  handyMaterialsPence = 0,
  materialsDeltaPence = 0,
): PriceBand {
  assertPence('the price', handyPricePence);
  assertPence('the materials', handyMaterialsPence);
  if (!Number.isInteger(materialsDeltaPence)) throw new RangeError('a change of materials is whole pence');
  if (!Number.isInteger(bandPercent) || bandPercent < 0 || bandPercent > 100)
    throw new RangeError('the band is a whole percentage from 0 to 100');
  const fixed = Math.min(handyMaterialsPence, handyPricePence);
  const labour = handyPricePence - fixed;
  const still = fixed + materialsDeltaPence;
  const low = Math.ceil((still * 100 + labour * (100 - bandPercent)) / 100 / 100) * 100;
  const high = Math.floor((still * 100 + labour * (100 + bandPercent)) / 100 / 100) * 100;
  // A price that is not in whole pounds with a band of 0 still allows Handy's own figure.
  const own = Math.max(0, handyPricePence + materialsDeltaPence);
  return low <= high ? { lowPence: Math.max(0, low), highPence: high } : { lowPence: own, highPence: own };
}

export type OwnPriceRefusal = 'below_band' | 'above_band' | 'not_whole_pounds';

export type OwnPriceCheck =
  { ok: true; deltaPence: number; band: PriceBand } | { ok: false; reason: OwnPriceRefusal; band: PriceBand };

/**
 * Whether a handyman's own price may stand against Handy's, and by how much it moves the labour
 * (`deltaPence`): his price less Handy's, less what his own changes to the materials account for.
 */
export function checkOwnPrice(input: {
  handyPricePence: number;
  pricePence: number;
  bandPercent: number;
  /** The part of Handy's price that is materials; the band leaves it alone. */
  handyMaterialsPence?: number;
  /** What his changes to the materials add to or take off the price. */
  materialsDeltaPence?: number;
}): OwnPriceCheck {
  const materialsDelta = input.materialsDeltaPence ?? 0;
  const band = priceBand(
    input.handyPricePence,
    input.bandPercent,
    input.handyMaterialsPence ?? 0,
    materialsDelta,
  );
  const price = input.pricePence;
  const unmoved = input.handyPricePence + materialsDelta;
  if (!Number.isInteger(price) || price <= 0 || (price % 100 !== 0 && price !== unmoved))
    return { ok: false, reason: 'not_whole_pounds', band };
  if (price < band.lowPence) return { ok: false, reason: 'below_band', band };
  if (price > band.highPence) return { ok: false, reason: 'above_band', band };
  return { ok: true, deltaPence: price - unmoved, band };
}

/**
 * What a handyman's changes to a job's materials do to its price: the materials at the mark-up as he
 * has them, less as Handy had them, in whole pounds. Whole pounds so that his price, the band and his
 * pay all stay on the same whole-pound steps whatever he changes.
 */
export function ownMaterialsDeltaPence(handyMaterialsPence: number, ownMaterialsPence: number): number {
  assertPence('the materials', handyMaterialsPence);
  assertPence('the materials', ownMaterialsPence);
  return Math.round((ownMaterialsPence - handyMaterialsPence) / 100) * 100;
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
