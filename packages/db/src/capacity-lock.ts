import { sql } from 'drizzle-orm';
import type { BusinessScope } from './client';

/**
 * The one lock on what decides how much work a business can take: its blocked dates, who is cleared to
 * take work and where, and the diary settings. Every such write takes it, and a reader that must see them
 * as they stand at its own commit takes it first (`lockCapacity` in @handy-os/scheduling).
 */
export async function lockBusinessCapacity(scope: BusinessScope): Promise<void> {
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`days:${scope.businessId}`}, 0))`,
  );
}

/** The settings whose value changes how much room the diary has: a write to one takes the lock. */
export const CAPACITY_SETTING_KEYS: readonly string[] = [
  'area.coverage',
  'availability.vouch_days',
  'scheduling.between_jobs_minutes',
  'scheduling.collection_minutes',
];
