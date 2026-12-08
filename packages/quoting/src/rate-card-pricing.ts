/**
 * Lines priced at Handy's price card, in the engine's own shapes (`PricedLine`, `PricedTotals`), so
 * the one price writer stores a quote agent version exactly as it stores the engine's (WP5). The
 * arithmetic is `priceWithFactors` in @handy-os/domain: each line's minutes at the card's rate for
 * its category, price-list materials at the card's markup, a receipt at what was paid, the
 * business's price factors, and the minimum charge on the first line. The handyman's own rate card
 * is not read here: it sets his pay (call C5a, 22 Oct 2026).
 *
 * What comes back carries the record the version keeps (`pricing.factors`): every rule that ran,
 * with its name, version, stage, inputs, effect, per-line effect and the version of the settings it
 * ran at, and the basis that prices it again (`pricing.factorBasis`). Nothing here writes.
 */
import { createHash } from 'node:crypto';
import type { JobCategory } from '@handy-os/contracts';
import {
  DEFAULT_PRICE_FACTORS,
  NO_FACTOR_INPUTS,
  NO_PRICE_FACTORS,
  priceFactorBasis,
  priceWithFactors,
  type FactorLineInput,
  type PriceCard,
  type PriceFactorBasis,
  type PriceFactorEntry,
  type PriceFactorInputs,
  type PriceFactorsConfig,
  type RateCard,
} from '@handy-os/domain';
import type { PricedLine, PricedMaterial, PricedTotals } from './engine-types';
import { CATEGORY_RATES } from './reference-rates';

export interface RateCardLine {
  lineId: string;
  description: string;
  category: JobCategory;
  minutes: number;
  /** Of `minutes`, the extras charged on top of the category minimum (`FactorLineInput`). */
  extraMinutes?: number;
  /** The price a person typed for the line, parts included (`FactorLineInput`). */
  typedPricePence?: number;
  materials: PricedMaterial[];
}

/** The rules a draft is priced with, and what they read. Absent: the launch set, reading nothing. */
export interface RateCardFactors {
  config: PriceFactorsConfig;
  inputs: PriceFactorInputs;
}

/** A rule's entry on the version: the domain's, with the version of the settings it ran at. */
export interface RecordedPriceFactor extends PriceFactorEntry {
  settingsVersion: string;
}

export interface RateCardTotals extends PricedTotals {
  /** Every rule that ran, as the version keeps it. */
  factors: RecordedPriceFactor[];
  /** What prices it again. */
  factorBasis: PriceFactorBasis;
}

/** The rules with no setting of their own, whose entry names the card. A typed price is nobody's setting. */
const CARD_ENTRIES = new Set([
  'rate_card_labour',
  'area_rate',
  'materials_markup',
  'minimum_charge',
  'typed_price',
]);

/** A short, stable fingerprint of the settings a rule ran at: the same settings, the same version. */
export function settingsVersionOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);
}

/**
 * A version priced before the price card: its rate card read as a card, every rule off. So an edit
 * of an old version prices as it always did.
 */
export function priceCardOfRateCard(rate: RateCard): PriceCard {
  return {
    version: 0,
    hourlyPence: rate.hourlyPence,
    minimumChargePence: rate.minimumChargePence,
    materialsMarkupBps: rate.materialsMarkupBps,
    categoryHourlyPence: {},
    categoryMinimumPence: {},
    areas: { enabled: false, rules: [] },
  };
}
export const LEGACY_RATE_CARD_FACTORS: RateCardFactors = {
  config: NO_PRICE_FACTORS,
  inputs: NO_FACTOR_INPUTS,
};

/** One lookup, so the minimum the founder sees is the one a line is priced at. */
const categoryMinimumOf = (card: PriceCard, category: JobCategory): number =>
  card.categoryMinimumPence[category] ?? CATEGORY_RATES[category].min;

export const tvMountMinimumPence = (card: PriceCard): number => categoryMinimumOf(card, 'tv_mounting');

export function priceLinesAtPriceCard(
  lines: readonly RateCardLine[],
  card: PriceCard,
  factors: RateCardFactors = { config: DEFAULT_PRICE_FACTORS, inputs: NO_FACTOR_INPUTS },
): RateCardTotals {
  const input: FactorLineInput[] = lines.map((line) => ({
    key: line.lineId,
    category: line.category,
    minutes: line.minutes,
    ...(line.extraMinutes ? { extraMinutes: line.extraMinutes } : {}),
    ...(line.typedPricePence != null ? { typedPricePence: line.typedPricePence } : {}),
    materials: line.materials.map((m) => ({
      ref: m.skuCode ?? m.name,
      quantity: m.quantity,
      unitCostPence: m.unitCostPence,
      ...(m.receiptDocumentId ? { atCost: true } : {}),
      ...(m.customerSupplies ? { customerSupplies: true } : {}),
    })),
    categoryMinimumPence: categoryMinimumOf(card, line.category),
  }));
  const price = priceWithFactors(input, card, factors.config, factors.inputs);
  const cardVersion = `card:v${card.version}:${settingsVersionOf(card)}`;
  const recorded: RecordedPriceFactor[] = price.entries.map((entry) => ({
    ...entry,
    settingsVersion: CARD_ENTRIES.has(entry.name)
      ? cardVersion
      : entry.name === 'customer_factor'
        ? // The factor is the agent's choice for a cell, frozen in the inputs; no price factor config holds it.
          `customer_factor:${settingsVersionOf(entry.inputs)}`
        : `${entry.name}:${settingsVersionOf(factors.config[entry.name.startsWith('commercial_') ? 'commercial' : (entry.name as keyof PriceFactorsConfig)])}`,
  }));
  const lineItems: PricedLine[] = lines.map((line, i) => {
    const priced = price.lines[i]!;
    return {
      lineId: line.lineId,
      description: line.description,
      category: line.category,
      pricingModel: 'time',
      priceBasis: 'rate_card',
      timeEstimateMinutes: line.minutes,
      referencePricePence: priced.baseLabourPence,
      suggestedPricePence: priced.baseLabourPence,
      guardedPricePence: priced.labourPence,
      floorPence: null,
      ceilingPence: null,
      adjustmentFactors: price.entries
        .filter((entry) => entry.name !== 'rate_card_labour' && entry.name !== 'materials_markup')
        .filter((entry) => (entry.perLinePence[i] ?? 0) !== 0)
        .map((entry) => ({
          factor: entry.name,
          direction: (entry.perLinePence[i] ?? 0) > 0 ? ('up' as const) : ('down' as const),
          magnitude: 'small' as const,
          reasoning: entry.label,
        })),
      materials: line.materials,
      materialsCostPence: priced.materialsCostPence,
      materialsWithMarginPence: priced.materialsPence,
      requiresMaterialCollection: false,
      fixedTier: null,
      sku: null,
      adjustmentPence: priced.adjustmentPence,
    };
  });
  const moved = price.entries.filter(
    (entry) =>
      entry.effectPence !== 0 && entry.name !== 'rate_card_labour' && entry.name !== 'materials_markup',
  );
  const capped = price.entries.find((entry) => entry.name === 'returning_cap');
  const timeBlock = price.entries.find((entry) => entry.name === 'time_block');
  return {
    lineItems,
    subtotalPence: price.labourPence,
    totalMaterialsWithMarginPence: price.materialsPence,
    batchDiscount: {
      applied: price.discountPence > 0,
      discountPercent: price.discountPercent,
      savingsPence: price.discountPence,
      reasoning: timeBlock?.label ?? '',
    },
    finalPricePence: price.totalPence,
    guardrails: {
      floorTriggered: price.entries.some((e) => e.name === 'category_floor' && e.effectPence > 0),
      ceilingTriggered: false,
      marginCheckPassed: false,
      returningCapTriggered: price.returningCapTriggered,
      adjustments: moved.map((entry) => entry.label),
      originalPricePence: price.totalPence - price.minimumTopUpPence - (capped?.effectPence ?? 0),
      adjustedPricePence: price.totalPence,
    },
    ...(price.structural
      ? { priceBuckets: { ...price.structural, bracketCeilingPence: 0, bracketCeilingExceeded: false } }
      : {}),
    factors: recorded,
    factorBasis: priceFactorBasis(input, card, factors.config, factors.inputs),
  };
}
