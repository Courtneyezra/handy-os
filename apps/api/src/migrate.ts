import { setTimeout as pause } from 'node:timers/promises';
import { databaseError, loadProductionConfig, publicMessage, reportAndExit } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import { openDatabase, runMigrations } from '@handy-os/db/production';
import { backfillQuotedStages } from '@handy-os/quoting';
import { backfillBookingStarts } from '@handy-os/scheduling';

/**
 * The database's codes for a lost lock race: a deadlock, a lock wait that timed out, a
 * serialization failure. The previous API and worker still serve while a release migrates
 * (docs/deploy.md, "A release"), and a guard sweep locks every table in turn, so it can lose one to
 * their traffic.
 */
const LOCK_RACES = new Set(['40P01', '55P03', '40001']);
/** Retries after the first attempt. */
const MIGRATION_RETRIES = 3;
/** With the retries, well inside the 300 seconds Railway gives the whole pre-deploy command. */
const MIGRATION_RETRY_PAUSE_MS = 5_000;

/**
 * What the database said, safe for the deploy log, which erasure never reaches. A data exception's
 * message (class 22) can quote a stored value, a person's words, so only its code is given.
 */
function databaseSaid(error: unknown): string | undefined {
  const refused = databaseError(error);
  if (!refused) return undefined;
  if (refused.code.startsWith('22')) return `database error ${refused.code}`;
  return publicMessage(`database error ${refused.code}: ${refused.message}`);
}

/**
 * Apply the pending migrations, again after each lost lock race up to `MIGRATION_RETRIES` times.
 * They run in one transaction, so a lost attempt applied nothing. Any other failure rejects at once.
 */
export async function runMigrationsRetrying(
  databaseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
  wait: (ms: number) => Promise<unknown> = pause,
): Promise<void> {
  for (let retry = 1; ; retry++) {
    try {
      return await runMigrations(databaseUrl, env);
    } catch (error) {
      const code = databaseError(error)?.code;
      if (retry > MIGRATION_RETRIES || !code || !LOCK_RACES.has(code)) throw error;
      console.warn(
        `migration lost a lock race (${databaseSaid(error)}); retry ${retry} of ${MIGRATION_RETRIES} in ${MIGRATION_RETRY_PAUSE_MS / 1000} s`,
      );
      await wait(MIGRATION_RETRY_PAUSE_MS);
    }
  }
}

/**
 * Print what the database said, then end the process as `reportAndExit` does: the query layer's
 * message names only the statement, and the database's reason is on its cause.
 */
export function reportMigrateFailure(error: unknown): never {
  const said = databaseSaid(error);
  if (said) console.error(said);
  return reportAndExit(error);
}

async function migrate() {
  const { databaseUrl } = loadProductionConfig(process.env);
  await runMigrationsRetrying(databaseUrl);
  const handle = openDatabase(databaseUrl);
  try {
    const businesses = await handle.db.select({ businessId: schema.businesses.id }).from(schema.businesses);
    for (const business of businesses) await withBusiness(handle.db, business, backfillBookingStarts);
    for (const business of businesses) await withBusiness(handle.db, business, backfillQuotedStages);
  } finally {
    await handle.close();
  }
}

// The bundle's entry (`node dist/migrate.js`); a test imports the functions above without running it.
if (process.argv[1]?.endsWith('migrate.js')) migrate().catch(reportMigrateFailure);
