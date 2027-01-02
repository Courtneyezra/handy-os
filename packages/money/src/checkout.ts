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
 *
 * A checkout stands only while its payment window is open (the held date, never beyond the price
 * lock) and its quote version is the one that stands. When either stops, or the customer cancels,
 * it is closed (`expireCheckout` on the queue's clock, `closeCheckoutsOfVersion` from the price
 * writer, `cancelCheckout`), and every close queues the withdrawal of its
 * payment at the provider. Money received after the close books nothing: it is held on the ledger,
 * unallocated, for a person to decide on a refund.
 */
import { hasPendingQuoteInput, jobPostcodeOf, serviceAddressOf } from '@handy-os/desk';
import { randomUUID } from 'node:crypto';
import {
  PAYMENT_OPTIONS,
  PricedLine,
  SERVICE_ADDRESS_ASK_AFTER_MS,
  WelcomeGiftGrant,
  isUuid,
  systemActor,
  type ArrivalTold,
  type Actor,
  type CheckoutStatus,
  type PaymentKind,
  type PaymentOption,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, unsettledEffects, type BusinessScope } from '@handy-os/db';
import { raisePaidVersionReplaced, raiseUnallocatedPayment } from '@handy-os/desk';
import { repairLandlordStands } from '@handy-os/identity';
import { and, asc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import {
  InvalidLinesError,
  InvoiceExistsError,
  MoneyRuleError,
  NotFoundError,
  ServiceAddressRequiredError,
  PaymentInProgressError,
  PaymentMismatchError,
} from './errors';
import { settleReceipt } from './effects';
import { issueInvoice, recordCustomerPayment } from './invoices';
import { credit, debit, postEntry } from './ledger';
import { loadPaymentTerms, paymentPlan, type PaymentPlan, type PaymentTerms } from './payment-terms';

const { checkouts, invoices, jobs, quoteVersions } = schema;

export type CheckoutRow = typeof checkouts.$inferSelect;

export class CheckoutCustomerUnavailableError extends MoneyRuleError {}
/** A tenant's repair whose tenant no longer rents the home from the payer: our team's to sort out. */
export class RepairHomeGoneError extends CheckoutCustomerUnavailableError {}

export async function assertCheckoutCustomer(scope: BusinessScope, jobId: string) {
  const [job] = await scope.tx
    .select({
      id: jobs.id,
      customerPartyId: jobs.customerPartyId,
      tenantPartyId: jobs.tenantPartyId,
      stage: jobs.stage,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('update');
  if (!job) throw new NotFoundError('job', jobId);
  // A tenant's repair needs both its people: without the tenant there is no work to do or anyone to
  // visit.
  for (const partyId of [job.customerPartyId, ...(job.tenantPartyId ? [job.tenantPartyId] : [])]) {
    const [party] = await scope.tx
      .select({ erasedAt: schema.parties.erasedAt, mergedIntoPartyId: schema.parties.mergedIntoPartyId })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, partyId)))
      .for('update');
    const [erasure] = await scope.tx
      .select({ id: schema.erasureRequests.id })
      .from(schema.erasureRequests)
      .where(
        and(
          eq(schema.erasureRequests.businessId, scope.businessId),
          or(
            eq(schema.erasureRequests.partyId, partyId),
            party?.mergedIntoPartyId
              ? eq(schema.erasureRequests.partyId, party.mergedIntoPartyId)
              : undefined,
          ),
          isNull(schema.erasureRequests.completedAt),
        ),
      )
      .limit(1);
    if (!party || party.erasedAt || erasure)
      throw new CheckoutCustomerUnavailableError('customer unavailable for checkout');
  }
  if (!(await repairLandlordStands(scope, jobId)))
    throw new RepairHomeGoneError('the tenant no longer rents this home from the payer');
  return job;
}

/** What closes a checkout on the queue's clock. */
export const CHECKOUT_CLOCK = systemActor('checkout-clock');

export interface OpenCheckout {
  jobId: string;
  /** The quote version the customer is accepting, and its lines as money charges them (`pricedLinesOfQuote`). */
  quoteVersionId: string;
  lines: readonly PricedLine[];
  /**
   * The held place in the diary this payment books. Null for an instant booking at Handy's price
   * (customer picks): its day is held for the job's claim, and booked only after the payment.
   */
  bookingId: string | null;
  paymentOption: PaymentOption;
  /**
   * When the payment window ends: with the held date, and never after the version's price lock. The
   * checkout is closed then, and the provider takes nothing after it.
   */
  expiresAt: Date;
  by: Actor;
  /** The terms the customer was shown; the business's own as they stand (`loadPaymentTerms`) when absent. The checkout keeps them. */
  terms?: PaymentTerms;
  /** The welcome gift the customer picked, checked by the caller: done free on the booked visit. */
  welcomeGift?: WelcomeGiftGrant | null;
  /** What the customer was told of the time of the visit: kept so its messages say no more than that. */
  arrival?: ArrivalTold;
}

export interface OpenedCheckout {
  checkout: CheckoutRow;
  plan: PaymentPlan;
  /** False when the job already had exactly this checkout open, and nothing was written. */
  created: boolean;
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

const cancelPayment = (scope: BusinessScope, checkoutId: string, dedupeKey: string, now: Date) =>
  enqueueJob(scope, { type: 'checkout.cancel_payment', payload: { checkoutId }, dedupeKey }, now);

/** Close an open checkout. Unless the provider refused it already, its payment there is withdrawn. */
async function close(
  scope: BusinessScope,
  checkout: Pick<CheckoutRow, 'id' | 'jobId'>,
  status: Extract<CheckoutStatus, 'abandoned' | 'failed' | 'expired' | 'superseded'>,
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
  if (status !== 'failed')
    await cancelPayment(scope, checkout.id, `checkout.cancel_payment:${checkout.id}`, now);
}

/**
 * Open a job's checkout for a quote version, a held date and a way to pay. A job has one open at a
 * time: the same choice for the same window answers the one that is open, and anything else replaces it
 * only until the provider has been asked for its payment. From then the payment is in progress and
 * nothing replaces it until it is paid, refused, cancelled (`cancelCheckout`) or its window ends. Refused once the job has an invoice: it
 * is already accepted.
 */
export async function openCheckout(
  scope: BusinessScope,
  input: OpenCheckout,
  now: Date = new Date(),
): Promise<OpenedCheckout> {
  const parsed = PricedLine.array().min(1).safeParse(input.lines);
  if (!parsed.success) throw new InvalidLinesError('a checkout is for priced lines, each with its VAT rate');
  const gift = input.welcomeGift ? WelcomeGiftGrant.safeParse(input.welcomeGift) : null;
  if (gift && !gift.success)
    throw new InvalidLinesError('a welcome gift is one small job, frozen as offered');
  if (!(PAYMENT_OPTIONS as readonly string[]).includes(input.paymentOption))
    throw new InvalidLinesError(`${JSON.stringify(input.paymentOption)} is not a way to pay`);
  if (!isUuid(input.jobId)) throw new NotFoundError('job', String(input.jobId));
  if (!(input.expiresAt instanceof Date) || !(input.expiresAt.getTime() > now.getTime()))
    throw new MoneyRuleError('a checkout is opened only while its price is held');

  await assertCheckoutCustomer(scope, input.jobId);
  if (!(await jobPostcodeOf(scope, input.jobId)))
    throw new ServiceAddressRequiredError(input.jobId, 'postcode');
  if (await liveInvoiceOf(scope, input.jobId)) throw new InvoiceExistsError(input.jobId);

  const terms = input.terms ?? (await loadPaymentTerms(scope));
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
  if (open && open.expiresAt <= now) await close(scope, open, 'expired', input.by, now);
  else if (open) {
    const same =
      open.quoteVersionId === input.quoteVersionId &&
      open.bookingId === input.bookingId &&
      open.paymentOption === input.paymentOption &&
      open.amountPence === plan.dueOnAcceptancePence &&
      (open.welcomeGift?.skuId ?? null) === (gift?.data?.skuId ?? null) &&
      JSON.stringify(open.arrival ?? null) === JSON.stringify(input.arrival ?? null);
    if (same && (open.payUrl || open.expiresAt.getTime() === input.expiresAt.getTime()))
      return { checkout: open, plan, created: false };
    if (open.payUrl) throw new PaymentInProgressError(input.jobId);
    await close(scope, open, 'abandoned', input.by, now);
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
      welcomeGift: gift?.data ?? null,
      arrival: input.arrival ?? null,
      expiresAt: input.expiresAt,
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
  await enqueueJob(
    scope,
    {
      type: 'checkout.expire',
      payload: { checkoutId: checkout!.id },
      dedupeKey: `checkout.expire:${checkout!.id}`,
      runAt: input.expiresAt,
    },
    now,
  );
  return { checkout: checkout!, plan, created: true };
}

/**
 * The welcome gift a paid booking carries, on the one ledger: the work at its list price is sold
 * and given back as a discount the business funds, so `sales` shows the work done and
 * `welcome_gifts` what winning the customer cost. Net of VAT: nothing was paid for it, so no VAT
 * arises. The handyman's pay for the work is his payout's, never this entry's, and never less.
 */
async function postWelcomeGift(
  scope: BusinessScope,
  checkout: Pick<CheckoutRow, 'id' | 'jobId'>,
  gift: WelcomeGiftGrant,
  input: CheckoutPayment,
): Promise<void> {
  const value = gift.listPricePence - gift.vatPence;
  if (value <= 0) return;
  await postEntry(scope, {
    kind: 'welcome_gift',
    jobId: checkout.jobId,
    occurredAt: input.receivedAt,
    postings: [debit('welcome_gifts', value), credit('sales', value)],
    by: input.by,
    idempotencyKey: `welcome_gift:${checkout.id}`,
  });
}

/** A checkout by its id, if this business has it. */
export async function loadCheckout(scope: BusinessScope, checkoutId: string): Promise<CheckoutRow | null> {
  if (!isUuid(checkoutId)) return null;
  const [row] = await scope.tx
    .select()
    .from(checkouts)
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, checkoutId)));
  return row ?? null;
}

/** A checkout's payment window has ended: closed, if it is still open. True when it was. */
export async function expireCheckout(
  scope: BusinessScope,
  checkoutId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [checkout] = await scope.tx
    .select()
    .from(checkouts)
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, checkoutId)))
    .for('update');
  if (!checkout || checkout.status !== 'open' || now < checkout.expiresAt) return false;
  await close(scope, checkout, 'expired', CHECKOUT_CLOCK, now);
  return true;
}

/**
 * The customer cancelled a payment in progress, and the provider has withdrawn it: the checkout is
 * closed, so they can choose again. True when it was still open.
 */
export async function cancelCheckout(
  scope: BusinessScope,
  input: { checkoutId: string; by: Actor },
  now: Date = new Date(),
): Promise<boolean> {
  const [checkout] = await scope.tx
    .select()
    .from(checkouts)
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, input.checkoutId)))
    .for('update');
  if (!checkout || checkout.status !== 'open') return false;
  await close(scope, checkout, 'abandoned', input.by, now);
  return true;
}

/** A quote version was superseded: a checkout open for it is closed, so its price cannot be paid. */
export async function closeCheckoutsOfVersion(
  scope: BusinessScope,
  input: { quoteVersionId: string; by: Actor },
  now: Date = new Date(),
): Promise<void> {
  const open = await scope.tx
    .select()
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.quoteVersionId, input.quoteVersionId),
        eq(checkouts.status, 'open'),
      ),
    )
    .for('update');
  for (const checkout of open) await close(scope, checkout, 'superseded', input.by, now);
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
 * customer pays. Said again with the same answer it changes nothing. A checkout closed while the
 * provider was being asked is recorded all the same, and its payment there withdrawn.
 */
export async function recordPaymentRequested(
  scope: BusinessScope,
  input: { checkoutId: string; provider: string; providerReference: string; payUrl: string; by: Actor },
  now: Date = new Date(),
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
  if (checkout.status !== 'open' && checkout.status !== 'failed')
    await cancelPayment(scope, checkout.id, `checkout.cancel_payment:${checkout.id}:requested`, now);
  return updated!;
}

/** Where a checkout a saved card paid sends its payer: the plan's page, as its charge records it. */
const SAVED_CARD_PAY_URL = '/my-homes/plan';

/**
 * The provider's signed word on a payment, before the money's own path reads it: the charge effects it
 * answers settle (`settleReceipt`). A saved card's charge whose answer was lost left its checkout without
 * the reference; it is recorded now, from the checkout the provider kept with the payment, so the money
 * settles against that checkout as any other and is never an unknown payment.
 */
export async function keepReceipt(
  scope: BusinessScope,
  input: Parameters<typeof settleReceipt>[1] & { by: Actor },
): Promise<void> {
  const settled = await settleReceipt(scope, input);
  if (!input.paid) return;
  for (const effect of settled) {
    if (effect.operation !== 'charge_saved_card' || !effect.subjectRef.startsWith('checkout:')) continue;
    const checkout = await loadCheckout(scope, effect.subjectRef.slice('checkout:'.length));
    if (!checkout || checkout.providerReference !== null) continue;
    await recordPaymentRequested(
      scope,
      {
        checkoutId: checkout.id,
        provider: input.provider,
        providerReference: input.providerReference,
        payUrl: SAVED_CARD_PAY_URL,
        by: input.by,
      },
      input.at,
    );
  }
}

/** How a checkout closes without the provider's answer on its payment (`close`). */
const CLOSED_HERE: CheckoutStatus[] = ['expired', 'abandoned', 'superseded'];

/**
 * The job's checkout whose saved-card charge is out with its answer unknown, or null: one whose
 * reference was never saved, whatever has closed it since, and one whose reference was saved but that
 * was closed here (its hold running out, replaced or cancelled) while the provider was still taking it.
 * A new charge for the job, or a hosted payment, would ignore one the card may already have paid: the
 * caller asks after this one, under its own key, first, and charges nothing until the provider answers.
 * An open checkout with its reference saved is the payment in progress, which callers refuse to
 * replace; a failed or paid one has the provider's answer.
 */
export async function heldChargeCheckout(scope: BusinessScope, jobId: string): Promise<CheckoutRow | null> {
  const unanswered = await scope.tx
    .select()
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, jobId),
        or(isNull(checkouts.providerReference), inArray(checkouts.status, CLOSED_HERE)),
      ),
    )
    .orderBy(asc(checkouts.createdAt));
  const held = await unsettledEffects(
    scope,
    'charge_saved_card',
    unanswered.map((checkout) => `checkout:${checkout.id}`),
  );
  return (
    unanswered.find((checkout) => held.some((effect) => effect.subjectRef === `checkout:${checkout.id}`)) ??
    null
  );
}

const byPayment = async (scope: BusinessScope, provider: string, providerReference: string) => {
  const [work] = await scope.tx
    .select({ jobId: checkouts.jobId })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.provider, provider),
        eq(checkouts.providerReference, providerReference),
      ),
    );
  if (!work) return null;
  await scope.tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, work.jobId)))
    .for('no key update');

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
  /**
   * False when the caller knows that what the checkout was for has gone since, whatever its window
   * says: a night visit passed to another handyman while its charge was answered. The money is held
   * unallocated, as for a checkout that no longer stood. A payment already settled is answered as it was.
   */
  stands?: boolean;
}

interface SettledAbout {
  checkoutId: string;
  jobId: string;
  quoteVersionId: string;
  /** Null for an instant booking (customer picks): its day is on the job's claim. */
  bookingId: string | null;
  /** False when this payment was already settled and nothing was written. */
  recorded: boolean;
}

/** The customer accepted: the invoice is issued and the payment recorded against it. */
export interface PaidCheckout extends SettledAbout {
  outcome: 'paid';
  invoiceId: string;
  paymentId: string;
  kind: PaymentKind;
}

/** The checkout no longer stood: the money is held on the ledger, unallocated, and nothing is accepted. */
export interface UnallocatedCheckout extends SettledAbout {
  outcome: 'unallocated';
  ledgerEntryId: string;
}

export type SettledCheckout = PaidCheckout | UnallocatedCheckout;

/**
 * Money that arrived for a checkout that no longer stood: replaced, expired, superseded, or for a
 * job already paid for. It is money received, so it is on the ledger, but it pays for nothing: it
 * is held as unallocated until a person decides on a refund. No tax point, no invoice, no booking.
 */
async function holdUnallocated(
  scope: BusinessScope,
  checkout: CheckoutRow,
  input: CheckoutPayment,
  needsScopeReview = false,
): Promise<UnallocatedCheckout> {
  if (checkout.status === 'open')
    await close(
      scope,
      checkout,
      input.receivedAt < standsUntil(checkout) ? 'abandoned' : 'expired',
      input.by,
      input.receivedAt,
    );
  const { entryId } = await postEntry(scope, {
    kind: 'unallocated_receipt',
    jobId: checkout.jobId,
    occurredAt: input.receivedAt,
    postings: [
      debit('provider_clearing', input.amountPence),
      credit('unallocated_receipts', input.amountPence),
    ],
    by: input.by,
    idempotencyKey: `unallocated_receipt:${input.provider}:${input.providerReference}`,
  });
  await scope.tx
    .update(checkouts)
    .set({ unallocatedEntryId: entryId, unallocatedAt: input.receivedAt })
    .where(and(eq(checkouts.businessId, scope.businessId), eq(checkouts.id, checkout.id)));
  await appendEvent(scope, {
    type: 'checkout.payment_unallocated',
    actor: input.by,
    subjectId: checkout.id,
    payload: { ledgerEntryId: entryId, amountPence: input.amountPence },
    idempotencyKey: `checkout.payment_unallocated:${checkout.id}`,
    occurredAt: input.receivedAt,
    jobId: checkout.jobId,
  });
  await raiseUnallocatedPayment(scope, {
    jobId: checkout.jobId,
    paymentKey: checkout.id,
    amountPence: input.amountPence,
    ...(needsScopeReview ? { quoteVersionId: checkout.quoteVersionId, needsScopeReview: true } : {}),
    by: input.by,
    at: input.receivedAt,
  });
  return {
    outcome: 'unallocated',
    checkoutId: checkout.id,
    jobId: checkout.jobId,
    quoteVersionId: checkout.quoteVersionId,
    bookingId: checkout.bookingId,
    ledgerEntryId: entryId,
    recorded: true,
  };
}

/**
 * When a checkout stopped taking payment: when it was closed, or when its payment window ended if
 * that came first. A payment the provider received before then was made while the checkout stood,
 * whatever closed it since. A refused payment never stands.
 */
const standsUntil = (checkout: CheckoutRow): Date =>
  checkout.closedAt && checkout.closedAt < checkout.expiresAt ? checkout.closedAt : checkout.expiresAt;

/**
 * The money for a checkout has arrived. When the checkout still stands (the provider received it
 * before the checkout closed or its payment window ended, the job is not yet paid for, and the caller
 * has not said what it was for is gone: `CheckoutPayment.stands`), the
 * customer has accepted the version they paid for, even if a later one has replaced it since: the
 * invoice is issued from the lines they saw, under the terms they saw, and the payment recorded
 * against it, which is the tax point and the posting to the one ledger. Otherwise the money is held
 * unallocated (`holdUnallocated`) and nothing is accepted. A provider tells of one payment more than
 * once; the second telling changes nothing. Null when the payment is not one of this business's
 * checkouts.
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
  if (checkout.unallocatedEntryId)
    return { outcome: 'unallocated', ...about, ledgerEntryId: checkout.unallocatedEntryId, recorded: false };
  if (checkout.status !== 'paid') {
    const [version] = await scope.tx
      .select({ version: quoteVersions.scopeVersion, current: jobs.scopeVersion })
      .from(quoteVersions)
      .innerJoin(jobs, and(eq(jobs.businessId, quoteVersions.businessId), eq(jobs.id, checkout.jobId)))
      .where(
        and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, checkout.quoteVersionId)),
      );
    if (
      !version ||
      version.version !== version.current ||
      (await hasPendingQuoteInput(scope, checkout.jobId, checkout.quoteVersionId))
    )
      return holdUnallocated(scope, checkout, input, true);
    const stands =
      input.stands !== false &&
      checkout.status !== 'failed' &&
      input.receivedAt < standsUntil(checkout) &&
      !(await liveInvoiceOf(scope, checkout.jobId));
    if (!stands) return holdUnallocated(scope, checkout, input);
  }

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
  const settled = {
    outcome: 'paid' as const,
    ...about,
    invoiceId: issued.id,
    paymentId: payment.paymentId,
    kind: payment.kind,
  };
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
  if (checkout.welcomeGift) await postWelcomeGift(scope, checkout, checkout.welcomeGift, input);
  if (!(await serviceAddressOf(scope, checkout.jobId))) await chaseServiceAddress(scope, checkout, input);
  const other = await loadOpenCheckout(scope, checkout.jobId);
  if (other) await close(scope, other, 'abandoned', input.by, input.receivedAt);
  await noteReplacedPaidVersion(scope, checkout.quoteVersionId, input.by, input.receivedAt);
  return { ...settled, recorded: true };
}

/** Paid with only a postcode: the clocks for the address, from the moment the money arrived. */
async function chaseServiceAddress(
  scope: BusinessScope,
  checkout: { id: string; jobId: string },
  { receivedAt }: { receivedAt: Date },
) {
  const payload = { jobId: checkout.jobId, checkoutId: checkout.id };
  await enqueueJob(
    scope,
    {
      type: 'booking.address_ask',
      payload,
      dedupeKey: `booking.address_ask:${checkout.id}`,
      runAt: new Date(receivedAt.getTime() + SERVICE_ADDRESS_ASK_AFTER_MS),
    },
    receivedAt,
  );
  await enqueueJob(
    scope,
    { type: 'booking.address_check', payload, dedupeKey: `booking.address_check:${checkout.id}` },
    receivedAt,
  );
}

/**
 * A paid checkout whose quote version has been replaced is Ben's to settle with the customer. The
 * price paid stays. Called when the version is superseded and again when the payment lands, so
 * either order raises the one row.
 */
export async function noteReplacedPaidVersion(
  scope: BusinessScope,
  quoteVersionId: string,
  by: Actor,
  at?: Date,
): Promise<void> {
  const [version] = await scope.tx
    .select({ status: quoteVersions.status })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, quoteVersionId)));
  if (version?.status !== 'superseded') return;
  const paid = await scope.tx
    .select({ id: checkouts.id, jobId: checkouts.jobId, paidAt: checkouts.paidAt })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.quoteVersionId, quoteVersionId),
        eq(checkouts.status, 'paid'),
        isNull(checkouts.unallocatedAt),
      ),
    );
  for (const checkout of paid) {
    await raisePaidVersionReplaced(scope, {
      jobId: checkout.jobId,
      checkoutId: checkout.id,
      by,
      at: checkout.paidAt ?? at,
    });
  }
}

/**
 * The provider refused a checkout's payment. An open checkout is closed as failed, and the answer
 * names the hold it was keeping so the caller can give it up. Null when there is nothing to close.
 */
export async function failCheckout(
  scope: BusinessScope,
  input: { provider: string; providerReference: string; by: Actor },
  now: Date = new Date(),
): Promise<{ checkoutId: string; jobId: string; bookingId: string | null } | null> {
  const checkout = await byPayment(scope, input.provider, input.providerReference);
  if (!checkout || checkout.status !== 'open') return null;
  await close(scope, checkout, 'failed', input.by, now);
  return { checkoutId: checkout.id, jobId: checkout.jobId, bookingId: checkout.bookingId };
}
