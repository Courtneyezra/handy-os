/**
 * Whole pounds. Every customer-facing price is a whole number of pounds, so what is shown is what
 * the card is charged. All amounts are pence.
 */
export function roundToWholePounds(pence: number): number {
  return Math.round(pence / 100) * 100;
}

/** An amount in pence as pounds and pence, for an adjustment a person will read. */
export function formatPence(pence: number): string {
  return `\u00A3${(pence / 100).toFixed(2)}`;
}

/** The price card's step: a total just over a multiple of this comes down to just under it. */
export const PRICE_STEP_PENCE = 5_000;

/**
 * What a customer's total gives up to sit £1 under the £50 step it is at or just over: a total from
 * the step to £4 over it comes down to £1 under, so the most given up is £5. Every other total, and
 * anything under the first step, stays exact.
 */
export function priceStepDropPence(totalPence: number): number {
  if (totalPence < PRICE_STEP_PENCE) return 0;
  const over = totalPence % PRICE_STEP_PENCE;
  return over <= 400 ? over + 100 : 0;
}

/** The total as the customer is shown it: under its £50 step where `priceStepDropPence` applies. */
export const totalAfterPriceStep = (totalPence: number): number =>
  totalPence - priceStepDropPence(totalPence);
