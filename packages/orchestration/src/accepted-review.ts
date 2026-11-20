/**
 * One soft assistance deadline: accepted work left unreviewed after two office hours is the
 * handyman's first. He is nudged to review it, and Ben has the card only if it is still unreviewed
 * two office hours after that nudge (the founder's decision of 18 Nov 2026, ruling 248).
 */
import { loadCurrentQuoteVersions } from '@handy-os/quoting';
import { systemActor } from '@handy-os/contracts';
import { enqueueJob, schema, type BusinessScope } from '@handy-os/db';
import { handymanFirstDue, nudgeHandyman } from '@handy-os/comms';
import { raiseException } from '@handy-os/desk';
import { addWorkingMinutes, isWithinClock, nextWorkingSlot, OFFICE_HOURS } from '@handy-os/scheduling';
import { and, eq, gte, isNull, like, or } from 'drizzle-orm';

export async function reviewAcceptedAssignment(
  scope: BusinessScope,
  assignmentId: string,
  now: Date,
): Promise<'held' | 'skipped' | 'deferred' | 'nudged'> {
  const { assignments, jobs, quotes, quoteVersions } = schema;
  const [assignment] = await scope.tx
    .select({ jobId: assignments.jobId })
    .from(assignments)
    .where(and(eq(assignments.businessId, scope.businessId), eq(assignments.id, assignmentId)));
  if (!assignment) return 'skipped';
  const [job] = await scope.tx
    .select({ id: jobs.id, stage: jobs.stage, closedAt: jobs.closedAt, scopeVersion: jobs.scopeVersion })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, assignment.jobId)))
    .for('no key update');
  if (!job) return 'skipped';
  const [lead] = await scope.tx
    .select({
      id: assignments.id,
      offerId: assignments.offerId,
      jobId: assignments.jobId,
      assignedAt: assignments.assignedAt,
      contractorPartyId: assignments.contractorPartyId,
    })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.id, assignmentId),
        eq(assignments.jobId, job.id),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    )
    .for('update');
  if (!lead || job.closedAt || !['enquiry', 'scoping', 'quoted'].includes(job.stage)) return 'skipped';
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
  if (lead.offerId) {
    const current = (await loadCurrentQuoteVersions(scope, [job.id])).get(job.id);
    if (
      current?.status === 'approved' &&
      current.approvedBy === 'agent:sku-auto-send' &&
      current.scopeVersion === job.scopeVersion
    ) {
      const [made] = await scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.subjectId, lead.offerId),
            eq(schema.events.type, 'offer.made'),
          ),
        );
      if ((made?.payload as { quoteVersionId?: string } | undefined)?.quoteVersionId === current.id)
        return 'skipped';
    }
  }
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
          and(like(quoteVersions.approvedBy, 'party:%'), gte(quoteVersions.approvedAt, lead.assignedAt)),
          and(like(quoteVersions.createdBy, 'party:%'), gte(quoteVersions.createdAt, lead.assignedAt)),
        ),
      ),
    )
    .limit(1);
  if (reviewed) return 'skipped';
  // His first: the nudge at two office hours, and Ben's card two office hours after it.
  const backstopAt = handymanFirstDue(dueAt, OFFICE_HOURS);
  if (now < backstopAt) {
    await nudgeHandyman(
      scope,
      {
        jobId: lead.jobId,
        contractorPartyId: lead.contractorPartyId,
        kind: 'review_waiting',
        subjectId: lead.id,
        key: `assignment_review:${lead.id}`,
      },
      now,
    );
    await enqueueJob(scope, {
      type: 'assignment.review',
      payload: { assignmentId },
      dedupeKey: `assignment.review:${assignmentId}:${backstopAt.toISOString()}`,
      runAt: backstopAt,
    });
    return 'nudged';
  }
  await raiseException(scope, {
    jobId: lead.jobId,
    kind: 'held',
    reason: 'accepted_offer_review',
    key,
    context: {},
    by: systemActor('assignment_review'),
    at: backstopAt,
  });
  return 'held';
}
