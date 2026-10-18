/**
 * What the money tests share: a fresh job to charge for, the lines of a small quote, and the steps
 * that take a job to sign-off. Everyone and everything here is invented.
 */
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { partyActor, systemActor, type PaymentOption, type PricedLine } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import type { SeededBusiness } from '@handy-os/db/testing';
import { acceptContractorAgreement, setContractorTaxProfile } from './contractors';
import { issueInvoice, recordCustomerPayment, type IssuedInvoice } from './invoices';
import { setPayoutRecipient } from './payout-recipients';
import { setMoneySetting, setVatRegistration } from './settings';
import { pricedLine } from './vat';

export const TEST = systemActor('test');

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
 * A handyman the weekly run can pay: a tax profile with HMRC's verification on it (which records
 * the verification), the contractor agreement accepted, and the bank's reference for him. Invented
 * numbers: no taxpayer holds all zeros.
 */
export async function payableHandyman(
  scope: BusinessScope,
  partyId: string,
  options: {
    legalName?: string;
    utr?: string;
    cisStatus?: 'unverified' | 'registered_net' | 'registered_gross';
    verificationReference?: string;
    recipient?: string | null;
    provider?: 'revolut' | 'wise' | 'modulr';
    at?: Date;
  } = {},
): Promise<void> {
  const at = options.at ?? new Date('2026-10-01T09:00:00Z');
  await setContractorTaxProfile(scope, {
    partyId,
    legalName: options.legalName ?? 'Sam Sample',
    address: { line1: '1 Example Lane', town: 'Nottingham', postcode: 'NG1 1AA' },
    utr: options.utr ?? '0000000000',
    cisStatus: options.cisStatus ?? 'registered_net',
    cisVerificationReference: options.verificationReference ?? 'V0000000000',
    cisVerifiedAt: at,
    by: TEST,
  });
  await acceptContractorAgreement(scope, { partyId, acceptedAt: at, by: partyActor(partyId) });
  if (options.recipient !== null)
    await setPayoutRecipient(scope, {
      partyId,
      provider: options.provider ?? 'revolut',
      recipientReference: options.recipient ?? 'cp_sam_sample_0001',
      by: TEST,
    });
}
