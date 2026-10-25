/** Write one `settings` row for a test through the one settings writer, replacing any value under the same key. */
import { systemActor } from '@handy-os/contracts';
import { withBusiness, writeSetting, type BusinessContext, type Database } from '@handy-os/db';

const TEST = systemActor('test');

export async function setTestSetting(
  db: Database,
  context: BusinessContext,
  key: string,
  value: unknown,
  at: Date = new Date(),
): Promise<void> {
  await withBusiness(db, context, (scope) => writeSetting(scope, { key, value, by: TEST, at }));
}
