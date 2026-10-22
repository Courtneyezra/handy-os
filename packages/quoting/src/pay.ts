/**
 * The handyman's pay for a set of priced lines, plus what a receipt cost him. One reckoning for a
 * stored version and for an edit that is only previewed.
 *
 * A version priced at Handy's price card keeps the handyman's own rate card (`pricing.payRateCard`):
 * his pay is his hourly rate on the time the customer kept, in whole pounds (call C5a, 22 Oct 2026).
 * The customer's price, its discounts and its VAT never move it. Any other version pays his share of
 * the labour net of VAT, as before.
 */
import { handymanPayPence, labourAtRate, roundToWholePounds, vatWithin } from '@handy-os/domain';
import { z } from 'zod';
import type { QuoteVersionView } from './quotes';

const PayRateCard = z.object({ hourlyPence: z.number().int().positive() });

/** The handyman's rate card a version pays him at; null when it pays a share of the labour. */
export function payRateCardOf(pricing: unknown): { hourlyPence: number } | null {
  const parsed = PayRateCard.safeParse((pricing as { payRateCard?: unknown } | null)?.payRateCard);
  return parsed.success ? parsed.data : null;
}

export interface PayTimeLine {
  minutes: number;
  allowanceMinutes?: number;
  materials: PayLine['materials'];
}

/** His pay at his own rate card: his hourly rate on the lines' time, in whole pounds, plus his receipts. */
export function payAtRateCard(lines: readonly PayTimeLine[], card: { hourlyPence: number }): number {
  const labour = lines.reduce(
    (sum, line) => sum + labourAtRate(line.minutes + (line.allowanceMinutes ?? 0), card.hourlyPence),
    0,
  );
  return roundToWholePounds(labour) + receiptCostOf(lines);
}

function receiptCostOf(lines: ReadonlyArray<{ materials: PayLine['materials'] }>): number {
  return lines.reduce(
    (sum, line) =>
      sum +
      line.materials.reduce(
        (materials, material) =>
          materials + (material.receiptDocumentId ? material.unitCostPence * material.quantity : 0),
        0,
      ),
    0,
  );
}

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
  return handymanPayPence({ labourPence, vatPence, sharePercent, receiptCostPence: receiptCostOf(lines) });
}

/** His pay for a stored quote version: the lines the customer did not decline (WP7, PRD requirement 20). */
export function payOf(version: QuoteVersionView, sharePercent: number): number {
  const kept = version.lines.filter((line) => line.status !== 'declined');
  const card = payRateCardOf(version.pricing);
  if (card) return payAtRateCard(kept, card);
  return handymanPayOf(kept, labourShareOf(version, sharePercent));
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
