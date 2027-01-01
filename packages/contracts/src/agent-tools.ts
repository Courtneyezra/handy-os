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
  // Retired: kept only so old decision-log rows and events still parse. No agent mounts it.
  'analyse_media',
  'offer_call',
  'business_facts',
  // Whether the business covers a postcode or a place: the service area's one coverage check.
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
  'rate_card',
  'materials_catalogue',
  'materials_search',
  'similar_past_quotes',
  'prior_attempt',
  'send_quote',
  'suggest_slots',
  // The watch skill's: it closes a quoted chat nobody took up and clears a card whose work has ended.
  'close_quiet_chat',
  'clear_moot_hold',
  // The growth skill's (HAO-1300): it reads the figures, and drafts a page or an offer for the founder's yes.
  'read_growth',
  'draft_page',
  'draft_offer',
  // The aftercare skill's: the check that the job went well, the one ask for a review, and the nudge
  // that keeps a complaint passed to a handyman from going quiet.
  'check_in_after_job',
  'ask_for_review',
  'chase_complaint',
  // The outreach prep skill's: it takes up a prospect, messages them, hands a ready one to a person's call and closes a file.
  'add_prospect',
  'message_prospect',
  'hand_over_call',
  'close_prospect',
  // The booking skill can reoffer only the first unclaimed paid post (B16).
  'offer_job_round',
  // The team skill's: it keeps a handyman's paperwork status, asks for a paper, scores his quality and gives him feedback.
  'keep_paperwork_status',
  'ask_for_paperwork',
  'score_handyman',
  'give_feedback',
  // It reads a paper he sends back after an ask, and takes a renewed insurance certificate onto his file.
  'take_returned_paper',
  // The money skill's: it matches money that paid for nothing to the refund Ben signs.
  'match_payment',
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
  record_home_issue: 'contact_identity',
  set_quote_name: 'contact_identity',
  ask_visit_day: 'contact_identity',
  ask_next_visit: 'contact_identity',
  ask_home_place: 'contact_identity',
  ask_home_item: 'contact_identity',
  read_paper: 'contact_identity',
  ask_file_paper: 'contact_identity',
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
  'landlord_account',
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

/** Who the desk's hand-off goes to. */
export const ESCALATION_TARGETS = ['ben'] as const;
export type EscalationTarget = (typeof ESCALATION_TARGETS)[number];

/** The human verdict on a logged agent decision (EVALS.md section 8). */
export const DECISION_VERDICTS = ['approved', 'edited', 'rejected', 'unreviewed'] as const;
export type DecisionVerdict = (typeof DECISION_VERDICTS)[number];

/** The autonomy ladder's levels for an action (PRD.md section 8). */
export const AUTONOMY_LEVELS = ['never', 'approve', 'auto'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

/**
 * The autonomy ladder at launch (PRD.md section 8), per action an agent decides: scoping messages,
 * call offers, nudges and business answers at auto; quote drafting at auto with the handyman as the
 * approver; closing a case as `not_serviceable` at auto (the desk declines work we do not do; held
 * at approve, a quiet one still closes by rule, @handy-os/agents `quietToClose`); a send outside the window, a price,
 * a discount, an acceptance lock and a payment never agentic. An action not named here starts at
 * approve. A `never` action can never be promoted (PRD.md section 7, non-negotiables 1, 2 and 8).
 */
export const LAUNCH_AUTONOMY = {
  send_message: 'auto',
  offer_call: 'auto',
  nudge: 'auto',
  business_facts: 'auto',
  draft_quote: 'auto',
  'quote.auto_send': 'approve',
  'transition.not_serviceable': 'auto',
  send_outside_window: 'never',
  'price.set': 'never',
  'discount.apply': 'never',
  'acceptance.lock': 'never',
  'payment.take': 'never',
  // The watch skill's tools start at approve: each action is recorded for Ben's review before it can be promoted.
  close_quiet_chat: 'approve',
  clear_moot_hold: 'approve',
  // The growth skill reads figures and ids only; its two drafting tools start at approve and stay there.
  read_growth: 'auto',
  draft_page: 'approve',
  draft_offer: 'approve',
  // The aftercare skill's tools start at approve for the same reason.
  check_in_after_job: 'approve',
  ask_for_review: 'approve',
  chase_complaint: 'approve',
  // The outreach prep skill's tools start at approve for the same reason.
  add_prospect: 'approve',
  message_prospect: 'approve',
  hand_over_call: 'approve',
  close_prospect: 'approve',
  // The booking rule acts at approve and records each round for review.
  offer_job_round: 'approve',
  // The team skill's tools start at approve for the same reason.
  keep_paperwork_status: 'approve',
  ask_for_paperwork: 'approve',
  score_handyman: 'approve',
  give_feedback: 'approve',
  take_returned_paper: 'approve',
  // The money skill's tool acts at approve too, and Ben reviews each match it records.
  match_payment: 'approve',
} as const satisfies Record<string, AutonomyLevel>;
export type LadderAction = keyof typeof LAUNCH_AUTONOMY;

/**
 * The actions the ladder never promotes past `approve`: a page or an offer reaches a customer only
 * once the founder says yes, for good (HAO-1300).
 */
export const CLOSED_AT_APPROVE: readonly string[] = ['draft_page', 'draft_offer'];

/**
 * The growth skill's actions, whose level the ladder shows but does not move: its read has no level
 * to hold and its drafts are closed at approve. The founder's one control is the setting `growth.drafting`.
 */
export const FIXED_LEVEL_ACTIONS: readonly string[] = ['read_growth', ...CLOSED_AT_APPROVE];

/** The level an action starts at before anyone moves it. */
export const launchAutonomy = (action: string): AutonomyLevel =>
  (LAUNCH_AUTONOMY as Record<string, AutonomyLevel>)[action] ?? 'approve';

/** The ladder's moves: a person promotes or demotes, and a regression demotes on its own. */
export const AUTONOMY_CHANGE_CAUSES = ['promoted', 'demoted', 'auto_demoted'] as const;
export type AutonomyChangeCause = (typeof AUTONOMY_CHANGE_CAUSES)[number];

/** The `settings` key an action's level is kept under, per segment (`*` for every segment). */
export const autonomySettingKey = (action: string, segment: string | null): string =>
  `autonomy.level:${action}:${segment ?? '*'}`;

/**
 * What Ben can tag a reviewed decision with, after the fact (PRD.md confirmed tension 1; EVALS.md
 * section 1 principle 5). Words from this list only, so a tag can sit in the event.
 */
export const REVIEW_TAGS = [
  'asked_repeat_question',
  'too_many_questions',
  'missed_photo',
  'wrong_category',
  'invented_fact',
  'should_have_escalated',
  'should_have_offered_call',
  'tone',
  'other',
] as const;
export type ReviewTag = (typeof REVIEW_TAGS)[number];
