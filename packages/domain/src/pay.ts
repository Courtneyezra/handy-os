/**
 * What the handyman is paid for a quote, as a figure he may see.
 *
 * His share of the labour, in whole pounds, plus what he paid for a material he bought and
 * receipted. The customer's price, the margin and the VAT are not in this figure. The share is a
 * setting until the pay tiers exist; the default is the middle of the old revenue-share band.
 */
import { roundToWholePounds } from './money';

export function handymanPayPence(input: {
  /** Labour on the lines, before the batch discount. */
  labourPence: number;
  /** His share of that labour, as a whole percentage. */
  sharePercent: number;
  /** What the receipt materials cost him, with no margin added. */
  receiptCostPence: number;
}): number {
  const { labourPence, sharePercent, receiptCostPence } = input;
  if (!Number.isInteger(sharePercent) || sharePercent < 0 || sharePercent > 100) {
    throw new RangeError('the handyman labour share must be a whole percentage from 0 to 100');
  }
  if (
    !Number.isInteger(labourPence) ||
    labourPence < 0 ||
    !Number.isInteger(receiptCostPence) ||
    receiptCostPence < 0
  ) {
    throw new RangeError('pay is a whole number of pence, and never negative');
  }
  return roundToWholePounds((labourPence * sharePercent) / 100) + receiptCostPence;
}
