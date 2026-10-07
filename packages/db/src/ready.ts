import { sql } from 'drizzle-orm';
import type { Database } from './client';

/** Whether the database answers. A connection that throws is not ready. Nothing here opens a pool. */
export async function databaseReady(db: Pick<Database, 'execute'>): Promise<boolean> {
  try {
    await db.execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}
