/**
 * The decision log, as the harness reads it (EVALS.md section 8). Every agent decision is an
 * `agent.decided` event with: agent, case, action, tool and arguments (ids only, no personal data),
 * the autonomy level at the time, and later the human verdict (`approved`, `edited`, `rejected`,
 * `unreviewed`) with the review time. Its one-line rationale is words, so it is not in the event: it
 * is the `decision_rationales` row the event names by `decisionId`, which erasure can empty. The
 * desk's `readDecisionLog` joins the two and hands over this shape, with the rationale null once
 * erased.
 *
 * The event type itself is WP0's (`EVENT_REGISTRY` in packages/contracts); this file does not
 * define a competing one. It holds the joined reader output as a schema,
 * the review capture as a pure function (the ops console's write is `recordReview` in
 * @handy-os/desk), and re-exports the autonomy ladder's metrics, a pure query over a list of
 * decisions from @handy-os/domain: agreement rate, approval time, edit
 * rate, per segment, and whether promotion holds (unedited-send 90% over 100 consecutive reviewed
 * cases, no high-severity failure; PRD.md section 10).
 */
import {
  AGENT_TOOLS,
  AUTONOMY_LEVELS,
  DECISION_VERDICTS,
  REVIEW_TAGS,
  type DecisionVerdict,
} from '@handy-os/contracts';
import { z } from 'zod';
import { contactDetailProblems } from './fixtures';

const id = z.string().min(1).max(120);

/** Arguments are ids and state, never a person's words or contact details. */
const argValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string().max(200),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(argValue).max(50),
    z.record(z.string(), argValue),
  ]),
);

export const AgentDecision = z
  .strictObject({
    decisionId: id,
    eventId: id.optional(),
    agent: z.enum(['router', 'lead', 'quote', 'gate']),
    caseId: id,
    action: z.string().min(1).max(80),
    tool: z.enum(AGENT_TOOLS).nullable(),
    args: z.record(z.string(), argValue),
    /** From the decision's own row; null once erasure removed it. */
    rationale: z.string().min(1).max(300).nullable(),
    autonomyLevel: z.enum(AUTONOMY_LEVELS),
    /** The segment the ladder reads per: a job category, a channel, or null. */
    segment: z.string().max(80).nullable().default(null),
    decidedAt: z.iso.datetime(),
    verdict: z.enum(DECISION_VERDICTS).default('unreviewed'),
    reviewedAt: z.iso.datetime().nullable().default(null),
    /** A reviewer marked the failure high severity: one in the window blocks promotion. */
    highSeverity: z.boolean().default(false),
    /** What the reviewer tagged it with, from the closed review vocabulary. */
    tags: z.array(z.enum(REVIEW_TAGS)).default([]),
  })
  .refine((d) => contactDetailProblems(JSON.stringify(d.args)).length === 0, {
    message: 'decision arguments carry ids and state, never contact details',
  })
  .refine((d) => (d.verdict === 'unreviewed') === (d.reviewedAt === null), {
    message: 'a reviewed decision carries its review time, and an unreviewed one none',
  });
export type AgentDecision = z.infer<typeof AgentDecision>;

/** The review capture: Ben's after-the-fact verdict on a decision (PRD.md, confirmed tension 1). Pure; the desk writes it. */
export function recordVerdict(
  decision: AgentDecision,
  verdict: Exclude<DecisionVerdict, 'unreviewed'>,
  at: Date,
  highSeverity = false,
): AgentDecision {
  return AgentDecision.parse({ ...decision, verdict, reviewedAt: at.toISOString(), highSeverity });
}

// The ladder's arithmetic is @handy-os/domain's, so the console and the harness compute it once.
export { demotionDue, ladderMetrics, PROMOTION, promotionHolds, type LadderMetrics } from '@handy-os/domain';
