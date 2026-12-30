/**
 * Reading quotes: a version with its lines and their materials, a job's quote as it stands, and the
 * versions waiting for the operator. Nothing here writes; the one price writer is price-writer.ts.
 */
import { STAGES_BEFORE_ACCEPTANCE } from '@handy-os/contracts';
import { hasPendingQuoteInput, pendingQuoteInputs } from '@handy-os/desk';
import type { EnvelopeBreach } from '@handy-os/domain';
import { vatWithin } from '@handy-os/domain';
import { IMPORTED_FLAG } from '@handy-os/money';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { PricedMaterial } from './engine-types';

const { jobs, quotes, quoteVersions, quoteLines, quoteLineMaterials, skus } = schema;

export type QuoteVersionRow = typeof quoteVersions.$inferSelect;
export type QuoteLineRow = typeof quoteLines.$inferSelect;

export interface QuoteLineView extends QuoteLineRow {
  materials: PricedMaterial[];
  /** What the line displays: labour, materials at margin and its adjustment. The lines add up to the total. */
  linePence: number;
  /** The VAT inside `linePence`, at the rate the line was priced under. */
  vatPence: number;
}

export interface QuoteVersionView extends QuoteVersionRow {
  jobId: string;
  breaches: EnvelopeBreach[];
  /** The lines the version counts. They add up to its total. */
  lines: QuoteLineView[];
  /** The options of its either-or pairs it does not count, each beside the line of the same `eitherOr`. */
  alternatives: QuoteLineView[];
}

/** How long the work is on site: every line's time and its share of the job's setup and cleanup. */
export function onSiteMinutes(
  lines: ReadonlyArray<Pick<QuoteLineRow, 'minutes' | 'allowanceMinutes'>>,
): number {
  return lines.reduce((sum, line) => sum + line.minutes + line.allowanceMinutes, 0);
}

type PairedLine = Pick<QuoteLineRow, 'minutes' | 'allowanceMinutes' | 'eitherOr'>;

/**
 * How long the work is on site if the customer keeps the longer option of every open either-or pair:
 * the days offered for a date must fit whichever they keep.
 */
export function longestPickMinutes(
  lines: readonly PairedLine[],
  alternatives: ReadonlyArray<PairedLine & Pick<QuoteLineRow, 'status'>>,
): number {
  return alternatives.reduce((sum, option) => {
    const counted = lines.find((line) => line.eitherOr === option.eitherOr);
    return counted && option.status !== 'declined'
      ? sum + Math.max(0, onSiteMinutes([option]) - onSiteMinutes([counted]))
      : sum;
  }, onSiteMinutes(lines));
}

/**
 * The lines a handyman times for a job, in order: each line the customer has not declined, followed
 * by the open either-or option beside it, which names that line's place. A Feed post's parts are in
 * this order.
 */
export function partsAsTimed<L extends { eitherOr: string | null; status: string }>(
  lines: readonly L[],
  alternatives: readonly L[],
): { line: L; insteadOf: number | null }[] {
  const parts: { line: L; insteadOf: number | null }[] = [];
  for (const line of lines) {
    if (line.status === 'declined') continue;
    const at = parts.push({ line, insteadOf: null }) - 1;
    for (const option of alternatives)
      if (line.eitherOr != null && option.eitherOr === line.eitherOr && option.status !== 'declined')
        parts.push({ line: option, insteadOf: at });
  }
  return parts;
}

async function linesOf(
  scope: BusinessScope,
  versionIds: readonly string[],
): Promise<Map<string, QuoteLineView[]>> {
  const out = new Map<string, QuoteLineView[]>();
  if (!versionIds.length) return out;
  const rows = await scope.tx
    .select()
    .from(quoteLines)
    .where(
      and(eq(quoteLines.businessId, scope.businessId), inArray(quoteLines.quoteVersionId, [...versionIds])),
    )
    .orderBy(asc(quoteLines.position));
  const materials = rows.length
    ? await scope.tx
        .select({
          quoteLineId: quoteLineMaterials.quoteLineId,
          skuId: quoteLineMaterials.skuId,
          skuCode: skus.code,
          skuName: skus.name,
          receiptName: quoteLineMaterials.name,
          quantity: quoteLineMaterials.quantity,
          unitCostPence: quoteLineMaterials.unitCostPence,
          receiptDocumentId: quoteLineMaterials.receiptDocumentId,
          source: quoteLineMaterials.source,
          customerSupplies: quoteLineMaterials.customerSupplies,
        })
        .from(quoteLineMaterials)
        .leftJoin(
          skus,
          and(eq(skus.businessId, quoteLineMaterials.businessId), eq(skus.id, quoteLineMaterials.skuId)),
        )
        .where(
          and(
            eq(quoteLineMaterials.businessId, scope.businessId),
            inArray(
              quoteLineMaterials.quoteLineId,
              rows.map((r) => r.id),
            ),
          ),
        )
        .orderBy(asc(sql`coalesce(${skus.code}, ${quoteLineMaterials.name})`))
    : [];
  const byLine = new Map<string, PricedMaterial[]>();
  for (const row of materials) {
    const material: PricedMaterial = {
      skuId: row.skuId,
      skuCode: row.skuCode,
      name: row.skuName ?? row.receiptName ?? '',
      quantity: row.quantity,
      unitCostPence: row.unitCostPence,
      receiptDocumentId: row.receiptDocumentId,
      ...(row.source === 'allowance' ? { estimate: true } : {}),
      ...(row.customerSupplies ? { customerSupplies: true } : {}),
    };
    byLine.set(row.quoteLineId, [...(byLine.get(row.quoteLineId) ?? []), material]);
  }
  for (const row of rows) {
    const linePence = row.labourPence + row.materialsPence + row.adjustmentPence;
    const view: QuoteLineView = {
      ...row,
      materials: byLine.get(row.id) ?? [],
      linePence,
      vatPence: vatWithin(linePence, row.vatRateBps),
    };
    out.set(row.quoteVersionId, [...(out.get(row.quoteVersionId) ?? []), view]);
  }
  return out;
}

async function viewsOf(
  scope: BusinessScope,
  rows: ReadonlyArray<{ version: QuoteVersionRow; jobId: string }>,
): Promise<QuoteVersionView[]> {
  const lines = await linesOf(
    scope,
    rows.map((r) => r.version.id),
  );
  return rows.map(({ version, jobId }) => {
    // Only a cutover quote's own lines may carry the moved-over mark that fixes their tax basis: a model can
    // write any flag, so the pricing record (which no model writes) decides whether the mark is trusted.
    const cutover = (version.pricing as { imported?: unknown } | null)?.imported === true;
    const all = (lines.get(version.id) ?? []).map((line) =>
      cutover || !line.flags.includes(IMPORTED_FLAG)
        ? line
        : { ...line, flags: line.flags.filter((flag) => flag !== IMPORTED_FLAG) },
    );
    return {
      ...version,
      jobId,
      breaches: version.envelopeBreaches as EnvelopeBreach[],
      lines: all.filter((line) => !line.spare),
      alternatives: all.filter((line) => line.spare),
    };
  });
}

const versionWithJob = (scope: BusinessScope) =>
  scope.tx
    .select({ version: quoteVersions, jobId: quotes.jobId })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    );

/** These versions, with their lines and materials, by id. One this business does not have is absent. */
export async function loadQuoteVersions(
  scope: BusinessScope,
  versionIds: readonly string[],
): Promise<Map<string, QuoteVersionView>> {
  if (!versionIds.length) return new Map();
  const rows = await versionWithJob(scope).where(
    and(eq(quoteVersions.businessId, scope.businessId), inArray(quoteVersions.id, [...versionIds])),
  );
  return new Map((await viewsOf(scope, rows)).map((view) => [view.id, view]));
}

/** One version, with its lines and their materials. Null when this business has no such version. */
export async function loadQuoteVersion(
  scope: BusinessScope,
  versionId: string,
): Promise<QuoteVersionView | null> {
  return (await loadQuoteVersions(scope, [versionId])).get(versionId) ?? null;
}

export interface JobQuote {
  quoteId: string;
  /** The version that stands: the engine's draft, or the approved one. */
  current: QuoteVersionView | null;
  /** A version outside the envelope, waiting for the operator. */
  held: QuoteVersionView | null;
  /** A revision of the approved version, for a change the customer made, waiting for its handyman. */
  revision: QuoteVersionView | null;
}

/** Scope-review evidence only: pending inbound fences actions, but must not hide what was quoted. */
export async function scopeReviewLineTitles(
  scope: BusinessScope,
  jobId: string,
  quoteId: string,
): Promise<string[]> {
  const rows = await scope.tx
    .selectDistinct({ title: quoteLines.description })
    .from(quoteLines)
    .innerJoin(
      quoteVersions,
      and(
        eq(quoteVersions.businessId, quoteLines.businessId),
        eq(quoteVersions.id, quoteLines.quoteVersionId),
      ),
    )
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(quoteLines.businessId, scope.businessId),
        eq(jobs.id, jobId),
        eq(quotes.id, quoteId),
        eq(quoteVersions.scopeVersion, jobs.scopeVersion),
        inArray(quoteVersions.status, ['draft', 'approved', 'held', 'offered']),
      ),
    );
  return rows.map((row) => row.title);
}

/**
 * A job's quote as it stands. Null when the job has none. It locks the job and then its customer
 * (`hasPendingQuoteInput`), so the answer holds until the caller's transaction ends: a caller that
 * writes on it needs this one, and a request that only shows it reads `readQuoteForJob`.
 */
export async function loadQuoteForJob(scope: BusinessScope, jobId: string): Promise<JobQuote | null> {
  return quoteForJob(scope, jobId, 'locking');
}

/**
 * `loadQuoteForJob` as a reading that locks nothing, for a request that only shows the quote. A
 * quote link's preview that took the job and customer locks deadlocked with a step that had touched
 * the customer before it reached the job.
 */
export async function readQuoteForJob(scope: BusinessScope, jobId: string): Promise<JobQuote | null> {
  return quoteForJob(scope, jobId, 'reading');
}

/** The price a customer accepted on a job: which version, what it came to, and the scope it describes. */
export interface AcceptedPrice {
  versionId: string;
  versionNo: number;
  totalPence: number;
  depositPence: number;
  scopeVersion: number;
}

/**
 * The price the customer accepted, whatever scope it describes. A change to the work after acceptance
 * moves the job to a new scope, and `loadQuoteForJob`, which reads only the current scope, then finds
 * no price at all: this still reads the one they agreed. Null before acceptance, and on a closed job.
 */
export async function acceptedPriceOf(scope: BusinessScope, jobId: string): Promise<AcceptedPrice | null> {
  const [row] = await scope.tx
    .select({
      versionId: quoteVersions.id,
      versionNo: quoteVersions.versionNo,
      totalPence: quoteVersions.totalPence,
      depositPence: quoteVersions.depositPence,
      scopeVersion: quoteVersions.scopeVersion,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(jobs.id, jobId),
        isNull(jobs.closedAt),
        notInArray(jobs.stage, [...STAGES_BEFORE_ACCEPTANCE]),
        eq(quoteVersions.status, 'approved'),
      ),
    )
    .orderBy(desc(quoteVersions.versionNo))
    .limit(1);
  return row ?? null;
}

async function quoteForJob(
  scope: BusinessScope,
  jobId: string,
  how: 'locking' | 'reading',
): Promise<JobQuote | null> {
  const mine = and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId));
  const jobRead = scope.tx.select({ scopeVersion: jobs.scopeVersion }).from(jobs).where(mine);
  const [job] = how === 'locking' ? await jobRead.for('no key update') : await jobRead;
  const [quote] = await scope.tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(and(eq(quotes.businessId, scope.businessId), eq(quotes.jobId, jobId)));
  if (!quote) return null;
  const rows = await versionWithJob(scope).where(
    and(
      eq(quoteVersions.businessId, scope.businessId),
      eq(quoteVersions.quoteId, quote.id),
      inArray(quoteVersions.status, ['draft', 'approved', 'held', 'revision']),
    ),
  );

  const ofScope = (await viewsOf(scope, rows)).filter((view) => view.scopeVersion === job?.scopeVersion);
  const views = [];
  if (how === 'locking') {
    for (const view of ofScope) if (!(await hasPendingQuoteInput(scope, jobId, view.id))) views.push(view);
  } else {
    const pending = await pendingQuoteInputs(
      scope,
      ofScope.map((view) => ({ jobId, versionId: view.id })),
    );
    views.push(...ofScope.filter((view) => !pending.has(view.id)));
  }
  return {
    quoteId: quote.id,
    current: views.find((v) => v.status === 'draft' || v.status === 'approved') ?? null,
    held: views.find((v) => v.status === 'held') ?? null,
    revision: views.find((v) => v.status === 'revision') ?? null,
  };
}

/**
 * The version that stands on each of these jobs, by job: the engine's draft, or the approved one.
 * A reading for screens, which locks nothing: whatever writes on a version locks its job itself
 * (`assertQuoteScopeCurrent`, `hasPendingQuoteInput`).
 */
export async function loadCurrentQuoteVersions(
  scope: BusinessScope,
  jobIds: readonly string[],
): Promise<Map<string, QuoteVersionView>> {
  const out = new Map<string, QuoteVersionView>();
  if (!jobIds.length) return out;
  const currentJobs = await scope.tx
    .select({ id: jobs.id, scopeVersion: jobs.scopeVersion })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), inArray(jobs.id, [...jobIds])));
  const rows = await versionWithJob(scope).where(
    and(
      eq(quoteVersions.businessId, scope.businessId),
      inArray(quotes.jobId, [...jobIds]),
      inArray(quoteVersions.status, ['draft', 'approved']),
    ),
  );
  const current = (await viewsOf(scope, rows)).filter((view) =>
    currentJobs.some((job) => job.id === view.jobId && job.scopeVersion === view.scopeVersion),
  );
  const pending = await pendingQuoteInputs(
    scope,
    current.map((view) => ({ jobId: view.jobId, versionId: view.id })),
  );
  for (const view of current) if (!out.has(view.jobId) && !pending.has(view.id)) out.set(view.jobId, view);
  return out;
}

/** The operator's exceptions from quoting: every version outside the envelope that is waiting for a decision, oldest first. */
export async function listHeldQuoteVersions(scope: BusinessScope): Promise<QuoteVersionView[]> {
  const rows = await versionWithJob(scope)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.status, 'held')))
    .orderBy(asc(quoteVersions.createdAt), desc(quoteVersions.versionNo));
  return viewsOf(scope, rows);
}

export interface DraftedQuote {
  quoteId: string;
  versionId: string;
  versionNo: number;
  /** False when this scope of the job already had its draft: nothing was priced or written again. */
  created: boolean;
  /**
   * A re-price asked to keep the standing version when it charges the same (`keepIfUnchanged`), and
   * it did: `versionId` is the standing version, untouched.
   */
  unchanged?: boolean;
  /**
   * The price-first test's other answers, priced in place of the line each names and written nowhere
   * (`AgentDraftInput.testAlternatives`): the quote's total and the total with that other answer.
   * Present only on the draft that was just written.
   */
  priceFirst?: Array<{ lineKey: string; quoteTotalPence: number; otherTotalPence: number }>;
}

/**
 * The engine's draft for the job's scope as it stands, if it has been made: one draft per scope of
 * a job, whatever became of it since. Null for a job this business does not have.
 */
export async function findEngineDraft(
  scope: BusinessScope,
  jobId: string,
): Promise<{ scopeVersion: number; existing: DraftedQuote | null } | null> {
  const [job] = await scope.tx
    .select({ scopeVersion: jobs.scopeVersion })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job) return null;
  const [existing] = await scope.tx
    .select({
      quoteId: quoteVersions.quoteId,
      versionId: quoteVersions.id,
      versionNo: quoteVersions.versionNo,
    })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        eq(quoteVersions.scopeVersion, job.scopeVersion),
        isNull(quoteVersions.supersedesVersionId),
      ),
    );
  return { scopeVersion: job.scopeVersion, existing: existing ? { ...existing, created: false } : null };
}
