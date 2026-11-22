/**
 * Fast-track (the founder's decision of 22 Nov 2026): Handy's instant price is a paid convenience,
 * book now with no waiting, at Handy's price plus a premium. Customers who wait get the handymen's
 * own prices, which sit round Handy's base price.
 *
 * The premium is one rule, the same for every customer: its basis points of the base price, in whole
 * pounds. It reads nothing about the customer: only the base price.
 */

/** The most a premium may be: half the base price. */
export const FAST_TRACK_MAX_PREMIUM_BPS = 5000;

/** The premium on a base price, VAT inclusive like the base: its share in basis points, to the nearest pound. */
export function fastTrackPremiumPence(basePence: number, premiumBps: number): number {
  if (!Number.isInteger(basePence) || basePence < 0)
    throw new RangeError('the base price is a whole number of pence');
  if (!Number.isInteger(premiumBps) || premiumBps < 0 || premiumBps > FAST_TRACK_MAX_PREMIUM_BPS)
    throw new RangeError(`the premium is whole basis points from 0 to ${FAST_TRACK_MAX_PREMIUM_BPS}`);
  return Math.round((basePence * premiumBps) / 1_000_000) * 100;
}
