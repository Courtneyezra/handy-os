/**
 * The handyman's quote.
 *
 * A read, apart from nothing: approving and editing go through the one price writer. What the
 * handyman is shown is his pay, the steps he may take, and, read-only, the rates the quote is priced
 * at (his pay an hour and the materials markup, PRD requirement 17). A customer price is not in this view.
 * It says when the customer has sent no photo or video, so he knows he is quoting from her words,
 * how the version is set out for her (the directives kept with it, never why), and whether the
 * welcome gift is on offer with it.
 * A quote that leaves the steps is raised on the exceptions table, which is the one queue.
 */
import {
  OPEN_QUESTION_IMPACTS,
  exceptionKey,
  type HandymanQuoteView,
  type QuoteVersionStatus,
} from '@handy-os/contracts';
import { openException } from '@handy-os/desk';
import { schema, type BusinessScope } from '@handy-os/db';
import { allowedMinutes, stepMinutesFor } from '@handy-os/domain';
import {
  profileRates,
  payOf,
  quoteLinkWasSent,
  type HandymanRatesReader,
  type QuoteLineView,
  loadPricingSettings,
  loadQuoteForJob,
  loadQuoteVersion,
  welcomeGiftOffer,
} from '@handy-os/quoting';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { DraftQuoteSource } from './handyman';
import { mediaAtQuote } from './media';
import { presentationOfVersion } from './presentation';

const { assignments, documents, jobs, quotes, quoteVersions, skus } = schema;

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

export { payOf } from '@handy-os/quoting';

type OpenQuestion = NonNullable<HandymanQuoteView['openQuestions']>[number];
const isImpact = (value: unknown): value is OpenQuestion['impact'] =>
  (OPEN_QUESTION_IMPACTS as readonly unknown[]).includes(value);

/** The draft's open questions as stored, keeping only the well-formed ones. */
export function openQuestionsOf(stored: unknown): OpenQuestion[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((item: unknown) => {
    const { question, impact } = (item ?? {}) as { question?: unknown; impact?: unknown };
    return typeof question === 'string' && question.trim() && isImpact(impact) ? [{ question, impact }] : [];
  });
}

/** Commercial changes from the stored diff; quoteForHandyman also compares assumptions and exclusions. */
function redraftOf(stored: unknown): { versionNo: number; lineKeys: Set<string> } | null {
  const diff = stored as {
    fromVersionNo?: unknown;
    added?: Array<{ lineKey?: unknown }>;
    changed?: Array<{ lineKey?: unknown }>;
  } | null;
  if (!diff || typeof diff.fromVersionNo !== 'number') return null;
  const keys = [...(diff.added ?? []), ...(diff.changed ?? [])].flatMap((line) =>
    typeof line.lineKey === 'string' ? [line.lineKey] : [],
  );
  return { versionNo: diff.fromVersionNo, lineKeys: new Set(keys) };
}

/** The quote the assigned lead may approve. Null when it is not his, or there is nothing to show. */
export async function quoteForHandyman(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  readRates: HandymanRatesReader = profileRates,
): Promise<HandymanQuoteView | null> {
  if (!(await isLead(scope, jobId, partyId))) return null;
  const quote = await loadQuoteForJob(scope, jobId);
  if (!quote?.current) return null;
  const { settings } = await loadPricingSettings(scope);
  // A revision waiting beside the version he approved is the one his decision is about.
  const current = quote.revision ?? quote.current;
  const catalogue = await scope.tx
    .select({ skuCode: skus.code, name: skus.name })
    .from(skus)
    .where(and(eq(skus.businessId, scope.businessId), eq(skus.kind, 'material'), eq(skus.isActive, true)))
    .orderBy(asc(skus.name));
  const rates = await readRates(scope, current);
  const proofIds = [...current.lines, ...current.alternatives].flatMap((line) =>
    line.materials.flatMap((material) => (material.receiptDocumentId ? [material.receiptDocumentId] : [])),
  );
  const pricePhotos = new Set(
    proofIds.length
      ? (
          await scope.tx
            .select({ id: documents.id })
            .from(documents)
            .where(
              and(
                eq(documents.businessId, scope.businessId),
                inArray(documents.id, proofIds),
                eq(documents.kind, 'price_photo'),
              ),
            )
        ).map((row) => row.id)
      : [],
  );
  const draft = current.status === 'draft' || current.status === 'revision';
  const redraft = draft ? redraftOf(current.diff) : null;
  if (redraft && current.supersedesVersionId) {
    const previous = await loadQuoteVersion(scope, current.supersedesVersionId);
    const wordsOf = (line: QuoteLineView) =>
      JSON.stringify([line.assumptions, line.notIncluded, line.scopeSteps ?? []]);
    for (const line of current.lines) {
      const before = previous?.lines.find((old) => old.lineKey === line.lineKey);
      if (before && wordsOf(before) !== wordsOf(line)) redraft.lineKeys.add(line.lineKey);
    }
    // The stored diff covers the counted lines only, so an option is compared whole.
    const whole = (line: QuoteLineView) =>
      JSON.stringify([
        line.description,
        line.minutes,
        line.materials.map((material) => [material.name, material.quantity]),
        wordsOf(line),
      ]);
    for (const option of current.alternatives) {
      const before = previous?.alternatives.find((old) => old.lineKey === option.lineKey);
      if (!before || whole(before) !== whole(option)) redraft.lineKeys.add(option.lineKey);
    }
  }
  const openQuestions = draft ? openQuestionsOf(current.openQuestions) : [];
  // Once the customer has answered a line, an edit leaves the options behind (the price writer), so a
  // draft stops showing them.
  const answered = current.lines.some((line) => line.status === 'accepted' || line.status === 'declined');
  const options = (draft && answered ? [] : current.alternatives)
    .filter((option) => option.status !== 'declined')
    .flatMap((option) => {
      const counted = current.lines.find((line) => line.eitherOr === option.eitherOr);
      return counted ? [{ insteadOfLineKey: counted.lineKey, option }] : [];
    });
  const presentation = await presentationOfVersion(scope, current);
  const [job] = await scope.tx
    .select({ customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  // The gift is the customer's to pick on her page; he is only told whether it is on offer.
  const gift = job
    ? await welcomeGiftOffer(scope, {
        version: current,
        jobId,
        customerPartyId: job.customerPartyId,
        handymanPartyId: partyId,
      })
    : null;
  const lineView = (line: QuoteLineView) => {
    const step = line.aiMinutes == null ? null : stepMinutesFor(line.aiMinutes, settings.timeSteps);
    const allowed =
      step == null || line.aiMinutes == null
        ? []
        : allowedMinutes(line.aiMinutes, step, settings.handymanMaxSteps);
    return {
      lineKey: line.lineKey,
      description: line.description,
      category: line.category,
      assumptions: Array.isArray(line.assumptions)
        ? line.assumptions.filter((word): word is string => typeof word === 'string')
        : [],
      notIncluded: Array.isArray(line.notIncluded)
        ? line.notIncluded.filter((word): word is string => typeof word === 'string')
        : [],
      steps: Array.isArray(line.scopeSteps)
        ? line.scopeSteps.filter((word): word is string => typeof word === 'string')
        : [],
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
        ...(material.receiptDocumentId && pricePhotos.has(material.receiptDocumentId)
          ? { pricePhoto: true as const }
          : {}),
        ...(material.estimate ? { estimate: true as const } : {}),
        ...(material.customerSupplies ? { customerSupplies: true as const } : {}),
      })),
      confidence: line.confidence ?? null,
      ...(redraft ? { changedInRedraft: redraft.lineKeys.has(line.lineKey) } : {}),
    };
  };
  return {
    jobId,
    quoteId: quote.quoteId,
    versionId: current.id,
    versionNo: current.versionNo,
    status: current.status,
    editable: draft,
    pendingDecision: quote.held !== null,
    linkSent: current.status === 'approved' && (await quoteLinkWasSent(scope, current.id)),
    payPence: payOf(current, settings.handymanLabourSharePercent),
    customerVersion: { detail: presentation.detail, leadWith: presentation.leadWith },
    welcomeGift: gift !== null,
    withoutMedia: (await mediaAtQuote(scope, jobId, null)).withoutMedia,
    maxSteps: settings.handymanMaxSteps,
    ...(openQuestions.length ? { openQuestions } : {}),
    ...(options.length
      ? {
          alternatives: options.map(({ insteadOfLineKey, option }) => ({
            insteadOfLineKey,
            ...lineView(option),
          })),
        }
      : {}),
    ...(draft && current.clarification != null ? { sentBack: true } : {}),
    ...(draft && (await openException(scope, exceptionKey.visitNeeded(jobId))) ? { visitFlagged: true } : {}),
    ...(redraft ? { redraftOf: { versionNo: redraft.versionNo } } : {}),
    lines: current.lines.map(lineView),
    catalogue,
    rates: {
      source: rates.source,
      materialsMarkupPercent: rates.materialsMarkupPercent,
      lines: rates.lines,
    },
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
  // While a revision waits for him, it is the version that stands for his decision.
  if ((quote.revision ?? quote.current).id === versionId) return { state: 'ready' };
  const other = await loadQuoteVersion(scope, versionId);
  if (!other || other.jobId !== jobId) return { state: 'missing' };
  return { state: 'stale', status: other.status };
}
