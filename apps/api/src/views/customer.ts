/**
 * One customer for the desk: how to reach them, their jobs, and what has happened across those jobs
 * and to them, newest first. Read-only. The timeline is the event record's types and times; an event
 * carries no words a person wrote, so none are here.
 */
import type { DeskCustomerView, EventActorKind } from '@handy-os/contracts';
import { jobContactPartyId, jobInvolves, schema, type BusinessScope } from '@handy-os/db';
import { ignoredSenderOf } from '@handy-os/desk';
import { addressesOfParty } from '@handy-os/identity';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';

const { events, jobs, objectives, parties, roleAssignments } = schema;

/** The most events one customer's timeline carries: the newest are kept. */
const TIMELINE_LIMIT = 300;
const ACTOR_KINDS: Record<string, EventActorKind> = { party: 'person', agent: 'agent', system: 'system' };

export async function deskCustomer(scope: BusinessScope, partyId: string): Promise<DeskCustomerView | null> {
  const [person] = await scope.tx
    .select({ name: parties.displayName })
    .from(parties)
    .where(and(eq(parties.businessId, scope.businessId), eq(parties.id, partyId)));
  if (!person) return null;

  const theirs = await scope.tx
    .select({ jobId: jobs.id, title: objectives.title, stage: jobs.stage, createdAt: jobs.createdAt })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), jobInvolves(partyId)))
    .orderBy(desc(jobs.createdAt));
  // Someone with no job is still a customer while they hold no role here: an enquiry not yet a job.
  // This read is not a way to look up staff or handymen.
  if (!theirs.length) {
    const [role] = await scope.tx
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .where(
        and(
          eq(roleAssignments.businessId, scope.businessId),
          eq(roleAssignments.partyId, partyId),
          isNull(roleAssignments.revokedAt),
        ),
      )
      .limit(1);
    if (role) return null;
  }
  const jobIds = theirs.map((job) => job.jobId);
  const ignored = await ignoredSenderOf(scope, partyId);

  const recorded = await scope.tx
    .select({
      id: events.id,
      type: events.type,
      occurredAt: events.occurredAt,
      actor: events.actor,
      jobId: events.jobId,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        jobIds.length
          ? or(inArray(events.jobId, jobIds), eq(events.partyId, partyId))
          : eq(events.partyId, partyId),
      ),
    )
    // By when it happened, as Ben reads it; the record's own order settles events of one moment.
    .orderBy(desc(events.occurredAt), desc(events.seq))
    .limit(TIMELINE_LIMIT);

  return {
    partyId,
    name: person.name,
    contact: (await addressesOfParty(scope, partyId)).map(({ kind, value }) => ({ kind, value })),
    ...(ignored ? { ignored: { addresses: ignored.addresses, since: ignored.since.toISOString() } } : {}),
    jobs: theirs.map((job) => ({ ...job, createdAt: job.createdAt.toISOString() })),
    timeline: recorded.map((event) => ({
      id: event.id,
      type: event.type,
      at: event.occurredAt.toISOString(),
      actor: ACTOR_KINDS[event.actor.split(':')[0] ?? ''] ?? 'system',
      jobId: event.jobId,
    })),
  };
}

/** The person a job names: its customer, or on a tenant's repair the tenant. */
export async function deskJobCustomer(scope: BusinessScope, jobId: string): Promise<DeskCustomerView | null> {
  const [job] = await scope.tx
    .select({ partyId: jobContactPartyId })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job ? deskCustomer(scope, job.partyId) : null;
}
