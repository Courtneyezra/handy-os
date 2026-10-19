/** Write one `settings` row for a test, with its event, replacing any row under the same key. */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';

const TEST = systemActor('test');

export async function setTestSetting(
  db: Database,
  context: BusinessContext,
  key: string,
  value: unknown,
  at: Date = new Date(),
): Promise<void> {
  await withBusiness(db, context, async (scope) => {
    const [prior] = await scope.tx
      .select({ id: schema.settings.id })
      .from(schema.settings)
      .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.key, key)));
    const id = prior?.id ?? randomUUID();
    if (prior)
      await scope.tx
        .update(schema.settings)
        .set({ value, changedBy: TEST, changedAt: at })
        .where(and(eq(schema.settings.businessId, scope.businessId), eq(schema.settings.id, id)));
    else
      await scope.tx
        .insert(schema.settings)
        .values({
          id,
          businessId: scope.businessId,
          key,
          value,
          kind: 'value',
          changedBy: TEST,
          changedAt: at,
        });
    await appendEvent(scope, {
      type: 'setting.changed',
      actor: TEST,
      subjectId: id,
      payload: { key },
      idempotencyKey: `test.setting:${id}:${randomUUID()}`,
      occurredAt: at,
    });
  });
}
