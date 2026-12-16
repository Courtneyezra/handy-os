import { sql, type ExtractTablesWithRelations } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT, PgTransaction } from 'drizzle-orm/pg-core';
import { isUuid } from '@handy-os/contracts';
import type * as schema from './schema';

export type Schema = typeof schema;

/** A connection to the database, whichever driver is behind it. */
export type Database = PgDatabase<PgQueryResultHKT, Schema>;
export type Transaction = PgTransaction<PgQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;

/** The role every query runs as (migrations/0001_guards.sql). It owns nothing, so row-level security binds it. */
export const APP_ROLE = 'handy_app';

/** The business a piece of work is for. Nothing reads or writes without one. */
export interface BusinessContext {
  readonly businessId: string;
}

/** One transaction, bound to one business. Every query made through `tx` sees and writes that business's rows only. */
export interface BusinessScope {
  readonly businessId: string;
  readonly tx: Transaction;
}

/**
 * Whether every transaction of `db` runs on one shared connection, as the embedded test database
 * does: a second transaction opened while one is held waits for it forever, so work that holds a
 * lock across another transaction cannot run there.
 */
export function sharesOneConnection(db: Database): boolean {
  // PGlite's class name is minified in its bundle, so it is told by `waitReady`, which no `pg` pool has.
  const client = (db as { $client?: object }).$client;
  return client !== undefined && 'waitReady' in client;
}

export class InvalidBusinessContextError extends Error {
  constructor(value: unknown) {
    super(`a business context needs a business id (a uuid), not ${JSON.stringify(value)}`);
    this.name = 'InvalidBusinessContextError';
  }
}

/**
 * The only way to the database: run `work` in a transaction that acts for one business.
 *
 * It switches to the application role and names the business for row-level security, both for this
 * transaction only, so nothing leaks to the connection's next user. Everything `work` writes commits
 * together or not at all, which is what lets a command write a row and its event as one change.
 */
export async function withBusiness<T>(
  db: Database,
  context: BusinessContext,
  work: (scope: BusinessScope) => Promise<T>,
): Promise<T> {
  const { businessId } = context;
  if (!isUuid(businessId)) throw new InvalidBusinessContextError(businessId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local role ${sql.identifier(APP_ROLE)}`);
    await tx.execute(sql`select set_config('app.business_id', ${businessId}, true)`);
    return work({ businessId, tx });
  });
}
