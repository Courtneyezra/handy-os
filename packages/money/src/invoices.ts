import { randomUUID } from 'node:crypto';
import {
  PAYMENT_OPTIONS,
  PricedLine,
  isUuid,
  type Actor,
  type PaymentKind,
  type PaymentOption,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, ne, sql } from 'drizzle-orm';
import { jobWithinCis } from './cis';
import { ukDate } from './dates';
import {
  InvalidLinesError,
  InvoiceExistsError,
  InvoiceNotOpenError,
  MoneyRuleError,
  NotFoundError,
  OverpaymentError,
  PaymentMismatchError,
} from './errors';
import { credit, debit, postEntry } from './ledger';
import { paymentPlan, TODAYS_PAYMENT_TERMS, type PaymentTerms } from './payment-terms';
import { pence } from './pence';
import { loadVatAccounting } from './settings';
import { lineTotals, vatDueOnPayment, vatInPayment } from './vat';

const { invoices, jobs, payments } = schema;

export interface IssueInvoice {
  jobId: string;
  /** The lines of the quote the customer accepted, each with its VAT rate. Money prices nothing itself. */
  lines: readonly PricedLine[];
  paymentOption: PaymentOption;
  issuedAt?: Date;
  by: Actor;
  terms?: PaymentTerms;
}

export interface IssuedInvoice {
  invoiceId: string;
  number: number;
  /** The lines as charged: discounted when the customer pays in full. */
  lines: PricedLine[];
  totalGrossPence: number;
  vatPence: number;
  discountPence: number;
  dueOnAcceptancePence: number;
  balancePence: number;
  cisInScope: boolean;
}

/**
 * Issue the invoice for a job from the lines of its accepted quote: what the customer owes, how they
 * chose to pay it, the VAT inside it, and whether the job is within the Construction Industry Scheme.
 * The business is the seller, so the invoice is its own.
 */
export async function issueInvoice(scope: BusinessScope, input: IssueInvoice): Promise<IssuedInvoice> {
  const parsed = PricedLine.array().min(1).safeParse(input.lines);
  if (!parsed.success) {
    const where = parsed.error.issues.map((i) => `${i.path.join('.') || 'lines'}: ${i.message}`).join('; ');
    throw new InvalidLinesError(`an invoice needs priced lines, each with its VAT rate (${where})`);
  }
  if (!(PAYMENT_OPTIONS as readonly string[]).includes(input.paymentOption))
    throw new InvalidLinesError(`${JSON.stringify(input.paymentOption)} is not a way to pay`);
  if (!isUuid(input.jobId)) throw new NotFoundError('job', String(input.jobId));

  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('update');
  if (!job) throw new NotFoundError('job', input.jobId);
  const [live] = await scope.tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, scope.businessId),
        eq(invoices.jobId, input.jobId),
        ne(invoices.status, 'void'),
      ),
    );
  if (live) throw new InvoiceExistsError(input.jobId);

  const plan = paymentPlan(parsed.data, input.paymentOption, input.terms ?? TODAYS_PAYMENT_TERMS);
  const totals = lineTotals(plan.lines, await loadVatAccounting(scope));
  const cisInScope = jobWithinCis(plan.lines);
  const [last] = await scope.tx
    .select({ number: sql<number>`coalesce(max(${invoices.number}), 0)::int` })
    .from(invoices)
    .where(eq(invoices.businessId, scope.businessId));
  const number = (last?.number ?? 0) + 1;

  const invoiceId = randomUUID();
  await scope.tx.insert(invoices).values({
    id: invoiceId,
    businessId: scope.businessId,
    jobId: input.jobId,
    customerPartyId: job.customerPartyId,
    number,
    lines: plan.lines,
    paymentOption: plan.option,
    totalGrossPence: plan.totalGrossPence,
    vatPence: totals.vatPence,
    discountPence: plan.discountPence,
    dueOnAcceptancePence: plan.dueOnAcceptancePence,
    cisInScope,
    ...(input.issuedAt ? { issuedAt: input.issuedAt } : {}),
  });
  await appendEvent(scope, {
    type: 'invoice.issued',
    actor: input.by,
    subjectId: invoiceId,
    payload: {
      jobId: input.jobId,
      paymentOption: plan.option,
      totalGrossPence: plan.totalGrossPence,
      vatPence: totals.vatPence,
      dueOnAcceptancePence: plan.dueOnAcceptancePence,
      cisInScope,
    },
    idempotencyKey: `invoice.issued:${invoiceId}`,
    jobId: input.jobId,
    partyId: job.customerPartyId,
    ...(input.issuedAt ? { occurredAt: input.issuedAt } : {}),
  });
  return {
    invoiceId,
    number,
    lines: plan.lines,
    totalGrossPence: plan.totalGrossPence,
    vatPence: totals.vatPence,
    discountPence: plan.discountPence,
    dueOnAcceptancePence: plan.dueOnAcceptancePence,
    balancePence: plan.balancePence,
    cisInScope,
  };
}

export interface InvoiceBalance {
  totalGrossPence: number;
  paidPence: number;
  outstandingPence: number;
}

const paidSoFar = async (scope: BusinessScope, invoiceId: string): Promise<number> => {
  const [row] = await scope.tx
    .select({ paid: sql<string>`coalesce(sum(${payments.amountPence}), 0)` })
    .from(payments)
    .where(and(eq(payments.businessId, scope.businessId), eq(payments.invoiceId, invoiceId)));
  return Number(row?.paid ?? 0);
};

/** What an invoice comes to, what has been paid against it, and what is left. */
export async function invoiceBalance(scope: BusinessScope, invoiceId: string): Promise<InvoiceBalance> {
  const [invoice] = await scope.tx
    .select({ totalGrossPence: invoices.totalGrossPence })
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoiceId)));
  if (!invoice) throw new NotFoundError('invoice', invoiceId);
  const paidPence = await paidSoFar(scope, invoiceId);
  return {
    totalGrossPence: invoice.totalGrossPence,
    paidPence,
    outstandingPence: invoice.totalGrossPence - paidPence,
  };
}

export interface CustomerPayment {
  invoiceId: string;
  amountPence: number;
  /** The payment provider that took it, and its own reference for the payment. */
  provider: string;
  providerReference: string;
  receivedAt: Date;
  by: Actor;
}

export interface RecordedPayment {
  paymentId: string;
  kind: PaymentKind;
  /** The UK date the money was received: the tax point for the VAT in it. */
  taxPoint: string;
  /** The VAT inside the payment at the invoice's rates. */
  vatPence: number;
  /** What the business owes HMRC for it under its scheme. */
  vatDuePence: number;
  /** False when this payment was already on record and nothing was written. */
  recorded: boolean;
  invoicePaid: boolean;
}

/**
 * Record money received from a customer. The receipt is the tax point: the VAT in the payment falls
 * due on the date it arrives, the deposit first and the balance when that is paid. The sale is taken
 * to income at the same moment, less what is owed to HMRC under the business's VAT scheme.
 *
 * A provider tells of one payment more than once; the second telling changes nothing.
 */
export async function recordCustomerPayment(
  scope: BusinessScope,
  input: CustomerPayment,
): Promise<RecordedPayment> {
  const amountPence = pence(input.amountPence, 'a payment');
  if (amountPence === 0) throw new MoneyRuleError('a payment is more than nothing');
  if (!input.provider.trim() || !input.providerReference.trim())
    throw new MoneyRuleError("a payment is recorded under its provider and the provider's own reference");

  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, input.invoiceId)))
    .for('update');
  if (!invoice) throw new NotFoundError('invoice', input.invoiceId);

  const [seen] = await scope.tx
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.businessId, scope.businessId),
        eq(payments.provider, input.provider),
        eq(payments.providerReference, input.providerReference),
      ),
    );
  if (seen) {
    if (seen.invoiceId !== invoice.id || seen.amountPence !== amountPence)
      throw new PaymentMismatchError(input.provider, input.providerReference);
    return {
      paymentId: seen.id,
      kind: seen.kind,
      taxPoint: seen.taxPoint,
      vatPence: seen.vatPence,
      vatDuePence: seen.vatDuePence,
      recorded: false,
      invoicePaid: invoice.status === 'paid',
    };
  }

  if (invoice.status !== 'open') throw new InvoiceNotOpenError(invoice.id, invoice.status);
  const paidBeforePence = await paidSoFar(scope, invoice.id);
  const outstandingPence = invoice.totalGrossPence - paidBeforePence;
  if (amountPence > outstandingPence) throw new OverpaymentError(amountPence, outstandingPence);

  const accounting = await loadVatAccounting(scope);
  const vatPence = vatInPayment({
    totalGrossPence: invoice.totalGrossPence,
    totalVatPence: invoice.vatPence,
    paidBeforePence,
    amountPence,
  });
  const vatDuePence = vatDueOnPayment(accounting, amountPence, vatPence);
  const taxPoint = ukDate(input.receivedAt);
  const invoicePaid = amountPence === outstandingPence;
  const kind: PaymentKind = paidBeforePence > 0 ? 'balance' : invoicePaid ? 'full' : 'deposit';

  const { entryId } = await postEntry(scope, {
    kind: 'customer_payment',
    jobId: invoice.jobId,
    occurredAt: input.receivedAt,
    taxPoint,
    postings: [
      debit('provider_clearing', amountPence),
      credit('vat_control', vatDuePence),
      credit('sales', amountPence - vatDuePence),
    ],
    by: input.by,
    idempotencyKey: `customer_payment:${input.provider}:${input.providerReference}`,
  });

  const paymentId = randomUUID();
  await scope.tx.insert(payments).values({
    id: paymentId,
    businessId: scope.businessId,
    invoiceId: invoice.id,
    jobId: invoice.jobId,
    kind,
    amountPence,
    taxPoint,
    vatPence,
    vatDuePence,
    vatScheme: accounting.scheme,
    provider: input.provider,
    providerReference: input.providerReference,
    ledgerEntryId: entryId,
    receivedAt: input.receivedAt,
  });
  await appendEvent(scope, {
    type: 'payment.received',
    actor: input.by,
    subjectId: paymentId,
    payload: { invoiceId: invoice.id, kind, amountPence, taxPoint, vatDuePence },
    idempotencyKey: `payment.received:${input.provider}:${input.providerReference}`,
    occurredAt: input.receivedAt,
    jobId: invoice.jobId,
    partyId: invoice.customerPartyId,
  });

  if (invoicePaid) {
    await scope.tx
      .update(invoices)
      .set({ status: 'paid' })
      .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
    await appendEvent(scope, {
      type: 'invoice.paid',
      actor: input.by,
      subjectId: invoice.id,
      payload: {},
      idempotencyKey: `invoice.paid:${invoice.id}`,
      occurredAt: input.receivedAt,
      jobId: invoice.jobId,
      partyId: invoice.customerPartyId,
    });
  }
  return { paymentId, kind, taxPoint, vatPence, vatDuePence, recorded: true, invoicePaid };
}
