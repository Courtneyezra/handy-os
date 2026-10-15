/** The media review deadline is durable queue work; an unanswered review moves to the founder. */
import { systemActor } from '@handy-os/contracts';
import {
  enqueueJob,
  queueSchema,
  schema,
  withBusiness,
  type Database,
  type BusinessContext,
} from '@handy-os/db';
import { and, asc, eq, isNull, notExists, sql } from 'drizzle-orm';
import {
  CUSTOMER_MEDIA_REVIEW_MS,
  loadCaseFile,
  listOpenExceptions,
  noteOnItem,
  raisePriority,
  raiseException,
  resolveException,
  saveCaseFile,
} from '@handy-os/desk';

export function mediaReviewDue(
  db: Database,
  context: BusinessContext,
  payload: { caseFileId: string; itemId: string },
  now: Date,
) {
  return withBusiness(db, context, async (scope) => {
    const key = `held:customer_media_review:${payload.itemId}`;
    if (!(await listOpenExceptions(scope)).some((row) => row.key === key)) return;
    const stored = await loadCaseFile(scope, payload.caseFileId);
    const item = stored?.file.held.find(
      (item) => item.id === payload.itemId && item.reason.startsWith('customer_media_review:'),
    );
    if (!stored || !item) return;
    const due = new Date(new Date(item.since).getTime() + CUSTOMER_MEDIA_REVIEW_MS);
    if (now < due) throw new Error('media review deadline has not passed');
    const by = systemActor('media_review');
    raisePriority(stored.file, item.id);
    noteOnItem(stored.file, item.id, {
      note: 'The media review deadline passed; the founder must arrange a review or contact the customer.',
    });
    await resolveException(scope, {
      key: `held:customer_media_review:${item.id}`,
      resolution: 'cleared',
      by,
      at: now,
    });
    await raiseException(scope, {
      kind: 'held',
      key: `held:customer_media_review_overdue:${item.id}`,
      reason: 'customer_media_review_overdue',
      jobId: stored.jobId,
      conversationId: stored.conversationId,
      urgency: 85,
      assignee: 'founder',
      context: { reviewDueAt: due.toISOString() },
      by,
      at: now,
    });
    await saveCaseFile(scope, stored, { by, now });
  });
}

export function reconcileMediaReviews(db: Database, context: BusinessContext, now: Date) {
  return withBusiness(db, context, async (scope) => {
    const { exceptions, caseFiles } = schema;
    const { queueJobs } = queueSchema;
    const rows = await scope.tx
      .select({ caseFileId: caseFiles.id, key: exceptions.publicKey })
      .from(exceptions)
      .innerJoin(
        caseFiles,
        and(
          eq(caseFiles.businessId, exceptions.businessId),
          eq(caseFiles.conversationId, exceptions.conversationId),
        ),
      )
      .where(
        and(
          eq(exceptions.businessId, scope.businessId),
          eq(exceptions.reason, 'customer_media_review'),
          isNull(exceptions.resolvedAt),
          eq(caseFiles.isOpen, true),
          notExists(
            scope.tx
              .select({ id: queueJobs.id })
              .from(queueJobs)
              .where(
                and(
                  eq(queueJobs.businessId, scope.businessId),
                  eq(
                    queueJobs.dedupeKey,
                    sql`replace(${exceptions.publicKey}, 'held:customer_media_review:', 'media.review_due:')`,
                  ),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(exceptions.raisedAt), asc(exceptions.id))
      .limit(25);
    for (const row of rows) {
      const stored = await loadCaseFile(scope, row.caseFileId);
      const item = stored?.file.held.find(
        (held) =>
          held.reason.startsWith('customer_media_review:') &&
          row.key === `held:customer_media_review:${held.id}`,
      );
      if (!item) continue;
      await enqueueJob(
        scope,
        {
          type: 'media.review_due',
          payload: { caseFileId: row.caseFileId, itemId: item.id },
          dedupeKey: `media.review_due:${item.id}`,
          runAt: new Date(new Date(item.since).getTime() + CUSTOMER_MEDIA_REVIEW_MS),
        },
        now,
      );
    }
  });
}
