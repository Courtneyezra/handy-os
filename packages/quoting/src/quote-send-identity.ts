import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq, sql } from 'drizzle-orm';

/**
 * What a version's send keys are named after: the version itself, or, once the desk has replaced the
 * quote's link, the version and that replacement, so only a send of the replacement counts as the
 * replacement's delivery and a success recorded for the retired token is not taken for it.
 */
export async function quoteSendIdentity(
  scope: BusinessScope,
  quoteId: string,
  versionId: string,
): Promise<string> {
  const [row] = await scope.tx
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.events)
    .innerJoin(
      schema.quoteLinks,
      and(
        eq(schema.quoteLinks.businessId, schema.events.businessId),
        eq(schema.quoteLinks.id, schema.events.subjectId),
      ),
    )
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.quoteLinks.quoteId, quoteId),
        eq(schema.events.type, 'quote.link_rotated'),
        sql`${schema.events.idempotencyKey} like '%:reissued'`,
      ),
    );
  return row && row.n > 0 ? `${versionId}:r${row.n}` : versionId;
}
