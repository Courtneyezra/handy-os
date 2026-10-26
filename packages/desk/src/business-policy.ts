/**
 * Two of the business's own terms, each one typed row read over its default: the service area
 * (`area.districts`, the postcode districts it works in, the captain's answer D3) and the cancellation
 * terms (`policy.cancellation`, the captain's answer D2). The knowledge base fills `{area_summary}` and
 * `{cancellation_terms}` from them, so what customers are told follows the setting. A row that does not
 * hold a valid value is ignored and the default stands.
 */
import {
  CancellationPolicy,
  DEFAULT_CANCELLATION_POLICY,
  HOUSE_RULE_SETTINGS,
  houseRulesFrom,
  ServiceAreaDistricts,
  type Actor,
  type HouseRuleKey,
  type HouseRules,
} from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';

export const SERVICE_AREA_SETTING = 'area.districts';
export const CANCELLATION_SETTING = 'policy.cancellation';

async function stored(scope: BusinessScope, key: string): Promise<unknown> {
  const [row] = await scope.tx
    .select({ value: schema.settings.value })
    .from(schema.settings)
    .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, key)));
  return row?.value;
}

/** The districts the business works in; null while it has not set them. */
export async function readServiceArea(scope: BusinessScope): Promise<string[] | null> {
  const parsed = ServiceAreaDistricts.safeParse(await stored(scope, SERVICE_AREA_SETTING));
  return parsed.success ? parsed.data : null;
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

/** Set the districts the business works in, sorted and held to their shape. */
export async function setServiceArea(
  scope: BusinessScope,
  districts: readonly string[],
  write: PolicyWrite,
): Promise<{ changed: boolean }> {
  const parsed = ServiceAreaDistricts.safeParse([...districts].sort());
  if (!parsed.success)
    throw new BusinessPolicyError(SERVICE_AREA_SETTING, parsed.error.issues.map((i) => i.message).join('; '));
  const { changed } = await writeSetting(scope, { key: SERVICE_AREA_SETTING, value: parsed.data, ...write });
  return { changed };
}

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

export async function isInServiceArea(scope: BusinessScope, postcode: string): Promise<boolean> {
  const districts = await readServiceArea(scope);
  return districts === null || districts.includes(districtOf(postcode));
}

/** The district a postcode is in: "NG2 5AA" is NG2, an outward code alone is itself. */
export const districtOf = (postcode: string): string =>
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
