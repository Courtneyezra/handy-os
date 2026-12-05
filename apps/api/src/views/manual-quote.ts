/** What Ben's quote card opens on: the customer, and the quote the job already holds. */
import { schema, type BusinessScope } from '@handy-os/db';
import type { ManualQuoteStartView } from '@handy-os/contracts';
import {
  lastSentQuote,
  loadEmergencyRate,
  loadManualStanding,
  manualQuoteJobsOf,
  manualQuoteOpen,
} from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { areaOf } from './jobs';

const { jobs, parties, properties } = schema;

export async function manualQuoteStart(
  scope: BusinessScope,
  jobId: string,
): Promise<ManualQuoteStartView | null> {
  const [row] = await scope.tx
    .select({
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      name: parties.displayName,
      tenantPartyId: jobs.tenantPartyId,
      address: properties.address,
      postcode: properties.postcode,
    })
    .from(jobs)
    .innerJoin(parties, and(eq(parties.businessId, jobs.businessId), eq(parties.id, jobs.customerPartyId)))
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!row) return null;
  const [tenant] = row.tenantPartyId
    ? await scope.tx
        .select({ name: parties.displayName })
        .from(parties)
        .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, row.tenantPartyId)))
    : [];
  const standing = await loadManualStanding(scope, jobId);
  const version = standing?.version ?? null;
  const town = (row.address as { town?: unknown } | null)?.town;
  return {
    jobId,
    available: manualQuoteOpen(row),
    customer: {
      name: row.name,
      area: areaOf({
        line1: null,
        line2: null,
        town: typeof town === 'string' && town ? town : null,
        postcode: row.postcode,
      }),
    },
    tenant: tenant?.name ?? null,
    quote: !version ? 'none' : (await lastSentQuote(scope, standing!.quoteId)) ? 'sent' : 'draft',
    versionId: version?.id ?? null,
    jobs: version ? manualQuoteJobsOf(version) : [],
    emergency: (version?.pricing as { emergencyRate?: unknown } | null | undefined)?.emergencyRate != null,
    emergencyRate: await loadEmergencyRate(scope),
  };
}
