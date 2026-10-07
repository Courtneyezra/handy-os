/**
 * The handyman's quote.
 *
 * A read, apart from nothing: approving and editing go through the one price writer. What the
 * handyman is shown is his pay and the steps he may take. A customer price is not in this view.
 * A quote that leaves the steps is raised on the exceptions table, which is the one queue.
 */
import type { HandymanQuoteView, QuoteVersionStatus } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { allowedMinutes, handymanPayPence, stepMinutesFor, vatWithin } from '@handy-os/domain';
import {
  loadPricingSettings,
  loadQuoteForJob,
  loadQuoteVersion,
  type QuoteVersionView,
} from '@handy-os/quoting';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { DraftQuoteSource } from './handyman';

const { assignments, quotes, quoteVersions, skus } = schema;

/** Jobs whose standing quote is still a draft, among the jobs asked about. */
export const jobsWithDraftQuotes: DraftQuoteSource = async (scope, _partyId, jobIds) => {
  if (!jobIds.length) return new Set();
  const rows = await scope.tx
    .select({ jobId: quotes.jobId })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.status, 'draft'),
        inArray(quotes.jobId, [...jobIds]),
      ),
    );
  return new Set(rows.map((row) => row.jobId));
};

async function isLead(scope: BusinessScope, jobId: string, partyId: string): Promise<boolean> {
  const [lead] = await scope.tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.contractorPartyId, partyId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return Boolean(lead);
}

/** His pay for a version: his share of the labour net of VAT, plus what a receipt cost him. */
export function payOf(version: QuoteVersionView, sharePercent: number): number {
  const labourPence = version.lines.reduce((sum, line) => sum + line.labourPence, 0);
  const vatPence = version.lines.reduce((sum, line) => sum + vatWithin(line.labourPence, line.vatRateBps), 0);
  const receiptCostPence = version.lines.reduce(
    (sum, line) =>
      sum +
      line.materials.reduce(
        (materials, material) =>
          materials + (material.receiptDocumentId ? material.unitCostPence * material.quantity : 0),
        0,
      ),
    0,
  );
  return handymanPayPence({ labourPence, vatPence, sharePercent, receiptCostPence });
}

/** The quote the assigned lead may approve. Null when it is not his, or there is nothing to show. */
export async function quoteForHandyman(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
): Promise<HandymanQuoteView | null> {
  if (!(await isLead(scope, jobId, partyId))) return null;
  const quote = await loadQuoteForJob(scope, jobId);
  if (!quote?.current) return null;
  const { settings } = await loadPricingSettings(scope);
  const current = quote.current;
  const catalogue = await scope.tx
    .select({ skuCode: skus.code, name: skus.name })
    .from(skus)
    .where(and(eq(skus.businessId, scope.businessId), eq(skus.kind, 'material'), eq(skus.isActive, true)))
    .orderBy(asc(skus.name));
  return {
    jobId,
    quoteId: quote.quoteId,
    versionId: current.id,
    versionNo: current.versionNo,
    status: current.status,
    editable: current.status === 'draft',
    pendingDecision: quote.held !== null,
    payPence: payOf(current, settings.handymanLabourSharePercent),
    maxSteps: settings.handymanMaxSteps,
    lines: current.lines.map((line) => {
      const step = line.aiMinutes == null ? null : stepMinutesFor(line.aiMinutes, settings.timeSteps);
      const allowed =
        step == null || line.aiMinutes == null
          ? []
          : allowedMinutes(line.aiMinutes, step, settings.handymanMaxSteps);
      return {
        lineKey: line.lineKey,
        description: line.description,
        minutes: line.minutes,
        aiMinutes: line.aiMinutes,
        stepMinutes: step,
        allowedLowMinutes: allowed[0] ?? null,
        allowedHighMinutes: allowed.at(-1) ?? null,
        materials: line.materials.map((material) => ({
          skuCode: material.skuCode,
          name: material.name,
          quantity: material.quantity,
          receipt: material.receiptDocumentId != null,
          ...(material.receiptDocumentId && material.unitCostPence > 0
            ? { receiptDocumentId: material.receiptDocumentId, receiptUnitPence: material.unitCostPence }
            : {}),
        })),
      };
    }),
    catalogue,
  };
}

/**
 * Whether this version is the one standing on this job, and the caller is its lead. A version of
 * another job, or none, is missing. A version of this job that no longer stands is stale.
 */
export async function standingForLead(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  versionId: string,
): Promise<{ state: 'ready' } | { state: 'missing' } | { state: 'stale'; status: QuoteVersionStatus }> {
  if (!(await isLead(scope, jobId, partyId))) return { state: 'missing' };
  const quote = await loadQuoteForJob(scope, jobId);
  if (!quote?.current) return { state: 'missing' };
  if (quote.current.id === versionId) return { state: 'ready' };
  const other = await loadQuoteVersion(scope, versionId);
  if (!other || other.jobId !== jobId) return { state: 'missing' };
  return { state: 'stale', status: other.status };
}
