import { REPAIR_ACTION_CAPABILITY, type RepairAction } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { can } from './permissions';
import { loadPrincipal } from './roles';

const { jobs, properties, roleAssignments } = schema;

export type RepairAuthority =
  | { allowed: true }
  | { allowed: false; reason: 'no_such_party' | 'no_such_job' | 'no_role' | 'not_their_home' };

/**
 * Whether a person may take an action on a repair, read live at the moment of the action: their
 * roles now, and for a landlord or manager whether the repair's home still names them now.
 *
 * It never reads the job's customer. That is who pays, a retained contractual fact; a manager whose
 * role or home was taken away still pays for a job they started, and must lose the right to approve,
 * change, cancel, see the evidence and sign off at once. Staff roles carry their rights business-wide.
 */
export async function repairAuthority(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  action: RepairAction,
): Promise<RepairAuthority> {
  // The job must be this business's before anything is allowed, staff included.
  const [home] = await scope.tx
    .select({ owner: properties.ownerPartyId, manager: properties.managingPartyId, job: jobs.id })
    .from(jobs)
    .leftJoin(properties, and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)))
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!home) return { allowed: false, reason: 'no_such_job' };
  const principal = await loadPrincipal(scope, partyId);
  if (!principal) return { allowed: false, reason: 'no_such_party' };
  if (!can(principal, REPAIR_ACTION_CAPABILITY[action])) return { allowed: false, reason: 'no_role' };
  if (can(principal, 'desk.view_all')) return { allowed: true };
  // A home with a manager is run by the manager; the owner acts through them.
  const holder = home.manager ?? home.owner;
  return holder === partyId ? { allowed: true } : { allowed: false, reason: 'not_their_home' };
}

/**
 * `repairAuthority` for a send that is about to leave: the person's role rows and the home's row are
 * share-locked first, so a revocation or a change of manager still in flight finishes before this
 * reads, and one that comes after waits for this transaction. Use it only at that last step: it
 * holds the locks to the end of the transaction.
 */
export async function repairAuthorityForSend(
  scope: BusinessScope,
  partyId: string,
  jobId: string,
  action: RepairAction,
): Promise<RepairAuthority> {
  await scope.tx
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(and(eq(roleAssignments.businessId, scope.businessId), eq(roleAssignments.partyId, partyId)))
    .orderBy(roleAssignments.id)
    .for('share');
  await scope.tx
    .select({ id: properties.id })
    .from(jobs)
    .innerJoin(
      properties,
      and(eq(properties.businessId, jobs.businessId), eq(properties.id, jobs.propertyId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)))
    .for('share', { of: properties });
  return repairAuthority(scope, partyId, jobId, action);
}
