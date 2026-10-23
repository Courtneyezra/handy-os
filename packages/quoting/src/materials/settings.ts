/**
 * The materials catalogue's settings: typed rows in `settings` under `materials.<name>`, each read
 * over its default, as with the pricing settings. A row that does not hold a valid value is ignored
 * and the read says so.
 *
 *   materials.reprice_interval_days   how often the Screwfix import runs, with its keyword top-up (7)
 *   materials.category_crawl_interval_days
 *                                     how long after a category crawl the next run crawls the
 *                                     categories again (28); the runs between top up only
 *   materials.stale_after_days        an imported price older than this is hidden from the quote agent (30)
 *   materials.sourcing                which route supplies each material group: the bulky groups from a
 *                                     merchant, the small ones from Screwfix
 *   materials.screwfix_categories     the Screwfix categories the import crawls, each with the group and
 *                                     job category its items are priced under; the repository's
 *                                     `screwfix-categories.json` allow list when unset
 *   materials.seed_keywords           the top-up: keywords searched after the categories, for items the
 *                                     crawl misses; the repository's `materials-seed.json` when unset
 *   materials.max_results_per_keyword how many items one keyword brings back (12, as the old app)
 *   materials.apify_max_charge_usd    the most one run may cost at Apify, in US dollars (25)
 *   materials.catalogue_limit         how many items the quote agent is shown (40)
 *
 * The markup is not here: it is the pricing engine's `pricing.materials_margin_percent` and the
 * default rate card's `materialsMarkupBps` (`quoting.rate_card`), both 27% on the cost ex VAT.
 */
import { randomUUID } from 'node:crypto';
import {
  JOB_CATEGORIES,
  MATERIAL_GROUPS,
  SUPPLY_ROUTES,
  type Actor,
  type JobCategory,
  type MaterialGroup,
  type SupplyRoute,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { and, eq, like } from 'drizzle-orm';
import { z } from 'zod';
import seedFile from '../../materials-seed.json' with { type: 'json' };
import categoriesFile from '../../screwfix-categories.json' with { type: 'json' };

const { settings } = schema;

export interface SeedKeyword {
  /** The job category an item found by this keyword is priced under. */
  category: JobCategory;
  /** The material group it is, which decides the route that supplies it. */
  group: MaterialGroup;
  keyword: string;
}

/** A Screwfix category the import crawls: its path after `/c/` on screwfix.com, and where its items go. */
export interface ScrewfixCategory {
  path: string;
  group: MaterialGroup;
  category: JobCategory;
}

export interface MaterialsSettings {
  repriceIntervalDays: number;
  categoryCrawlIntervalDays: number;
  staleAfterDays: number;
  sourcing: Record<MaterialGroup, SupplyRoute>;
  screwfixCategories: ScrewfixCategory[];
  seedKeywords: SeedKeyword[];
  maxResultsPerKeyword: number;
  apifyMaxChargeUsd: number;
  catalogueLimit: number;
}

const SeedKeywordSchema = z.strictObject({
  category: z.enum(JOB_CATEGORIES),
  group: z.enum(MATERIAL_GROUPS),
  keyword: z.string().trim().min(2).max(80),
});

const SeedFileSchema = z.strictObject({
  note: z.string().min(1),
  keywords: z.array(SeedKeywordSchema).min(1),
});

/** The keyword list as the repository holds it. Parsed at load, so a bad file fails the tests. */
export const DEFAULT_SEED_KEYWORDS: SeedKeyword[] = SeedFileSchema.parse(seedFile).keywords;

const ScrewfixCategorySchema = z.strictObject({
  path: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+(\/[a-z0-9-]+)*\/cat\d+$/, 'a Screwfix category path, as after /c/ in its URL'),
  group: z.enum(MATERIAL_GROUPS),
  category: z.enum(JOB_CATEGORIES),
});

const CategoriesFileSchema = z.strictObject({
  note: z.string().min(1),
  allow: z
    .array(ScrewfixCategorySchema.extend({ approxProducts: z.number().int().min(0) }))
    .min(1)
    .refine((all) => new Set(all.map((c) => c.path)).size === all.length, 'a path is listed twice'),
  flagged: z.array(
    ScrewfixCategorySchema.extend({ approxProducts: z.number().int().min(0), why: z.string().min(1) }),
  ),
  excluded: z.array(
    z.strictObject({
      department: z.string().min(1),
      approxProducts: z.number().int().min(0),
      why: z.string().min(1),
    }),
  ),
});

/** The allow list as the repository holds it, without its estimates. Parsed at load. */
export const DEFAULT_SCREWFIX_CATEGORIES: ScrewfixCategory[] = CategoriesFileSchema.parse(
  categoriesFile,
).allow.map(({ path, group, category }) => ({ path, group, category }));

/** The captain's split (22 Oct 2026): the bulky groups from a merchant, the small ones from Screwfix. */
export const DEFAULT_SOURCING: Record<MaterialGroup, SupplyRoute> = {
  timber: 'merchant',
  sheet: 'merchant',
  plasterboard: 'merchant',
  aggregates: 'merchant',
  bulk_paint: 'merchant',
  fixings: 'screwfix',
  fittings: 'screwfix',
  sealants: 'screwfix',
  small_electrical: 'screwfix',
  small_plumbing: 'screwfix',
  decorating: 'screwfix',
  tiling: 'screwfix',
  consumables: 'screwfix',
};

export const DEFAULT_MATERIALS_SETTINGS: MaterialsSettings = {
  repriceIntervalDays: 7,
  // Monthly on the weekly grid after a successful sweep; incomplete sweeps stay due (see categoriesDue).
  categoryCrawlIntervalDays: 28,
  staleAfterDays: 30,
  sourcing: DEFAULT_SOURCING,
  screwfixCategories: DEFAULT_SCREWFIX_CATEGORIES,
  seedKeywords: DEFAULT_SEED_KEYWORDS,
  maxResultsPerKeyword: 12,
  // About 5,000 products at the actor's paid rate: a first run that cannot run away. One crawl of
  // the allow list may exceed this cap; see docs/deploy.md, "Materials import", for cost estimates.
  apifyMaxChargeUsd: 25,
  catalogueLimit: 40,
};

/** Every group must have a route: a record over an enum is exhaustive. */
const SourcingSchema = z.record(z.enum(MATERIAL_GROUPS), z.enum(SUPPLY_ROUTES));

const SETTING_SCHEMAS: { [K in keyof MaterialsSettings]: z.ZodType<MaterialsSettings[K]> } = {
  repriceIntervalDays: z.number().int().min(1).max(90),
  categoryCrawlIntervalDays: z.number().int().min(1).max(180),
  staleAfterDays: z.number().int().min(1).max(365),
  sourcing: SourcingSchema,
  seedKeywords: z.array(SeedKeywordSchema).max(500),
  screwfixCategories: z
    .array(ScrewfixCategorySchema)
    .max(500)
    .refine((all) => new Set(all.map((c) => c.path)).size === all.length, 'a path is listed twice'),
  maxResultsPerKeyword: z.number().int().min(1).max(100),
  apifyMaxChargeUsd: z.number().min(0.01).max(1000),
  catalogueLimit: z.number().int().min(1).max(200),
};

export const MATERIALS_SETTING_PREFIX = 'materials.';
export const MATERIALS_SETTING_NAMES = Object.keys(SETTING_SCHEMAS) as (keyof MaterialsSettings)[];

/** The `settings.key` a materials setting is stored under: `materials.stale_after_days`. */
export function materialsSettingKey(name: keyof MaterialsSettings): string {
  return MATERIALS_SETTING_PREFIX + name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

export interface ResolvedMaterialsSettings {
  settings: MaterialsSettings;
  /** Stored keys that were not used: not a materials setting, or not a valid value for one. */
  ignored: string[];
}

/** The settings a set of stored rows gives: each valid row over its default. Pure. */
export function resolveMaterialsSettings(
  stored: Readonly<Record<string, unknown>>,
): ResolvedMaterialsSettings {
  const values: Record<string, unknown> = { ...DEFAULT_MATERIALS_SETTINGS };
  const known = new Set<string>();
  const ignored: string[] = [];
  for (const name of MATERIALS_SETTING_NAMES) {
    const key = materialsSettingKey(name);
    known.add(key);
    if (!Object.hasOwn(stored, key)) continue;
    const parsed = SETTING_SCHEMAS[name].safeParse(stored[key]);
    if (parsed.success) values[name] = parsed.data;
    else ignored.push(key);
  }
  for (const key of Object.keys(stored)) if (!known.has(key)) ignored.push(key);
  return { settings: values as unknown as MaterialsSettings, ignored: ignored.sort() };
}

/** The business's materials settings as they stand now. */
export async function loadMaterialsSettings(scope: BusinessScope): Promise<ResolvedMaterialsSettings> {
  const rows = await scope.tx
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(
      and(eq(settings.businessId, scope.businessId), like(settings.key, `${MATERIALS_SETTING_PREFIX}%`)),
    );
  return resolveMaterialsSettings(Object.fromEntries(rows.map((r) => [r.key, r.value])));
}

export class MaterialsSettingError extends Error {
  constructor(
    readonly key: string,
    reason: string,
  ) {
    super(`${key}: ${reason}`);
    this.name = 'MaterialsSettingError';
  }
}

/** Set one materials setting. Setting it to what it already is records nothing. */
export async function setMaterialsSetting<K extends keyof MaterialsSettings>(
  scope: BusinessScope,
  name: K,
  value: MaterialsSettings[K],
  by: Actor,
): Promise<{ changed: boolean }> {
  const key = materialsSettingKey(name);
  const parsed = SETTING_SCHEMAS[name].safeParse(value);
  if (!parsed.success)
    throw new MaterialsSettingError(key, parsed.error.issues.map((i) => i.message).join('; '));
  const [found] = await scope.tx
    .select({ id: settings.id, value: settings.value })
    .from(settings)
    .where(and(eq(settings.businessId, scope.businessId), eq(settings.key, key)));
  if (found && JSON.stringify(found.value) === JSON.stringify(parsed.data)) return { changed: false };
  const id = found?.id ?? randomUUID();
  if (found)
    await scope.tx
      .update(settings)
      .set({ value: parsed.data, changedBy: by, changedAt: new Date() })
      .where(and(eq(settings.businessId, scope.businessId), eq(settings.id, id)));
  else
    await scope.tx
      .insert(settings)
      .values({ id, businessId: scope.businessId, key, value: parsed.data, changedBy: by });
  await appendEvent(scope, {
    type: 'setting.changed',
    actor: by,
    subjectId: id,
    payload: { key },
    idempotencyKey: `setting.changed:${id}:${randomUUID()}`,
  });
  return { changed: true };
}
