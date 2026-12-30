/** Full synthetic journey evidence for the local bench and scripted or live evaluation runners. */
import { schema, withBusiness, type Database } from '@handy-os/db';
import { loadCaseFile, readDecisionLog, type CaseFile, type DecisionLogEntry } from '@handy-os/desk';
import { and, eq, inArray, or } from 'drizzle-orm';
import type { TraceCollector, TraceSpan } from '@handy-os/telemetry';

export interface InspectionState {
  cases: { id: string; revision: number; file: CaseFile; decisions: DecisionLogEntry[] }[];
  messages: {
    id: string;
    at: string;
    direction: string;
    body: string;
    channel: string;
    status: string;
    runId: string | null;
    deliveryId: string | null;
    deliveryReceipts: (typeof schema.turns.$inferSelect)['deliveryReceipts'];
  }[];
  quotes: {
    version: typeof schema.quoteVersions.$inferSelect;
    lines: (typeof schema.quoteLines.$inferSelect)[];
  }[];
  eventIds: string[];
}
export interface JourneyInspection {
  schema: 'handy.journey.v1';
  customer: string;
  coverage: { complete: boolean; droppedSpans: number; missingParentIds?: string[] };
  checkpoints: { n: number; spanCursor: number; state: InspectionState; error: string | null }[];
  spans: TraceSpan[];
}

/**
 * The decisions a checkpoint recorded: those on its cases that the checkpoint before it did not
 * have, as the turn checks (`skill:`, `tool:`) read them off a turn.
 */
export function decisionsAt(inspection: JourneyInspection, n: number) {
  const seen = new Set(
    (inspection.checkpoints.find((c) => c.n === n - 1)?.state.cases ?? []).flatMap((c) =>
      c.decisions.map((d) => d.decisionId),
    ),
  );
  return (inspection.checkpoints.find((c) => c.n === n)?.state.cases ?? [])
    .flatMap((c) => c.decisions)
    .filter((d) => !seen.has(d.decisionId))
    .map((d) => ({ agent: d.agent, skill: d.skill, tool: d.tool }));
}

/** Synthetic identities are a hard boundary on the full inspector, including exports. */
export function syntheticPhone(phone: string): boolean {
  return /^\+447700900\d{3}$/.test(phone);
}
export function emptyInspection(customer: string): JourneyInspection {
  if (!syntheticPhone(customer)) throw new TypeError('the full inspector requires a synthetic customer');
  return {
    schema: 'handy.journey.v1',
    customer,
    coverage: { complete: true, droppedSpans: 0 },
    checkpoints: [],
    spans: [],
  };
}

export async function inspectState(
  db: Database,
  businessId: string,
  phone: string,
): Promise<InspectionState> {
  if (!syntheticPhone(phone)) throw new TypeError('the full inspector requires a synthetic customer');
  return withBusiness(db, { businessId }, async (scope) => {
    const t = schema;
    const [identity] = await scope.tx
      .select()
      .from(t.partyIdentifiers)
      .where(
        and(
          eq(t.partyIdentifiers.businessId, businessId),
          eq(t.partyIdentifiers.value, phone),
          eq(t.partyIdentifiers.kind, 'phone_e164'),
        ),
      );
    if (!identity) return { cases: [], messages: [], quotes: [], eventIds: [] };
    const files = await scope.tx
      .select()
      .from(t.caseFiles)
      .where(and(eq(t.caseFiles.businessId, businessId), eq(t.caseFiles.partyId, identity.partyId)))
      .orderBy(t.caseFiles.openedAt, t.caseFiles.id);
    const cases: InspectionState['cases'] = [];
    for (const file of files) {
      const stored = await loadCaseFile(scope, file.id);
      if (stored)
        cases.push({
          id: file.id,
          revision: file.revision,
          file: stored.file,
          decisions: await readDecisionLog(scope, file.id),
        });
    }
    const rows = await scope.tx
      .select({
        id: t.turns.id,
        at: t.turns.occurredAt,
        direction: t.turns.direction,
        body: t.turns.body,
        channel: t.turns.channel,
        status: t.turns.status,
        runId: t.turns.runId,
        deliveryId: t.turns.deliveryId,
        deliveryReceipts: t.turns.deliveryReceipts,
      })
      .from(t.turns)
      .innerJoin(
        t.conversations,
        and(
          eq(t.conversations.businessId, t.turns.businessId),
          eq(t.conversations.id, t.turns.conversationId),
        ),
      )
      .leftJoin(
        t.events,
        and(
          eq(t.events.businessId, t.turns.businessId),
          eq(t.events.subjectId, t.turns.id),
          eq(t.events.subjectTable, 'turns'),
          eq(t.events.type, 'turn.recorded'),
        ),
      )
      .where(and(eq(t.turns.businessId, businessId), eq(t.conversations.partyId, identity.partyId)))
      // A simulated clock (and a burst) can stamp several sends alike. The event sequence retains wire order.
      .orderBy(t.turns.occurredAt, t.events.seq, t.turns.id);
    const messages = rows.map((m) => ({ ...m, at: m.at.toISOString() }));
    const versions = await scope.tx
      .select({ version: t.quoteVersions })
      .from(t.quoteVersions)
      .innerJoin(
        t.quotes,
        and(eq(t.quotes.businessId, t.quoteVersions.businessId), eq(t.quotes.id, t.quoteVersions.quoteId)),
      )
      .innerJoin(t.jobs, and(eq(t.jobs.businessId, t.quotes.businessId), eq(t.jobs.id, t.quotes.jobId)))
      .where(and(eq(t.quoteVersions.businessId, businessId), eq(t.jobs.customerPartyId, identity.partyId)))
      .orderBy(t.quoteVersions.createdAt, t.quoteVersions.versionNo);
    const quotes: InspectionState['quotes'] = [];
    for (const { version } of versions) {
      const lines = await scope.tx
        .select()
        .from(t.quoteLines)
        .where(and(eq(t.quoteLines.businessId, businessId), eq(t.quoteLines.quoteVersionId, version.id)))
        .orderBy(t.quoteLines.position);
      quotes.push({ version, lines });
    }
    const subjects = [
      ...files.map((f) => f.id),
      ...files.flatMap((f) => (f.jobId ? [f.jobId] : [])),
      ...messages.map((m) => m.id),
    ];
    const events = subjects.length
      ? await scope.tx
          .select({ id: t.events.id })
          .from(t.events)
          .where(
            and(
              eq(t.events.businessId, businessId),
              or(
                inArray(t.events.subjectId, subjects),
                inArray(
                  t.events.jobId,
                  files.flatMap((f) => (f.jobId ? [f.jobId] : [])),
                ),
              ),
            ),
          )
      : [];
    return { cases, messages, quotes, eventIds: events.map((e) => e.id) };
  });
}

/** Keep only this customer's spans, with their ancestors. Unattributed spans are never assigned by time. */
export function conversationSpans(
  spans: TraceSpan[],
  state: InspectionState,
  customer?: string,
): TraceSpan[] {
  const cases = new Set(state.cases.map((c) => c.id));
  const events = new Set(state.eventIds);
  const byId = new Map(spans.map((s) => [s.id, s]));
  const selected = new Set<string>();
  for (const s of spans) {
    if (
      !(customer && s.metadata?.syntheticCustomer === customer) &&
      !cases.has(String(s.caseId ?? s.metadata?.['handy.case_id'] ?? s.metadata?.caseId)) &&
      !events.has(String(s.eventId ?? s.metadata?.['handy.event_id']))
    )
      continue;
    let at: TraceSpan | undefined = s;
    while (at && !selected.has(at.id)) {
      selected.add(at.id);
      at = at.parentId ? byId.get(at.parentId) : undefined;
    }
  }
  const children = new Map<string, string[]>();
  for (const s of spans)
    if (s.parentId) children.set(s.parentId, [...(children.get(s.parentId) ?? []), s.id]);
  const queue = spans.filter((s) => customer && s.metadata?.syntheticCustomer === customer).map((s) => s.id);
  for (let i = 0; i < queue.length; i++)
    for (const id of children.get(queue[i]!) ?? []) {
      selected.add(id);
      queue.push(id);
    }
  return spans.filter((s) => selected.has(s.id));
}

export async function captureInspection(
  inspection: JourneyInspection,
  db: Database,
  businessId: string,
  trace: TraceCollector,
  error: string | null = null,
): Promise<void> {
  const state = await inspectState(db, businessId, inspection.customer);
  const last = inspection.checkpoints.at(-1);
  if (
    last?.spanCursor !== trace.cursor ||
    last.error !== error ||
    JSON.stringify(last.state) !== JSON.stringify(state)
  )
    inspection.checkpoints.push({
      n: inspection.checkpoints.length + 1,
      spanCursor: trace.cursor,
      state,
      error,
    });
  inspection.spans = conversationSpans(trace.since(), state, inspection.customer);
  const ids = new Set(inspection.spans.map((s) => s.id));
  const missingParentIds = [
    ...new Set(inspection.spans.flatMap((s) => (s.parentId && !ids.has(s.parentId) ? [s.parentId] : []))),
  ];
  inspection.coverage = {
    ...trace.coverage,
    complete: trace.coverage.complete && !missingParentIds.length,
    missingParentIds,
  };
}

export interface TimelineRow {
  id: string;
  at: string;
  kind: string;
  title: string;
  detail: unknown;
}
/** The timestamps retain both clocks: channel times are simulated in CI; span times are execution time. */
export function inspectionTimeline(inspection: JourneyInspection): TimelineRow[] {
  const rows: TimelineRow[] = [];
  const seen = new Map<string, string>();
  const add = (row: TimelineRow) => {
    const fingerprint = JSON.stringify(row.detail);
    if (seen.get(row.id) === fingerprint) return;
    seen.set(row.id, fingerprint);
    rows.push(row);
  };
  // Checkpoint order is the causal order when a runner advances a simulated customer clock.
  for (const checkpoint of inspection.checkpoints) {
    const state = checkpoint.state;
    const messages = state.messages.filter((m) => seen.get(m.id) !== JSON.stringify(m));
    for (const m of messages.filter((m) => m.direction === 'inbound'))
      add({ id: m.id, at: m.at, kind: m.direction, title: 'Customer message', detail: m });
    for (const s of inspection.spans) {
      if (seen.has(s.id) || s.seq > checkpoint.spanCursor) continue;
      add({ id: s.id, at: s.startedAt, kind: s.kind, title: s.name, detail: s });
    }
    for (const c of state.cases) {
      for (const d of c.decisions)
        add({
          id: d.decisionId,
          at: d.decidedAt,
          kind: 'decision',
          title: `${d.agent}: ${d.action}`,
          detail: d,
        });
      add({
        id: `case:${c.id}`,
        at: c.file.turns.at(-1)?.at ?? '',
        kind: 'context',
        title: `Case brief and context · revision ${c.revision}`,
        detail: {
          caseId: c.id,
          revision: c.revision,
          file: c.file,
        },
      });
    }
    for (const q of state.quotes)
      add({
        id: `quote:${q.version.id}`,
        at: new Date(q.version.createdAt).toISOString(),
        kind: 'quote',
        title: `Quote version ${q.version.versionNo} · ${q.version.status}`,
        detail: q,
      });
    for (const m of messages.filter((m) => m.direction === 'outbound'))
      add({ id: m.id, at: m.at, kind: m.direction, title: `Outbound message · ${m.status}`, detail: m });
    if (checkpoint.error)
      rows.push({
        id: `error:${checkpoint.n}`,
        at: '',
        kind: 'error',
        title: `Checkpoint ${checkpoint.n} failed`,
        detail: checkpoint.error,
      });
  }
  // Ancestor-only spans have no case attribution, but their child does.
  for (const s of inspection.spans)
    if (!seen.has(s.id)) add({ id: s.id, at: s.startedAt, kind: s.kind, title: s.name, detail: s });
  return rows;
}

export function inspectionMarkdown(inspection: JourneyInspection): string {
  return (
    [
      `# Synthetic journey ${inspection.customer}`,
      `Coverage: ${inspection.coverage.complete ? 'complete' : `${inspection.coverage.droppedSpans} spans dropped`}`,
      'Channel timestamps use the scenario clock; span timestamps use the execution clock.',
      ...inspectionTimeline(inspection).map(
        (r) =>
          `## ${r.kind}: ${r.title}\n\n${r.at}\n\n\`\`\`json\n${JSON.stringify(r.detail, null, 2)}\n\`\`\``,
      ),
    ].join('\n\n') + '\n'
  );
}
