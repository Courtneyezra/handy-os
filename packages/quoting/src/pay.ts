/**
 * The handyman's pay for a set of priced lines: his share of the labour net of VAT, plus what a
 * receipt cost him. One reckoning for a stored version and for an edit that is only previewed.
 */
import { handymanPayPence, vatWithin } from '@handy-os/domain';
import type { QuoteVersionView } from './quotes';

export interface PayLine {
  /** The line's labour as priced, with the VAT inside it. */
  labourPence: number;
  vatRateBps: number;
  materials: ReadonlyArray<{
    quantity: number;
    unitCostPence: number;
    receiptDocumentId?: string | null;
  }>;
}

export function handymanPayOf(lines: readonly PayLine[], sharePercent: number): number {
  const labourPence = lines.reduce((sum, line) => sum + line.labourPence, 0);
  const vatPence = lines.reduce((sum, line) => sum + vatWithin(line.labourPence, line.vatRateBps), 0);
  const receiptCostPence = lines.reduce(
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

/** His pay for a stored quote version: the lines the customer did not decline (WP7, PRD requirement 20). */
export function payOf(version: QuoteVersionView, sharePercent: number): number {
  return handymanPayOf(
    version.lines.filter((line) => line.status !== 'declined'),
    labourShareOf(version, sharePercent),
  );
}

export function labourShareOf(
  version: Pick<QuoteVersionView, 'pricing' | 'approvedBy'>,
  sharePercent: number,
): number {
  const snapshot = (version.pricing as { handymanLabourSharePercent?: unknown }).handymanLabourSharePercent;
  if (version.approvedBy !== null) {
    if (typeof snapshot !== 'number' || !Number.isInteger(snapshot) || snapshot < 0 || snapshot > 100)
      throw new TypeError('approved quote has no valid labour-share snapshot');
    return snapshot;
  }
  return sharePercent;
}
