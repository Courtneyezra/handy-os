/**
 * Who a job is about beside who pays for it. On a tenant's repair the job's customer is the landlord
 * and the tenant is the person Handy talks to about the visit; on every other job they are the same.
 * Prices, links and money go to `customerPartyId`; calls, visit messages and the conversation about
 * the work go to the contact.
 */
import { and, eq, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { jobs } from './schema';
import type { BusinessScope } from './client';

export const jobContactPartyId: SQL<string> = sql<string>`coalesce(${jobs.tenantPartyId}, ${jobs.customerPartyId})`;

export const contactOfJob = (job: { customerPartyId: string; tenantPartyId: string | null }): string =>
  job.tenantPartyId ?? job.customerPartyId;

/** The jobs a person pays for or is the tenant of. */
export const jobInvolves = (partyId: string | SQLWrapper): SQL =>
  or(eq(jobs.customerPartyId, partyId), eq(jobs.tenantPartyId, partyId))!;

/** Whether a job is a repair a tenant reported, which its customer, the landlord, pays for. */
export async function isTenantsRepair(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ tenantPartyId: jobs.tenantPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return Boolean(job?.tenantPartyId);
}
