import type { PaymentOption, PricedLine } from '@handy-os/contracts';
import { allocate, portion, sumPence, toNearestPound } from './pence';

/**
 * How a customer pays for a job: a deposit at acceptance and the balance at sign-off, or all of it
 * at acceptance for a discount. Pure rules: lines in, amounts out.
 */
export interface PaymentTerms {
  /** The share of the materials taken as deposit. */
  readonly depositMaterialsBps: number;
  /** The share of the labour taken as deposit. */
  readonly depositLabourBps: number;
  /** What paying in full at acceptance takes off the price. */
  readonly payInFullDiscountBps: number;
}

/** Today's rules: all of the materials and 30% of the labour as deposit; 3% off for paying in full. */
export const TODAYS_PAYMENT_TERMS: PaymentTerms = {
  depositMaterialsBps: 10_000,
  depositLabourBps: 3000,
  payInFullDiscountBps: 300,
};

const grossOf = (lines: readonly PricedLine[], kind: PricedLine['kind']) =>
  sumPence(lines.filter((l) => l.kind === kind).map((l) => l.grossPence));

/**
 * The deposit: all of the materials plus 30% of the labour, rounded to the pound. Never more than
 * the job comes to, which rounding could otherwise make it on a job of pennies.
 */
export function depositFor(lines: readonly PricedLine[], terms: PaymentTerms = TODAYS_PAYMENT_TERMS): number {
  const deposit = toNearestPound(
    portion(grossOf(lines, 'materials'), terms.depositMaterialsBps) +
      portion(grossOf(lines, 'labour'), terms.depositLabourBps),
  );
  return Math.min(deposit, sumPence(lines.map((l) => l.grossPence)));
}

/**
 * The lines as charged when the customer pays in full: 3% off the price, taken from every line in
 * proportion so that each line still carries its own VAT rate on what is actually paid for it.
 */
export function payInFull(
  lines: readonly PricedLine[],
  terms: PaymentTerms = TODAYS_PAYMENT_TERMS,
): { lines: PricedLine[]; discountPence: number } {
  const gross = lines.map((l) => l.grossPence);
  const discountPence = portion(sumPence(gross), terms.payInFullDiscountBps);
  const off = allocate(discountPence, gross);
  return {
    lines: lines.map((line, i) => ({ ...line, grossPence: line.grossPence - off[i]! })),
    discountPence,
  };
}

export interface PaymentPlan {
  option: PaymentOption;
  /** The lines as charged: discounted when paying in full. */
  lines: PricedLine[];
  totalGrossPence: number;
  discountPence: number;
  /** The deposit, or the whole total when paying in full. */
  dueOnAcceptancePence: number;
  /** What is left to pay at sign-off. */
  balancePence: number;
}

/** What the customer pays and when, for the option they chose. */
export function paymentPlan(
  lines: readonly PricedLine[],
  option: PaymentOption,
  terms: PaymentTerms = TODAYS_PAYMENT_TERMS,
): PaymentPlan {
  if (option === 'pay_in_full') {
    const discounted = payInFull(lines, terms);
    const totalGrossPence = sumPence(discounted.lines.map((l) => l.grossPence));
    return { option, ...discounted, totalGrossPence, dueOnAcceptancePence: totalGrossPence, balancePence: 0 };
  }
  const totalGrossPence = sumPence(lines.map((l) => l.grossPence));
  const dueOnAcceptancePence = depositFor(lines, terms);
  return {
    option,
    lines: lines.map((l) => ({ ...l })),
    totalGrossPence,
    discountPence: 0,
    dueOnAcceptancePence,
    balancePence: totalGrossPence - dueOnAcceptancePence,
  };
}
