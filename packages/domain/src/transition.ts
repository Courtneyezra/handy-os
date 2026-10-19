/**
 * The job's state machine (TECHNICAL-DECISIONS.md 14, PRD.md section 7 rule 4): the moves a job may
 * make between its stages, as data, and `transition`, which validates one move before the row and
 * its event are written. Pure: the write is `transitionJobStage` in @handy-os/desk, the one place a
 * job's stage changes.
 *
 * The table is the twelve-step journey of PRD.md section 5 with the moves the first release's
 * writers make: an enquiry is scoped, quoted, accepted and scheduled; the work runs, is verified,
 * done and closed; a paid job may skip `quoted` where the quote was approved on the customer's page
 * and the stage never recorded it; a date may be released (`scheduled` back to `accepted`); a
 * verification that fails sends the job back to `in_progress`; a job may be cancelled at any stage
 * before it is done. `closed` and `cancelled` are terminal.
 */

/** The stages, in the order the journey walks them; `cancelled` is apart from the walk. */
export const JOB_STAGE_ORDER = [
  'enquiry',
  'scoping',
  'quoted',
  'accepted',
  'scheduled',
  'in_progress',
  'verifying',
  'done',
  'closed',
  'cancelled',
] as const;
export type TransitionStage = (typeof JOB_STAGE_ORDER)[number];

/** Every move a job may make, from each stage. A stage with no entry is terminal. */
export const JOB_STAGE_MOVES: Readonly<Record<TransitionStage, readonly TransitionStage[]>> = {
  enquiry: ['scoping', 'quoted', 'accepted', 'scheduled', 'cancelled'],
  scoping: ['quoted', 'accepted', 'scheduled', 'cancelled'],
  quoted: ['accepted', 'scheduled', 'scoping', 'cancelled'],
  accepted: ['scheduled', 'in_progress', 'verifying', 'done', 'quoted', 'cancelled'],
  scheduled: ['in_progress', 'verifying', 'done', 'accepted', 'cancelled'],
  in_progress: ['verifying', 'done', 'cancelled'],
  verifying: ['done', 'in_progress', 'cancelled'],
  done: ['closed'],
  closed: [],
  cancelled: [],
};

export const TERMINAL_STAGES: readonly TransitionStage[] = ['closed', 'cancelled'];

export function isTerminalStage(stage: TransitionStage): boolean {
  return JOB_STAGE_MOVES[stage].length === 0;
}

/** The moves allowed from a stage. */
export function allowedMoves(from: TransitionStage): readonly TransitionStage[] {
  return JOB_STAGE_MOVES[from];
}

export function stageMoveAllowed(from: TransitionStage, to: TransitionStage): boolean {
  return JOB_STAGE_MOVES[from].includes(to);
}

/**
 * The lead agent's states (PRD.md section 8), in the order a case walks them; `not_serviceable` is
 * apart from the walk. The same words as `LEAD_STATES` in @handy-os/contracts, declared here because
 * the domain imports nothing; @handy-os/desk's tests hold the two lists equal.
 */
export const LEAD_STATE_ORDER = [
  'chat_scoping',
  'ready',
  'quoted',
  'booked',
  'post_job',
  'not_serviceable',
] as const;
export type LeadStateName = (typeof LEAD_STATE_ORDER)[number];

/**
 * Every move a case may make between the lead agent's states. A scoped case is ready; a ready case
 * may go back to scoping when something new comes in, or on to quoted; a quote the customer wants
 * changed goes back to scoping; an accepted quote is booked, and a booked job ends in `post_job`.
 * `not_serviceable` is reached only before a quote is out. `post_job` and `not_serviceable` are
 * terminal.
 */
export const LEAD_STATE_MOVES: Readonly<Record<LeadStateName, readonly LeadStateName[]>> = {
  chat_scoping: ['ready', 'not_serviceable'],
  ready: ['chat_scoping', 'quoted', 'not_serviceable'],
  quoted: ['chat_scoping', 'booked'],
  booked: ['post_job'],
  post_job: [],
  not_serviceable: [],
};

/** One validated move, as the event records it. */
export interface Move<S extends string> {
  from: S;
  to: S;
  /** Who moved it: `party:<uuid>`, `agent:<name>` or `system:<name>`. */
  actor: string;
  /** What justified it: the row or event, as `<kind>:<id>`. Ids only, never words. */
  evidence: string;
}

/** The move of a job, as the event records it. */
export type StageTransition = Move<TransitionStage>;
/** The move of a case between the lead agent's states. */
export type LeadTransition = Move<LeadStateName>;

export type TransitionRefusal =
  'same_stage' | 'terminal_stage' | 'move_not_allowed' | 'bad_evidence' | 'bad_actor';

export type MoveOutcome<S extends string> =
  { ok: true; change: Move<S> } | { ok: false; reason: TransitionRefusal; message: string };

export type TransitionOutcome = MoveOutcome<TransitionStage>;
export type LeadTransitionOutcome = MoveOutcome<LeadStateName>;

const EVIDENCE = /^[a-z][a-z0-9_.-]*(?::[A-Za-z0-9_.:-]+)?$/;
const ACTOR = /^(?:party:[0-9a-f-]{36}|agent:[a-z][a-z0-9_-]*|system:[a-z][a-z0-9_-]*)$/;

/**
 * Validate one move over a table of moves, by an actor, on evidence. The answer is the change to
 * write, or the refusal with its reason. A state with no moves is terminal. `noun` names the thing
 * moving in a refusal's message (`a closed job does not move`). Nothing is written here.
 */
export function validateMove<S extends string>(
  moves: Readonly<Record<S, readonly S[]>>,
  current: S,
  to: S,
  actor: string,
  evidence: string,
  noun = 'job',
): MoveOutcome<S> {
  const from = current;
  if (!ACTOR.test(actor))
    return {
      ok: false,
      reason: 'bad_actor',
      message: `${actor} is not party:<uuid>, agent:<name> or system:<name>`,
    };
  if (!EVIDENCE.test(evidence))
    return { ok: false, reason: 'bad_evidence', message: 'evidence is <kind>:<id>, ids only, never words' };
  if (from === to) return { ok: false, reason: 'same_stage', message: `the ${noun} is already ${to}` };
  const allowed = moves[from];
  if (allowed.length === 0)
    return {
      ok: false,
      reason: 'terminal_stage',
      message: `a ${from} ${noun} does not move; ${to} is refused`,
    };
  if (!allowed.includes(to))
    return {
      ok: false,
      reason: 'move_not_allowed',
      message: `${from} -> ${to} is not a move the ${noun} makes; from ${from} it may go to ${allowed.join(', ')}`,
    };
  return { ok: true, change: { from, to, actor, evidence } };
}

/**
 * Validate one move of a job to a stage, by an actor, on evidence. The answer is the change to
 * write, or the refusal with its reason. Nothing is written here.
 */
export function transition(
  current: { stage: TransitionStage },
  to: TransitionStage,
  actor: string,
  evidence: string,
): TransitionOutcome {
  return validateMove(JOB_STAGE_MOVES, current.stage, to, actor, evidence);
}

/**
 * Validate one move of a case between the lead agent's states (the agent's `transition` tool, and
 * the people and payments that move a case on). Nothing is written here.
 */
export function leadTransition(
  current: { state: LeadStateName },
  to: LeadStateName,
  actor: string,
  evidence: string,
): LeadTransitionOutcome {
  return validateMove(LEAD_STATE_MOVES, current.state, to, actor, evidence, 'case');
}
