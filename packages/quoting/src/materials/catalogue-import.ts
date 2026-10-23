/**
 * The one way a supplier's items reach the price list: an import run. A supplier adapter (Screwfix
 * through Apify, a merchant's trade price list) turns what it fetched into `SupplierProduct`s; this
 * writes them onto `skus` as materials, each with its event, and records the run.
 *
 * An item is found again by its supplier and item number. A new one is added under the code
 * `<PREFIX>-<item number>`; one already there has its trade cost and provenance refreshed, and the
 * time the supplier stood behind the price moves on. Older captures leave the stored item unchanged
 * and emit no price event. For accepted items a `sku.priced` event names the run,
 * so the price history is the event record. Nothing is deleted: an item the supplier stops listing
 * simply goes stale, and the quote agent stops seeing it (`materials.stale_after_days`).
 *
 * A merchant's price list is one run in one transaction. A Screwfix crawl is too big for that: it
 * opens its run (`openMaterialImport`), writes each page of items onto it in a transaction of its own
 * (`recordMaterialImport` with `page`), and closes it (`closeMaterialImport`). A crawl that stops
 * part way has changed only the items it read.
 *
 * A quote's materials are copied onto its lines when it is priced, so a run never moves a price a
 * customer has seen.
 */
import { randomUUID } from 'node:crypto';
import {
  SUPPLIER_ROUTE,
  type Actor,
  type JobCategory,
  type MaterialGroup,
  type MaterialImportSource,
  type MaterialSupplier,
  type SupplyRoute,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';

const { events, materialImports, skus } = schema;

/** A supplier's item as an adapter normalised it: costs in pence, before VAT and before margin. */
export interface SupplierProduct {
  supplier: MaterialSupplier;
  supplierItemNumber: string;
  name: string;
  category: JobCategory;
  group: MaterialGroup;
  /** The trade cost ex VAT: the price list's cost basis. */
  unitCostPence: number;
  unitLabel?: string | null;
  priceIncVatPence?: number | null;
  brand?: string | null;
  supplierCategory?: string | null;
  supplierUrl?: string | null;
  imageUrl?: string | null;
  /** When the supplier stood behind this item's price, when it differs from the run's. */
  capturedAt?: Date | null;
}

/** Why an adapter or the run left a row out, counted. */
export type SkipCounts = Record<string, number>;

export function countSkip(counts: SkipCounts, reason: string, by = 1): void {
  counts[reason] = (counts[reason] ?? 0) + by;
}

/** The code prefix of each supplier's items on the price list. */
export const SUPPLIER_CODE_PREFIX: Record<MaterialSupplier, string> = {
  screwfix: 'SFX',
  travis_perkins: 'TP',
  jewson: 'JEW',
  selco: 'SEL',
};

/** The price-list code an imported item is given: SFX-469JE. */
export function supplierSkuCode(supplier: MaterialSupplier, itemNumber: string): string {
  return `${SUPPLIER_CODE_PREFIX[supplier]}-${itemNumber
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')}`;
}

/** Whether the sourcing setting lets this supplier supply this group. */
export const suppliesGroup = (
  sourcing: Record<MaterialGroup, SupplyRoute>,
  supplier: MaterialSupplier,
  group: MaterialGroup,
): boolean => sourcing[group] === SUPPLIER_ROUTE[supplier];

export interface ImportRunInput {
  supplier: MaterialSupplier;
  source: MaterialImportSource;
  products: readonly SupplierProduct[];
  /**
   * The open crawl these items are a page of, and where in its step's dataset the page starts.
   * Absent, the items are a run of their own, recorded and closed here.
   */
  page?: MaterialImportPage | null;
  /** What the adapter already left out, by reason. */
  skipped?: SkipCounts;
  /** Set when the fetch itself failed: the run is recorded as failed and writes no item. */
  failure?: string | null;
  /** Anything else worth keeping on the run: counts, never an item or a person. */
  detail?: Record<string, number | string>;
  sourcing: Record<MaterialGroup, SupplyRoute>;
  startedAt: Date;
  /** When the run ended; now when absent. */
  finishedAt?: Date;
  /** When the supplier stood behind these prices: when they were fetched or exported. */
  capturedAt: Date;
  by: Actor;
}

/** A page of an open crawl: the run, its step, the item it starts at, and how many raw items it is. */
export interface MaterialImportPage {
  importId: string;
  step: number;
  offset: number;
  items: number;
  /** What the page is estimated to have cost at Apify, added to the run's spend. */
  chargedUsd: number;
}

export interface ImportRunResult {
  importId: string;
  outcome: 'completed' | 'failed';
  added: number;
  priced: number;
  skipped: number;
  skippedBy: SkipCounts;
}

/** The page was read in already, or the run is no longer open: another slice got there first. */
export class MaterialImportConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MaterialImportConflictError';
  }
}

const IN_CHUNK = 500;
const pricedKey = (skuId: string, importId: string) => `sku.priced:${skuId}:${importId}`;

/**
 * Write one run's items onto the price list, in the caller's transaction: the one way an item gets
 * there. Without `page`, the run is recorded and closed here too; with it, the items are a page of an
 * open crawl, whose counts and `items_read` move on, and the run stays open.
 */
export async function recordMaterialImport(
  scope: BusinessScope,
  input: ImportRunInput,
): Promise<ImportRunResult> {
  const importId = input.page?.importId ?? randomUUID();
  // A page locks its run first, so two slices of one crawl never write the same page.
  const run = input.page ? await lockOpenRun(scope, input.page) : null;
  const skippedBy: SkipCounts = { ...input.skipped };
  let added = 0;
  let priced = 0;

  if (!input.failure) {
    // One item per number: the first the adapter gave wins, as its list is ordered.
    const products = new Map<string, SupplierProduct>();
    for (const product of input.products) {
      if (product.supplier !== input.supplier) countSkip(skippedBy, 'other_supplier');
      else if (!suppliesGroup(input.sourcing, product.supplier, product.group))
        countSkip(skippedBy, 'routed_elsewhere');
      else if (products.has(product.supplierItemNumber)) countSkip(skippedBy, 'duplicate');
      else products.set(product.supplierItemNumber, product);
    }

    const existing = new Map<string, typeof skus.$inferSelect>();
    const numbers = [...products.keys()];
    for (let i = 0; i < numbers.length; i += IN_CHUNK) {
      const rows = await scope.tx
        .select()
        .from(skus)
        .where(
          and(
            eq(skus.businessId, scope.businessId),
            eq(skus.supplier, input.supplier),
            inArray(skus.supplierItemNumber, numbers.slice(i, i + IN_CHUNK)),
          ),
        )
        .for('update');
      for (const row of rows) existing.set(row.supplierItemNumber!, row);
    }

    // An item two categories both list is met twice in one crawl: it is priced the first time.
    const pricedThisRun = new Set<string>();
    if (run) {
      const keys = [...existing.values()].map((row) => pricedKey(row.id, importId));
      for (let i = 0; i < keys.length; i += IN_CHUNK) {
        const rows = await scope.tx
          .select({ subjectId: events.subjectId })
          .from(events)
          .where(
            and(
              eq(events.businessId, scope.businessId),
              inArray(events.idempotencyKey, keys.slice(i, i + IN_CHUNK)),
            ),
          );
        for (const row of rows) pricedThisRun.add(row.subjectId);
      }
    }

    for (const product of products.values()) {
      const found = existing.get(product.supplierItemNumber);
      if (found && found.kind !== 'material') {
        countSkip(skippedBy, 'not_a_material');
        continue;
      }
      if (found && pricedThisRun.has(found.id)) {
        countSkip(skippedBy, 'duplicate');
        continue;
      }
      const capturedAt = product.capturedAt ?? input.capturedAt;
      const provenance = {
        name: product.name,
        category: product.category,
        unitLabel: product.unitLabel ?? found?.unitLabel ?? null,
        unitCostPence: product.unitCostPence,
        materialGroup: product.group,
        priceIncVatPence: product.priceIncVatPence ?? null,
        brand: product.brand ?? null,
        supplierCategory: product.supplierCategory ?? null,
        supplierUrl: product.supplierUrl ?? null,
        imageUrl: product.imageUrl ?? null,
        priceCapturedAt: capturedAt,
      };
      let skuId: string;
      if (found) {
        skuId = found.id;
        const updated = await scope.tx
          .update(skus)
          .set(provenance)
          .where(
            and(
              eq(skus.businessId, scope.businessId),
              eq(skus.id, skuId),
              or(isNull(skus.priceCapturedAt), lte(skus.priceCapturedAt, capturedAt)),
            ),
          )
          .returning({ id: skus.id });
        if (!updated.length) {
          countSkip(skippedBy, 'older_snapshot');
          continue;
        }
      } else {
        const code = supplierSkuCode(input.supplier, product.supplierItemNumber);
        const [taken] = await scope.tx
          .select({ id: skus.id })
          .from(skus)
          .where(and(eq(skus.businessId, scope.businessId), eq(skus.code, code)));
        if (taken) {
          countSkip(skippedBy, 'code_taken');
          continue;
        }
        skuId = randomUUID();
        await scope.tx.insert(skus).values({
          id: skuId,
          businessId: scope.businessId,
          code,
          kind: 'material',
          supplier: input.supplier,
          supplierItemNumber: product.supplierItemNumber,
          ...provenance,
        });
        await appendEvent(scope, {
          type: 'sku.added',
          actor: input.by,
          subjectId: skuId,
          payload: { code, kind: 'material', category: product.category },
          idempotencyKey: `sku.added:${skuId}`,
        });
        added += 1;
      }
      await appendEvent(scope, {
        type: 'sku.priced',
        actor: input.by,
        subjectId: skuId,
        payload: {
          importId,
          supplier: input.supplier,
          group: product.group,
          unitCostPence: product.unitCostPence,
          previousUnitCostPence: found?.unitCostPence ?? null,
          capturedAt: capturedAt.toISOString(),
        },
        idempotencyKey: pricedKey(skuId, importId),
      });
      if (found) priced += 1;
    }
  }

  const skipped = Object.values(skippedBy).reduce((sum, n) => sum + n, 0);
  if (run && input.page) {
    await advanceRun(scope, run, {
      step: run.step,
      itemsRead: input.page.offset + input.page.items,
      added,
      priced,
      skippedBy,
      chargedUsd: input.page.chargedUsd,
      by: input.by,
    });
    return { importId, outcome: 'completed', added, priced, skipped, skippedBy };
  }

  const outcome = input.failure ? 'failed' : 'completed';
  const finishedAt = new Date(
    Math.max((input.finishedAt ?? new Date()).getTime(), input.startedAt.getTime()),
  );
  await scope.tx.insert(materialImports).values({
    id: importId,
    businessId: scope.businessId,
    supplier: input.supplier,
    source: input.source,
    outcome,
    added,
    priced,
    skipped,
    detail: { skipped: skippedBy, ...input.detail, ...(input.failure ? { failure: input.failure } : {}) },
    startedAt: input.startedAt,
    finishedAt,
    startedBy: input.by,
  });
  await appendEvent(scope, {
    type: 'material_import.recorded',
    actor: input.by,
    subjectId: importId,
    payload: { supplier: input.supplier, source: input.source, outcome, added, priced, skipped },
    idempotencyKey: `material_import.recorded:${importId}`,
  });
  return { importId, outcome, added, priced, skipped, skippedBy };
}

export type MaterialImportRow = typeof materialImports.$inferSelect;

/** The skip counts a run's detail holds so far. */
const skippedOf = (row: MaterialImportRow): SkipCounts => {
  const detail = row.detail as { skipped?: SkipCounts } | null;
  return { ...detail?.skipped };
};

/** Lock a crawl's run as it stands; it must still be running. */
async function lockRunning(scope: BusinessScope, importId: string): Promise<MaterialImportRow> {
  const [row] = await scope.tx
    .select()
    .from(materialImports)
    .where(and(eq(materialImports.businessId, scope.businessId), eq(materialImports.id, importId)))
    .for('update');
  if (!row || row.outcome !== 'running')
    throw new MaterialImportConflictError(`import ${importId} is not running`);
  return row;
}

async function lockOpenRun(scope: BusinessScope, page: MaterialImportPage): Promise<MaterialImportRow> {
  const row = await lockRunning(scope, page.importId);
  if (row.step !== page.step || row.itemsRead !== page.offset)
    throw new MaterialImportConflictError(
      `import ${page.importId} is at step ${row.step} item ${row.itemsRead}, not ${page.step} item ${page.offset}`,
    );
  return row;
}

/** What a crawl's run holds in its detail beside the skip counts. */
export interface CrawlDetail {
  /** What the crawl reads, frozen when it opens: settings changed mid-crawl wait for the next run. */
  plan: CrawlStep[];
  maxChargeUsd: number;
  /** What it is estimated to have cost so far: each actor start and each item read, at the actor's price. */
  spentUsd: number;
  /** How each step ended: items read, and the actor run's status. */
  steps: Array<{ items: number; status: string }>;
}

/** One actor run of a crawl: a category to sweep, or a top-up keyword to search. */
export type CrawlStep =
  | { kind: 'category'; path: string; group: MaterialGroup; category: JobCategory }
  | { kind: 'keyword'; keyword: string; group: MaterialGroup; category: JobCategory; maxItems: number };

export const crawlDetailOf = (row: MaterialImportRow): CrawlDetail & { skipped: SkipCounts } =>
  row.detail as CrawlDetail & { skipped: SkipCounts };

/** Move an open run on, with its event, in the transaction that made the change. */
async function advanceRun(
  scope: BusinessScope,
  run: MaterialImportRow,
  change: {
    step: number;
    itemsRead: number;
    added?: number;
    priced?: number;
    skippedBy?: SkipCounts;
    chargedUsd?: number;
    /** The step's actor run, once started; null when the crawl moves to the next step. */
    source?: { runId: string; datasetId: string } | null;
    /** How the step being left ended. */
    ended?: { items: number; status: string };
    by: Actor;
  },
): Promise<MaterialImportRow> {
  const skippedBy = skippedOf(run);
  for (const [reason, n] of Object.entries(change.skippedBy ?? {})) countSkip(skippedBy, reason, n);
  const before = run.detail as Partial<CrawlDetail> & Record<string, unknown>;
  const detail = {
    ...before,
    skipped: skippedBy,
    spentUsd: roundUsd((before.spentUsd ?? 0) + (change.chargedUsd ?? 0)),
    ...(change.ended ? { steps: [...(before.steps ?? []), change.ended] } : {}),
  };
  const [row] = await scope.tx
    .update(materialImports)
    .set({
      step: change.step,
      itemsRead: change.itemsRead,
      added: sql`${materialImports.added} + ${change.added ?? 0}`,
      priced: sql`${materialImports.priced} + ${change.priced ?? 0}`,
      skipped: Object.values(skippedBy).reduce((sum, n) => sum + n, 0),
      detail,
      ...(change.source !== undefined
        ? { sourceRunId: change.source?.runId ?? null, sourceDatasetId: change.source?.datasetId ?? null }
        : {}),
    })
    .where(and(eq(materialImports.businessId, scope.businessId), eq(materialImports.id, run.id)))
    .returning();
  const what = change.ended ? 'ended' : change.source ? 'started' : 'page';
  await appendEvent(scope, {
    type: 'material_import.progressed',
    actor: change.by,
    subjectId: run.id,
    payload: {
      step: row!.step,
      itemsRead: row!.itemsRead,
      added: row!.added,
      priced: row!.priced,
      skipped: row!.skipped,
    },
    idempotencyKey: `material_import.progressed:${run.id}:${run.step}:${change.itemsRead}:${what}`,
  });
  return row!;
}

const roundUsd = (usd: number) => Math.round(usd * 1e6) / 1e6;

/** The scheduled run of a day, if it has begun. */
export async function findMaterialImport(
  scope: BusinessScope,
  runKey: string,
): Promise<MaterialImportRow | null> {
  const [row] = await scope.tx
    .select()
    .from(materialImports)
    .where(and(eq(materialImports.businessId, scope.businessId), eq(materialImports.runKey, runKey)));
  return row ?? null;
}

/**
 * Open a crawl's run before any actor is started, so a retry finds it rather than starting (and
 * paying for) a second crawl.
 */
export async function openMaterialImport(
  scope: BusinessScope,
  input: {
    supplier: MaterialSupplier;
    source: MaterialImportSource;
    runKey: string;
    plan: CrawlStep[];
    maxChargeUsd: number;
    startedAt: Date;
    by: Actor;
  },
): Promise<MaterialImportRow> {
  const id = randomUUID();
  const detail: CrawlDetail & { skipped: SkipCounts } = {
    plan: input.plan,
    maxChargeUsd: input.maxChargeUsd,
    spentUsd: 0,
    steps: [],
    skipped: {},
  };
  const [row] = await scope.tx
    .insert(materialImports)
    .values({
      id,
      businessId: scope.businessId,
      supplier: input.supplier,
      source: input.source,
      outcome: 'running',
      detail,
      runKey: input.runKey,
      startedAt: input.startedAt,
      startedBy: input.by,
    })
    .returning();
  await appendEvent(scope, {
    type: 'material_import.started',
    actor: input.by,
    subjectId: id,
    payload: {
      supplier: input.supplier,
      source: input.source,
      steps: input.plan.length,
      maxChargeUsd: input.maxChargeUsd,
    },
    idempotencyKey: `material_import.started:${input.runKey}`,
  });
  return row!;
}

/** Name the actor's run and dataset for the step a crawl is at, and count its start. */
export async function attachMaterialImportSource(
  scope: BusinessScope,
  importId: string,
  input: { step: number; source: { runId: string; datasetId: string }; chargedUsd: number; by: Actor },
): Promise<MaterialImportRow> {
  const run = await lockRunning(scope, importId);
  if (run.step !== input.step || run.sourceRunId)
    throw new MaterialImportConflictError(`import ${importId} step ${input.step} has its actor run`);
  return advanceRun(scope, run, {
    step: run.step,
    itemsRead: 0,
    source: input.source,
    chargedUsd: input.chargedUsd,
    by: input.by,
  });
}

/** The step a crawl is at is read in, or could not be: move to the next. */
export async function endMaterialImportStep(
  scope: BusinessScope,
  importId: string,
  input: { step: number; status: string; chargedUsd?: number; by: Actor },
): Promise<MaterialImportRow> {
  const run = await lockRunning(scope, importId);
  if (run.step !== input.step)
    throw new MaterialImportConflictError(`import ${importId} is past step ${input.step}`);
  return advanceRun(scope, run, {
    step: run.step + 1,
    itemsRead: 0,
    source: null,
    chargedUsd: input.chargedUsd ?? 0,
    ended: { items: run.itemsRead, status: input.status },
    by: input.by,
  });
}

/** End an open crawl: completed, or failed with why. The items it read in stay as written. */
export async function closeMaterialImport(
  scope: BusinessScope,
  importId: string,
  input: {
    outcome: 'completed' | 'failed';
    failure?: string | null;
    detail?: Record<string, number | string | boolean>;
    finishedAt: Date;
    by: Actor;
  },
): Promise<MaterialImportRow> {
  const run = await lockRunning(scope, importId);
  const finishedAt = new Date(Math.max(input.finishedAt.getTime(), run.startedAt.getTime()));
  const [row] = await scope.tx
    .update(materialImports)
    .set({
      outcome: input.outcome,
      finishedAt,
      detail: {
        ...(run.detail as Record<string, unknown>),
        ...input.detail,
        ...(input.failure ? { failure: input.failure } : {}),
      },
    })
    .where(and(eq(materialImports.businessId, scope.businessId), eq(materialImports.id, run.id)))
    .returning();
  await appendEvent(scope, {
    type: 'material_import.recorded',
    actor: input.by,
    subjectId: run.id,
    payload: {
      supplier: run.supplier,
      source: run.source,
      outcome: input.outcome,
      added: row!.added,
      priced: row!.priced,
      skipped: row!.skipped,
    },
    idempotencyKey: `material_import.recorded:${run.id}`,
  });
  return row!;
}
