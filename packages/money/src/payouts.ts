import { randomUUID } from 'node:crypto';
import { isUuid, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, ne, sql } from 'drizzle-orm';
import { getContractorTaxProfile, latestAcceptedAgreement, selfBillingInForce } from './contractors';
import { ukDate } from './dates';
import { requireDocumentFacts } from './documents';
import {
  AgreementRequiredError,
  MoneyRuleError,
  NotAssignedError,
  NotFoundError,
  PayoutNotDueError,
  SelfBillingAgreementRequiredError,
  TaxProfileRequiredError,
} from './errors';
import { credit, debit, postEntry } from './ledger';
import { payoutAmounts, payoutBlockers, type PayoutAmounts } from './payout-rules';
import { pence } from './pence';
import { loadVatAccounting } from './settings';
import { loadIssuer, loadSubcontractor } from './statements';
import { chargesVat } from './vat';

const { assignments, documents, invoices, payouts } = schema;

export interface ApprovePayout {
  jobId: string;
  contractorPartyId: string;
  /** His pay for the job, before anything is withheld. */
  labourPence: number;
  /** Materials he paid for himself, repaid at cost. */
  materialsPence: number;
  signedOffAt: Date;
  by: Actor;
}

export interface ApprovedPayout extends PayoutAmounts {
  payoutId: string;
  statementNumber: number;
  cisInScope: boolean;
  /** False when the payout was already approved and nothing was written. */
  approved: boolean;
}

/**
 * Approve a handyman's payout for a job at sign-off. It falls due only when the job has completion
 * photos and the customer has paid the balance.
 *
 * What he is paid is worked here and nowhere else: the Construction Industry Scheme deduction comes
 * off his labour (never his materials) when the job is within the scheme, at the rate of his
 * standing with HMRC on the day; VAT is added if he is registered, unless the reverse charge applies.
 * The tax facts, the VAT rate and both sides' names and references are kept on the payout as a
 * snapshot, and every document he gets is built from it, so a payout whose documents would lack a
 * fact they must show is refused rather than approved.
 */
export async function approvePayout(scope: BusinessScope, input: ApprovePayout): Promise<ApprovedPayout> {
  const labourPence = pence(input.labourPence, 'labour');
  const materialsPence = pence(input.materialsPence, 'materials');
  if (labourPence + materialsPence === 0) throw new MoneyRuleError('a payout pays something');
  if (!isUuid(input.jobId)) throw new NotFoundError('job', String(input.jobId));
  if (!isUuid(input.contractorPartyId)) throw new NotFoundError('party', String(input.contractorPartyId));
  const { jobId, contractorPartyId } = input;

  const [invoice] = await scope.tx
    .select({ status: invoices.status, cisInScope: invoices.cisInScope })
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    )
    .for('update');

  const [existing] = await scope.tx
    .select()
    .from(payouts)
    .where(
      and(
        eq(payouts.businessId, scope.businessId),
        eq(payouts.jobId, jobId),
        eq(payouts.contractorPartyId, contractorPartyId),
      ),
    );
  if (existing) {
    return {
      payoutId: existing.id,
      statementNumber: existing.statementNumber,
      cisInScope: existing.cisInScope,
      cisDeductionBps: existing.cisDeductionBps,
      cisDeductionPence: existing.cisDeductionPence,
      selfBilled: existing.selfBilled,
      vatPence: existing.vatPence,
      reverseCharge: existing.reverseCharge,
      reverseChargeVatPence: existing.reverseChargeVatPence,
      netPence: existing.netPence,
      vatRateBps: existing.vatRateBps,
      approved: false,
    };
  }

  const { amounts, issuer, subcontractor, cisInScope, accounting, profile } = await preparePayout(
    scope,
    input,
    invoice,
  );

  const payoutId = randomUUID();
  const { entryId } = await postEntry(scope, {
    kind: 'contractor_payout_due',
    jobId,
    occurredAt: input.signedOffAt,
    postings: [
      debit('subcontract_labour', labourPence),
      debit('materials', materialsPence),
      // VAT he charges is reclaimed on standard accounting; under the Flat Rate Scheme, or with the
      // business unregistered, it is a cost.
      debit(accounting.scheme === 'standard' ? 'vat_control' : 'irrecoverable_vat', amounts.vatPence),
      credit('cis_control', amounts.cisDeductionPence),
      credit('contractor_payable', amounts.netPence, contractorPartyId),
    ],
    by: input.by,
    idempotencyKey: `contractor_payout_due:${jobId}:${contractorPartyId}`,
  });

  const [last] = await scope.tx
    .select({ number: sql<number>`coalesce(max(${payouts.statementNumber}), 0)::int` })
    .from(payouts)
    .where(eq(payouts.businessId, scope.businessId));
  const statementNumber = (last?.number ?? 0) + 1;
  await scope.tx.insert(payouts).values({
    id: payoutId,
    businessId: scope.businessId,
    jobId,
    contractorPartyId,
    statementNumber,
    labourPence,
    materialsPence,
    cisInScope,
    cisStatus: profile.cisStatus,
    ...amounts,
    issuer,
    subcontractor,
    signedOffAt: input.signedOffAt,
    dueEntryId: entryId,
  });
  await appendEvent(scope, {
    type: 'payout.approved',
    actor: input.by,
    subjectId: payoutId,
    payload: {
      jobId,
      contractorPartyId,
      labourPence,
      materialsPence,
      cisDeductionPence: amounts.cisDeductionPence,
      vatPence: amounts.vatPence,
      netPence: amounts.netPence,
    },
    idempotencyKey: `payout.approved:${jobId}:${contractorPartyId}`,
    occurredAt: input.signedOffAt,
    jobId,
    partyId: contractorPartyId,
  });
  return { payoutId, statementNumber, cisInScope, ...amounts, approved: true };
}

/** Read the exact payable and paperwork gates without posting money or taking read locks. */
export async function previewPayout(scope: BusinessScope, input: ApprovePayout): Promise<PayoutAmounts> {
  const [invoice] = await scope.tx
    .select({ status: invoices.status, cisInScope: invoices.cisInScope })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, scope.businessId),
        eq(invoices.jobId, input.jobId),
        ne(invoices.status, 'void'),
      ),
    );
  return (await preparePayout(scope, input, invoice)).amounts;
}

async function preparePayout(
  scope: BusinessScope,
  input: ApprovePayout,
  invoice: { status: typeof invoices.$inferSelect.status; cisInScope: boolean } | undefined,
) {
  const { jobId, contractorPartyId } = input;
  const labourPence = pence(input.labourPence, 'labour');
  const materialsPence = pence(input.materialsPence, 'materials');
  if (labourPence + materialsPence === 0) throw new MoneyRuleError('a payout pays something');
  const [assigned] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.contractorPartyId, contractorPartyId),
      ),
    );
  if (!assigned) throw new NotAssignedError(jobId, contractorPartyId);

  const [photos] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(documents)
    .where(
      and(
        eq(documents.businessId, scope.businessId),
        eq(documents.jobId, jobId),
        eq(documents.kind, 'after'),
      ),
    );
  const blockers = payoutBlockers({
    invoiceStatus: invoice?.status ?? null,
    completionPhotos: photos?.n ?? 0,
  });
  if (blockers.length || !invoice) throw new PayoutNotDueError(blockers);

  const profile = await getContractorTaxProfile(scope, contractorPartyId);
  if (!profile) throw new TaxProfileRequiredError(contractorPartyId);
  const agreement = await latestAcceptedAgreement(scope, contractorPartyId);
  if (!agreement?.clauses.includes('statements'))
    throw new AgreementRequiredError(contractorPartyId, 'statements');

  const accounting = await loadVatAccounting(scope);
  const amounts = payoutAmounts({
    labourPence,
    materialsPence,
    cisInScope: invoice.cisInScope,
    cisStatus: profile.cisStatus,
    contractorVatRegistered: profile.vatRegistered,
    businessVatRegistered: chargesVat(accounting),
  });
  if (amounts.selfBilled) {
    const signedOffOn = ukDate(input.signedOffAt);
    if (!agreement.clauses.includes('self_billing'))
      throw new AgreementRequiredError(contractorPartyId, 'self_billing');
    if (!(await selfBillingInForce(scope, contractorPartyId, signedOffOn)))
      throw new SelfBillingAgreementRequiredError(contractorPartyId, signedOffOn);
  }

  const issuer = await loadIssuer(scope);
  const subcontractor = await loadSubcontractor(scope, contractorPartyId);
  requireDocumentFacts({
    cisInScope: invoice.cisInScope,
    cisStatus: profile.cisStatus,
    selfBilled: amounts.selfBilled,
    issuer,
    subcontractor,
  });

  return { amounts, issuer, subcontractor, cisInScope: invoice.cisInScope, accounting, profile };
}

export interface PayoutPaid {
  payoutId: string;
  paidAt: Date;
  /** The payment provider that sent it, and its own reference for the transfer. */
  provider: string;
  providerReference: string;
  by: Actor;
}

/**
 * Record that a payout was sent. The UK date it was paid decides which tax month's statement and
 * which tax year's summary it appears on. Telling of the same payout twice changes nothing.
 */
export async function markPayoutPaid(
  scope: BusinessScope,
  input: PayoutPaid,
): Promise<{ paid: boolean; paidOn: string }> {
  const [payout] = isUuid(input.payoutId)
    ? await scope.tx
        .select()
        .from(payouts)
        .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.id, input.payoutId)))
        .for('update')
    : [];
  if (!payout) throw new NotFoundError('payout', String(input.payoutId));
  if (!input.provider.trim() || !input.providerReference.trim() || !Number.isFinite(input.paidAt.getTime()))
    throw new MoneyRuleError('a payout payment needs its provider, reference and date');
  const paidOn = ukDate(input.paidAt);
  if (payout.status === 'paid' && payout.paidOn) {
    if (
      input.provider === 'manual_bank_transfer' &&
      (payout.provider !== input.provider ||
        payout.providerReference !== input.providerReference ||
        payout.paidOn !== paidOn)
    )
      throw new MoneyRuleError('this payout already has a different payment record');
    return { paid: false, paidOn: payout.paidOn };
  }
  const { entryId } = await postEntry(scope, {
    kind: 'contractor_payout_paid',
    jobId: payout.jobId,
    occurredAt: input.paidAt,
    postings: [
      debit('contractor_payable', payout.netPence, payout.contractorPartyId),
      credit(input.provider === 'manual_bank_transfer' ? 'bank' : 'provider_clearing', payout.netPence),
    ],
    by: input.by,
    idempotencyKey: `contractor_payout_paid:${payout.id}`,
  });
  await scope.tx
    .update(payouts)
    .set({
      status: 'paid',
      paidAt: input.paidAt,
      paidOn,
      paidEntryId: entryId,
      provider: input.provider,
      providerReference: input.providerReference,
    })
    .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.id, payout.id)));
  await appendEvent(scope, {
    type: 'payout.paid',
    actor: input.by,
    subjectId: payout.id,
    payload: { paidOn },
    idempotencyKey: `payout.paid:${payout.id}`,
    occurredAt: input.paidAt,
    jobId: payout.jobId,
    partyId: payout.contractorPartyId,
  });
  return { paid: true, paidOn };
}
