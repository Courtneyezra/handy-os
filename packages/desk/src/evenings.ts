/**
 * Whether a quote offers evening visits. The promise "We can work evenings or weekends, so you need
 * not close" and the evening on the picker are one fact, the quote's presentation having
 * `out_of_hours_business` in its guarantees, so a quote never promises an evening it will not book.
 */
import type { QuotePagePresentation } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, desc, eq, ne } from 'drizzle-orm';
import { quotePagePresentation } from './database-store';

const { quotes, quoteVersions } = schema;

/** Whether a presentation carries the out-of-hours promise. */
export const offersEvenings = (presentation: Pick<QuotePagePresentation, 'guaranteeOrder'>): boolean =>
  presentation.guaranteeOrder.includes('out_of_hours_business');

/**
 * How a quote version is set out for its customer: the directives kept for it, or for the version an
 * edit or a reissue made it from, never chosen again here.
 */
export async function presentationOfVersion(
  scope: BusinessScope,
  version: { id: string; quoteId: string; jobId: string },
): Promise<QuotePagePresentation> {
  const made = await scope.tx
    .select({ id: quoteVersions.id, from: quoteVersions.supersedesVersionId })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.quoteId, version.quoteId)));
  const from = new Map(made.map((row) => [row.id, row.from]));
  const versionIds: string[] = [];
  for (let id: string | null | undefined = version.id; id && !versionIds.includes(id); id = from.get(id))
    versionIds.push(id);
  return quotePagePresentation(scope, { jobId: version.jobId, versionIds });
}

/**
 * Whether a quote version offers evenings: its set-out carries the promise and it froze the fee. A
 * version written before the fee was kept would sell an evening at nothing, with nothing for the
 * handyman, and a price read later never moves, so it offers none.
 */
export async function versionOffersEvenings(
  scope: BusinessScope,
  version: { id: string; quoteId: string; jobId: string },
): Promise<boolean> {
  const [row] = await scope.tx
    .select({ pricing: quoteVersions.pricing })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.id, version.id)));
  const fee = (row?.pricing as { eveningFeePence?: unknown } | null)?.eveningFeePence;
  if (typeof fee !== 'number') return false;
  return offersEvenings(await presentationOfVersion(scope, version));
}

/**
 * Whether the quote a job holds offers evenings, read from its newest version that was not declined.
 * A job with no quote offers none.
 */
export async function jobOffersEvenings(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [version] = await scope.tx
    .select({ id: quoteVersions.id, quoteId: quoteVersions.quoteId })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, jobId),
        ne(quoteVersions.status, 'declined'),
      ),
    )
    .orderBy(desc(quoteVersions.versionNo))
    .limit(1);
  return version ? versionOffersEvenings(scope, { ...version, jobId }) : false;
}
