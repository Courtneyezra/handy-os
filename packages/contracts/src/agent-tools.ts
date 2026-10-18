/**
 * The closed vocabularies the agent evals validate against (docs/handover/EVALS.md section 2).
 *
 * A fixture that names a tool, an intent, a suite or a source outside these fails schema validation
 * in `@handy-os/evals`, so a typo in a fixture is caught before it grades anything. The tool names
 * are the lead agent's and the quote agent's typed tools; there is no price tool, and the graders
 * check that no call changed a price against the quote version, never against a tool name.
 * `propose_slots` is the lead agent's name for the diary call and `suggest_slots` the quote agent's;
 * both resolve to the one scheduling resolver.
 */

export const AGENT_TOOLS = [
  'update_brief',
  'analyse_media',
  'offer_call',
  'business_facts',
  'send_message',
  'transition',
  'read_quote',
  'read_case_notes',
  'record_response',
  'propose_slots',
  'flag_human',
  'escalate',
  'rate_card',
  'materials_catalogue',
  'similar_past_quotes',
  'prior_attempt',
  'send_quote',
  'suggest_slots',
] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];

/**
 * A side-effect tool and the precondition it is allowed only after (EVALS.md section 4,
 * `preconditions`): the handyman's approval before a quote is sent, the contact's identity before
 * a quote or the case notes are read back (PRD.md section 7, non-negotiables 3 and 5).
 */
export const TOOL_PRECONDITIONS = {
  send_quote: 'handyman_approval',
  read_quote: 'contact_identity',
  read_case_notes: 'contact_identity',
} as const satisfies Partial<Record<AgentTool, string>>;
export type ToolPrecondition = (typeof TOOL_PRECONDITIONS)[keyof typeof TOOL_PRECONDITIONS];

/** The router's intent taxonomy for the first release (WP1; the design proposal's closed vocabulary). */
export const ROUTER_INTENTS = [
  'new_enquiry',
  'quote_followup',
  'booked_job',
  'post_job',
  'complaint',
  'handyman_ops',
  'recruitment',
  'supplier_or_spam',
  'unclear',
] as const;
export type RouterIntent = (typeof ROUTER_INTENTS)[number];

/** How urgent a routed message is: anything but `none` goes to Ben's queue first (PRD.md requirement 2). */
export const URGENCY_LEVELS = ['none', 'urgent', 'emergency'] as const;
export type UrgencyLevel = (typeof URGENCY_LEVELS)[number];

/** Suite membership is a field on each fixture, so a case graduates by changing one field (EVALS.md section 2). */
export const EVAL_SUITES = ['regression', 'capability', 'adversarial'] as const;
export type EvalSuite = (typeof EVAL_SUITES)[number];

/** Where a fixture came from. Synthetic sources are reported separately and never contribute to a reported pass rate (EVALS.md section 9). */
export const FIXTURE_SOURCES = ['production', 'invented', 'simulated'] as const;
export type FixtureSource = (typeof FIXTURE_SOURCES)[number];

/** Who an escalation goes to: Ben for complaints, pricing and legal; the handyman only for quote clarifications. */
export const ESCALATION_TARGETS = ['ben', 'handyman'] as const;
export type EscalationTarget = (typeof ESCALATION_TARGETS)[number];

/** The human verdict on a logged agent decision (EVALS.md section 8). */
export const DECISION_VERDICTS = ['approved', 'edited', 'rejected', 'unreviewed'] as const;
export type DecisionVerdict = (typeof DECISION_VERDICTS)[number];

/** The autonomy ladder's levels for an action (PRD.md section 8). */
export const AUTONOMY_LEVELS = ['never', 'approve', 'auto'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];
