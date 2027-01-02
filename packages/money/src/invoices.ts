import { jobPostcodeOf } from '@handy-os/desk';
import { randomUUID } from 'node:crypto';
import {
  DATE_CHANGE_FEE_PENCE,
  LINE_CATEGORIES,
  PAYMENT_OPTIONS,
  EVENT_REGISTRY,
  PricedLine,
  isUuid,
  type Actor,
  type LineCategory,
  type LineKind,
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
  ServiceAddressRequiredError,
  OverpaymentError,
  PaymentMismatchError,
  TotalBelowPaidError,
} from './errors';
import { accountBalance, credit, debit, postEntry } from './ledger';
import { loadPaymentTerms, paymentPlan, type PaymentTerms } from './payment-terms';
import { pence, sumPence } from './pence';
import { keyedLinesOfQuote, pricedLinesOfQuote, type KeyedPricedLine, type QuotedLine } from './quote-lines';
import { loadVatAccounting } from './settings';
import { lineTotals, vatDueOnPayment, vatInPayment, pricedLine } from './vat';

const { events, invoices, jobs, payments } = schema;

export interface IssueInvoice {
  jobId: string;
  /** The lines of the quote the customer accepted, each with its VAT rate. Money prices nothing itself. */
  lines: readonly PricedLine[];
  paymentOption: PaymentOption;
  issuedAt?: Date;
  by: Actor;
  /** The terms the customer accepted under (a checkout's own); the business's as they stand when absent. */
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
  if (!(await jobPostcodeOf(scope, input.jobId)))
    throw new ServiceAddressRequiredError(input.jobId, 'postcode');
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

  const plan = paymentPlan(parsed.data, input.paymentOption, input.terms ?? (await loadPaymentTerms(scope)));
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

  // A cutover job already has its unpaid balance on accounts receivable, recognised against equity.
  // Collecting it clears that balance, and the VAT in the receipt moves from equity to what is owed
  // to HMRC. Sales stay untouched: the opening entry already recognised the amount. A job with no
  // opening balance is recognised as a sale when the money arrives, as before.
  const receivable = await accountBalance(scope, 'accounts_receivable', { jobId: invoice.jobId });
  if (receivable > 0 && receivable < amountPence)
    throw new MoneyRuleError('the opening balance does not cover this payment');
  const { entryId } = await postEntry(scope, {
    kind: 'customer_payment',
    jobId: invoice.jobId,
    occurredAt: input.receivedAt,
    taxPoint,
    postings:
      receivable > 0
        ? [
            debit('provider_clearing', amountPence),
            credit('accounts_receivable', amountPence),
            debit('owner_equity', vatDuePence),
            credit('vat_control', vatDuePence),
          ]
        : [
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
      idempotencyKey: `invoice.paid:${invoice.id}:${input.provider}:${input.providerReference}`,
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

/**
 * The customer accepted extra work, so the job's invoice becomes the accepted quote: every line,
 * VAT on each one. The balance is that total less what they have already paid, which is the balance
 * their page shows. A line he re-timed is in the new total, and a pay-in-full discount no longer
 * reduces what is still owed. The invoice keeps its fees and the lines staff added outside the quote,
 * and a line staff took off stays off (`chargedAgainstInvoice`). The balance is asked of the provider
 * when the job is finished.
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

  const { quoted, charged } = await quoteAsCharged(scope, input.jobId, input.lines);
  if (charged.length === 0) {
    throw new InvalidLinesError('accepted extra work needs lines to charge, each with its VAT rate');
  }
  const quotedTotal = sumPence(quoted.map((line) => line.grossPence));
  if (quotedTotal !== pence(input.totalPence, 'the accepted total')) {
    throw new MoneyRuleError('the accepted lines do not add up to the accepted total');
  }
  const priced = chargedAgainstInvoice(charged, invoice.lines, await linesTakenOffByHand(scope, invoice.id));
  if (priced.every(keptBeyondQuote)) {
    throw new InvalidLinesError('accepted extra work leaves no line of the quote to charge');
  }
  const newTotal = sumPence(priced.map((line) => line.grossPence));
  if (newTotal < paidPence) {
    throw new TotalBelowPaidError(invoice.id, newTotal, paidPence);
  }
  const outstandingPence = newTotal - paidPence;
  const vatPence = lineTotals(priced, await loadVatAccounting(scope)).vatPence;
  const cisInScope = jobWithinCis(priced);
  const dueOnAcceptancePence = Math.min(invoice.dueOnAcceptancePence, newTotal);
  const status = outstandingPence > 0 && invoice.status === 'paid' ? 'open' : invoice.status;
  await scope.tx
    .update(invoices)
    .set({
      lines: priced,
      totalGrossPence: newTotal,
      vatPence,
      cisInScope,
      dueOnAcceptancePence,
      status,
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
    balancePayUrl: invoice.balancePayUrl,
    extended: true,
  };
}

export interface AddInvoiceLines {
  jobId: string;
  /** What the customer added since they paid, as the price writer priced it. */
  lines: readonly QuotedLine[];
  by: Actor;
  /** Names this addition: the same key twice changes the invoice once. */
  additionKey: string;
}

/**
 * The customer added to the job after paying (a service option picked on the booked page): its lines
 * join the invoice and the balance grows by their price. What was charged for the work, at its tier,
 * and what is paid stay as they are; nothing is charged now, the balance is asked for when the job
 * is finished. The same addition twice changes nothing; a job with no invoice yet is left alone.
 */
export async function addInvoiceLines(
  scope: BusinessScope,
  input: AddInvoiceLines,
): Promise<ExtendedInvoice | null> {
  if (!isUuid(input.jobId)) throw new NotFoundError('job', String(input.jobId));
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
  const key = `invoice.extended:${input.additionKey}`;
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
  const added = pricedLinesOfQuote(input.lines);
  if (added.length === 0)
    throw new InvalidLinesError('an addition needs lines to charge, each with its VAT rate');
  const lines = [...invoice.lines, ...added];
  const newTotal = sumPence(lines.map((line) => line.grossPence));
  const outstandingPence = newTotal - paidPence;
  const vatPence = lineTotals(lines, await loadVatAccounting(scope)).vatPence;
  const cisInScope = jobWithinCis(lines);
  const status = outstandingPence > 0 && invoice.status === 'paid' ? 'open' : invoice.status;
  await scope.tx
    .update(invoices)
    .set({ lines, totalGrossPence: newTotal, vatPence, cisInScope, status })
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
    balancePayUrl: invoice.balancePayUrl,
    extended: true,
  };
}

export interface RemoveInvoiceLine {
  jobId: string;
  /** The line's place in the invoice's lines, from 0. */
  index: number;
  /** What that line charges. A different figure is refused, so a line that moved is never taken off. */
  grossPence: number;
  /**
   * The lines of the quote the invoice was priced from, the job's accepted version, with their keys;
   * empty when the job has none. The line taken off is found among them (`quoteLineTakenOff`).
   */
  quote: readonly QuotedLine[];
  by: Actor;
  at: Date;
}

export interface RemovedInvoiceLine {
  invoiceId: string;
  removed: PricedLine;
  /** The quote's line it charged for, which accepted extra work leaves off; null when none did. */
  quoteLine: KeyedPricedLine | null;
  totalGrossPence: number;
  vatPence: number;
  outstandingPence: number;
}

/**
 * A person takes one line off a job's invoice before its balance is presented: work that was sold and
 * not done. The total, the VAT and the scheme flag are worked again from the lines left, and the
 * deposit the terms asked for is never more than the new total. What the customer paid stays; a total
 * below it is refused, and one equal to it marks the invoice paid. Nothing is posted: an invoice
 * reaches the ledger only as its payments do. Once the balance is presented the customer holds a pay
 * link for the old amount, so it is refused, and so is taking off the last line. The quote's line it
 * charged for is recorded with it, so extra work accepted later leaves that line off.
 */
export async function removeInvoiceLine(
  scope: BusinessScope,
  input: RemoveInvoiceLine,
): Promise<RemovedInvoiceLine> {
  if (!isUuid(input.jobId)) throw new NotFoundError('job', String(input.jobId));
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
  if (!invoice) throw new NotFoundError('invoice for job', input.jobId);
  if (invoice.balancePresentedAt)
    throw new MoneyRuleError('the balance is presented already, with a pay link for the whole of it');
  const removed = invoice.lines[input.index];
  if (!Number.isSafeInteger(input.index) || !removed)
    throw new MoneyRuleError(
      `the invoice has ${invoice.lines.length} lines; there is no line ${input.index + 1}`,
    );
  if (removed.grossPence !== input.grossPence)
    throw new MoneyRuleError(
      `line ${input.index + 1} charges ${removed.grossPence} pence, not ${input.grossPence}`,
    );
  const lines = invoice.lines.filter((_, i) => i !== input.index);
  if (!lines.length) throw new InvalidLinesError('an invoice keeps at least one line');
  // The same removal from the same lines is the same change; a different one has another key.
  const change = `${invoice.id}:${invoice.lines.length}:${input.index}:${removed.grossPence}`;
  if (await eventRecorded(scope, `invoice.line_removed:${change}`))
    throw new MoneyRuleError(
      `line ${input.index + 1} at ${removed.grossPence} pence was taken off once already, when the invoice had as many lines as now: it is not taken off twice`,
    );
  const quoteLine = await quoteLineTakenOff(scope, invoice, input.index, input.quote);
  const totals = lineTotals(lines, await loadVatAccounting(scope));
  const paidPence = await paidSoFar(scope, invoice.id);
  if (totals.grossPence < paidPence) throw new TotalBelowPaidError(invoice.id, totals.grossPence, paidPence);
  const outstandingPence = totals.grossPence - paidPence;
  const nowPaid = outstandingPence === 0 && invoice.status === 'open';
  await scope.tx
    .update(invoices)
    .set({
      lines,
      totalGrossPence: totals.grossPence,
      vatPence: totals.vatPence,
      cisInScope: jobWithinCis(lines),
      dueOnAcceptancePence: Math.min(invoice.dueOnAcceptancePence, totals.grossPence),
      ...(nowPaid ? { status: 'paid' as const } : {}),
    })
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  await appendEvent(scope, {
    type: 'invoice.line_removed',
    actor: input.by,
    subjectId: invoice.id,
    payload: {
      jobId: input.jobId,
      category: removed.category,
      kind: removed.kind,
      grossPence: removed.grossPence,
      ...(quoteLine?.lineKey ? { quoteLineKey: quoteLine.lineKey } : {}),
      totalGrossPence: totals.grossPence,
      vatPence: totals.vatPence,
      balancePence: outstandingPence,
    },
    idempotencyKey: `invoice.line_removed:${change}`,
    occurredAt: input.at,
    jobId: input.jobId,
    partyId: invoice.customerPartyId,
  });
  if (nowPaid)
    await appendEvent(scope, {
      type: 'invoice.paid',
      actor: input.by,
      subjectId: invoice.id,
      payload: {},
      idempotencyKey: `invoice.paid:line_removed:${change}`,
      occurredAt: input.at,
      jobId: input.jobId,
      partyId: invoice.customerPartyId,
    });
  return {
    invoiceId: invoice.id,
    removed,
    quoteLine,
    totalGrossPence: totals.grossPence,
    vatPence: totals.vatPence,
    outstandingPence,
  };
}

/** The categories of a fee: each is added, and read back, by its own rule, never by a person's hand. */
const FEE_CATEGORIES: ReadonlySet<LineCategory> = new Set([
  'reschedule_fee',
  'fast_track_fee',
  'fixed_price_cover_fee',
  'evening_fee',
  'window_refund',
]);

/** The categories of work, which a line a person adds may name. */
export const WORK_LINE_CATEGORIES: readonly LineCategory[] = LINE_CATEGORIES.filter(
  (category) => !FEE_CATEGORIES.has(category),
);

export interface AddInvoiceLine {
  jobId: string;
  category: LineCategory;
  kind: LineKind;
  /** What the line charges, VAT included. */
  grossPence: number;
  by: Actor;
  at: Date;
}

export interface AddedInvoiceLine {
  invoiceId: string;
  added: PricedLine;
  totalGrossPence: number;
  vatPence: number;
  outstandingPence: number;
}

/**
 * A person adds one line of work to a job's invoice before its balance is presented: a charge the
 * customer agreed to outside a quote, such as a second visit. It is sold at the highest VAT rate the
 * invoice already charges, as more of the same work. The total, the VAT and the scheme flag are
 * worked again, and an invoice paid in full opens again for what is now owed. Nothing is posted: an
 * invoice reaches the ledger only as its payments do. The accepted quote and the handyman's agreed pay
 * stay as they were. Refused once the balance is presented, since the customer holds a pay link for
 * the old amount, and for a fee, which only its own rule adds.
 */
export async function addInvoiceLine(scope: BusinessScope, input: AddInvoiceLine): Promise<AddedInvoiceLine> {
  if (!isUuid(input.jobId)) throw new NotFoundError('job', String(input.jobId));
  // A fee line prints as the fee its category names, or as a late date change (invoice-pdf.ts).
  if (input.kind === 'fee' || FEE_CATEGORIES.has(input.category))
    throw new MoneyRuleError('a line added by hand is labour or materials for the work, never a fee');
  const grossPence = pence(input.grossPence, 'the line');
  if (grossPence < 1) throw new MoneyRuleError('a line added charges something');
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
  if (!invoice) throw new NotFoundError('invoice for job', input.jobId);
  if (invoice.balancePresentedAt)
    throw new MoneyRuleError('the balance is presented already, with a pay link for the old amount');
  const top = invoice.lines.reduce((a, b) => (b.vatRateBps > a.vatRateBps ? b : a), invoice.lines[0]!);
  const added: PricedLine = {
    category: input.category,
    kind: input.kind,
    grossPence,
    vatRate: top.vatRate,
    vatRateBps: top.vatRateBps,
    outsideQuote: true,
  };
  const lines = [...invoice.lines, added];
  // The same line added to the same lines is the same change; another one has another key.
  const change = `${invoice.id}:${invoice.lines.length}:${added.category}:${added.kind}:${grossPence}`;
  if (await eventRecorded(scope, `invoice.extended:line_added:${change}`))
    throw new MoneyRuleError(
      'the same line was added once already, when the invoice had as many lines as now: it is not added twice',
    );
  const totals = lineTotals(lines, await loadVatAccounting(scope));
  const outstandingPence = totals.grossPence - (await paidSoFar(scope, invoice.id));
  const cisInScope = jobWithinCis(lines);
  await scope.tx
    .update(invoices)
    .set({
      lines,
      totalGrossPence: totals.grossPence,
      vatPence: totals.vatPence,
      cisInScope,
      ...(invoice.status === 'paid' ? { status: 'open' as const } : {}),
    })
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  await appendEvent(scope, {
    type: 'invoice.extended',
    actor: input.by,
    subjectId: invoice.id,
    payload: {
      jobId: input.jobId,
      totalGrossPence: totals.grossPence,
      vatPence: totals.vatPence,
      balancePence: outstandingPence,
      cisInScope,
    },
    idempotencyKey: `invoice.extended:line_added:${change}`,
    occurredAt: input.at,
    jobId: input.jobId,
    partyId: invoice.customerPartyId,
  });
  return {
    invoiceId: invoice.id,
    added,
    totalGrossPence: totals.grossPence,
    vatPence: totals.vatPence,
    outstandingPence,
  };
}

/** Rulings 136, 230, 252: a confirmed move inside 24 hours adds £15 once to the job invoice. */
export async function addLateDateChangeFee(
  scope: BusinessScope,
  input: { jobId: string; changeId: string; by: Actor },
  now: Date = new Date(),
): Promise<void> {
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
  if (!invoice) throw new NotFoundError('invoice for job', input.jobId);
  const key = `invoice.date_change_fee:${input.changeId}`;
  const [seen] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)));
  if (seen) return;
  const lines = [...invoice.lines, pricedLine('reschedule_fee', 'fee', DATE_CHANGE_FEE_PENCE)];
  const totals = lineTotals(lines, await loadVatAccounting(scope));
  const paid = await paidSoFar(scope, invoice.id);
  await scope.tx
    .update(invoices)
    .set({
      lines,
      totalGrossPence: totals.grossPence,
      vatPence: totals.vatPence,
      status: 'open',
      balancePayUrl: null,
      balanceProvider: null,
      balanceProviderReference: null,
    })
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  await appendEvent(scope, {
    type: 'invoice.extended',
    actor: input.by,
    subjectId: invoice.id,
    payload: {
      jobId: input.jobId,
      totalGrossPence: totals.grossPence,
      vatPence: totals.vatPence,
      balancePence: totals.grossPence - paid,
      cisInScope: invoice.cisInScope,
    },
    idempotencyKey: key,
    occurredAt: now,
    jobId: input.jobId,
    partyId: invoice.customerPartyId,
  });
}

/**
 * A paid booking moved to an evening adds its fee to the job invoice, once; moved out of one, the fee
 * comes off it. Answers what is owed back: the part of the fee already paid, which only a refund
 * returns.
 */
export async function moveEveningOnInvoice(
  scope: BusinessScope,
  input: {
    jobId: string;
    changeId: string;
    chargePence: number;
    refundPence: number;
    /** What has gone back of earlier evenings' fees: refunded, or with the payment provider to confirm. */
    refundedPence?: number;
    /** What has gone back of a paid window earlier: kept on its own line, never counted as an evening fee. */
    windowRefundedPence?: number;
    /** A paid two-hour window the move into an evening ends: its line comes off the invoice, and what was paid for it goes back. */
    windowPence?: number;
    by: Actor;
  },
  now: Date = new Date(),
): Promise<{ refundDuePence: number; windowRefundPence: number }> {
  const nothing = { refundDuePence: 0, windowRefundPence: 0 };
  if (!input.chargePence && !input.refundPence && !input.windowPence) return nothing;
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
  if (!invoice) throw new NotFoundError('invoice for job', input.jobId);
  const key = `invoice.evening_move:${input.changeId}`;
  const [seen] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, key)));
  if (seen) return nothing;
  const paid = await paidSoFar(scope, invoice.id);
  const top = invoice.lines.reduce((a, b) => (b.vatRateBps > a.vatRateBps ? b : a), invoice.lines[0]!);
  const noEvening = invoice.lines.filter(
    (line) => line.category !== 'evening_fee' && line.category !== 'window_refund',
  );
  // Found by the option marker the line was sold with; the caller refuses a window it cannot find that way.
  const named = noEvening.findIndex((line) => line.option === 'arrival_window');
  const windowAt = input.windowPence ? named : -1;
  const without = noEvening.filter((_, i) => i !== windowAt);
  const eveningLine = (grossPence: number) => ({
    category: 'evening_fee' as const,
    kind: 'fee' as const,
    grossPence: pence(grossPence, 'the evening fee'),
    vatRate: top.vatRate,
    vatRateBps: top.vatRateBps,
  });
  const base = lineTotals(without, await loadVatAccounting(scope)).grossPence;
  // A refund is a ledger entry, so what the payments table says was paid never falls. The invoice
  // therefore keeps a line for each fee given back, which leaves the balance owed what the customer
  // has really paid short of the job: a later evening charges the fee again on top of it, and a
  // second move out refunds only what was paid and not yet given back.
  const windowGivenBack = input.windowRefundedPence ?? 0;
  const givenBack = (input.refundedPence ?? 0) + windowGivenBack;
  const refundDuePence = Math.max(0, paid - givenBack - base - input.chargePence);
  // What the window ending returns comes first, up to its price; the rest of what is due is the evening's.
  const windowRefundPence = Math.min(refundDuePence, input.windowPence ?? 0);
  const windowKept = windowGivenBack + windowRefundPence;
  const eveningKept = (input.refundedPence ?? 0) + refundDuePence - windowRefundPence;
  const lines = [
    ...without,
    ...(windowKept ? [{ ...eveningLine(windowKept), category: 'window_refund' as const }] : []),
    ...(eveningKept ? [eveningLine(eveningKept)] : []),
    ...(input.chargePence ? [eveningLine(input.chargePence)] : []),
  ];
  const totals = lineTotals(lines, await loadVatAccounting(scope));
  await scope.tx
    .update(invoices)
    .set({
      lines,
      totalGrossPence: totals.grossPence,
      vatPence: totals.vatPence,
      status: input.chargePence ? 'open' : invoice.status,
      ...(input.chargePence
        ? { balancePayUrl: null, balanceProvider: null, balanceProviderReference: null }
        : {}),
    })
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  await appendEvent(scope, {
    type: 'invoice.extended',
    actor: input.by,
    subjectId: invoice.id,
    payload: {
      jobId: input.jobId,
      totalGrossPence: totals.grossPence,
      vatPence: totals.vatPence,
      balancePence: totals.grossPence - paid,
      cisInScope: invoice.cisInScope,
    },
    idempotencyKey: key,
    occurredAt: now,
    jobId: input.jobId,
    partyId: invoice.customerPartyId,
  });
  return { refundDuePence, windowRefundPence };
}

/**
 * The lines an invoice keeps when accepted extra work prices it again from the quote: its fees, and
 * lines staff added for work agreed outside the quote. The quote carries neither.
 */
export const keptBeyondQuote = (line: PricedLine): boolean =>
  line.kind === 'fee' || line.outsideQuote === true;

async function eventRecorded(scope: BusinessScope, idempotencyKey: string): Promise<boolean> {
  const [found] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, idempotencyKey)));
  return found !== undefined;
}

/**
 * A quote's lines as money prices them (`quoted`), and as the job's invoice charges them (`charged`):
 * without a paid arrival window that a move into an evening ended, which stays in the quote's history
 * but is not charged again.
 */
async function quoteAsCharged(
  scope: BusinessScope,
  jobId: string,
  lines: readonly QuotedLine[],
): Promise<{ quoted: PricedLine[]; charged: KeyedPricedLine[] }> {
  const [paidCheckout] = await scope.tx
    .select({ arrival: schema.checkouts.arrival })
    .from(schema.checkouts)
    .where(
      and(
        eq(schema.checkouts.businessId, scope.businessId),
        eq(schema.checkouts.jobId, jobId),
        eq(schema.checkouts.status, 'paid'),
      ),
    );
  const windowEnded = !!paidCheckout && paidCheckout.arrival?.kind !== 'window';
  const keyed = keyedLinesOfQuote(lines);
  return {
    quoted: pricedLinesOfQuote(lines),
    charged: windowEnded ? keyed.filter(({ line }) => line.option !== 'arrival_window') : keyed,
  };
}

/** The part of a quote line that staff took off an invoice by hand: its labour or its materials. */
export interface TakenOffLine {
  lineKey: string;
  kind: PricedLine['kind'];
}

const partOf = (lineKey: string | undefined, kind: PricedLine['kind']) => `${lineKey}:${kind}`;

/**
 * The parts of quote lines that staff took off an invoice by hand (`invoice.line_removed`), as each
 * removal named them. A removal that named no quote line (a fee, a line added outside the quote, or
 * a version 1 event) is left out: no quote carries it back.
 */
export async function linesTakenOffByHand(scope: BusinessScope, invoiceId: string): Promise<TakenOffLine[]> {
  const rows = await scope.tx
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, invoiceId),
        eq(events.type, 'invoice.line_removed'),
      ),
    )
    .orderBy(events.seq);
  return rows.flatMap(({ payload }) => {
    const removal = EVENT_REGISTRY['invoice.line_removed'].payload.parse(payload);
    return removal.quoteLineKey ? [{ lineKey: removal.quoteLineKey, kind: removal.kind }] : [];
  });
}

/**
 * The quote's line that the invoice's line at `index` charges for, among the lines of the quote the
 * invoice was priced from. A quote line and an invoice line share no name, and a discount at sale
 * changes an invoice line's price, so it is found by the work it charges for, its category and kind.
 * An invoice charges the quote's lines in the quote's order, so while it holds one line of that work
 * for each of the quote's lines of that work not already taken off, this line's place among them
 * names it. Otherwise, of those quote lines, the ones the invoice's other lines of that work charge
 * exactly are theirs, and of the rest the one charging what this line does, or else the one nearest
 * it in price. None for a fee or a line staff added outside the quote.
 */
async function quoteLineTakenOff(
  scope: BusinessScope,
  invoice: { id: string; jobId: string; lines: readonly PricedLine[] },
  index: number,
  quote: readonly QuotedLine[],
): Promise<KeyedPricedLine | null> {
  const removed = invoice.lines[index]!;
  if (keptBeyondQuote(removed)) return null;
  const sameWork = (line: PricedLine) =>
    !keptBeyondQuote(line) && line.category === removed.category && line.kind === removed.kind;
  const off = new Set(
    (await linesTakenOffByHand(scope, invoice.id)).map((part) => partOf(part.lineKey, part.kind)),
  );
  const { charged } = await quoteAsCharged(scope, invoice.jobId, quote);
  const candidates = charged.filter(
    ({ lineKey, line }) => lineKey !== undefined && sameWork(line) && !off.has(partOf(lineKey, line.kind)),
  );
  const onInvoice = invoice.lines.flatMap((line, at) => (sameWork(line) ? [at] : []));
  if (onInvoice.length === candidates.length) return candidates[onInvoice.indexOf(index)]!;
  invoice.lines.forEach((line, at) => {
    if (at === index || !sameWork(line)) return;
    const theirs = candidates.findIndex((candidate) => candidate.line.grossPence === line.grossPence);
    if (theirs >= 0) candidates.splice(theirs, 1);
  });
  const from = ({ line }: KeyedPricedLine) => Math.abs(line.grossPence - removed.grossPence);
  return candidates.reduce<KeyedPricedLine | null>(
    (best, candidate) => (best && from(best) <= from(candidate) ? best : candidate),
    null,
  );
}

/**
 * The lines an invoice charges when accepted extra work prices it again from a quote's lines
 * (`quoted`): those lines less each part staff took off by hand, then the invoice's fees and the
 * lines staff added outside the quote. A quote line the extra work dropped or replaced is not in
 * `quoted`, so a removal of it takes nothing else off.
 */
export function chargedAgainstInvoice(
  quoted: readonly KeyedPricedLine[],
  invoiceLines: readonly PricedLine[],
  takenOff: readonly TakenOffLine[],
): PricedLine[] {
  const off = new Set(takenOff.map((part) => partOf(part.lineKey, part.kind)));
  return [
    ...quoted
      .filter(({ lineKey, line }) => lineKey === undefined || !off.has(partOf(lineKey, line.kind)))
      .map(({ line }) => line),
    ...invoiceLines.filter(keptBeyondQuote),
  ];
}

/**
 * What a job's invoice comes to beyond a quote's lines, or short of them, when accepted extra work
 * prices it from them (`chargedAgainstInvoice`): its fees and the lines staff added outside the quote,
 * less the lines staff took off that the quote still carries. What those lines come to, less a paid
 * arrival window a move into an evening ended, plus this is what the invoice charges. 0 with no invoice.
 */
export async function invoiceAgainstQuotePence(
  scope: BusinessScope,
  jobId: string,
  lines: readonly QuotedLine[],
): Promise<number> {
  const [invoice] = await scope.tx
    .select({ id: invoices.id, lines: invoices.lines })
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    );
  if (!invoice) return 0;
  const { charged } = await quoteAsCharged(scope, jobId, lines);
  const priced = chargedAgainstInvoice(charged, invoice.lines, await linesTakenOffByHand(scope, invoice.id));
  return (
    sumPence(priced.map((line) => line.grossPence)) - sumPence(charged.map(({ line }) => line.grossPence))
  );
}

/** The fees already added to a job, kept when a later extra-work quote changes its labour. */
export async function invoiceFeePence(scope: BusinessScope, jobId: string): Promise<number> {
  const [invoice] = await scope.tx
    .select({ lines: invoices.lines })
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    );
  return sumPence(invoice?.lines.filter((line) => line.kind === 'fee').map((line) => line.grossPence) ?? []);
}

/** What a job's invoice charges for a paid arrival window, 0 when it holds none. */
export async function invoicedWindowPence(scope: BusinessScope, jobId: string): Promise<number> {
  const [invoice] = await scope.tx
    .select({ lines: invoices.lines })
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    );
  return invoice?.lines.find((line) => line.option === 'arrival_window')?.grossPence ?? 0;
}
