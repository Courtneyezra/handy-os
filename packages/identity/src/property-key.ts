/** The one key two records of one property share, and the lock that serialises making them. */
import { createHash } from 'node:crypto';
import type { BusinessScope } from '@handy-os/db';
import { sql } from 'drizzle-orm';

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, canonical(item)]),
        )
      : value;

export const canonicalHash = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');

/** The key of a full service address: its postcode and its lines, whatever their case and spacing. */
export function serviceDedupeKey(postcode: string, address: Record<string, string>): string {
  const lines = Object.fromEntries(
    Object.entries(address).map(([key, value]) => [
      key,
      typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : value,
    ]),
  );
  return `service:${canonicalHash([postcode, lines])}`;
}

/**
 * Serialises property creation and completion within a business until the transaction ends. The
 * same lock backs diary writes.
 */
export async function lockProperties(scope: BusinessScope): Promise<void> {
  await scope.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`enquiry-property:${scope.businessId}`}, 0))`,
  );
}
