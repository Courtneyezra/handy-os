import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

/**
 * What a version's send keys are named after: the version itself, or, once the desk has replaced the
 * quote's link is replaced (a desk replacement or a change of holder), the version and that replacement, so only a send of the replacement counts as the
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
      ),
    );
  return row && row.n > 0 ? `${versionId}:r${row.n}` : versionId;
}

/** `quoteSendIdentity` for many versions in two scoped reads, whatever their number, for the desk's batched status reads. */
export async function quoteSendIdentities(
  scope: BusinessScope,
  versionIds: readonly string[],
): Promise<Map<string, string>> {
  const identities = new Map<string, string>(versionIds.map((id) => [id, id]));
  if (!versionIds.length) return identities;
  const versions = await scope.tx
    .select({ id: schema.quoteVersions.id, quoteId: schema.quoteVersions.quoteId })
    .from(schema.quoteVersions)
    .where(
      and(
        eq(schema.quoteVersions.businessId, scope.businessId),
        inArray(schema.quoteVersions.id, [...versionIds]),
      ),
    );
  if (!versions.length) return identities;
  const counts = await scope.tx
    .select({ quoteId: schema.quoteLinks.quoteId, n: sql<number>`count(*)::int` })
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
        inArray(schema.quoteLinks.quoteId, [...new Set(versions.map((v) => v.quoteId))]),
        eq(schema.events.type, 'quote.link_rotated'),
      ),
    )
    .groupBy(schema.quoteLinks.quoteId);
  const byQuote = new Map(counts.map((c) => [c.quoteId, c.n]));
  for (const v of versions) {
    const n = byQuote.get(v.quoteId) ?? 0;
    if (n > 0) identities.set(v.id, `${v.id}:r${n}`);
  }
  return identities;
}

/**
 * The recovery tag of each rotation of the quote's link on this job, the latest first: the desk press
 * that made it (`<exception id>:<verified as>`), or an empty tag for any other rotation.
 */
export async function quoteRecoveriesOf(
  scope: BusinessScope,
  jobId: string,
  quoteId: string,
): Promise<string[]> {
  const rows = await scope.tx
    .select({ payload: schema.events.payload })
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
        eq(schema.events.jobId, jobId),
        eq(schema.quoteLinks.quoteId, quoteId),
        eq(schema.events.type, 'quote.link_rotated'),
      ),
    )
    .orderBy(desc(schema.events.seq));
  return rows.map((row) => (row.payload as { recovery?: string }).recovery ?? '');
}
