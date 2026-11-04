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
import {
  DEFAULT_DEPOSIT_PERCENT,
  DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
  type Actor,
} from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  DEFAULT_MAX_STEPS,
  DEFAULT_TIME_STEPS,
  VAT_STANDARD_RATE_BPS,
  type TimeStepBand,
  type TravelBand,
} from '@handy-os/domain';
import { and, eq, like } from 'drizzle-orm';

export interface PricingSettings {
  /** The margin added to a material's cost, as a percentage. */
  materialsMarginPercent: number;
  /** The share of the labour taken as a deposit, on top of all of the materials. */
  depositPercent: number;
  /** What paying the whole job at acceptance takes off the price, as a percentage. */
  payInFullDiscountPercent: number;
  /**
   * A uniform uplift on every category's reference rate and minimum charge. It builds a buffer into
   * the price without padding the time, so a small overrun needs no re-quote. 0 is off.
   */
  referenceContingencyPercent: number;
  /** A quote at or above this may be paid as a deposit and a balance. */
  depositSplitThresholdPence: number;
  /** The most the labour may be discounted for several jobs in one visit. */
  maxBatchDiscountPercent: number;
  /** Legacy hourly revenue guard; the final contribution validator separately subtracts all costs. */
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
   * How the assigned handyman may move a line's time and still approve the quote himself. The
   * first band the estimate is under wins; the last band covers the rest. A stored row of the old
   * percentage band is ignored.
   */
  timeSteps: TimeStepBand[];
  /** How many of those steps he may take, either way. Anything further goes to the operator. */
  handymanMaxSteps: number;
  /**
   * His share of the line labour, before the batch discount, until the pay tiers exist. He sees
   * the resulting pay, never this percentage and never the customer's price.
   */
  handymanLabourSharePercent: number;

  /** The VAT rate a registered business's lines are priced under, in basis points. */
  vatStandardRateBps: number;
}

export const DEFAULT_PRICING_SETTINGS: PricingSettings = {
  materialsMarginPercent: 27,
  depositPercent: DEFAULT_DEPOSIT_PERCENT,
  payInFullDiscountPercent: DEFAULT_PAY_IN_FULL_DISCOUNT_PERCENT,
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

  // Steps of 15, 30 and 60 minutes, and one step either way. Both are settings.
  timeSteps: [...DEFAULT_TIME_STEPS],
  handymanMaxSteps: DEFAULT_MAX_STEPS,
  // The middle of the old revenue-share band, until the pay tiers are built.
  handymanLabourSharePercent: 50,

  vatStandardRateBps: VAT_STANDARD_RATE_BPS,
};

const percent = z.number().min(0).max(100);
const pence = z.number().int().min(0);
const minutes = z.number().int().min(0).max(600);
const timeSteps = z
  .array(
    z.strictObject({
      belowMinutes: z.number().int().positive().nullable(),
      stepMinutes: z.number().int().min(1).max(240),
    }),
  )
  .min(1)
  .max(8)
  .refine(
    (bands) => {
      if (bands.at(-1)?.belowMinutes !== null) return false;
      let previous = 0;
      for (const band of bands.slice(0, -1)) {
        if (band.belowMinutes == null || band.belowMinutes <= previous) return false;
        previous = band.belowMinutes;
      }
      return true;
    },
    { message: 'time steps need rising bands and a final open band' },
  );

const SETTING_SCHEMAS: { [K in keyof PricingSettings]: z.ZodType<PricingSettings[K]> } = {
  materialsMarginPercent: z.number().min(0).max(200),
  depositPercent: percent,
  payInFullDiscountPercent: z.number().min(0).max(20),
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
  timeSteps,
  handymanMaxSteps: z.number().int().min(0).max(4),
  handymanLabourSharePercent: z.number().int().min(0).max(100),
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

export class PricingSettingError extends Error {
  constructor(
    readonly key: string,
    reason: string,
  ) {
    super(`${key}: ${reason}`);
    this.name = 'PricingSettingError';
  }
}

/** Set one pricing setting, held to its shape. Setting it to what it already is records nothing. */
export async function setPricingSetting<K extends keyof PricingSettings>(
  scope: BusinessScope,
  name: K,
  value: PricingSettings[K],
  by: Actor,
  reason?: string | null,
  cosignedBy?: Actor | null,
): Promise<{ changed: boolean }> {
  const key = pricingSettingKey(name);
  const parsed = SETTING_SCHEMAS[name].safeParse(value);
  if (!parsed.success)
    throw new PricingSettingError(key, parsed.error.issues.map((i) => i.message).join('; '));
  const { changed } = await writeSetting(scope, { key, value: parsed.data, by, reason, cosignedBy });
  return { changed };
}
