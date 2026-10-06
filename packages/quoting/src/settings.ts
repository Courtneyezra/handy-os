/**
 * The pricing settings: the dials the engine and the handyman's envelope read.
 *
 * Each is one typed row in `settings` under the key `pricing.<name>`, validated when it is read. A
 * row that does not hold a valid value is ignored and its default stands, and the read says which
 * rows it ignored: a bad row can never price a quote, and never goes unnoticed. The engine itself
 * is handed the settings it prices with; it never reads them.
 *
 * The defaults are the values the business priced on in handyservices-app
 * (shared/pricing-settings.ts); see docs/pricing-provenance.md.
 */
import { z } from 'zod';
import { schema, type BusinessScope } from '@handy-os/db';
import { VAT_STANDARD_RATE_BPS, type TravelBand } from '@handy-os/domain';
import { and, eq, like } from 'drizzle-orm';

export interface PricingSettings {
  /** The margin added to a material's cost, as a percentage. */
  materialsMarginPercent: number;
  /** The share of the labour taken as a deposit, on top of all of the materials. */
  depositPercent: number;
  /**
   * A uniform uplift on every category's reference rate and minimum charge. It builds a buffer into
   * the price without padding the time, so a small overrun needs no re-quote. 0 is off.
   */
  referenceContingencyPercent: number;
  /** A quote at or above this may be paid as a deposit and a balance. */
  depositSplitThresholdPence: number;
  /** The most the labour may be discounted for several jobs in one visit. */
  maxBatchDiscountPercent: number;
  /** The least a line may earn an hour. */
  minMarginPencePerHour: number;

  /** Whether the structural cost buckets are added. Off, the engine prices exactly as without them. */
  decomposedPricingEnabled: boolean;
  /** The fixed charge for each visit. */
  attendanceFeePence: number;
  /** Charged once when any line needs a trip to collect materials. */
  materialCollectionFeePence: number;
  /** Distance to fee; the first band that covers the distance wins. Empty is no travel charge. */
  travelBands: TravelBand[];
  /** The soft market-bracket governor's strictness. It flags, never clamps. 0 is off. */
  bracketCeilingMultiplier: number;

  /** The one setup and one cleanup allowance a job carries, shared across its lines. */
  setupMinutes: number;
  cleanupMinutes: number;

  /**
   * How far the assigned handyman may move a line's time from the AI's estimate and still approve
   * the quote himself, as a percentage either way. Beyond it the operator approves.
   */
  handymanTimeBandPercent: number;
  /**
   * How far the recalculated total may move from the engine's own total and still be the
   * handyman's to approve, as a percentage either way.
   */
  jobEnvelopePercent: number;

  /** The VAT rate a registered business's lines are priced under, in basis points. */
  vatStandardRateBps: number;
}

export const DEFAULT_PRICING_SETTINGS: PricingSettings = {
  materialsMarginPercent: 27,
  depositPercent: 30,
  referenceContingencyPercent: 0,
  depositSplitThresholdPence: 15_000,
  maxBatchDiscountPercent: 15,
  minMarginPencePerHour: 6_000,

  decomposedPricingEnabled: false,
  attendanceFeePence: 2_500,
  materialCollectionFeePence: 2_000,
  travelBands: [
    { maxMiles: 8, feePence: 0 },
    { maxMiles: 14, feePence: 2_000 },
    { maxMiles: 20, feePence: 4_000 },
    { maxMiles: 9999, feePence: 6_000 },
  ],
  bracketCeilingMultiplier: 0,

  setupMinutes: 15,
  cleanupMinutes: 15,

  // The captain's decision of 5 Oct 2026: the time, by up to 25% either way.
  handymanTimeBandPercent: 25,
  // No figure has been set for the job envelope; it follows the time band until one is.
  jobEnvelopePercent: 25,

  vatStandardRateBps: VAT_STANDARD_RATE_BPS,
};

const percent = z.number().min(0).max(100);
const pence = z.number().int().min(0);
const minutes = z.number().int().min(0).max(600);

const SETTING_SCHEMAS: { [K in keyof PricingSettings]: z.ZodType<PricingSettings[K]> } = {
  materialsMarginPercent: z.number().min(0).max(200),
  depositPercent: percent,
  referenceContingencyPercent: z.number().min(0).max(50),
  depositSplitThresholdPence: pence,
  maxBatchDiscountPercent: z.number().min(0).max(50),
  minMarginPencePerHour: pence,
  decomposedPricingEnabled: z.boolean(),
  attendanceFeePence: pence,
  materialCollectionFeePence: pence,
  travelBands: z.array(z.strictObject({ maxMiles: z.number().positive(), feePence: pence })).max(20),
  bracketCeilingMultiplier: z.number().min(0).max(20),
  setupMinutes: minutes,
  cleanupMinutes: minutes,
  handymanTimeBandPercent: percent,
  jobEnvelopePercent: percent,
  vatStandardRateBps: z.number().int().min(0).max(10_000),
};

export const PRICING_SETTING_PREFIX = 'pricing.';
export const PRICING_SETTING_NAMES = Object.keys(SETTING_SCHEMAS) as (keyof PricingSettings)[];

/** The `settings.key` a pricing setting is stored under: `pricing.materials_margin_percent`. */
export function pricingSettingKey(name: keyof PricingSettings): string {
  return PRICING_SETTING_PREFIX + name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

export interface ResolvedPricingSettings {
  settings: PricingSettings;
  /** Stored keys that were not used: not a pricing setting, or not a valid value for one. */
  ignored: string[];
}

/** The settings a set of stored rows gives: each valid row over its default. Pure. */
export function resolvePricingSettings(stored: Readonly<Record<string, unknown>>): ResolvedPricingSettings {
  const values: Record<string, unknown> = { ...DEFAULT_PRICING_SETTINGS };
  const known = new Set<string>();
  const ignored: string[] = [];
  for (const name of PRICING_SETTING_NAMES) {
    const key = pricingSettingKey(name);
    known.add(key);
    if (!Object.hasOwn(stored, key)) continue;
    const parsed = SETTING_SCHEMAS[name].safeParse(stored[key]);
    if (parsed.success) values[name] = parsed.data;
    else ignored.push(key);
  }
  for (const key of Object.keys(stored)) if (!known.has(key)) ignored.push(key);
  return { settings: values as unknown as PricingSettings, ignored: ignored.sort() };
}

/** The business's pricing settings as they stand now. */
export async function loadPricingSettings(scope: BusinessScope): Promise<ResolvedPricingSettings> {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        like(schema.settings.key, `${PRICING_SETTING_PREFIX}%`),
      ),
    );
  return resolvePricingSettings(Object.fromEntries(rows.map((r) => [r.key, r.value])));
}
