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
        let eventId: string | undefined;
        let caseId = typeof payload.caseFileId === 'string' ? payload.caseFileId : undefined;
        if (
          !caseId &&
          [
            'jobId',
            'versionId',
            'checkoutId',
            'assignmentId',
            'offerId',
            'turnId',
            'invoiceId',
            'exceptionId',
            'bridgeId',
            'documentId',
          ].some((key) => typeof payload[key] === 'string')
        ) {
          const attribution = await withBusiness(db, { businessId: work.businessId }, async (scope) => {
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
              ['offerId', schema.offers],
              ['invoiceId', schema.invoices],
              ['documentId', schema.documents],
            ] as const) {
              const reference = payload[key];
              if (jobId || typeof reference !== 'string') continue;
              const [row] = await scope.tx
                .select({ jobId: table.jobId })
                .from(table)
                .where(and(eq(table.businessId, scope.businessId), eq(table.id, reference)))
                .limit(1);
              jobId = row?.jobId ?? undefined;
            }
            let conversationId: string | null | undefined;
            for (const [key, table] of [
              ['turnId', schema.turns],
              ['exceptionId', schema.exceptions],
              ['bridgeId', schema.bridgeCalls],
            ] as const) {
              const reference = payload[key];
              if (jobId || typeof reference !== 'string') continue;
              const [row] = await scope.tx
                .select({ jobId: table.jobId, conversationId: table.conversationId })
                .from(table)
                .where(and(eq(table.businessId, scope.businessId), eq(table.id, reference)))
                .limit(1);
              jobId = row?.jobId ?? undefined;
              conversationId = row?.conversationId;
            }
            if (!jobId && !conversationId && typeof payload.documentId === 'string') {
              const [call] = await scope.tx
                .select({ conversationId: schema.calls.conversationId })
                .from(schema.calls)
                .where(
                  and(
                    eq(schema.calls.businessId, scope.businessId),
                    eq(schema.calls.recordingDocumentId, payload.documentId),
                  ),
                )
                .limit(1);
              conversationId = call?.conversationId;
              if (!conversationId) {
                const [bridge] = await scope.tx
                  .select({
                    jobId: schema.bridgeCalls.jobId,
                    conversationId: schema.bridgeCalls.conversationId,
                  })
                  .from(schema.bridgeCalls)
                  .where(
                    and(
                      eq(schema.bridgeCalls.businessId, scope.businessId),
                      eq(schema.bridgeCalls.recordingDocumentId, payload.documentId),
                    ),
                  )
                  .limit(1);
                jobId = bridge?.jobId ?? undefined;
                conversationId = bridge?.conversationId;
              }
            }
            if (jobId || conversationId) {
              const [file] = await scope.tx
                .select({ id: schema.caseFiles.id })
                .from(schema.caseFiles)
                .where(
                  and(
                    eq(schema.caseFiles.businessId, scope.businessId),
                    jobId
                      ? eq(schema.caseFiles.jobId, jobId)
                      : eq(schema.caseFiles.conversationId, conversationId as string),
                  ),
                )
                .limit(1);
              if (file) return { caseId: file.id };
            }
            if (conversationId || typeof payload.turnId === 'string') {
              const [event] = await scope.tx
                .select({ id: schema.events.id })
                .from(schema.events)
                .innerJoin(
                  schema.turns,
                  and(
                    eq(schema.turns.businessId, schema.events.businessId),
                    eq(schema.turns.id, schema.events.subjectId),
                  ),
                )
                .where(
                  and(
                    eq(schema.events.businessId, scope.businessId),
                    eq(schema.events.subjectTable, 'turns'),
                    eq(schema.events.type, 'turn.recorded'),
                    typeof payload.turnId === 'string'
                      ? eq(schema.turns.id, payload.turnId)
                      : eq(schema.turns.conversationId, conversationId as string),
                  ),
                )
                .limit(1);
              return { eventId: event?.id };
            }
            return undefined;
          });
          caseId = attribution?.caseId;
          eventId = attribution?.eventId;
        }
        return withTrace(trace, () =>
          withTraceAttributes({ businessId: work.businessId, caseId, eventId }, () =>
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
