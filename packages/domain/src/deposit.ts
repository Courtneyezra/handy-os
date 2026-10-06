/**
 * THE deposit rule. One definition, for the handyman's screen, the quote page and the charge.
 *
 * All of the materials (at margin: what the customer pays for them) plus `depositPercent` of the
 * labour, rounded to the pound. The materials are bought before anyone turns up, so the deposit
 * covers them in full and takes a share of the labour on top.
 *
 * Lifted from handyservices-app `depositFor` (shared/pricing-settings.ts); see
 * docs/pricing-provenance.md.
 */
export function depositFor(totalPence: number, materialsPence: number, depositPercent: number): number {
  if (!Number.isFinite(depositPercent) || depositPercent < 0 || depositPercent > 100)
    throw new RangeError(`a deposit is a percentage of the labour from 0 to 100, not ${depositPercent}`);
  if (!Number.isFinite(totalPence) || totalPence <= 0) return 0;
  const materials = Number.isFinite(materialsPence) ? Math.max(0, Math.min(materialsPence, totalPence)) : 0;
  const labour = totalPence - materials;
  return Math.round((materials + Math.round(labour * (depositPercent / 100))) / 100) * 100;
}
