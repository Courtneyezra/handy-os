/**
 * DBOS Transact as a library inside the worker (TECHNICAL-DECISIONS.md 2 and 4): the `dbos` schema
 * in the existing Postgres through the worker's own pool, the application version set explicitly so
 * one Railway worker recovers its in-flight cases after any deploy, patching enabled so a changed
 * workflow can be replayed, and no second service. Clocks and stateless jobs stay on `queue.jobs`
 * (decision 3); a flow moves here when it waits on a signal.
 *
 * Nothing is launched until `launchDbos`; a test configures it against its own real Postgres.
 */
import { DBOS, type DBOSConfig } from '@dbos-inc/dbos-sdk';
import type { Pool } from 'pg';

export const DBOS_SCHEMA = 'dbos';
export const DBOS_APPLICATION = 'handy-worker';

export interface DbosOptions {
  pool: Pool;
  /** The deploy this process is: a commit sha or an image tag. Never left to the library to guess. */
  applicationVersion: string;
  name?: string;
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
  /** Create or migrate the `dbos` schema at launch; on by default. */
  runMigrations?: boolean;
}

/**
 * The application version of this deploy: `HANDY_APPLICATION_VERSION`, else Railway's commit sha.
 * Null when neither is set, which the production boot refuses.
 */
export function applicationVersionOf(env: NodeJS.ProcessEnv): string | null {
  return env.HANDY_APPLICATION_VERSION?.trim() || env.RAILWAY_GIT_COMMIT_SHA?.trim() || null;
}

/** Set the configuration (decision 4). Call once per process, before `launchDbos`. */
export function configureDbos(options: DbosOptions): DBOSConfig {
  if (!options.applicationVersion.trim()) throw new Error('DBOS needs an explicit application version');
  const config: DBOSConfig = {
    name: options.name ?? DBOS_APPLICATION,
    systemDatabasePool: options.pool,
    systemDatabaseSchemaName: DBOS_SCHEMA,
    applicationVersion: options.applicationVersion,
    enablePatching: true,
    runMigrations: options.runMigrations ?? true,
    logLevel: options.logLevel ?? 'warn',
    enableOTLP: false,
  };
  DBOS.setConfig(config);
  return config;
}

/** Launch: the schema is created or verified, and the pending workflows of this version and executor resume. */
export async function launchDbos(): Promise<void> {
  if (DBOS.isInitialized()) return;
  await DBOS.launch();
}

/** Stop taking work and let the workflows in hand finish, up to the wait given. */
export async function shutdownDbos(options: { waitMs?: number } = {}): Promise<void> {
  if (!DBOS.isInitialized()) return;
  await DBOS.shutdown({ workflowCompletionTimeoutMS: options.waitMs ?? 0 });
}
