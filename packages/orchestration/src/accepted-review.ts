/** One soft assistance deadline: accepted work left unreviewed reaches Ben after two office hours. */
import { partyActor, systemActor } from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { raiseException } from '@handy-os/desk';
import { addWorkingMinutes, isWithinClock, nextWorkingSlot, OFFICE_HOURS } from '@handy-os/scheduling';
import { and, eq, gte, isNull, or } from 'drizzle-orm';

export async function reviewAcceptedAssignment(
  scope: BusinessScope,
  assignmentId: string,
  now: Date,
): Promise<'held' | 'skipped' | 'deferred'> {
  const { assignments, jobs, quotes, quoteVersions } = schema;
  const [lead] = await scope.tx
    .select({
      id: assignments.id,
      jobId: jobs.id,
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      assignedAt: assignments.assignedAt,
      contractorPartyId: assignments.contractorPartyId,
    })
    .from(assignments)
    .innerJoin(jobs, and(eq(jobs.businessId, assignments.businessId), eq(jobs.id, assignments.jobId)))
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.id, assignmentId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .for('update');
  if (!lead || lead.closedAt || !['enquiry', 'scoping', 'quoted'].includes(lead.stage)) return 'skipped';
  const key = `held:assignment_review:${lead.id}`;
  const [reminded] = await scope.tx
    .select({ resolvedAt: schema.exceptions.resolvedAt })
    .from(schema.exceptions)
    .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.publicKey, key)))
    .limit(1);
  if (reminded) return reminded.resolvedAt ? 'skipped' : 'held';
  const dueAt = addWorkingMinutes(lead.assignedAt, 120, OFFICE_HOURS);
  if (now < dueAt || !isWithinClock(now, OFFICE_HOURS)) {
    const runAt = nextWorkingSlot(now < dueAt ? dueAt : now, OFFICE_HOURS);
    await enqueueJob(scope, {
      type: 'assignment.review',
      payload: { assignmentId },
      dedupeKey: `assignment.review:${assignmentId}:${runAt.toISOString()}`,
      runAt,
    });
    return 'deferred';
  }
  const by = partyActor(lead.contractorPartyId);
  const [reviewed] = await scope.tx
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .innerJoin(
      quotes,
      and(eq(quotes.businessId, quoteVersions.businessId), eq(quotes.id, quoteVersions.quoteId)),
    )
    .where(
      and(
        eq(quoteVersions.businessId, scope.businessId),
        eq(quotes.jobId, lead.jobId),
        or(
          and(eq(quoteVersions.approvedBy, by), gte(quoteVersions.approvedAt, lead.assignedAt)),
          and(eq(quoteVersions.createdBy, by), gte(quoteVersions.createdAt, lead.assignedAt)),
        ),
      ),
    )
    .limit(1);
  if (reviewed) return 'skipped';
  await raiseException(scope, {
    jobId: lead.jobId,
    kind: 'held',
    reason: 'accepted_offer_review',
    key,
    context: {},
    by: systemActor('assignment_review'),
    at: dueAt,
  });
  return 'held';
}
