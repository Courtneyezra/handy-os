/**
 * THE PRICING ENGINE. Every customer price in the system is one this file computed.
 *
 *   price(request, { settings, skuLookup, llm })    the engine's own price for a set of job lines
 *   reprice(request, settings)                      the same arithmetic after a person changed the
 *                                                   inputs; it has no model to call and calls none
 *
 * `price` is layered, and the layers run in this order:
 *
 *   preflight   a line with a service SKU takes its price and minutes from the catalogue; every
 *               material is looked up on the price list. A SKU or a material that cannot be
 *               resolved refuses the whole request: nothing is ever priced some other way instead.
 *   layer 1     a reference per line from the category's market rate
 *   layer 3     ONE model call carrying every line (pricing-model.ts)
 *   layer 4     per-line guardrails: floor, minimum, ceiling, margin, whole pounds
 *   totals      labour, less the batch discount (labour only, capped), plus materials at margin,
 *               plus the structural cost buckets when they are switched on, then the
 *               returning-customer cap, whole pounds, and the soft bracket flag that never clamps
 *
 * The engine reads nothing and writes nothing: settings, the price list and the model are handed
 * to it. Storing a price is the one price writer's job (price-writer.ts).
 *
 * Lifted from handyservices-app `generateMultiLinePrice`
 * (server/contextual-pricing/multi-line-engine.ts); see docs/pricing-provenance.md.
 */
import {
  applyPerLineGuardrails,
  labourAtRate,
  computeStructuralBuckets,
  evaluateBracketCeiling,
  foldDeltaIntoLines,
  formatPence,
  materialsAtMargin,
  materialsCostPence,
  roundToWholePounds,
  scaleLabourToMinutes,
  type PriceBuckets,
} from '@handy-os/domain';
import { MAX_LINE_MINUTES, MAX_MATERIAL_QUANTITY, type JobCategory } from '@handy-os/contracts';
import {
  getLayoutTier,
  type BookingMode,
  type ContextualSignals,
  type GuardrailSummary,
  type JobLine,
  type PricedLine,
  type PricedMaterial,
  type PricedSku,
  type PricedTotals,
  type PriceRequest,
  type PriceResult,
} from './engine-types';
import type { ModelClient } from './model';
import {
  APPROVED_CLAIMS,
  joinNaturally,
  MODEL_FALLBACK_MULTIPLIER,
  polishDescription,
  priceLinesWithModel,
  type LineReference,
  type ModelPricing,
  type ModelPricingOutcome,
} from './pricing-model';
import { getPricingConfig, getPricingModel, type FixedTier } from './pricing-models';
import { getReferencePrice, type ReferenceRate } from './reference-rates';
import type { PricingSettings } from './settings';
import { resolveServiceSku, type ResolvedServiceSku, type SkuLookup } from './sku';

export interface PriceDeps {
  settings: PricingSettings;
  skuLookup: SkuLookup;
  llm: ModelClient;
  /** The pause before the model is asked a second time. For tests. */
  retryDelayMs?: number;
}

/** The request itself is not one the engine can price. */
export class PricingRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PricingRequestError';
  }
}

export interface SkuFailure {
  lineId: string;
  skuCode: string;
  selectedTier?: string;
  unitCount?: number;
}

/**
 * A line named a service SKU the catalogue could not resolve. The request is refused: pricing the
 * line some other way would charge a figure that matches no catalogue entry.
 */
export class SkuResolutionError extends Error {
  constructor(readonly failures: readonly SkuFailure[]) {
    const detail = failures
      .map(
        (f) =>
          `line ${f.lineId}: ${f.skuCode}${f.selectedTier ? `, tier ${f.selectedTier}` : ''}${f.unitCount != null ? `, ${f.unitCount} unit(s)` : ''}`,
      )
      .join('; ');
    super(
      `${failures.length} line(s) name a service SKU the catalogue cannot price (${detail}): the SKU is unknown or inactive, the tier is not one of its tiers, or the unit count is not a count`,
    );
    this.name = 'SkuResolutionError';
  }
}

/** A line named a material that is not on the price list. Nobody types a material's price. */
export class UnknownMaterialError extends Error {
  constructor(readonly materials: ReadonlyArray<{ lineId: string; skuCode: string }>) {
    super(
      `not on the price list: ${materials.map((m) => `${m.skuCode} (line ${m.lineId})`).join(', ')}. A material is added to the price list before it is added to a quote`,
    );
    this.name = 'UnknownMaterialError';
  }
}

/** The limits on a line are the contract's, so a body and the engine agree on them. */
export { MAX_LINE_MINUTES, MAX_MATERIAL_QUANTITY };

// ---------------------------------------------------------------- preflight

function checkLines(lines: ReadonlyArray<{ id: string; timeEstimateMinutes: number }>): void {
  if (!lines.length) throw new PricingRequestError('a quote needs at least one line');
  const seen = new Set<string>();
  for (const line of lines) {
    if (!line.id) throw new PricingRequestError('a line has no id');
    if (seen.has(line.id)) throw new PricingRequestError(`line ${line.id} appears twice`);
    seen.add(line.id);
    const minutes = line.timeEstimateMinutes;
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_LINE_MINUTES)
      throw new PricingRequestError(
        `line ${line.id}: ${minutes} is not a time from 0 to ${MAX_LINE_MINUTES} minutes`,
      );
  }
}

async function resolveSkus(
  request: PriceRequest,
  skuLookup: SkuLookup,
): Promise<Map<string, ResolvedServiceSku>> {
  const resolved = new Map<string, ResolvedServiceSku>();
  const failures: SkuFailure[] = [];
  await Promise.all(
    request.lines.map(async (line) => {
      if (!line.skuCode) return;
      const sku = await skuLookup.service(line.skuCode);
      const priced = sku
        ? resolveServiceSku(sku, {
            unitCount: line.unitCount,
            selectedTier: line.selectedTier,
            scheduledDate: request.scheduledDate,
          })
        : null;
      if (priced) resolved.set(line.id, priced);
      else
        failures.push({
          lineId: line.id,
          skuCode: line.skuCode,
          ...(line.selectedTier ? { selectedTier: line.selectedTier } : {}),
          ...(line.unitCount != null ? { unitCount: line.unitCount } : {}),
        });
    }),
  );
  if (failures.length)
    throw new SkuResolutionError(failures.sort((a, b) => a.lineId.localeCompare(b.lineId)));
  return resolved;
}

/** Every material on every line, from the price list at its cost today. The same item twice on a line is one item. */
export async function resolveMaterials(
  lines: ReadonlyArray<Pick<JobLine, 'id' | 'materials'>>,
  skuLookup: SkuLookup,
): Promise<Map<string, PricedMaterial[]>> {
  const out = new Map<string, PricedMaterial[]>();
  const unknown: Array<{ lineId: string; skuCode: string }> = [];
  for (const line of lines) {
    const byCode = new Map<string, PricedMaterial>();
    for (const wanted of line.materials ?? []) {
      if (
        !Number.isInteger(wanted.quantity) ||
        wanted.quantity < 1 ||
        wanted.quantity > MAX_MATERIAL_QUANTITY
      )
        throw new PricingRequestError(
          `line ${line.id}: ${wanted.skuCode} needs a quantity from 1 to ${MAX_MATERIAL_QUANTITY}`,
        );
      const sku = await skuLookup.material(wanted.skuCode);
      if (!sku) {
        unknown.push({ lineId: line.id, skuCode: wanted.skuCode });
        continue;
      }
      const have = byCode.get(sku.code);
      if (have) have.quantity += wanted.quantity;
      else
        byCode.set(sku.code, {
          skuId: sku.id,
          skuCode: sku.code,
          name: sku.name,
          quantity: wanted.quantity,
          unitCostPence: sku.unitCostPence,
        });
    }
    out.set(line.id, [...byCode.values()]);
  }
  if (unknown.length) throw new UnknownMaterialError(unknown);
  return out;
}

function fixedTierOf(line: Pick<JobLine, 'category' | 'fixedTier'>): FixedTier | null {
  const cfg = getPricingConfig(line.category);
  if (cfg.model !== 'fixed' || !line.fixedTier) return null;
  return cfg.fixedTiers?.find((t) => t.id === line.fixedTier) ?? null;
}

function pricedSku(
  resolved: ResolvedServiceSku,
  line: Pick<JobLine, 'unitCount' | 'selectedTier'>,
): PricedSku {
  return {
    id: resolved.sku.id,
    code: resolved.sku.code,
    name: resolved.sku.name,
    customerDescription: resolved.sku.customerDescription,
    unitLabel: resolved.sku.unitLabel,
    // The units actually priced, never fewer than the SKU's minimum.
    unitCount: resolved.effectiveUnitCount ?? line.unitCount ?? null,
    selectedTier: line.selectedTier ?? null,
    offPeakPremiumAppliedPence: resolved.offPeakPremiumAppliedPence,
  };
}

function materialsFor(materials: readonly PricedMaterial[], marginPercent: number) {
  const cost = materialsCostPence(materials);
  return { materialsCostPence: cost, materialsWithMarginPence: materialsAtMargin(cost, marginPercent) };
}

// ---------------------------------------------------------------- totals

/** Which booking options the quote page offers. Decided here from the signals and the final price. */
export function determineBookingModes(
  signals: ContextualSignals,
  finalPricePence: number,
  depositSplitThresholdPence: number,
): BookingMode[] {
  const modes: BookingMode[] = ['standard_date'];
  if (signals.urgency === 'standard' && signals.timeOfService === 'standard') modes.push('flexible_discount');
  if (signals.urgency === 'priority' || signals.urgency === 'emergency') modes.push('urgent_premium');
  if (finalPricePence >= depositSplitThresholdPence) modes.push('deposit_split');
  return modes;
}

interface GuardrailTally {
  adjustments: string[];
  floorTriggered: boolean;
  ceilingTriggered: boolean;
  marginCheckPassed: boolean;
}

const newTally = (): GuardrailTally => ({
  adjustments: [],
  floorTriggered: false,
  ceilingTriggered: false,
  // Economic costs and authoritative VAT are supplied by the final quote validator.
  marginCheckPassed: false,
});

function tallyLine(tally: GuardrailTally, lineId: string, adjustments: readonly string[]): void {
  for (const adjustment of adjustments) {
    tally.adjustments.push(`[${lineId}] ${adjustment}`);
    if (adjustment.startsWith('Floor') || adjustment.startsWith('Minimum')) tally.floorTriggered = true;
    if (adjustment.startsWith('Ceiling')) tally.ceilingTriggered = true;
    if (adjustment.startsWith('Margin')) tally.marginCheckPassed = false;
  }
}

interface TotalsContext {
  settings: PricingSettings;
  signals: ContextualSignals;
  /** Already capped by the settings. Applied only when there is more than one line. */
  discountPercent: number;
  discountReasoning: string;
  visitCount: number | undefined;
  travelDistanceMiles: number | undefined;
  /** The market's top hourly rate for each line's category, in line order. */
  marketHighPencePerHour: readonly number[];
  tally: GuardrailTally;
  emergencyRate?: { hourlyPence: number; minimumChargePence: number };
}

/**
 * From priced lines to what the customer pays. The lines' `adjustmentPence` is set here, after the
 * discount, the buckets, the cap and the rounding, so the folded line totals reconcile exactly to the
 * final total.
 */
function assembleTotals(lineItems: PricedLine[], ctx: TotalsContext): PricedTotals {
  const { settings, signals, tally } = ctx;
  const subtotalPence = lineItems.reduce((sum, li) => sum + li.guardedPricePence, 0);
  const totalMaterialsWithMarginPence = lineItems.reduce((sum, li) => sum + li.materialsWithMarginPence, 0);

  // The batch discount is on labour only: materials are passed through.
  const discountPercent = lineItems.length > 1 ? Math.max(0, ctx.discountPercent) : 0;
  const savingsPence = roundToWholePounds(subtotalPence * (discountPercent / 100));
  let finalPricePence = subtotalPence - savingsPence + totalMaterialsWithMarginPence;

  // The structural cost buckets, when switched on: added before the cap and the rounding so those
  // govern the total that includes them. Off, this block is skipped and the price is unchanged.
  let priceBuckets: PriceBuckets | undefined;
  if (settings.decomposedPricingEnabled && !ctx.emergencyRate) {
    const structural = computeStructuralBuckets(
      {
        attendanceFeePence: settings.attendanceFeePence,
        materialCollectionFeePence: settings.materialCollectionFeePence,
        travelBands: settings.travelBands,
        bracketCeilingMultiplier: settings.bracketCeilingMultiplier,
      },
      {
        visitCount: ctx.visitCount ?? 1,
        travelDistanceMiles: ctx.travelDistanceMiles ?? 0,
        anyLineNeedsCollection: lineItems.some((li) => li.requiresMaterialCollection),
      },
    );
    finalPricePence += structural.totalBucketsPence;
    if (structural.totalBucketsPence > 0) {
      tally.adjustments.push(
        `Decomposed buckets: +${formatPence(structural.totalBucketsPence)} ` +
          `(attendance ${formatPence(structural.attendancePence)} for ${structural.visitCount} visit(s), ` +
          `travel ${formatPence(structural.travelPence)} @ ${structural.travelDistanceMiles}mi, ` +
          `collection ${formatPence(structural.materialCollectionPence)}) ` +
          `folded into ${lineItems.length} line(s)`,
      );
    }
    priceBuckets = { ...structural, bracketCeilingPence: 0, bracketCeilingExceeded: false };
  }

  if (discountPercent > 0) {
    tally.adjustments.push(
      `Batch discount: ${discountPercent}% off subtotal ${formatPence(subtotalPence)} = -${formatPence(savingsPence)}`,
    );
  }

  // The returning-customer cap, on the total: 15% above what they paid before, scaled by the lines.
  let returningCapTriggered = false;
  if (!ctx.emergencyRate && signals.isReturningCustomer && signals.previousAvgPricePence > 0) {
    const cap = roundToWholePounds(signals.previousAvgPricePence * lineItems.length * 1.15);
    if (finalPricePence > cap) {
      tally.adjustments.push(
        `Returning customer cap: ${formatPence(finalPricePence)} capped to ${formatPence(cap)} (15% above ${lineItems.length}x prev avg ${formatPence(signals.previousAvgPricePence)})`,
      );
      finalPricePence = cap;
      returningCapTriggered = true;
    }
  }

  const beforeRounding = finalPricePence;
  finalPricePence = ctx.emergencyRate
    ? Math.max(subtotalPence, ctx.emergencyRate.minimumChargePence) + totalMaterialsWithMarginPence
    : roundToWholePounds(finalPricePence);
  if (finalPricePence !== beforeRounding) {
    tally.adjustments.push(
      `Whole-pounds rounding: ${formatPence(beforeRounding)} → ${formatPence(finalPricePence)}`,
    );
  }

  const shares = foldDeltaIntoLines(
    finalPricePence - subtotalPence - totalMaterialsWithMarginPence,
    lineItems.map((li) => li.guardedPricePence + li.materialsWithMarginPence),
  );
  lineItems.forEach((li, i) => {
    li.adjustmentPence = shares[i] ?? 0;
  });

  if (priceBuckets) {
    if (settings.bracketCeilingMultiplier > 0) {
      const ceiling = evaluateBracketCeiling(
        finalPricePence,
        settings.bracketCeilingMultiplier,
        lineItems.map((li, i) => ({
          highPencePerHour: ctx.marketHighPencePerHour[i] ?? 0,
          hours: li.timeEstimateMinutes / 60,
        })),
      );
      priceBuckets.bracketCeilingPence = ceiling.bracketCeilingPence;
      priceBuckets.bracketCeilingExceeded = ceiling.bracketCeilingExceeded;
      if (ceiling.bracketCeilingExceeded) {
        tally.adjustments.push(
          `Soft bracket flag: total ${formatPence(finalPricePence)} exceeds market bracket ` +
            `${formatPence(ceiling.bracketCeilingPence)} — flagged for review, NOT clamped`,
        );
      }
    }
  }

  const guardrails: GuardrailSummary = {
    floorTriggered: tally.floorTriggered,
    ceilingTriggered: tally.ceilingTriggered,
    marginCheckPassed: tally.marginCheckPassed,
    returningCapTriggered,
    adjustments: tally.adjustments,
    originalPricePence: lineItems.reduce((sum, li) => sum + li.suggestedPricePence, 0),
    adjustedPricePence: finalPricePence,
  };
  return {
    lineItems,
    subtotalPence,
    totalMaterialsWithMarginPence,
    batchDiscount: {
      applied: discountPercent > 0,
      discountPercent,
      savingsPence,
      reasoning: discountPercent > 0 ? ctx.discountReasoning : 'Single job — no batch discount.',
    },
    finalPricePence,
    guardrails,
    ...(priceBuckets ? { priceBuckets } : {}),
  };
}

// ---------------------------------------------------------------- when no line needs the model

/**
 * The model's part, without the model: used when every line's price is already decided (the
 * catalogue, a fixed tier, or the reference rate), so a call would only be latency. The discount is
 * inside the bands the model is given (two jobs 5 to 10%, three or more 8 to 15%).
 */
function templatePricing(request: PriceRequest, skus: ReadonlyMap<string, ResolvedServiceSku>): ModelPricing {
  const lineCount = request.lines.length;
  const names = request.lines.map((l) => skus.get(l.id)?.sku.name ?? l.description);
  const lower = names.map((n) => n.toLowerCase());
  const claimsPool: readonly string[] = request.approvedClaims?.length
    ? request.approvedClaims
    : APPROVED_CLAIMS;
  const valueBullets = claimsPool.slice(0, 5);
  for (const fallback of ['Fixed price — no surprises', '£2M insured', 'Full cleanup included']) {
    if (valueBullets.length >= 3) break;
    if (!valueBullets.includes(fallback)) valueBullets.push(fallback);
  }
  const single = lineCount === 1;
  return {
    lineItems: [],
    batchDiscountPercent: lineCount >= 3 ? 10 : lineCount === 2 ? 8 : 0,
    batchDiscountReasoning: single
      ? 'Single job — no batch discount.'
      : `${lineCount} jobs in one visit saves travel and setup time.`,
    confidence: 'high',
    messaging: {
      contextualHeadline: single ? 'One Visit, Fixed Price' : `${lineCount} Jobs, One Visit`,
      contextualMessage: single
        ? `We'll take care of your ${lower[0]} — fixed price, and you can pick a day that suits in the link.`
        : `We'll take care of ${joinNaturally(lower)} in a single visit — fixed price, and you can pick a day that suits in the link.`,
      jobTopLine: joinNaturally(names),
      proposalSummary: single
        ? `We'll take care of the ${lower[0]}. Full cleanup included once we're done.`
        : `We'll take care of the ${joinNaturally(lower)}. Everything done in one visit with full cleanup included.`,
      valueBullets,
      whatsappValueLines: valueBullets.slice(0, 2),
      whatsappClosing: "Just tap the link when you're ready and pick your day.",
      layoutTier: getLayoutTier(lineCount),
      bookingModes: ['standard_date'],
      requiresHumanReview: false,
    },
  };
}

// ---------------------------------------------------------------- price

export async function price(request: PriceRequest, deps: PriceDeps): Promise<PriceResult> {
  const { settings, skuLookup, llm } = deps;
  checkLines(request.lines);
  const [skus, materials] = await Promise.all([
    resolveSkus(request, skuLookup),
    resolveMaterials(request.lines, skuLookup),
  ]);

  // Layer 1. A catalogue line gets a reference too, so the breakdown is whole; its price ignores it.
  const references: LineReference[] = request.lines.map((line) => ({
    lineId: line.id,
    reference: getReferencePrice(
      line.category,
      line.timeEstimateMinutes,
      settings.referenceContingencyPercent,
    ),
  }));
  const referenceOf = new Map<string, ReferenceRate>(references.map((r) => [r.lineId, r.reference]));

  // Layers 2 and 3, together: tidy each free-text description, and ask the model once for every
  // line. When no line needs the model's price there is no call of either kind.
  const needsModel = (line: JobLine) => !skus.has(line.id) && !line.priceFromTime && !fixedTierOf(line);
  let polished = new Map<string, string>();
  let outcome: ModelPricingOutcome;
  if (request.lines.some(needsModel)) {
    const custom = request.lines.filter((l) => !skus.has(l.id));
    const [descriptions, priced] = await Promise.all([
      Promise.all(custom.map(async (l) => [l.id, await polishDescription(l.description, llm)] as const)),
      priceLinesWithModel(request, references, llm, { retryDelayMs: deps.retryDelayMs }),
    ]);
    polished = new Map(descriptions);
    outcome = priced;
  } else {
    outcome = { pricing: templatePricing(request, skus), fallback: false, failures: [] };
  }
  const modelLineOf = new Map(outcome.pricing.lineItems.map((li) => [li.lineId, li]));

  // Layer 4.
  const tally = newTally();
  const lineItems: PricedLine[] = request.lines.map((line) => {
    const reference = referenceOf.get(line.id) as ReferenceRate;
    const lineMaterials = materials.get(line.id) ?? [];
    const common = {
      lineId: line.id,
      category: line.category,
      pricingModel: getPricingModel(line.category),
      materials: lineMaterials,
      ...materialsFor(lineMaterials, settings.materialsMarginPercent),
      requiresMaterialCollection: !!line.requiresMaterialCollection,
      adjustmentPence: 0,
    };

    // A catalogue line: the price and the minutes are the catalogue's. No model, no guardrails.
    const resolved = skus.get(line.id);
    if (resolved) {
      if (resolved.offPeakPremiumAppliedPence > 0) {
        tally.adjustments.push(
          `[${line.id}] SKU ${resolved.sku.code}: +${formatPence(resolved.offPeakPremiumAppliedPence)} off-peak weekend premium`,
        );
      }
      return {
        ...common,
        description: line.description,
        priceBasis: 'catalogue',
        timeEstimateMinutes: resolved.scheduleMinutes,
        referencePricePence: reference.calculatedReferencePence,
        suggestedPricePence: resolved.pricePence,
        guardedPricePence: roundToWholePounds(resolved.pricePence),
        floorPence: null,
        ceilingPence: null,
        adjustmentFactors: [],
        fixedTier: null,
        sku: pricedSku(resolved, line),
      };
    }
    const description = polished.get(line.id) || line.description;
    const modelLine = modelLineOf.get(line.id);

    // A fixed-fee tier: the tier's price and minutes.
    const tier = fixedTierOf(line);
    if (tier) {
      return {
        ...common,
        description,
        priceBasis: 'fixed_tier',
        timeEstimateMinutes: tier.scheduleMinutes,
        referencePricePence: tier.pricePence,
        suggestedPricePence: tier.pricePence,
        guardedPricePence: tier.pricePence,
        floorPence: null,
        ceilingPence: null,
        adjustmentFactors: modelLine?.adjustmentFactors ?? [],
        fixedTier: tier.id,
        sku: null,
      };
    }

    // Everything else: the model's suggestion (or, for a line nothing has measured, its time at the
    // reference rate), held by the guardrails.
    const suggestedPricePence = line.priceFromTime
      ? reference.calculatedReferencePence
      : (modelLine?.suggestedPricePence ??
        Math.round(reference.calculatedReferencePence * MODEL_FALLBACK_MULTIPLIER));
    if (line.priceFromTime)
      tally.adjustments.push(
        `[${line.id}] priced from time (${line.timeEstimateMinutes}min × reference rate)`,
      );
    const guard = applyPerLineGuardrails({
      suggestedPricePence,
      hourlyRatePence: reference.hourlyRatePence,
      minimumChargePence: reference.minimumChargePence,
      timeEstimateMinutes: line.timeEstimateMinutes,
      urgency: request.signals.urgency,
      minMarginPencePerHour: settings.minMarginPencePerHour,
    });
    tallyLine(tally, line.id, guard.adjustments);
    return {
      ...common,
      description,
      priceBasis: line.priceFromTime ? 'reference' : 'model',
      timeEstimateMinutes: line.timeEstimateMinutes,
      referencePricePence: reference.calculatedReferencePence,
      suggestedPricePence,
      guardedPricePence: guard.guardedPricePence,
      floorPence: guard.floorPence,
      ceilingPence: guard.ceilingPence,
      adjustmentFactors: modelLine?.adjustmentFactors ?? [],
      fixedTier: null,
      sku: null,
    };
  });

  const totals = assembleTotals(lineItems, {
    settings,
    signals: request.signals,
    discountPercent: Math.min(
      request.batchDiscountPercentOverride ?? outcome.pricing.batchDiscountPercent,
      settings.maxBatchDiscountPercent,
    ),
    discountReasoning: outcome.pricing.batchDiscountReasoning,
    visitCount: request.visitCount,
    travelDistanceMiles: request.travelDistanceMiles,
    marketHighPencePerHour: request.lines.map((l) => referenceOf.get(l.id)?.marketRange.highPence ?? 0),
    tally,
  });

  const { finalPricePence, batchDiscount, guardrails } = totals;
  const layer1ReferencePence = lineItems.reduce((sum, li) => sum + li.referencePricePence, 0);
  const reasoning = [
    `Multi-line quote: ${request.lines.length} line(s).`,
    ...lineItems.map(
      (li) =>
        `[${li.lineId}] ${li.category} @ ${formatPence(li.referencePricePence)} ref → ${formatPence(li.suggestedPricePence)} suggested → ${formatPence(li.guardedPricePence)} guarded. ${modelLineOf.get(li.lineId)?.reasoning ?? ''}`,
    ),
    `Labour subtotal: ${formatPence(totals.subtotalPence)}.`,
    totals.totalMaterialsWithMarginPence > 0
      ? `Materials (with ${settings.materialsMarginPercent}% margin): ${formatPence(totals.totalMaterialsWithMarginPence)}.`
      : '',
    batchDiscount.applied
      ? `Batch discount (labour only): ${batchDiscount.discountPercent}% = -${formatPence(batchDiscount.savingsPence)}.`
      : 'No batch discount.',
    guardrails.returningCapTriggered ? 'Returning customer cap applied.' : '',
    outcome.fallback ? `The pricing model could not be used (${outcome.failures.join('; ')}).` : '',
    guardrails.adjustments.length
      ? `Guardrails: ${guardrails.adjustments.join(' | ')}`
      : 'Guardrails: no adjustments needed.',
    `Final: ${formatPence(finalPricePence)}.`,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ...totals,
    layerBreakdown: {
      layer1ReferencePence,
      layer3SuggestedPence: guardrails.originalPricePence,
      layer4FinalPence: finalPricePence,
    },
    reasoning,
    confidence: outcome.pricing.confidence,
    messaging: {
      ...outcome.pricing.messaging,
      layoutTier: getLayoutTier(request.lines.length),
      bookingModes: determineBookingModes(
        request.signals,
        finalPricePence,
        settings.depositSplitThresholdPence,
      ),
    },
    modelFallback: outcome.fallback,
  };
}

// ---------------------------------------------------------------- reprice

/** Where a line's labour comes from when a quote is priced again after an edit. */
export type LabourBasis =
  /** The catalogue (or a fixed tier, or a service option's rule) set this price. A change of time is the diary's; the price holds. */
  | { kind: 'held'; basis: 'catalogue' | 'fixed_tier' | 'service_option' | 'reference'; labourPence: number }
  /** The engine priced this line at `pricedMinutes`; the line's time now is priced at the same rate a minute. */
  | { kind: 'scaled'; pricedLabourPence: number; pricedMinutes: number }
  /** Nothing priced this line by its description: its time at the category's reference rate. */
  | { kind: 'reference' };

export interface RepriceLine {
  lineId: string;
  description: string;
  category: JobCategory;
  /** The time the labour is priced for: minutes on site plus the line's share of the job's allowance. */
  timeEstimateMinutes: number;
  labour: LabourBasis;
  /** Price-list items at the list's cost, and receipt items at the cost on the receipt. */
  materials: PricedMaterial[];
  requiresMaterialCollection?: boolean;
  fixedTier?: string | null;
  sku?: PricedSku | null;
}

export interface RepriceRequest {
  emergencyRate?: { hourlyPence: number; minimumChargePence: number };
  lines: RepriceLine[];
  signals: ContextualSignals;
  /** The discount the engine's draft carried, so an edit does not drift from it. Still capped by the settings. */
  batchDiscountPercent: number;
  batchDiscountReasoning?: string;
  visitCount?: number;
  travelDistanceMiles?: number;
}

/**
 * Price a quote again after a person changed its inputs: a line's time, its materials, or the lines
 * themselves. The same guardrails and the same totals as `price`, and nothing else: it takes no
 * model, so it cannot call one, and the same inputs always give the same price.
 */
export function reprice(request: RepriceRequest, settings: PricingSettings): PricedTotals {
  checkLines(request.lines.map((l) => ({ id: l.lineId, timeEstimateMinutes: l.timeEstimateMinutes })));
  const tally = newTally();
  const marketHighPencePerHour: number[] = [];

  const lineItems: PricedLine[] = request.lines.map((line) => {
    const reference = getReferencePrice(
      line.category,
      line.timeEstimateMinutes,
      settings.referenceContingencyPercent,
    );
    marketHighPencePerHour.push(reference.marketRange.highPence);
    const common = {
      lineId: line.lineId,
      description: line.description,
      category: line.category,
      pricingModel: getPricingModel(line.category),
      timeEstimateMinutes: line.timeEstimateMinutes,
      adjustmentFactors: [],
      materials: line.materials,
      ...materialsFor(line.materials, settings.materialsMarginPercent),
      requiresMaterialCollection: !!line.requiresMaterialCollection,
      fixedTier: line.fixedTier ?? null,
      sku: line.sku ?? null,
      adjustmentPence: 0,
    };
    if (request.emergencyRate) {
      const labour = labourAtRate(line.timeEstimateMinutes, request.emergencyRate.hourlyPence);
      return {
        ...common,
        priceBasis: 'scaled' as const,
        referencePricePence: reference.calculatedReferencePence,
        suggestedPricePence: labour,
        guardedPricePence: labour,
        floorPence: null,
        ceilingPence: null,
      };
    }
    if (line.labour.kind === 'held') {
      return {
        ...common,
        priceBasis: line.labour.basis,
        referencePricePence: reference.calculatedReferencePence,
        suggestedPricePence: line.labour.labourPence,
        guardedPricePence: roundToWholePounds(line.labour.labourPence),
        floorPence: null,
        ceilingPence: null,
      };
    }
    const scaled = line.labour.kind === 'scaled' ? line.labour : null;
    const suggestedPricePence = scaled
      ? scaleLabourToMinutes(scaled.pricedLabourPence, scaled.pricedMinutes, line.timeEstimateMinutes)
      : reference.calculatedReferencePence;
    const guard = applyPerLineGuardrails({
      suggestedPricePence,
      hourlyRatePence: reference.hourlyRatePence,
      minimumChargePence: reference.minimumChargePence,
      timeEstimateMinutes: line.timeEstimateMinutes,
      urgency: request.signals.urgency,
      minMarginPencePerHour: settings.minMarginPencePerHour,
    });
    tallyLine(tally, line.lineId, guard.adjustments);
    return {
      ...common,
      // A line still at the time the engine priced it is the model's price; at any other time it is that rate, scaled.
      priceBasis: !scaled
        ? 'reference'
        : scaled.pricedMinutes === line.timeEstimateMinutes
          ? 'model'
          : 'scaled',
      referencePricePence: reference.calculatedReferencePence,
      suggestedPricePence,
      guardedPricePence: guard.guardedPricePence,
      floorPence: guard.floorPence,
      ceilingPence: guard.ceilingPence,
    };
  });

  return assembleTotals(lineItems, {
    settings,
    signals: request.signals,
    discountPercent: request.emergencyRate
      ? 0
      : Math.min(request.batchDiscountPercent, settings.maxBatchDiscountPercent),
    ...(request.emergencyRate ? { emergencyRate: request.emergencyRate } : {}),
    discountReasoning: request.batchDiscountReasoning ?? 'Several jobs in one visit.',
    visitCount: request.visitCount,
    travelDistanceMiles: request.travelDistanceMiles,
    marketHighPencePerHour,
    tally,
  });
}
