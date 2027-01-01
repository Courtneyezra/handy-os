/**
 * What the money tests share: a fresh job to charge for, the lines of a small quote, and the steps
 * that take a job to sign-off. Everyone and everything here is invented.
 */
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_DEPOSIT_PERCENT,
  DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
  LANDLORD_AGREEMENT,
  partyActor,
  systemActor,
  type PaymentOption,
  type PricedLine,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { completeCardPage, openCardPage, startPlan } from './landlord-plan';
import { createFakePaymentProvider, type FakePaymentProvider } from './provider';
import { issueInvoice, recordCustomerPayment, type IssuedInvoice } from './invoices';
import { credit, debit, postEntry } from './ledger';
import { paymentTermsOf, type PaymentTerms } from './payment-terms';
import { setMoneySetting, setVatRegistration } from './settings';
import { pricedLine } from './vat';

export const TEST = systemActor('test');

/** The terms a business has before it sets its own: all of the materials and 30% of the labour, 3% off in full. */
export const TEST_PAYMENT_TERMS: PaymentTerms = paymentTermsOf(
  DEFAULT_DEPOSIT_PERCENT,
  DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
);

/** £86 of labour and £15 of materials: a repair within the Construction Industry Scheme. */
export const REPAIR_LINES: PricedLine[] = [
  pricedLine('general_repairs', 'labour', 8600),
  pricedLine('general_repairs', 'materials', 1500),
];
/** The same money for work outside the scheme: putting up blinds. */
export const BLINDS_LINES: PricedLine[] = [
  pricedLine('curtain_blind_fitting', 'labour', 8600),
  pricedLine('curtain_blind_fitting', 'materials', 1500),
];

/** A new job for the seeded customer, with a handyman assigned to it. */
export async function newJob(
  scope: BusinessScope,
  seeded: SeededBusiness,
  contractorPartyId: string = seeded.parties.contractor,
): Promise<string> {
  const jobId = randomUUID();
  await scope.tx.insert(schema.jobs).values({
    id: jobId,
    businessId: scope.businessId,
    objectiveId: seeded.objectiveId,
    propertyId: seeded.propertyId,
    customerPartyId: seeded.parties.customer,
    stage: 'accepted',
  });
  await appendEvent(scope, {
    type: 'job.created',
    actor: TEST,
    subjectId: jobId,
    payload: { objectiveId: seeded.objectiveId, stage: 'accepted' },
    idempotencyKey: `test:job.created:${jobId}`,
    jobId,
  });
  const assignmentId = randomUUID();
  await scope.tx
    .insert(schema.assignments)
    .values({ id: assignmentId, businessId: scope.businessId, jobId, contractorPartyId, role: 'lead' });
  await appendEvent(scope, {
    type: 'assignment.made',
    actor: TEST,
    subjectId: assignmentId,
    payload: { jobId, contractorPartyId, role: 'lead' },
    idempotencyKey: `test:assignment.made:${assignmentId}`,
    jobId,
  });
  return jobId;
}

/** A completion photo on the job's file. */
export async function addCompletionPhoto(scope: BusinessScope, jobId: string): Promise<void> {
  const id = randomUUID();
  await scope.tx.insert(schema.documents).values({
    id,
    businessId: scope.businessId,
    kind: 'after',
    storageKey: `test/${id}.jpg`,
    durability: 'local_only',
    retentionClass: 'job_record',
    jobId,
  });
  await appendEvent(scope, {
    type: 'document.recorded',
    actor: TEST,
    subjectId: id,
    payload: { kind: 'after' },
    idempotencyKey: `test:document.recorded:${id}`,
    jobId,
  });
}

/** What a carried-over balance owes: £120. */
export const CARRIED_OVER_PENCE = 12_000;

/**
 * An unpaid balance as the cutover import carries one over from the old app (tools/cutover/import.ts):
 * one zero-VAT line, presented at cutover, recognised by its importer event, and raised on the ledger
 * against owner equity.
 */
export async function carriedOverInvoice(
  scope: BusinessScope,
  seeded: SeededBusiness,
  customerPartyId: string = seeded.parties.customer,
): Promise<{ jobId: string; invoiceId: string }> {
  const balance = CARRIED_OVER_PENCE;
  const cutoverAt = new Date('2026-11-16T09:00:00Z');
  const jobId = await newJob(scope, { ...seeded, parties: { ...seeded.parties, customer: customerPartyId } });
  const invoiceId = randomUUID();
  const [last] = await scope.tx
    .select({ number: sql<number>`coalesce(max(${schema.invoices.number}), 0)::int` })
    .from(schema.invoices)
    .where(eq(schema.invoices.businessId, scope.businessId));
  await scope.tx.insert(schema.invoices).values({
    id: invoiceId,
    businessId: scope.businessId,
    jobId,
    customerPartyId,
    number: (last?.number ?? 0) + 1,
    lines: [
      { category: 'general_repairs', kind: 'labour', grossPence: balance, vatRate: 'zero', vatRateBps: 0 },
    ],
    paymentOption: 'deposit_then_balance',
    totalGrossPence: balance,
    vatPence: 0,
    dueOnAcceptancePence: 0,
    cisInScope: false,
    balanceDueOn: '2026-11-30',
    balancePresentedAt: cutoverAt,
  });
  await appendEvent(scope, {
    type: 'invoice.issued',
    actor: TEST,
    subjectId: invoiceId,
    payload: {
      jobId,
      paymentOption: 'deposit_then_balance',
      totalGrossPence: balance,
      vatPence: 0,
      dueOnAcceptancePence: 0,
      cisInScope: false,
    },
    idempotencyKey: `cutover:invoices:${invoiceId}`,
  });
  await postEntry(scope, {
    kind: 'adjustment',
    jobId,
    occurredAt: cutoverAt,
    by: TEST,
    idempotencyKey: `cutover:opening:${invoiceId}`,
    postings: [debit('accounts_receivable', balance), credit('owner_equity', balance)],
  });
  return { jobId, invoiceId };
}

/** Put the business on a VAT footing: unregistered, standard accounting, or the Flat Rate Scheme at 9.5%. */
export async function useVat(
  scope: BusinessScope,
  scheme: 'not_registered' | 'standard' | 'flat_rate',
): Promise<void> {
  await setVatRegistration(scope, {
    vatNumber: scheme === 'not_registered' ? null : 'GB000000000',
    by: TEST,
  });
  if (scheme === 'not_registered') return;
  await setMoneySetting(scope, 'vat.scheme', scheme, TEST);
  if (scheme === 'flat_rate') await setMoneySetting(scope, 'vat.flat_rate_bps', 950, TEST);
}

let payments = 0;
/** A customer payment against an invoice, as the provider would report it. */
export const pay = (scope: BusinessScope, invoiceId: string, amountPence: number, receivedAt: Date) =>
  recordCustomerPayment(scope, {
    invoiceId,
    amountPence,
    provider: 'fake',
    providerReference: `test_pay_${++payments}_${randomUUID()}`,
    receivedAt,
    by: TEST,
  });

export interface SignedOffJob {
  jobId: string;
  invoice: IssuedInvoice;
}

/** A job taken all the way to sign-off: invoiced, deposit and balance paid, completion photo on file. */
export async function signedOffJob(
  scope: BusinessScope,
  seeded: SeededBusiness,
  options: {
    lines?: PricedLine[];
    contractorPartyId?: string;
    paymentOption?: PaymentOption;
    paidAt?: Date;
  } = {},
): Promise<SignedOffJob> {
  const paidAt = options.paidAt ?? new Date('2026-10-12T10:00:00Z');
  const jobId = await newJob(scope, seeded, options.contractorPartyId);
  const invoice = await issueInvoice(scope, {
    jobId,
    lines: options.lines ?? REPAIR_LINES,
    paymentOption: options.paymentOption ?? 'deposit_then_balance',
    by: TEST,
  });
  await pay(scope, invoice.invoiceId, invoice.dueOnAcceptancePence, paidAt);
  if (invoice.balancePence > 0) await pay(scope, invoice.invoiceId, invoice.balancePence, paidAt);
  await addCompletionPhoto(scope, jobId);
  return { jobId, invoice };
}

/** Fixture at the customer-invoice boundary: both invented parties signed and validation passed. */
export async function addValidatedCompletion(scope: BusinessScope, jobId: string): Promise<void> {
  const [job] = await scope.tx
    .select()
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  const [lead] = await scope.tx
    .select()
    .from(schema.assignments)
    .where(and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.jobId, jobId)));
  if (!job || !lead) throw new Error('fixture requires job and handyman');
  const id = randomUUID();
  await scope.tx.insert(schema.jobCompletions).values({
    id,
    businessId: scope.businessId,
    jobId,
    verdict: 'happy',
    nothingToReport: true,
    completedBy: partyActor(lead.contractorPartyId),
    completedAt: new Date('2026-10-12T10:00:00Z'),
    customerSignedBy: partyActor(job.customerPartyId),
    customerSignedAt: new Date('2026-10-12T10:01:00Z'),
    validationStatus: 'passed',
  });
  await appendEvent(scope, {
    type: 'job.completion_validated',
    actor: TEST,
    subjectId: id,
    payload: { jobId, passed: true, failures: [] },
    idempotencyKey: `test:completion:${id}`,
    jobId,
  });
}

/**
 * A landlord who joined the plan and paid the first month on the fake provider's card page, the terms
 * taken as approved.
 */
export async function joinedPlan(
  db: Database,
  context: { businessId: string },
  input: {
    landlordId: string;
    propertyIds: readonly string[];
    at: Date;
    provider?: FakePaymentProvider;
    /** The founding offer's size in homes; none unless a test asks for it. */
    foundingHomes?: number;
    /** The version the landlord agrees to; the current one unless a test joins under an earlier one. */
    agreementVersion?: number;
    /** False joins the manager plan without visits. */
    visits?: boolean;
  },
): Promise<{ planId: string; provider: FakePaymentProvider }> {
  const provider = input.provider ?? createFakePaymentProvider({ now: () => input.at });
  const { planId } = await withBusiness(db, context, (scope) =>
    startPlan(scope, {
      landlordId: input.landlordId,
      agreementVersion: input.agreementVersion ?? LANDLORD_AGREEMENT.version,
      propertyIds: input.propertyIds,
      by: TEST,
      now: input.at,
      agreement: { version: input.agreementVersion ?? LANDLORD_AGREEMENT.version, approvedOn: '2026-01-01' },
      ...(input.foundingHomes === undefined ? {} : { foundingHomes: input.foundingHomes }),
      ...(input.visits === undefined ? {} : { visits: input.visits }),
    }),
  );
  const money = { db, context, provider };
  const { url } = await openCardPage(money, {
    planId,
    successUrl: 'https://app.example.invalid/done',
    cancelUrl: 'https://app.example.invalid/cancelled',
    by: TEST,
    now: input.at,
  });
  const page = url.slice(url.lastIndexOf('/') + 1);
  provider.completeCardPage(page, input.at);
  await completeCardPage(money, page, input.at);
  return { planId, provider };
}
