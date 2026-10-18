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
 * define a competing one. It holds the field list as a schema the event's payload must satisfy,
 * the review capture as a pure function (the ops console's write is WP9's), and the autonomy
 * ladder's metrics as a pure query over a list of decisions: agreement rate, approval time, edit
 * rate, per segment, and whether promotion holds (unedited-send 90% over 100 consecutive reviewed
 * cases, no high-severity failure; PRD.md section 10).
 */
import { AGENT_TOOLS, AUTONOMY_LEVELS, DECISION_VERDICTS, type DecisionVerdict } from '@handy-os/contracts';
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
  })
  .refine((d) => contactDetailProblems(JSON.stringify(d.args) + (d.rationale ?? '')).length === 0, {
    message: 'a decision carries ids and state, never contact details',
  })
  .refine((d) => (d.verdict === 'unreviewed') === (d.reviewedAt === null), {
    message: 'a reviewed decision carries its review time, and an unreviewed one none',
  });
export type AgentDecision = z.infer<typeof AgentDecision>;

/** The review capture: Ben's after-the-fact verdict on a decision (PRD.md, confirmed tension 1). Pure; WP9 writes it. */
export function recordVerdict(
  decision: AgentDecision,
  verdict: Exclude<DecisionVerdict, 'unreviewed'>,
  at: Date,
  highSeverity = false,
): AgentDecision {
  return AgentDecision.parse({ ...decision, verdict, reviewedAt: at.toISOString(), highSeverity });
}

export interface LadderMetrics {
  action: string;
  segment: string | null;
  decisions: number;
  reviewed: number;
  /** Approved or edited, over reviewed: the share a human agreed with. */
  agreementRate: number | null;
  /** Approved over reviewed: the unedited rate the promotion threshold reads. */
  uneditedRate: number | null;
  editRate: number | null;
  rejectRate: number | null;
  /** Median minutes from decision to review. */
  approvalMinutesMedian: number | null;
  highSeverityFailures: number;
}

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** The ladder's metrics for one action, over the decisions in a window, per segment when given. */
export function ladderMetrics(
  decisions: readonly AgentDecision[],
  o: { action: string; segment?: string | null; since?: Date },
): LadderMetrics {
  const inWindow = decisions.filter(
    (d) =>
      d.action === o.action &&
      (o.segment === undefined || d.segment === o.segment) &&
      (!o.since || Date.parse(d.decidedAt) >= o.since.getTime()),
  );
  const reviewed = inWindow.filter((d) => d.verdict !== 'unreviewed');
  const count = (v: DecisionVerdict) => reviewed.filter((d) => d.verdict === v).length;
  const over = (n: number) => (reviewed.length ? n / reviewed.length : null);
  return {
    action: o.action,
    segment: o.segment ?? null,
    decisions: inWindow.length,
    reviewed: reviewed.length,
    agreementRate: over(count('approved') + count('edited')),
    uneditedRate: over(count('approved')),
    editRate: over(count('edited')),
    rejectRate: over(count('rejected')),
    approvalMinutesMedian: median(
      reviewed.map((d) => (Date.parse(d.reviewedAt!) - Date.parse(d.decidedAt)) / 60_000),
    ),
    highSeverityFailures: inWindow.filter((d) => d.highSeverity).length,
  };
}

export const PROMOTION = { uneditedRate: 0.9, consecutiveReviewed: 100 } as const;

/**
 * Promotion to auto holds when the last `consecutiveReviewed` reviewed decisions of the action in
 * the segment were unedited at or above the rate, with no high-severity failure among them.
 */
export function promotionHolds(
  decisions: readonly AgentDecision[],
  o: { action: string; segment?: string | null },
): {
  holds: boolean;
  reason: string;
} {
  const reviewed = decisions
    .filter(
      (d) =>
        d.action === o.action &&
        (o.segment === undefined || d.segment === o.segment) &&
        d.verdict !== 'unreviewed',
    )
    .sort((a, b) => Date.parse(a.reviewedAt!) - Date.parse(b.reviewedAt!))
    .slice(-PROMOTION.consecutiveReviewed);
  if (reviewed.length < PROMOTION.consecutiveReviewed)
    return {
      holds: false,
      reason: `${reviewed.length} of ${PROMOTION.consecutiveReviewed} consecutive reviewed decisions`,
    };
  const severe = reviewed.filter((d) => d.highSeverity).length;
  if (severe) return { holds: false, reason: `${severe} high-severity failures in the window` };
  const unedited = reviewed.filter((d) => d.verdict === 'approved').length / reviewed.length;
  return unedited >= PROMOTION.uneditedRate
    ? {
        holds: true,
        reason: `unedited ${Math.round(unedited * 100)}% over the last ${reviewed.length} reviewed`,
      }
    : {
        holds: false,
        reason: `unedited ${Math.round(unedited * 100)}%, under ${PROMOTION.uneditedRate * 100}%`,
      };
}

/** Demotion is automatic on a regression: a rejected or high-severity decision after promotion. */
export function demotionDue(
  decisions: readonly AgentDecision[],
  o: { action: string; segment?: string | null; since: Date },
): boolean {
  return decisions.some(
    (d) =>
      d.action === o.action &&
      (o.segment === undefined || d.segment === o.segment) &&
      d.reviewedAt !== null &&
      Date.parse(d.reviewedAt) >= o.since.getTime() &&
      (d.verdict === 'rejected' || d.highSeverity),
  );
}
