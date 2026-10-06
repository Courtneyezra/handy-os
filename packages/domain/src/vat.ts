/**
 * VAT on a quote line. A rate is basis points: 2000 is 20%, 0 is a line that carries none (a
 * business that is not registered charges none).
 *
 * A price quoted to a householder is the price they pay, so the VAT is inside it. Who accounts for
 * it and how (the working assumption of 6 Oct 2026 is that Handy sells the job as principal, on the
 * Flat Rate Scheme as a bridge) is the money package's to decide when it is built; until then each
 * quote line records the rate it was priced under, and this is the arithmetic for reading it.
 */
export const VAT_STANDARD_RATE_BPS = 2000;

/** The VAT contained in an amount that includes it. */
export function vatWithin(grossPence: number, rateBps: number): number {
  if (!(rateBps > 0) || !(grossPence > 0)) return 0;
  return Math.round((grossPence * rateBps) / (10_000 + rateBps));
}
