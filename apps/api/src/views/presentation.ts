/**
 * How a quote version is set out for its customer: the directives kept for it when it was drafted,
 * or for the version an edit or a reissue made it from (its words are that version's), never chosen
 * again here. `quotePagePresentation` gives the page's part of them and nothing of the picture, and
 * on a tenant's repair the Handy Guarantee of the landlord or property manager paying for it.
 * The customer's quote page and the handyman's quote check read the same receipt through this.
 */
import type { QuotePagePresentation } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { quotePagePresentation } from '@handy-os/desk';
import { and, eq } from 'drizzle-orm';

const { quoteVersions } = schema;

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
