/** Final contribution: IO here, exact floor arithmetic in domain, authoritative VAT in money. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { systemActor, type Actor, type PaymentOption, type PricedLine } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  writeSetting,
  withBusiness,
  type BusinessScope,
  type Database,
  type BusinessContext,
} from '@handy-os/db';
import { raiseException, resolveException } from '@handy-os/desk';
import {
  checkContribution,
  contributionAllowances,
  vatWithin,
  type ContributionResult,
  type PayTiersConfig,
} from '@handy-os/domain';
import {
  allocate,
  contributionSales,
  contractorContributionCost,
  getContractorTaxProfile,
  jobWithinCis,
  loadPaymentTerms,
  loadPaidCheckout,
  routeBandOf,
  type CheckoutRow,
  loadVatAccounting,
  paymentPlan,
  pricedLinesOfQuote,
  type PaymentTerms,
  type VatAccounting,
  type QuotedLine,
} from '@handy-os/money';
import { span } from '@handy-os/telemetry';
import { and, eq, isNull } from 'drizzle-orm';
import { loadPricingSettings } from './settings';
import {
  dateRouteChosenOf,
  dateRoutePayPence,
  eveningChosenOf,
  giftPayOf,
  handymanPayOf,
  payAtRateCard,
  payAtTiers,
  payRateCardOf,
  payTiersOf,
} from './pay';
import type { PricedMaterial } from './engine-types';
import { flexOptionsOf, type FlexOptions } from './flex-options';
import { chargeQuoteChoice } from './choice-charge';
import type { QuoteVersionView } from './quotes';

export const UNPROFILED_HANDYMAN_VAT = ['not_registered', 'registered'] as const;

export const CostAssumptionsSchema = z.strictObject({
  version: z.number().int().positive(),
  providerFeeBps: z.number().int().min(0).max(10_000),
  providerFixedPence: z.number().int().nonnegative(),
  additionalTravelPence: z.number().int().nonnegative(),
  reserveBps: z.number().int().min(0).max(10_000),
  /**
   * How a handyman with no tax profile on record is costed: as not VAT registered (the founder's
   * decision of 14 Nov 2026, "Each handyman I assume won't be VAT registered"), or as registered,
   * the upper bound used until then. A recorded profile always wins. A row stored without it takes
   * the default.
   */
  unprofiledHandymanVat: z.enum(UNPROFILED_HANDYMAN_VAT).default('not_registered'),
});
export type CostAssumptions = z.infer<typeof CostAssumptionsSchema>;
/**
 * Fees, travel and reserve approved 4 Nov 2026; pending accountant review. Travel in pay/route is
 * never counted twice. The unprofiled handyman is assumed not VAT registered since 14 Nov 2026.
 */
export const DEFAULT_COST_ASSUMPTIONS: Readonly<CostAssumptions> = {
  version: 2,
  providerFeeBps: 150,
  providerFixedPence: 20,
  additionalTravelPence: 0,
  reserveBps: 0,
  unprofiledHandymanVat: 'not_registered',
};
const KEY = 'quoting.cost_assumptions';
export async function setCostAssumptions(
  scope: BusinessScope,
  value: z.input<typeof CostAssumptionsSchema>,
  by: Actor,
) {
  return writeSetting(scope, { key: KEY, value: CostAssumptionsSchema.parse(value), by });
}
export async function loadCostAssumptions(scope: BusinessScope): Promise<CostAssumptions | null> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, KEY)));
  const parsed = CostAssumptionsSchema.safeParse(row ? row.value : DEFAULT_COST_ASSUMPTIONS);
  return parsed.success ? parsed.data : null;
}
export interface EconomicsLine extends QuotedLine {
  minutes: number;
  allowanceMinutes?: number;
  materials: readonly Pick<
    PricedMaterial,
    'quantity' | 'unitCostPence' | 'receiptDocumentId' | 'customerSupplies'
  >[];
}
export interface EconomicsContext {
  contractorVatRegistered?: boolean | null;
  costConfigurationValid?: boolean;
  commitmentHonored?: boolean;
  committedRoutePayPence?: number;
  committedGiftPayPence?: number;
  paidInvoice?: {
    paymentOption: PaymentOption;
    receiptsPence: readonly number[];
    feeLines: readonly PricedLine[];
  };
  businessId?: string;
  jobId?: string;
  versionId?: string | null;
  assumptions: CostAssumptions;
  accounting: VatAccounting;
  sharePercent: number;
  payRateCard: { hourlyPence: number } | null;
  /** The pay tiers the version pays by, when it has no hourly card. */
  payTiers?: PayTiersConfig | null;
}
export interface ContributionBasis extends ContributionResult {
  grandfathered?: boolean;
  costConfigurationValid: boolean;
  agreedContractorPayPence: number;
  contractorVatCostPence: number;
  contractorVatRegistered: boolean | null;
  assumptions: CostAssumptions;
  accounting: VatAccounting;
  paymentOption: PaymentOption;
  chargesPence: number[];
  grossPence: number;
  invoiceVatPence: number;
  vatDuePence: number;
}
export interface EconomicsChoice {
  /** Original work, before customer discounts: discounts never reduce the agreed pay. */
  costLines: readonly EconomicsLine[];
  chargedLines: readonly PricedLine[];
  terms: PaymentTerms;
  paymentOption: PaymentOption;
  routePayPence?: number;
  extraPayPence?: number;
}
export class QuoteEconomicsError extends Error {
  constructor(
    readonly jobId: string,
    readonly versionId: string | null,
    readonly basis: ContributionBasis | null,
    readonly reason = 'contribution_floor',
    readonly grandfathered = false,
  ) {
    super(`Quote economics exception: ${reason}`);
    this.name = 'QuoteEconomicsError';
  }
}
/**
 * A refused price is Ben's to change, on a `quote_economics` card. One already promised is honoured
 * whatever the card said, so it asks nothing of him: it is a line in the founder's week.
 */
export async function raiseQuoteEconomics(scope: BusinessScope, error: QuoteEconomicsError) {
  const honoured = error.grandfathered || error.basis?.grandfathered === true;
  if (honoured && error.reason === 'contribution_floor' && error.versionId)
    return recordHonouredBelowFloor(scope, error.jobId, error.versionId);
  await raiseException(scope, {
    kind: 'held',
    reason: 'quote_economics',
    jobId: error.jobId,
    key: `quote_economics:${error.versionId ?? error.jobId}`,
    context: {
      failures: [error.reason],
      economics: {
        ...(error.versionId ? { versionId: error.versionId } : {}),
        grandfathered: honoured,
        ...(error.basis
          ? {
              accountingAssumptionVersion: error.basis.accountingAssumptionVersion,
              netSalesPence: error.basis.netSalesPence,
              variableCostsPence: error.basis.variableCostsPence,
              contributionPence: error.basis.contributionPence,
            }
          : {}),
      },
    },
    by: systemActor('quote-economics'),
  });
}
export async function recordHonouredBelowFloor(scope: BusinessScope, jobId: string, versionId: string) {
  const idempotencyKey = `quote.below_floor_honoured:${versionId}`;
  const [recorded] = await scope.tx
    .select({ seq: schema.events.seq })
    .from(schema.events)
    .where(
      and(eq(schema.events.businessId, scope.businessId), eq(schema.events.idempotencyKey, idempotencyKey)),
    );
  if (recorded) return;
  await appendEvent(scope, {
    type: 'quote.below_floor_honoured',
    actor: systemActor('quote-economics'),
    subjectId: versionId,
    jobId,
    payload: {},
    idempotencyKey,
  });
}
export async function clearQuoteEconomics(
  scope: BusinessScope,
  jobId: string,
  versionId: string | null,
  by: Actor,
) {
  for (const key of new Set([
    `quote_economics:${jobId}`,
    ...(versionId ? [`quote_economics:${versionId}`] : []),
  ]))
    await resolveException(scope, { key, resolution: 'cleared', by });
}
/** Roll back a refused command, then persist its desk exception in a separate business transaction. */
export async function withQuoteEconomics<T>(
  db: Database,
  business: BusinessContext,
  work: (scope: BusinessScope) => Promise<T>,
): Promise<T> {
  try {
    return await withBusiness(db, business, work);
  } catch (error) {
    if (error instanceof QuoteEconomicsError)
      await withBusiness(db, business, (scope) => raiseQuoteEconomics(scope, error));
    throw error;
  }
}
export async function loadEconomicsContext(
  scope: BusinessScope,
  pricing: unknown,
  sharePercent: number,
  jobId: string,
  versionId: string | null,
  pricedFor?: string | null,
  committed = false,
): Promise<EconomicsContext> {
  let assumptions = await loadCostAssumptions(scope);
  const costConfigurationValid = assumptions !== null;
  if (!assumptions) {
    const error = new QuoteEconomicsError(jobId, versionId, null, 'invalid_cost_assumptions', committed);
    if (!committed) throw error;
    await raiseQuoteEconomics(scope, error);
    // Honor the commitment using the explicitly approved default as a labelled forecast, never a pass.
    assumptions = { ...DEFAULT_COST_ASSUMPTIONS };
  }
  const [assignment] = pricedFor
    ? []
    : await scope.tx
        .select({ partyId: schema.assignments.contractorPartyId })
        .from(schema.assignments)
        .where(
          and(
            eq(schema.assignments.businessId, scope.businessId),
            eq(schema.assignments.jobId, jobId),
            eq(schema.assignments.role, 'lead'),
            isNull(schema.assignments.releasedAt),
          ),
        );
  const partyId = pricedFor?.startsWith('party:') ? pricedFor.slice(6) : assignment?.partyId;
  const paid = await loadPaidCheckout(scope, jobId);
  let paidInvoice: EconomicsContext['paidInvoice'];
  if (paid?.invoiceId) {
    const [invoice] = await scope.tx
      .select({ lines: schema.invoices.lines })
      .from(schema.invoices)
      .where(and(eq(schema.invoices.businessId, scope.businessId), eq(schema.invoices.id, paid.invoiceId)));
    const receipts = await scope.tx
      .select({ amountPence: schema.payments.amountPence })
      .from(schema.payments)
      .where(
        and(eq(schema.payments.businessId, scope.businessId), eq(schema.payments.invoiceId, paid.invoiceId)),
      )
      .orderBy(schema.payments.receivedAt, schema.payments.id);
    paidInvoice = {
      paymentOption: paid.paymentOption,
      receiptsPence: receipts.map((receipt) => receipt.amountPence),
      feeLines: invoice!.lines.filter((line) => line.kind === 'fee'),
    };
  }
  // His route pay is the band the paid checkout itself charged: the price record holds whichever checkout opened
  // last, so a later abandoned checkout's band must not stand in for it. The record's own choice is the fallback
  // only where the checkout's band cannot be proved.
  const paidBand = paid
    ? await routeBandOf(
        scope,
        paid.quoteVersionId,
        paid.id,
        Math.max(0, ...paid.lines.map((l) => l.vatRateBps)),
      )
    : null;
  const evening = eveningChosenOf(pricing);
  const paidRoutePay = paidBand
    ? paidBand.bandPence - paidBand.vatPence + (evening ? evening.feePence - evening.vatPence : 0)
    : dateRoutePayPence(pricing);
  const profile = partyId ? await getContractorTaxProfile(scope, partyId) : null;
  return {
    paidInvoice,
    committedRoutePayPence: paid ? paidRoutePay : 0,
    committedGiftPayPence: giftPayOf(
      paid?.welcomeGift,
      sharePercent,
      payRateCardOf(pricing),
      payTiersOf(pricing),
    ),
    costConfigurationValid,
    commitmentHonored: committed,
    contractorVatRegistered: profile?.vatRegistered ?? null,
    assumptions,
    businessId: scope.businessId,
    jobId,
    versionId,
    accounting: await loadVatAccounting(scope),
    sharePercent,
    payRateCard: payRateCardOf(pricing),
    payTiers: payTiersOf(pricing),
  };
}
export function contributionBasis(context: EconomicsContext, choice: EconomicsChoice): ContributionBasis {
  const paid = context.paidInvoice;
  const plan = paid ? null : paymentPlan(choice.chargedLines, choice.paymentOption, choice.terms);
  const chargedLines = paid ? [...choice.chargedLines, ...paid.feeLines] : plan!.lines;
  const total = chargedLines.reduce((sum, line) => sum + line.grossPence, 0);
  const receivedPence = paid ? paid.receiptsPence.reduce((sum, amount) => sum + amount, 0) : 0;
  const chargesPence = (
    paid
      ? [...paid.receiptsPence, Math.max(0, total - receivedPence)]
      : [plan!.dueOnAcceptancePence, plan!.balancePence]
  ).filter((n) => n > 0);
  // Paid more than the lines now come to (work taken off a paid job): the forecast counts the
  // difference as handed back, so VAT is due only on what is kept, by convention trimmed from the
  // latest receipts. It posts nothing: a refund is Ben's, and money reverses its VAT in proportion.
  // The provider keeps its fee on every payment it took, so fees stay on `chargesPence`.
  const sales = contributionSales(
    chargedLines,
    context.accounting,
    receivedPence > total ? keptOf(chargesPence, total) : chargesPence,
  );
  const { providerFeesPence, reservePence } = contributionAllowances({
    chargesPence,
    netSalesPence: sales.netSalesPence,
    ...context.assumptions,
  });
  const agreedContractorPayPence =
    (context.payRateCard
      ? payAtRateCard(choice.costLines, context.payRateCard)
      : context.payTiers
        ? payAtTiers(choice.costLines, context.payTiers)
        : handymanPayOf(choice.costLines, context.sharePercent)) +
    (context.committedRoutePayPence ?? 0) +
    (context.committedGiftPayPence ?? 0) +
    (choice.routePayPence ?? 0) +
    (choice.extraPayPence ?? 0);
  // Receipt reimbursement is already in contractorPayPence; count only price-list purchases here.
  const materialsPence = choice.costLines.reduce(
    (sum, line) =>
      sum +
      line.materials.reduce(
        (n, m) => n + (m.receiptDocumentId || m.customerSupplies ? 0 : m.quantity * m.unitCostPence),
        0,
      ),
    0,
  );
  const receiptMaterialsPence = choice.costLines.reduce(
    (sum, line) =>
      sum + line.materials.reduce((n, m) => n + (m.receiptDocumentId ? m.quantity * m.unitCostPence : 0), 0),
    0,
  );
  const contractorCost = contractorContributionCost(
    {
      agreedPayPence: agreedContractorPayPence,
      receiptMaterialsPence,
      cisInScope: jobWithinCis(pricedLinesOfQuote(choice.costLines)),
      // A recorded tax profile wins. Without one the cost assumptions decide, and the basis keeps
      // `contractorVatRegistered: null` beside them, so an assumed position is never read as known.
      contractorVatRegistered:
        context.contractorVatRegistered ?? context.assumptions.unprofiledHandymanVat === 'registered',
    },
    context.accounting,
  );
  const contractorPayPence = contractorCost.costPence;
  const accountingAssumptionVersion = `contribution:v1:${createHash('sha256')
    .update(
      JSON.stringify({
        assumptions: context.assumptions,
        accounting: context.accounting,
        contractorVatRegistered: context.contractorVatRegistered ?? null,
      }),
    )
    .digest('hex')
    .slice(0, 16)}`;
  return {
    grandfathered: context.commitmentHonored === true,
    costConfigurationValid: context.costConfigurationValid !== false,
    agreedContractorPayPence,
    contractorVatCostPence: contractorCost.irrecoverableVatPence,
    contractorVatRegistered: context.contractorVatRegistered ?? null,
    ...checkContribution({
      netSalesPence: sales.netSalesPence,
      accountingAssumptionVersion,
      costs: {
        contractorPayPence,
        materialsPence,
        travelPence: context.assumptions.additionalTravelPence,
        providerFeesPence,
        reservePence,
      },
    }),
    ...sales,
    ...(context.costConfigurationValid === false ? { passed: false } : {}),
    assumptions: context.assumptions,
    accounting: context.accounting,
    paymentOption: paid?.paymentOption ?? choice.paymentOption,
    chargesPence,
  };
}
/** The charges, in order, up to `totalPence`: what is kept of them when more than that was taken. */
function keptOf(chargesPence: readonly number[], totalPence: number): number[] {
  let left = totalPence;
  return chargesPence
    .map((charge) => {
      const kept = Math.min(charge, left);
      left -= kept;
      return kept;
    })
    .filter((n) => n > 0);
}

/** What a `quoting.contribution` span says of a check: the quote it is for and the check's result. */
function contributionMetadata(context: EconomicsContext, basis: ContributionBasis) {
  return {
    accountingAssumptionVersion: basis.accountingAssumptionVersion,
    businessId: context.businessId,
    jobId: context.jobId,
    versionId: context.versionId,
    netSalesPence: basis.netSalesPence,
    variableCostsPence: basis.variableCostsPence,
    contributionPence: basis.contributionPence,
    passed: basis.passed,
    paymentOption: basis.paymentOption,
    grandfathered: basis.grandfathered,
  };
}

function contributionFlag(basis: ContributionBasis): string | null {
  if (basis.passed) return null;
  return basis.grandfathered ? 'grandfathered_contribution_shortfall' : 'contribution_floor';
}

export async function checkQuoteEconomics(context: EconomicsContext, choice: EconomicsChoice) {
  return span('guards', 'quoting.contribution', (trace) => {
    const basis = contributionBasis(context, choice);
    trace.set({
      output: basis,
      metadata: contributionMetadata(context, basis),
      flag: contributionFlag(basis),
    });
    return basis;
  });
}

/** Charged amounts changed only on labour; original lines remain the contractor's pay basis. */
export function economicsLinesAtTotal(
  lines: readonly EconomicsLine[],
  totalPence: number,
  basis: 'labour' | 'total' = 'labour',
): PricedLine[] {
  return chargedAtTotal(pricedLinesOfQuote(lines), totalPence, basis);
}
function chargedAtTotal(
  original: readonly PricedLine[],
  totalPence: number,
  basis: 'labour' | 'total' = 'labour',
): PricedLine[] {
  const current = original.reduce((sum, line) => sum + line.grossPence, 0);
  const delta = totalPence - current;
  if (delta === 0) return original.map((line) => ({ ...line }));
  const labour = original.map((line) => (line.kind === 'labour' ? line.grossPence : 0));
  const labourTotal = labour.reduce((a, b) => a + b, 0);
  // A whole-price legacy discount retains its own allocation and VAT rounding semantics.
  const weights = basis === 'total' || labourTotal === 0 ? original.map((line) => line.grossPence) : labour;
  if (basis === 'labour' && delta < -labourTotal) {
    const cleared = original.map((line) => ({
      ...line,
      grossPence: line.kind === 'labour' ? 0 : line.grossPence,
    }));
    return chargedAtTotal(cleared, totalPence, 'total');
  }
  const shares = allocate(Math.abs(delta), weights);
  return original.map((line, i) => ({
    ...line,
    grossPence: line.grossPence + Math.sign(delta) * shares[i]!,
  }));
}
export function paymentTermsOfPricing(pricing: unknown, fallback: PaymentTerms): PaymentTerms {
  const schema = z.object({
    depositMaterialsBps: z.number().int().min(0).max(10_000),
    depositLabourBps: z.number().int().min(0).max(10_000),
    payInFullDiscountBps: z.number().int().min(0).max(10_000),
  });
  const parsed = schema.safeParse(
    (pricing as { economics?: { paymentTerms?: unknown } } | null)?.economics?.paymentTerms,
  );
  return parsed.success ? parsed.data : fallback;
}
export async function quotePaymentTerms(scope: BusinessScope, pricing: unknown): Promise<PaymentTerms> {
  return paymentTermsOfPricing(pricing, await loadPaymentTerms(scope));
}
export interface EconomicsGift {
  skuId?: string;
  minutes: number;
  listPricePence: number;
  vatPence: number;
  handymanPayBps: number;
}
export type EconomicsCommitment = Pick<
  CheckoutRow,
  'quoteVersionId' | 'lines' | 'paymentOption' | 'welcomeGift'
>;
export function routePayForEconomics(lines: readonly EconomicsLine[], bandPence: number): number {
  // Route bands use the work's own VAT treatment, as recordDateRouteChoice does.
  return bandPence - vatWithin(bandPence, Math.max(0, ...lines.map((line) => line.vatRateBps)));
}

export interface PreparedEconomics {
  grandfathered?: boolean;
  discountLimits: Array<{
    source: string;
    requestedBps: number;
    effectiveBps: number;
    reason: 'contribution_floor';
  }>;
  paymentTerms: PaymentTerms;
  base: ContributionBasis;
  outcomes: ContributionBasis[];
}
/**
 * Before issue only: remove an infeasible payment discount, then fall back from a tier discount
 * to the standard price. Issued offers are checked as written and are never rescued by a price rise.
 *
 * The pass is one `quoting.contribution` span, however many tiers, route bands and payment options
 * it checks. A span per check was most of what production sent to Langfuse (12,492 of 16,012 spans
 * in the week its allowance ran out, December 2026); the pass's span counts the checks and the ones
 * that failed, and carries the base check's result as a single check's span does. Its flag is the
 * base check's when that fails, `contribution_floor` when an outcome still fails, and
 * `contribution_discount_limit` when only a removed discount made every outcome pass.
 */
export async function prepareEconomics(
  context: EconomicsContext,
  lines: readonly EconomicsLine[],
  options: FlexOptions | null,
  requestedTerms: PaymentTerms,
  fresh: boolean,
  shown: ReadonlySet<string> = new Set(),
): Promise<PreparedEconomics> {
  return span('guards', 'quoting.contribution', (trace) => {
    let checks = 0;
    let failed = 0;
    const prepared = preparedChecks(context, lines, options, requestedTerms, fresh, shown, (basis) => {
      checks += 1;
      if (!basis.passed) failed += 1;
    });
    const { base, outcomes, discountLimits } = prepared;
    trace.set({
      output: prepared,
      metadata: {
        ...contributionMetadata(context, base),
        checks,
        failedChecks: failed,
        ...(discountLimits.length ? { discountLimits: JSON.stringify(discountLimits) } : {}),
      },
      flag: !base.passed
        ? contributionFlag(base)
        : outcomes.some((outcome) => !outcome.passed)
          ? 'contribution_floor'
          : discountLimits.length
            ? 'contribution_discount_limit'
            : null,
    });
    return prepared;
  });
}

function contributionAt(
  context: EconomicsContext,
  lines: readonly EconomicsLine[],
  terms: PaymentTerms,
  total: number,
  option: PaymentOption,
  routePence: number,
  basis: 'labour' | 'total',
) {
  return contributionBasis(context, {
    costLines: lines,
    chargedLines: chargedAtTotal(economicsLinesAtTotal(lines, total, basis), total + routePence),
    terms,
    paymentOption: option,
    routePayPence: routePayForEconomics(lines, routePence),
  });
}

/**
 * Whether a lifted lone date's band clears the contribution floor under both payment options at the tier's price:
 * the one decision the refresh, the availability read and a new sale share.
 */
export function liftedDayFits(
  context: EconomicsContext,
  lines: readonly EconomicsLine[],
  terms: PaymentTerms,
  tier: Pick<FlexOptions['tiers'][number], 'totalPence' | 'discountBasis'>,
  bandPence: number,
): boolean {
  return (['deposit_then_balance', 'pay_in_full'] as const).every(
    (option) =>
      contributionAt(context, lines, terms, tier.totalPence, option, bandPence, tier.discountBasis ?? 'total')
        .passed,
  );
}

/**
 * The lifted lone dates of a stored version that a new sale would refuse on today's costs, for the reads that say
 * which days are open before the next refresh has withheld them.
 */
export async function withheldLiftedDates(
  scope: BusinessScope,
  version: QuoteVersionView,
): Promise<Set<string>> {
  const tier = flexOptionsOf(version.flexOptions)?.tiers.find((option) => option.tier === 'pick_a_day');
  const lifted = tier?.days.filter((day) => day.band?.lonePence) ?? [];
  const withheld = new Set<string>();
  const accepted = version.lines.filter((line) => line.status !== 'declined').map((line) => line.lineKey);
  for (const day of lifted) {
    // The charge a sale of this day would make, judged as a new sale is: both payment options, no honoured price.
    const charged = await chargeQuoteChoice(scope, version, { accepted, tier: 'pick_a_day', day: day.date });
    for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
      try {
        await customerContribution(scope, version, accepted, charged.lines, {
          paymentOption,
          routeBandPence: charged.routeBandPence,
          strict: true,
          probe: true,
        });
      } catch (error) {
        if (!(error instanceof QuoteEconomicsError)) throw error;
        withheld.add(day.date);
      }
  }
  return withheld;
}

function preparedChecks(
  context: EconomicsContext,
  lines: readonly EconomicsLine[],
  options: FlexOptions | null,
  requestedTerms: PaymentTerms,
  fresh: boolean,
  shown: ReadonlySet<string>,
  onCheck: (basis: ContributionBasis) => void,
): PreparedEconomics {
  let terms = { ...requestedTerms };
  const discountLimits: PreparedEconomics['discountLimits'] = [];
  const at = (total: number, option: PaymentOption, routePence = 0, basis: 'labour' | 'total' = 'labour') => {
    const result = contributionAt(context, lines, terms, total, option, routePence, basis);
    onCheck(result);
    return result;
  };
  const total = lines.reduce(
    (sum, line) => sum + line.labourPence + line.materialsPence + line.adjustmentPence,
    0,
  );
  const base = at(total, context.paidInvoice?.paymentOption ?? 'deposit_then_balance');
  if (context.paidInvoice) return { paymentTerms: terms, base, outcomes: [base], discountLimits };
  if (fresh && terms.payInFullDiscountBps > 0 && !at(total, 'pay_in_full').passed) {
    discountLimits.push({
      source: 'pay_in_full',
      requestedBps: terms.payInFullDiscountBps,
      effectiveBps: 0,
      reason: 'contribution_floor',
    });
    terms = { ...terms, payInFullDiscountBps: 0 };
  }
  const outcomes: ContributionBasis[] = [base, at(total, 'pay_in_full')];
  for (const tier of options?.tiers ?? []) {
    // A day the lone-visit charge lifted that would break the contribution floor is left off, never
    // offered without the charge, and a new checkout cannot book it. Other days fail the quote as before.
    const offered = tier.days.filter(
      (day) => !day.band?.lonePence || liftedDayFits(context, lines, terms, tier, day.band.pence),
    );
    // A date left off that was never shown loses its lifted band, so a refresh prices it again under the settings of
    // the day; one already shown keeps the band it was shown at, as the record of that price. The tier stays banded,
    // so no date is ever offered again at no charge.
    if (offered.length < tier.days.length) {
      for (const day of tier.days) {
        if (offered.includes(day)) continue;
        if (shown.has(day.date)) continue;
        if (tier.pricedBands?.[day.date]?.lonePence) delete tier.pricedBands[day.date];
        if (tier.pricedHandymen) delete tier.pricedHandymen[day.date];
      }
      tier.routed = true;
    }
    tier.days = offered;
    const bands = tier.routeBands
      ? [...new Set([0, ...tier.days.flatMap((day) => (day.band ? [day.band.pence] : []))])]
      : [0];
    let checked: ContributionBasis[] = [];
    for (const band of bands)
      for (const option of ['deposit_then_balance', 'pay_in_full'] as const)
        checked.push(at(tier.totalPence, option, band, tier.discountBasis ?? 'total'));
    if (fresh && tier.discountPence > 0 && checked.some((basis) => !basis.passed)) {
      discountLimits.push({
        source: tier.tier,
        requestedBps: tier.discountBps,
        effectiveBps: 0,
        reason: 'contribution_floor',
      });
      tier.discountBps = 0;
      tier.discountPence = 0;
      tier.discountLabel = '';
      tier.totalPence = total;
      const plan = paymentPlan(economicsLinesAtTotal(lines, total), 'deposit_then_balance', terms);
      tier.depositPence = plan.dueOnAcceptancePence;
      checked = [];
      for (const band of bands)
        for (const option of ['deposit_then_balance', 'pay_in_full'] as const)
          checked.push(at(tier.totalPence, option, band, tier.discountBasis ?? 'total'));
    }
    outcomes.push(...checked);
  }
  return { paymentTerms: terms, base, outcomes, discountLimits };
}

/** Recheck a concrete customer outcome, including kept scope, options, gifts, route pay and payment. */
export async function customerContribution(
  scope: BusinessScope,
  version: QuoteVersionView,
  accepted: readonly string[],
  chargedLines: readonly PricedLine[],
  choice: {
    paymentOption: PaymentOption;
    routeBandPence?: number;
    extraLines?: readonly EconomicsLine[];
    gift?: EconomicsGift | null;
    commitment?: EconomicsCommitment | null;
    /** Judge the price as a fresh one: a failure throws, where a committed agreed price is grandfathered and logged. */
    strict?: boolean;
    /**
     * The date of a choice lifted to the pay floor. A lifted date is judged on today's costs, under both payment
     * options, whatever the version's status; only a checkout already in progress for this date at exactly this
     * price is kept, as main keeps a committed price.
     */
    liftedDay?: string;
    /** Ask whether checkout would take this choice, leaving no record of a committed price it would honour. */
    probe?: boolean;
  },
): Promise<{ basis: ContributionBasis; terms: PaymentTerms }> {
  const { settings } = await loadPricingSettings(scope);
  const pricing = version.pricing as { handymanLabourSharePercent?: number };
  const share = pricing.handymanLabourSharePercent ?? settings.handymanLabourSharePercent;
  const standingLines = version.lines.filter((line) => line.status !== 'declined');
  const commitment = choice.commitment;
  const sameGift = commitment
    ? (commitment.welcomeGift?.skuId ?? null) === (choice.gift?.skuId ?? null) &&
      (['minutes', 'listPricePence', 'vatPence', 'handymanPayBps'] as const).every(
        (key) => (commitment.welcomeGift?.[key] ?? null) === (choice.gift?.[key] ?? null),
      )
    : !choice.gift;
  const heldOnLiftedDay =
    choice.liftedDay === undefined ||
    (commitment?.quoteVersionId === version.id &&
      dateRouteChosenOf(version.pricing)?.day === choice.liftedDay);
  if (!heldOnLiftedDay)
    for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
      if (paymentOption !== choice.paymentOption)
        await customerContribution(scope, version, accepted, chargedLines, {
          ...choice,
          paymentOption,
          liftedDay: undefined,
          strict: true,
        });
  const committed =
    !choice.strict &&
    heldOnLiftedDay &&
    (version.status === 'approved' || version.status === 'offered') &&
    !choice.extraLines?.length &&
    sameGift &&
    accepted.length === standingLines.length &&
    standingLines.every((line) => accepted.includes(line.lineKey)) &&
    (!commitment ||
      (commitment.quoteVersionId === version.id &&
        commitment.paymentOption === choice.paymentOption &&
        commitment.lines.length === chargedLines.length &&
        commitment.lines.every((line, index) => {
          const charged = chargedLines[index]!;
          return (
            line.category === charged.category &&
            line.kind === charged.kind &&
            line.grossPence === charged.grossPence &&
            line.vatRateBps === charged.vatRateBps &&
            line.vatRate === charged.vatRate
          );
        })));
  const context = await loadEconomicsContext(
    scope,
    version.pricing,
    share,
    version.jobId,
    version.id,
    version.pricedFor,
    committed,
  );
  const costLines = [
    ...version.lines.filter((line) => accepted.includes(line.lineKey)),
    ...(choice.extraLines ?? []),
  ];
  const terms = await quotePaymentTerms(scope, version.pricing);
  const basis = await checkQuoteEconomics(
    { ...context, committedRoutePayPence: 0, committedGiftPayPence: 0 },
    {
      costLines,
      chargedLines,
      terms,
      paymentOption: choice.paymentOption,
      routePayPence:
        choice.routeBandPence === undefined
          ? context.committedRoutePayPence
          : routePayForEconomics(costLines, choice.routeBandPence),
      extraPayPence: giftPayOf(choice.gift, share, context.payRateCard, context.payTiers ?? null),
    },
  );
  if (!basis.passed) {
    const error = new QuoteEconomicsError(version.jobId, version.id, basis);
    if (!committed) throw error;
    basis.grandfathered = true;
    if (!choice.probe) await raiseQuoteEconomics(scope, error);
  }
  return { basis, terms };
}
