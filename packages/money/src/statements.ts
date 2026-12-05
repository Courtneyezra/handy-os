import { isUuid } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { getContractorTaxProfile } from './contractors';
import { ukDate } from './dates';
import {
  jobStatement,
  monthlyCisStatement,
  yearSummary,
  type Issuer,
  type JobStatement,
  type MonthlyCisStatement,
  type PayoutRecord,
  type Subcontractor,
  type YearSummary,
} from './documents';
import { NotFoundError, TaxProfileRequiredError } from './errors';
import { readMoneySetting } from './settings';
import { thresholdWatch, type ThresholdWatch } from './threshold-watch';

const { businesses, payouts } = schema;

/** The business as it appears on its documents now: from its own record and its settings. */
export async function loadIssuer(scope: BusinessScope): Promise<Issuer> {
  const [business] = await scope.tx
    .select({
      tradingName: businesses.tradingName,
      legalEntity: businesses.legalEntity,
      vatNumber: businesses.vatNumber,
    })
    .from(businesses)
    .where(eq(businesses.id, scope.businessId));
  if (!business) throw new NotFoundError('business', scope.businessId);
  return {
    ...business,
    cisEmployerReference: (await readMoneySetting(scope, 'cis.employer_reference')) ?? null,
  };
}

/** The handyman as he appears on his documents: from his tax profile as it stands now. */
export async function loadSubcontractor(scope: BusinessScope, partyId: string): Promise<Subcontractor> {
  const profile = await getContractorTaxProfile(scope, partyId);
  if (!profile) throw new TaxProfileRequiredError(partyId);
  return {
    partyId,
    legalName: profile.legalName,
    address: profile.address,
    utr: profile.utr,
    vatNumber: profile.vatNumber,
    cisVerificationReference: profile.cisVerificationReference,
  };
}

const toRecord = (row: typeof payouts.$inferSelect): PayoutRecord => ({
  payoutId: row.id,
  jobId: row.jobId,
  ...(row.homeVisitId ? { homeVisitId: row.homeVisitId } : {}),
  statementNumber: row.statementNumber,
  labourPence: row.labourPence,
  materialsPence: row.materialsPence,
  cisInScope: row.cisInScope,
  cisStatus: row.cisStatus,
  cisDeductionBps: row.cisDeductionBps,
  cisDeductionPence: row.cisDeductionPence,
  selfBilled: row.selfBilled,
  vatPence: row.vatPence,
  reverseCharge: row.reverseCharge,
  reverseChargeVatPence: row.reverseChargeVatPence,
  netPence: row.netPence,
  vatRateBps: row.vatRateBps,
  issuer: row.issuer,
  subcontractor: row.subcontractor,
  signedOffOn: ukDate(row.signedOffAt),
  paidOn: row.paidOn,
});

/** Every payout the business has made or owes a handyman, as the documents read them. */
export async function payoutRecords(scope: BusinessScope, partyId: string): Promise<PayoutRecord[]> {
  if (!isUuid(partyId)) return [];
  const rows = await scope.tx
    .select()
    .from(payouts)
    .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.contractorPartyId, partyId)))
    .orderBy(payouts.statementNumber);
  return rows.map(toRecord);
}

/** The statement, or self-billed invoice, for one payout. */
export async function jobStatementFor(scope: BusinessScope, payoutId: string): Promise<JobStatement> {
  const [row] = isUuid(payoutId)
    ? await scope.tx
        .select()
        .from(payouts)
        .where(and(eq(payouts.businessId, scope.businessId), eq(payouts.id, payoutId)))
    : [];
  if (!row) throw new NotFoundError('payout', payoutId);
  return jobStatement(toRecord(row));
}

/** A handyman's payment and deduction statement for the tax month a date falls in. */
export async function monthlyCisStatementFor(
  scope: BusinessScope,
  partyId: string,
  dateInMonth: string,
): Promise<MonthlyCisStatement> {
  return monthlyCisStatement(
    await loadIssuer(scope),
    await loadSubcontractor(scope, partyId),
    await payoutRecords(scope, partyId),
    dateInMonth,
  );
}

/** A handyman's summary for the tax year a date falls in. */
export async function yearSummaryFor(
  scope: BusinessScope,
  partyId: string,
  dateInYear: string,
): Promise<YearSummary> {
  return yearSummary(
    await loadIssuer(scope),
    await loadSubcontractor(scope, partyId),
    await payoutRecords(scope, partyId),
    dateInYear,
  );
}

/** A handyman's rolling twelve months of pay from the business against the thresholds, as of a date. */
export async function thresholdWatchFor(
  scope: BusinessScope,
  partyId: string,
  asOf: string,
): Promise<ThresholdWatch> {
  return thresholdWatch(await payoutRecords(scope, partyId), asOf);
}
