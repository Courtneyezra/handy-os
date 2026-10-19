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
 * Seam: the lead agent's turn loop (WP3) calls the gate and records it; the quote agent (WP5)
 * supplies the open questions. Until they land, nothing in production calls these.
 */
import type { AutonomyLevel, EventPayload } from '@handy-os/contracts';
import {
  gatePrecision,
  quoteEditSeverity,
  type GateFieldRule,
  type GatePassOutcome,
  type GatePrecision,
  type GateResult,
  type QuoteSnapshot,
} from '@handy-os/domain';
import { schema, type BusinessScope, type RecordedEvent } from '@handy-os/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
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
  const keys = decision.reopened.slice(0, MAX_REOPENED_ARGS).map((f, i) => [`field${i + 1}`, f.key]);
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
