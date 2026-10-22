/**
 * What the handyman is paid for a quote, as a figure he may see.
 *
 * His share of the labour net of VAT, in whole pounds, plus what he paid for a material he bought
 * and receipted. The VAT is Handy's as the seller, so it is taken out before the share. The
 * customer's price, the margin and the VAT are not in this figure. The share is a setting until the
 * pay tiers exist; the default is the middle of the old revenue-share band.
 */
import { roundToWholePounds } from './money';

export function handymanPayPence(input: {
  /** Labour on the lines, before the batch discount, with the VAT inside it. */
  labourPence: number;
  /** The VAT inside that labour. */
  vatPence: number;
  /** His share of that labour, as a whole percentage. */
  sharePercent: number;
  /** What the receipt materials cost him, with no margin added. */
  receiptCostPence: number;
}): number {
  const { labourPence, vatPence, sharePercent, receiptCostPence } = input;
  if (!Number.isInteger(sharePercent) || sharePercent < 0 || sharePercent > 100) {
    throw new RangeError('the handyman labour share must be a whole percentage from 0 to 100');
  }
  if (
    !Number.isInteger(labourPence) ||
    labourPence < 0 ||
    !Number.isInteger(vatPence) ||
    vatPence < 0 ||
    vatPence > labourPence ||
    !Number.isInteger(receiptCostPence) ||
    receiptCostPence < 0
  ) {
    throw new RangeError('pay is a whole number of pence, and never negative');
  }
  return roundToWholePounds(((labourPence - vatPence) * sharePercent) / 100) + receiptCostPence;
}

/**
 * What the handyman is paid for a welcome gift: his share of its labour net of VAT, as for any line,
 * at the share of his normal rate the business pays for gifts (all of it unless the business has
 * set less), in whole pounds. The customer pays nothing for it; the business funds it.
 */
export function welcomeGiftPayPence(input: {
  /** The gift's list price, with the VAT inside it. */
  listPricePence: number;
  vatPence: number;
  /** His share of labour, as a whole percentage. */
  sharePercent: number;
  /** The share of that normal rate paid for a gift, in basis points. */
  payBps: number;
}): number {
  const { listPricePence, vatPence, sharePercent, payBps } = input;
  if (!Number.isInteger(payBps) || payBps < 0 || payBps > 10_000)
    throw new RangeError('the gift pay share is whole basis points from 0 to 10,000');
  const normal = handymanPayPence({
    labourPence: listPricePence,
    vatPence,
    sharePercent,
    receiptCostPence: 0,
  });
  return roundToWholePounds((normal * payBps) / 10_000);
}
