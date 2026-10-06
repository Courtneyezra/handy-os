/**
 * Materials: what a list costs, and what the customer pays for it.
 *
 * The cost is the trade price before VAT, taken from the price list. The customer pays the cost
 * plus the materials margin, in whole pounds. One rule, used wherever materials are priced.
 */
import { roundToWholePounds } from './money';

export interface MaterialQuantity {
  /** The trade cost of one unit, in pence. */
  unitCostPence: number;
  quantity: number;
}

/** What a list of materials costs the business: unit cost times quantity, summed. */
export function materialsCostPence(materials: readonly MaterialQuantity[] | null | undefined): number {
  if (!materials?.length) return 0;
  return materials.reduce((sum, m) => {
    const unit = Math.max(0, Math.round(m.unitCostPence));
    const quantity = Math.max(0, Math.floor(m.quantity));
    return sum + unit * quantity;
  }, 0);
}

/** What the customer pays for materials that cost `costPence`: the cost plus the margin, in whole pounds. */
export function materialsAtMargin(costPence: number, marginPercent: number): number {
  return costPence > 0 ? roundToWholePounds(costPence * (1 + marginPercent / 100)) : 0;
}
