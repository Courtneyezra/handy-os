/**
 * Two of the business's own terms, each one typed row read over its default: the service area
 * (`area.coverage`, the areas it works in with their postcode districts and places, the captain's
 * answer D3 and the founder's of 26 Nov 2026) and the cancellation
 * terms (`policy.cancellation`, the captain's answer D2). The knowledge base fills `{area_summary}` and
 * `{cancellation_terms}` from them, so what customers are told follows the setting. A row that does not
 * hold a valid value is ignored and the default stands.
 */
import {
  CancellationPolicy,
  DEFAULT_CANCELLATION_POLICY,
  HOUSE_RULE_SETTINGS,
  houseRulesFrom,
  DEFAULT_SERVICE_AREAS,
  ServiceAreas,
  type Actor,
  type HouseRuleKey,
  type HouseRules,
} from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { coverageOf, outwardCodeOf, serviceAreaProblems, type Coverage } from '@handy-os/domain';
import { and, eq, inArray } from 'drizzle-orm';

export const SERVICE_AREA_SETTING = 'area.coverage';
export const CANCELLATION_SETTING = 'policy.cancellation';

async function stored(scope: BusinessScope, key: string): Promise<unknown> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, key)));
  return row?.value;
}

/** The areas the business works in: as it set them, or Nottingham and Derby until it has. */
export async function readServiceAreas(scope: BusinessScope): Promise<ServiceAreas> {
  const parsed = ServiceAreas.safeParse(await stored(scope, SERVICE_AREA_SETTING));
  return parsed.success && !serviceAreaProblems(parsed.data).length ? parsed.data : DEFAULT_SERVICE_AREAS;
}

/**
 * THE ONE COVERAGE CHECK: whether the business covers what a customer gave, a full postcode, an
 * outward code or a place name, and in which area (`coverageOf`'s rules). The lead's `check_area`,
 * the postcode gate and the out-of-area line all ask it.
 */
export async function checkServiceArea(scope: BusinessScope, query: string): Promise<Coverage> {
  return coverageOf(await readServiceAreas(scope), query);
}

export async function readCancellationPolicy(scope: BusinessScope): Promise<CancellationPolicy> {
  const parsed = CancellationPolicy.safeParse(await stored(scope, CANCELLATION_SETTING));
  return parsed.success ? parsed.data : DEFAULT_CANCELLATION_POLICY;
}

export class BusinessPolicyError extends Error {
  constructor(key: string, reason: string) {
    super(`${key}: ${reason}`);
    this.name = 'BusinessPolicyError';
  }
}

interface PolicyWrite {
  by: Actor;
  reason?: string | null;
  cosignedBy?: Actor | null;
}

/**
 * Set the areas the business works in, each area's districts sorted and its places as written, held
 * to their shape and to no district or place in two areas.
 */
export async function setServiceAreas(
  scope: BusinessScope,
  areas: ServiceAreas,
  write: PolicyWrite,
): Promise<{ changed: boolean }> {
  const tidy = areas.map((area) => ({
    name: area.name.trim(),
    districts: [...new Set(area.districts)].sort(byDistrict),
    places: area.places.map((place) => place.trim()),
  }));
  const parsed = ServiceAreas.safeParse(tidy);
  if (!parsed.success)
    throw new BusinessPolicyError(SERVICE_AREA_SETTING, parsed.error.issues.map((i) => i.message).join('; '));
  const problems = serviceAreaProblems(parsed.data);
  if (problems.length) throw new BusinessPolicyError(SERVICE_AREA_SETTING, problems.join('; '));
  const { changed } = await writeSetting(scope, { key: SERVICE_AREA_SETTING, value: parsed.data, ...write });
  return { changed };
}

/** Districts in the order they are said: by letters, then by number (NG2 before NG10). */
const byDistrict = (a: string, b: string) => {
  const [, pa = '', na = ''] = /^([A-Z]+)(.*)$/.exec(a) ?? [];
  const [, pb = '', nb = ''] = /^([A-Z]+)(.*)$/.exec(b) ?? [];
  return pa.localeCompare(pb) || parseInt(na, 10) - parseInt(nb, 10) || na.localeCompare(nb);
};

export async function setCancellationPolicy(
  scope: BusinessScope,
  policy: CancellationPolicy,
  write: PolicyWrite,
): Promise<{ changed: boolean }> {
  const parsed = CancellationPolicy.safeParse(policy);
  if (!parsed.success)
    throw new BusinessPolicyError(CANCELLATION_SETTING, parsed.error.issues.map((i) => i.message).join('; '));
  const { changed } = await writeSetting(scope, { key: CANCELLATION_SETTING, value: parsed.data, ...write });
  return { changed };
}

/** The postcode gate: a postcode is inside the area unless the coverage check says it is not covered. */
export async function isInServiceArea(scope: BusinessScope, postcode: string): Promise<boolean> {
  return (await checkServiceArea(scope, postcode)).status !== 'not_covered';
}

/** The district a postcode is in: "NG2 5AA" is NG2, an outward code alone is itself. */
export const districtOf = (postcode: string): string =>
  outwardCodeOf(postcode) ??
  postcode
    .toUpperCase()
    .replace(/\s/g, '')
    .replace(/\d[A-Z]{2}$/, '');

/** The house rules the desk's agent works to (`HOUSE_RULE_SETTINGS`), each read over its default. */
export async function readHouseRules(scope: BusinessScope): Promise<HouseRules> {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        inArray(schema.settings.key, Object.keys(HOUSE_RULE_SETTINGS)),
      ),
    );
  return houseRulesFrom(Object.fromEntries(rows.map((row) => [row.key, row.value])));
}

/** Set one house rule, held to its shape. Setting it to what it already is records nothing. */
export async function setHouseRule<K extends HouseRuleKey>(
  scope: BusinessScope,
  key: K,
  value: unknown,
  write: PolicyWrite,
): Promise<{ changed: boolean }> {
  const parsed = HOUSE_RULE_SETTINGS[key].safeParse(value);
  if (!parsed.success)
    throw new BusinessPolicyError(key, parsed.error.issues.map((i) => i.message).join('; '));
  const { changed } = await writeSetting(scope, { key, value: parsed.data, ...write });
  return { changed };
}
