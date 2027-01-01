/**
 * The quote agent's settings (WP5), typed rows in `settings` under `quoting.<name>`:
 *
 *   quoting.flex_tiers   the date tiers, discounts and premium; the repository's `flex-tiers.json` when unset
 *   quoting.rate_card    the rate card a handyman with none of his own is paid at: its labour
 *                        figures; the materials markup is `pricing.materials_margin_percent`
 *   quoting.pay_tiers    the pay tiers a handyman is paid by when neither he nor the business has an
 *                        hourly card: a share of the labour price by trade tier, an hourly floor and a
 *                        visit minimum. `DEFAULT_PAY_TIERS`, the old app's EVE pay, when unset
 *   quoting.drafter      who drafts a scoped job's quote: `quote_agent` (WP5, priced by the rules
 *                        below, no model in the price), or `engine` (the estimator and pricing engine).
 *                        The quote agent is the default (call C4a, 22 Oct 2026)
 *   quoting.price_card   Handy's own price card: what the customer pays, per category, with the
 *                        per-area hook (call C5a). `DEFAULT_PRICE_CARD` when unset. Its materials
 *                        markup is the business's one markup, `pricing.materials_margin_percent`
 *   quoting.price_factors  which of the price factors a quote agent draft is priced with, and at what
 *                        figures (`priceWithFactors` in @handy-os/domain). A row names only the rules
 *                        it changes; the rest keep `DEFAULT_PRICE_FACTORS`, the launch set
 *   quoting.emergency_rate  the published emergency attendance rate Ben's emergency quote is priced at
 *                        (call C3a): labour by the hour and the least an emergency is charged.
 *                        no default; emergency quoting requires a configured rate
 *   quoting.service_options  the priced service options any customer may add, and the one price of
 *                        each. `DEFAULT_SERVICE_OPTIONS` when unset
 *   quoting.reviews      the business's Google rating and reviews for the quote page, as copied from
 *                        Google. No default: the page hides them while unset
 *   quoting.price_band_percent  customer picks: how far either side of Handy's price a handyman's own
 *                        price may sit, and so the guide range an unclear job shows. 10 when unset
 *   quoting.fast_track  fast-track: off or on, and the premium in basis points on
 *                        Handy's instant price. Off with 1000 when unset
 *   quoting.measuring_agent  the measuring agent (`measuring-agent.ts`): its mode, locked tests, the split of
 *                        links it set for each running page test and its last weekly report
 *   quoting.customer_price  prices that follow the customer (`customer-price.ts`): off, the centre of each
 *                        customer cell's factor on labour, its reach and the agent's last report
 *   quoting.evening_fee_pence  what an evening visit costs a customer over a daytime one, all of it paid to
 *                        the handyman. Frozen on each version when it is written. £65 when unset
 *   quoting.evening_priority_fee_pence  what an evening visit costs over a daytime one when it is booked as
 *                        Priority, on top of Priority's premium. Frozen on each version. £120 when unset
 *   quoting.work_gallery the quote page's gallery of example work (`work_example` documents), in
 *                        order, with captions. Empty when unset
 *   quoting.team         the people the price card shows (`team_photo` documents), in order, each a
 *                        first name and a short role. Empty when unset: the card hides the strip
 *   quoting.videos       the quote page's Wistia videos, shown click to play. Empty when unset
 *   quoting.send_wait    how long a quote Handy priced and approved itself waits before its link goes:
 *                        from `minMinutes` to `maxMinutes` after the approval, drawn once for each
 *                        version (`quoteSendWaitEnds` in deliver-quote.ts). 3 to 8 when unset; 0 to 0
 *                        sends at once
 *   quoting.second_follow_up.enabled  whether the second quote follow-up ("your quote's still there")
 *                        may go. It reads as marketing (HAO-1956), so it is off when unset. The first
 *                        follow-up shares its sender but not this switch
 *
 * A row that does not hold a valid value is ignored. Settings with defaults fall back to them;
 * an absent or invalid emergency rate leaves emergency quoting unavailable.
 */
import {
  BusinessReviews,
  FAST_TRACK_MODES,
  FLEX_TIERS,
  HeroImage,
  JOB_CATEGORIES,
  QuoteVideos,
  Team,
  SERVICE_OPTIONS,
  WorkGallery,
  type Actor,
  MeasuringAgentConfig,
  DEFAULT_MEASURING_AGENT,
  DEFAULT_WEBSITE_TESTS,
  WebsiteTestsConfig,
  CustomerPriceConfig,
  DEFAULT_CUSTOMER_PRICE,
  QuoteCheckoutSettings,
} from '@handy-os/contracts';
import { readSettingHistory, schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { DEFAULT_PRICING_SETTINGS, loadPricingSettings } from './settings';
import {
  DEFAULT_PAY_TIERS,
  DEFAULT_PRICE_FACTORS,
  JOB_ACCOUNT_TYPES,
  PAY_SHARE_BASES,
  PAY_TIERS,
  type PayTiersConfig,
  PRICE_FACTOR_NAMES,
  type FlexConfig,
  type PriceCard,
  COMMERCIAL_FACTORS,
  DEFAULT_COMMERCIAL_POLICY,
  type PriceFactorInputs,
  type PriceFactorsConfig,
  type RateCard,
  FAST_TRACK_MAX_PREMIUM_BPS,
} from '@handy-os/domain';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import flexTiersFile from '../flex-tiers.json' with { type: 'json' };

const { settings } = schema;

const FlexTierRuleSchema = z.strictObject({
  tier: z.enum(FLEX_TIERS),
  label: z.string().min(1),
  summary: z.string().min(1),
  discountBps: z.number().int().min(0).max(5_000),
  windowDays: z.number().int().min(1).max(60),
  horizonDays: z.number().int().min(1).max(60),
  chooser: z.enum(['exact_date', 'up_to_dates', 'business_picks']),
  maxDates: z.number().int().min(1).max(7),
  confirmNoticeHours: z.number().int().min(0).max(168),
  popular: z.boolean(),
  /** Neutral Priority premium; commercial overrides are applied by flexConfigForPricing. */
  premium: z
    .strictObject({
      labourBps: z.number().int().min(0).max(5_000),
      minPence: z.number().int().min(0),
      maxPence: z.number().int().min(0),
    })
    .refine((p) => p.minPence <= p.maxPence, { message: "the premium's least is under its most" })
    .optional(),
  /** Neutral Pick a Day route bands; commercial overrides are applied by flexConfigForPricing. */
  routeBands: z
    .strictObject({
      nearbyMaxAddedMinutes: z.number().int().min(0).max(60),
      nearbyPence: z.number().int().min(0).max(10_000),
      workedPence: z.number().int().min(0).max(10_000),
      newDayPence: z.number().int().min(0).max(10_000),
      farRoundTripMinutes: z.number().int().min(0).max(240),
      farNewDayPence: z.number().int().min(0).max(10_000),
      weekendPence: z.number().int().min(0).max(10_000).optional(),
      eveningPence: z.number().int().min(0).max(10_000).optional(),
    })
    .optional(),
});

export const FlexConfigSchema = z
  .object({
    note: z.string().optional(),
    roundToWholePounds: z.boolean(),
    tiers: z.array(FlexTierRuleSchema).min(1),
  })
  .refine((c) => new Set(c.tiers.map((t) => t.tier)).size === c.tiers.length, {
    message: 'each tier appears once',
  })
  .refine((c) => c.tiers.some((t) => t.tier === 'pick_a_day' && t.discountBps === 0 && !t.premium), {
    message: 'Pick a Day is offered, at full price (PRD requirement 21)',
  })
  .refine(
    (c) =>
      c.tiers.every((t) =>
        t.tier === 'priority'
          ? t.premium !== undefined && t.discountBps === 0 && t.chooser === 'exact_date'
          : t.premium === undefined,
      ),
    { message: 'only Priority carries a premium: on labour, with no discount, on a day the customer picks' },
  )
  .refine((c) => c.tiers.every((t) => t.tier === 'pick_a_day' || t.routeBands === undefined), {
    message: 'only Pick a Day carries route bands: the customer picks the day',
  })
  .transform(({ note: _note, ...config }): FlexConfig => config);

/** The tiers as the repository holds them. Parsed at load, so a bad file fails the tests, not a customer. */
export const DEFAULT_FLEX_CONFIG: FlexConfig = FlexConfigSchema.parse(flexTiersFile);

export const RateCardSchema = z.strictObject({
  hourlyPence: z.number().int().positive(),
  minimumChargePence: z.number().int().min(0),
  materialsMarkupBps: z.number().int().min(0).max(20_000),
});

/**
 * The business's hourly rate card, for a business that chooses to pay by the hour: £25 an hour
 * (£200 for an eight-hour day). It is not the default pay. With no `quoting.rate_card` stored and no
 * card of the handyman's own, he is paid by `quoting.pay_tiers` (EVE's tiers,
 * docs/eve-pricing-research.md); this card pays only when those tiers are switched off. Its
 * materials markup is the business's one markup, `pricing.materials_margin_percent` (the captain's
 * one flat 27% on the cost ex VAT, 22 Oct 2026), filled in when the card is read.
 */
export const DEFAULT_RATE_CARD: RateCard = {
  hourlyPence: 2500,
  minimumChargePence: 6000,
  materialsMarkupBps: DEFAULT_PRICING_SETTINGS.materialsMarginPercent * 100,
};

/**
 * A stored business card names its labour figures only. A row written before the markup became one
 * setting may still carry its own; it is read past, and the setter refuses a new one.
 */
const legacyMarkup = { materialsMarkupBps: z.number().int().min(0).max(10_000).optional() };
const RateCardSettingSchema = RateCardSchema.extend(legacyMarkup);

const PayTierRuleSchema = z.strictObject({
  shareBps: z.number().int().min(0).max(10_000),
  floorHourlyPence: z.number().int().min(0),
  visitMinimumPence: z.number().int().min(0),
});

/**
 * The pay tiers (the old app's EVE pay model): each line pays the larger of its tier's share of the
 * labour price and its tier's hourly floor, and the job at least the visit minimum of its highest
 * tier (`tierPay` in @handy-os/domain). Versioned: bump `version` with a change; a quote keeps the
 * tiers it was priced with.
 */
export const PayTiersSchema: z.ZodType<PayTiersConfig> = z.strictObject({
  enabled: z.boolean(),
  version: z.number().int().positive(),
  shareOf: z.enum(PAY_SHARE_BASES),
  tiers: z.strictObject({
    specialist: PayTierRuleSchema,
    skilled: PayTierRuleSchema,
    general: PayTierRuleSchema,
    outdoor: PayTierRuleSchema,
  }),
  categoryTier: z.partialRecord(z.enum(JOB_CATEGORIES), z.enum(PAY_TIERS)),
  fallbackTier: z.enum(PAY_TIERS),
});

/**
 * The welcome gift's rules (the old app's welcome offer): one small job done free on the same
 * visit, subject to the configured customer-history rule, on a quote that comes to at least
 * `minQuotePence`. The pool is the business's fixed-price services of `maxMinutes` or less, in a
 * category the quote does not already have when `excludeQuotedCategories` is enabled.
 * The handyman is paid `handymanPayBps` of his normal rate for the work, funded by the business;
 * the customer pays nothing for it.
 */
export const WelcomeGiftConfigSchema = z.strictObject({
  enabled: z.boolean(),
  firstTimeOnly: z.boolean(),
  excludeQuotedCategories: z.boolean().default(true),
  minQuotePence: z.number().int().min(0),
  maxMinutes: z.number().int().min(1).max(480),
  handymanPayBps: z.number().int().min(0).max(10_000),
});
export type WelcomeGiftConfig = z.infer<typeof WelcomeGiftConfigSchema>;

/** The old app's rules, the default until the business sets its own. */
export const DEFAULT_WELCOME_GIFT: WelcomeGiftConfig = {
  enabled: true,
  firstTimeOnly: true,
  excludeQuotedCategories: true,
  minQuotePence: 20_000,
  maxMinutes: 45,
  handymanPayBps: 10_000,
};

const DEFAULT_CHECKOUT: QuoteCheckoutSettings = {
  readyToPay: true,
  extrasOffered: 'one_then_after',
  dayPreset: 'soonest_cheaper',
  priorityRow: true,
  ways: 'three_ways',
};

/**
 * How the customer's quote page is set out (docs/handover/quote-express): which A/B tests are
 * running, the ready-to-pay sheet, and whether the wallet sheet offers the visit day. Nothing in it
 * is a price.
 *
 * `experiments` names each test of `QUOTE_PAGE_EXPERIMENTS` that is running: a running test splits
 * quote links over its variants by a stable hash of the link, evenly until the measuring agent
 * (`quoting.measuring_agent`) sets a split for the link's group, and a link already opened keeps its
 * variant; one that is not running shows every link its baseline. `walletVisitDays` offers the visit day as the wallet's delivery options, which
 * makes the wallet ask for a delivery address too; it stays off until that has been tried on a phone.
 */
export const QuotePageConfigSchema = z.strictObject({
  walletVisitDays: z.boolean().default(false),
  checkout: QuoteCheckoutSettings.default(DEFAULT_CHECKOUT),
  experiments: z
    .strictObject({
      page: z.boolean().default(false),
      defaultDay: z.boolean().default(false),
      barTheme: z.boolean().default(false),
      giftCard: z.boolean().default(false),
    })
    .default({ page: false, defaultDay: false, barTheme: false, giftCard: false }),
});
export type QuotePageConfig = z.infer<typeof QuotePageConfigSchema>;

/** The baseline for every link, and no visit day in the wallet: what a business has until it sets its own. */
export const DEFAULT_QUOTE_PAGE: QuotePageConfig = {
  walletVisitDays: false,
  checkout: DEFAULT_CHECKOUT,
  experiments: { page: false, defaultDay: false, barTheme: false, giftCard: false },
};

const percent = z.number().min(-100).max(100);
const pence = z.number().int().min(0);
const version = z.number().int().positive();
const bps = z.number().int().min(0).max(10_000);

const ServiceOptionRuleSchema = z.strictObject({
  enabled: z.boolean(),
  label: z.string().trim().min(1).max(60),
  summary: z.string().trim().min(1).max(200),
  fixedPence: pence,
  percentBps: bps,
  /** The handyman's time it takes, booked with the work and paid at his own card's rate. */
  minutes: z.number().int().min(0).max(240),
});

/**
 * The priced service options any customer may add to the quote (the pricing-strategy calls of
 * 22 Oct 2026): one price for each, the same for everyone, shown before booking. A row names only
 * the options it changes; the rest keep `DEFAULT_SERVICE_OPTIONS`. An option switched off is not
 * offered.
 */
export const ServiceOptionsConfigSchema = z.partialRecord(z.enum(SERVICE_OPTIONS), ServiceOptionRuleSchema);
export type ServiceOptionRuleConfig = z.infer<typeof ServiceOptionRuleSchema>;
export type ServiceOptionsConfig = Record<(typeof SERVICE_OPTIONS)[number], ServiceOptionRuleConfig>;

/** Launch defaults; source-price provenance and draft status: docs/pricing-provenance.md. */
export const DEFAULT_SERVICE_OPTIONS: ServiceOptionsConfig = {
  photo_report: {
    enabled: true,
    label: 'Photo report',
    summary: 'Before and after photos of the work, sent to you with a short written report.',
    fixedPence: 1_500,
    percentBps: 0,
    minutes: 15,
  },
  tenant_liaison: {
    enabled: true,
    label: 'Your tenant picks the day',
    summary:
      'We text your tenant a link with no price on it. They can move your visit to any weekday within three days, and are told the day and when we arrive.',
    fixedPence: 2_500,
    percentBps: 0,
    minutes: 15,
  },
  arrival_window: {
    enabled: true,
    label: 'Guaranteed 2-hour arrival window',
    summary: 'We arrive within a two-hour window we agree with you for the day.',
    fixedPence: 1_500,
    percentBps: 0,
    minutes: 0,
  },
  key_collection: {
    enabled: true,
    label: 'Key collection',
    summary: 'We collect the keys from you or your agent before the visit and return them after.',
    fixedPence: 2_500,
    percentBps: 0,
    minutes: 30,
  },
  alarm_check: {
    enabled: true,
    label: 'Smoke and CO alarm check',
    summary: 'We test every smoke and carbon monoxide alarm and send you a photo of each.',
    fixedPence: 1_500,
    percentBps: 0,
    minutes: 15,
  },
};

const factorFlags = z.strictObject({
  bundle: z.boolean(),
  portfolio: z.boolean(),
  demand: z.boolean(),
  date_product: z.boolean(),
});
const factorScales = z.strictObject({ bundle: bps, portfolio: bps, demand: bps, date_product: bps });
export const CommercialPolicySchema = z.strictObject({
  enabled: z.boolean(),
  version: z.literal(1),
  startedAt: z.iso.datetime().nullable(),
  promotedAt: z.iso.datetime().nullable(),
  stretchAfterDays: z.number().int().min(14).max(28),
  minTreatmentViews: z.number().int().min(100),
  minControlViews: z.number().int().min(20),
  observationDays: z.number().int().min(7).max(28),
  holdoutBps: z.number().int().min(100).max(2000),
  assignmentSalt: z.string().regex(/^[a-z0-9_-]{1,80}$/),
  factors: factorFlags,
  scalesBps: factorScales,
  measuredSince: z.partialRecord(z.enum(COMMERCIAL_FACTORS), z.iso.datetime()),
  priorityBps: z.number().int().min(2500).max(3000),
  weekendPence: z.number().int().min(0).max(10_000),
  eveningPence: z.number().int().min(0).max(10_000),
});
const AcceptanceSampleSchema = z
  .strictObject({ viewed: pence, paid: pence })
  .refine((s) => s.paid <= s.viewed);
export const CommercialSnapshotSchema = z.strictObject({
  version: z.literal(1),
  profile: z.enum(['initial', 'stretch']),
  cohort: z.enum(['standard', 'treatment']),
  capturedAt: z.iso.datetime(),
  projection: z.strictObject({
    bundle: z
      .strictObject({
        evidenceId: z.uuid(),
        lineKeys: z.array(z.string().min(1).max(80)).min(2),
        visitCount: z.literal(1),
      })
      .nullable(),
    portfolio: z.strictObject({ evidenceId: z.uuid() }).nullable(),
  }),
  demand: z
    .strictObject({
      utilisationBps: bps.nullable(),
      availableMinutes: pence,
      bookedMinutes: pence,
      offeredDays: pence,
      quality: z.enum(['confirmed', 'unknown']),
      from: z.iso.date(),
      days: z.number().int().min(1).max(92),
      measuredAt: z.iso.datetime(),
    })
    .nullable(),
  comparison: z.strictObject({
    treatment: AcceptanceSampleSchema,
    control: AcceptanceSampleSchema,
    maturedDays: pence,
  }),
  envelopeScaleBps: bps.optional(),
  neutralDateConfig: FlexConfigSchema.optional(),
  serviceOptions: z
    .array(
      z.strictObject({
        option: z.enum(SERVICE_OPTIONS),
        label: z.string(),
        summary: z.string(),
        fixedPence: pence,
        percentBps: bps,
        minutes: pence,
      }),
    )
    .max(SERVICE_OPTIONS.length)
    .optional(),
  fallbackReason: z.enum(['combined_envelope', 'either_or']).optional(),
});

/** Each rule's own figures; `enabled` and `version` on every one. Unknown keys are refused. */
const FACTOR_SCHEMAS = {
  commercial: CommercialPolicySchema,
  category_floor: z.strictObject({ enabled: z.boolean(), version }),
  minimum_margin: z.strictObject({ enabled: z.boolean(), version, pencePerHour: pence }),
  job_context: z.strictObject({
    enabled: z.boolean(),
    version,
    rules: z
      .array(
        z.strictObject({
          percent,
          accountTypes: z.array(z.enum(JOB_ACCOUNT_TYPES)).optional(),
          underContract: z.boolean().optional(),
        }),
      )
      .max(20),
    maxPercent: z.number().min(0).max(50),
  }),
  structural_costs: z.strictObject({
    enabled: z.boolean(),
    version,
    attendanceFeePence: pence,
    materialCollectionFeePence: pence,
    travelBands: z.array(z.strictObject({ maxMiles: z.number().positive(), feePence: pence })).max(20),
  }),
  time_block: z.strictObject({
    enabled: z.boolean(),
    version,
    blocks: z
      .array(
        z.strictObject({
          minMinutes: z.number().int().min(1).max(10_000),
          percent: z.number().min(0).max(50),
        }),
      )
      .max(10),
    maxPercent: z.number().min(0).max(50),
  }),
  returning_cap: z.strictObject({
    enabled: z.boolean(),
    version,
    percentAbovePrevious: z.number().min(0).max(100),
  }),
  whole_pounds: z.strictObject({ enabled: z.boolean(), version }),
  tier_capacity: z.strictObject({
    enabled: z.boolean(),
    version,
    lowUtilisationBps: bps,
    highUtilisationBps: bps,
    // Pick a Day is never bounded: it is the full price, and the hook never raises a price.
    bounds: z
      .array(z.strictObject({ tier: z.enum(['flex', 'relax']), minDiscountBps: bps, maxDiscountBps: bps }))
      .max(2),
  }),
} as const satisfies Record<(typeof PRICE_FACTOR_NAMES)[number], z.ZodObject>;

/** The whole configuration, as a version records it. */
export const PriceFactorsConfigSchema = z
  .strictObject({ ...FACTOR_SCHEMAS, commercial: CommercialPolicySchema.default(DEFAULT_COMMERCIAL_POLICY) })
  .refine((c) => !c.commercial.enabled || (!c.job_context.enabled && !c.returning_cap.enabled), {
    message: 'commercial pricing uses confirmed facts; legacy account and spend hooks must be off',
  })
  .refine((c) => c.tier_capacity.lowUtilisationBps <= c.tier_capacity.highUtilisationBps, {
    message: 'the tier capacity low mark is under its high mark',
  })
  .refine((c) => c.tier_capacity.bounds.every((b) => b.minDiscountBps <= b.maxDiscountBps), {
    message: "a tier's least discount is under its most",
  }) as unknown as z.ZodType<PriceFactorsConfig>;

const partialOf = (schema: z.ZodObject): z.ZodType => schema.partial();

/**
 * A business's row: any of the rules, each given whole or as the fields it changes, laid over the
 * defaults. A rule not on the closed list is refused, so nothing else can price a quote.
 */
export const PriceFactorsSettingSchema = z
  .strictObject(
    Object.fromEntries(
      PRICE_FACTOR_NAMES.map((name) => [name, partialOf(FACTOR_SCHEMAS[name]).optional()]),
    ) as {
      [K in keyof typeof FACTOR_SCHEMAS]: z.ZodOptional<z.ZodType<Record<string, unknown>>>;
    },
  )
  .transform((row, ctx): PriceFactorsConfig => {
    const merged = Object.fromEntries(
      PRICE_FACTOR_NAMES.map((name) => [name, { ...DEFAULT_PRICE_FACTORS[name], ...(row[name] ?? {}) }]),
    );
    const parsed = PriceFactorsConfigSchema.safeParse(merged);
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
      return z.NEVER;
    }
    return parsed.data;
  });

/** The inputs a version records for its rules, so an edit prices under the same conditions. */
export const PriceFactorInputsSchema: z.ZodType<PriceFactorInputs> = z.strictObject({
  commercial: CommercialSnapshotSchema.optional(),
  customerPrice: z
    .strictObject({
      cell: z.string().min(1).max(80),
      bps: z.number().int(),
      reachBps: z.number().int().min(0),
    })
    .optional(),
  area: z.string().min(1).max(40).nullable(),
  visitCount: z.number().int().min(1).max(20),
  travelDistanceMiles: z.number().min(0).nullable(),
  materialCollection: z.boolean(),
  returning: z
    .strictObject({ previousJobCount: z.number().int().min(0), previousAvgPricePence: pence })
    .nullable(),
  diary: z.strictObject({ utilisationBps: bps.nullable() }).nullable(),
  jobContext: z
    .strictObject({ accountType: z.enum(JOB_ACCOUNT_TYPES).nullable(), underContract: z.boolean() })
    .nullable(),
});

/**
 * Handy's price card (call C5a, 22 Oct 2026): what the customer pays, the same whoever does the work.
 * The handyman's own rate card sets his pay and nothing else. Versioned: bump `version` with a change,
 * and a quote keeps the version it was priced at.
 */
const PriceCardObject = z.strictObject({
  version,
  hourlyPence: z.number().int().positive(),
  minimumChargePence: pence,
  materialsMarkupBps: z.number().int().min(0).max(20_000),
  categoryHourlyPence: z.partialRecord(z.enum(JOB_CATEGORIES), z.number().int().positive()),
  categoryMinimumPence: z.partialRecord(z.enum(JOB_CATEGORIES), pence),
  areas: z.strictObject({
    enabled: z.boolean(),
    rules: z
      .array(
        z.strictObject({
          area: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
          postcodePrefixes: z
            .array(z.string().regex(/^[A-Za-z]{1,2}[0-9][0-9A-Za-z]?\s?[0-9]?$/))
            .min(1)
            .max(100),
          hourlyPercent: z.number().min(-50).max(100),
        }),
      )
      .max(50),
  }),
});
export const PriceCardSchema: z.ZodType<PriceCard> = PriceCardObject;
const PriceCardSettingSchema = PriceCardObject.extend(legacyMarkup);

/**
 * Handy's default price card: the old app's EVE hourly rates, figure for figure, and a £95 minimum
 * charge (docs/eve-pricing-research.md). Each category's hourly rate is its market reference
 * (`CATEGORY_RATES`) plus £32 of differentiator value, the least EVE put on a target segment, and
 * never under EVE's £60 an hour floor. The minimum departs from EVE on the founder's decision of
 * 14 Nov 2026: every category is charged at least £95, and a category whose EVE minimum is higher
 * keeps it (bathroom fitting £150, kitchen fitting £200). A TV mount is charged at least £120, the
 * founder's decision of November 2026. EVE's own minimums of £55 to £80 could not carry EVE's visit
 * pay. Minor plumbing and minor electrical are charged at least £102, the least
 * that carries a specialist's £60 visit in every VAT position of Handy's with the handyman not VAT
 * registered, as an unprofiled handyman is assumed to be; their hourly rates stay EVE's, because
 * no higher rate helps (the same day's decisions, and the doc's finding). The customer pays these figures with the VAT inside them. Where the card
 * and EVE's pay still fall short of the final contribution floor is recorded, case by case, by
 * `default-pricing.test.ts`, and a quote that falls short stays held. The captain's one flat 27%
 * markup on materials (22 Oct 2026), the area hook off. The card-wide figures cover a category the
 * card does not name: the £35 general reference plus £32, and the £95 minimum. A business sets its
 * own with the quoting.price_card setting.
 */
export const DEFAULT_PRICE_CARD: PriceCard = {
  version: 4,
  hourlyPence: 6700,
  minimumChargePence: 9500,
  materialsMarkupBps: DEFAULT_PRICING_SETTINGS.materialsMarginPercent * 100,
  categoryHourlyPence: {
    general_fixing: 6200,
    flat_pack: 6000,
    tv_mounting: 6700,
    carpentry: 7200,
    curtain_blinds: 6200,
    door_fitting: 6700,
    plumbing_minor: 7700,
    electrical_minor: 8200,
    painting: 6200,
    tiling: 7200,
    waste_removal: 6000,
    plastering: 7200,
    lock_change: 8200,
    guttering: 6700,
    pressure_washing: 6200,
    shelving: 6200,
    silicone_sealant: 6000,
    fencing: 6700,
    flooring: 6200,
    furniture_repair: 6200,
    garden_maintenance: 6000,
    bathroom_fitting: 8200,
    kitchen_fitting: 8200,
    windows: 6700,
    appliances: 6700,
    paving_decking: 6700,
    garden_buildings: 6700,
    other: 6700,
  },
  categoryMinimumPence: {
    general_fixing: 9500,
    flat_pack: 9500,
    tv_mounting: 12000,
    carpentry: 9500,
    curtain_blinds: 9500,
    door_fitting: 9500,
    plumbing_minor: 10200,
    electrical_minor: 10200,
    painting: 9500,
    tiling: 9500,
    waste_removal: 9500,
    plastering: 9500,
    lock_change: 9500,
    guttering: 9500,
    pressure_washing: 9500,
    shelving: 9500,
    silicone_sealant: 9500,
    fencing: 9500,
    flooring: 9500,
    furniture_repair: 9500,
    garden_maintenance: 9500,
    bathroom_fitting: 15000,
    kitchen_fitting: 20000,
    windows: 9500,
    appliances: 9500,
    paving_decking: 9500,
    garden_buildings: 9500,
    other: 9500,
  },
  areas: { enabled: false, rules: [] },
};

/**
 * The published emergency attendance rate (call C3a, 22 Oct 2026): a genuine emergency (ruling 256)
 * goes to Ben's bridged call, and he prices it at this rate, the same for everyone, never at a
 * multiplier he chooses on the spot. Versioned: bump `version` with a change.
 */
export const EmergencyRateSchema = z.strictObject({
  version,
  hourlyPence: z.number().int().positive(),
  minimumChargePence: pence,
});
export type EmergencyRateSetting = z.infer<typeof EmergencyRateSchema>;

/**
 * Fast-track (the founder's decision of 22 Nov 2026): `off` sells no instant job fast-track, `on`
 * sells every instant job first sold at once while it is on fast-track, at `premiumBps` of Handy's
 * base price on top. A job's premium is fixed when it is first sold at once, so changing this moves
 * only jobs judged after it.
 */
export const FastTrackConfigSchema = z.strictObject({
  mode: z.enum(FAST_TRACK_MODES),
  premiumBps: z.number().int().min(0).max(FAST_TRACK_MAX_PREMIUM_BPS),
});
export type FastTrackConfig = z.infer<typeof FastTrackConfigSchema>;
/** Off, with a 10% premium ready for when it runs. */
export const DEFAULT_FAST_TRACK_CONFIG: Readonly<FastTrackConfig> = { mode: 'off', premiumBps: 1000 };

export const QuoteSendWaitSchema = z
  .object({ minMinutes: z.number().int().min(0).max(60), maxMinutes: z.number().int().min(0).max(60) })
  .strict()
  .refine((wait) => wait.minMinutes <= wait.maxMinutes, 'minMinutes must not be more than maxMinutes');
export type QuoteSendWait = z.infer<typeof QuoteSendWaitSchema>;
/** The captain, 1 Jan 2027: a quote that went the moment it was priced read as a machine's. */
export const DEFAULT_QUOTE_SEND_WAIT: Readonly<QuoteSendWait> = { minMinutes: 3, maxMinutes: 8 };

export const QUOTE_DRAFTERS = ['engine', 'quote_agent'] as const;
export type QuoteDrafter = (typeof QUOTE_DRAFTERS)[number];

const QUOTING_SETTINGS = {
  'quoting.flex_tiers': FlexConfigSchema,
  'quoting.rate_card': RateCardSettingSchema,
  'quoting.pay_tiers': PayTiersSchema,
  'quoting.drafter': z.enum(QUOTE_DRAFTERS),
  'quoting.welcome_gift': WelcomeGiftConfigSchema,
  'quoting.quote_page': QuotePageConfigSchema,
  'quoting.measuring_agent': MeasuringAgentConfig,
  'quoting.website_tests': WebsiteTestsConfig,
  'quoting.customer_price': CustomerPriceConfig,
  // `false` once the business clears them: a setting always holds a value.
  'quoting.reviews': z.union([BusinessReviews, z.literal(false)]),
  'quoting.work_gallery': WorkGallery,
  'quoting.hero_image': HeroImage,
  'quoting.team': Team,
  'quoting.videos': QuoteVideos,
  'quoting.price_factors': PriceFactorsSettingSchema,
  'quoting.price_card': PriceCardSettingSchema,
  'quoting.emergency_rate': EmergencyRateSchema,
  'quoting.service_options': ServiceOptionsConfigSchema,
  // Customer picks: how far either side of Handy's price the guide range on an unclear job runs.
  // Whole percent.
  'quoting.price_band_percent': z.number().int().min(0).max(50),
  // Fast-track (22 Nov 2026): Handy's instant price sold with a premium for booking now.
  'quoting.fast_track': FastTrackConfigSchema,
  // An evening visit's own charge, in pence, paid on to the handyman net of VAT.
  'quoting.evening_fee_pence': z.number().int().min(0).max(10_000),
  // The same for an evening booked as Priority, the late-night rush.
  'quoting.evening_priority_fee_pence': z.number().int().min(0).max(20_000),
  'quoting.send_wait': QuoteSendWaitSchema,
  'quoting.second_follow_up.enabled': z.boolean(),
} as const;
export type QuotingSettingKey = keyof typeof QUOTING_SETTINGS;
export const QUOTING_SETTING_KEYS = Object.keys(QUOTING_SETTINGS) as QuotingSettingKey[];
type Value<K extends QuotingSettingKey> = z.input<(typeof QUOTING_SETTINGS)[K]>;

async function stored(scope: BusinessScope, key: QuotingSettingKey) {
  const [row] = await scope.tx
    .select({ id: settings.id, value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, key)));
  return row ?? null;
}

async function read<K extends QuotingSettingKey>(scope: BusinessScope, key: K) {
  const row = await stored(scope, key);
  if (!row) return null;
  const parsed = QUOTING_SETTINGS[key].safeParse(row.value);
  return parsed.success ? (parsed.data as z.output<(typeof QUOTING_SETTINGS)[K]>) : null;
}

export const loadFlexConfig = async (scope: BusinessScope): Promise<FlexConfig> =>
  (await read(scope, 'quoting.flex_tiers')) ?? DEFAULT_FLEX_CONFIG;

/** The business's one materials markup, in basis points: `pricing.materials_margin_percent`. */
const businessMarkupBps = async (scope: BusinessScope): Promise<number> =>
  Math.round((await loadPricingSettings(scope)).settings.materialsMarginPercent * 100);

export const loadDefaultRateCard = async (scope: BusinessScope): Promise<RateCard> => ({
  ...((await read(scope, 'quoting.rate_card')) ?? DEFAULT_RATE_CARD),
  materialsMarkupBps: await businessMarkupBps(scope),
});

/** The hourly card the business has stored for itself; null when it has stored none. */
export const loadStoredRateCard = async (scope: BusinessScope): Promise<RateCard | null> => {
  const stored = await read(scope, 'quoting.rate_card');
  return stored ? { ...stored, materialsMarkupBps: await businessMarkupBps(scope) } : null;
};

export const loadPayTiers = async (scope: BusinessScope): Promise<PayTiersConfig> =>
  (await read(scope, 'quoting.pay_tiers')) ?? DEFAULT_PAY_TIERS;

export const loadWelcomeGiftConfig = async (scope: BusinessScope): Promise<WelcomeGiftConfig> =>
  (await read(scope, 'quoting.welcome_gift')) ?? DEFAULT_WELCOME_GIFT;

export const loadQuotePageConfig = async (scope: BusinessScope): Promise<QuotePageConfig> =>
  (await read(scope, 'quoting.quote_page')) ?? DEFAULT_QUOTE_PAGE;

/** The measuring agent's record: its mode, the tests locked against it, the splits it set and its last report. */
export const loadMeasuringAgentConfig = async (scope: BusinessScope): Promise<MeasuringAgentConfig> =>
  (await read(scope, 'quoting.measuring_agent')) ?? DEFAULT_MEASURING_AGENT;

/** The website page tests: which are running or locked, and the share shown the price-first version. */
export const loadWebsiteTestsConfig = async (scope: BusinessScope): Promise<WebsiteTestsConfig> =>
  (await read(scope, 'quoting.website_tests')) ?? DEFAULT_WEBSITE_TESTS;

/**
 * Takes the lock a change of the page tests holds while it is saved (the founder's settings edit takes the
 * same one by the same key), so an approval that reads the test as off and a start from the who-books screen
 * cannot both succeed in either order: one waits for the other to commit.
 */
export const lockWebsiteTests = (scope: BusinessScope) =>
  scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${scope.businessId}), hashtext(${'founder-setting:website_page_tests'}))`,
  );

/**
 * When the service page test now in force was started: the oldest version of the setting in the unbroken
 * run of versions that have it running or locked, or null while it is off. A later edit of a running test
 * does not restart it.
 */
export const loadServiceTestStartedAt = async (scope: BusinessScope): Promise<Date | null> => {
  let started: Date | null = null;
  for (const version of await readSettingHistory(scope, 'quoting.website_tests')) {
    const parsed = QUOTING_SETTINGS['quoting.website_tests'].safeParse(version.value);
    if (!parsed.success || parsed.data.tests.service.state === 'off') break;
    started = version.changedAt;
  }
  return started;
};

/** The customer price record: off, the centre of each cell's factor, its reach and the agent's last report. */
export const loadCustomerPriceConfig = async (scope: BusinessScope): Promise<CustomerPriceConfig> =>
  (await read(scope, 'quoting.customer_price')) ?? DEFAULT_CUSTOMER_PRICE;

/** The business's Google rating and reviews for the quote page, or null while it has set none. */
export const loadBusinessReviews = async (scope: BusinessScope): Promise<BusinessReviews | null> =>
  (await read(scope, 'quoting.reviews')) || null;

/** The quote page's gallery of example work, in order; empty while the business has added none. */
export const loadWorkGallery = async (scope: BusinessScope): Promise<WorkGallery> =>
  (await read(scope, 'quoting.work_gallery')) ?? { items: [] };

/** The document behind the quote page's greeting, or null while none is set. */
export const loadHeroImage = async (scope: BusinessScope): Promise<string | null> => {
  const hero = await read(scope, 'quoting.hero_image');
  return hero ? hero.documentId : null;
};

/** The people the price card shows, in order; empty while the business has added none. */
export const loadTeam = async (scope: BusinessScope): Promise<Team> =>
  (await read(scope, 'quoting.team')) ?? { members: [] };

/** The quote page's Wistia videos, in order; empty while the business has set none. */
export const loadQuoteVideos = async (scope: BusinessScope): Promise<QuoteVideos> =>
  (await read(scope, 'quoting.videos')) ?? { items: [] };

export const loadPriceFactors = async (scope: BusinessScope): Promise<PriceFactorsConfig> =>
  (await read(scope, 'quoting.price_factors')) ?? DEFAULT_PRICE_FACTORS;

export const loadPriceCard = async (scope: BusinessScope): Promise<PriceCard> => ({
  ...((await read(scope, 'quoting.price_card')) ?? DEFAULT_PRICE_CARD),
  materialsMarkupBps: await businessMarkupBps(scope),
});

export const loadEmergencyRate = async (scope: BusinessScope): Promise<EmergencyRateSetting | null> =>
  read(scope, 'quoting.emergency_rate');
/** The service options, the business's row over the launch prices, option by option. */
export const loadServiceOptionsConfig = async (scope: BusinessScope): Promise<ServiceOptionsConfig> => ({
  ...DEFAULT_SERVICE_OPTIONS,
  ...(await read(scope, 'quoting.service_options')),
});

/** Customer picks: the band either side of Handy's price, in whole percent. 10 when unset. */
export const DEFAULT_PRICE_BAND_PERCENT = 10;
export const loadPriceBandPercent = async (scope: BusinessScope): Promise<number> =>
  (await read(scope, 'quoting.price_band_percent')) ?? DEFAULT_PRICE_BAND_PERCENT;

/** What an evening visit adds to the price. £65 when unset (the captain, 17 Dec 2026); a version freezes it when it is written,
 * so a change reaches new quotes only. */
export const DEFAULT_EVENING_FEE_PENCE = 6500;
export const loadEveningFeePence = async (scope: BusinessScope): Promise<number> =>
  (await read(scope, 'quoting.evening_fee_pence')) ?? DEFAULT_EVENING_FEE_PENCE;

/** What an evening booked as Priority adds, before Priority's own premium: £120 when unset (the captain, 17 Dec 2026). */
export const DEFAULT_EVENING_PRIORITY_FEE_PENCE = 12_000;
export const loadEveningPriorityFeePence = async (scope: BusinessScope): Promise<number> =>
  (await read(scope, 'quoting.evening_priority_fee_pence')) ?? DEFAULT_EVENING_PRIORITY_FEE_PENCE;

export const loadQuoteSendWait = async (scope: BusinessScope): Promise<QuoteSendWait> =>
  (await read(scope, 'quoting.send_wait')) ?? { ...DEFAULT_QUOTE_SEND_WAIT };

/** Fast-track as it stands: `DEFAULT_FAST_TRACK_CONFIG` (off) when unset or invalid. */
export const loadFastTrackConfig = async (scope: BusinessScope): Promise<FastTrackConfig> =>
  (await read(scope, 'quoting.fast_track')) ?? { ...DEFAULT_FAST_TRACK_CONFIG };

/**
 * Whether the second quote follow-up may go: only once the business sets it true. The follow-up job
 * reads it again as the message goes, so switching it off stops one already queued.
 */
export const loadSecondFollowUpEnabled = async (scope: BusinessScope): Promise<boolean> =>
  (await read(scope, 'quoting.second_follow_up.enabled')) === true;

export const loadQuoteDrafter = async (scope: BusinessScope): Promise<QuoteDrafter> =>
  (await read(scope, 'quoting.drafter')) ?? 'quote_agent';

export class QuotingSettingError extends Error {
  constructor(
    readonly key: string,
    reason: string,
  ) {
    super(`${key}: ${reason}`);
    this.name = 'QuotingSettingError';
  }
}

/** Set one of the quote agent's settings. Setting it to what it already is records nothing. */
export async function setQuotingSetting<K extends QuotingSettingKey>(
  scope: BusinessScope,
  key: K,
  value: Value<K>,
  by: Actor,
  reason?: string | null,
): Promise<{ changed: boolean }> {
  if (key === 'quoting.price_factors') {
    await scope.tx
      .select({ id: settings.id })
      .from(settings)
      .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, key)))
      .for('update');
    const prior = (await loadPriceFactors(scope)).commercial;
    if (prior?.startedAt) {
      const requested = value as Record<string, unknown>;
      value = {
        ...requested,
        commercial: { ...prior, ...((requested.commercial as object) ?? {}) },
      } as Value<K>;
    }
  }
  const parsed = QUOTING_SETTINGS[key].safeParse(value);
  if (!parsed.success)
    throw new QuotingSettingError(key, parsed.error.issues.map((i) => i.message).join('; '));
  if (
    (key === 'quoting.rate_card' || key === 'quoting.price_card') &&
    'materialsMarkupBps' in (value as object)
  )
    throw new QuotingSettingError(
      key,
      "the materials markup is the business's one markup: set pricing.materials_margin_percent",
    );
  if (key === 'quoting.price_factors') {
    const prior = (await loadPriceFactors(scope)).commercial;
    const next = (parsed.data as PriceFactorsConfig).commercial;
    if (next?.promotedAt !== (prior?.promotedAt ?? null) && by !== 'system:commercial-monitor')
      throw new QuotingSettingError(key, 'stretch promotion is decided by the acceptance monitor');
    if (next?.enabled && !next.startedAt)
      throw new QuotingSettingError(key, 'commercial launch needs an explicit startedAt');
    if (
      prior?.startedAt &&
      next &&
      (prior.assignmentSalt !== next.assignmentSalt ||
        prior.holdoutBps !== next.holdoutBps ||
        prior.startedAt !== next.startedAt ||
        prior.observationDays !== next.observationDays)
    )
      throw new QuotingSettingError(
        key,
        'an exposed experiment keeps its assignment, launch date and acceptance denominator',
      );
  }
  // The row keeps what was asked for, so the file's note and the tier order survive a round trip.
  const { changed } = await writeSetting(scope, { key, value, by, reason });
  return { changed };
}
