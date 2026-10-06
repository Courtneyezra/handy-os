/**
 * The balance invoice: a view of the one invoice, not a second row. What the customer still owes,
 * with the VAT on each line and the VAT inside the balance itself.
 */
import type { LineKind, PricedLine, VatRate } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, ne, sql } from 'drizzle-orm';
import { NotFoundError } from './errors';
import { loadVatAccounting } from './settings';
import { lineTotals, vatInPayment, vatOnLine, type VatAccounting } from './vat';

const { invoices, payments } = schema;

export interface BalanceLine {
  category: PricedLine['category'];
  kind: LineKind;
  /** What the customer pays for the line, VAT included. */
  grossPence: number;
  netPence: number;
  vatPence: number;
  vatRate: VatRate;
  vatRateBps: number;
}

export interface BalanceRate {
  vatRate: VatRate;
  vatRateBps: number;
  grossPence: number;
  netPence: number;
  vatPence: number;
}

/** The balance invoice, read from the invoice and the payments posted against it. */
export interface BalanceInvoiceView {
  invoiceId: string;
  jobId: string;
  customerPartyId: string;
  number: number;
  status: 'open' | 'paid' | 'void';
  lines: BalanceLine[];
  /** One row per VAT rate, as the invoice sets them out. */
  byRate: BalanceRate[];
  totalGrossPence: number;
  totalNetPence: number;
  totalVatPence: number;
  /** What has been received, the deposit first. */
  paidPence: number;
  /** The deposit the terms asked for, or the whole price when they paid in full. */
  dueOnAcceptancePence: number;
  /** Still to collect. This is what a balance payment asks for. */
  balancePence: number;
  /** The VAT inside that balance, in proportion, so the parts add up to the invoice's VAT. */
  balanceVatPence: number;
  cisInScope: boolean;
  /** When the balance was presented. Null until the work is finished. */
  presentedAt: Date | null;
  /** The UK date the balance falls due. Null until it is presented. */
  dueOn: string | null;
  payUrl: string | null;
}

const paidSoFar = async (scope: BusinessScope, invoiceId: string): Promise<number> => {
  const [row] = await scope.tx
    .select({ paid: sql<string>`coalesce(sum(${payments.amountPence}), 0)` })
    .from(payments)
    .where(and(eq(payments.businessId, scope.businessId), eq(payments.invoiceId, invoiceId)));
  return Number(row?.paid ?? 0);
};

const itemise = (lines: readonly PricedLine[], accounting: VatAccounting): BalanceLine[] =>
  lines.map((line) => {
    const vatPence = vatOnLine(line, accounting);
    return {
      category: line.category,
      kind: line.kind,
      grossPence: line.grossPence,
      netPence: line.grossPence - vatPence,
      vatPence,
      vatRate: line.vatRate,
      vatRateBps: line.vatRateBps,
    };
  });

/** The balance invoice for a job's live invoice. */
export async function balanceInvoice(scope: BusinessScope, invoiceId: string): Promise<BalanceInvoiceView> {
  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoiceId)));
  if (!invoice) throw new NotFoundError('invoice', invoiceId);
  const accounting = await loadVatAccounting(scope);
  const totals = lineTotals(invoice.lines, accounting);
  const paidPence = await paidSoFar(scope, invoice.id);
  const balancePence = invoice.totalGrossPence - paidPence;
  return {
    invoiceId: invoice.id,
    jobId: invoice.jobId,
    customerPartyId: invoice.customerPartyId,
    number: invoice.number,
    status: invoice.status,
    lines: itemise(invoice.lines, accounting),
    byRate: totals.byRate.map((row) => ({ ...row, netPence: row.grossPence - row.vatPence })),
    totalGrossPence: invoice.totalGrossPence,
    totalNetPence: totals.netPence,
    totalVatPence: totals.vatPence,
    paidPence,
    dueOnAcceptancePence: invoice.dueOnAcceptancePence,
    balancePence,
    balanceVatPence:
      balancePence === 0
        ? 0
        : vatInPayment({
            totalGrossPence: invoice.totalGrossPence,
            totalVatPence: invoice.vatPence,
            paidBeforePence: paidPence,
            amountPence: balancePence,
          }),
    cisInScope: invoice.cisInScope,
    presentedAt: invoice.balancePresentedAt,
    dueOn: invoice.balanceDueOn,
    payUrl: invoice.balancePayUrl,
  };
}

/** The job's live invoice, if it has one. */
export async function liveInvoiceId(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [invoice] = await scope.tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    );
  return invoice?.id ?? null;
}
