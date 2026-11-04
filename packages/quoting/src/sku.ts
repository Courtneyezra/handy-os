/**
 * The price list, as the engine reads it: service SKUs it prices a line from, and material SKUs it
 * prices a line's materials from. The engine is handed a lookup; it never reaches the table.
 *
 * The resolver is lifted from handyservices-app `resolveLineItemFromSku`
 * (server/contextual-pricing/sku-resolver.ts); see docs/pricing-provenance.md.
 */
import type { IntakeLine } from './estimator';
import type { JobCategory, SkuShape } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

export interface SkuTier {
  label: string;
  pricePence: number;
  scheduleMinutes: number;
}

/** A piece of work with a list price. */
export interface ServiceSku {
  id: string;
  code: string;
  name: string;
  category: JobCategory;
  shape: SkuShape;
  customerDescription: string | null;
  unitLabel: string | null;
  pricePence: number | null;
  scheduleMinutes: number | null;
  pricePerUnitPence: number | null;
  minimumUnits: number | null;
  minutesPerUnit: number | null;
  setupMinutes: number | null;
  tiers: SkuTier[] | null;
  offPeakWeekendPremiumPence: number;
}

/** An item on the price list at its trade cost. */
export interface MaterialSku {
  id: string;
  code: string;
  name: string;
  category: JobCategory;
  unitLabel: string | null;
  unitCostPence: number;
}

/** What the engine asks the price list. An unknown or inactive code is null: it is not on the list. */
export interface SkuLookup {
  service(code: string): Promise<ServiceSku | null>;
  material(code: string): Promise<MaterialSku | null>;
  /** Materials whose name or code matches the words, for the estimator to choose from. */
  searchMaterials(query: string, limit?: number): Promise<MaterialSku[]>;
}

export interface ResolvedServiceSku {
  /** The customer's price, after any Saturday premium. */
  pricePence: number;
  /** Minutes on site, for the diary. */
  scheduleMinutes: number;
  /** The Saturday premium that was added; 0 on any other day. */
  offPeakPremiumAppliedPence: number;
  /** The units actually priced on a per-unit SKU (never fewer than its minimum); null otherwise. */
  effectiveUnitCount: number | null;
  sku: ServiceSku;
}

export interface ResolveServiceSkuInput {
  /** For a per-unit SKU. Fewer than the SKU's minimum is charged as the minimum. */
  unitCount?: number | null;
  /** For a tiered SKU: the tier's label. */
  selectedTier?: string | null;
  /** The booking date, when known. A Saturday adds the SKU's weekend premium once. */
  scheduledDate?: Date | string | null;
}

/**
 * The price and the minutes a service SKU gives. Null when it cannot be resolved (a tier that is
 * not on the SKU, a unit count that is not a count): the caller refuses the line rather than price
 * it some other way.
 *
 *   fixed      the row's price and minutes
 *   per_unit   max(units, minimum) x price per unit; minutes per unit x units + one setup
 *   tiered     the chosen tier's price and minutes (the first tier when none is chosen)
 */
export function resolveServiceSku(
  sku: ServiceSku,
  input: ResolveServiceSkuInput = {},
): ResolvedServiceSku | null {
  let pricePence: number;
  let scheduleMinutes: number;
  let effectiveUnitCount: number | null = null;

  if (sku.shape === 'fixed') {
    pricePence = sku.pricePence ?? 0;
    scheduleMinutes = sku.scheduleMinutes ?? 0;
  } else if (sku.shape === 'per_unit') {
    const minimum = sku.minimumUnits ?? 1;
    const asked = input.unitCount ?? minimum;
    if (!Number.isInteger(asked) || asked < 1) return null;
    const count = Math.max(asked, minimum);
    pricePence = (sku.pricePerUnitPence ?? 0) * count;
    scheduleMinutes = (sku.minutesPerUnit ?? 0) * count + (sku.setupMinutes ?? 0);
    effectiveUnitCount = count;
  } else {
    const tiers = sku.tiers ?? [];
    const tier = input.selectedTier ? tiers.find((t) => t.label === input.selectedTier) : tiers[0];
    if (!tier) return null;
    pricePence = tier.pricePence;
    scheduleMinutes = tier.scheduleMinutes;
  }

  let offPeakPremiumAppliedPence = 0;
  if (sku.offPeakWeekendPremiumPence > 0 && input.scheduledDate) {
    const date =
      typeof input.scheduledDate === 'string' ? new Date(input.scheduledDate) : input.scheduledDate;
    if (!Number.isNaN(date.getTime()) && date.getUTCDay() === 6) {
      offPeakPremiumAppliedPence = sku.offPeakWeekendPremiumPence;
      pricePence += offPeakPremiumAppliedPence;
    }
  }
  return { pricePence, scheduleMinutes, offPeakPremiumAppliedPence, effectiveUnitCount, sku };
}

type SkuRow = typeof schema.skus.$inferSelect;

export function toServiceSku(row: SkuRow): ServiceSku | null {
  if (row.kind !== 'service' || !row.shape) return null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    shape: row.shape,
    customerDescription: row.customerDescription,
    unitLabel: row.unitLabel,
    pricePence: row.pricePence,
    scheduleMinutes: row.scheduleMinutes,
    pricePerUnitPence: row.pricePerUnitPence,
    minimumUnits: row.minimumUnits,
    minutesPerUnit: row.minutesPerUnit,
    setupMinutes: row.setupMinutes,
    tiers: row.tiers,
    offPeakWeekendPremiumPence: row.offPeakWeekendPremiumPence,
  };
}

export function toMaterialSku(row: SkuRow): MaterialSku | null {
  if (row.kind !== 'material' || row.unitCostPence == null) return null;
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    category: row.category,
    unitLabel: row.unitLabel,
    unitCostPence: row.unitCostPence,
  };
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);

/** A lookup over rows already in memory: the active SKUs of one business. */
export function createSkuLookupFrom(rows: readonly SkuRow[]): SkuLookup {
  const active = rows.filter((r) => r.isActive);
  const services = new Map<string, ServiceSku>();
  const materials = new Map<string, MaterialSku>();
  for (const row of active) {
    const service = toServiceSku(row);
    if (service) services.set(service.code, service);
    const material = toMaterialSku(row);
    if (material) materials.set(material.code, material);
  }
  return {
    service: async (code) => services.get(code) ?? null,
    material: async (code) => materials.get(code) ?? null,
    searchMaterials: async (query, limit = 8) => {
      const wanted = words(query);
      if (!wanted.length) return [];
      return [...materials.values()]
        .map((m) => {
          const have = new Set(words(`${m.name} ${m.code} ${m.category}`));
          return { m, score: wanted.filter((w) => have.has(w)).length };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.m.code.localeCompare(b.m.code))
        .slice(0, limit)
        .map((x) => x.m);
    },
  };
}

/** The business's price list as it stands now, read once: every active SKU. */
export async function loadSkuLookup(scope: BusinessScope): Promise<SkuLookup> {
  const rows = await scope.tx
    .select()
    .from(schema.skus)
    .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.isActive, true)));
  return createSkuLookupFrom(rows);
}

/** Exact, unique service names are a high-confidence match; fuzzy or qualified scope stays custom. */
export async function matchCatalogueIntake(
  scope: BusinessScope,
  lines: readonly IntakeLine[],
): Promise<IntakeLine[]> {
  const services = await scope.tx
    .select()
    .from(schema.skus)
    .where(
      and(
        eq(schema.skus.businessId, scope.businessId),
        eq(schema.skus.kind, 'service'),
        eq(schema.skus.isActive, true),
      ),
    );
  const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');
  return lines.map((line) => {
    if (
      line.sku ||
      line.reviewNote ||
      line.addedFromThread ||
      (line.detail && normalize(line.detail) !== normalize(line.title))
    )
      return { ...line };
    const matches = services.filter(
      (s) =>
        s.shape === 'fixed' &&
        normalize(s.name) === normalize(line.title) &&
        (!line.category || s.category === line.category),
    );
    return matches.length === 1 ? { ...line, sku: { code: matches[0]!.code } } : { ...line };
  });
}
