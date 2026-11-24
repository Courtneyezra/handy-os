/**
 * A job's materials as the handyman reads and changes them (the founder's decisions of 23 Nov 2026).
 *
 *   jobMaterialsOf       the materials Handy's price allows for, line by line, at cost: what he sees
 *                        on the Feed job. Never a customer price.
 *   materialsMarkupBpsOf the mark-up a version's materials were charged at
 *   resolveOwnMaterials  his own list for the lines he changed, read from the price list as it stands
 *                        now, with what each line's materials then cost and are charged at
 *
 * He may add an item, take one off, change how many, and mark one as the customer's to supply. An
 * item is a price-list item by its ref (`sku:<code>`, its cost the list's, never typed), or a part
 * the list does not hold by its name and what he expects it to cost: an allowance, shown to the
 * customer as an estimate. He buys the part and is repaid at cost by his receipt, so an estimate
 * that proves low becomes an overspend the customer approves, never a loss he or Handy carries.
 * A receipt already on a line is not his to change here and stays.
 */
import { lineMaterialsAtMarkup, lineMaterialsCost } from '@handy-os/domain';
import type { PricedMaterial } from './engine-types';
import type { SkuLookup } from './sku';
import type { QuoteLineView, QuoteVersionView } from './quotes';

export const materialRef = (code: string): string => `sku:${code}`;
const codeOfRef = (ref: string): string | null => (ref.startsWith('sku:') ? ref.slice(4) : null);

export interface JobMaterialItem {
  /** `sku:<code>` for a price-list item; null for an allowance, which is named instead. */
  ref: string | null;
  name: string;
  quantity: number;
  /** What one costs the business, before the mark-up. 0 on an item the customer supplies with no estimate. */
  unitCostPence: number;
  /** An allowance: Handy AI's or a handyman's estimate for a part the price list does not hold. */
  estimate: boolean;
  customerSupplies: boolean;
}

export interface JobMaterialsLine {
  lineKey: string;
  description: string;
  /** What the line's materials cost, leaving out what the customer supplies. */
  costPence: number;
  items: JobMaterialItem[];
}

const itemOf = (material: PricedMaterial): JobMaterialItem => ({
  ref: material.skuCode ? materialRef(material.skuCode) : null,
  name: material.name,
  quantity: material.quantity,
  unitCostPence: material.unitCostPence,
  estimate: !!material.estimate,
  customerSupplies: !!material.customerSupplies,
});

/** The quoted materials of a line: everything on it but a receipt, which is what he spent, not what was allowed. */
export const quotedMaterialsOf = (line: Pick<QuoteLineView, 'materials'>): PricedMaterial[] =>
  line.materials.filter((material) => !material.receiptDocumentId);

/** The materials a version allows for, line by line, at cost. */
export function jobMaterialsOf(version: Pick<QuoteVersionView, 'lines'>): JobMaterialsLine[] {
  return version.lines
    .filter((line) => line.status !== 'declined' && line.priceBasis !== 'service_option')
    .map((line) => {
      const quoted = quotedMaterialsOf(line);
      return {
        lineKey: line.lineKey,
        description: line.description,
        costPence: lineMaterialsCost(quoted.map((m) => ({ ...m, ref: m.skuCode ?? m.name }))),
        items: quoted.map(itemOf),
      };
    });
}

/** The mark-up a version's materials were charged at, in basis points: its price card's, else the business's margin. */
export function materialsMarkupBpsOf(pricing: unknown, materialsMarginPercent: number): number {
  const bps = (pricing as { factorBasis?: { card?: { materialsMarkupBps?: unknown } } } | null)?.factorBasis
    ?.card?.materialsMarkupBps;
  return typeof bps === 'number' && Number.isInteger(bps) && bps >= 0 ? bps : materialsMarginPercent * 100;
}

/** One item of his own list for a line. */
export interface OwnMaterialItem {
  ref?: string | null | undefined;
  name?: string | null | undefined;
  quantity: number;
  /** His estimate of what one costs: an allowance only. A price-list item's cost is the list's. */
  unitCostPence?: number | null | undefined;
  customerSupplies?: boolean | undefined;
}

export interface OwnMaterialsLine {
  lineKey: string;
  /** The line's materials in full, as they should now stand. */
  items: OwnMaterialItem[];
}

export type OwnMaterialsRefusal = 'unknown_line' | 'unknown_material' | 'material_needs_cost';

export interface ResolvedOwnMaterials {
  /** By line key, for the lines he changed only. */
  byLine: Map<string, { materials: PricedMaterial[]; costPence: number; pence: number }>;
  /** Every kept line's materials at the mark-up as he has them, and as Handy had them. */
  ownPence: number;
  handyPence: number;
}

const MAX_QUANTITY = 500;

/**
 * His own materials for the lines he names, against Handy's version. A line he does not name keeps
 * Handy's. Nothing is written.
 */
export async function resolveOwnMaterials(
  base: Pick<QuoteVersionView, 'lines'>,
  edits: readonly OwnMaterialsLine[] | undefined,
  markupBps: number,
  skuLookup: SkuLookup,
): Promise<{ ok: true; resolved: ResolvedOwnMaterials } | { ok: false; reason: OwnMaterialsRefusal }> {
  const kept = base.lines.filter((line) => line.status !== 'declined');
  const byLine: ResolvedOwnMaterials['byLine'] = new Map();
  for (const edit of edits ?? []) {
    const line = kept.find((candidate) => candidate.lineKey === edit.lineKey);
    if (!line || line.priceBasis === 'service_option' || byLine.has(edit.lineKey))
      return { ok: false, reason: 'unknown_line' };
    const materials: PricedMaterial[] = [];
    for (const item of edit.items) {
      const quantity = Math.round(item.quantity);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY)
        return { ok: false, reason: 'unknown_material' };
      const supplied = !!item.customerSupplies;
      const code = item.ref ? codeOfRef(item.ref) : null;
      if (item.ref) {
        const sku = code ? await skuLookup.material(code) : null;
        if (!sku) return { ok: false, reason: 'unknown_material' };
        const same = materials.find((m) => m.skuId === sku.id);
        if (same) same.quantity = Math.min(MAX_QUANTITY, same.quantity + quantity);
        else
          materials.push({
            skuId: sku.id,
            skuCode: sku.code,
            name: sku.name,
            quantity,
            unitCostPence: sku.unitCostPence,
            ...(supplied ? { customerSupplies: true } : {}),
          });
        continue;
      }
      const name = (item.name ?? '').trim().slice(0, 80);
      if (!name) return { ok: false, reason: 'unknown_material' };
      const unitCostPence = item.unitCostPence == null ? 0 : Math.round(item.unitCostPence);
      if (!Number.isInteger(unitCostPence) || unitCostPence < 0)
        return { ok: false, reason: 'material_needs_cost' };
      // A part nobody has costed would be sold at nothing: he says what he expects it to cost.
      if (!supplied && unitCostPence <= 0) return { ok: false, reason: 'material_needs_cost' };
      materials.push({
        skuId: null,
        skuCode: null,
        name,
        quantity,
        unitCostPence: supplied ? 0 : unitCostPence,
        estimate: true,
        ...(supplied ? { customerSupplies: true } : {}),
      });
    }
    // A receipt on the line is what was spent, not what is allowed for: it stays.
    const all = [...materials, ...line.materials.filter((m) => m.receiptDocumentId)];
    const priced = all.map((m) => ({
      ref: m.skuCode ?? m.name,
      quantity: m.quantity,
      unitCostPence: m.unitCostPence,
      ...(m.receiptDocumentId ? { atCost: true } : {}),
      ...(m.customerSupplies ? { customerSupplies: true } : {}),
    }));
    byLine.set(edit.lineKey, {
      materials: all,
      costPence: lineMaterialsCost(priced),
      pence: lineMaterialsAtMarkup(priced, markupBps),
    });
  }
  const handyPence = kept.reduce((sum, line) => sum + line.materialsPence, 0);
  const ownPence = kept.reduce(
    (sum, line) => sum + (byLine.get(line.lineKey)?.pence ?? line.materialsPence),
    0,
  );
  return { ok: true, resolved: { byLine, ownPence, handyPence } };
}
