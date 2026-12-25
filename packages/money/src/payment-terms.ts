import {
  DEFAULT_DEPOSIT_PERCENT,
  DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
  type FlexTier,
  type SavedCheckoutPrice,
  type PaymentOption,
  type PricedLine,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';
import { allocate, portion, sumPence, toNearestPound } from './pence';

/**
 * How a customer pays for a job: a deposit at acceptance and the balance at sign-off, or all of it
 * at acceptance for a discount. Pure rules: lines and terms in, amounts out. The terms are the
 * business's, read from its settings (`loadPaymentTerms`), and a checkout keeps the terms it was
 * opened under.
 */
export interface PaymentTerms {
  /** The share of the materials taken as deposit. */
  readonly depositMaterialsBps: number;
  /** The share of the labour taken as deposit. */
  readonly depositLabourBps: number;
  /** What paying in full at acceptance takes off the price. */
  readonly payInFullDiscountBps: number;
  /** The tier a checkout was opened at (null: none), kept with its terms so a reopened payment reads back its own price. */
  readonly tier?: FlexTier | null;
  /** What the checkout agreed beyond its lines, as charged: a reopened payment shows exactly this. */
  readonly price?: SavedCheckoutPrice;
}

export const DEPOSIT_PERCENT_SETTING = 'pricing.deposit_percent';
export const PAY_IN_FULL_DISCOUNT_SETTING = 'pricing.pay_in_full_discount_percent';

/** The terms a deposit share and a discount give: all of the materials always come with the deposit. */
export const paymentTermsOf = (depositPercent: number, payInFullDiscountPercent: number): PaymentTerms => ({
  depositMaterialsBps: 10_000,
  depositLabourBps: Math.round(depositPercent * 100),
  payInFullDiscountBps: Math.round(payInFullDiscountPercent * 100),
});

const percentWithin = (value: unknown, most: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= most ? value : fallback;

/**
 * The business's payment terms as they stand: the one source of the terms a checkout is opened under
 * and of the deposit a quote shows. A missing or unreadable row is the default.
 */
export async function loadPaymentTerms(scope: BusinessScope): Promise<PaymentTerms> {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        inArray(schema.settings.key, [DEPOSIT_PERCENT_SETTING, PAY_IN_FULL_DISCOUNT_SETTING]),
      ),
    );
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  return paymentTermsOf(
    percentWithin(stored.get(DEPOSIT_PERCENT_SETTING), 100, DEFAULT_DEPOSIT_PERCENT),
    percentWithin(stored.get(PAY_IN_FULL_DISCOUNT_SETTING), 20, DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT),
  );
}

const grossOf = (lines: readonly PricedLine[], kind: PricedLine['kind']) =>
  sumPence(lines.filter((l) => l.kind === kind).map((l) => l.grossPence));

/**
 * The deposit: the terms' share of the materials (all of them) plus their share of the labour, rounded to the pound. Never more than
 * the job comes to, which rounding could otherwise make it on a job of pennies.
 */
export function depositFor(lines: readonly PricedLine[], terms: PaymentTerms): number {
  const deposit = toNearestPound(
    portion(grossOf(lines, 'materials'), terms.depositMaterialsBps) +
      portion(grossOf(lines, 'labour'), terms.depositLabourBps),
  );
  return Math.min(deposit, sumPence(lines.map((l) => l.grossPence)));
}

/**
 * The lines as charged when the customer pays in full: the terms' discount off the price, taken from every line in
 * proportion so that each line still carries its own VAT rate on what is actually paid for it.
 */
export function payInFull(
  lines: readonly PricedLine[],
  terms: PaymentTerms,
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
  terms: PaymentTerms,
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
