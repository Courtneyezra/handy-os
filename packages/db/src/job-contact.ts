/**
 * Who a job is about beside who pays for it. On a tenant's repair the job's customer is the landlord
 * and the tenant is the person Handy talks to about the visit; on every other job they are the same.
 * Prices, links and money go to `customerPartyId`; calls, visit messages and the conversation about
 * the work go to the contact. A landlord's own job at a let home gains its tenant once it is booked
 * (`job.tenant_noted`): they are the contact, but nobody reported it.
 */
import { and, eq, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { events, jobs } from './schema';
import type { BusinessScope } from './client';

export const jobContactPartyId: SQL<string> = sql<string>`coalesce(${jobs.tenantPartyId}, ${jobs.customerPartyId})`;

export const contactOfJob = (job: { customerPartyId: string; tenantPartyId: string | null }): string =>
  job.tenantPartyId ?? job.customerPartyId;

/** The jobs a person pays for or is the tenant of. */
export const jobInvolves = (partyId: string | SQLWrapper): SQL =>
  or(eq(jobs.customerPartyId, partyId), eq(jobs.tenantPartyId, partyId))!;

/**
 * Whether a job is a repair a tenant reported, which its customer, the landlord, pays for. A chat
 * names who it is with as `readerPartyId`: on a landlord's own job whose tenant was only noted for
 * the visit, anyone but its customer is still answered as on a tenant's repair, so no price of the
 * landlord's reaches them.
 */
export async function isTenantsRepair(
  scope: BusinessScope,
  jobId: string,
  readerPartyId?: string,
): Promise<boolean> {
  const [job] = await scope.tx
    .select({ tenantPartyId: jobs.tenantPartyId, customerPartyId: jobs.customerPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job?.tenantPartyId) return false;
  if (!(await tenantWasNoted(scope, jobId))) return true;
  return readerPartyId !== undefined && readerPartyId !== job.customerPartyId;
}

/** Whether a job's tenant was put on it for the visit, rather than being the one who reported it. */
export async function tenantWasNoted(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [noted] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, jobId),
        eq(events.type, 'job.tenant_noted'),
      ),
    )
    .limit(1);
  return !!noted;
}
