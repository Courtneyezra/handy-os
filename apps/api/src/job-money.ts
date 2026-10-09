/** V1 desk money actions. Pay comes from the approved quote; bank transfers remain Ben's work. */
import {
  EXCEPTION_CONTEXT,
  partyActor,
  type DeskJobMoneyView,
  type JobPayView,
  type ManualPayoutRequest,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { can, PermissionDeniedError, type Principal } from '@handy-os/identity';
import {
  getContractorTaxProfile,
  latestAcceptedAgreement,
  invoiceBalance,
  markPayoutPaid,
  MoneyRuleError,
  NotFoundError,
  signOffJob,
  ukDate,
} from '@handy-os/money';
import { loadQuoteForJob, payOf } from '@handy-os/quoting';
import { and, eq, isNull, ne } from 'drizzle-orm';

const { assignments, exceptions, invoices, jobs, payouts } = schema;

async function facts(scope: BusinessScope, jobId: string) {
  const [job] = await scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('update');
  if (!job) throw new NotFoundError('job', jobId);
  const [lead] = await scope.tx
    .select({ partyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const [payout] = await scope.tx
    .select()
    .from(payouts)
    .where(
      and(
        eq(payouts.businessId, scope.businessId),
        eq(payouts.jobId, jobId),
        ...(lead ? [eq(payouts.contractorPartyId, lead.partyId)] : []),
      ),
    );
  const quote = await loadQuoteForJob(scope, jobId);
  const version = quote?.current;
  const share = (version?.pricing as { handymanLabourSharePercent?: unknown } | undefined)
    ?.handymanLabourSharePercent;
  const approvedPay =
    version?.status === 'approved' && typeof share === 'number' ? payOf(version, share) : null;
  const receiptCosts = new Map<string, number>();
  for (const line of version?.lines ?? [])
    for (const material of line.materials) {
      if (material.receiptDocumentId)
        receiptCosts.set(
          material.receiptDocumentId,
          (receiptCosts.get(material.receiptDocumentId) ?? 0) + material.quantity * material.unitCostPence,
        );
    }
  const checks = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        eq(exceptions.kind, 'receipt_to_check'),
      ),
    );
  const blockers: string[] = [];
  let dayMaterials = 0;
  for (const check of checks) {
    const receipt = EXCEPTION_CONTEXT.receipt_to_check.parse(check.context);
    if (!check.resolvedAt || check.resolution !== 'checked') {
      if (!check.resolvedAt || receiptCosts.has(receipt.documentId)) blockers.push('receipt_not_checked');
      continue;
    }
    if (receipt.material && !receiptCosts.has(receipt.documentId))
      dayMaterials += receipt.material.quantity * receipt.material.receiptUnitPence;
  }
  for (const documentId of receiptCosts.keys()) {
    if (
      !checks.some(
        (check) =>
          EXCEPTION_CONTEXT.receipt_to_check.parse(check.context).documentId === documentId &&
          check.resolvedAt &&
          check.resolution === 'checked',
      )
    )
      blockers.push('receipt_not_checked');
  }
  const receiptPence = [...receiptCosts.values()].reduce((sum, cost) => sum + cost, 0);
  const [invoice] = await scope.tx
    .select()
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    )
    .for('update');
  const customerPaid = Boolean(
    invoice?.status === 'paid' && (await invoiceBalance(scope, invoice.id)).outstandingPence === 0,
  );
  if (!customerPaid) blockers.push('balance_unpaid');
  if (job.stage !== 'done' && job.stage !== 'closed') blockers.push('job_not_done');
  if (approvedPay === null) blockers.push('approved_pay_missing');
  if (!lead) blockers.push('lead_missing');
  else {
    if (!(await getContractorTaxProfile(scope, lead.partyId))) blockers.push('tax_profile_missing');
    if (!(await latestAcceptedAgreement(scope, lead.partyId))?.clauses.includes('statements'))
      blockers.push('agreement_missing');
  }
  return {
    job,
    lead,
    payout,
    customerPaid,
    blockers: [...new Set(blockers)],
    labourPence: approvedPay === null ? null : approvedPay - receiptPence,
    materialsPence: receiptPence + dayMaterials,
    approvedPayPence: approvedPay === null ? null : approvedPay + dayMaterials,
  };
}

function payView(f: Awaited<ReturnType<typeof facts>>): JobPayView {
  const paid = f.payout?.status === 'paid';
  return {
    approvedPayPence: f.payout ? f.payout.labourPence + f.payout.materialsPence : f.approvedPayPence,
    materialsPence: f.payout?.materialsPence ?? f.materialsPence,
    owedPence: paid ? 0 : (f.payout?.netPence ?? f.approvedPayPence ?? 0),
    paidPence: paid ? f.payout!.netPence : 0,
    status: paid
      ? 'paid'
      : f.payout
        ? 'owed'
        : f.approvedPayPence === null
          ? 'not_approved'
          : 'awaiting_sign_off',
    paidOn: f.payout?.paidOn ?? null,
    taxDeductionPence: f.payout?.cisDeductionPence ?? 0,
    vatPence: f.payout?.vatPence ?? 0,
  };
}

export async function jobPay(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
): Promise<JobPayView | null> {
  const [assigned] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.contractorPartyId, partyId),
        isNull(assignments.releasedAt),
      ),
    );
  if (!assigned) return null;
  const f = await facts(scope, jobId);
  // A support assignment must never see somebody else's payout.
  if (f.lead?.partyId !== partyId) return null;
  return payView(f);
}

export async function deskJobMoney(scope: BusinessScope, jobId: string): Promise<DeskJobMoneyView> {
  const f = await facts(scope, jobId);
  return {
    ...payView(f),
    payoutId: f.payout?.id ?? null,
    customerPaid: f.customerPaid,
    blockers: f.payout ? (f.customerPaid ? [] : ['balance_unpaid']) : f.blockers,
    transferReference: f.payout?.providerReference ?? null,
  };
}

export async function signOffFromDesk(scope: BusinessScope, principal: Principal, jobId: string, now: Date) {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  const f = await facts(scope, jobId);
  if (!f.payout) {
    if (f.blockers.length || !f.lead || f.labourPence === null)
      throw new MoneyRuleError(`sign-off is waiting: ${f.blockers.join(', ')}`);
    await signOffJob(scope, {
      jobId,
      contractorPartyId: f.lead.partyId,
      labourPence: f.labourPence,
      materialsPence: f.materialsPence,
      signedOffAt: now,
      by: partyActor(principal.partyId),
    });
  }
  return deskJobMoney(scope, jobId);
}

export async function recordManualFromDesk(
  scope: BusinessScope,
  principal: Principal,
  jobId: string,
  input: ManualPayoutRequest,
  now: Date,
) {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  const f = await facts(scope, jobId);
  if (!f.customerPaid || !f.payout || f.job.stage !== 'closed')
    throw new MoneyRuleError('sign-off and full customer payment are required');
  if (input.amountPence !== f.payout.netPence || input.verified !== true)
    throw new MoneyRuleError('the bank transfer must match his approved payout');
  const paidAt = new Date(`${input.paidOn}T12:00:00Z`);
  if (input.paidOn > ukDate(now)) throw new MoneyRuleError('the transfer date is in the future');
  await markPayoutPaid(scope, {
    payoutId: f.payout.id,
    paidAt,
    provider: 'manual_bank_transfer',
    providerReference: input.reference,
    by: partyActor(principal.partyId),
  });
  return deskJobMoney(scope, jobId);
}
