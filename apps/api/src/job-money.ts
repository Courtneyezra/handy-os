/** V1 desk money actions. Pay comes from the approved quote; bank transfers remain Ben's work. */
import {
  EXCEPTION_CONTEXT,
  partyActor,
  type CisReturnView,
  type CisVerificationRequest,
  type CisVerificationView,
  type DeskJobMoneyView,
  type DeskPayoutRunsView,
  type DeskPayoutsView,
  type HandymanStatementsView,
  type HandymanWeeklyStatementsView,
  type WeeklyStatement,
  type JobPayView,
  type JobManualPayoutRequest,
  type LeftJobPartRequest,
  type LeftJobPartView,
  type ManualPayoutRequest,
  type PartnerMoneyView,
  type PayoutRecipientRequest,
  type PayoutRecipientView,
  type WelcomeGiftGrant,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { can, PermissionDeniedError, type Principal } from '@handy-os/identity';
import { recheckLonePay } from '@handy-os/orchestration';
import {
  addDays,
  agreePay,
  cisReturnFor,
  completionVouched,
  flagPayDifferingFromAgreed,
  liveAgreedPay,
  leftJobRows,
  liveAgreedPayOf,
  livePartnerPay,
  approvePayout,
  partWaived,
  previewLeftJobPart,
  waiveLeftJobPart,
  reconcileAgreedPay,
  totalOf,
  workOutPay,
  type AgreedPayRow,
  cisStatementsFor,
  getContractorTaxProfile,
  jobStatement,
  latestAcceptedAgreement,
  latestCisVerification,
  listPayoutRuns,
  loadPaidCheckout,
  invoiceBalance,
  markPayoutPaid,
  MoneyRuleError,
  nextRunOn,
  NotFoundError,
  payoutRecords,
  payoutRecipientFor,
  previewPayout,
  recordCisVerification,
  renderDocument,
  setPayoutRecipient,
  signOffJob,
  PayoutNotDueError,
  PAYOUT_RUN_WEEKDAY,
  requireDocumentFacts,
  ukDate,
  waitingPayouts,
} from '@handy-os/money';
import {
  loadCurrentQuoteVersions,
  loadQuoteForJob,
  labourAsPriced,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { loadJobs } from './views/jobs';
import { owedVisitPay } from './visit-money';
import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm';

const {
  assignments,
  checkouts,
  documents,
  exceptions,
  invoices,
  jobCompletions,
  jobs,
  parties,
  payoutRuns,
  payouts,
} = schema;

export function payAmounts(
  version: QuoteVersionView | null | undefined,
  checks: readonly (typeof exceptions.$inferSelect)[],
  gift: WelcomeGiftGrant | null = null,
  /** His live agreed pay row, when he holds the job; the version's own sum stands in until then. */
  agreed: AgreedPayRow | null = null,
) {
  // The lines the customer kept are the job, and his pay (WP7, PRD requirement 20); materials are
  // repaid at cost from receipts, outside his agreed figure.
  const kept = labourAsPriced(
    version?.pricing,
    version?.lines.filter((line) => line.status !== 'declined') ?? [],
  );
  const worked = workOutPay(version, gift);
  const approvedLabour = agreed ? agreed.totalPence : worked ? totalOf(worked) : null;
  const receiptCosts = new Map<string, number>();
  for (const line of kept)
    for (const material of line.materials) {
      if (material.receiptDocumentId)
        receiptCosts.set(
          material.receiptDocumentId,
          (receiptCosts.get(material.receiptDocumentId) ?? 0) + material.quantity * material.unitCostPence,
        );
    }
  const blockers: string[] = [];
  let dayMaterials = 0;
  for (const check of checks) {
    const receipt = EXCEPTION_CONTEXT.receipt_to_check.parse(check.context);
    if (!check.resolvedAt || check.resolution !== 'checked') {
      if (!check.resolvedAt || receiptCosts.has(receipt.documentId)) blockers.push('receipt_not_checked');
      continue;
    }
    // A receipt partly on the quote (its overspend, once the customer approved it) is counted there;
    // the day card pays the rest of it.
    if (receipt.material)
      dayMaterials += Math.max(
        0,
        receipt.material.quantity * receipt.material.receiptUnitPence -
          (receiptCosts.get(receipt.documentId) ?? 0),
      );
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
  return {
    blockers,
    labourPence: approvedLabour,
    materialsPence: receiptPence + dayMaterials,
    approvedPayPence: approvedLabour === null ? null : approvedLabour + receiptPence + dayMaterials,
  };
}

async function facts(scope: BusinessScope, jobId: string, now: Date, lock = false) {
  const jobQuery = scope.tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  const [job] = await (lock ? jobQuery.for('update') : jobQuery);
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
  const amounts = payAmounts(
    quote?.current,
    checks,
    (await loadPaidCheckout(scope, jobId))?.welcomeGift,
    await liveAgreedPayOf(scope, jobId),
  );
  const blockers = [...amounts.blockers];
  const invoiceQuery = scope.tx
    .select()
    .from(invoices)
    .where(
      and(eq(invoices.businessId, scope.businessId), eq(invoices.jobId, jobId), ne(invoices.status, 'void')),
    );
  const [invoice] = await (lock ? invoiceQuery.for('update') : invoiceQuery);
  const customerPaid = Boolean(
    invoice?.status === 'paid' && (await invoiceBalance(scope, invoice.id)).outstandingPence === 0,
  );
  if (!customerPaid) blockers.push('balance_unpaid');
  if (job.stage !== 'done' && job.stage !== 'closed') blockers.push('job_not_done');
  const [completion] = await scope.tx
    .select()
    .from(jobCompletions)
    .where(and(eq(jobCompletions.businessId, scope.businessId), eq(jobCompletions.jobId, jobId)));
  // A balance presented on a staff member's word skipped the completion check; the same word stands in
  // for it, and for the photos, at sign-off.
  const vouched = invoice ? await completionVouched(scope, invoice.id) : false;
  if (!vouched && (completion?.validationStatus !== 'passed' || !completion.customerSignedAt))
    blockers.push('completion_not_validated');
  const [photo] = await scope.tx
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
  if (!photo && !vouched) blockers.push('no_completion_photos');
  if (!payout && amounts.approvedPayPence === null) blockers.push('approved_pay_missing');
  if (!lead) blockers.push('lead_missing');
  else if (!payout) {
    if (!(await getContractorTaxProfile(scope, lead.partyId))) blockers.push('tax_profile_missing');
    if (!(await latestAcceptedAgreement(scope, lead.partyId))?.clauses.includes('statements'))
      blockers.push('agreement_missing');
  }
  const payee = payout?.contractorPartyId ?? lead?.partyId;
  if (payee && !(await latestCisVerification(scope, payee))) blockers.push('cis_verification_missing');
  // The preview runs the money package's own tax, agreement and document rules. Approval fixes
  // those facts on the payout; later recording uses that snapshot, not today's tax profile.
  if (payout) {
    try {
      requireDocumentFacts(payout);
    } catch (error) {
      if (!(error instanceof MoneyRuleError)) throw error;
      blockers.push('payout_paperwork_missing');
    }
  } else if (!blockers.length && lead && amounts.labourPence !== null) {
    try {
      await previewPayout(scope, {
        jobId,
        contractorPartyId: lead.partyId,
        labourPence: amounts.labourPence,
        materialsPence: amounts.materialsPence,
        signedOffAt: now,
        by: partyActor(lead.partyId),
      });
    } catch (error) {
      if (!(error instanceof MoneyRuleError)) throw error;
      blockers.push(...(error instanceof PayoutNotDueError ? error.blockers : ['payout_paperwork_missing']));
    }
  }
  const partner = await partnerFacts(scope, jobId, blockers, now);
  // The partner's payout is approved with the lead's, so their paperwork holds the sign-off.
  if (!payout && partner?.own.length) blockers.push('partner_not_ready');
  return {
    job,
    lead,
    payout,
    partner,
    customerPaid,
    blockers: [...new Set(blockers)],
    labourPence: amounts.labourPence,
    materialsPence: amounts.materialsPence,
    approvedPayPence: amounts.approvedPayPence,
  };
}

/**
 * A team day's partner (HAO-876): their agreed row, their own payout, and what would hold it. Their pay
 * is their own lines alone; the receipts of the job stay on the lead's payout. Held by their own
 * paperwork, and by the job's own holds, which hold the lead's too.
 */
async function partnerFacts(scope: BusinessScope, jobId: string, jobBlockers: readonly string[], now: Date) {
  const partner = await livePartnerPay(scope, jobId);
  if (!partner) return null;
  const { assignmentId, contractorPartyId, row } = partner;
  const [payout] = await scope.tx
    .select()
    .from(payouts)
    .where(
      and(
        eq(payouts.businessId, scope.businessId),
        eq(payouts.jobId, jobId),
        eq(payouts.contractorPartyId, contractorPartyId),
      ),
    );
  const [party] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, contractorPartyId)));
  const jobHolds = jobBlockers.filter((word) => JOB_BLOCKERS.includes(word));
  // Their own paperwork, which alone holds the lead's sign-off back for them.
  const own: string[] = [];
  if (!payout) {
    if (!row) own.push('approved_pay_missing');
    if (!(await getContractorTaxProfile(scope, contractorPartyId))) own.push('tax_profile_missing');
    if (!(await latestAcceptedAgreement(scope, contractorPartyId))?.clauses.includes('statements'))
      own.push('agreement_missing');
    if (!(await latestCisVerification(scope, contractorPartyId))) own.push('cis_verification_missing');
    if (!own.length && row && !jobHolds.length)
      try {
        await previewPayout(scope, {
          jobId,
          contractorPartyId,
          labourPence: row.totalPence,
          materialsPence: 0,
          signedOffAt: now,
          by: partyActor(contractorPartyId),
        });
      } catch (error) {
        if (!(error instanceof MoneyRuleError)) throw error;
        own.push(...(error instanceof PayoutNotDueError ? error.blockers : ['payout_paperwork_missing']));
      }
  }
  const blockers = payout ? approvedPartHolds(payout, jobHolds) : [...new Set([...jobHolds, ...own])];
  return { assignmentId, contractorPartyId, name: party?.name ?? 'The partner', row, payout, own, blockers };
}

function partnerView(f: NonNullable<Awaited<ReturnType<typeof partnerFacts>>>): PartnerMoneyView {
  return {
    ...payView({
      payout: f.payout,
      approvedPayPence: f.row?.totalPence ?? null,
      labourPence: f.row?.totalPence ?? null,
      materialsPence: 0,
    }),
    contractorPartyId: f.contractorPartyId,
    handymanName: f.name,
    payoutId: f.payout?.id ?? null,
    blockers: f.payout?.status === 'paid' ? [] : f.blockers,
    transferReference: f.payout?.providerReference ?? null,
  };
}

export function payView(
  f: {
    payout: typeof payouts.$inferSelect | undefined;
    approvedPayPence: number | null;
    labourPence?: number | null;
    materialsPence: number;
  },
  /** A visit is owed once he finishes it; a job only once sign-off has approved a payout. */ owedBeforePayout = false,
): JobPayView {
  const paid = f.payout?.status === 'paid';
  // A reversed payout is neither owed nor paid (WP9): a person undid it in the books.
  const reversed = f.payout?.status === 'reversed';
  return {
    approvedPayPence: f.payout ? f.payout.labourPence + f.payout.materialsPence : f.approvedPayPence,
    ...(f.payout || f.labourPence !== undefined
      ? { agreedPayPence: f.payout ? f.payout.labourPence : (f.labourPence ?? null) }
      : {}),
    materialsPence: f.payout?.materialsPence ?? f.materialsPence,
    // Nothing is owed until sign-off approves a payout; before it the approved pay is only what he is due.
    owedPence:
      paid || reversed ? 0 : (f.payout?.netPence ?? (owedBeforePayout ? (f.approvedPayPence ?? 0) : 0)),
    paidPence: paid ? f.payout!.netPence : 0,
    status: paid
      ? 'paid'
      : reversed
        ? 'reversed'
        : f.payout
          ? f.payout.status === 'sending'
            ? 'sending'
            : 'owed'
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
  return (await jobPays(scope, partyId, [jobId])).get(jobId) ?? null;
}

export async function jobPays(
  scope: BusinessScope,
  partyId: string,
  jobIds: readonly string[],
): Promise<Map<string, JobPayView>> {
  const result = new Map<string, JobPayView>();
  if (!jobIds.length) return result;
  const leads = await scope.tx
    .select({ jobId: assignments.jobId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        inArray(assignments.jobId, [...jobIds]),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  const ids = leads.map((lead) => lead.jobId);
  if (!ids.length) return result;
  const versions = await loadCurrentQuoteVersions(scope, ids);
  const agreedOf = await liveAgreedPay(scope, ids, partyId);
  const paid = await scope.tx
    .select()
    .from(payouts)
    .where(
      and(
        eq(payouts.businessId, scope.businessId),
        inArray(payouts.jobId, ids),
        eq(payouts.contractorPartyId, partyId),
      ),
    );
  const payoutOf = new Map(paid.map((payout) => [payout.jobId!, payout]));
  const checks = await scope.tx
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        inArray(exceptions.jobId, ids),
        eq(exceptions.kind, 'receipt_to_check'),
      ),
    );
  const giftOf = new Map(
    (
      await scope.tx
        .select({ jobId: checkouts.jobId, gift: checkouts.welcomeGift })
        .from(checkouts)
        .where(
          and(
            eq(checkouts.businessId, scope.businessId),
            inArray(checkouts.jobId, ids),
            eq(checkouts.status, 'paid'),
          ),
        )
    ).flatMap((row) => (row.gift ? [[row.jobId, row.gift] as const] : [])),
  );
  const checksOf = new Map<string, (typeof exceptions.$inferSelect)[]>();
  for (const check of checks) {
    if (!check.jobId) continue;
    const group = checksOf.get(check.jobId) ?? [];
    group.push(check);
    checksOf.set(check.jobId, group);
  }
  for (const id of ids)
    result.set(
      id,
      payView({
        ...payAmounts(
          versions.get(id),
          checksOf.get(id) ?? [],
          giftOf.get(id) ?? null,
          agreedOf.get(id) ?? null,
        ),
        payout: payoutOf.get(id),
      }),
    );
  return result;
}

export async function deskJobMoney(
  scope: BusinessScope,
  jobId: string,
  now = new Date(),
): Promise<DeskJobMoneyView> {
  const f = await facts(scope, jobId, now);
  const left = await leftJobParts(scope, jobId, f.blockers, now);
  return {
    ...payView(f),
    payoutId: f.payout?.id ?? null,
    customerPaid: f.customerPaid,
    blockers: f.payout?.status === 'paid' ? [] : f.blockers,
    transferReference: f.payout?.providerReference ?? null,
    ...(left.length ? { leftJob: left } : {}),
    ...(f.partner ? { partner: partnerView(f.partner) } : {}),
  };
}

/**
 * What holds a part that has been approved: the job's own holds and the paperwork its payout snapshot
 * must show. The recording of its transfer and both desk views read it here, so they agree.
 */
function approvedPartHolds(payout: typeof payouts.$inferSelect, jobHolds: readonly string[]): string[] {
  if (payout.status === 'paid' || payout.status === 'reversed') return [];
  try {
    requireDocumentFacts(payout);
  } catch (error) {
    if (!(error instanceof MoneyRuleError)) throw error;
    return [...jobHolds, 'payout_paperwork_missing'];
  }
  return [...jobHolds];
}

/** Each handyman who started the job and left it, with his agreed row and the part Ben has decided. */
async function leftJobParts(
  scope: BusinessScope,
  jobId: string,
  jobBlockers: readonly string[],
  now: Date,
): Promise<LeftJobPartView[]> {
  const rows = await leftJobRows(scope, jobId);
  const jobHolds = jobBlockers.filter((blocker) => JOB_BLOCKERS.includes(blocker));
  const out: LeftJobPartView[] = [];
  for (const row of rows) {
    const [payout] = await scope.tx
      .select()
      .from(payouts)
      .where(
        and(
          eq(payouts.businessId, scope.businessId),
          eq(payouts.jobId, jobId),
          eq(payouts.contractorPartyId, row.contractorPartyId),
        ),
      );
    const [party] = await scope.tx
      .select({ name: parties.displayName })
      .from(parties)
      .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, row.contractorPartyId)));
    const waived = !payout && (await partWaived(scope, row.assignmentId));
    const pay = payView({ payout, approvedPayPence: null, materialsPence: 0 });
    let blockers: string[] = [];
    if (payout) blockers = approvedPartHolds(payout, jobHolds);
    else if (!waived) {
      blockers = [...jobHolds];
      // A positive part is held by what approval would refuse: his own tax, agreement and statement paperwork.
      if (!jobHolds.length) {
        if (!(await getContractorTaxProfile(scope, row.contractorPartyId)))
          blockers.push('tax_profile_missing');
        if (!(await latestAcceptedAgreement(scope, row.contractorPartyId))?.clauses.includes('statements'))
          blockers.push('agreement_missing');
        if (!(await latestCisVerification(scope, row.contractorPartyId)))
          blockers.push('cis_verification_missing');
        if (!blockers.length)
          blockers.push(
            ...(await previewLeftJobPart(scope, {
              jobId,
              contractorPartyId: row.contractorPartyId,
              labourPence: Math.max(1, row.totalPence),
              signedOffAt: now,
            })),
          );
      }
    }
    out.push({
      contractorPartyId: row.contractorPartyId,
      handymanName: party?.name ?? 'The handyman',
      agreedPayPence: row.totalPence,
      partPence: payout ? payout.labourPence : waived ? 0 : null,
      payoutId: payout?.id ?? null,
      status: payout ? (pay.status as LeftJobPartView['status']) : 'not_approved',
      owedPence: pay.owedPence,
      paidPence: pay.paidPence,
      paidOn: pay.paidOn,
      transferReference: payout?.providerReference ?? null,
      blockers,
      jobHolds: payout || waived ? [] : jobHolds,
    });
  }
  return out;
}

/**
 * Ben sets a part of a handyman's agreed pay for a job he started and left, once the job is finished and
 * paid for. The next handyman's own payout is approved separately, at his own row.
 */
export async function approveLeftJobPartFromDesk(
  scope: BusinessScope,
  principal: Principal,
  jobId: string,
  input: LeftJobPartRequest,
  now: Date,
) {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  const f = await facts(scope, jobId, now, true);
  const waiting = f.blockers.filter((blocker) => JOB_BLOCKERS.includes(blocker));
  if (waiting.length) throw new MoneyRuleError(`a part is waiting: ${waiting.join(', ')}`);
  if (input.partPence === 0) {
    await waiveLeftJobPart(scope, {
      jobId,
      contractorPartyId: input.contractorPartyId,
      approvedBy: principal,
      at: now,
    });
    return deskJobMoney(scope, jobId, now);
  }
  await approvePayout(scope, {
    jobId,
    contractorPartyId: input.contractorPartyId,
    labourPence: input.partPence,
    materialsPence: 0,
    signedOffAt: now,
    by: partyActor(principal.partyId),
    leftJob: { approvedBy: principal },
  });
  return deskJobMoney(scope, jobId, now);
}

/** What the job itself waits for, whoever holds it now. */
const JOB_BLOCKERS = ['job_not_done', 'balance_unpaid', 'completion_not_validated', 'no_completion_photos'];

export async function signOffFromDesk(scope: BusinessScope, principal: Principal, jobId: string, now: Date) {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  let f = await facts(scope, jobId, now, true);
  if (!f.payout) {
    // A lead with no row yet, or one an older build left behind a change it accepted, is brought up to date
    // first: the top-up is granted on a row that exists. A top-up still waiting in the queue is then settled
    // under the job's lock, so the payout below pays the floor whichever of sign-off and the worker gets there first.
    if (f.lead) {
      await reconcileAgreedPay(scope, { jobId, by: partyActor(principal.partyId), at: now });
      await recheckLonePay(scope, { jobId, by: partyActor(principal.partyId), now });
      f = await facts(scope, jobId, now, true);
    }
    // A partner placed before the job had an approved version is agreed on today's figure, as a lead is.
    if (f.partner && !f.partner.row && !f.partner.payout) {
      const agreed = await agreePay(scope, {
        assignmentId: f.partner.assignmentId,
        jobId,
        contractorPartyId: f.partner.contractorPartyId,
        basis: 'assigned',
        by: partyActor(principal.partyId),
        at: now,
      });
      if (agreed?.written) f = await facts(scope, jobId, now, true);
    }
    if (f.blockers.length || !f.lead || f.labourPence === null)
      throw new MoneyRuleError(`payout approval is waiting: ${f.blockers.join(', ')}`);
    // Each part is paid on its own row; the partner's before the lead's sign-off closes the job.
    if (f.partner && !f.partner.payout && f.partner.row)
      await approvePayout(scope, {
        jobId,
        contractorPartyId: f.partner.contractorPartyId,
        labourPence: f.partner.row.totalPence,
        materialsPence: 0,
        signedOffAt: now,
        by: partyActor(principal.partyId),
      });
    const signed = await signOffJob(scope, {
      jobId,
      contractorPartyId: f.lead.partyId,
      labourPence: f.labourPence,
      materialsPence: f.materialsPence,
      signedOffAt: now,
      by: partyActor(principal.partyId),
    });
    // The payout is the live row. A current version that works out differently goes to Ben, and holds nothing back.
    await flagPayDifferingFromAgreed(scope, {
      jobId,
      payoutId: signed.payout.payoutId,
      by: partyActor(principal.partyId),
      at: now,
    });
  }
  return deskJobMoney(scope, jobId, now);
}

export async function recordManualFromDesk(
  scope: BusinessScope,
  principal: Principal,
  jobId: string,
  input: JobManualPayoutRequest,
  now: Date,
) {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  const f = await facts(scope, jobId, now, true);
  // A part of a handyman who left, or a team day partner's payout, is its own payout of the job, settled by
  // name; the lead's is the default.
  const [named] = input.payoutId
    ? await scope.tx
        .select()
        .from(payouts)
        .where(
          and(
            eq(payouts.businessId, scope.businessId),
            eq(payouts.jobId, jobId),
            eq(payouts.id, input.payoutId),
          ),
        )
    : [];
  const payout = input.payoutId ? named : f.payout;
  // Naming the lead's own payout keeps every check it has; another payee's is held by the job and his own paperwork.
  const blockers =
    input.payoutId && payout && payout.id !== f.payout?.id
      ? approvedPartHolds(
          payout,
          f.blockers.filter((word) => JOB_BLOCKERS.includes(word)),
        )
      : f.blockers;
  if (!payout || (payout.status !== 'paid' && blockers.length))
    throw new MoneyRuleError(`payout approval is required and payment must be ready: ${blockers.join(', ')}`);
  await recordTransfer(scope, principal, payout, input, now);
  return deskJobMoney(scope, jobId, now);
}

/** Record a transfer Ben made and checked himself against an approved payout. It sends no money. */
export async function recordTransfer(
  scope: BusinessScope,
  principal: Principal,
  payout: Pick<typeof payouts.$inferSelect, 'id' | 'netPence'>,
  input: ManualPayoutRequest,
  now: Date,
): Promise<void> {
  if (input.amountPence !== payout.netPence || input.verified !== true)
    throw new MoneyRuleError('the bank transfer must match his approved payout');
  const paidAt = new Date(`${input.paidOn}T12:00:00Z`);
  if (input.paidOn > ukDate(now)) throw new MoneyRuleError('the transfer date is in the future');
  await markPayoutPaid(scope, {
    payoutId: payout.id,
    paidAt,
    provider: 'manual_bank_transfer',
    providerReference: input.reference,
    by: partyActor(principal.partyId),
  });
}

/** Include verifying jobs so incomplete completion checks cannot hide a debt.
 * Unlike All jobs this queue has no newest-jobs cap that can hide an older debt.
 */
export async function deskPayouts(
  scope: BusinessScope,
  now: Date,
  /** One handyman's jobs and visits alone. */
  partyId?: string,
): Promise<DeskPayoutsView> {
  const candidates = await scope.tx
    .select({ jobId: jobs.id, createdAt: jobs.createdAt, handymanName: parties.displayName })
    .from(jobs)
    .leftJoin(
      assignments,
      and(
        eq(assignments.businessId, jobs.businessId),
        eq(assignments.jobId, jobs.id),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .leftJoin(
      payouts,
      and(
        eq(payouts.businessId, jobs.businessId),
        eq(payouts.jobId, jobs.id),
        eq(payouts.contractorPartyId, assignments.contractorPartyId),
      ),
    )
    .leftJoin(
      parties,
      and(eq(parties.businessId, assignments.businessId), eq(parties.id, assignments.contractorPartyId)),
    )
    .where(
      and(
        eq(jobs.businessId, scope.businessId),
        partyId ? eq(assignments.contractorPartyId, partyId) : undefined,
        inArray(jobs.stage, ['verifying', 'done', 'closed']),
        or(isNull(payouts.id), notInArray(payouts.status, ['paid', 'reversed'])),
      ),
    )
    .orderBy(asc(jobs.createdAt), asc(jobs.id));
  const records = await loadJobs(
    scope,
    candidates.map((row) => row.jobId),
  );
  // Oldest job first, a job's lead before its parts: the one order the queue documents.
  const ordered: { at: Date; tie: string; row: DeskPayoutsView['jobs'][number] }[] = [];
  for (const candidate of candidates) {
    const f = await facts(scope, candidate.jobId, now);
    if (f.payout?.status === 'paid' || f.payout?.status === 'reversed') continue;
    ordered.push({
      at: candidate.createdAt,
      tie: `${candidate.jobId}:`,
      row: {
        jobId: candidate.jobId,
        title: records.get(candidate.jobId)?.card.title ?? 'Finished job',
        handymanName: candidate.handymanName,
        money: {
          ...payView(f),
          payoutId: f.payout?.id ?? null,
          customerPaid: f.customerPaid,
          blockers: f.blockers,
          transferReference: f.payout?.providerReference ?? null,
        },
      },
    });
  }
  // A part owed to a handyman who left stays in the queue until its transfer is recorded, whoever holds the job,
  // and so does a team day partner's own payout.
  const owedParts = await scope.tx
    .select({
      payout: payouts,
      name: parties.displayName,
      partner: sql<boolean>`exists (select 1 from assignments a where a.business_id = ${payouts.businessId} and a.job_id = ${payouts.jobId} and a.contractor_party_id = ${payouts.contractorPartyId} and a.role = 'specialist' and a.released_at is null)`,
    })
    .from(payouts)
    .innerJoin(
      parties,
      and(eq(parties.businessId, payouts.businessId), eq(parties.id, payouts.contractorPartyId)),
    )
    .where(
      and(
        eq(payouts.businessId, scope.businessId),
        isNotNull(payouts.jobId),
        notInArray(payouts.status, ['paid', 'reversed']),
        partyId ? eq(payouts.contractorPartyId, partyId) : undefined,
        sql`not exists (select 1 from assignments a where a.business_id = ${payouts.businessId} and a.job_id = ${payouts.jobId} and a.contractor_party_id = ${payouts.contractorPartyId} and a.role = 'lead' and a.released_at is null)`,
      ),
    )
    .orderBy(asc(payouts.statementNumber));
  const partJobIds = [...new Set(owedParts.map((row) => row.payout.jobId!))];
  const partRecords = await loadJobs(scope, partJobIds);
  const partJobs = partJobIds.length
    ? await scope.tx
        .select({ id: jobs.id, createdAt: jobs.createdAt })
        .from(jobs)
        .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, partJobIds)))
    : [];
  for (const { payout, name, partner } of owedParts) {
    const f = await facts(scope, payout.jobId!, now);
    ordered.push({
      at: partJobs.find((job) => job.id === payout.jobId)!.createdAt,
      tie: `${payout.jobId}:${payout.id}`,
      row: {
        jobId: payout.jobId!,
        title: partRecords.get(payout.jobId!)?.card.title ?? 'Finished job',
        handymanName: name,
        ...(partner
          ? { partnerPartyId: payout.contractorPartyId }
          : { leftJobPartyId: payout.contractorPartyId }),
        money: {
          ...payView({ payout, approvedPayPence: null, materialsPence: 0 }),
          payoutId: payout.id,
          customerPaid: f.customerPaid,
          blockers: approvedPartHolds(
            payout,
            f.blockers.filter((word) => JOB_BLOCKERS.includes(word)),
          ),
          transferReference: payout.providerReference ?? null,
        },
      },
    });
  }
  ordered.sort((a, b) => a.at.getTime() - b.at.getTime() || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0));
  const rows = ordered.map((entry) => entry.row);
  return { jobs: rows, visits: await owedVisitPay(scope, now, partyId) };
}

// ---------------------------------------------------------------- WP8: statements, runs, verification

/** His statements: the monthly deduction statements issued to him, newest first, and one per payout. */
export async function handymanStatements(
  scope: BusinessScope,
  partyId: string,
): Promise<HandymanStatementsView> {
  const monthly = await cisStatementsFor(scope, partyId);
  const records = await payoutRecords(scope, partyId);
  const statuses = new Map(
    (
      await scope.tx
        .select({ id: payouts.id, status: payouts.status })
        .from(payouts)
        .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.contractorPartyId, partyId)))
    ).map((row) => [row.id, row.status]),
  );
  return {
    monthly: monthly.map((row) => ({
      statementId: row.id,
      version: row.version,
      current: row.current,
      taxMonthStartsOn: row.taxMonthStartsOn,
      taxMonthEndsOn: row.taxMonthEndsOn,
      dueOn: row.dueOn,
      issuedAt: row.issuedAt.toISOString(),
      grossPence: row.grossPence,
      materialsPence: row.materialsPence,
      deductedPence: row.deductedPence,
      payablePence: row.payablePence,
      payments: row.payments,
      text: row.text,
    })),
    jobs: records
      .slice()
      .reverse()
      .map((record) => {
        const statement = jobStatement(record);
        return {
          payoutId: record.payoutId,
          jobId: record.jobId,
          homeVisitId: record.homeVisitId ?? null,
          statementNumber: record.statementNumber,
          document: statement.document,
          signedOffOn: record.signedOffOn,
          paidOn: record.paidOn,
          status: statuses.get(record.payoutId) ?? 'due',
          labourPence: record.labourPence,
          materialsPence: record.materialsPence,
          cisDeductionPence: record.cisDeductionPence,
          vatPence: record.vatPence,
          netPence: record.netPence,
          text: renderDocument(statement),
        };
      }),
  };
}

/** The run day on or after a date: the week a payment made by hand belongs to. */
function weekEndingOf(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, (PAYOUT_RUN_WEEKDAY - weekday + 7) % 7);
}

/**
 * His pay week by week, newest first. A payout belongs to the weekly run that last asked the bank
 * for it; manual settlement takes precedence over an earlier run. Unassigned unpaid payouts go to
 * the next run, except reversals, which use their sign-off week and promise no payment.
 */
export async function handymanWeeklyStatements(
  scope: BusinessScope,
  partyId: string,
  now: Date,
): Promise<HandymanWeeklyStatementsView> {
  const next = nextRunOn(now);
  const records = await payoutRecords(scope, partyId);
  const held = await scope.tx
    .select({ id: payouts.id, status: payouts.status, runId: payouts.runId, provider: payouts.provider })
    .from(payouts)
    .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.contractorPartyId, partyId)));
  const payoutOf = new Map(held.map((row) => [row.id, row]));
  const runIds = [...new Set(held.flatMap((row) => (row.runId ? [row.runId] : [])))];
  const runs = new Map(
    (runIds.length
      ? await scope.tx
          .select({ id: payoutRuns.id, weekEndingOn: payoutRuns.weekEndingOn, status: payoutRuns.status })
          .from(payoutRuns)
          .where(and(eq(payoutRuns.businessId, scope.businessId), inArray(payoutRuns.id, runIds)))
      : []
    ).map((run) => [run.id, run]),
  );

  const weeks = new Map<string, WeeklyStatement>();
  for (const record of records) {
    const payout = payoutOf.get(record.payoutId);
    const status = payout?.status ?? 'due';
    const run =
      payout?.provider !== 'manual_bank_transfer' && payout?.runId ? runs.get(payout.runId) : undefined;
    const upcoming = status !== 'reversed' && !run && !record.paidOn;
    const weekEndingOn =
      run?.weekEndingOn ??
      (record.paidOn
        ? weekEndingOf(record.paidOn)
        : status === 'reversed'
          ? weekEndingOf(record.signedOffOn)
          : next);
    // A week paid by hand and the run still to come can end on the same day; they stay apart.
    const key = run ? `run:${run.id}` : upcoming ? 'next' : `manual:${weekEndingOn}`;
    const week = weeks.get(key) ?? {
      weekEndingOn,
      upcoming,
      run: run ? { runId: run.id, status: run.status } : null,
      paidPence: 0,
      owedPence: 0,
      lines: [],
    };
    if (status === 'paid') week.paidPence += record.netPence;
    if (status === 'due' || status === 'sending' || status === 'failed') week.owedPence += record.netPence;
    week.lines.push({
      payoutId: record.payoutId,
      jobId: record.jobId,
      homeVisitId: record.homeVisitId ?? null,
      statementNumber: record.statementNumber,
      signedOffOn: record.signedOffOn,
      paidOn: record.paidOn,
      status,
      labourPence: record.labourPence,
      materialsPence: record.materialsPence,
      cisDeductionPence: record.cisDeductionPence,
      vatPence: record.vatPence,
      netPence: record.netPence,
    });
    weeks.set(key, week);
  }
  const ordered = [...weeks.values()].sort(
    (a, b) =>
      b.weekEndingOn.localeCompare(a.weekEndingOn) ||
      Number(b.upcoming) - Number(a.upcoming) ||
      Number(b.run !== null) - Number(a.run !== null),
  );
  for (const week of ordered) week.lines.sort((a, b) => b.statementNumber - a.statementNumber);
  return { weeks: ordered, nextRunOn: next };
}

/** The weekly runs, newest first, with when the next goes and how many payouts wait for it. */
export async function deskPayoutRuns(scope: BusinessScope, now: Date): Promise<DeskPayoutRunsView> {
  const runs = await listPayoutRuns(scope);
  return {
    runs: runs.map((run) => ({
      runId: run.id,
      provider: run.provider,
      weekEndingOn: run.weekEndingOn,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      status: run.status,
      payoutsSent: run.payoutsSent,
      payoutsFailed: run.payoutsFailed,
      sentPence: run.sentPence,
      postedPence: run.postedPence,
    })),
    nextRunOn: nextRunOn(now),
    waiting: await waitingPayouts(scope),
  };
}

/** The monthly return's figures for the tax month a date falls in. */
export async function deskCisReturn(scope: BusinessScope, dateInMonth: string): Promise<CisReturnView> {
  const built = await cisReturnFor(scope, dateInMonth);
  return {
    taxMonthStartsOn: built.taxMonth.startsOn,
    taxMonthEndsOn: built.taxMonth.endsOn,
    dueOn: built.dueOn,
    employerReference: built.issuer.cisEmployerReference,
    rows: built.rows,
    totals: built.totals,
    csv: built.csv,
  };
}

/** Ben records HMRC's answer to verifying a handyman. */
export async function recordVerificationFromDesk(
  scope: BusinessScope,
  principal: Principal,
  partyId: string,
  input: CisVerificationRequest,
): Promise<CisVerificationView> {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  const { verificationId, rateBps } = await recordCisVerification(scope, {
    partyId,
    utr: input.utr,
    cisStatus: input.cisStatus,
    verificationReference: input.verificationReference,
    verifiedOn: input.verifiedOn,
    source: input.source,
    by: partyActor(principal.partyId),
  });
  return { verificationId, partyId, cisStatus: input.cisStatus, rateBps, verifiedOn: input.verifiedOn };
}

/** Ben records the handyman as the bank knows him. */
export async function setRecipientFromDesk(
  scope: BusinessScope,
  principal: Principal,
  partyId: string,
  input: PayoutRecipientRequest,
): Promise<PayoutRecipientView> {
  if (!can(principal, 'approvals.decide'))
    throw new PermissionDeniedError(principal.partyId, 'approvals.decide');
  await setPayoutRecipient(scope, {
    partyId,
    provider: input.provider,
    recipientReference: input.recipientReference,
    by: partyActor(principal.partyId),
  });
  const held = await payoutRecipientFor(scope, partyId, input.provider);
  if (!held) throw new NotFoundError('payout recipient', partyId);
  return { recipientId: held.id, partyId, provider: input.provider };
}
