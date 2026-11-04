import type { LineCategory, LineKind, PricedLine, VatRate } from '@handy-os/contracts';
import { pence, portion, ratio, sumPence } from './pence';

/**
 * VAT. Every line of a quote carries its rate from the start, whether or not the business is
 * registered yet, so registering changes what is charged and not what a line is.
 *
 * A line's amount is what the customer pays for it, VAT included; the VAT is the part of that amount
 * the rate accounts for. Three things are kept apart here because they are different numbers:
 *
 *   the VAT on the customer's paperwork   the lines' own rates (20%, 5%, 0%)
 *   the VAT the business owes HMRC        that, or under the Flat Rate Scheme a flat percentage of
 *                                         everything received, whatever the lines' rates
 *   when it is owed                       the tax point: the date each payment is received, the
 *                                         deposit first
 */

/** The rates in force today, for pricing a new line. A line records its own, so a change here rewrites nothing. */
export const TODAYS_VAT_RATE_BPS: Readonly<Record<VatRate, number>> = {
  standard: 2000,
  reduced: 500,
  zero: 0,
};

/** A line at today's rate for its VAT treatment. */
export function pricedLine(
  category: LineCategory,
  kind: LineKind,
  grossPence: number,
  vatRate: VatRate = 'standard',
): PricedLine {
  return {
    category,
    kind,
    grossPence: pence(grossPence, 'a line'),
    vatRate,
    vatRateBps: TODAYS_VAT_RATE_BPS[vatRate],
  };
}

/**
 * How the business accounts for VAT. Registration is a fact of the business record; the Flat Rate
 * Scheme is a setting of the business, with its percentage. Both are read by settings.ts, and the
 * percentage is never in code.
 */
export type VatAccounting =
  | { readonly scheme: 'not_registered' }
  | { readonly scheme: 'standard' }
  | { readonly scheme: 'flat_rate'; readonly flatRateBps: number };

export const chargesVat = (accounting: VatAccounting): boolean => accounting.scheme !== 'not_registered';

/** The VAT inside a VAT-inclusive amount: at 20%, a sixth of it. */
export function vatInGross(grossPence: number, rateBps: number): number {
  return ratio(grossPence, rateBps, 10_000 + rateBps);
}

/** The VAT charged on a line: nothing while the business is not registered, whatever the line's rate. */
export function vatOnLine(line: PricedLine, accounting: VatAccounting): number {
  return chargesVat(accounting) ? vatInGross(line.grossPence, line.vatRateBps) : 0;
}

export interface VatRateTotal {
  vatRate: VatRate;
  vatRateBps: number;
  grossPence: number;
  vatPence: number;
}

export interface LineTotals {
  grossPence: number;
  vatPence: number;
  netPence: number;
  labourGrossPence: number;
  materialsGrossPence: number;
  /** One row per rate on the lines, as a VAT invoice sets them out. */
  byRate: VatRateTotal[];
}

/** What a set of lines comes to. VAT is worked line by line, so the total is the sum of what each line shows. */
export function lineTotals(lines: readonly PricedLine[], accounting: VatAccounting): LineTotals {
  const byRate = new Map<string, VatRateTotal>();
  let vatPence = 0;
  for (const line of lines) {
    const vat = vatOnLine(line, accounting);
    vatPence += vat;
    const key = `${line.vatRate}:${line.vatRateBps}`;
    const row = byRate.get(key) ?? {
      vatRate: line.vatRate,
      vatRateBps: line.vatRateBps,
      grossPence: 0,
      vatPence: 0,
    };
    row.grossPence += line.grossPence;
    row.vatPence += vat;
    byRate.set(key, row);
  }
  const of = (kind: LineKind) => sumPence(lines.filter((l) => l.kind === kind).map((l) => l.grossPence));
  const grossPence = sumPence(lines.map((l) => l.grossPence));
  return {
    grossPence,
    vatPence,
    netPence: grossPence - vatPence,
    labourGrossPence: of('labour'),
    materialsGrossPence: of('materials'),
    byRate: [...byRate.values()],
  };
}

/**
 * The VAT inside one payment against an invoice: the invoice's VAT in proportion to what has been
 * paid. Worked on the running total, so the parts add up to the invoice's VAT to the penny however
 * the payments fall.
 */
export function vatInPayment(payment: {
  totalGrossPence: number;
  totalVatPence: number;
  paidBeforePence: number;
  amountPence: number;
}): number {
  const { totalGrossPence, totalVatPence, paidBeforePence, amountPence } = payment;
  if (pence(paidBeforePence) + pence(amountPence) > pence(totalGrossPence))
    throw new RangeError('a payment cannot take an invoice past its total');
  if (totalGrossPence === 0) return 0;
  const upTo = (paid: number) => ratio(paid, pence(totalVatPence), totalGrossPence);
  return upTo(paidBeforePence + amountPence) - upTo(paidBeforePence);
}

/**
 * What the business owes HMRC for a payment it has received. Under the Flat Rate Scheme that is the
 * flat percentage of the whole VAT-inclusive payment; the customer's paperwork still shows VAT at
 * the lines' rates, and the difference stays with the business.
 */
export function vatDueOnPayment(
  accounting: VatAccounting,
  amountPence: number,
  vatInPaymentPence: number,
): number {
  switch (accounting.scheme) {
    case 'not_registered':
      return 0;
    case 'standard':
      return pence(vatInPaymentPence);
    case 'flat_rate':
      return portion(amountPence, accounting.flatRateBps);
  }
}

/**
 * Sales retained after the business's VAT liability, for a final contribution check. These are the
 * actual discounted customer lines. Under FRS the difference between invoice VAT and the scheme
 * liability stays with the business; invoice net alone would discard that retained revenue.
 */
export function contributionSales(
  lines: readonly PricedLine[],
  accounting: VatAccounting,
  chargesPence?: readonly number[],
): { grossPence: number; invoiceVatPence: number; vatDuePence: number; netSalesPence: number } {
  const totals = lineTotals(lines, accounting);
  const charges = chargesPence ?? [totals.grossPence];
  if (charges.reduce((sum, charge) => sum + pence(charge), 0) !== totals.grossPence)
    throw new RangeError('contribution charges must reconcile to the payable lines');
  let paidBeforePence = 0;
  const vatDuePence = charges.reduce((sum, amountPence) => {
    const invoiceVat = vatInPayment({
      totalGrossPence: totals.grossPence,
      totalVatPence: totals.vatPence,
      paidBeforePence,
      amountPence,
    });
    paidBeforePence += amountPence;
    return sum + vatDueOnPayment(accounting, amountPence, invoiceVat);
  }, 0);
  return {
    grossPence: totals.grossPence,
    invoiceVatPence: totals.vatPence,
    vatDuePence,
    netSalesPence: totals.grossPence - vatDuePence,
  };
}
