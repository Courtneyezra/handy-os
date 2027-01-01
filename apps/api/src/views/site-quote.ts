/**
 * A quote a handyman made on site, as he sees it: whose it is, where it stands and what Handy made of
 * the work. Never a price or a total. Once it is paid, whether he is offered the job first.
 */
import type { SiteQuoteView } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { serviceAddressOf } from '@handy-os/desk';
import { firstOfferHolder, siteQuoteOf } from '@handy-os/orchestration';
import { loadQuoteForJob } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';

export async function handymanSiteQuote(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  now: Date = new Date(),
): Promise<SiteQuoteView | null> {
  const row = await siteQuoteOf(scope, jobId, partyId);
  if (!row) return null;
  const [job] = await scope.tx
    .select({ customerPartyId: schema.jobs.customerPartyId, stage: schema.jobs.stage })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  const [customer] = job
    ? await scope.tx
        .select({ name: schema.parties.displayName })
        .from(schema.parties)
        .where(
          and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, job.customerPartyId)),
        )
    : [];
  const address = await serviceAddressOf(scope, jobId);
  const quote = await loadQuoteForJob(scope, jobId);
  const first = await firstOfferHolder(scope, jobId, now);
  const paid = job?.stage === 'accepted' || job?.stage === 'scheduled' || job?.stage === 'in_progress';
  return {
    jobId,
    siteQuoteId: row.id,
    customerName: customer?.name ?? 'Customer',
    address: address
      ? [address.line1, address.line2, address.town, address.postcode].filter(Boolean).join(', ')
      : null,
    status: row.status,
    // What Handy took the work to be, in its own words: the lines' descriptions and nothing priced.
    work: (quote?.current?.lines ?? [])
      .filter((line) => line.status !== 'declined')
      .map((line) => line.description),
    offer: first ? 'offered_to_you' : paid ? 'posted' : 'none',
    offerEndsAt: first ? first.endsAt.toISOString() : null,
  };
}
