/**
 * What the pricing engine is asked and what it answers.
 *
 * Lifted and narrowed from handyservices-app `shared/contextual-pricing-types.ts`; see
 * docs/pricing-provenance.md. Two things are deliberately absent: a price override (nobody types a
 * price) and a typed cost for a price-list material. A receipt material carries the cost on the
 * receipt, and nothing else does.
 */
import type { JobCategory, PriceBasis } from '@handy-os/contracts';
import type { PriceBuckets, Urgency } from '@handy-os/domain';
import type { PricingModel } from './pricing-models';

/** An item of the price list, and how many. Its cost is the list's, never a figure in this request. */
export interface SkuMaterial {
  skuCode: string;
  quantity: number;
}

/** A material that is not on the price list: the name, how many, and the cost on the receipt photo. */
export interface ReceiptMaterial {
  name: string;
  quantity: number;
  receiptUnitPence: number;
  receiptDocumentId: string;
}

/** A material on an edit: from the price list, or from a receipt. */
export type MaterialRequest = SkuMaterial | ReceiptMaterial;

export interface JobLine {
  /** The caller's id for the line, unique in the request. */
  id: string;
  description: string;
  category: JobCategory;
  /** Time on site, in minutes. */
  timeEstimateMinutes: number;
  materials?: SkuMaterial[];
  /** The line needs a trip to collect materials (once per quote, however many lines say so). */
  requiresMaterialCollection?: boolean;
  /** The tier chosen, for a fixed-fee category priced by tiers (a van load). */
  fixedTier?: string | null;
  /** A service SKU: the price and the minutes come from the catalogue. */
  skuCode?: string;
  /** Units, for a per-unit SKU. */
  unitCount?: number;
  /** The tier's label, for a tiered SKU. */
  selectedTier?: string;
  /**
   * Price this line from its time at the category's reference rate, not from the model's reading
   * of its description. For a line nothing has measured. Every guardrail still runs.
   */
  priceFromTime?: boolean;
}

export interface ContextualSignals {
  urgency: Urgency;
  materialsSupply: 'customer_supplied' | 'we_supply' | 'labor_only';
  timeOfService: 'standard' | 'after_hours' | 'weekend';
  isReturningCustomer: boolean;
  previousJobCount: number;
  /** The customer's average price on earlier jobs; 0 when unknown. */
  previousAvgPricePence: number;
}

export const STANDARD_SIGNALS: ContextualSignals = {
  urgency: 'standard',
  materialsSupply: 'labor_only',
  timeOfService: 'standard',
  isReturningCustomer: false,
  previousJobCount: 0,
  previousAvgPricePence: 0,
};

/** What is known about the property. It moves the diary, never the price. */
export interface PropertyContext {
  floorNumber?: number | null;
  hasLift?: boolean | null;
  parkingDistanceCategory?: 'on_drive' | 'street_outside' | 'street_within_50m' | '50m_plus' | null;
  customerPresent?: boolean | null;
}

export interface PriceRequest {
  lines: JobLine[];
  signals: ContextualSignals;
  /** What the desk learned about the customer's situation, for the model's wording and judgement. */
  customerContext?: string;
  /** How often similar quotes were accepted over the last ninety days, as a percentage. */
  historicalWinRate?: number;
  propertyContext?: PropertyContext;
  /** Separate visits the job needs; the attendance bucket is charged for each. Default 1. */
  visitCount?: number;
  /** Road miles from base, for the travel bucket. Absent is no travel charge. */
  travelDistanceMiles?: number;
  /** A batch discount to use instead of the model's, still capped by the settings. */
  batchDiscountPercentOverride?: number;
  /** The booking date, when known: a Saturday adds a SKU's weekend premium. */
  scheduledDate?: Date | string | null;
  /** The claims the wording may use, when the caller has chosen them; the approved list otherwise. */
  approvedClaims?: readonly string[];
}

export interface PricingAdjustmentFactor {
  factor: string;
  direction: 'up' | 'down';
  magnitude: 'small' | 'medium' | 'large';
  reasoning: string;
}

export interface PricedMaterial {
  /** Null on a receipt, which is not a row of the price list. */
  skuId: string | null;
  skuCode: string | null;
  name: string;
  quantity: number;
  /** The price list's unit cost, or the cost on the receipt. */
  unitCostPence: number;
  /** The receipt photo. Absent or null on a price-list row. */
  receiptDocumentId?: string | null;
  /** An allowance: an estimate for a part the price list does not hold. No SKU and no receipt. */
  estimate?: boolean;
  /** The customer supplies it: it stays on the line and nothing is charged for it. */
  customerSupplies?: boolean;
}

/** Where a priced material came from, as its row records it. */
export function materialSourceOf(material: PricedMaterial): 'price_list' | 'receipt' | 'allowance' {
  if (material.receiptDocumentId) return 'receipt';
  return material.skuId ? 'price_list' : 'allowance';
}

export interface PricedSku {
  id: string;
  code: string;
  name: string;
  customerDescription: string | null;
  unitLabel: string | null;
  /** The units priced on a per-unit SKU (never fewer than its minimum). */
  unitCount: number | null;
  selectedTier: string | null;
  offPeakPremiumAppliedPence: number;
}

export interface PricedLine {
  lineId: string;
  description: string;
  category: JobCategory;
  pricingModel: PricingModel;
  /** How the labour price was arrived at. */
  priceBasis: PriceBasis;
  /** Minutes on site: the request's, or the catalogue's for a SKU or a fixed tier. */
  timeEstimateMinutes: number;
  /** Layer 1: the category's reference for the time. */
  referencePricePence: number;
  /** Layer 3: what went into the guardrails. */
  suggestedPricePence: number;
  /** Layer 4: the labour price, in whole pounds. */
  guardedPricePence: number;
  /** The guardrails the line was held to. Null where the catalogue set the price. */
  floorPence: number | null;
  ceilingPence: number | null;
  adjustmentFactors: PricingAdjustmentFactor[];
  materials: PricedMaterial[];
  materialsCostPence: number;
  /** What the customer pays for the materials. */
  materialsWithMarginPence: number;
  requiresMaterialCollection: boolean;
  fixedTier: string | null;
  sku: PricedSku | null;
  /**
   * What the line displays beyond its labour and materials: its share of the job's structural
   * costs, less its share of the batch discount, the returning-customer cap and the rounding.
   * Labour stays pure, and the lines' totals add up to the job's total exactly.
   */
  adjustmentPence: number;
}

export interface BatchDiscount {
  applied: boolean;
  discountPercent: number;
  savingsPence: number;
  reasoning: string;
}

export interface GuardrailSummary {
  floorTriggered: boolean;
  ceilingTriggered: boolean;
  marginCheckPassed: boolean;
  returningCapTriggered: boolean;
  /** Every adjustment made, in words, in the order it was made. */
  adjustments: string[];
  /** The sum the guardrails were handed, and the total that came out. */
  originalPricePence: number;
  adjustedPricePence: number;
}

export type LayoutTier = 'quick' | 'standard' | 'complex';
export type BookingMode = 'standard_date' | 'flexible_discount' | 'urgent_premium' | 'deposit_split';

/** The words the engine writes for the customer alongside the price. */
export interface QuoteMessaging {
  contextualHeadline: string;
  contextualMessage: string;
  jobTopLine: string;
  proposalSummary: string;
  valueBullets: string[];
  whatsappValueLines: string[];
  whatsappClosing: string;
  layoutTier: LayoutTier;
  bookingModes: BookingMode[];
  /** The model could not be used and stock wording stands: a person should read it. */
  requiresHumanReview: boolean;
  reviewReason?: string;
}

/** The totals every priced set of lines has, whichever way its labour was arrived at. */
export interface PricedTotals {
  lineItems: PricedLine[];
  /** Labour before the batch discount. */
  subtotalPence: number;
  totalMaterialsWithMarginPence: number;
  /** On the labour only. */
  batchDiscount: BatchDiscount;
  /** What the customer pays. Whole pounds. */
  finalPricePence: number;
  guardrails: GuardrailSummary;
  /** Present only when decomposed pricing is on; `finalPricePence` already includes it. */
  priceBuckets?: PriceBuckets;
}

export interface PriceResult extends PricedTotals {
  layerBreakdown: {
    layer1ReferencePence: number;
    layer3SuggestedPence: number;
    layer4FinalPence: number;
  };
  reasoning: string;
  confidence: 'high' | 'medium' | 'low';
  messaging: QuoteMessaging;
  /**
   * The model could not price the lines and they were priced at the reference rate plus 30%. Never
   * silent: the result says so and whoever shows the quote flags every such line.
   */
  modelFallback: boolean;
}

/** 1 line is quick, 2 or 3 standard, 4 or more complex. */
export function getLayoutTier(lineCount: number): LayoutTier {
  if (lineCount <= 1) return 'quick';
  if (lineCount <= 3) return 'standard';
  return 'complex';
}
