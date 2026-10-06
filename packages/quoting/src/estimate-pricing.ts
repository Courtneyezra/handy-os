/**
 * From an estimate to a price: the ONLY way an estimate becomes one is the engine, with the
 * settings and the price list it is handed.
 *
 *   labour     the estimator's on-site minutes per line, plus ONE setup and ONE cleanup allowance
 *              for the job, shared across the measured lines in proportion to their minutes
 *   band       the engine run again at each line's low and high minutes, and the labour scaled by
 *              the range (the model prices a description, so its own low and high runs barely move)
 *   materials  from the price list at the settings' margin, inside the engine
 *   rules      the engine's own guardrails, reported per line; nothing is re-implemented here
 *   fallback   a line the estimator could not measure is priced by the engine from its time at the
 *              reference rate (sixty minutes when there is no time at all) and flagged `checkThis`
 *
 * Lifted from handyservices-app `priceEstimate` (server/comms-v2/ported/pricing-bridge.ts); see
 * docs/pricing-provenance.md.
 */
import { depositFor, labourBandFromMinutes, allocateAllowance } from '@handy-os/domain';
import type { EstimateConfidence, JobCategory } from '@handy-os/contracts';
import { price, type PriceDeps } from './engine';
import {
  STANDARD_SIGNALS,
  type ContextualSignals,
  type JobLine,
  type PricedLine,
  type PriceRequest,
  type PriceResult,
} from './engine-types';
import {
  ESTIMATOR_FAILED_PREFIX,
  type EstimateLine,
  type EstimateTimeSource,
  type QuoteEstimate,
} from './estimator';

/** The minutes a line is priced at when the estimator gave none. */
export const FALLBACK_MINUTES = 60;
export const MODEL_FALLBACK_REASON =
  'the pricing model could not be used: priced at the reference rate plus 30% — check this';

export interface LineSuggestion {
  lineId: string;
  title: string;
  category: JobCategory;
  /** Labour plus materials at margin, for this line. */
  suggestedPence: number;
  bandLowPence: number;
  bandHighPence: number;
  /** A line someone should look at twice, and why. */
  checkThis: boolean;
  reason: string | null;
  basis: {
    /** The estimator's minutes on site. */
    minutes: number;
    minutesLow: number;
    minutesHigh: number;
    /** This line's share of the job's one setup and one cleanup. */
    allowanceMinutes: number;
    ratePencePerHour: number;
    labourPence: number;
    materialsCostPence: number;
    materialsWithMarginPence: number;
    marginPercent: number;
    rules: string[];
    timeSource: EstimateTimeSource | 'catalogue';
    confidence: EstimateConfidence;
  };
  /** The engine's own line. */
  priced: PricedLine;
}

export interface PricedEstimate {
  lines: LineSuggestion[];
  /** The engine's result at the point minutes: the price. */
  result: PriceResult;
  totals: {
    labourPence: number;
    discountPence: number;
    materialsWithMarginPence: number;
    totalPence: number;
    bandLowPence: number;
    bandHighPence: number;
    depositPence: number;
  };
  signals: ContextualSignals;
  allowance: { setupMinutes: number; cleanupMinutes: number };
  /** The engine's adjustments at the point minutes, in words. */
  rules: string[];
}

export interface PriceEstimateInput {
  estimate: QuoteEstimate;
  signals?: Partial<ContextualSignals>;
  customerContext?: string;
  visitCount?: number;
  travelDistanceMiles?: number;
  scheduledDate?: Date | string | null;
}

/** A line nothing measured: the estimator returned no time for it. */
export function isFallbackLine(line: EstimateLine): boolean {
  return !line.sku && (line.timeSource === 'fallback' || !(line.minutesPoint > 0));
}

function fallbackReason(line: EstimateLine): string {
  const minutes = line.minutesPoint > 0 ? line.minutesPoint : FALLBACK_MINUTES;
  if (line.reasoning.startsWith(ESTIMATOR_FAILED_PREFIX))
    return `${line.reasoning}; priced at the ${line.category} reference rate for ${minutes} min — check this`;
  if (!(line.minutesPoint > 0))
    return `no time estimate for "${line.title}": priced at the ${line.category} reference rate for ${FALLBACK_MINUTES} min — check this`;
  return `${line.title}: no job history and no usable estimate (${line.reasoning || 'estimator fallback'}); reference-rate price — check this`;
}

/** Price an estimate: three engine runs (point, low, high) over its lines. */
export async function priceEstimate(input: PriceEstimateInput, deps: PriceDeps): Promise<PricedEstimate> {
  const { estimate } = input;
  const { settings } = deps;
  const signals: ContextualSignals = {
    ...STANDARD_SIGNALS,
    materialsSupply: estimate.lines.some((l) => l.materials.length) ? 'we_supply' : 'labor_only',
    ...input.signals,
  };

  // ONE setup and ONE cleanup for the job, shared across the lines priced by their measured time.
  const measured = estimate.lines.filter((l) => !l.sku && !isFallbackLine(l));
  const setupMinutes = estimate.job.setupMinutes;
  const cleanupMinutes = estimate.job.cleanupMinutes;
  const shares = allocateAllowance(
    measured.map((l) => ({ minutes: l.minutesPoint })),
    setupMinutes + cleanupMinutes,
  );
  const allowanceOf = new Map(measured.map((l, i) => [l.lineId, shares[i] ?? 0]));

  const request = (minutesFor: (l: EstimateLine) => number): PriceRequest => ({
    lines: estimate.lines.map((l): JobLine => {
      const common = {
        id: l.lineId,
        description: l.title,
        category: l.category,
        ...(l.materials.length ? { materials: l.materials } : {}),
      };
      if (l.sku)
        return {
          ...common,
          timeEstimateMinutes: Math.max(0, Math.round(l.minutesPoint)),
          skuCode: l.sku.code,
          ...(l.sku.unitCount != null ? { unitCount: l.sku.unitCount } : {}),
          ...(l.sku.selectedTier ? { selectedTier: l.sku.selectedTier } : {}),
        };
      if (isFallbackLine(l))
        return {
          ...common,
          timeEstimateMinutes: Math.max(1, Math.round(minutesFor(l))),
          priceFromTime: true,
        };
      return {
        ...common,
        timeEstimateMinutes: Math.max(1, Math.round(minutesFor(l) + (allowanceOf.get(l.lineId) ?? 0))),
      };
    }),
    signals,
    ...(input.customerContext ? { customerContext: input.customerContext } : {}),
    ...(input.visitCount != null ? { visitCount: input.visitCount } : {}),
    ...(input.travelDistanceMiles != null ? { travelDistanceMiles: input.travelDistanceMiles } : {}),
    ...(input.scheduledDate ? { scheduledDate: input.scheduledDate } : {}),
  });
  const pointMinutes = (l: EstimateLine) => (l.minutesPoint > 0 ? l.minutesPoint : FALLBACK_MINUTES);
  const [point, low, high] = await Promise.all([
    price(request(pointMinutes), deps),
    price(
      request((l) => Math.min(l.minutesLow || pointMinutes(l), pointMinutes(l))),
      deps,
    ),
    price(
      request((l) => Math.max(l.minutesHigh || pointMinutes(l), pointMinutes(l))),
      deps,
    ),
  ]);

  const lineIn = (result: PriceResult, lineId: string) => result.lineItems.find((x) => x.lineId === lineId);
  const lines = estimate.lines.map((l): LineSuggestion => {
    const priced = lineIn(point, l.lineId) as PricedLine;
    const atLow = lineIn(low, l.lineId) ?? priced;
    const atHigh = lineIn(high, l.lineId) ?? priced;
    const labour = priced.guardedPricePence;
    const materials = priced.materialsWithMarginPence;
    const suggested = labour + materials;
    const allowanceMinutes = allowanceOf.get(l.lineId) ?? 0;
    const fallback = isFallbackLine(l);
    const onSiteMinutes = l.sku ? priced.timeEstimateMinutes : pointMinutes(l);

    // The model prices a description, so its low and high runs come back close to the point run;
    // only the time floor moves with the minutes. The band has to show the minutes range, so the
    // labour is scaled by the range (materials do not vary with time) and the engine runs only
    // ever widen it.
    const scaled = l.sku
      ? { low: labour, high: labour }
      : labourBandFromMinutes({
          labourPence: labour,
          minutes: priced.timeEstimateMinutes,
          minutesLow: (l.minutesLow || onSiteMinutes) + allowanceMinutes,
          minutesHigh: (l.minutesHigh || onSiteMinutes) + allowanceMinutes,
        });
    const bandLowPence = Math.min(
      suggested,
      scaled.low + materials,
      atLow.guardedPricePence + atLow.materialsWithMarginPence,
    );
    const bandHighPence = Math.max(
      suggested,
      scaled.high + materials,
      atHigh.guardedPricePence + atHigh.materialsWithMarginPence,
    );

    const lowConfidence = !l.sku && l.confidence === 'low';
    const unknownSubstrate =
      l.timeSource === 'model' && !l.materials.length && l.flags.includes('unknown_substrate');
    const modelFailed = point.modelFallback && priced.priceBasis === 'model';
    return {
      lineId: l.lineId,
      title: l.title,
      category: priced.category,
      suggestedPence: suggested,
      bandLowPence,
      bandHighPence,
      checkThis: fallback || modelFailed || lowConfidence || unknownSubstrate,
      reason: fallback
        ? fallbackReason(l)
        : modelFailed
          ? MODEL_FALLBACK_REASON
          : lowConfidence
            ? `low confidence: ${l.reasoning || 'estimator unsure'}`
            : null,
      basis: {
        minutes: onSiteMinutes,
        minutesLow: l.sku ? onSiteMinutes : l.minutesLow || onSiteMinutes,
        minutesHigh: l.sku ? onSiteMinutes : l.minutesHigh || onSiteMinutes,
        allowanceMinutes,
        ratePencePerHour:
          priced.timeEstimateMinutes > 0
            ? Math.round((priced.referencePricePence * 60) / priced.timeEstimateMinutes)
            : 0,
        labourPence: labour,
        materialsCostPence: priced.materialsCostPence,
        materialsWithMarginPence: materials,
        marginPercent: settings.materialsMarginPercent,
        rules: priced.adjustmentFactors.map((a) => `${a.factor}: ${a.reasoning}`.trim()),
        timeSource: l.sku ? 'catalogue' : l.timeSource,
        confidence: l.sku ? 'high' : l.confidence,
      },
      priced,
    };
  });

  const totalPence = point.finalPricePence;
  const below = lines.reduce((sum, l) => sum + (l.suggestedPence - l.bandLowPence), 0);
  const above = lines.reduce((sum, l) => sum + (l.bandHighPence - l.suggestedPence), 0);
  return {
    lines,
    result: point,
    totals: {
      labourPence: point.subtotalPence,
      discountPence: point.batchDiscount.savingsPence,
      materialsWithMarginPence: point.totalMaterialsWithMarginPence,
      totalPence,
      bandLowPence: Math.max(0, totalPence - below),
      bandHighPence: totalPence + above,
      // The one deposit rule, so the handyman's screen, the quote page and the charge agree.
      depositPence: depositFor(totalPence, point.totalMaterialsWithMarginPence, settings.depositPercent),
    },
    signals,
    allowance: { setupMinutes, cleanupMinutes },
    rules: [
      ...point.guardrails.adjustments,
      ...(point.batchDiscount.applied
        ? [`batch discount ${point.batchDiscount.discountPercent}% (engine)`]
        : []),
    ],
  };
}
