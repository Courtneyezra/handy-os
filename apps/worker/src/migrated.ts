/**
 * The worker's start waits for the schema its build was made for.
 *
 * A release starts the worker beside the API, often first, and only the API's pre-deploy command
 * migrates (docs/deploy.md, "A release"). A worker that began its work before that command had run
 * queried the columns the release adds and failed on each one until the migration landed.
 */
import { setTimeout as pause } from 'node:timers/promises';
import { pendingMigration, type Database } from '@handy-os/db';

/** How long a waiting worker leaves between asks; the pre-deploy migration itself takes about a second. */
export const MIGRATION_POLL_MS = 1_000;

/**
 * Resolves once the database has every migration in `folder`. A database that cannot answer
 * rejects it, which stops the start as any other failure to reach the database does.
 */
export async function untilMigrated(
  db: Pick<Database, 'execute'>,
  folder: string,
  wait: () => Promise<unknown> = () => pause(MIGRATION_POLL_MS),
): Promise<void> {
  let pending = await pendingMigration(db, folder);
  if (pending) console.log(`waiting for migration ${pending} before starting the worker`);
  while (pending) {
    await wait();
    pending = await pendingMigration(db, folder);
  }
}
