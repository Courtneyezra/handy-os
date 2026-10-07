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
import { pence, sumPence } from './pence';
import type { PaymentProvider } from './provider';
import { pricedLinesOfQuote, type QuotedLine } from './quote-lines';
import { loadVatAccounting } from './settings';
import { lineTotals, vatDueOnPayment, vatInPayment } from './vat';

const { events, invoices, jobs, payments } = schema;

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

export interface ExtendInvoice {
  jobId: string;
  /** The accepted quote, every line: labour, materials and the adjustment that makes the total. */
  lines: readonly QuotedLine[];
  /** What that quote comes to. The lines have to add up to it. */
  totalPence: number;
  by: Actor;
  /** The extra work being accepted. The same one twice changes the invoice once. */
  extraWorkId: string;
  /**
   * The provider that was asked for the balance, when one already was. Needed only then, so the
   * pay link can follow the new outstanding amount.
   */
  provider?: PaymentProvider | null;
}

export interface ExtendedInvoice {
  invoiceId: string;
  totalGrossPence: number;
  vatPence: number;
  outstandingPence: number;
  balancePayUrl: string | null;
  /** False when this extra work was already on the invoice. */
  extended: boolean;
}

const noBalanceRequest = {
  balanceProvider: null,
  balanceProviderReference: null,
  balancePayUrl: null,
};

/**
 * Point an open balance request at the new outstanding amount. A payment the provider has already
 * taken stays recorded; only the remainder is asked for. Nothing is asked when no balance was
 * requested yet, because that request is made when the job is finished.
 */
async function balanceRequestFor(
  scope: BusinessScope,
  invoice: {
    id: string;
    jobId: string;
    balanceProvider: string | null;
    balanceProviderReference: string | null;
    balancePayUrl: string | null;
  },
  outstandingPence: number,
  extraWorkId: string,
  provider: PaymentProvider | null | undefined,
): Promise<{
  balanceProvider: string | null;
  balanceProviderReference: string | null;
  balancePayUrl: string | null;
}> {
  if (!invoice.balanceProviderReference) return { ...noBalanceRequest };
  if (!provider) {
    throw new MoneyRuleError(
      'the balance was already requested, so the provider is needed to ask for the new amount',
    );
  }
  if (invoice.balanceProvider !== provider.name) {
    throw new MoneyRuleError(`invoice ${invoice.id} asked ${invoice.balanceProvider} for the balance`);
  }
  const current = await provider.getPayment(invoice.balanceProviderReference);
  if (!current) {
    throw new MoneyRuleError(`invoice ${invoice.id} names a balance payment the provider does not have`);
  }
  const keep = {
    balanceProvider: invoice.balanceProvider,
    balanceProviderReference: invoice.balanceProviderReference,
    balancePayUrl: invoice.balancePayUrl,
  };
  const ask = async () => {
    if (outstandingPence <= 0) return { ...noBalanceRequest };
    const payment = await provider.requestPayment({
      idempotencyKey: `balance:${invoice.id}:${extraWorkId}`,
      amountPence: outstandingPence,
      currency: 'GBP',
      invoiceId: invoice.id,
      jobId: invoice.jobId,
    });
    return {
      balanceProvider: provider.name,
      balanceProviderReference: payment.reference,
      balancePayUrl: payment.payUrl,
    };
  };

  if (current.status === 'pending') {
    if (outstandingPence > 0 && current.amountPence === outstandingPence) return keep;
    await provider.cancelPayment(current.reference);
    return ask();
  }
  if (current.status === 'succeeded') {
    const [recorded] = await scope.tx
      .select({ id: payments.id })
      .from(payments)
      .where(
        and(
          eq(payments.businessId, scope.businessId),
          eq(payments.provider, provider.name),
          eq(payments.providerReference, current.reference),
        ),
      );
    if (!recorded) {
      throw new MoneyRuleError(
        `invoice ${invoice.id} has a balance the provider took that is not on the invoice yet`,
      );
    }
    if (outstandingPence === 0) return keep;
    return ask();
  }
  return ask();
}

/**
 * The customer accepted extra work, so the job's invoice becomes the accepted quote: every line,
 * VAT on each one. The balance is that total less what they have already paid, which is the balance
 * their page shows. A line he re-timed is in the new total, and a pay-in-full discount no longer
 * reduces what is still owed. When the provider was already asked for the balance, that request
 * follows the new outstanding amount and the pay link is the new one.
 *
 * His pay is still his share of the labour net of VAT, and is written when the job is signed off.
 * A job with no invoice yet is left alone: the invoice is issued when the deposit is paid.
 * The same extra work twice changes nothing.
 */
export async function extendInvoice(
  scope: BusinessScope,
  input: ExtendInvoice,
): Promise<ExtendedInvoice | null> {
  if (!isUuid(input.jobId)) throw new NotFoundError('job', String(input.jobId));
  if (!isUuid(input.extraWorkId)) throw new MoneyRuleError('accepted extra work is named by its id');

  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, scope.businessId),
        eq(invoices.jobId, input.jobId),
        ne(invoices.status, 'void'),
      ),
    )
    .for('update');
  if (!invoice) return null;

  const key = `invoice.extended:${input.extraWorkId}`;
  const [already] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)));
  const paidPence = await paidSoFar(scope, invoice.id);
  if (already) {
    return {
      invoiceId: invoice.id,
      totalGrossPence: invoice.totalGrossPence,
      vatPence: invoice.vatPence,
      outstandingPence: invoice.totalGrossPence - paidPence,
      balancePayUrl: invoice.balancePayUrl,
      extended: false,
    };
  }

  const priced = pricedLinesOfQuote(input.lines);
  if (priced.length === 0) {
    throw new InvalidLinesError('accepted extra work needs lines to charge, each with its VAT rate');
  }
  const newTotal = sumPence(priced.map((line) => line.grossPence));
  if (newTotal !== pence(input.totalPence, 'the accepted total')) {
    throw new MoneyRuleError('the accepted lines do not add up to the accepted total');
  }
  if (newTotal < paidPence) {
    throw new MoneyRuleError(
      'accepted work cannot take the invoice below what the customer has already paid',
    );
  }
  const outstandingPence = newTotal - paidPence;
  const vatPence = lineTotals(priced, await loadVatAccounting(scope)).vatPence;
  const cisInScope = jobWithinCis(priced);
  const dueOnAcceptancePence = Math.min(invoice.dueOnAcceptancePence, newTotal);
  const status = outstandingPence > 0 && invoice.status === 'paid' ? 'open' : invoice.status;
  // Ask the provider before the row changes. A rolled-back attempt retries this same extra work:
  // cancelling an already-cancelled payment is harmless, and the same request key returns the same payment.
  const balance = await balanceRequestFor(
    scope,
    invoice,
    outstandingPence,
    input.extraWorkId,
    input.provider,
  );

  await scope.tx
    .update(invoices)
    .set({
      lines: priced,
      totalGrossPence: newTotal,
      vatPence,
      cisInScope,
      dueOnAcceptancePence,
      status,
      ...balance,
    })
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  await appendEvent(scope, {
    type: 'invoice.extended',
    actor: input.by,
    subjectId: invoice.id,
    payload: {
      jobId: input.jobId,
      totalGrossPence: newTotal,
      vatPence,
      balancePence: outstandingPence,
      cisInScope,
    },
    idempotencyKey: key,
    jobId: input.jobId,
    partyId: invoice.customerPartyId,
  });
  return {
    invoiceId: invoice.id,
    totalGrossPence: newTotal,
    vatPence,
    outstandingPence,
    balancePayUrl: balance.balancePayUrl,
    extended: true,
  };
}
