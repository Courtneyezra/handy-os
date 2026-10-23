/**
 * The gate on the decision log (WORK-PACKAGES.md WP4; PRD.md section 6, requirement 12, and section
 * 10, gate precision). The gate itself is pure (`gate` and `reopenGate` in @handy-os/domain, over
 * `GATE_TAXONOMY` from @handy-os/contracts); this is where its verdicts are recorded and read back.
 *
 * A verdict is an `agent.decided` on the case (EVALS.md section 8): `gate.pass` or `gate.fail` by
 * the lead agent, `gate.reopen` by the quote agent when its high-impact open questions put fields
 * back. The arguments are ids and short identifiers only: the category, the taxonomy version, the
 * reason, the next step, how many fields are missing and the keys reopened. The rationale is its
 * erasable row, as for every decision.
 *
 * `readGatePrecision` computes the metric from the decision and quote records: each pass from the decision log,
 * and what became of its quote from the quote's own events on the same job (the engine's draft
 * against the version the handyman approved). The line keys it compares are the lines' stable identities.
 *
 * The lead agent's turn (@handy-os/agents `leadDeskTurn`) records a pass when it moves the case to
 * ready, and a reopen when the quote agent's draft from that pass comes back with high-impact open
 * questions. `reopenCaseGate` puts the reopen on the conversation: the fields the quoter put back,
 * the draft that asked, and the case back at scoping, so the next reading of the case asks only
 * those. `closeCaseGateReopen` takes it off once the redraft that followed the answers is drafted.
 * Proved by the journey `gate-reopens-on-quoter-questions` (packages/evals/v1).
 *
 * `markCaseScoped` is the gate's second pass (PRD.md section 6, requirement 12): Ben marks the case
 * scoped, the gate passes on what the brief holds, and the worker runs the lead agent's turn on the
 * case (`case.scoped`) so it moves to ready and the draft starts without waiting for the customer.
 * A reopen takes the mark off. Proved by the journey `ben-marks-case-scoped` (packages/evals/v1).
 */
import type { Actor, AutonomyLevel, EventPayload } from '@handy-os/contracts';
import {
  gateFieldSlug,
  gatePrecision,
  quoteEditSeverity,
  type GateFieldRule,
  type GatePassOutcome,
  type GatePrecision,
  type GateResult,
  type QuoteSnapshot,
} from '@handy-os/domain';
import { appendEvent, enqueueJob, schema, type BusinessScope, type RecordedEvent } from '@handy-os/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  turnsAsRead,
  setStage,
  type CaseFile,
  type CaseFileDeps,
  type GateReopenRecord,
  type Outcome,
} from './case-file';
import { caseFileOfJob, saveCaseFile } from './database-store';
import { recordAgentDecision } from './decision-log';

const { caseFiles, events, quoteLines } = schema;

export const GATE_ACTIONS = ['gate.pass', 'gate.fail', 'gate.reopen'] as const;
export type GateAction = (typeof GATE_ACTIONS)[number];

/** At most this many reopened keys go on one decision; a reopen of more is recorded with the count. */
const MAX_REOPENED_ARGS = 10;

export type GateDecision = {
  caseFileId: string;
  jobId: string | null;
  turnId?: string | null;
  runId?: string | null;
  rationale: string;
  autonomy: AutonomyLevel;
  at?: Date;
  idempotencyKey: string;
} & (
  | { kind: 'verdict'; result: GateResult }
  | { kind: 'reopen'; category: string | null; taxonomyVersion: number; reopened: readonly GateFieldRule[] }
);

/** Record a gate verdict, or a reopen, on the case's decision log. */
export function recordGateDecision(
  scope: BusinessScope,
  decision: GateDecision,
): Promise<RecordedEvent & { decisionId: string }> {
  const common = {
    caseFileId: decision.caseFileId,
    jobId: decision.jobId,
    turnId: decision.turnId ?? null,
    runId: decision.runId ?? null,
    tool: null,
    rationale: decision.rationale,
    autonomy: decision.autonomy,
    idempotencyKey: decision.idempotencyKey,
    ...(decision.at ? { at: decision.at } : {}),
  };
  if (decision.kind === 'verdict') {
    const r = decision.result;
    return recordAgentDecision(scope, {
      ...common,
      agent: 'lead',
      action: r.verdict === 'pass' ? 'gate.pass' : 'gate.fail',
      arguments: {
        category: r.category ?? 'none',
        taxonomyVersion: r.taxonomyVersion,
        reason: r.reason,
        next: r.next,
        missing: r.missing.length,
        questionsRemaining: r.questionsRemaining,
        reopened: r.reopened,
      },
    });
  }
  // A key is a short identifier on the log, whatever wrote it: never the quoter's free text.
  const keys = decision.reopened
    .slice(0, MAX_REOPENED_ARGS)
    .map((f, i) => [`field${i + 1}`, gateFieldSlug(f.key) || 'unnamed']);
  return recordAgentDecision(scope, {
    ...common,
    agent: 'quote',
    action: 'gate.reopen',
    arguments: {
      category: decision.category ?? 'none',
      taxonomyVersion: decision.taxonomyVersion,
      fields: decision.reopened.length,
      ...Object.fromEntries(keys),
    },
  });
}

export interface GatePrecisionWindow {
  /** Passes decided at or after this moment. */
  from?: Date;
  /** Passes decided before this moment. */
  to?: Date;
  /** The taxonomy's `minorEditMaxTotalChange`. */
  minorEditMaxTotalChange: number;
}

type Row = { type: string; payload: unknown; jobId: string | null; subjectId: string; seq: number };

/** Gate precision per category over the passes in the window. */
export async function readGatePrecision(
  scope: BusinessScope,
  window: GatePrecisionWindow,
): Promise<GatePrecision> {
  const decided = await scope.tx
    .select({
      type: events.type,
      payload: events.payload,
      jobId: sql<string | null>`coalesce(${events.jobId}, ${caseFiles.jobId})`,
      subjectId: events.subjectId,
      seq: events.seq,
      occurredAt: events.occurredAt,
    })
    .from(events)
    .leftJoin(caseFiles, and(eq(caseFiles.businessId, events.businessId), eq(caseFiles.id, events.subjectId)))
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'agent.decided'),
        inArray(sql`${events.payload}->>'action'`, [...GATE_ACTIONS]),
      ),
    )
    .orderBy(asc(events.seq));
  const jobIds = [...new Set(decided.map((r) => r.jobId).filter((j): j is string => !!j))];
  const quoteRows: Row[] = jobIds.length
    ? await scope.tx
        .select({
          type: events.type,
          payload: events.payload,
          jobId: events.jobId,
          subjectId: events.subjectId,
          seq: events.seq,
        })
        .from(events)
        .where(
          and(
            eq(events.businessId, scope.businessId),
            inArray(events.jobId, jobIds),
            inArray(events.type, ['quote.version_drafted', 'quote.version_approved']),
          ),
        )
        .orderBy(asc(events.seq))
    : [];

  const versionIds = [...new Set(quoteRows.map((r) => r.subjectId))];
  const lines = versionIds.length
    ? await scope.tx
        .select({
          versionId: quoteLines.quoteVersionId,
          key: quoteLines.lineKey,
        })
        .from(quoteLines)
        .where(
          and(eq(quoteLines.businessId, scope.businessId), inArray(quoteLines.quoteVersionId, versionIds)),
        )
    : [];
  const lineKeys = new Map<string, string[]>();
  for (const line of lines) {
    const keys = lineKeys.get(line.versionId) ?? [];
    keys.push(line.key);
    lineKeys.set(line.versionId, keys);
  }
  const selected = new Set(
    decided
      .filter(
        (r) => (!window.from || r.occurredAt >= window.from) && (!window.to || r.occurredAt < window.to),
      )
      .map((r) => r.seq),
  );
  const snapshot = (versionId: string, totalPence: number): QuoteSnapshot => ({
    totalPence,
    lineKeys: lineKeys.get(versionId) ?? [],
  });

  const passes: GatePassOutcome[] = [];
  const byJob = new Map<string, Row[]>();
  for (const r of [...decided, ...quoteRows]) {
    const key = r.jobId ?? r.subjectId;
    const list = byJob.get(key) ?? [];
    list.push(r);
    byJob.set(key, list);
  }
  for (const rows of byJob.values()) {
    rows.sort((a, b) => a.seq - b.seq);
    // The pass that stands: the latest one not yet followed by a reopen or the quote's approval.
    let open: { category: string; selected: boolean } | null = null;
    let draft: QuoteSnapshot | null = null;
    for (const r of rows) {
      if (r.type === 'agent.decided') {
        const p = r.payload as EventPayload<'agent.decided'>;
        if (p.action === 'gate.pass') {
          if (open?.selected) passes.push({ category: open.category, outcome: { kind: 'pending' } });
          open = { category: String(p.arguments.category ?? 'none'), selected: selected.has(r.seq) };
        } else if (p.action === 'gate.reopen' && open) {
          if (open.selected) passes.push({ category: open.category, outcome: { kind: 'reopened' } });
          open = null;
        }
      } else if (r.type === 'quote.version_drafted') {
        const p = r.payload as EventPayload<'quote.version_drafted'>;
        draft = snapshot(r.subjectId, p.totalPence);
      } else if (r.type === 'quote.version_approved' && open) {
        const p = r.payload as EventPayload<'quote.version_approved'>;
        const sent = snapshot(r.subjectId, p.totalPence);
        if (open.selected)
          passes.push({
            category: open.category,
            outcome: {
              kind: 'sent',
              severity: quoteEditSeverity(draft ?? sent, sent, window.minorEditMaxTotalChange),
            },
          });
        open = null;
      }
    }
    if (open?.selected) passes.push({ category: open.category, outcome: { kind: 'pending' } });
  }
  return gatePrecision(passes);
}

/**
 * Put the quoter's fields back on the conversation: the reopen is recorded against the facts that
 * stood when it was made, and a ready case steps back to scoping, the one backward move the stages
 * allow, so the lead agent reads it as being scoped again.
 */
export function reopenCaseGate(
  file: CaseFile,
  input: { versionId: string; fields: readonly GateFieldRule[] },
  deps: CaseFileDeps = {},
): Outcome<GateReopenRecord> {
  if (!input.fields.length) return { ok: false, reason: 'nothing was reopened' };
  if (file.stage === 'ready') {
    const moved = setStage(file, 'scoping', "the quoter's questions reopened the gate", deps);
    if (!moved.ok) return moved;
  } else if (file.stage !== 'scoping' && file.stage !== 'first_contact')
    return { ok: false, reason: `a case at ${file.stage} is past the gate` };
  const record: GateReopenRecord = {
    versionId: input.versionId,
    fields: input.fields.map((f) => ({
      key: f.key,
      label: f.label,
      evidence: f.evidence,
      minConfidence: f.minConfidence,
    })),
    atFact: file.facts.length,
    atMessage: turnsAsRead(file).length,
    at: (deps.now ?? (() => new Date()))().toISOString(),
  };
  file.gateReopen = record;
  file.gateReopens = (file.gateReopens ?? 0) + 1;
  // The quoter asked something Ben's mark did not settle; he may mark the case again.
  file.benMarkedScoped = null;
  return { ok: true, value: record };
}

/**
 * The quoter's reopens a case gets (the local messaging bench, 23 Oct 2026: a door-planing draft
 * asked whether it was a fire door, and its redraft whether it was solid or hollow, so the quote
 * never reached a handyman). After this many, a draft's questions are its assumptions.
 */
export const QUOTER_REOPENS_PER_CASE = 1;

/** Whether the case has had the quoter's reopens it gets: a later draft is not held for answers. */
export function quoterReopensSpent(file: Pick<CaseFile, 'gateReopens'>): boolean {
  return (file.gateReopens ?? 0) >= QUOTER_REOPENS_PER_CASE;
}

/** The customer's answers to the reopened fields, recorded since the reopen, as the quoter asked them. */
export function reopenAnswers(file: CaseFile): Array<{ question: string; answer: string }> {
  const reopen = file.gateReopen;
  if (!reopen) return [];
  const messages = turnsAsRead(file);
  const since = file.facts.slice(reopen.atFact).filter((fact) => {
    if (fact.source.kind !== 'thread') return false;
    const turnId = fact.source.turnId;
    const index = messages.findIndex((m) => m.id === turnId);
    const message = messages[index];
    if (!message || index < reopen.atMessage) return false;
    if (message.kind === 'call_transcript') return true;
    const party = file.parties.find((p) => p.personId === message.partyId);
    return (
      party?.role !== 'contractor' &&
      (message.direction === 'inbound' || !message.approver?.startsWith('agent:'))
    );
  });
  return reopen.fields.flatMap((field) => {
    const fact = since.findLast((f) => {
      const key = f.key.startsWith('brief_note:')
        ? f.key.slice('brief_note:'.length)
        : f.key === 'location' && /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i.test(f.value.trim())
          ? 'postcode'
          : f.key;
      return key === field.key;
    });
    return fact ? [{ question: field.label, answer: fact.value }] : [];
  });
}

/** Why Ben's mark was refused: the case is past the gate, or it cannot be ready without its type and location. */
export type MarkScopedRefusal = 'past_the_gate' | 'needs_type_and_location';

export type MarkScopedOutcome =
  | { ok: true; caseFileId: string; jobId: string; changed: boolean; at: Date }
  | { ok: false; reason: MarkScopedRefusal };

/**
 * Ben marks the job's case scoped: the mark goes on the record with its event, and the lead agent's
 * turn is queued on the case. A case already marked changes nothing. Null when the job has no case.
 */
export async function markCaseScoped(
  scope: BusinessScope,
  input: { jobId: string; by: Actor; at: Date },
): Promise<MarkScopedOutcome | null> {
  const held = await caseFileOfJob(scope, input.jobId);
  if (!held) return null;
  const { file } = held;
  if (file.stage !== 'first_contact' && file.stage !== 'scoping')
    return { ok: false, reason: 'past_the_gate' };
  if (file.benMarkedScoped)
    return {
      ok: true,
      caseFileId: file.id,
      jobId: input.jobId,
      changed: false,
      at: new Date(file.benMarkedScoped.at),
    };
  if (!(file.job.type && file.job.location)) return { ok: false, reason: 'needs_type_and_location' };
  file.benMarkedScoped = { by: input.by, at: input.at.toISOString() };
  const saved = await saveCaseFile(scope, held, { by: input.by, now: input.at });
  await appendEvent(scope, {
    type: 'casefile.marked_scoped',
    actor: input.by,
    subjectId: file.id,
    payload: { revision: saved.revision },
    idempotencyKey: `casefile.marked_scoped:${file.id}:${saved.revision}`,
    occurredAt: input.at,
    partyId: held.partyId,
    jobId: input.jobId,
  });
  await enqueueJob(
    scope,
    {
      type: 'case.scoped',
      payload: { caseFileId: file.id },
      dedupeKey: `case.scoped:${file.id}:${saved.revision}`,
    },
    input.at,
  );
  return { ok: true, caseFileId: file.id, jobId: input.jobId, changed: true, at: input.at };
}

/** Take the reopen off the conversation: the answers closed it and the redraft is drafted. */
export function closeCaseGateReopen(file: CaseFile): void {
  file.gateReopen = null;
}
