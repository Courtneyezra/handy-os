/**
 * A job's materials as the handyman reads them (the founder's decisions of 23 Nov 2026).
 *
 *   jobMaterialsOf       the materials Handy's price allows for, line by line, at cost: what he sees
 *                        on the Feed job. Never a customer price.
 *   materialsMarkupBpsOf the mark-up a version's materials were charged at
 *
 * He buys a part the price list does not hold and is repaid at cost by his receipt, so an estimate
 * that proves low becomes an overspend the customer approves, never a loss he or Handy carries.
 */
import { lineMaterialsCost } from '@handy-os/domain';
import type { PricedMaterial } from './engine-types';
import type { QuoteLineView, QuoteVersionView } from './quotes';

export const materialRef = (code: string): string => `sku:${code}`;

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
