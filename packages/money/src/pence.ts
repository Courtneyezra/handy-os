/**
 * Money is a whole number of pence, always. These are the only places an amount is divided, so they
 * are the only places a rounding rule lives: to the nearest penny, a half going up.
 */

export class NotPenceError extends TypeError {
  constructor(what: string, value: unknown) {
    super(`${what} must be a whole number of pence, zero or more, not ${JSON.stringify(value)}`);
    this.name = 'NotPenceError';
  }
}

/** Hold a value to being pence: a safe integer, zero or more. A float or a negative is refused. */
export function pence(value: number, what = 'an amount'): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new NotPenceError(what, value);
  return value;
}

/** `amount × numerator ÷ denominator`, to the nearest penny, a half going up. Exact: worked in integers. */
export function ratio(amountPence: number, numerator: number, denominator: number): number {
  pence(amountPence);
  if (!Number.isSafeInteger(numerator) || numerator < 0) throw new RangeError('a ratio is zero or more');
  if (!Number.isSafeInteger(denominator) || denominator <= 0)
    throw new RangeError('a ratio is over a whole number greater than zero');
  const d = BigInt(denominator);
  return Number((BigInt(amountPence) * BigInt(numerator) * 2n + d) / (2n * d));
}

/** A share of an amount given in basis points: `portion(8600, 3000)` is 30% of £86. */
export function portion(amountPence: number, bps: number): number {
  return ratio(amountPence, bps, 10_000);
}

/** To the nearest whole pound, 50p going up. */
export function toNearestPound(amountPence: number): number {
  return Math.floor((pence(amountPence) + 50) / 100) * 100;
}

/**
 * Split a total across weights so that the shares are whole pence and add up to the total exactly.
 * Each share is rounded down and the pennies left over go to the largest remainders, earliest first.
 */
export function allocate(totalPence: number, weights: readonly number[]): number[] {
  pence(totalPence);
  for (const w of weights) pence(w, 'a weight');
  const sum = weights.reduce((a, b) => a + BigInt(b), 0n);
  if (sum === 0n) {
    if (totalPence === 0) return weights.map(() => 0);
    throw new RangeError('nothing to split the amount across');
  }
  const total = BigInt(totalPence);
  const shares = weights.map((w) => Number((total * BigInt(w)) / sum));
  const remainders = weights.map((w, i) => ({ i, r: (total * BigInt(w)) % sum }));
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  let left = totalPence - shares.reduce((a, b) => a + b, 0);
  for (const { i } of remainders) {
    if (left === 0) break;
    shares[i]! += 1;
    left -= 1;
  }
  return shares;
}

export const sumPence = (amounts: readonly number[]): number => amounts.reduce((a, b) => a + b, 0);

/** An amount as paperwork prints it: £1,234.50. */
export function formatPounds(amountPence: number): string {
  if (!Number.isSafeInteger(amountPence)) throw new NotPenceError('an amount', amountPence);
  const sign = amountPence < 0 ? '-' : '';
  const abs = Math.abs(amountPence);
  const pounds = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}£${pounds}.${String(abs % 100).padStart(2, '0')}`;
}
