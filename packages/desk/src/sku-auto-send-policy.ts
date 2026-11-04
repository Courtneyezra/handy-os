import { SkuAutoSendPolicy, type Actor } from '@handy-os/contracts';
import { schema, writeSetting, type BusinessScope } from '@handy-os/db';
import { and, eq, inArray } from 'drizzle-orm';
export const DEFAULT_SKU_AUTO_SEND_POLICY: SkuAutoSendPolicy = {
  enabled: false,
  maxValuePence: 30_000,
  reviewedCases: 50,
  reviewEvery: 5,
};
const keys = {
  enabled: 'quoting.auto_send.enabled',
  maxValuePence: 'quoting.auto_send.max_value_pence',
  reviewedCases: 'quoting.auto_send.reviewed_cases',
  reviewEvery: 'quoting.auto_send.review_every',
} as const;

export async function readSkuAutoSendPolicy(scope: BusinessScope): Promise<SkuAutoSendPolicy> {
  const rows = await scope.tx
    .select({ key: schema.settings.key, value: schema.settings.value })
    .from(schema.settings)
    .where(
      and(
        eq(schema.settings.businessId, scope.businessId),
        inArray(schema.settings.key, Object.values(keys)),
      ),
    );
  const values = new Map(rows.map((r) => [r.key, r.value]));
  const candidate = Object.fromEntries(
    Object.entries(keys).map(([name, key]) => [
      name,
      values.get(key) ?? DEFAULT_SKU_AUTO_SEND_POLICY[name as keyof SkuAutoSendPolicy],
    ]),
  );
  const parsed = SkuAutoSendPolicy.safeParse(candidate);
  // Invalid policy must fail closed, including a malformed kill switch.
  return parsed.success ? parsed.data : { ...DEFAULT_SKU_AUTO_SEND_POLICY };
}

export async function setSkuAutoSendPolicy(
  scope: BusinessScope,
  policy: SkuAutoSendPolicy,
  by: Actor,
  at = new Date(),
): Promise<void> {
  const checked = SkuAutoSendPolicy.parse(policy);
  for (const name of Object.keys(keys) as (keyof SkuAutoSendPolicy)[])
    await writeSetting(scope, { key: keys[name], value: checked[name], by, at });
}
