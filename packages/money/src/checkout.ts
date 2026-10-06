/**
 * Book-and-pay: the customer accepts a quote by paying for it once, the deposit or all of it.
 *
 * A checkout is the accepted quote, the chosen date and the chosen way to pay, waiting on one
 * payment at the provider. Nothing is owed and nothing is invoiced while it waits: the customer has
 * accepted when the money arrives, so `settleCheckout` is where the invoice is issued, the payment
 * recorded and the tax point created, in one transaction.
 *
 * No provider is called here. Whoever opens a checkout asks the provider for the payment between
 * transactions and records what it answered (`recordPaymentRequested`); the provider's webhook is
 * what settles it.
 */
import { randomUUID } from 'node:crypto';
import {
  PAYMENT_OPTIONS,
  PricedLine,
  isUuid,
  type Actor,
  type CheckoutStatus,
  type PaymentKind,
  type PaymentOption,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, asc, eq, ne } from 'drizzle-orm';
import {
  InvalidLinesError,
  InvoiceExistsError,
  MoneyRuleError,
  NotFoundError,
  PaymentMismatchError,
} from './errors';
import { issueInvoice, recordCustomerPayment } from './invoices';
import { paymentPlan, TODAYS_PAYMENT_TERMS, type PaymentPlan, type PaymentTerms } from './payment-terms';

const { checkouts, invoices, jobs } = schema;

export type CheckoutRow = typeof checkouts.$inferSelect;

/** A checkout that another choice replaced: its hold and its payment at the provider are the caller's to withdraw. */
export interface ReplacedCheckout {
  checkoutId: string;
  bookingId: string;
  provider: string | null;
  providerReference: string | null;
}

export interface OpenCheckout {
  jobId: string;
  /** The quote version the customer is accepting, and its lines as money charges them (`pricedLinesOfQuote`). */
  quoteVersionId: string;
  lines: readonly PricedLine[];
  /** The held place in the diary this payment books. */
  bookingId: string;
  paymentOption: PaymentOption;
  by: Actor;
  terms?: PaymentTerms;
}

export interface OpenedCheckout {
  checkout: CheckoutRow;
  plan: PaymentPlan;
  /** False when the job already had exactly this checkout open, and nothing was written. */
  created: boolean;
  replaced: ReplacedCheckout | null;
}

const liveInvoiceOf = async (scope: BusinessScope, jobId: string) => {
  const [invoice] = await scope.tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    );
  return invoice ?? null;
};

async function close(
  scope: BusinessScope,
  checkout: Pick<CheckoutRow, 'id' | 'jobId'>,
  status: Extract<CheckoutStatus, 'abandoned' | 'failed'>,
  by: Actor,
  now: Date,
): Promise<void> {
  await scope.tx
    .update(checkouts)
    .set({ status, closedAt: now })
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, checkout.id)));
  await appendEvent(scope, {
    type: 'checkout.closed',
    actor: by,
    subjectId: checkout.id,
    payload: { status },
    idempotencyKey: `checkout.closed:${checkout.id}`,
    occurredAt: now,
    jobId: checkout.jobId,
  });
}

/**
 * Open a job's checkout for a quote version, a held date and a way to pay. A job has one open at a
 * time: the same choice again answers the one that is open, and a different choice replaces it.
 * Refused once the job has an invoice: it is already accepted.
 */
export async function openCheckout(
  scope: BusinessScope,
  input: OpenCheckout,
  now: Date = new Date(),
): Promise<OpenedCheckout> {
  const parsed = PricedLine.array().min(1).safeParse(input.lines);
  if (!parsed.success) throw new InvalidLinesError('a checkout is for priced lines, each with its VAT rate');
  if (!(PAYMENT_OPTIONS as readonly string[]).includes(input.paymentOption))
    throw new InvalidLinesError(`${JSON.stringify(input.paymentOption)} is not a way to pay`);
  if (!isUuid(input.jobId)) throw new NotFoundError('job', String(input.jobId));

  // One checkout is opened for a job at a time.
  const [job] = await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('update');
  if (!job) throw new NotFoundError('job', input.jobId);
  if (await liveInvoiceOf(scope, input.jobId)) throw new InvoiceExistsError(input.jobId);

  const terms = input.terms ?? TODAYS_PAYMENT_TERMS;
  const plan = paymentPlan(parsed.data, input.paymentOption, terms);
  if (plan.dueOnAcceptancePence === 0) throw new MoneyRuleError('a checkout takes more than nothing');

  const [open] = await scope.tx
    .select()
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, input.jobId),
        eq(checkouts.status, 'open'),
      ),
    );
  let replaced: ReplacedCheckout | null = null;
  if (open) {
    const same =
      open.quoteVersionId === input.quoteVersionId &&
      open.bookingId === input.bookingId &&
      open.paymentOption === input.paymentOption &&
      open.amountPence === plan.dueOnAcceptancePence;
    if (same) return { checkout: open, plan, created: false, replaced: null };
    await close(scope, open, 'abandoned', input.by, now);
    replaced = {
      checkoutId: open.id,
      bookingId: open.bookingId,
      provider: open.provider,
      providerReference: open.providerReference,
    };
  }

  const [checkout] = await scope.tx
    .insert(checkouts)
    .values({
      id: randomUUID(),
      businessId: scope.businessId,
      jobId: input.jobId,
      quoteVersionId: input.quoteVersionId,
      bookingId: input.bookingId,
      paymentOption: input.paymentOption,
      lines: parsed.data,
      terms: { ...terms },
      amountPence: plan.dueOnAcceptancePence,
      createdAt: now,
    })
    .returning();
  await appendEvent(scope, {
    type: 'checkout.opened',
    actor: input.by,
    subjectId: checkout!.id,
    payload: {
      quoteVersionId: input.quoteVersionId,
      bookingId: input.bookingId,
      paymentOption: input.paymentOption,
      amountPence: plan.dueOnAcceptancePence,
    },
    idempotencyKey: `checkout.opened:${checkout!.id}`,
    occurredAt: now,
    jobId: input.jobId,
  });
  return { checkout: checkout!, plan, created: true, replaced };
}

/** The job's open checkout, if it has one. */
export async function loadOpenCheckout(scope: BusinessScope, jobId: string): Promise<CheckoutRow | null> {
  const [row] = await scope.tx
    .select()
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, jobId),
        eq(checkouts.status, 'open'),
      ),
    );
  return row ?? null;
}

/** The checkout that took the job's payment at acceptance, if it has been paid. */
export async function loadPaidCheckout(scope: BusinessScope, jobId: string): Promise<CheckoutRow | null> {
  const [row] = await scope.tx
    .select()
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, jobId),
        eq(checkouts.status, 'paid'),
      ),
    )
    .orderBy(asc(checkouts.paidAt))
    .limit(1);
  return row ?? null;
}

/**
 * Record that the provider was asked for a checkout's payment, with its reference and where the
 * customer pays. Said again with the same answer it changes nothing.
 */
export async function recordPaymentRequested(
  scope: BusinessScope,
  input: { checkoutId: string; provider: string; providerReference: string; payUrl: string; by: Actor },
): Promise<CheckoutRow> {
  const [checkout] = await scope.tx
    .select()
    .from(checkouts)
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, input.checkoutId)))
    .for('update');
  if (!checkout) throw new NotFoundError('checkout', input.checkoutId);
  if (checkout.providerReference !== null) {
    if (checkout.provider !== input.provider || checkout.providerReference !== input.providerReference)
      throw new PaymentMismatchError(input.provider, input.providerReference);
    return checkout;
  }
  const [updated] = await scope.tx
    .update(checkouts)
    .set({ provider: input.provider, providerReference: input.providerReference, payUrl: input.payUrl })
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, checkout.id)))
    .returning();
  await appendEvent(scope, {
    type: 'checkout.payment_requested',
    actor: input.by,
    subjectId: checkout.id,
    payload: { provider: input.provider },
    idempotencyKey: `checkout.payment_requested:${checkout.id}`,
    jobId: checkout.jobId,
  });
  return updated!;
}

const byPayment = async (scope: BusinessScope, provider: string, providerReference: string) => {
  const [checkout] = await scope.tx
    .select()
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.provider, provider),
        eq(checkouts.providerReference, providerReference),
      ),
    )
    .for('update');
  return checkout ?? null;
};

export interface CheckoutPayment {
  provider: string;
  providerReference: string;
  amountPence: number;
  receivedAt: Date;
  by: Actor;
}

export interface SettledCheckout {
  checkoutId: string;
  jobId: string;
  quoteVersionId: string;
  bookingId: string;
  invoiceId: string;
  paymentId: string;
  kind: PaymentKind;
  /** False when this payment was already settled and nothing was written. */
  recorded: boolean;
}

/**
 * The money for a checkout has arrived. The customer has accepted: the invoice is issued from the
 * lines they saw, under the terms they saw, and the payment recorded against it, which is the tax
 * point and the posting to the one ledger. A provider tells of one payment more than once; the
 * second telling changes nothing. Null when the payment is not one of this business's checkouts.
 *
 * A checkout that was replaced and then paid all the same is still money received: it is settled,
 * against the job's invoice if another checkout issued one first.
 */
export async function settleCheckout(
  scope: BusinessScope,
  input: CheckoutPayment,
): Promise<SettledCheckout | null> {
  const checkout = await byPayment(scope, input.provider, input.providerReference);
  if (!checkout) return null;
  const about = {
    checkoutId: checkout.id,
    jobId: checkout.jobId,
    quoteVersionId: checkout.quoteVersionId,
    bookingId: checkout.bookingId,
  };
  if (input.amountPence !== checkout.amountPence)
    throw new PaymentMismatchError(input.provider, input.providerReference);

  const standing = await liveInvoiceOf(scope, checkout.jobId);
  const issued = standing ?? {
    id: (
      await issueInvoice(scope, {
        jobId: checkout.jobId,
        lines: checkout.lines,
        paymentOption: checkout.paymentOption,
        issuedAt: input.receivedAt,
        by: input.by,
        terms: checkout.terms,
      })
    ).invoiceId,
  };
  const payment = await recordCustomerPayment(scope, {
    invoiceId: issued.id,
    amountPence: input.amountPence,
    provider: input.provider,
    providerReference: input.providerReference,
    receivedAt: input.receivedAt,
    by: input.by,
  });
  const settled = { ...about, invoiceId: issued.id, paymentId: payment.paymentId, kind: payment.kind };
  if (checkout.status === 'paid') return { ...settled, recorded: false };

  await scope.tx
    .update(checkouts)
    .set({
      status: 'paid',
      invoiceId: issued.id,
      paymentId: payment.paymentId,
      paidAt: input.receivedAt,
      closedAt: null,
    })
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, checkout.id)));
  await appendEvent(scope, {
    type: 'checkout.paid',
    actor: input.by,
    subjectId: checkout.id,
    payload: { invoiceId: issued.id, paymentId: payment.paymentId },
    idempotencyKey: `checkout.paid:${checkout.id}`,
    occurredAt: input.receivedAt,
    jobId: checkout.jobId,
  });
  return { ...settled, recorded: true };
}

/**
 * The provider refused a checkout's payment. An open checkout is closed as failed, and the answer
 * names the hold it was keeping so the caller can give it up. Null when there is nothing to close.
 */
export async function failCheckout(
  scope: BusinessScope,
  input: { provider: string; providerReference: string; by: Actor },
  now: Date = new Date(),
): Promise<{ checkoutId: string; jobId: string; bookingId: string } | null> {
  const checkout = await byPayment(scope, input.provider, input.providerReference);
  if (!checkout || checkout.status !== 'open') return null;
  await close(scope, checkout, 'failed', input.by, now);
  return { checkoutId: checkout.id, jobId: checkout.jobId, bookingId: checkout.bookingId };
}
