/** Collect queue work alongside desk turns in synthetic runners; production never installs this collector. */
import { schema, withBusiness, type Database } from '@handy-os/db';
import { span, withTrace, withTraceAttributes, type TraceCollector } from '@handy-os/telemetry';
import type { QueueHandlers, QueueWork } from '@handy-os/worker';
import { and, eq } from 'drizzle-orm';

export function tracedDeskPass<Args extends unknown[], Result>(
  trace: TraceCollector,
  pass: (...args: Args) => Result,
): (...args: Args) => Result {
  return (...args) => withTrace(trace, () => pass(...args));
}

export function tracedQueue(handlers: QueueHandlers, db: Database, trace: TraceCollector): QueueHandlers {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      async (work: QueueWork, now: Date) => {
        const payload = work.payload as Record<string, unknown>;
        let caseId = typeof payload.caseFileId === 'string' ? payload.caseFileId : undefined;
        if (
          !caseId &&
          ['jobId', 'versionId', 'checkoutId', 'assignmentId'].some((key) => typeof payload[key] === 'string')
        ) {
          caseId = await withBusiness(db, { businessId: work.businessId }, async (scope) => {
            let jobId = typeof payload.jobId === 'string' ? payload.jobId : undefined;
            if (!jobId && typeof payload.versionId === 'string') {
              const [quote] = await scope.tx
                .select({ jobId: schema.quotes.jobId })
                .from(schema.quoteVersions)
                .innerJoin(
                  schema.quotes,
                  and(
                    eq(schema.quotes.businessId, schema.quoteVersions.businessId),
                    eq(schema.quotes.id, schema.quoteVersions.quoteId),
                  ),
                )
                .where(
                  and(
                    eq(schema.quoteVersions.businessId, scope.businessId),
                    eq(schema.quoteVersions.id, payload.versionId),
                  ),
                )
                .limit(1);
              jobId = quote?.jobId;
            }
            for (const [key, table] of [
              ['checkoutId', schema.checkouts],
              ['assignmentId', schema.assignments],
            ] as const) {
              const reference = payload[key];
              if (jobId || typeof reference !== 'string') continue;
              const [row] = await scope.tx
                .select({ jobId: table.jobId })
                .from(table)
                .where(and(eq(table.businessId, scope.businessId), eq(table.id, reference)))
                .limit(1);
              jobId = row?.jobId;
            }
            if (!jobId) return undefined;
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
