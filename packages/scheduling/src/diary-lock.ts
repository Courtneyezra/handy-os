/**
 * The locks that serialise writes to what a handyman can take: his diary for a booking or his own days, the
 * business's blocked dates for a block. A reader that must see capacity as it stands at its own commit takes
 * `lockCapacity` (./capacity-lock).
 */
import { sql } from 'drizzle-orm';
import type { BusinessScope } from '@handy-os/db';

/** One handyman's diary is written by one transaction at a time. Held until the transaction ends. */
export async function lockDiary(scope: BusinessScope, contractorPartyId: string): Promise<void> {
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`diary:${scope.businessId}:${contractorPartyId}`}, 0))`,
  );
}

/** The business's blocked dates are written by one transaction at a time: a block shuts every diary. */
export async function lockBusinessDays(scope: BusinessScope): Promise<void> {
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`days:${scope.businessId}`}, 0))`,
  );
}
