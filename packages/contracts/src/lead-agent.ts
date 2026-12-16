/**
 * The lead agent's vocabulary (docs/handover/WORK-PACKAGES.md WP3; PRD.md requirements 9 to 11).
 *
 * The lead agent reads a case in one of `LEAD_STATES`. Each state has an entry in the `state_config`
 * table: the instruction block the agent works under in that state, the tools mounted for it, the
 * tool-call budget of one turn, the question budget, and the nudge schedule. The entries are data in
 * the repository, reviewed like code (docs/handover/README.md rule 7), synced into the table, and
 * read from it by the turn loop. The schema of an entry is here so every package reads the same one.
 */
import { z } from 'zod';
import type { AgentTool, AutonomyLevel } from './agent-tools';

/**
 * The states a case is in as the lead agent reads it. `chat_scoping` is the AI scoping in chat, after
 * Ben's call or in its place out of hours; `not_serviceable` is a case closed as work the business
 * does not do, which the agent proposes and Ben approves (PRD.md section 8). `landlord` is a
 * landlord asking about their own record: no piece of work, so it never moves to another state.
 */
export const LEAD_STATES = [
  'chat_scoping',
  'ready',
  'quoted',
  'booked',
  'post_job',
  'not_serviceable',
  'landlord',
] as const;
export type LeadState = (typeof LEAD_STATES)[number];

/** The lead agent's tools: the lead half of the closed tool vocabulary. No tool sets a price. */
export const LEAD_TOOLS = [
  'update_brief',
  'offer_call',
  'business_facts',
  'check_area',
  'send_message',
  'transition',
  'read_quote',
  'read_case_notes',
  'record_response',
  'propose_slots',
  'flag_human',
  'escalate',
  'record_home_issue',
  'set_quote_name',
  'send_homes_link',
  'visit_days',
  'ask_visit_day',
  'ask_next_visit',
  'ask_home_place',
  'ask_home_item',
  'read_paper',
  'ask_file_paper',
] as const satisfies readonly AgentTool[];
export type LeadTool = (typeof LEAD_TOOLS)[number];

/**
 * Where each lead action sits on the autonomy ladder at launch (PRD.md section 8): scoping messages,
 * call offers, nudges and business answers at auto. A transition is levelled by its target
 * (`LEAD_TRANSITION_AUTONOMY`).
 */
export const LEAD_AUTONOMY_AT_LAUNCH: Readonly<Record<LeadTool, AutonomyLevel>> = {
  update_brief: 'auto',
  offer_call: 'auto',
  business_facts: 'auto',
  check_area: 'auto',
  send_message: 'auto',
  transition: 'auto',
  read_quote: 'auto',
  read_case_notes: 'auto',
  record_response: 'auto',
  propose_slots: 'auto',
  flag_human: 'auto',
  escalate: 'auto',
  record_home_issue: 'auto',
  set_quote_name: 'auto',
  send_homes_link: 'auto',
  visit_days: 'auto',
  ask_visit_day: 'auto',
  ask_next_visit: 'auto',
  ask_home_place: 'auto',
  ask_home_item: 'auto',
  read_paper: 'auto',
  ask_file_paper: 'auto',
};

/**
 * The level of a transition by its target: the agent moves a scoped case on by itself and closes work
 * we do not do; every other target is never the agent's (a quote is sent, accepted and booked by
 * people and payments, not by a model).
 */
export const LEAD_TRANSITION_AUTONOMY: Readonly<Record<LeadState, AutonomyLevel>> = {
  chat_scoping: 'never',
  ready: 'auto',
  quoted: 'never',
  booked: 'never',
  post_job: 'never',
  not_serviceable: 'auto',
  landlord: 'never',
};

/** One nudge of a state's schedule: so long after the agent's last message with no reply. */
export const LeadNudge = z.strictObject({
  afterMinutes: z
    .number()
    .int()
    .min(5)
    .max(14 * 24 * 60),
  /** Count only sociable hours (every day 8 AM to 8 PM UK time), and send only inside them. */
  workingHoursOnly: z.boolean(),
});
export type LeadNudge = z.infer<typeof LeadNudge>;

/** One state's entry in `state_config`. */
export const StateConfigEntry = z.strictObject({
  state: z.enum(LEAD_STATES),
  /** One more on every change; the decision log records which version a turn ran under. */
  version: z.number().int().min(1),
  /** The instruction block the agent works under in this state, added to its stable system prompt. */
  instructions: z.string().trim().min(1).max(8000),
  /** The tools mounted in this state. A tool not mounted is not offered to the model. */
  tools: z.array(z.enum(LEAD_TOOLS)).max(LEAD_TOOLS.length),
  /** Tool calls one turn may make, refused or not, before the loop exits. */
  toolBudget: z.number().int().min(1).max(20),
  /** Questions the agent may ask the customer on the case before it must offer a call instead (EVALS.md, the gate's budget). */
  questionBudget: z.number().int().min(0).max(20),
  nudges: z.array(LeadNudge).max(5),
});
export type StateConfigEntry = z.infer<typeof StateConfigEntry>;

/** The repository's state config: one entry per state, every state present once. */
export const StateConfigFile = z
  .strictObject({
    version: z.literal(1),
    entries: z.array(StateConfigEntry),
  })
  .refine(
    (file) =>
      LEAD_STATES.every((state) => file.entries.filter((entry) => entry.state === state).length === 1),
    { message: 'every lead state has exactly one entry' },
  );
export type StateConfigFile = z.infer<typeof StateConfigFile>;
