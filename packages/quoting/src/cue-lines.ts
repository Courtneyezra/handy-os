/**
 * The cue lines a quote's customer is owed, read from the version's own record: the directives kept
 * when it was drafted (none for a customer in the standard version) and what its page shows. The page
 * and these words agree because a cue is kept only where the page shows the same fact: unset proof
 * words, a Let us pick that saves nothing (`flexibleSaleAllowed`) and unlisted materials say nothing.
 * One visit for several jobs needs the diary, which the page reads and this does not, so it is not said here.
 */
import { cuesOf, type CueKey } from '@handy-os/domain';
import { type BusinessScope, schema } from '@handy-os/db';
import { quotePagePresentation } from '@handy-os/desk';
import { readMoneySetting } from '@handy-os/money';
import { and, eq } from 'drizzle-orm';
import { flexibleSaleAllowed } from './flexible-sale';
import type { QuoteVersionView } from './quotes';

const { quoteVersions } = schema;

/** The cues for this version in the order the page leads with them; empty for the standard version. */
export async function cueKeysOfVersion(scope: BusinessScope, version: QuoteVersionView): Promise<CueKey[]> {
  const made = await scope.tx
    .select({ id: quoteVersions.id, from: quoteVersions.supersedesVersionId })
    .from(quoteVersions)
    .where(and(eq(quoteVersions.businessId, scope.businessId), eq(quoteVersions.quoteId, version.quoteId)));
  const from = new Map(made.map((row) => [row.id, row.from]));
  const versionIds: string[] = [];
  for (let id: string | null | undefined = version.id; id && !versionIds.includes(id); id = from.get(id))
    versionIds.push(id);
  const presentation = await quotePagePresentation(scope, { jobId: version.jobId, versionIds });
  // Nothing asked for, nothing to read from the settings or the diary.
  if (!presentation.concernAnswers.length && presentation.leadWith === 'standard') return [];
  const kept = version.lines.filter((line) => line.status !== 'declined');
  return cuesOf(presentation, {
    vetting: Boolean(await readMoneySetting(scope, 'invoice.dbs')),
    invoiceRecords: Boolean(await readMoneySetting(scope, 'proof.invoice_records')),
    proofOfWork: Boolean(await readMoneySetting(scope, 'proof.proof_of_work')),
    oneVisit: false,
    materialsListed: kept.some((line) => line.materials.length > 0),
    lowerPrice:
      presentation.leadWith === 'inclusions' &&
      (await flexibleSaleAllowed(
        scope,
        version,
        kept.map((line) => line.lineKey),
      )),
  });
}
