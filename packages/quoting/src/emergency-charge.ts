import { allocateBucketsToLines, foldDeltaIntoLines, labourAtRate } from '@handy-os/domain';
import { EmergencyRateSchema } from './quote-agent-settings';
import type { QuoteVersionView } from './quotes';

export function emergencyChargeLines(version: QuoteVersionView, accepted: readonly string[]) {
  const rate = EmergencyRateSchema.safeParse(version.pricing.emergencyRate);
  if (!rate.success) return null;
  const all = version.lines;
  const labour = all.map((line) => labourAtRate(line.minutes, rate.data.hourlyPence));
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  const originalMinimum = foldDeltaIntoLines(
    Math.max(0, rate.data.minimumChargePence - sum(labour)),
    all.map((line, i) => labour[i]! + line.materialsPence),
  );
  const residual = all.map((line, i) => line.adjustmentPence - originalMinimum[i]!);
  const adjustment = sum(residual);
  const shares = allocateBucketsToLines(
    Math.abs(adjustment),
    residual.map((value) => Math.max(0, value * Math.sign(adjustment))),
  );
  const kept = all.flatMap((line, i) =>
    accepted.includes(line.lineKey)
      ? [{ ...line, labourPence: labour[i]!, adjustmentPence: shares[i]! * Math.sign(adjustment) }]
      : [],
  );
  const topUp = foldDeltaIntoLines(
    Math.max(0, rate.data.minimumChargePence - sum(kept.map((line) => line.labourPence))),
    kept.map((line) => line.labourPence + line.materialsPence),
  );
  return kept.map((line, i) => ({ ...line, adjustmentPence: line.adjustmentPence + topUp[i]! }));
}
