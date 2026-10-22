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
import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm';

const { materialImports, skus } = schema;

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

export interface ImportRunResult {
  importId: string;
  outcome: 'completed' | 'failed';
  added: number;
  priced: number;
  skipped: number;
  skippedBy: SkipCounts;
}

const IN_CHUNK = 500;

/** Write one run's items onto the price list and record the run, in the caller's transaction. */
export async function recordMaterialImport(
  scope: BusinessScope,
  input: ImportRunInput,
): Promise<ImportRunResult> {
  const importId = randomUUID();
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

    for (const product of products.values()) {
      const found = existing.get(product.supplierItemNumber);
      if (found && found.kind !== 'material') {
        countSkip(skippedBy, 'not_a_material');
        continue;
      }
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
        priceCapturedAt: input.capturedAt,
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
              or(isNull(skus.priceCapturedAt), lte(skus.priceCapturedAt, input.capturedAt)),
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
          capturedAt: input.capturedAt.toISOString(),
        },
        idempotencyKey: `sku.priced:${skuId}:${importId}`,
      });
      if (found) priced += 1;
    }
  }

  const outcome = input.failure ? 'failed' : 'completed';
  const skipped = Object.values(skippedBy).reduce((sum, n) => sum + n, 0);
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
