import { foldDeltaIntoLines, labourAtRate } from '@handy-os/domain';
import { z } from 'zod';
import { EmergencyRateSchema } from './quote-agent-settings';
import type { QuoteVersionView } from './quotes';

export const EmergencyMinimumSchema = z.record(z.string(), z.number().int()).default({});

export function emergencyMinimumForLines(
  lines: readonly { lineKey: string; labourPence: number; materialsPence: number }[],
  minimumChargePence: number,
): Record<string, number> {
  const shortfall = Math.max(0, minimumChargePence - lines.reduce((sum, line) => sum + line.labourPence, 0));
  const shares = foldDeltaIntoLines(
    shortfall,
    lines.map((line) => line.labourPence + line.materialsPence),
  );
  return Object.fromEntries(lines.map((line, i) => [line.lineKey, shares[i]!]));
}

export function emergencyChargeLines(version: QuoteVersionView, accepted: readonly string[]) {
  const pricing = z.looseObject({}).parse(version.pricing);
  const rate = EmergencyRateSchema.safeParse(pricing.emergencyRate);
  if (!rate.success) return null;
  const recorded = EmergencyMinimumSchema.parse(pricing.emergencyMinimum);
  const kept = version.lines
    .filter((line) => accepted.includes(line.lineKey))
    .map((line) => ({
      ...line,
      labourPence: labourAtRate(line.minutes, rate.data.hourlyPence),
      adjustmentPence: line.adjustmentPence - (recorded[line.lineKey] ?? 0),
    }));
  const minimum = emergencyMinimumForLines(kept, rate.data.minimumChargePence);
  return kept.map((line) => ({ ...line, adjustmentPence: line.adjustmentPence + minimum[line.lineKey]! }));
}
