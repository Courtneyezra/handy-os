/** Complete job event record, including older writes that omitted events.job_id. */
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { isUuid, type EventPayload } from '@handy-os/contracts';
import { schema, type BusinessScope } from '@handy-os/db';

/** A timeline exposes referenced ids only, never the erasable prose behind them. */
export function eventPayloadIds(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === 'string' && isUuid(value)) out[key] = value;
    else if (Array.isArray(value)) {
      const ids = value.filter((v): v is string => typeof v === 'string' && isUuid(v));
      if (ids.length) out[key] = ids;
    } else if (value && typeof value === 'object') {
      const ids = eventPayloadIds(value);
      if (Object.keys(ids).length) out[key] = ids;
    }
  }
  return out;
}

export async function readJobEvents(scope: BusinessScope, jobId: string) {
  const [job] = await scope.tx
    .select({ id: schema.jobs.id, objectiveId: schema.jobs.objectiveId })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  if (!job) return null;
  const subjects = new Set([jobId, job.objectiveId]);
  // Only job-owned rows enter this closure. Shared parties, properties and settings do not pull in
  // unrelated jobs' history, even when an event's payload mentions the same customer.
  const owned = [
    schema.quotes,
    schema.caseFiles,
    schema.turns,
    schema.offers,
    schema.assignments,
    schema.bookings,
    schema.tasks,
    schema.documents,
    schema.exceptions,
    schema.invoices,
    schema.payments,
    schema.checkouts,
    schema.bridgeCalls,
    schema.maskedSessions,
    schema.estimateAdjustments,
    schema.jobCompletions,
    schema.extraWork,
    schema.ledgerEntries,
    schema.ledgerPostings,
    schema.payouts,
  ];
  for (const table of owned) {
    const ids = await scope.tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.businessId, scope.businessId), eq(table.jobId, jobId)));
    for (const row of ids) subjects.add(row.id);
  }
  const quoteIds = await scope.tx
    .select({ id: schema.quotes.id })
    .from(schema.quotes)
    .where(and(eq(schema.quotes.businessId, scope.businessId), eq(schema.quotes.jobId, jobId)));
  if (quoteIds.length) {
    const versions = await scope.tx
      .select({ id: schema.quoteVersions.id })
      .from(schema.quoteVersions)
      .where(
        and(
          eq(schema.quoteVersions.businessId, scope.businessId),
          inArray(
            schema.quoteVersions.quoteId,
            quoteIds.map((q) => q.id),
          ),
        ),
      );
    for (const row of versions) subjects.add(row.id);
    if (versions.length) {
      const lines = await scope.tx
        .select({ id: schema.quoteLines.id })
        .from(schema.quoteLines)
        .where(
          and(
            eq(schema.quoteLines.businessId, scope.businessId),
            inArray(
              schema.quoteLines.quoteVersionId,
              versions.map((v) => v.id),
            ),
          ),
        );
      for (const row of lines) subjects.add(row.id);
    }
  }
  const read = () =>
    scope.tx
      .select({
        id: schema.events.id,
        type: schema.events.type,
        actor: schema.events.actor,
        subject: schema.events.subjectTable,
        subjectId: schema.events.subjectId,
        jobId: schema.events.jobId,
        at: schema.events.occurredAt,
        payload: schema.events.payload,
      })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          or(eq(schema.events.jobId, jobId), inArray(schema.events.subjectId, [...subjects])),
        ),
      )
      .orderBy(asc(schema.events.seq));
  const rows = await read();
  // Decision rationale rows have their own subjects and sometimes no job_id. Read them with the
  // record rather than scanning all of the business's unrelated events.
  for (const row of rows)
    if (row.type === 'agent.decided' || row.type === 'router.decided') {
      const id = (row.payload as { decisionId?: string }).decisionId;
      if (id) subjects.add(id);
    }
  const complete = subjects.size ? await read() : rows;
  return {
    events: complete.map((row) => ({
      id: row.id,
      type: row.type,
      actor: row.actor,
      subject: row.subject,
      subjectId: row.subjectId,
      at: row.at.toISOString(),
      payload: eventPayloadIds(row.payload),
      ...(row.type === 'quote.auto_send_decided'
        ? {
            decision: {
              eligible: (row.payload as EventPayload<'quote.auto_send_decided'>).eligible,
              reasons: (row.payload as EventPayload<'quote.auto_send_decided'>).reasons,
              reviewSample: (row.payload as EventPayload<'quote.auto_send_decided'>).reviewSample,
            },
          }
        : {}),
    })),
  };
}
