import { handymanPayPence, vatWithin } from '@handy-os/domain';
import type { QuoteVersionView } from './quotes';

/** His pay for a version: his share of the labour net of VAT, plus what a receipt cost him. */
export function payOf(version: QuoteVersionView, sharePercent: number): number {
  const labourPence = version.lines.reduce((sum, line) => sum + line.labourPence, 0);
  const vatPence = version.lines.reduce((sum, line) => sum + vatWithin(line.labourPence, line.vatRateBps), 0);
  const receiptCostPence = version.lines.reduce(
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
