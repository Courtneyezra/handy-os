/**
 * The decision log (EVALS.md section 8, TECHNICAL-DECISIONS.md 14): every agent decision is an
 * `agent.decided` event on the case, with the agent, the action, the tool and its arguments as ids
 * only, and the autonomy level at the time; a person's verdict comes later as
 * `agent.decision_reviewed`. The events are append-only and replayable, and the source for the
 * autonomy ladder and for dataset growth.
 *
 * The one-line rationale is the exception. A model wrote it about a case, so it may name the person
 * or repeat what they said, and the event record can never be erased (AGENTS.md). It is kept in a
 * `decision_rationales` row whose id is the decision's, named by the event as `decisionId`, and
 * erasure empties it (@handy-os/compliance). `readDecisionLog` joins the two back together.
 *
 * The vocabulary (`AGENT_TOOLS`, `AGENT_NAMES`, `AUTONOMY_LEVELS`, `DECISION_VERDICTS`) and the
 * shapes that keep words out of event payloads are in @handy-os/contracts; `appendEvent` refuses
 * what does not fit.
 */
import { randomUUID } from 'node:crypto';
import type {
  Actor,
  AgentName,
  AgentTool,
  AutonomyLevel,
  DecisionVerdict,
  EventPayload,
  ReviewTag,
  SkillId,
} from '@handy-os/contracts';
import { DecisionRationale, isEventType, skillOfState } from '@handy-os/contracts';
import { leadStateOf } from './lead-state';
import type { Stage } from './case-file';
import { appendEvent, InvalidEventError, schema, type BusinessScope, type RecordedEvent } from '@handy-os/db';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';

const { decisionRationales, events } = schema;

export type AgentDecision = {
  jobId?: string | null;
  runId?: string | null;
  agent: AgentName;
  /**
   * The skill that acted. Not given, it is read from the agent: the router and the quote agent
   * work in the scoping and quoted skills, and the lead agent in the skill of its file's stage.
   */
  skill?: SkillId;
  /** What it decided to do: `send_message`, `offer_call`, `transition.scoping`. */
  action: string;
  tool?: AgentTool | null;
  /** The tool's arguments, ids and short identifiers only. */
  arguments?: Record<string, string | number | boolean>;
  /** One line. Stored in its own erasable row, never in the event. */
  rationale: string;
  autonomy: AutonomyLevel;
  /** When the decision was made; now when not given. */
  at?: Date;
  /**
   * What makes this decision this one: the run and the step within it. The same decision handed
   * over twice (a retried turn) is recorded once.
   */
  idempotencyKey: string;
} & (
  { caseFileId: string; turnId?: string | null } | { caseFileId?: never; turnId: string; agent: 'router' }
);

async function skillOf(scope: BusinessScope, decision: AgentDecision): Promise<SkillId> {
  if (decision.skill) return decision.skill;
  if (decision.agent === 'quote') return 'quoted';
  if (decision.agent === 'router' || !decision.caseFileId) return 'scoping';
  const [file] = await scope.tx
    .select({
      stage: schema.caseFiles.stage,
      landlord: sql<boolean>`coalesce(${schema.caseFiles.record}->>'landlordAccount' = 'true', false)`,
    })
    .from(schema.caseFiles)
    .where(
      and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, decision.caseFileId)),
    );
  // A landlord's chat about their own record reads the landlord skill whatever stage its file is in.
  if (file?.landlord) return 'landlord';
  return skillOfState(leadStateOf((file?.stage ?? 'scoping') as Stage));
}

/**
 * Record one agent decision on the case: the event, and the rationale's row it names. The actor is
 * the agent. The returned event's `decisionId` is in its payload.
 */
export async function recordAgentDecision(
  scope: BusinessScope,
  decision: AgentDecision,
): Promise<RecordedEvent & { decisionId: string }> {
  const rationale = DecisionRationale.safeParse(decision.rationale);
  if (!rationale.success)
    throw new InvalidEventError(
      `agent.decided: ${rationale.error.issues[0]?.message ?? 'the rationale does not fit'}`,
    );
  if (!decision.caseFileId && !decision.turnId) throw new TypeError('a decision needs a case or turn');
  const decisionId = randomUUID();
  const skill = await skillOf(scope, decision);
  // The event before the row: a retried decision is refused here, before the row is written.
  const decided = await appendEvent(scope, {
    type: decision.caseFileId ? 'agent.decided' : 'router.decided',
    actor: `agent:${decision.agent}`,
    subjectId: decision.caseFileId ?? decision.turnId!,
    payload: {
      decisionId,
      agent: decision.agent,
      action: decision.action,
      tool: decision.tool ?? null,
      arguments: decision.arguments ?? {},
      autonomy: decision.autonomy,
      turnId: decision.turnId ?? null,
      skill,
    },
    idempotencyKey: `agent.decided:${decision.idempotencyKey}`,
    ...(decision.at ? { occurredAt: decision.at } : {}),
    ...(decision.jobId ? { jobId: decision.jobId } : {}),
    ...(decision.runId ? { runId: decision.runId } : {}),
  });
  await scope.tx.insert(decisionRationales).values({
    id: decisionId,
    businessId: scope.businessId,
    caseFileId: decision.caseFileId ?? null,
    turnId: decision.caseFileId ? null : decision.turnId!,
    rationale: rationale.data,
  });
  await appendEvent(scope, {
    type: 'agent.rationale_recorded',
    actor: `agent:${decision.agent}`,
    subjectId: decisionId,
    payload: decision.caseFileId ? { caseFileId: decision.caseFileId } : { turnId: decision.turnId! },
    idempotencyKey: `agent.rationale_recorded:${decisionId}`,
    ...(decision.at ? { occurredAt: decision.at } : {}),
  });
  return { ...decided, decisionId };
}

export interface DecisionReview {
  operationId?: string;
  caseFileId: string;
  /** The `agent.decided` event being judged. */
  decisionEventId: string;
  verdict: DecisionVerdict;
  /** The person judging: `party:<uuid>`. */
  by: Actor;
  at?: Date;
  /** A failure that blocks promotion and demotes the action (EVALS.md section 5). */
  highSeverity?: boolean;
  /** What went wrong, from the closed review vocabulary. */
  tags?: readonly ReviewTag[];
}

/** Record a person's verdict on a decision. A second verdict on the same decision is a new event. */
export async function reviewAgentDecision(
  scope: BusinessScope,
  review: DecisionReview,
): Promise<RecordedEvent & { replayed: boolean }> {
  const idempotencyKey = `agent.decision_reviewed:${review.decisionEventId}:${review.by}:${review.operationId ?? randomUUID()}`;
  await scope.tx
    .select({ id: schema.caseFiles.id })
    .from(schema.caseFiles)
    .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, review.caseFileId)))
    .for('update');
  const [existing] = await scope.tx
    .select({ id: events.id, seq: events.seq, type: events.type, recordedAt: events.recordedAt })
    .from(events)
    .where(and(eq(events.businessId, scope.businessId), eq(events.idempotencyKey, idempotencyKey)));
  if (existing) {
    if (!isEventType(existing.type)) throw new InvalidEventError(`Unknown event type: ${existing.type}`);
    return { ...existing, type: existing.type, replayed: true };
  }
  const recorded = await appendEvent(scope, {
    type: 'agent.decision_reviewed',
    actor: review.by,
    subjectId: review.caseFileId,
    payload: {
      decisionEventId: review.decisionEventId,
      verdict: review.verdict,
      ...(review.highSeverity ? { highSeverity: true } : {}),
      ...(review.tags?.length ? { tags: [...new Set(review.tags)].sort() } : {}),
    },
    idempotencyKey,
    ...(review.at ? { occurredAt: review.at } : {}),
  });
  return { ...recorded, replayed: false };
}

/**
 * One decision as the harness reads it (`AgentDecision` in @handy-os/evals, EVALS.md section 8): the
 * event joined to its rationale's row, with the latest verdict on it.
 */
export interface DecisionLogEntry {
  decisionId: string;
  /** The `agent.decided` event: what a review points at. */
  eventId: string;
  caseId: string;
  agent: AgentName;
  action: string;
  tool: AgentTool | null;
  args: Record<string, string | number | boolean>;
  /** Null once erasure removed it. */
  rationale: string | null;
  autonomyLevel: AutonomyLevel;
  decidedAt: string;
  verdict: DecisionVerdict;
  reviewedAt: string | null;
  /** From the latest review: whether it was marked high severity, and its tags. */
  highSeverity: boolean;
  tags: ReviewTag[];
}

/** The decisions on a case, oldest first, each with its rationale and its latest verdict. */
export async function readDecisionLog(scope: BusinessScope, caseFileId: string): Promise<DecisionLogEntry[]> {
  const rows = await scope.tx
    .select({
      id: events.id,
      type: events.type,
      payload: events.payload,
      occurredAt: events.occurredAt,
    })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        or(
          and(
            eq(events.subjectTable, 'case_files'),
            eq(events.subjectId, caseFileId),
            inArray(events.type, ['agent.decided', 'agent.decision_reviewed']),
          ),
          and(
            eq(events.type, 'router.decided'),
            inArray(
              events.subjectId,
              scope.tx
                .select({ id: schema.turns.id })
                .from(schema.turns)
                .innerJoin(
                  schema.caseFiles,
                  and(
                    eq(schema.caseFiles.businessId, schema.turns.businessId),
                    eq(schema.caseFiles.jobId, schema.turns.jobId),
                  ),
                )
                .where(
                  and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, caseFileId)),
                ),
            ),
          ),
        ),
      ),
    )
    .orderBy(asc(events.seq));
  const decided = rows.filter((row) => row.type === 'agent.decided' || row.type === 'router.decided');
  const decisionIds = decided.map((row) => (row.payload as EventPayload<'agent.decided'>).decisionId);
  const rationales = decisionIds.length
    ? await scope.tx
        .select({
          id: decisionRationales.id,
          rationale: decisionRationales.rationale,
          redactedAt: decisionRationales.redactedAt,
        })
        .from(decisionRationales)
        .where(
          and(
            eq(decisionRationales.businessId, scope.businessId),
            inArray(decisionRationales.id, decisionIds),
          ),
        )
    : [];
  const words = new Map(rationales.map((row) => [row.id, row.redactedAt ? null : row.rationale]));
  const verdicts = new Map<string, EventPayload<'agent.decision_reviewed'> & { at: Date }>();
  for (const row of rows)
    if (row.type === 'agent.decision_reviewed') {
      const review = row.payload as EventPayload<'agent.decision_reviewed'>;
      verdicts.set(review.decisionEventId, { ...review, at: row.occurredAt });
    }
  return decided.map((row) => {
    const payload = row.payload as EventPayload<'agent.decided'>;
    const review = verdicts.get(row.id);
    return {
      decisionId: payload.decisionId,
      eventId: row.id,
      caseId: caseFileId,
      agent: payload.agent,
      action: payload.action,
      tool: payload.tool,
      args: payload.arguments as Record<string, string | number | boolean>,
      rationale: words.get(payload.decisionId) ?? null,
      autonomyLevel: payload.autonomy,
      decidedAt: row.occurredAt.toISOString(),
      verdict: review?.verdict ?? 'unreviewed',
      reviewedAt: review ? review.at.toISOString() : null,
      highSeverity: review?.highSeverity ?? false,
      tags: review?.tags ?? [],
    };
  });
}
