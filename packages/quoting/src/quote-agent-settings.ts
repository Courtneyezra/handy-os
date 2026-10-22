/**
 * The quote agent's settings (WP5), typed rows in `settings` under `quoting.<name>`:
 *
 *   quoting.flex_tiers   the date tiers and their discounts; the repository's `flex-tiers.json` when unset
 *   quoting.rate_card    the rate card a handyman with none of his own is priced at
 *   quoting.drafter      who drafts a scoped job's quote: `engine` (the estimator and pricing engine,
 *                        as before) or `quote_agent` (WP5). The engine stays the default until the
 *                        quote suite's live floor is recorded and the captain switches a business over
 *
 * A row that does not hold a valid value is ignored and the default stands, as with the pricing
 * settings.
 */
import { randomUUID } from 'node:crypto';
import { FLEX_TIERS, type Actor } from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import type { FlexConfig, RateCard } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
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
  .refine((c) => c.tiers.some((t) => t.tier === 'pick_a_day' && t.discountBps === 0), {
    message: 'Pick a Day is offered, at full price (PRD requirement 21)',
  })
  .transform(({ note: _note, ...config }): FlexConfig => config);

/** The tiers as the repository holds them. Parsed at load, so a bad file fails the tests, not a customer. */
export const DEFAULT_FLEX_CONFIG: FlexConfig = FlexConfigSchema.parse(flexTiersFile);

export const RateCardSchema = z.strictObject({
  hourlyPence: z.number().int().positive(),
  minimumChargePence: z.number().int().min(0),
  materialsMarkupBps: z.number().int().min(0).max(10_000),
});

/**
 * The business's default rate card: the labour figures are an invented placeholder until the real
 * rate card is written (PRD.md section 11, "Rate card and materials catalogue"). The materials markup
 * is the captain's one flat 27% on the cost ex VAT (22 Oct 2026), the same as the pricing engine's
 * `materialsMarginPercent`. A handyman's own card overrides it.
 */
export const DEFAULT_RATE_CARD: RateCard = {
  hourlyPence: 4500,
  minimumChargePence: 6000,
  materialsMarkupBps: 2700,
};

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

export const QUOTE_DRAFTERS = ['engine', 'quote_agent'] as const;
export type QuoteDrafter = (typeof QUOTE_DRAFTERS)[number];

const QUOTING_SETTINGS = {
  'quoting.flex_tiers': FlexConfigSchema,
  'quoting.rate_card': RateCardSchema,
  'quoting.drafter': z.enum(QUOTE_DRAFTERS),
  'quoting.welcome_gift': WelcomeGiftConfigSchema,
} as const;
export type QuotingSettingKey = keyof typeof QUOTING_SETTINGS;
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

export const loadDefaultRateCard = async (scope: BusinessScope): Promise<RateCard> =>
  (await read(scope, 'quoting.rate_card')) ?? DEFAULT_RATE_CARD;

export const loadWelcomeGiftConfig = async (scope: BusinessScope): Promise<WelcomeGiftConfig> =>
  (await read(scope, 'quoting.welcome_gift')) ?? DEFAULT_WELCOME_GIFT;

export const loadQuoteDrafter = async (scope: BusinessScope): Promise<QuoteDrafter> =>
  (await read(scope, 'quoting.drafter')) ?? 'engine';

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
): Promise<{ changed: boolean }> {
  const parsed = QUOTING_SETTINGS[key].safeParse(value);
  if (!parsed.success)
    throw new QuotingSettingError(key, parsed.error.issues.map((i) => i.message).join('; '));
  // The row keeps what was asked for, so the file's note and the tier order survive a round trip.
  const found = await stored(scope, key);
  if (found && JSON.stringify(found.value) === JSON.stringify(value)) return { changed: false };
  const id = found?.id ?? randomUUID();
  if (found) {
    await scope.tx
      .update(settings)
      .set({ value, changedBy: by, changedAt: new Date() })
      .where(and(eq(settings.businessId, scope.businessId), eq(settings.id, id)));
  } else {
    await scope.tx.insert(settings).values({ id, businessId: scope.businessId, key, value, changedBy: by });
  }
  await appendEvent(scope, {
    type: 'setting.changed',
    actor: by,
    subjectId: id,
    payload: { key },
    idempotencyKey: `setting.changed:${id}:${randomUUID()}`,
  });
  return { changed: true };
}
