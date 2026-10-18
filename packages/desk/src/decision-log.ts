/**
 * The decision log (EVALS.md section 8, TECHNICAL-DECISIONS.md 14): every agent decision is an
 * `agent.decided` event on the case, with the agent, the action, the tool and its arguments as ids
 * only, a one-line rationale and the autonomy level at the time; a person's verdict comes later as
 * `agent.decision_reviewed`. Both are events and nothing else, so the log is append-only, replayable,
 * and the source for the autonomy ladder and for dataset growth.
 *
 * The vocabulary (`AGENT_TOOLS`, `AGENT_NAMES`, `AUTONOMY_LEVELS`, `DECISION_VERDICTS`) and the
 * shapes that keep words out of the log are in @handy-os/contracts; `appendEvent` refuses what does
 * not fit.
 */
import type { Actor, AgentName, AgentTool, AutonomyLevel, DecisionVerdict } from '@handy-os/contracts';
import { appendEvent, type BusinessScope, type RecordedEvent } from '@handy-os/db';

export interface AgentDecision {
  /** The case the agent was working. */
  caseFileId: string;
  jobId?: string | null;
  turnId?: string | null;
  runId?: string | null;
  agent: AgentName;
  /** What it decided to do: `send_message`, `offer_call`, `transition.scoping`. */
  action: string;
  tool?: AgentTool | null;
  /** The tool's arguments, ids and short identifiers only. */
  arguments?: Record<string, string | number | boolean>;
  rationale: string;
  autonomy: AutonomyLevel;
  /** When the decision was made; now when not given. */
  at?: Date;
  /**
   * What makes this decision this one: the run and the step within it. The same decision handed
   * over twice (a retried turn) is recorded once.
   */
  idempotencyKey: string;
}

/** Record one agent decision on the case. The actor is the agent. */
export function recordAgentDecision(scope: BusinessScope, decision: AgentDecision): Promise<RecordedEvent> {
  return appendEvent(scope, {
    type: 'agent.decided',
    actor: `agent:${decision.agent}`,
    subjectId: decision.caseFileId,
    payload: {
      agent: decision.agent,
      action: decision.action,
      tool: decision.tool ?? null,
      arguments: decision.arguments ?? {},
      rationale: decision.rationale,
      autonomy: decision.autonomy,
      turnId: decision.turnId ?? null,
    },
    idempotencyKey: `agent.decided:${decision.idempotencyKey}`,
    ...(decision.at ? { occurredAt: decision.at } : {}),
    ...(decision.jobId ? { jobId: decision.jobId } : {}),
    ...(decision.runId ? { runId: decision.runId } : {}),
  });
}

export interface DecisionReview {
  caseFileId: string;
  /** The `agent.decided` event being judged. */
  decisionEventId: string;
  verdict: DecisionVerdict;
  /** The person judging: `party:<uuid>`. */
  by: Actor;
  at?: Date;
}

/** Record a person's verdict on a decision. A second verdict on the same decision is a new event. */
export function reviewAgentDecision(scope: BusinessScope, review: DecisionReview): Promise<RecordedEvent> {
  return appendEvent(scope, {
    type: 'agent.decision_reviewed',
    actor: review.by,
    subjectId: review.caseFileId,
    payload: { decisionEventId: review.decisionEventId, verdict: review.verdict },
    idempotencyKey: `agent.decision_reviewed:${review.decisionEventId}:${review.verdict}:${review.by}`,
    ...(review.at ? { occurredAt: review.at } : {}),
  });
}
