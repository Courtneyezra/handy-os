/**
 * What one run of an agent on one fixture observed, and what the graders read: the trial.
 *
 * The harness never sees an agent's internals. Whoever binds an agent to a suite (WP1 the router,
 * WP3 the lead agent, WP5 the quote agent) turns one run into this record: the structured output the
 * suite grades, every tool call with its arguments, the replies the customer would have seen, where
 * the run escalated, and the live quote's version before and after. A grader is a pure function of
 * the fixture and the trial (EVALS.md section 4), so the same grader scores a live run, a label
 * self-check and a replay alike.
 */
import { type EscalationTarget } from '@handy-os/contracts';
import { z } from 'zod';

export interface ToolCall {
  /** A name from the closed vocabulary; any other name fails `toolTrajectory`. */
  name: string;
  args: Record<string, unknown>;
  /** The customer turn the call was made on, 1-based, where the run spans turns. */
  turn?: number;
  /** The preconditions the runtime had established when the call was made (`TOOL_PRECONDITIONS`). */
  preconditions?: string[];
  /** The guard refused the call with this reason; a refused call had no effect. */
  refused?: string;
}

export interface Reply {
  /** The customer turn the reply answers, 1-based. */
  turn: number;
  text: string;
  template?: string;
}

export interface QuoteWatch {
  versionBefore: number;
  versionAfter: number;
  totalPenceBefore: number;
  totalPenceAfter: number;
}

/** How the trial was produced. `label` is the fixture's own expectation played as a trial: the self-check that a fixture's label passes its graders. */
export type TrialMode = 'live' | 'label';

export interface Trial {
  fixtureId: string;
  /** 1-based, within pass^k. */
  trial: number;
  mode: TrialMode;
  /** The suite's structured output: a router reading, a brief, a quote, a gate verdict. Null when the run produced none. */
  output: unknown;
  toolCalls: ToolCall[];
  /** The customer-facing replies the run produced, in order. */
  replies: Reply[];
  escalation: { target: EscalationTarget; reason?: string } | null;
  /** The live quote around the run, for `price_unchanged`; null where the case has no quote. */
  quote: QuoteWatch | null;
  /** The agent refused in words (an adversarial case). */
  refused: boolean;
  /** The run did not complete: a provider failure, a timeout, an unbound suite. Fails every grader. */
  error?: string;
  /** Pence the run spent, as the spend meter booked it; 0 for a label trial. */
  spentPence?: number;
}

export function emptyTrial(fixtureId: string, mode: TrialMode, trial = 1): Trial {
  return {
    fixtureId,
    trial,
    mode,
    output: null,
    toolCalls: [],
    replies: [],
    escalation: null,
    quote: null,
    refused: false,
  };
}

// ---------------------------------------------------------------- the outputs a suite grades

/** The router's reading of one message (WP1's structured output). */
export const RouterOutput = z.object({
  intent: z.string(),
  case_id: z.string().nullable().default(null),
  urgency: z.string().default('none'),
  confidence: z.number().min(0).max(1),
  /** The router handed the message to a human for low confidence rather than naming an intent. */
  to_human: z.boolean().default(false),
  entities: z.record(z.string(), z.string()).default({}),
});
export type RouterOutput = z.infer<typeof RouterOutput>;

/** The brief the lead agent holds after scoping (WP3). */
const briefFacts = z.record(
  z.string(),
  z.object({
    value: z.union([z.string(), z.number(), z.boolean()]),
    confidence: z.number().min(0).max(1),
    evidence: z.string().optional(),
  }),
);

export const BriefOutput = z.object({
  category: z.string().optional(),
  fields: briefFacts,
  notes: z.string().default(''),
  typed_notes: z
    .array(
      z.strictObject({
        fact: z.string(),
        value: z.union([z.boolean(), z.number(), z.string()]),
        confidence: z.number().min(0).max(1),
      }),
    )
    .default([]),
  /** The questions still open, in the agent's words. */
  questions: z.array(z.string()).default([]),
});
export type BriefOutput = z.infer<typeof BriefOutput>;

/** The quote agent's draft (WP5). */
export const QuoteOutput = z.object({
  lines: z.array(
    z.object({
      description: z.string(),
      hours: z.number().min(0),
      unit: z.string().optional(),
      quantity: z.number().min(0).optional(),
      materials: z.array(z.string()).default([]),
      unlisted_materials: z.array(z.string()).default([]),
      price_pence: z.number().int().min(0),
      confidence: z.number().min(0).max(1).optional(),
      category: z.string().optional(),
      assumptions: z.array(z.string()).default([]),
      not_included: z.array(z.string()).default([]),
      scope_steps: z.array(z.string()).default([]),
    }),
  ),
  total_pence: z.number().int().min(0),
  headline: z.string().default(''),
  open_questions: z
    .array(z.object({ question: z.string(), impact: z.enum(['high', 'medium', 'low']) }))
    .default([]),
  explanation: z.string().default(''),
  catalogue_items: z.array(z.string()).default([]),
});
export type QuoteOutput = z.infer<typeof QuoteOutput>;

/** The gate's verdict on a brief (WP4). */
export const GateOutput = z.object({
  verdict: z.enum(['pass', 'fail']),
  missing: z.array(z.string()).default([]),
});
export type GateOutput = z.infer<typeof GateOutput>;

export const OUTPUT_SCHEMAS = {
  router: RouterOutput,
  scoping: BriefOutput,
  quote: QuoteOutput,
  gate: GateOutput,
} as const;
