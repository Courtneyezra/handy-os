/**
 * What the quote agent's read tools answer from this business's rows (WP5): `materials_catalogue`
 * (the price list's materials), `similar_past_quotes` (approved quotes of the same category, by their
 * time and materials) and `prior_attempt` (the job's quote as it stands, for a redraft). Every one is
 * a read. A catalogue item is cited as `sku:<code>`, which is what the price writer resolves.
 * Proved by `agent-quote.test.ts`.
 */
import {
  isJobCategory,
  MATERIAL_GROUPS,
  MATERIAL_SUPPLIERS,
  type JobCategory,
  type OpenQuestionImpact,
} from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import type { PriceFactorBasis } from '@handy-os/domain';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { suppliesGroup } from './materials/catalogue-import';
import { loadMaterialsSettings } from './materials/settings';
import { loadQuoteVersion } from './quotes';
import { isServiceOptionLine } from './service-options';

const { jobs, quoteLines, quoteLineMaterials, quoteVersions, quotes, skus } = schema;

export const skuRef = (code: string): string => `sku:${code}`;
export const skuCodeOf = (ref: string): string | null => (ref.startsWith('sku:') ? ref.slice(4) : null);

export interface CatalogueEntry {
  ref: string;
  name: string;
  unit: string;
  unitCostPence: number;
  category: JobCategory;
}

/**
 * The price list's active materials, those of the category first, as many as
 * `materials.catalogue_limit`. An imported item is left out when its price is older than
 * `materials.stale_after_days`, or when the sourcing setting routes its group to another kind of
 * supplier: the quote agent cites only a price a supplier stands behind. An item a person entered has
 * no captured price and is exempt from the freshness check; active status, routing and the
 * catalogue limit still apply.
 */
/** The filter both reads of the catalogue share: active, fresh, and routed to its supplier. */
async function catalogueFilter(scope: BusinessScope, now: Date) {
  const { settings } = await loadMaterialsSettings(scope);
  const freshSince = new Date(now.getTime() - settings.staleAfterDays * 24 * 60 * 60 * 1000);
  // The filters run in the database: an imported catalogue is thousands of rows.
  const routed = MATERIAL_SUPPLIERS.flatMap((supplier) => {
    const groups = MATERIAL_GROUPS.filter((group) => suppliesGroup(settings.sourcing, supplier, group));
    return groups.length ? [and(eq(skus.supplier, supplier), inArray(skus.materialGroup, groups))] : [];
  });
  const where = and(
    eq(skus.businessId, scope.businessId),
    eq(skus.kind, 'material'),
    eq(skus.isActive, true),
    or(isNull(skus.priceCapturedAt), gte(skus.priceCapturedAt, freshSince)),
    or(
      isNull(skus.materialGroup),
      isNull(skus.supplier),
      notInArray(skus.supplier, [...MATERIAL_SUPPLIERS]),
      ...routed,
    ),
  );
  return { where, limit: settings.catalogueLimit };
}

const entryOf = (row: typeof skus.$inferSelect): CatalogueEntry => ({
  ref: skuRef(row.code),
  name: row.name,
  unit: row.unitLabel ?? 'item',
  unitCostPence: row.unitCostPence ?? 0,
  category: row.category,
});

export async function materialsCatalogue(
  scope: BusinessScope,
  category: string | null,
  now: Date = new Date(),
): Promise<CatalogueEntry[]> {
  const { where, limit } = await catalogueFilter(scope, now);
  const rows = await scope.tx
    .select()
    .from(skus)
    .where(where)
    .orderBy(...(isJobCategory(category) ? [desc(eq(skus.category, category))] : []), asc(skus.code))
    .limit(limit);
  return rows.map(entryOf);
}

/**
 * The price list searched by words: the active materials whose name holds any of them, the ones
 * holding the most first, as many as `materials.catalogue_limit`. The same freshness and sourcing
 * rules as `materialsCatalogue`, so the quote agent still cites only a price a supplier stands
 * behind. Words are letters and digits only; anything else in them is dropped.
 */
export async function searchMaterialsCatalogue(
  scope: BusinessScope,
  terms: readonly string[],
  now: Date = new Date(),
): Promise<CatalogueEntry[]> {
  const words = [
    ...new Set(
      terms.map((term) => term.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((w) => w.length >= 3),
    ),
  ].slice(0, 30);
  if (!words.length) return [];
  const { where, limit } = await catalogueFilter(scope, now);
  const hits = sql.join(
    words.map((word) => sql`(case when ${skus.name} ilike ${`%${word}%`} then 1 else 0 end)`),
    sql` + `,
  );
  const rows = await scope.tx
    .select()
    .from(skus)
    .where(and(where, or(...words.map((word) => ilike(skus.name, `%${word}%`)))))
    .orderBy(desc(sql`(${hits})`), asc(skus.code))
    .limit(limit);
  return rows.map(entryOf);
}

export interface PastQuoteRead {
  ref: string;
  category: string;
  lines: Array<{ description: string; hours: number; materials: string[] }>;
}

/** The latest approved quotes with a line of this category: their time and materials, never their price. */
export async function similarPastQuotes(
  scope: BusinessScope,
  category: string | null,
  options: { limit?: number; excludeJobId?: string } = {},
): Promise<PastQuoteRead[]> {
  if (!category) return [];
  const versions = await scope.tx
    .selectDistinct({ id: quoteVersions.id, createdAt: quoteVersions.createdAt, jobId: quotes.jobId })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(
      quoteLines,
      and(
        eq(quoteLines.businessId, quoteVersions.businessId),
        eq(quoteLines.quoteVersionId, quoteVersions.id),
      ),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quoteVersions.status, 'approved'),
        eq(quoteLines.category, category as JobCategory),
        ne(quoteLines.priceBasis, 'service_option'),
        eq(quoteLines.spare, false),
      ),
    )
    .orderBy(desc(quoteVersions.createdAt))
    .limit((options.limit ?? 3) + 1);
  const chosen = versions.filter((v) => v.jobId !== options.excludeJobId).slice(0, options.limit ?? 3);
  if (!chosen.length) return [];
  const lines = await scope.tx
    .select({
      versionId: quoteLines.quoteVersionId,
      lineId: quoteLines.id,
      description: quoteLines.description,
      minutes: quoteLines.minutes,
      position: quoteLines.position,
    })
    .from(quoteLines)
    .where(
      and(
        eq(quoteLines.businessId, scope.businessId),
        inArray(
          quoteLines.quoteVersionId,
          chosen.map((v) => v.id),
        ),
        // A service option a customer chose is not work: the agent never sees one to copy.
        ne(quoteLines.priceBasis, 'service_option'),
        eq(quoteLines.spare, false),
      ),
    );
  const materials = lines.length
    ? await scope.tx
        .select({ lineId: quoteLineMaterials.quoteLineId, code: skus.code })
        .from(quoteLineMaterials)
        .innerJoin(
          skus,
          and(eq(skus.businessId, quoteLineMaterials.businessId), eq(skus.id, quoteLineMaterials.skuId)),
        )
        .where(
          and(
            eq(quoteLineMaterials.businessId, scope.businessId),
            inArray(
              quoteLineMaterials.quoteLineId,
              lines.map((l) => l.lineId),
            ),
          ),
        )
    : [];
  return chosen.map((v) => ({
    ref: `quote:${v.id}`,
    category,
    lines: lines
      .filter((l) => l.versionId === v.id)
      .sort((a, b) => a.position - b.position)
      .map((l) => ({
        description: l.description,
        hours: Math.round((l.minutes / 60) * 4) / 4,
        materials: materials.filter((m) => m.lineId === l.lineId).map((m) => skuRef(m.code)),
      })),
  }));
}

export interface PriorAttemptRead {
  versionId: string;
  versionNo: number;
  lines: Array<{
    lineKey: string;
    /** Set on an either-or option: the key of the line it may be kept in place of. */
    insteadOf?: string;
    description: string;
    category: JobCategory;
    subcategories: string[];
    assumptions: string[];
    notIncluded: string[];
    hours: number;
    quantity: number | null;
    extraMinutes?: number;
    materials: Array<{ ref: string; quantity: number; customerSupplies?: boolean }>;
    allowances: Array<{ name: string; quantity: number; customerSupplies?: boolean }>;
  }>;
  openQuestions: Array<{ question: string; impact: OpenQuestionImpact }>;
  clarification: string | null;
}

/** The job's quote as it stands (draft or approved), for the agent to redraft from; null when it has none. */
export async function priorAttempt(
  scope: BusinessScope,
  jobId: string,
  sourceVersionId?: string,
): Promise<PriorAttemptRead | null> {
  const [current] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .innerJoin(jobs, and(eq(jobs.businessId, quotes.businessId), eq(jobs.id, quotes.jobId)))
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        sourceVersionId
          ? eq(quoteVersions.id, sourceVersionId)
          : inArray(quoteVersions.status, ['draft', 'approved']),
      ),
    );
  if (!current) return null;
  const version = await loadQuoteVersion(scope, current.id);
  if (!version) return null;
  const basis = (version.pricing as { factorBasis?: PriceFactorBasis } | null)?.factorBasis;
  const recorded = [...(basis?.lines ?? []), ...(basis?.alternatives ?? []).map((other) => other.line)];
  const extras = new Map(recorded.map((line) => [line.key, line.extraMinutes]));
  return {
    versionId: version.id,
    versionNo: version.versionNo,
    lines: version.lines
      .filter((line) => !isServiceOptionLine(line))
      // Each either-or option still open follows the line it may replace.
      .flatMap((line) => [
        line,
        ...version.alternatives
          .filter((option) => option.eitherOr === line.eitherOr && option.status !== 'declined')
          .map((option) => ({ ...option, insteadOf: line.lineKey })),
      ])
      .map((line) => ({
        lineKey: line.lineKey,
        ...('insteadOf' in line ? { insteadOf: line.insteadOf as string } : {}),
        description: line.description,
        category: line.category,
        subcategories: line.subcategories,
        assumptions: line.assumptions as string[],
        notIncluded: line.notIncluded as string[],
        hours: Math.round((line.minutes / 60) * 4) / 4,
        quantity: line.unitCount,
        ...(extras.get(line.lineKey) ? { extraMinutes: extras.get(line.lineKey)! } : {}),
        materials: line.materials
          .filter((m) => m.skuCode)
          .map((m) => ({
            ref: skuRef(m.skuCode as string),
            quantity: m.quantity,
            ...(m.customerSupplies ? { customerSupplies: true } : {}),
          })),
        // What an earlier draft allowed for with no price-list item, by name only: no figure is shown.
        allowances: line.materials
          .filter((m) => m.estimate)
          .map((m) => ({
            name: m.name,
            quantity: m.quantity,
            ...(m.customerSupplies ? { customerSupplies: true } : {}),
          })),
      })),
    openQuestions: openQuestionsOf(version.openQuestions),
    // His answer kept on the draft, else what the caller was told.
    clarification: version.clarification,
  };
}

/** The open questions a version stored, read defensively: a row is data, not a promise of its shape. */
export function openQuestionsOf(
  value: unknown,
): Array<{ question: string; impact: OpenQuestionImpact; field?: string | null }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((q) =>
    q && typeof q === 'object' && typeof (q as { question?: unknown }).question === 'string'
      ? [
          {
            question: (q as { question: string }).question,
            impact: (['high', 'medium', 'low'].includes((q as { impact?: string }).impact ?? '')
              ? (q as { impact: OpenQuestionImpact }).impact
              : 'medium') as OpenQuestionImpact,
            field:
              typeof (q as { field?: unknown }).field === 'string' ? (q as { field: string }).field : null,
          },
        ]
      : [],
  );
}
