/**
 * The skill register: what Handy's one agent can do, and who owns each thing that can need a person.
 *
 * Handy OS runs one agent, not one agent per stage. Its job's stage picks a skill, the skill picks the
 * tools, and every tool acts through the one-path rules. A skill is a folder of instructions
 * (`packages/agents/src/skills`); this register is the closed list of them. It names each skill's
 * stages, the card kinds it takes off Ben's pile, what wakes it, its tools at their autonomy level,
 * and the seat of people it hands to. `skills.test.ts` fails on a card kind nobody owns, and the
 * agents package's test fails when a skill folder and this register disagree.
 *
 * `built` is false for a skill whose piece of the plan has not landed: it owns its stages and card
 * kinds on paper, rules still do the work, and Ben's pile still gets its kinds. A built skill's
 * folder exists and its stage's tools are the ones listed here.
 */
import type { AgentTool, AutonomyLevel } from './agent-tools';
import type { ExceptionKind } from './exceptions';
import { LEAD_AUTONOMY_AT_LAUNCH, type LeadState, type LeadTool } from './lead-agent';
import { HANDYMAN_FIRST_MINUTES, type QueueJobType } from './queue';
import { QUOTE_GUARANTEE_MONTHS } from './settings';
import type { JobStage, QuoteApprovalSource } from './vocabulary';

export const SKILL_IDS = [
  'scoping',
  'quoted',
  'job_day',
  'landlord',
  'booking',
  'aftercare',
  'money',
  'team',
  'watch',
  'outreach_prep',
  'growth',
] as const;
export type SkillId = (typeof SKILL_IDS)[number];

/**
 * The seats where a person plugs in: the only work the plan leaves to people. The `outreach` seat is
 * the call a person makes once a prospect's stage is ready for one: the agent's outreach skill does
 * the messaging and the preparing (captain's direction of 14 Dec 2026).
 */
export const SEATS = ['calls', 'complaints', 'outreach', 'sign_offs'] as const;
export type Seat = (typeof SEATS)[number];

/** What wakes the agent: a message, a payment, a handyman's update, a clock or a job that stopped moving. */
export const WAKES = ['message', 'payment', 'handyman_update', 'clock', 'stuck_job'] as const;
export type Wake = (typeof WAKES)[number];

export interface SkillEntry {
  /** Which piece of the build lands it: 1 is the foundation, with the four skills that already ran. */
  piece: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  built: boolean;
  /** The lead states whose turns this skill reads, and so the stage blocks its folder holds. */
  stages: readonly LeadState[];
  /** The exception kinds this skill resolves with no person once it is built. */
  cardKinds: readonly ExceptionKind[];
  wakes: readonly Wake[];
  /** The tools its stages mount, with the level each starts at. */
  tools: Readonly<Partial<Record<AgentTool, AutonomyLevel>>>;
  /** The seat it hands to first, for a reason on the closed hand-off list. */
  seat: Seat;
}

const launchLevels = (tools: readonly LeadTool[]) =>
  Object.fromEntries(tools.map((tool) => [tool, LEAD_AUTONOMY_AT_LAUNCH[tool]])) as SkillEntry['tools'];

export const SKILLS = {
  scoping: {
    piece: 1,
    built: true,
    stages: ['chat_scoping', 'ready', 'not_serviceable'],
    cardKinds: ['message_unsent', 'escalation'],
    wakes: ['message', 'clock'],
    tools: launchLevels([
      'update_brief',
      'offer_call',
      'business_facts',
      'check_area',
      'send_message',
      'transition',
      'propose_slots',
      'flag_human',
      'escalate',
      'record_home_issue',
    ]),
    seat: 'calls',
  },
  quoted: {
    piece: 1,
    built: true,
    stages: ['quoted'],
    cardKinds: ['found_work', 'outside_guardrails'],
    wakes: ['message', 'clock'],
    tools: launchLevels([
      'read_quote',
      'record_response',
      'business_facts',
      'set_quote_name',
      'send_message',
      'propose_slots',
      'flag_human',
      'escalate',
      'offer_call',
    ]),
    seat: 'calls',
  },
  job_day: {
    piece: 1,
    built: true,
    stages: ['booked'],
    cardKinds: [],
    wakes: ['message', 'handyman_update'],
    tools: launchLevels([
      'read_quote',
      'business_facts',
      'set_quote_name',
      'send_message',
      'read_case_notes',
      'propose_slots',
      'flag_human',
      'escalate',
      'offer_call',
    ]),
    seat: 'complaints',
  },
  landlord: {
    piece: 1,
    built: true,
    stages: ['landlord'],
    cardKinds: [],
    wakes: ['message', 'clock'],
    tools: launchLevels([
      'business_facts',
      'send_message',
      'read_quote',
      'flag_human',
      'escalate',
      'send_homes_link',
      'visit_days',
      'ask_visit_day',
      'ask_next_visit',
      'ask_home_place',
      'ask_home_item',
      'read_paper',
      'ask_file_paper',
    ]),
    seat: 'outreach',
  },
  booking: {
    piece: 4,
    built: false,
    stages: [],
    // Dispatch acts before a card; manual commitments still belong to calls.
    cardKinds: ['unassigned', 'paid_without_date'],
    wakes: ['payment', 'handyman_update', 'clock'],
    tools: {
      offer_job_round: 'approve',
    },
    seat: 'calls',
  },
  aftercare: {
    piece: 3,
    built: true,
    // The chat after the work is done is this skill's; the clock wakes its three tools. A failed
    // completion check is its wake too, handled by the existing completion check and backstop (the
    // handyman first, Ben's card at two working hours): the skill asks its customer nothing while
    // that card stands (rule B13).
    stages: ['post_job'],
    // A complaint stays a seat's card for good: the skill acts on it first (it chases the handyman it
    // was passed to) and raises it only when he stays silent, so it owns no card kind outright.
    cardKinds: [],
    wakes: ['message', 'clock'],
    tools: {
      ...launchLevels(['business_facts', 'send_message', 'read_case_notes', 'flag_human']),
      check_in_after_job: 'approve',
      ask_for_review: 'approve',
      chase_complaint: 'approve',
    },
    seat: 'complaints',
  },
  /**
   * The clock wakes it on money that paid for nothing, which it matches to the refund the sign-offs
   * seat gives (`match_payment`): a refund stays a person's, so the skill hands it over ready and never
   * asks the provider itself. Its other kinds still need a person (`MONEY_KINDS_WITH_A_PERSON`).
   */
  money: {
    piece: 5,
    built: true,
    stages: [],
    cardKinds: ['unallocated_payment', 'payment_failed', 'payout_failed', 'anomaly', 'receipt_to_check'],
    wakes: ['clock'],
    tools: { match_payment: 'approve' },
    seat: 'sign_offs',
  },
  /**
   * The team skill keeps handymen's paperwork as a status and scores their quality from the record
   * (HAO-1113 piece 6). The plan gives it no card kind from Ben's pile: availability's weekly question
   * stays a rule of its own, and a paper that ends is a status and a fixed ask, never a card. It reads
   * no chat stage; the clock wakes it, and so does a photo a handyman sends back after an ask.
   */
  team: {
    piece: 6,
    built: true,
    stages: [],
    cardKinds: [],
    wakes: ['handyman_update', 'clock'],
    tools: {
      keep_paperwork_status: 'approve',
      ask_for_paperwork: 'approve',
      score_handyman: 'approve',
      give_feedback: 'approve',
      take_returned_paper: 'approve',
    },
    seat: 'sign_offs',
  },
  watch: {
    piece: 2,
    built: true,
    stages: [],
    cardKinds: ['held'],
    // Only the clock runs it today; a stalled job reaches Ben as the existing stall card until the
    // stuck-job wake is built.
    wakes: ['clock'],
    tools: { close_quiet_chat: 'approve', clear_moot_hold: 'approve' },
    seat: 'calls',
  },
  /**
   * Outreach itself (the captain's direction): the agent takes up past customers, partners and the
   * friends a customer referred, messages them, and hands a person the call only at the `ready`
   * stage. It has no job stage and takes no kind from Ben's pile, so it owns no card kind; the call it
   * hands over is a `held` card of reason `outreach_call_ready`, which the outreach seat keeps.
   */
  outreach_prep: {
    piece: 7,
    built: true,
    stages: [],
    cardKinds: [],
    wakes: ['clock'],
    tools: {
      add_prospect: 'approve',
      message_prospect: 'approve',
      hand_over_call: 'approve',
      close_prospect: 'approve',
    },
    seat: 'outreach',
  },
  /**
   * The drafts of pages and offers the founder approves (HAO-1300). It has no job stage and no card
   * kind from Ben's pile: a weekly clock wakes it, it reads figures and job ids, and it drafts for the
   * founder's sign-off. Both drafting tools stay at approve for good (`CLOSED_AT_APPROVE`).
   */
  growth: {
    piece: 8,
    built: true,
    stages: [],
    cardKinds: [],
    wakes: ['clock'],
    tools: { read_growth: 'auto', draft_page: 'approve', draft_offer: 'approve' },
    seat: 'sign_offs',
  },
} as const satisfies Record<SkillId, SkillEntry>;

/**
 * The two deterministic watch actions that run as rules: they act at approve and at auto alike, with
 * Ben reviewing afterwards, so only `never` stops them (HAO-1113's review, rules-review-after).
 */
export const RULE_RUN_ACTIONS: readonly string[] = [
  'close_quiet_chat',
  'clear_moot_hold',
  'check_in_after_job',
  'ask_for_review',
  'chase_complaint',
  'add_prospect',
  'message_prospect',
  'hand_over_call',
  'close_prospect',
  'offer_job_round',
  'keep_paperwork_status',
  'ask_for_paperwork',
  'score_handyman',
  'give_feedback',
  'take_returned_paper',
  'match_payment',
];

/**
 * When the aftercare skill's clock acts, counted from the job reaching `done`, or from the event named.
 * A message to the customer goes only inside WhatsApp's 24-hour window, which a send outside it never
 * may (it stays `never` on the ladder), so each ask has a span to wait for that window and then lapses.
 */
export const AFTERCARE_TIMING = {
  /** The check that the work went well goes from a day after the job is done... */
  checkInAfterHours: 24,
  /** ...and lapses with the window still shut five days on. */
  checkInLapsesAfterDays: 5,
  /** A finished job's conversation can take her reply, a referral and a guarantee claim for as long as the workmanship guarantee runs. */
  finishedChatLapsesAfterDays: Math.ceil(QUOTE_GUARANTEE_MONTHS * 30.5),
  /** The desk answers the customer's reply first; the ask for a review follows it by this long... */
  reviewAfterReplyMinutes: 30,
  /** ...and goes while the reply still holds the window open. */
  reviewWithinReplyHours: 20,
  /**
   * A complaint passed to a handyman is chased once when he has said nothing to the customer for this
   * many working minutes (on the contact hours the handyman's nudge uses), half of Ben's wait...
   */
  complaintReminderWorkingMinutes: HANDYMAN_FIRST_MINUTES / 2,
  /** ...and goes to the complaints seat after `HANDYMAN_FIRST_MINUTES` of them (the founder's 18 Nov 2026 decision, ruling 248). */
} as const;

/** The reason on the complaint card the aftercare skill raises when the handyman stayed silent. */
export const COMPLAINT_HANDYMAN_SILENT_REASON = 'handyman_silent';

/**
 * The held cards the watch skill clears with no person once their job has ended. Each is a card raised
 * by a rule on a job's own record, with no message to answer and no held item to release. Every other
 * `held` reason still needs a person.
 */
export const WATCH_HELD_REASONS = ['no_bookable_dates', 'address_missing', 'address_outside_quote'] as const;

/** Days a quoted chat may stand with no acceptance before the watch closes it (rule A11). */
export const STALE_QUOTE_DAYS = 30;

/**
 * Who owns one open card. The watch skill owns the kind `held`, but it clears only a card whose job has
 * ended, and an ended job has no owner; a held card on a live job is still a person's, so it stays on
 * the seat and on the queue.
 */
export function cardOwner(card: { kind: ExceptionKind; reason?: string }): ReturnType<typeof cardKindOwner> {
  if (card.kind === 'held' && card.reason === OUTREACH_CALL_READY_REASON)
    return { seat: SKILLS.outreach_prep.seat };
  const owner = cardKindOwner(card.kind);
  // A money card still open is one the skill has not resolved (it left it for Ben, or has not reached
  // it yet), so a person holds it; the job goes back to its skill when the card closes.
  return owner.skill === 'watch' || owner.skill === 'money' ? { seat: SKILLS[owner.skill].seat } : owner;
}

/**
 * The money skill's card kinds it does not resolve yet: each still reaches a person. A kind leaves this
 * list in the change that lands its resolution.
 */
export const MONEY_KINDS_WITH_A_PERSON: readonly ExceptionKind[] = [
  'payment_failed',
  'payout_failed',
  'anomaly',
  'receipt_to_check',
];

/**
 * The seat a card kind reaches when nothing has resolved it: a seat's own kind, a kind whose skill is
 * not built, or a money kind the skill does not resolve yet. Null for a kind a built skill resolves.
 */
export function seatReachedBy(kind: ExceptionKind): Seat | null {
  const owner = cardKindOwner(kind);
  if (owner.seat) return owner.seat;
  const skill = SKILLS[owner.skill];
  if (!skill.built || (owner.skill === 'money' && MONEY_KINDS_WITH_A_PERSON.includes(kind)))
    return skill.seat;
  return null;
}

/** The `held` card the outreach skill raises when a prospect is ready for a person's call. */
export const OUTREACH_CALL_READY_REASON = 'outreach_call_ready';

/** The card kinds that stay with a person for good, and the seat each one belongs to. */
export const SEAT_CARD_KINDS = {
  complaint: 'complaints',
  call_to_reconcile: 'calls',
  refund: 'sign_offs',
  below_paid: 'sign_offs',
} as const satisfies Partial<Record<ExceptionKind, Seat>>;

/** Who owns a card kind: a skill that resolves it, or a seat that keeps it. Every kind has exactly one. */
export function cardKindOwner(
  kind: ExceptionKind,
): { skill: SkillId; seat?: undefined } | { seat: Seat; skill?: undefined } {
  const seat = (SEAT_CARD_KINDS as Partial<Record<ExceptionKind, Seat>>)[kind];
  if (seat) return { seat };
  const skill = SKILL_IDS.find((id) => (SKILLS[id].cardKinds as readonly ExceptionKind[]).includes(kind));
  if (!skill) throw new Error(`the card kind ${kind} has no owner in the skill register`);
  return { skill };
}

/** The skill a job's stage belongs to; null at a stage where the job is over. */
export const STAGE_SKILL = {
  enquiry: 'scoping',
  scoping: 'scoping',
  chat_scoping: 'scoping',
  quoted: 'quoted',
  accepted: 'booking',
  scheduled: 'booking',
  in_progress: 'job_day',
  verifying: 'job_day',
  done: 'money',
  closed: null,
  cancelled: null,
  not_serviceable: null,
} as const satisfies Record<JobStage, SkillId | null>;

/**
 * Whom a job belongs to: a built skill its stage picks, the seat holding it for a person, or the
 * rules, which run a stage whose skill is not built yet.
 */
export const JOB_OWNERS = [
  ...SKILL_IDS,
  'rules',
  'seat:calls',
  'seat:complaints',
  'seat:outreach',
  'seat:sign_offs',
] as const;
export type JobOwner = (typeof JOB_OWNERS)[number];

/**
 * The owner of a live job, or null once it is over. An owner is a record, for Oversee and the 8am
 * brief: it is not the contact lock, not a capability and not authority to charge or change anything;
 * every action still passes `can` and the one-path rules. An open card of a kind a seat keeps, one an
 * unbuilt skill would resolve, or one `cardOwner` leaves with a seat, makes the seat the owner, because
 * a person still takes that card from Ben's pile. Any other card leaves the job with its stage's skill,
 * who the card is for; a stage whose skill is not built belongs to the rules.
 */
export function jobOwner(job: { stage: JobStage; openCardKinds: readonly ExceptionKind[] }): JobOwner | null {
  const skill = STAGE_SKILL[job.stage];
  if (!skill) return null;
  for (const kind of job.openCardKinds) {
    const owner = cardOwner({ kind });
    if (owner.seat) return `seat:${owner.seat}` as const;
    if (!SKILLS[owner.skill].built) return `seat:${SKILLS[owner.skill].seat}` as const;
  }
  return SKILLS[skill].built ? skill : 'rules';
}

/**
 * The clocks that run beside the queue (the unsent-quote watch, the home-visit planner) have no
 * queue job to record, so they are not written to the decision record a second time: what they do
 * is already an ordinary event under the clock's own actor. The decision reader (`readClockActions`,
 * @handy-os/desk) names those events by actor, with the skill whose stage the clock keeps moving and
 * the clock's own name as its reason, as `RULE_SKILL` does for queued work.
 */
export const CLOCK_ACTORS = {
  'system:unsent_quotes': { skill: 'quoted', reason: 'unsent_quote_watch' },
  'system:home_visit_planner': { skill: 'landlord', reason: 'home_visit_clock' },
} as const satisfies Record<string, { skill: SkillId; reason: string }>;
export type ClockActor = keyof typeof CLOCK_ACTORS;

/**
 * Effects a clock has through another writer's events, with the clock's skill and reason: the home-visit
 * clock's notices come from its own actor, and the watch's approvals are written as the picks
 * approver, so one counts only when its payload names `source: 'unsent_quote_watch'`; approvals made
 * before that marker existed stay unattributed.
 */
export const CLOCK_EFFECTS = [
  {
    type: 'quote.version_approved',
    actor: 'agent:picks',
    skill: 'quoted',
    reason: 'unsent_quote_watch',
    source: 'unsent_quote_watch',
  },
  {
    type: 'home_visit.tenant_told',
    actor: 'system:home_visit',
    skill: 'landlord',
    reason: 'home_visit_notice',
  },
  {
    type: 'home_visit.landlord_told',
    actor: 'system:home_visit',
    skill: 'landlord',
    reason: 'home_visit_notice',
  },
  // The outreach skill's own actor writes only these four: its reasons are the words of OUTREACH_REASONS.
  {
    type: 'outreach.prospect_added',
    actor: 'system:outreach',
    skill: 'outreach_prep',
    reason: 'prospect_found',
  },
  {
    type: 'outreach.messaged',
    actor: 'system:outreach',
    skill: 'outreach_prep',
    reason: 'prospect_messaged',
  },
  {
    type: 'outreach.call_handed',
    actor: 'system:outreach',
    skill: 'outreach_prep',
    reason: 'prospect_ready',
  },
  { type: 'outreach.closed', actor: 'system:outreach', skill: 'outreach_prep', reason: 'prospect_closed' },
  // The team skill's own actor writes only these six: its reasons are the keys of TEAM_REASONS.
  { type: 'team.paperwork_status', actor: 'system:team', skill: 'team', reason: 'paperwork_checked' },
  { type: 'team.paperwork_asked', actor: 'system:team', skill: 'team', reason: 'paperwork_asked' },
  { type: 'team.quality_scored', actor: 'system:team', skill: 'team', reason: 'quality_scored' },
  { type: 'team.feedback_given', actor: 'system:team', skill: 'team', reason: 'feedback_given' },
  { type: 'team.paper_read', actor: 'system:team', skill: 'team', reason: 'paper_read' },
  { type: 'team.insurance_taken', actor: 'system:team', skill: 'team', reason: 'insurance_taken' },
] as const satisfies readonly {
  type: string;
  actor: string;
  skill: SkillId;
  reason: string;
  source?: QuoteApprovalSource;
}[];

/**
 * The skill a rule-run piece of queued work belongs to. A rule is fixed code, so its reason on the
 * decision record is its own name; the skill says whose stage it keeps moving.
 */
export const RULE_SKILL = {
  'case.released': 'scoping',
  'case.staff_return': 'scoping',
  'case.model_retry': 'scoping',
  'case.draft_retry': 'scoping',
  'inbound.message.retry': 'scoping',
  'desk.holding_line': 'scoping',
  'desk.delivery_unknown_due': 'scoping',
  'desk.inbound_recovery_due': 'scoping',
  'lead.nudges.start': 'scoping',
  'communication.confirm_preference': 'scoping',
  'communication.stop_resume_check': 'scoping',
  'greeting.follow_up': 'scoping',
  'case.scoped': 'scoping',
  'media.review_due': 'scoping',
  'call.remind': 'scoping',
  'call.follow_up': 'scoping',
  'call.ben_missed': 'scoping',
  'call.missed_check': 'scoping',
  'call.alert': 'scoping',
  'call.ready_check': 'scoping',
  'call.ring': 'scoping',
  'call.line_check': 'scoping',
  'call.line_notice': 'scoping',
  'call.recording.store': 'scoping',
  'call.summarise': 'scoping',
  'desk.waiting_notice': 'watch',
  'quote.wait_update': 'quoted',
  'quote.wait_alert': 'quoted',
  'quote.tell_availability': 'quoted',
  'quote.refresh_flex': 'quoted',
  'quote.flex_refresh': 'quoted',
  'quote.flex_renew': 'quoted',
  'quote.redraft': 'quoted',
  'quote.restart': 'quoted',
  'quote.send_link': 'quoted',
  'quote.follow_up': 'quoted',
  'extra.price': 'quoted',
  'extra.chase': 'quoted',
  'extra.alert': 'quoted',
  'materials.import': 'quoted',
  'customer.handyman_assigned': 'job_day',
  'job.cancelled_notice': 'job_day',
  'job.early_start_door_wait': 'job_day',
  'masked.relay': 'job_day',
  'masked.reassigned': 'job_day',
  'handyman.notify': 'job_day',
  'handyman.backstop': 'job_day',
  'night_visit.tick': 'job_day',
  'night_visit.price_rest': 'job_day',
  'night_visit.told': 'job_day',
  'night_visit.refund_charge': 'job_day',
  'night_visit.alert_ben': 'job_day',
  'landlord.join': 'landlord',
  'landlord.price_reminder': 'landlord',
  'landlord.emergency_notice': 'landlord',
  'landlord.finished_notice': 'landlord',
  'landlord_plan.notice': 'landlord',
  'landlord_plan.auto_book': 'landlord',
  'landlord_plan.booked_notice': 'landlord',
  'home_paper.notice': 'landlord',
  'gas_card.renewal': 'landlord',
  'home_visit.room_read': 'landlord',
  'home_visit.finding': 'landlord',
  'home_visit.late_notice': 'landlord',
  'home_visit.report': 'landlord',
  'home_visit.called_off': 'landlord',
  'home_issue.price': 'landlord',
  'home_issue.tenant_notice': 'landlord',
  'booking.day_move': 'booking',
  'booking.late_notice': 'booking',
  'booking.confirm_notice': 'booking',
  'booking.address_ask': 'booking',
  'booking.paid_day_ask': 'booking',
  'booking.paid_day_fallback': 'booking',
  'booking.address_check': 'booking',
  'booking.reminder_run': 'booking',
  'booking.reminder': 'booking',
  'tenant_picks.link_notice': 'booking',
  'tenant_picks.window_end': 'booking',
  'feed.post_job': 'booking',
  'picks.no_offer_alert': 'booking',
  'picks.offers_close': 'booking',
  'picks.ben_owns': 'booking',
  'picks.unclaimed': 'booking',
  'picks.flex_due': 'booking',
  'picks.gap_ask': 'booking',
  'picks.gap_lapse': 'booking',
  'picks.alert': 'booking',
  'picks.offer_lapse': 'booking',
  'picks.tell_customer': 'booking',
  'availability.nudge_run': 'team',
  'availability.nudge': 'team',
  'availability.week_confirmed': 'team',
  'team.paper_returned': 'team',
  'checkout.expire': 'money',
  'checkout.cancel_payment': 'money',
  'invoice.present': 'money',
  'invoice.remind': 'money',
  'payout.weekly_run': 'money',
  'measuring_agent.weekly': 'watch',
  'desk_score.nightly': 'watch',
  'growth.draft_lapse': 'growth',
  'growth.weekly': 'growth',
  'growth.preview_clear': 'growth',
  'growth.search_console': 'growth',
  'growth.maps_rank': 'growth',
  'growth.page_indexing': 'growth',
} as const satisfies Record<QueueJobType, SkillId>;

/** Every lead state's skill: the one whose folder holds that state's block. */
export function skillOfState(state: LeadState): SkillId {
  const skill = SKILL_IDS.find((id) => (SKILLS[id].stages as readonly LeadState[]).includes(state));
  if (!skill) throw new Error(`the lead state ${state} belongs to no skill`);
  return skill;
}

/**
 * The one question aftercare asks when a guarantee request does not say whether the fault has happened. The case
 * router's reply sends it on its own, so what the desk says never stands for it.
 */
export const CLAIM_QUESTION = 'Has the fault already happened, and what do you see?';
