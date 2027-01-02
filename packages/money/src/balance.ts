/**
 * The balance at the end of a job, and closing it.
 *
 * One invoice. The balance is what that invoice still has outstanding once the work is finished:
 * a view, with the VAT itemised, not a second invoice row. Presenting it asks the payment provider
 * for that outstanding amount, which includes any extra work the customer accepted. The branded
 * invoice is kept, and the reminder cadence is queued. Sign-off, once the balance is paid, approves the handyman's payout and records the job
 * on the property.
 *
 * Named rules, each in one place:
 *   - due 14 days after presentation (`BALANCE_DUE_DAYS`); an opening balance, that long after Handy
 *     OS asks for it (`openingBalanceDueOn`);
 *   - reminders on days 7, 14 and 21, and a day-30 escalation that sends nothing
 *     (`INVOICE_REMINDER_STEPS`, `CUSTOMER_REMINDER_STEPS`, `BALANCE_ESCALATION_STEP`);
 *   - a reminder's opening words come from the UK date it is sent on against the due date: before
 *     it friendly, on it due today, after it overdue (`reminderLead`);
 *   - an opening balance's first request states no paid amount and no VAT; those stay on the old
 *     invoice (`openingInvoiceBody`);
 *   - which channel, after a stop (`invoiceDeliveryPlan`);
 *   - the PDF is kept in the document store under a token, and the invoice links to it;
 *   - the handyman's pay is an input here. Pay tiers are not built.
 */
import { knownName } from '@handy-os/contracts';
import {
  clearPaymentFailed,
  holdingExceptions,
  raisePaymentFailed,
  serviceAddressOf,
  transitionJobStage,
} from '@handy-os/desk';
import { createHash, randomUUID } from 'node:crypto';
import {
  INVOICE_REMINDER_STEPS,
  invoicePdfPath,
  systemActor,
  type Actor,
  type InvoiceReminderStep,
  type InvoiceTemplateField,
  type JobStage,
  type TurnStatus,
} from '@handy-os/contracts';
import { sendStatuses, customerInputSequence } from '@handy-os/comms';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { addressesOfParty, optOutsExceptReminderRefusals, payerNameOfJob } from '@handy-os/identity';
import { and, asc, eq, inArray, isNotNull, isNull, ne, like, sql } from 'drizzle-orm';
import { balanceInvoice, type BalanceInvoiceView } from './balance-view';
import { payableOnce } from './effects';
import { addDays, formatDate, ukDate } from './dates';
import {
  businessOfInvoicePdfToken,
  invoicePdfStorageKey,
  newInvoicePdfToken,
  type DocumentStore,
} from './document-store';
import { renderDocument } from './render';
import {
  BalanceNotRequestedError,
  JobHasNoPropertyError,
  JobNotCompletableError,
  JobNotDoneError,
  MoneyRuleError,
  NoCompletionPhotoError,
  NotFoundError,
  ServiceAddressRequiredError,
} from './errors';
import { invoiceDeliveryPlan, plannedChannels, strongestOptOut } from './invoice-delivery';
import {
  BALANCE_DUE_DAYS,
  invoiceNumberLabel,
  renderBalanceInvoicePdf,
  type InvoicePdfClaims,
  type InvoicePdfParty,
} from './invoice-pdf';
import { readMoneySetting } from './settings';
import { invoiceBalance, recordCustomerPayment, type RecordedPayment } from './invoices';
import { lockJobMoney } from './job-lock';
import { accountBalance, credit, debit, postEntry } from './ledger';
import { formatPounds, pence } from './pence';
import { approvePayout, type ApprovePayout, type ApprovedPayout } from './payouts';
import type { PaymentProvider, ProviderPayment, ProviderStatus } from './provider';
import { jobStatementFor, loadIssuer } from './statements';

const { documents, invoices, jobs, parties, properties, senderIdentities } = schema;

const DAY_MS = 86_400_000;

const PDF = 'application/pdf';

/** The senders a balance notice leaves under. */
export type BalanceNoticeSender = 'system.invoice' | 'system.invoice_reminder' | 'system.opening_invoice';

/** The three reminders a customer is sent. Day 30 is not one of them. */
export const CUSTOMER_REMINDER_STEPS = [7, 14, 21] as const satisfies readonly InvoiceReminderStep[];
export type CustomerReminderStep = (typeof CUSTOMER_REMINDER_STEPS)[number];

/** The day the unpaid balance is for the operator, with no customer message. */
export const BALANCE_ESCALATION_STEP = 30 satisfies InvoiceReminderStep;

/** The first reminder day. A do-not-contact is on the operator's list from here. */
export const FIRST_REMINDER_DAY = CUSTOMER_REMINDER_STEPS[0];

const READY_TO_FINISH = [
  'accepted',
  'scheduled',
  'in_progress',
  'verifying',
] as const satisfies readonly JobStage[];

/** The last reminder the customer is sent says so. */
const FINAL_REMINDER_STEP = CUSTOMER_REMINDER_STEPS[CUSTOMER_REMINDER_STEPS.length - 1];

/** A reminder's opening words: the UK date it goes on, against the date the balance falls due. */
export function reminderLead(today: string, dueOn: string | null, step: CustomerReminderStep): string {
  const lead = !dueOn || today < dueOn ? 'Friendly reminder' : today === dueOn ? 'Due today' : 'Overdue';
  return step === FINAL_REMINDER_STEP ? `${lead}. Final notice` : lead;
}

export interface BalanceNotice {
  preparedThrough: number;
  kind: 'invoice' | 'reminder';
  step?: CustomerReminderStep;
  invoiceId: string;
  jobId: string;
  toPartyId: string;
  channel: 'email' | 'whatsapp';
  subject: string;
  body: string;
  /** The facts a WhatsApp template's variables are filled from, as the words give them. */
  fields: Record<InvoiceTemplateField, string>;
  idempotencyKey: string;
  sender: BalanceNoticeSender;
}

/** Where the branded PDF is kept, and the API origin its link is served from. */
export interface InvoicePdfDelivery {
  documents: DocumentStore;
  /** e.g. `https://api.example.invalid`. */
  publicBaseUrl: string;
}

/**
 * Sends one notice, on every channel planned for it. Called only after the transaction that decided
 * it has committed.
 */
export type NoticeDelivery = (notices: BalanceNotice[]) => Promise<void>;

/** The start of the idempotency key of every send of one notice, whichever channel carries it. */
const noticeKeyPrefix = (invoiceId: string, step: CustomerReminderStep | null): string =>
  step === null ? `invoice.balance:${invoiceId}:` : `invoice.remind:${invoiceId}:${step}:`;

const NOTICE_KEY = /^(invoice\.balance:([0-9a-f-]{36}):|invoice\.remind:([0-9a-f-]{36}):\d+:)/;

/** How a WhatsApp notice that did not go as free text is sent again: as a template, or by SMS. */
export type NoticeFallback = 'template' | 'sms';

/** The idempotency key of a notice's second attempt on the phone. */
export const noticeFallbackKey = (noticeKey: string, fallback: NoticeFallback): string =>
  `${noticeKey}:${fallback}`;

/** Every send key one notice can write, whichever channels carry it. */
const noticeSendKeys = (prefix: string): string[] => [
  `${prefix}email`,
  `${prefix}whatsapp`,
  noticeFallbackKey(`${prefix}whatsapp`, 'template'),
  noticeFallbackKey(`${prefix}whatsapp`, 'sms'),
];

const UNRESOLVED: readonly TurnStatus[] = ['pending', 'unknown'];

export interface PresentedBalance {
  invoiceId: string;
  jobId: string;
  presentedAt: Date;
  dueOn: string;
  balancePence: number;
  balanceVatPence: number;
  provider: string | null;
  providerReference: string | null;
  payUrl: string | null;
  /** False when the balance was already presented and nothing was written. */
  presented: boolean;
  pdf: Uint8Array;
  /** Where the customer opens the PDF. */
  invoiceUrl: string;
  notices: BalanceNotice[];
}

const isReady = (stage: JobStage): stage is (typeof READY_TO_FINISH)[number] =>
  (READY_TO_FINISH as readonly JobStage[]).includes(stage);

const isCustomerStep = (step: InvoiceReminderStep): step is CustomerReminderStep =>
  (CUSTOMER_REMINDER_STEPS as readonly InvoiceReminderStep[]).includes(step);

const addressLines = (address: unknown, postcode: string | null): string[] => {
  const record = address !== null && typeof address === 'object' ? (address as Record<string, unknown>) : {};
  const lines = ['line1', 'line2', 'town', 'county', 'postcode']
    .map((key) => record[key])
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
  if (postcode && !lines.includes(postcode)) lines.push(postcode);
  return lines;
};

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

async function loadParty(
  scope: BusinessScope,
  jobId: string,
  customerPartyId: string,
  propertyId: string,
): Promise<InvoicePdfParty> {
  const issuer = await loadIssuer(scope);
  const [customer] = await scope.tx
    .select({ displayName: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, customerPartyId)));
  if (!customer) throw new NotFoundError('party', customerPartyId);
  const [property] = await scope.tx
    .select({ address: properties.address, postcode: properties.postcode })
    .from(properties)
    .where(and(eq(properties.businessId, scope.businessId), eq(properties.id, propertyId)));
  if (!property) throw new NotFoundError('property', propertyId);
  const senders = await scope.tx
    .select({ channel: senderIdentities.channel, address: senderIdentities.address })
    .from(senderIdentities)
    .where(and(eq(senderIdentities.businessId, scope.businessId), isNull(senderIdentities.retiredAt)));
  const phone =
    senders.find((row) => row.channel === 'whatsapp')?.address ??
    senders.find((row) => row.channel === 'sms')?.address ??
    null;
  return {
    tradingName: issuer.tradingName,
    legalEntity: issuer.legalEntity,
    vatNumber: issuer.vatNumber,
    phone,
    email: senders.find((row) => row.channel === 'email')?.address ?? null,
    // A payer named on the quote is who the invoice is made out to; it stays the customer's account.
    customerName: (await payerNameOfJob(scope, jobId))?.name ?? knownName(customer.displayName) ?? '',
    addressLines: addressLines(property.address, property.postcode),
  };
}

async function deliveryFor(scope: BusinessScope, customerPartyId: string, send: 'invoice' | 'reminder') {
  const addresses = await addressesOfParty(scope, customerPartyId);
  const optedOut = (await optOutsExceptReminderRefusals(scope, customerPartyId)).filter(
    (optOut) => optOut.scope !== 'call',
  );
  return invoiceDeliveryPlan(
    send,
    {
      email: addresses.some((address) => address.kind === 'email'),
      phone: addresses.some((address) => address.kind === 'phone_e164'),
    },
    strongestOptOut(optedOut.map((optOut) => optOut.scope)),
  );
}

/** The claims the business has actually set. An unset one is absent, so the invoice does not invent it. */
async function invoiceClaims(scope: BusinessScope): Promise<InvoicePdfClaims> {
  const text = async (
    key:
      | 'invoice.public_liability'
      | 'invoice.review_summary'
      | 'invoice.dbs'
      | 'invoice.insured'
      | 'invoice.next_day_slots',
  ) => readMoneySetting(scope, key);
  const liability = await text('invoice.public_liability');
  const review = await text('invoice.review_summary');
  const dbs = await text('invoice.dbs');
  const insured = await text('invoice.insured');
  const nextDay = await text('invoice.next_day_slots');
  return {
    badges: [liability, review, dbs, insured].filter((claim): claim is string => claim !== undefined),
    footer: [nextDay, insured].filter((claim): claim is string => claim !== undefined),
    guarantee: 'If the work is not right, we will put it right at no charge within 12 months of the job.',
  };
}

const invoiceBody = (view: BalanceInvoiceView, label: string, invoiceUrl: string): string => {
  const link = invoiceUrl ? `\n\nYour invoice: ${invoiceUrl}` : '';
  if (view.balancePence === 0) {
    return `Your invoice ${label} for ${formatPounds(view.totalGrossPence)} is paid. Thank you.${link}`;
  }
  const due = view.dueOn ? formatDate(view.dueOn) : 'the date on the invoice';
  const pay = view.payUrl ? `\n\nPay here: ${view.payUrl}` : '';
  return (
    `Your invoice ${label} is ready. ${formatPounds(view.paidPence)} has been paid and ` +
    `${formatPounds(view.balancePence)} is due by ${due}. ` +
    `The VAT inside the balance is ${formatPounds(view.balanceVatPence)}.${pay}${link}`
  );
};

/**
 * The first request for a balance carried over at cutover. Its invoice holds only what the old app
 * had unpaid, with no payment against it and no VAT, while the old invoice stays the tax document.
 * Read as an ordinary invoice it would tell a customer who paid a deposit that nothing was paid, and
 * give a VAT figure the old invoice may contradict, so it states neither amount.
 */
const openingInvoiceBody = (view: BalanceInvoiceView, label: string): string => {
  const due = view.dueOn ? formatDate(view.dueOn) : 'the date on the invoice';
  const pay = view.payUrl ? `\n\nPay here: ${view.payUrl}` : '';
  return (
    `Your balance of ${formatPounds(view.balancePence)} from an earlier invoice is due by ${due}. ` +
    `It is what is left after the payments we have on record. Our reference for it is now ${label}.${pay}`
  );
};

const reminderBody = (
  view: BalanceInvoiceView,
  label: string,
  step: CustomerReminderStep,
  today: string,
): string => {
  const due = view.dueOn ? formatDate(view.dueOn) : 'the date on the invoice';
  const pay = view.payUrl ? `\n\nPay here: ${view.payUrl}` : '';
  return `${reminderLead(today, view.dueOn, step)}. Invoice ${label}: ${formatPounds(view.balancePence)} is still outstanding, due by ${due}.${pay}`;
};

async function noticesFor(
  scope: BusinessScope,
  view: BalanceInvoiceView,
  send:
    | { kind: 'invoice'; invoiceUrl: string }
    | { kind: 'opening' }
    | { kind: 'reminder'; step: CustomerReminderStep; today: string },
  plan: Awaited<ReturnType<typeof deliveryFor>>,
  audit: { by: Actor; at: Date },
): Promise<BalanceNotice[]> {
  const channels = plannedChannels(plan);
  if (
    channels.length === 0 &&
    view.balancePence > 0 &&
    !(send.kind === 'reminder' && plan.suppression === 'do_not_contact')
  )
    await noteBalanceUndelivered(scope, { invoiceId: view.invoiceId, ...audit });
  const label = invoiceNumberLabel(view.number);
  const body =
    send.kind === 'invoice'
      ? invoiceBody(view, label, send.invoiceUrl)
      : send.kind === 'opening'
        ? openingInvoiceBody(view, label)
        : reminderBody(view, label, send.step, send.today);
  const fields: BalanceNotice['fields'] = {
    number: label,
    balance: formatPounds(view.balancePence),
    due_on: view.dueOn ? formatDate(view.dueOn) : '',
    pay_url: view.payUrl ?? '',
  };
  const preparedThrough = await customerInputSequence(scope, view.customerPartyId);
  return channels.map((channel) => ({
    preparedThrough,
    kind: send.kind === 'reminder' ? 'reminder' : 'invoice',
    ...(send.kind === 'reminder' ? { step: send.step } : {}),
    invoiceId: view.invoiceId,
    jobId: view.jobId,
    toPartyId: view.customerPartyId,
    channel,
    subject: `Invoice ${label}`,
    body,
    fields,
    idempotencyKey: `${noticeKeyPrefix(view.invoiceId, send.kind === 'reminder' ? send.step : null)}${channel}`,
    sender:
      send.kind === 'invoice'
        ? 'system.invoice'
        : send.kind === 'opening'
          ? 'system.opening_invoice'
          : 'system.invoice_reminder',
  }));
}

/** The token of a job's invoice PDF, once the balance has been presented. */
export async function invoicePdfTokenOfJob(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [document] = await scope.tx
    .select({ storageKey: documents.storageKey })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        eq(documents.kind, 'invoice_pdf'),
      ),
    )
    .orderBy(asc(documents.createdAt))
    .limit(1);
  const token = document?.storageKey.match(/^invoice-pdf\/(.+)\.pdf$/)?.[1];
  return token && businessOfInvoicePdfToken(token) === scope.businessId ? token : null;
}

/** The PDF a token opens, in this business. Null for a token this business never issued. */
export async function loadInvoicePdf(
  scope: BusinessScope,
  store: DocumentStore,
  token: string,
): Promise<Uint8Array | null> {
  if (businessOfInvoicePdfToken(token) !== scope.businessId) return null;
  const storageKey = invoicePdfStorageKey(token);
  const [document] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.storageKey, storageKey),
        eq(documents.kind, 'invoice_pdf'),
      ),
    );
  if (!document) return null;
  return (await store.get(storageKey))?.bytes ?? null;
}

/**
 * The job and its live invoice, locked, once the balance may be presented. `vouched` is a person's
 * word that the work is done, which stands in for the completion check: the photos, both sign-offs
 * and the cards that hold the invoice are not asked for.
 */
async function completableInvoice(scope: BusinessScope, jobId: string, vouched = false) {
  const [job] = await scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('update');
  if (!job) throw new NotFoundError('job', jobId);
  if (!isReady(job.stage) && job.stage !== 'done' && job.stage !== 'closed') {
    throw new JobNotCompletableError(job.id, job.stage);
  }
  if (!job.propertyId) throw new JobHasNoPropertyError(job.id);
  if (!(await serviceAddressOf(scope, job.id))) throw new ServiceAddressRequiredError(job.id);
  if (!vouched) await requireCompletion(scope, job.id);

  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, job.id), ne(invoices.status, 'void')),
    )
    .for('update');
  if (!invoice) throw new NotFoundError('invoice', jobId);
  return { job, invoice, propertyId: job.propertyId };
}

async function requireCompletion(scope: BusinessScope, jobId: string): Promise<void> {
  const [photos] = await scope.tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        eq(documents.kind, 'after'),
      ),
    )
    .limit(1);
  if (!photos) throw new NoCompletionPhotoError(jobId);
  const [completion] = await scope.tx
    .select()
    .from(schema.jobCompletions)
    .where(
      and(eq(schema.jobCompletions.businessId, scope.businessId), eq(schema.jobCompletions.jobId, jobId)),
    );
  if (completion?.validationStatus !== 'passed' || !completion.customerSignedAt)
    throw new MoneyRuleError('both completion sign-offs and validation are required before invoicing');
  if (await holdingExceptions(scope, jobId)) throw new MoneyRuleError('completion has open exceptions');
}

/**
 * The balance invoice a job would present, read under the same rules `completeJob` applies, so what
 * it refuses is refused here first. Asks no provider and writes nothing.
 */
export async function balanceToPresent(
  scope: BusinessScope,
  input: { jobId: string; vouched?: boolean },
): Promise<BalanceInvoiceView & { stage: JobStage }> {
  const { job, invoice } = await completableInvoice(scope, input.jobId, input.vouched);
  return { ...(await balanceInvoice(scope, invoice.id)), stage: job.stage };
}

/** The balance the provider must be asked for before the job is presented, or null when none is. */
async function balanceToRequest(
  scope: BusinessScope,
  jobId: string,
  vouched?: boolean,
): Promise<{ invoiceId: string; jobId: string; amountPence: number } | null> {
  const { job, invoice } = await completableInvoice(scope, jobId, vouched);
  if (invoice.balancePresentedAt) return null;
  const { balancePence } = await balanceInvoice(scope, invoice.id);
  return balancePence > 0 ? { invoiceId: invoice.id, jobId: job.id, amountPence: balancePence } : null;
}

async function presentBalance(
  scope: BusinessScope,
  input: PresentInput,
  requested: { provider: string; amountPence: number; payment: ProviderPayment | null },
  pdfDelivery: InvoicePdfDelivery,
  at: Date,
): Promise<PresentedBalance> {
  const { job, invoice, propertyId } = await completableInvoice(scope, input.jobId, input.vouched);

  if (isReady(job.stage)) {
    await transitionJobStage(scope, {
      jobId: job.id,
      to: 'done',
      by: input.by,
      evidence: `invoice.balance_presented:${invoice.id}`,
      at,
    });
  }

  const presenting = !invoice.balancePresentedAt;
  if (presenting) {
    const before = await balanceInvoice(scope, invoice.id);
    const dueOn = addDays(ukDate(at), BALANCE_DUE_DAYS);
    let providerFields: {
      balanceProvider: string | null;
      balanceProviderReference: string | null;
      balancePayUrl: string | null;
    } = { balanceProvider: null, balanceProviderReference: null, balancePayUrl: null };
    if (before.balancePence > 0) {
      const { payment } = requested;
      if (!payment || requested.amountPence !== before.balancePence)
        throw new MoneyRuleError(`the balance of invoice ${invoice.id} changed while the provider was asked`);
      providerFields = {
        balanceProvider: requested.provider,
        balanceProviderReference: payment.reference,
        balancePayUrl: payment.payUrl,
      };
    }
    await scope.tx
      .update(invoices)
      .set({ balancePresentedAt: at, balanceDueOn: dueOn, ...providerFields })
      .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  }

  const view = await balanceInvoice(scope, invoice.id);
  if (!view.presentedAt || !view.dueOn) throw new BalanceNotRequestedError(invoice.id);
  const party = await loadParty(scope, job.id, invoice.customerPartyId, propertyId);
  const pdf = await renderBalanceInvoicePdf({
    view,
    party,
    issuedOn: ukDate(view.presentedAt),
    producedAt: view.presentedAt,
    claims: await invoiceClaims(scope),
  });
  let token = presenting ? null : await invoicePdfTokenOfJob(scope, job.id);
  if (presenting) {
    token = newInvoicePdfToken(scope.businessId);
    const storageKey = invoicePdfStorageKey(token);
    await pdfDelivery.documents.put(storageKey, pdf, PDF);
    const documentId = randomUUID();
    await scope.tx.insert(documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'invoice_pdf',
      storageKey,
      durability: pdfDelivery.documents.durability,
      contentHash: sha256(pdf),
      retentionClass: 'financial_record',
      jobId: job.id,
      partyId: invoice.customerPartyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: input.by,
      subjectId: documentId,
      payload: { kind: 'invoice_pdf' },
      idempotencyKey: `document.recorded:invoice_pdf:${invoice.id}`,
      occurredAt: at,
      jobId: job.id,
    });
    await appendEvent(scope, {
      type: 'invoice.balance_presented',
      actor: input.by,
      subjectId: invoice.id,
      payload: { jobId: job.id, balancePence: view.balancePence, dueOn: view.dueOn },
      idempotencyKey: `invoice.balance_presented:${invoice.id}`,
      occurredAt: at,
      jobId: job.id,
      partyId: invoice.customerPartyId,
    });
    if (input.vouched)
      await appendEvent(scope, {
        type: 'invoice.completion_vouched',
        actor: input.by,
        subjectId: invoice.id,
        payload: { jobId: job.id },
        idempotencyKey: `invoice.completion_vouched:${invoice.id}`,
        occurredAt: at,
        jobId: job.id,
        partyId: invoice.customerPartyId,
      });
    if (view.balancePence > 0) {
      for (const step of INVOICE_REMINDER_STEPS) {
        await enqueueJob(
          scope,
          {
            type: 'invoice.remind',
            payload: { invoiceId: invoice.id, step },
            dedupeKey: `invoice.remind:${invoice.id}:${step}`,
            runAt: new Date(view.presentedAt.getTime() + step * DAY_MS),
          },
          at,
        );
      }
    }
  }
  if (!token) throw new NotFoundError('invoice PDF', invoice.id);
  const invoiceUrl = `${pdfDelivery.publicBaseUrl.replace(/\/+$/, '')}${invoicePdfPath(token)}`;
  const plan = await deliveryFor(scope, invoice.customerPartyId, 'invoice');
  const [stored] = await scope.tx
    .select({
      provider: invoices.balanceProvider,
      reference: invoices.balanceProviderReference,
    })
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  return {
    invoiceId: invoice.id,
    jobId: job.id,
    presentedAt: view.presentedAt,
    dueOn: view.dueOn,
    balancePence: view.balancePence,
    balanceVatPence: view.balanceVatPence,
    provider: stored?.provider ?? null,
    providerReference: stored?.reference ?? null,
    payUrl: view.payUrl,
    presented: presenting,
    pdf,
    invoiceUrl,
    notices: await noticesFor(scope, view, { kind: 'invoice', invoiceUrl }, plan, { by: input.by, at }),
  };
}

export interface PresentInput {
  jobId: string;
  by: Actor;
  /**
   * The person in `by` vouches that the work is done, in place of the completion check. Recorded as
   * `invoice.completion_vouched` with the presentation.
   */
  vouched?: boolean;
}

/**
 * Finish the work: move the job to done, present the balance, and hand the invoice to the customer.
 * The send happens after the presentation has committed. Doing it again changes nothing and sends
 * nothing new: the gate keeps the same notice once.
 */
export async function completeJob(
  db: Database,
  context: BusinessContext,
  input: PresentInput,
  deps: {
    provider: PaymentProvider;
    pdf: InvoicePdfDelivery;
    deliver: NoticeDelivery;
    at?: Date;
    /** Where the customer comes back to once she has paid: her quote page. The provider's own, unless given. */
    returnUrl?: string;
  },
): Promise<PresentedBalance> {
  const at = deps.at ?? new Date();
  if (input.vouched && !input.by.startsWith('party:'))
    throw new MoneyRuleError('only a person can vouch that the work is done');
  const asking = await withBusiness(db, context, (scope) =>
    balanceToRequest(scope, input.jobId, input.vouched),
  );
  const payment = asking
    ? await requestBalancePayment(db, deps.provider, context, { ...asking, returnUrl: deps.returnUrl }, at)
    : null;
  const presented = await withBusiness(db, context, (scope) =>
    presentBalance(
      scope,
      input,
      { provider: deps.provider.name, amountPence: asking?.amountPence ?? 0, payment },
      deps.pdf,
      at,
    ),
  );
  await deps.deliver(presented.notices);
  return presented;
}

/**
 * The shared provider request for a job's outstanding invoice balance, keyed as a payable before it is
 * put up (`payableOnce`): one balance of one invoice, one link.
 */
async function requestBalancePayment(
  db: Database,
  provider: PaymentProvider,
  context: BusinessContext,
  asking: { invoiceId: string; jobId: string; amountPence: number; returnUrl?: string },
  at: Date,
): Promise<ProviderPayment> {
  const key = `balance:${asking.invoiceId}:${asking.amountPence}`;
  return payableOnce(
    db,
    context,
    {
      key,
      subjectRef: `invoice:${asking.invoiceId}`,
      amountPence: asking.amountPence,
      provider: provider.name,
      at,
    },
    () =>
      provider.requestPayment({
        idempotencyKey: key,
        businessId: context.businessId,
        amountPence: asking.amountPence,
        currency: 'GBP',
        invoiceId: asking.invoiceId,
        jobId: asking.jobId,
        ...(asking.returnUrl ? { returnUrl: asking.returnUrl } : {}),
      }),
  );
}

/** Which of these invoices hold an unpaid balance moved over from the old app. */
export async function openingInvoiceIds(
  scope: BusinessScope,
  invoiceIds: readonly string[],
): Promise<Set<string>> {
  if (!invoiceIds.length) return new Set();
  const rows = await scope.tx
    .select({ invoiceId: schema.events.subjectId })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        inArray(schema.events.subjectId, [...invoiceIds]),
        eq(schema.events.type, 'invoice.issued'),
        like(schema.events.idempotencyKey, 'cutover:invoices:%'),
      ),
    );
  return new Set(rows.map((row) => row.invoiceId));
}

const isOpeningInvoice = async (scope: BusinessScope, invoiceId: string) =>
  (await openingInvoiceIds(scope, [invoiceId])).has(invoiceId);

export interface VoidedOpeningInvoice {
  invoiceId: string;
  jobId: string;
  number: number;
  /** What stopped being owed. */
  balancePence: number;
  /** False when it was void already, and nothing was written. */
  voided: boolean;
}

export interface VoidOpeningInvoice {
  invoiceId: string;
  by: Actor;
  at: Date;
  /**
   * The provider's answer when asked to withdraw the invoice's pay link (`cancelPayment` on its
   * `balanceProviderReference`). Needed when a link was requested, so a void never leaves the customer
   * a link they could still pay.
   */
  withdrawn?: { reference: string; status: ProviderStatus };
}

/**
 * A person decides nobody owes a balance carried over from the old app: its deposit was refunded, or
 * it was a test. The invoice becomes void, so it leaves the operator's list and its reminders send
 * nothing, and its opening entry is reversed, so the receivable and the owner equity it raised are
 * gone. Refused, writing nothing, for an invoice Handy OS issued itself, one with any payment against
 * it (reconciled by hand), and one whose pay link the provider has not withdrawn.
 */
export async function voidOpeningInvoice(
  scope: BusinessScope,
  input: VoidOpeningInvoice,
): Promise<VoidedOpeningInvoice> {
  const [found] = await scope.tx
    .select({ jobId: invoices.jobId })
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, input.invoiceId)));
  if (!found) throw new NotFoundError('invoice', input.invoiceId);
  await lockJobMoney(scope, found.jobId);
  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, input.invoiceId)))
    .for('update');
  if (!invoice) throw new NotFoundError('invoice', input.invoiceId);
  const answer = { invoiceId: invoice.id, jobId: invoice.jobId, number: invoice.number };
  if (!(await isOpeningInvoice(scope, invoice.id)))
    throw new MoneyRuleError('only a balance carried over from the old app is voided here');
  if (invoice.status === 'void') return { ...answer, balancePence: 0, voided: false };
  const { paidPence } = await invoiceBalance(scope, invoice.id);
  if (paidPence > 0 || invoice.status !== 'open')
    throw new MoneyRuleError('this invoice has payments against it: reconcile it by hand');
  const link = invoice.balanceProviderReference;
  const withdrawn =
    input.withdrawn?.reference === link &&
    (input.withdrawn.status === 'cancelled' || input.withdrawn.status === 'failed');
  if (link && !withdrawn)
    throw new MoneyRuleError(
      'its pay link is out with the customer, who could still pay it: withdraw it first',
    );
  const balancePence = invoice.totalGrossPence;
  // The import raised exactly this receivable against owner equity; anything less on the job means
  // the books moved some other way, and a reversal would leave them wrong.
  if ((await accountBalance(scope, 'accounts_receivable', { jobId: invoice.jobId })) < balancePence)
    throw new MoneyRuleError(
      'the ledger holds less receivable for this job than the invoice: reconcile it by hand',
    );
  await scope.tx
    .update(invoices)
    .set({ status: 'void' })
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  await appendEvent(scope, {
    type: 'invoice.voided',
    actor: input.by,
    subjectId: invoice.id,
    payload: { jobId: invoice.jobId, balancePence, payLinkWithdrawn: Boolean(link) },
    idempotencyKey: `invoice.voided:${invoice.id}`,
    occurredAt: input.at,
    jobId: invoice.jobId,
    partyId: invoice.customerPartyId,
  });
  await postEntry(scope, {
    kind: 'adjustment',
    jobId: invoice.jobId,
    occurredAt: input.at,
    by: input.by,
    idempotencyKey: `invoice.voided:opening:${invoice.id}`,
    postings: [debit('owner_equity', balancePence), credit('accounts_receivable', balancePence)],
  });
  return { ...answer, balancePence, voided: true };
}

/**
 * When a balance carried across at cutover falls due, counted from the UK day Handy OS records or
 * asks for it. The old app marked an invoice sent even when the send was refused or failed, so its
 * due date may never have reached the customer: they get the full term, or a later date already set.
 */
export function openingBalanceDueOn(from: string, earlierDueOn: string | null): string {
  const fullTerm = addDays(from, BALANCE_DUE_DAYS);
  return earlierDueOn && earlierDueOn > fullTerm ? earlierDueOn : fullTerm;
}

export interface OpeningInvoice {
  /** The same on every run of the import, so a second run finds the invoice the first wrote. */
  invoiceId: string;
  /** The old app's id for the invoice, which keys its event and its opening entry. */
  sourceId: string;
  jobId: string;
  customerPartyId: string;
  balancePence: number;
  dueOn: string;
  /** When the business moved over from the old app: the balance counts as presented then. */
  cutoverAt: Date;
}

/**
 * Carry over an unpaid balance from the old app, as the cutover import does (tools/cutover/import.ts):
 * one zero-VAT line for the balance, presented at cutover, and raised on the ledger against owner
 * equity, because the sale and its VAT are in the old app's books. Its `cutover:invoices:` event is
 * how `openingInvoiceIds` knows it later. Written once: the importer looks for the source invoice
 * before it calls this.
 */
export async function recordOpeningInvoice(scope: BusinessScope, input: OpeningInvoice): Promise<void> {
  const balance = pence(input.balancePence, 'balance');
  if (balance < 1) throw new MoneyRuleError('a carried-over balance owes something');
  const by = systemActor('cutover');
  const [last] = await scope.tx
    .select({ n: sql<number>`coalesce(max(${invoices.number}), 0)::int` })
    .from(invoices)
    .where(eq(invoices.businessId, scope.businessId));
  await scope.tx.insert(invoices).values({
    id: input.invoiceId,
    businessId: scope.businessId,
    jobId: input.jobId,
    customerPartyId: input.customerPartyId,
    number: (last?.n ?? 0) + 1,
    lines: [
      { category: 'general_repairs', kind: 'labour', grossPence: balance, vatRate: 'zero', vatRateBps: 0 },
    ],
    paymentOption: 'deposit_then_balance',
    totalGrossPence: balance,
    vatPence: 0,
    dueOnAcceptancePence: 0,
    cisInScope: false,
    balanceDueOn: input.dueOn,
    balancePresentedAt: input.cutoverAt,
  });
  await appendEvent(scope, {
    type: 'invoice.issued',
    actor: by,
    subjectId: input.invoiceId,
    payload: {
      jobId: input.jobId,
      paymentOption: 'deposit_then_balance',
      totalGrossPence: balance,
      vatPence: 0,
      dueOnAcceptancePence: 0,
      cisInScope: false,
    },
    idempotencyKey: `cutover:invoices:${input.sourceId}`,
  });
  await postEntry(scope, {
    kind: 'adjustment',
    jobId: input.jobId,
    occurredAt: input.cutoverAt,
    by,
    idempotencyKey: `cutover:opening:${input.sourceId}`,
    postings: [debit('accounts_receivable', balance), credit('owner_equity', balance)],
  });
}

export interface OpeningBalanceResult {
  invoiceId: string;
  jobId: string;
  balancePence: number;
  outcome: 'would_send' | 'linked' | 'already_linked' | 'opted_out' | 'nothing_due';
  channels: Array<'email' | 'whatsapp'>;
  pendingNotice: boolean;
}

async function openingNoticePending(scope: BusinessScope, invoiceId: string): Promise<boolean> {
  const keys = [null, ...CUSTOMER_REMINDER_STEPS].flatMap((step) =>
    noticeSendKeys(noticeKeyPrefix(invoiceId, step)),
  );
  return (await sendStatuses(scope, keys)).some((status) => UNRESOLVED.includes(status));
}

/** A repeatable cutover pass, or Ben's action for one opening invoice. Preview has no side effects. */
export async function requestOpeningBalances(
  db: Database,
  context: BusinessContext,
  input: { by: Actor; invoiceId?: string; dryRun: boolean },
  deps: { provider: PaymentProvider; deliver: NoticeDelivery; at?: Date },
): Promise<OpeningBalanceResult[]> {
  const at = deps.at ?? new Date();
  const ids = await withBusiness(db, context, async (scope) => {
    const rows = await scope.tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(
        and(
          eq(invoices.businessId, scope.businessId),
          ...(input.invoiceId ? [eq(invoices.id, input.invoiceId)] : []),
        ),
      )
      .orderBy(asc(invoices.id));
    const found: string[] = [];
    for (const row of rows) if (await isOpeningInvoice(scope, row.id)) found.push(row.id);
    if (input.invoiceId && !found.length) throw new NotFoundError('opening invoice', input.invoiceId);
    return found;
  });
  const results: OpeningBalanceResult[] = [];
  for (const invoiceId of ids) {
    const inspect = async (scope: BusinessScope) => {
      const [invoice] = await scope.tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoiceId)))
        .for('update');
      if (!invoice) throw new NotFoundError('invoice', invoiceId);
      const view = await balanceInvoice(scope, invoiceId);
      const optedOut = (await optOutsExceptReminderRefusals(scope, invoice.customerPartyId)).some(
        (optOut) => optOut.scope !== 'call',
      );
      const plan = await deliveryFor(scope, invoice.customerPartyId, 'invoice');
      const result: OpeningBalanceResult = {
        invoiceId,
        jobId: invoice.jobId,
        balancePence: view.balancePence,
        outcome:
          invoice.status !== 'open' || view.balancePence === 0
            ? 'nothing_due'
            : optedOut
              ? 'opted_out'
              : invoice.balancePayUrl
                ? 'already_linked'
                : 'would_send',
        channels: optedOut ? [] : plannedChannels(plan),
        pendingNotice: await openingNoticePending(scope, invoiceId),
      };
      return { invoice, view, plan, result };
    };
    const before = await withBusiness(db, context, inspect);
    if (input.dryRun || !['would_send', 'already_linked'].includes(before.result.outcome)) {
      results.push(before.result);
      continue;
    }
    const payment =
      before.result.outcome === 'would_send'
        ? await requestBalancePayment(
            db,
            deps.provider,
            context,
            { invoiceId, jobId: before.invoice.jobId, amountPence: before.view.balancePence },
            at,
          )
        : null;
    const committed = await withBusiness(db, context, async (scope) => {
      const current = await inspect(scope);
      if (!['would_send', 'already_linked'].includes(current.result.outcome))
        return { result: current.result, notices: [] };
      if (!current.invoice.balancePayUrl) {
        if (!payment || current.view.balancePence !== before.view.balancePence)
          throw new MoneyRuleError('opening balance changed while the provider was asked');
        const dueOn = openingBalanceDueOn(ukDate(at), current.view.dueOn);
        await scope.tx
          .update(invoices)
          .set({
            balanceProvider: deps.provider.name,
            balanceProviderReference: payment.reference,
            balancePayUrl: payment.payUrl,
            balancePresentedAt: at,
            balanceDueOn: dueOn,
          })
          .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoiceId)));
        await appendEvent(scope, {
          type: 'invoice.balance_presented',
          actor: input.by,
          subjectId: invoiceId,
          payload: {
            jobId: current.invoice.jobId,
            balancePence: current.view.balancePence,
            dueOn,
          },
          idempotencyKey: `invoice.balance_presented:${invoiceId}`,
          occurredAt: at,
          jobId: current.invoice.jobId,
          partyId: current.invoice.customerPartyId,
        });
        for (const step of INVOICE_REMINDER_STEPS)
          await enqueueJob(
            scope,
            {
              type: 'invoice.remind',
              payload: { invoiceId, step },
              dedupeKey: `invoice.remind:${invoiceId}:${step}`,
              runAt: new Date(at.getTime() + step * DAY_MS),
            },
            at,
          );
        current.result.outcome = 'linked';
      }
      const view = await balanceInvoice(scope, invoiceId);
      return {
        result: current.result,
        notices: await noticesFor(scope, view, { kind: 'opening' }, current.plan, { by: input.by, at }),
      };
    });
    await deps.deliver(committed.notices);
    committed.result.pendingNotice = await withBusiness(db, context, (scope) =>
      openingNoticePending(scope, invoiceId),
    );
    results.push(committed.result);
  }
  return results;
}

export type BalanceSettlement =
  | { outcome: 'recorded'; payment: RecordedPayment }
  | { outcome: 'nothing_due' }
  | { outcome: 'pending' }
  | { outcome: 'failed' }
  | { outcome: 'cancelled' };

/**
 * Record the balance if the provider has taken it. `payment` is the provider's answer for the
 * invoice's balance reference, asked for before the transaction. Pending, failed and cancelled
 * payments are not posted. A balance that was nothing (paid in full) has nothing to settle. The same
 * success posted twice changes nothing.
 */
export async function settleBalancePayment(
  scope: BusinessScope,
  input: { invoiceId: string; by: Actor; provider: string; payment: ProviderPayment | null },
): Promise<BalanceSettlement> {
  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, input.invoiceId)))
    .for('update');
  if (!invoice) throw new NotFoundError('invoice', input.invoiceId);
  const view = await balanceInvoice(scope, invoice.id);
  if (!invoice.balanceProviderReference) {
    if (view.balancePence === 0) return { outcome: 'nothing_due' };
    throw new BalanceNotRequestedError(invoice.id);
  }
  if (invoice.balanceProvider !== input.provider) {
    throw new MoneyRuleError(`invoice ${invoice.id} asked ${invoice.balanceProvider} for the balance`);
  }
  const { payment } = input;
  if (payment?.reference !== invoice.balanceProviderReference) throw new BalanceNotRequestedError(invoice.id);
  if (payment.status === 'pending') return { outcome: 'pending' };
  if (payment.status === 'failed') return { outcome: 'failed' };
  if (payment.status === 'cancelled') return { outcome: 'cancelled' };
  if (!payment.succeededAt) throw new MoneyRuleError(`payment ${payment.reference} succeeded without a time`);
  return {
    outcome: 'recorded',
    payment: await recordCustomerPayment(scope, {
      invoiceId: invoice.id,
      amountPence: payment.amountPence,
      provider: invoice.balanceProvider,
      providerReference: payment.reference,
      receivedAt: payment.succeededAt,
      by: input.by,
    }),
  };
}

/**
 * A balance payment's outcome as the provider reports it. `succeeded` carries the provider's answer for
 * the balance reference, asked before the transaction (`null` when it was not asked).
 */
export type BalanceProviderEvent =
  | { kind: 'succeeded'; provider: string; payment: ProviderPayment | null }
  | { kind: 'failed' }
  | { kind: 'expired' };

export type BalanceOutcome =
  | { outcome: 'failed'; card: 'raised' | 'cleared' }
  | { outcome: 'expired' }
  | { outcome: 'settled'; settlement: BalanceSettlement };

/**
 * Apply a balance payment's outcome to its invoice. The payment webhook and the journey door both call
 * it, so a journey plays what the provider's report does.
 *
 * A failure raises Ben's card for the balance still owed, or clears the card when nothing is owed (a late
 * failure after the balance was paid). A success records the balance and clears the card once the invoice
 * is paid. An expiry moves nothing. The invoice row is locked for the whole call.
 */
export async function applyBalanceOutcome(
  scope: BusinessScope,
  input: { invoiceId: string; by: Actor; at: Date; event: BalanceProviderEvent },
): Promise<BalanceOutcome> {
  const [invoice] = await scope.tx
    .select({ jobId: invoices.jobId, reference: invoices.balanceProviderReference })
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, input.invoiceId)))
    .for('update');
  if (!invoice) throw new NotFoundError('invoice', input.invoiceId);
  const { event, by, at } = input;
  if (event.kind === 'expired') return { outcome: 'expired' };
  if (event.kind === 'failed') {
    if (!invoice.reference) throw new BalanceNotRequestedError(input.invoiceId);
    const { outstandingPence } = await invoiceBalance(scope, input.invoiceId);
    if (outstandingPence > 0) {
      await raisePaymentFailed(scope, {
        jobId: invoice.jobId,
        stage: 'balance',
        amountPence: outstandingPence,
        paymentKey: invoice.reference,
        by,
        at,
      });
      return { outcome: 'failed', card: 'raised' };
    }
    await clearPaymentFailed(scope, { jobId: invoice.jobId, stage: 'balance', by, at });
    return { outcome: 'failed', card: 'cleared' };
  }
  const settlement = await settleBalancePayment(scope, {
    invoiceId: input.invoiceId,
    by,
    provider: event.provider,
    payment: event.payment,
  });
  const [after] = await scope.tx
    .select({ status: invoices.status })
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, input.invoiceId)));
  if (after?.status === 'paid')
    await clearPaymentFailed(scope, { jobId: invoice.jobId, stage: 'balance', by, at });
  return { outcome: 'settled', settlement };
}

export interface ReminderResult {
  sent: number;
  /** Why nothing was sent, when `sent` is 0. */
  skipped: 'not_open' | 'escalation' | 'suppressed' | null;
}

/**
 * Run one queued reminder. Day 30 sends nothing. A paid invoice sends nothing. A do-not-contact
 * sends nothing. Not yet presented is a bug in the queue, so it throws and the job is tried again.
 */
export async function runInvoiceReminder(
  db: Database,
  context: BusinessContext,
  input: { invoiceId: string; step: InvoiceReminderStep; now: Date },
  deps: { deliver: NoticeDelivery },
): Promise<ReminderResult> {
  const decided = await withBusiness(db, context, async (scope) => {
    const [invoice] = await scope.tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, input.invoiceId)));
    if (!invoice) throw new NotFoundError('invoice', input.invoiceId);
    if (!invoice.balancePresentedAt) {
      throw new Error(`invoice ${invoice.id} balance has not been presented`);
    }
    const view = await balanceInvoice(scope, invoice.id);
    if (invoice.status !== 'open' || view.balancePence === 0)
      return { notices: [], skipped: 'not_open' as const };
    if (input.step === BALANCE_ESCALATION_STEP) return { notices: [], skipped: 'escalation' as const };
    if (!isCustomerStep(input.step)) return { notices: [], skipped: 'escalation' as const };
    if (
      (await isOpeningInvoice(scope, invoice.id)) &&
      (await optOutsExceptReminderRefusals(scope, invoice.customerPartyId)).some(
        (optOut) => optOut.scope !== 'call',
      )
    )
      return { notices: [], skipped: 'suppressed' as const };
    const plan = await deliveryFor(scope, invoice.customerPartyId, 'reminder');
    const notices = await noticesFor(
      scope,
      view,
      { kind: 'reminder', step: input.step, today: ukDate(input.now) },
      plan,
      { by: systemActor('invoice_reminder'), at: input.now },
    );
    if (await isOpeningInvoice(scope, invoice.id))
      for (const notice of notices) notice.sender = 'system.opening_invoice';
    return { notices, skipped: notices.length === 0 ? ('suppressed' as const) : null };
  });
  await deps.deliver(decided.notices);
  return { sent: decided.notices.length, skipped: decided.skipped };
}

export interface SignedOff {
  payout: ApprovedPayout;
  /** The handyman's job statement, as the words he reads. */
  statement: string;
  /** False when the job was already closed. */
  closed: boolean;
}

/**
 * Sign the job off. The payout is approved (completion photos and the balance paid) and his job
 * statement is produced, including the Construction Industry Scheme deduction when the job is in
 * scope. The job then moves from done to closed, which is how it is recorded on the property.
 */
export async function signOffJob(scope: BusinessScope, input: ApprovePayout): Promise<SignedOff> {
  const [job] = await scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('update');
  if (!job) throw new NotFoundError('job', input.jobId);
  if (job.stage !== 'done' && job.stage !== 'closed') throw new JobNotDoneError(job.id, job.stage);
  const payout = await approvePayout(scope, input);
  const statement = renderDocument(await jobStatementFor(scope, payout.payoutId));
  if (job.stage === 'closed') return { payout, statement, closed: false };
  await transitionJobStage(scope, {
    jobId: job.id,
    to: 'closed',
    by: input.by,
    evidence: `payout.approved:${payout.payoutId}`,
    at: input.signedOffAt,
    columns: { closedAt: input.signedOffAt },
  });
  return { payout, statement, closed: true };
}

export interface RecordedJob {
  jobId: string;
  closedAt: Date;
}

/** The jobs recorded on a property: the ones signed off there. */
export async function jobsRecordedOnProperty(
  scope: BusinessScope,
  propertyId: string,
): Promise<RecordedJob[]> {
  const rows = await scope.tx
    .select({ jobId: jobs.id, closedAt: jobs.closedAt })
    .from(jobs)
    .where(
      and(eq(jobs.businessId, scope.businessId), eq(jobs.propertyId, propertyId), eq(jobs.stage, 'closed')),
    )
    .orderBy(asc(jobs.closedAt), asc(jobs.id));
  return rows.flatMap((row) => (row.closedAt ? [{ jobId: row.jobId, closedAt: row.closedAt }] : []));
}

export type BalanceExceptionReason = 'undelivered' | 'no_payment_link' | 'do_not_contact' | 'day_30';

/**
 * The invoice or a reminder reached the customer on no channel planned for it. Recorded once. A
 * later success does not wipe it: the operator still has the balance to collect.
 */
export async function noteBalanceUndelivered(
  scope: BusinessScope,
  input: { invoiceId: string; by: Actor; at: Date },
): Promise<{ noted: boolean }> {
  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, input.invoiceId)))
    .for('update');
  if (!invoice) throw new NotFoundError('invoice', input.invoiceId);
  if (invoice.balanceUndeliveredAt) return { noted: false };
  await scope.tx
    .update(invoices)
    .set({ balanceUndeliveredAt: input.at })
    .where(and(eq(invoices.businessId, scope.businessId), eq(invoices.id, invoice.id)));
  await appendEvent(scope, {
    type: 'invoice.notice_undelivered',
    actor: input.by,
    subjectId: invoice.id,
    payload: { jobId: invoice.jobId },
    idempotencyKey: `invoice.notice_undelivered:${invoice.id}`,
    occurredAt: input.at,
    jobId: invoice.jobId,
  });
  return { noted: true };
}

/**
 * A send of a balance notice did not go, at once or when the provider reported it later. The notice
 * is judged as a whole: its invoice is noted undelivered only when no channel planned for it was
 * sent, delivered or is still with the provider. A send that is not a balance notice is not money's.
 */
export async function noteBalanceNoticeUnreached(
  scope: BusinessScope,
  input: { idempotencyKey: string | null; by: Actor; at: Date },
): Promise<{ noted: boolean }> {
  const found = input.idempotencyKey ? NOTICE_KEY.exec(input.idempotencyKey) : null;
  if (!found) return { noted: false };
  const statuses = await sendStatuses(scope, noticeSendKeys(found[1]!));
  if (statuses.some((status) => UNRESOLVED.includes(status) || status === 'sent' || status === 'delivered'))
    return { noted: false };
  return noteBalanceUndelivered(scope, {
    invoiceId: (found[2] ?? found[3])!,
    by: input.by,
    at: input.at,
  });
}

export interface BalanceException {
  invoiceId: string;
  jobId: string;
  balancePence: number;
  presentedAt: Date;
  daysSincePresented: number;
  reason: BalanceExceptionReason;
}

/**
 * Unpaid balances a person should see. One whose notice reached the customer on no channel it was
 * meant for is here at once, and so is one presented with no link to pay through (a balance carried
 * across at cutover), because no reminder can be sent for it. A do-not-contact is here from the first reminder day, because the reminders were not
 * sent. Everyone else is here from day 30, when the cadence stops writing to the customer. Names are
 * not on this list.
 */
export async function balanceExceptions(scope: BusinessScope, now: Date): Promise<BalanceException[]> {
  const open = await scope.tx
    .select()
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, scope.businessId),
        eq(invoices.status, 'open'),
        isNotNull(invoices.balancePresentedAt),
      ),
    )
    .orderBy(asc(invoices.balancePresentedAt), asc(invoices.id));
  const found: BalanceException[] = [];
  for (const invoice of open) {
    const view = await balanceInvoice(scope, invoice.id);
    if (view.balancePence === 0 || !view.presentedAt) continue;
    const daysSincePresented = Math.floor((now.getTime() - view.presentedAt.getTime()) / DAY_MS);
    const optedOut = (await optOutsExceptReminderRefusals(scope, invoice.customerPartyId)).filter(
      (optOut) => optOut.scope !== 'call',
    );
    const stopped = strongestOptOut(optedOut.map((optOut) => optOut.scope));
    const remindersSuppressed =
      stopped === 'all' || (optedOut.length > 0 && (await isOpeningInvoice(scope, invoice.id)));
    const reason: BalanceExceptionReason | null = invoice.balanceUndeliveredAt
      ? 'undelivered'
      : !invoice.balancePayUrl
        ? 'no_payment_link'
        : remindersSuppressed && daysSincePresented >= FIRST_REMINDER_DAY
          ? 'do_not_contact'
          : daysSincePresented >= BALANCE_ESCALATION_STEP
            ? 'day_30'
            : null;
    if (!reason) continue;
    found.push({
      invoiceId: invoice.id,
      jobId: invoice.jobId,
      balancePence: view.balancePence,
      presentedAt: view.presentedAt,
      daysSincePresented,
      reason,
    });
  }
  return found;
}
