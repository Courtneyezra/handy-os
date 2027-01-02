/** What Ben's quote card opens on: the customer, and the quote the job already holds. */
import { schema, type BusinessScope } from '@handy-os/db';
import type { ManualQuoteStartView } from '@handy-os/contracts';
import { caseFileOfJob, STARTED_AT_DESK } from '@handy-os/desk';
import { customerHasBeenInTouch } from '@handy-os/orchestration';
import {
  lastSentQuote,
  loadEmergencyRate,
  loadManualStanding,
  manualQuoteJobsOf,
  manualQuoteOpen,
  sentAndUnopenedIn,
} from '@handy-os/quoting';
import { and, eq, ne } from 'drizzle-orm';
import { areaOf } from './jobs';

const { jobs, parties, properties, siteQuotes } = schema;

export async function manualQuoteStart(
  scope: BusinessScope,
  jobId: string,
  /** Whether a model is connected for Handy to draft with. */
  handy: boolean,
): Promise<ManualQuoteStartView | null> {
  const [row] = await scope.tx
    .select({
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      name: parties.displayName,
      customerPartyId: jobs.customerPartyId,
      scope: jobs.scope,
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
  const startedAtDesk = (row.scope as Record<string, unknown> | null)?.[STARTED_AT_DESK] === true;
  const [another] = startedAtDesk
    ? await scope.tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            eq(jobs.businessId, scope.businessId),
            eq(jobs.customerPartyId, row.customerPartyId),
            ne(jobs.id, jobId),
          ),
        )
        .limit(1)
    : [];
  const standing = await loadManualStanding(scope, jobId);
  const version = standing?.version ?? null;
  const town = (row.address as { town?: unknown } | null)?.town;
  // K6: the price writer refuses a regulated quote made on site, so the card must not offer to price it.
  const [regulated] = await scope.tx
    .select({ regulated: siteQuotes.regulated })
    .from(siteQuotes)
    .where(and(eq(siteQuotes.businessId, scope.businessId), eq(siteQuotes.jobId, jobId)));
  const open = manualQuoteOpen(row) && !regulated?.regulated;
  const scoped = (row.scope as { lines?: unknown[] } | null)?.lines?.length;
  const file = handy && open && !version && !scoped ? (await caseFileOfJob(scope, jobId))?.file : null;
  return {
    jobId,
    available: open,
    customer: {
      name: row.name,
      area: areaOf({
        line1: null,
        line2: null,
        town: typeof town === 'string' && town ? town : null,
        postcode: row.postcode,
      }),
    },
    ...(startedAtDesk ? { openedFor: another ? ('past' as const) : ('new' as const) } : {}),
    tenant: tenant?.name ?? null,
    quote: !version ? 'none' : (await lastSentQuote(scope, standing!.quoteId)) ? 'sent' : 'draft',
    unopened: open && (await sentAndUnopenedIn(scope, jobId)),
    versionId: version?.id ?? null,
    jobs: version ? manualQuoteJobsOf(version) : [],
    emergency: (version?.pricing as { emergencyRate?: unknown } | null | undefined)?.emergencyRate != null,
    emergencyRate: await loadEmergencyRate(scope),
    handyFills: handy && open,
    handyDrafts: handy && open && !version && (!!scoped || (!!file && customerHasBeenInTouch(file))),
  };
}
