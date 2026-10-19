/**
 * Lines priced at a rate card, in the engine's own shapes (`PricedLine`, `PricedTotals`), so the one
 * price writer stores a rate-card version exactly as it stores the engine's (WP5). The arithmetic is
 * `priceAtRateCard` in @handy-os/domain: labour at his hourly rate, price-list materials at his
 * markup, a receipt at what he paid, and the minimum charge on the first line. Nothing here writes.
 */
import type { JobCategory } from '@handy-os/contracts';
import { priceAtRateCard, type RateCard } from '@handy-os/domain';
import type { PricedLine, PricedMaterial, PricedTotals } from './engine-types';

export interface RateCardLine {
  lineId: string;
  description: string;
  category: JobCategory;
  minutes: number;
  materials: PricedMaterial[];
}

export function priceLinesAtRateCard(lines: readonly RateCardLine[], rate: RateCard): PricedTotals {
  const price = priceAtRateCard(
    lines.map((line) => ({
      key: line.lineId,
      minutes: line.minutes,
      materials: line.materials.map((m) => ({
        ref: m.skuCode ?? m.name,
        quantity: m.quantity,
        unitCostPence: m.unitCostPence,
        atCost: !!m.receiptDocumentId,
      })),
    })),
    rate,
  );
  const lineItems: PricedLine[] = lines.map((line, i) => {
    const priced = price.lines[i]!;
    return {
      lineId: line.lineId,
      description: line.description,
      category: line.category,
      pricingModel: 'time',
      priceBasis: 'rate_card',
      timeEstimateMinutes: line.minutes,
      referencePricePence: priced.labourPence,
      suggestedPricePence: priced.labourPence,
      guardedPricePence: priced.labourPence,
      floorPence: null,
      ceilingPence: null,
      adjustmentFactors: [],
      materials: line.materials,
      materialsCostPence: priced.materialsCostPence,
      materialsWithMarginPence: priced.materialsPence,
      requiresMaterialCollection: false,
      fixedTier: null,
      sku: null,
      adjustmentPence: priced.adjustmentPence,
    };
  });
  const adjustments = price.minimumTopUpPence
    ? [`topped up to the minimum charge of ${rate.minimumChargePence}p`]
    : [];
  return {
    lineItems,
    subtotalPence: price.labourPence,
    totalMaterialsWithMarginPence: price.materialsPence,
    batchDiscount: { applied: false, discountPercent: 0, savingsPence: 0, reasoning: '' },
    finalPricePence: price.totalPence,
    guardrails: {
      floorTriggered: false,
      ceilingTriggered: false,
      marginCheckPassed: true,
      returningCapTriggered: false,
      adjustments,
      originalPricePence: price.totalPence - price.minimumTopUpPence,
      adjustedPricePence: price.totalPence,
    },
  };
}
