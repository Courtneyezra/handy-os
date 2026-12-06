/**
 * DBOS Transact as a library inside the worker (TECHNICAL-DECISIONS.md 2 and 4): the `dbos` schema
 * in the existing Postgres through the worker's own pool, the application version set explicitly so
 * one Railway worker recovers its in-flight cases after any deploy, patching enabled so a changed
 * workflow can be replayed, and no second service. Clocks and stateless jobs stay on `queue.jobs`
 * (decision 3); a flow moves here when it waits on a signal.
 *
 * Nothing is launched until `launchDbos`; a test configures it against its own real Postgres.
 */
import { randomUUID } from 'node:crypto';
import { DBOS, DBOSClient, type DBOSConfig, type DLogger } from '@dbos-inc/dbos-sdk';
import { openSystemPool } from '@handy-os/db/production';
import type { Pool } from 'pg';

export const DBOS_SCHEMA = 'dbos';
export const DBOS_APPLICATION = 'handy-worker';
export const DBOS_APPLICATION_VERSION = 'handy-worker-v1';

const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 } as const;
type LogLevel = keyof typeof LOG_LEVELS;

export interface DbosOptions {
  pool: Pool;
  name?: string;
  logLevel?: LogLevel;
  /** Create or migrate the `dbos` schema at launch; on by default. */
  runMigrations?: boolean;
}

/** The application name `configureDbos` was given, which the hand-over acts for. */
let application = DBOS_APPLICATION;
/**
 * This process's own executor id. Railway starts the next worker before it stops this one, so for a
 * while two run: a workflow's executor id says which of them holds it.
 */
let executorID = '';

/** Set the configuration (decision 4). Call once per process, before `launchDbos`. */
export function configureDbos(options: DbosOptions): DBOSConfig {
  const logLevel = options.logLevel ?? 'warn';
  application = options.name ?? DBOS_APPLICATION;
  executorID = `${application}:${randomUUID()}`;
  const config: DBOSConfig = {
    name: application,
    systemDatabasePool: options.pool,
    systemDatabaseSchemaName: DBOS_SCHEMA,
    applicationVersion: DBOS_APPLICATION_VERSION,
    executorID,
    enablePatching: true,
    runMigrations: options.runMigrations ?? true,
    logLevel,
    logger: dbosLogger(logLevel),
    enableOTLP: false,
  };
  DBOS.setConfig(config);
  return config;
}

/**
 * Launch: the schema is created or verified, and every pending workflow of this version that
 * another executor holds goes on the internal queue, for this worker to resume from its checkpoints.
 * DBOS's own launch resumes only its executor's, and this one's id is new. With one replica
 * (decision 4) the others are a worker that crashed, or the one stopping during a deploy, whose
 * copies then can no longer write.
 */
export async function launchDbos(): Promise<void> {
  if (DBOS.isInitialized()) return;
  await DBOS.launch();
  const pending = await DBOS.listWorkflows({
    status: 'PENDING',
    applicationVersion: DBOS_APPLICATION_VERSION,
    loadInput: false,
    loadOutput: false,
  });
  const elsewhere = pending.filter((workflow) => workflow.executorId !== executorID);
  if (elsewhere.length > 0) await DBOS.resumeWorkflows(elsewhere.map((workflow) => workflow.workflowID));
}

/** Stop taking work and let the workflows in hand finish, up to the wait given. */
export async function shutdownDbos(options: { waitMs?: number } = {}): Promise<void> {
  if (!DBOS.isInitialized()) return;
  await DBOS.shutdown({ workflowCompletionTimeoutMS: options.waitMs ?? 0 });
}

/**
 * Put each workflow this process still holds on the internal queue, so the worker running now, or
 * the next to start, resumes it at once from its checkpoints. Returns their ids. Without it, one
 * this process started or took after the next worker's launch waits for a later launch.
 *
 * Call it after `shutdownDbos` and once the runtime's pool has ended, through a pool of its own: a
 * wait left running in this process that wakes while that pool is open records its workflow as
 * failed, and the workflow is never resumed.
 */
export async function handOverDbos(databaseUrl: string): Promise<string[]> {
  const pool = openSystemPool(databaseUrl, 1);
  const client = await DBOSClient.create({
    systemDatabaseUrl: databaseUrl,
    systemDatabasePool: pool,
    systemDatabaseSchemaName: DBOS_SCHEMA,
    applicationName: application,
  });
  try {
    const held = await client.listWorkflows({
      status: 'PENDING',
      executorId: executorID,
      loadInput: false,
      loadOutput: false,
    });
    const ids = held.map((workflow) => workflow.workflowID);
    if (ids.length > 0) await client.resumeWorkflows(ids);
    return ids;
  } finally {
    await client.destroy();
    await pool.end();
  }
}

/** DBOS's notice, as it stops, of the workflows still running in this process. */
const SHUTDOWN_NOTICE = /^Shutting down while \d+ workflows are still running: /;

/**
 * DBOS's own console logger, written as DBOS writes it: warnings and errors on stderr, which the
 * host reads as errors. The one exception is the shutdown notice. A lead nudge waits for hours, so
 * a stop names every schedule still waiting, and none is a failure: the next worker's launch took
 * over those it held then, and `handOverDbos` queues the rest (hand-over.test.ts). It goes out as a
 * structured warning on stdout.
 */
export function dbosLogger(level: LogLevel): DLogger {
  const on = (at: LogLevel) => LOG_LEVELS[level] <= LOG_LEVELS[at];
  return {
    debug: (entry) => {
      if (on('debug')) console.debug(entry);
    },
    info: (entry) => {
      if (on('info')) console.log(entry);
    },
    warn: (entry) => {
      if (!on('warn')) return;
      if (typeof entry === 'string' && SHUTDOWN_NOTICE.test(entry))
        console.log(JSON.stringify({ level: 'warn', message: entry }));
      else console.warn(entry);
    },
    error: (entry, metadata) => {
      if (!on('error')) return;
      if (!(entry instanceof Error) && metadata?.stack) console.error(entry, '\n', metadata.stack);
      else console.error(entry);
    },
  };
}
