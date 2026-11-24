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

// ---------------------------------------------------------------- his own times (the Feed's send)

/**
 * What Send sends (the Feed flow the founder approved on 24 Nov 2026, in which a handyman sets his
 * own time for each part of a job and then confirms a price). What his times DO has not been finally
 * confirmed by the founder; the three switches below are the recommended version, each read in one
 * place, so a different answer is a change of a constant and its tests.
 *
 *   OWN_TIMES_REPLACE_LINE_MINUTES  his time for each part replaces Handy's on the lines of his own
 *                                   quote version, so the customer's page and his day show his time.
 *                                   Off: his times are kept for calibration only.
 *   OWN_TIMES_MOVE_PAY              off: his pay is reckoned on Handy's time, as it was before he
 *                                   could set his own, so it moves with his price and never with his
 *                                   tape (an hourly pay card or a pay tier's hourly floor would
 *                                   otherwise pay him more for saying the job takes longer, with the
 *                                   customer's price held by the band).
 *   OWN_TIMES_SIZE_DIARY_HOLD       the day his offer holds in his diary fits his own total time,
 *                                   not Handy's.
 */
export const OWN_TIMES_REPLACE_LINE_MINUTES = true;
export const OWN_TIMES_MOVE_PAY = false;
export const OWN_TIMES_SIZE_DIARY_HOLD = true;

/**
 * His time for one part, on the tape: quarter hours, from 15 minutes to the tape's end at 24 hours
 * (the Feed's `FEED_GUESS_*` in the contracts, which this package cannot import). A time the tape can
 * show is a time his offer can carry.
 */
export const OWN_PART_MINUTES_STEP = 15;
export const OWN_PART_MINUTES_MIN = 15;
export const OWN_PART_MINUTES_MAX = 24 * 60;

export type OwnTimesRefusal = 'wrong_length' | 'off_the_tape';

/**
 * Whether his times may stand: exactly one for each part of the job as sold, in the parts' order,
 * each a time the tape can show. His price is not checked against them: the band is the only rule on
 * his price, with or without times.
 */
export function checkOwnPartMinutes(
  partMinutes: readonly number[],
  parts: number,
): { ok: true } | { ok: false; reason: OwnTimesRefusal } {
  if (partMinutes.length !== parts) return { ok: false, reason: 'wrong_length' };
  const onTape = (minutes: number) =>
    Number.isInteger(minutes) &&
    minutes >= OWN_PART_MINUTES_MIN &&
    minutes <= OWN_PART_MINUTES_MAX &&
    minutes % OWN_PART_MINUTES_STEP === 0;
  return partMinutes.every(onTape) ? { ok: true } : { ok: false, reason: 'off_the_tape' };
}

/**
 * The labour price a handyman's own times suggest, and the per-minute figure it is worked from.
 *
 *   Handy's labour price  =  Handy's price  -  the materials in it
 *   pence per minute      =  Handy's labour price  /  Handy's minutes over the parts as sold
 *   suggested labour      =  his minutes over the parts  x  pence per minute, to the penny
 *
 * Handy's labour price is the same figure the band moves (`priceBand`): everything in Handy's price
 * that is not materials. So it is the price card's rate on Handy's time AFTER the minimum charge has
 * lifted it, with the job's structural costs in it, and after any discount and the rounding to whole
 * pounds. Dividing that by Handy's minutes, not quoting the card's hourly rate, is what makes a
 * handyman whose times add up to Handy's be suggested exactly Handy's labour price: a job on its
 * minimum charge suggests the minimum, and a discounted job suggests the discounted labour. Minutes
 * are the parts' own times, without the job's setup and cleanup allowance, because those are what he
 * sets on the tape. Null when Handy has no time on the job to measure from.
 *
 * The suggestion is a starting figure only: the screen rounds it to whole pounds and clamps it into
 * his band, and the offer is checked against the band as it always was.
 */
export function ownLabourPencePerMinute(handyLabourPence: number, handyMinutes: number): number | null {
  assertPence("Handy's labour", handyLabourPence);
  if (!Number.isInteger(handyMinutes) || handyMinutes < 0) throw new RangeError('minutes are a whole number');
  return handyMinutes > 0 ? handyLabourPence / handyMinutes : null;
}

/** His times' suggested labour price in pence, exactly: his total minutes at Handy's labour per minute. */
export function suggestOwnLabourPence(
  partMinutes: readonly number[],
  handyLabourPence: number,
  handyMinutes: number,
): number | null {
  if (ownLabourPencePerMinute(handyLabourPence, handyMinutes) === null) return null;
  const mine = partMinutes.reduce((sum, minutes) => sum + minutes, 0);
  return Math.round((mine * handyLabourPence) / handyMinutes);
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
