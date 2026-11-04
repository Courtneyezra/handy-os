/** Collect queue work alongside desk turns in synthetic runners; production never installs this collector. */
import { schema, withBusiness, type Database } from '@handy-os/db';
import { span, withTrace, withTraceAttributes, type TraceCollector } from '@handy-os/telemetry';
import type { QueueHandlers, QueueWork } from '@handy-os/worker';
import { and, eq } from 'drizzle-orm';

export function tracedQueue(handlers: QueueHandlers, db: Database, trace: TraceCollector): QueueHandlers {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      async (work: QueueWork, now: Date) => {
        const payload = work.payload as Record<string, unknown>;
        let caseId = typeof payload.caseFileId === 'string' ? payload.caseFileId : undefined;
        if (!caseId && typeof payload.jobId === 'string') {
          const jobId = payload.jobId;
          caseId = await withBusiness(db, { businessId: work.businessId }, async (scope) => {
            const [file] = await scope.tx
              .select({ id: schema.caseFiles.id })
              .from(schema.caseFiles)
              .where(
                and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.jobId, jobId)),
              )
              .limit(1);
            return file?.id;
          });
        }
        return withTrace(trace, () =>
          withTraceAttributes({ businessId: work.businessId, caseId }, () =>
            span(
              'workflow',
              name,
              () => (handler as (work: QueueWork, now: Date) => Promise<unknown>)(work, now),
              { metadata: { queueId: work.id, attempt: work.attempt, ...(caseId ? { caseId } : {}) } },
            ),
          ),
        );
      },
    ]),
  ) as QueueHandlers;
}
