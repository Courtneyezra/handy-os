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
