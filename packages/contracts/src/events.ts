import { z } from 'zod';
import { LANDLORD_REMINDER_STEPS } from './tenant-repair';
import { COPY_NAMES, type CopyName } from './image-variants';
import { JOB_SUBCATEGORIES } from './job-subcategories';
import { TouchPayload } from './touch';
import {
  AGENT_TOOLS,
  AUTONOMY_CHANGE_CAUSES,
  AUTONOMY_LEVELS,
  DECISION_VERDICTS,
  REVIEW_TAGS,
} from './agent-tools';
import {
  EARLY_START_HOWS,
  HOME_CHECK_KINDS,
  HOME_PAPER_KINDS,
  HOME_PLACE_KINDS,
  HOME_CHECK_STATES,
  HOME_VISIT_SLOTS,
  LANDLORD_KINDS,
  AGENT_NAMES,
  AGREED_PAY_BASES,
  ASSIGNMENT_ROLES,
  PAY_RULES,
  BRIDGE_STATUSES,
  BALANCE_SERVICES,
  CALL_ALERT_KINDS,
  CALL_DIRECTIONS,
  CALL_STATUSES,
  CHANNELS,
  CONSENT_KINDS,
  CONSENT_SCOPES,
  STOP_LIFT_REASONS,
  CONVERSATION_CONTROLS,
  DOCUMENT_KINDS,
  EMAIL_LOG_SOURCES,
  FOUND_WORK_BEN_REASONS,
  ERASURE_VERIFICATIONS,
  ESCALATION_REASONS,
  ENVELOPE_BREACH_KINDS,
  ENVELOPE_CHECKS,
  INSTANT_JUDGED_REASONS,
  BOOKING_MOVE_KINDS,
  BOOKING_MOVE_OUTCOMES,
  BOOKING_MOVE_REASONS,
  BOOKING_RELEASE_REASONS,
  CHECKOUT_STATUSES,
  DIARY_SLOTS,
  IDENTIFIER_KINDS,
  JOB_CATEGORIES,
  JOB_STAGES,
  TIME_CHANGE_REASONS,
  PROGRESS_STEPS,
  QUOTE_FOLLOW_UP_LINES,
  QUOTE_RING_OUTCOMES,
  QUOTE_FOLLOW_UP_STEPS,
  QUOTE_LINE_STATUSES,
  SERVICE_OPTIONS,
  LOGIN_PROVIDERS,
  MEMBERSHIP_ROLES,
  MESSAGE_CHANNELS,
  OFFER_DECLINE_REASONS,
  OFFER_RESPONSES,
  OUTBOUND_PURPOSES,
  PARTY_KINDS,
  PARTY_SOURCES,
  QUOTE_REISSUE_KINDS,
  REDACTION_REASONS,
  SEND_REFUSALS,
  SENDER_CHANNELS,
  SKU_KINDS,
  MATERIAL_SUPPLIERS,
  SUPPLIER_ORDER_WITHDRAWALS,
  MATERIAL_GROUPS,
  MATERIAL_IMPORT_SOURCES,
  TRAVEL_TIME_SOURCES,
  TURN_DIRECTIONS,
  INTAKE_OUTCOMES,
  INTAKE_REASONS,
  INBOUND_RECEIPT_CHANNELS,
  INBOUND_RECEIPT_STATUSES,
  WHATSAPP_FAILURES,
  MASKED_SESSION_CLOSE_REASONS,
  FEED_POST_KINDS,
  HOME_ISSUE_KINDS,
  FEED_REACTIONS,
  FEED_TAKE_DOWN_REASONS,
  GAP_OFFER_STATUSES,
  JOB_CLAIM_STATUSES,
  PICKS_ALERT_KINDS,
  JOB_OFFER_OUTCOMES,
  OPEN_QUESTION_IMPACTS,
  QUOTE_APPROVAL_SOURCES,
} from './vocabulary';
import {
  AGREEMENT_CLAUSES,
  BANK_PAYOUT_PROVIDERS,
  CIS_STATUSES,
  CIS_VERIFICATION_SOURCES,
  IsoDate,
  LEDGER_ACCOUNTS,
  LEDGER_ENTRY_KINDS,
  LINE_CATEGORIES,
  LINE_KINDS,
  PAYMENT_KINDS,
  PAYMENT_OPTIONS,
  PAYOUT_RUN_STATUSES,
  Pence,
  POSTING_DIRECTIONS,
} from './money';
import {
  EXCEPTION_ASSIGNEES,
  EXCEPTION_KINDS,
  EXCEPTION_RESOLUTIONS,
  ESCALATIONS,
  PAYOUT_REVERSAL_REASONS,
  QUOTE_REVIEW_REASONS,
  REFUND_REASONS,
} from './exceptions';
import { KB_ENTRY_STATUSES, KB_FACT_CHECKS, KB_SIGNERS, KB_TOPICS } from './knowledge-base';
import { ContextMarkedPayload, ContextReadPayload } from './customer-context';
import { TailoringVersion } from './tailoring';
import { LEAD_STATES } from './lead-agent';
import { QUEUE_JOB_TYPES } from './queue';
import { JOB_OWNERS, SKILL_IDS } from './skills';
import { CARD_DECLINE_REASONS, QuotePageInteractionPayload } from './quote-express';
import { LANDLORD_PLAN_END_REASONS } from './landlord-plan';
import { ROLES } from './roles';
import {
  CommitmentAcknowledgedPayload,
  CommitmentClosedPayload,
  CommitmentRevisedPayload,
  CommitmentHeldPayload,
  CommitmentMovedPayload,
  CommitmentOpenedPayload,
} from './commitments';
import { EffectIntentMovedPayload, EffectIntentRecordedPayload } from './effects';
import { SCOPED_OPERATION_PATTERN } from './scoped-grants';
import { GROWTH_DRAFT_KINDS } from './growth-drafts';
import { OUTREACH_CLOSE_REASONS, OUTREACH_DECISIONS, OUTREACH_KINDS } from './outreach';
import { PAPERWORK_ITEMS, PAPERWORK_STATES, QUALITY_BANDS } from './team';
import { RETURNED_PAPER_OUTCOMES } from './team-paper';
import { SEARCH_CONSOLE_STATES } from './search-console';
import { MAPS_RANK_STATES } from './maps-rank';
import { PAGE_INDEXING_HOSTS } from './page-indexing';
import { TREG_OUTCOMES, TREG_REFUSALS } from './treg';
import type { Actor } from './actors';

/**
 * The event vocabulary: every state change the system can record, closed.
 *
 * Each domain table below is written only by a command that appends one of its events in the same
 * transaction, through the one event path (`appendEvent` in @handy-os/db). The database refuses a
 * transaction that changes a row of a domain table without an event whose subject is that row, so a
 * new table needs an entry here before a single row of it can be written.
 *
 * A payload carries ids and state, never contact details or free text a person wrote: the event
 * record is append-only, so anything put in it cannot be erased later. The row the event points at
 * holds the personal data; the event says that it changed.
 */

export const SPAM_TAG_STATUSES = ['tagged', 'checked', 'untagged'] as const;
export type SpamTagStatus = (typeof SPAM_TAG_STATUSES)[number];

/** The tables whose rows are state: every change to one is an event. The database test holds this list to the schema. */
export const DOMAIN_TABLES = [
  'businesses',
  'parties',
  'party_identifiers',
  'memberships',
  'role_assignments',
  'login_identities',
  'properties',
  'objectives',
  'jobs',
  'tasks',
  'task_dependencies',
  'offers',
  'assignments',
  'contractor_profiles',
  'contractor_rate_cards',
  'availability_patterns',
  'availability_exceptions',
  'on_call_nights',
  'night_visits',
  'agreed_pay',
  'blocked_dates',
  'settings',
  'travel_times',
  'consents',
  'documents',
  'conversations',
  'turns',
  'case_files',
  'exceptions',
  'sender_identities',
  'calls',
  'bridge_calls',
  'ledger_entries',
  'ledger_postings',
  'invoices',
  'payments',
  'payouts',
  'payout_runs',
  'payout_recipients',
  'cis_verifications',
  'cis_statements',
  'contractor_tax_profiles',
  'self_billing_agreements',
  'contractor_agreements',
  'skus',
  'quotes',
  'quote_versions',
  'quote_lines',
  'quote_line_materials',
  'quote_links',
  'quote_price_locks',
  'bookings',
  'checkouts',
  'job_completions',
  'extra_work',
  'site_quotes',
  'estimate_adjustments',
  'erasure_requests',
  'decision_rationales',
  'growth_drafts',
  'page_records',
  'search_console_reads',
  'maps_rank_runs',
  'maps_rank_points',
  'page_indexing_reads',
  'page_indexing_weeks',
  'treg_calls',
  'state_config',
  'masked_sessions',
  'material_imports',
  'knowledge_base_entries',
  'knowledge_base_versions',
  'setting_versions',
  'setting_proposals',
  'feed_posts',
  'feed_guesses',
  'feed_reactions',
  'feed_comments',
  'job_offers',
  'job_claims',
  'picks_alerts',
  'gap_offers',
  'inbound_receipts',
  'email_log',
  'landlords',
  'landlord_notes',
  'tenancies',
  'home_papers',
  'gas_cards',
  'home_issues',
  'home_places',
  'home_items',
  'home_visits',
  'home_visit_checks',
  'landlord_plans',
  'landlord_recaps',
  'landlord_plan_homes',
  'landlord_charges',
  'notes',
  'spam_tags',
  'desk_score_days',
  'desk_chat_marks',
  'merchant_branches',
  'supplier_orders',
  'supplier_order_lines',
  'handyman_abilities',
  'job_parts',
  'commitments',
  'effect_intents',
  'access_grants',
] as const;
export type DomainTable = (typeof DOMAIN_TABLES)[number];

export interface EventDefinition {
  /** The table whose row the event is about. */
  readonly subject: DomainTable;
  /** The payload's schema version; raise it when the payload's shape changes. */
  readonly version: number;
  readonly payload: z.ZodType;
  /** Integrations to feed from this event, each a row in the outbox written with it. */
  readonly outbox?: readonly string[];
  /** Which events of the type feed `outbox`, read from the checked payload. Absent, every one does. */
  readonly outboxIf?: (payload: unknown) => boolean;
}

/**
 * The outbox topic the desk is fed from: one row per inbound turn, written with the turn. The
 * worker consumes it, and a row stays pending until the desk has answered the turn and kept its
 * record, so a turn whose handling died half way is handed over again. A row is due from the
 * moment the turn was recorded as happening (the event's `occurredAt`), by the clock that recorded it.
 */
export const DESK_INBOUND_TOPIC = 'desk.inbound';

const none = z.strictObject({});
const id = z.uuid();

/**
 * What justified a stage move: the row or event that caused it, as `<kind>:<id>` (`payment.received:<uuid>`,
 * `progress:complete`). Ids and state, never words.
 */
export const TransitionEvidence = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z][a-z0-9_.-]*(?::[A-Za-z0-9_.:-]+)?$/, 'evidence is <kind>:<id>, ids only');
export type TransitionEvidence = z.infer<typeof TransitionEvidence>;

/** What an agent decided to do, as a dotted or underscored name (`send_message`, `transition.scoping`). */
export const DecisionAction = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/, 'an action is a dotted or underscored name');
/** An argument's name. */
export const DecisionArgumentName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/);
/**
 * An argument's value: an id, a flag, a number or a short identifier. A phone number, an email
 * address, a postcode with a space or a sentence does not fit, which is the point: the decision log
 * is append-only and can never be erased.
 */
export const DecisionArgumentValue = z.union([
  z.uuid(),
  z.boolean(),
  z.number().finite(),
  z.string().regex(/^[a-z0-9][a-z0-9_.:-]{0,79}$/i, 'an argument is an id or a short identifier'),
]);
/**
 * One line, so the log reads as a log. A model wrote it about a case, so it may name a person or
 * repeat what they said: it lives in the erasable `decision_rationales` row, never in an event.
 */
export const DecisionRationale = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[^\n\r]*$/, 'a rationale is one line');
/** A calendar day in the business's own time zone, as 'YYYY-MM-DD'. */
const day = z.iso.date();
const pence = z.number().int().min(0);
const versionNo = z.number().int().min(1);
/** Why a row's personal content was removed, and the erasure request behind it when there was one. */
const redaction = z.strictObject({ reason: z.enum(REDACTION_REASONS), requestId: id.optional() });

const decisionPayload = z.strictObject({
  decisionId: id,
  agent: z.enum(AGENT_NAMES),
  action: DecisionAction,
  tool: z.enum(AGENT_TOOLS).nullable(),
  arguments: z.record(DecisionArgumentName, DecisionArgumentValue),
  autonomy: z.enum(AUTONOMY_LEVELS),
  turnId: id.nullable(),
  /** The skill that acted. Absent on a decision recorded before skills existed. */
  skill: z.enum(SKILL_IDS).optional(),
});

export const EVENT_REGISTRY = {
  'business.created': {
    subject: 'businesses',
    version: 1,
    payload: z.strictObject({ slug: z.string().min(1) }),
  },
  'business.vat_registration_changed': {
    subject: 'businesses',
    version: 1,
    payload: z.strictObject({ vatRegistered: z.boolean() }),
  },
  /** The registered name the business trades under was recorded or removed. The name is on the row. */
  'business.legal_entity_changed': {
    subject: 'businesses',
    version: 1,
    payload: z.strictObject({ recorded: z.boolean() }),
  },
  /** The party's first touch: the page and campaign tags of the contact that first carried any. Once per party. */
  'party.first_touch_recorded': { subject: 'parties', version: 1, payload: TouchPayload },
  'party.created': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({ kind: z.enum(PARTY_KINDS), createdFrom: z.enum(PARTY_SOURCES) }),
  },
  'party.name_confirmed': { subject: 'parties', version: 1, payload: none },
  /**
   * The outreach skill's record of a prospect (HAO-1113 piece 7), on the party. A prospect's stage is
   * read from these and the record around them, never stored: a prospect was taken up, a message went,
   * the file was handed to a person's call, or it closed. Ids and closed words only.
   */
  'outreach.prospect_added': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({ kind: z.enum(OUTREACH_KINDS), referredByPartyId: id.optional() }),
  },
  'outreach.messaged': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({ step: z.union([z.literal(1), z.literal(2)]) }),
  },
  'outreach.call_handed': { subject: 'parties', version: 1, payload: z.strictObject({ exceptionId: id }) },
  'outreach.closed': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({ reason: z.enum(OUTREACH_CLOSE_REASONS) }),
  },
  /** A decision outreach made that no row shows: a refused duplicate add, a message withheld or approved. */
  'outreach.decided': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({
      decision: z.enum(OUTREACH_DECISIONS),
      step: z.union([z.literal(1), z.literal(2)]).optional(),
    }),
  },
  /**
   * The team skill's record of a working handyman (HAO-1113 piece 6), on his party. A paperwork status
   * is the last `team.paperwork_status`; it carries each paper's state and never a document or a date
   * of birth. A score carries counts and the number it gave. Ids, states and counts only.
   */
  'team.paperwork_status': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({
      status: z.enum(PAPERWORK_STATES),
      items: z.array(z.strictObject({ item: z.enum(PAPERWORK_ITEMS), state: z.enum(PAPERWORK_STATES) })),
    }),
  },
  'team.paperwork_asked': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({ items: z.array(z.enum(PAPERWORK_ITEMS)).min(1) }),
  },
  'team.quality_scored': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({
      score: z.number().int().min(0).max(100),
      band: z.enum(QUALITY_BANDS),
      jobs: z.number().int().min(0),
    }),
  },
  'team.feedback_given': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({ score: z.number().int().min(0).max(100) }),
  },
  /**
   * A photo a handyman sent back after an ask, read once, on its document: what kind of paper it read
   * as and what code made of it. Never the name, the licence number or anything else printed on it.
   */
  'team.paper_read': {
    subject: 'documents',
    version: 1,
    payload: z.strictObject({
      partyId: id,
      paper: z.enum(['insurance', 'gas_safe', 'other']),
      side: z.enum(['front', 'back']).nullable(),
      outcome: z.enum(RETURNED_PAPER_OUTCOMES),
    }),
  },
  /** The insured-until day on his profile moved to what a certificate he sent back shows (`documentId`). */
  'team.insurance_taken': {
    subject: 'contractor_profiles',
    version: 1,
    payload: z.strictObject({ partyId: id, insuredUntil: day, documentId: id }),
  },
  'party.identifier_added': {
    subject: 'party_identifiers',
    version: 1,
    payload: z.strictObject({ partyId: id, kind: z.enum(IDENTIFIER_KINDS) }),
  },
  /** A typed address replaced by another of its kind: Ben correcting a handyman's mobile or email. */
  'party.identifier_changed': {
    subject: 'party_identifiers',
    version: 1,
    payload: z.strictObject({ partyId: id, kind: z.enum(IDENTIFIER_KINDS) }),
  },
  'party.identifier_proven': {
    subject: 'party_identifiers',
    version: 1,
    payload: z.strictObject({ partyId: id, channel: z.enum(CHANNELS) }),
  },
  'party.membership_added': {
    subject: 'memberships',
    version: 1,
    payload: z.strictObject({ partyId: id, orgPartyId: id, role: z.enum(MEMBERSHIP_ROLES) }),
  },
  'role.assigned': {
    subject: 'role_assignments',
    version: 1,
    payload: z.strictObject({ partyId: id, role: z.enum(ROLES) }),
  },
  'role.revoked': {
    subject: 'role_assignments',
    version: 1,
    payload: z.strictObject({ partyId: id, role: z.enum(ROLES) }),
  },
  'login.invited': {
    subject: 'login_identities',
    version: 1,
    payload: z.strictObject({ partyId: id, provider: z.enum(LOGIN_PROVIDERS) }),
  },
  'login.linked': {
    subject: 'login_identities',
    version: 1,
    payload: z.strictObject({ partyId: id, provider: z.enum(LOGIN_PROVIDERS) }),
  },
  'login.revoked': {
    subject: 'login_identities',
    version: 1,
    payload: z.strictObject({ partyId: id, provider: z.enum(LOGIN_PROVIDERS) }),
  },
  'cutover.row_recorded': { subject: 'parties', version: 1, payload: none },
  'property.address_recorded': { subject: 'properties', version: 1, payload: none },
  'objective.enquiry_projected': { subject: 'objectives', version: 1, payload: none },
  /**
   * Who owns a live job now: the skill its stage picks, or the seat holding it for a person
   * (`jobOwner`). Recorded when the owner changes; the first one is the job's first owner.
   */
  'job.owner_set': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ owner: z.enum(JOB_OWNERS), previous: z.enum(JOB_OWNERS).nullable() }),
  },
  'job.enquiry_projected': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ scopeVersion: z.number().int().positive() }),
  },
  'property.created': { subject: 'properties', version: 1, payload: none },
  /** A home already held was recorded as a landlord's: its owner or manager is named on the row. */
  'property.landlord_recorded': { subject: 'properties', version: 1, payload: none },
  'landlord.added': {
    subject: 'landlords',
    version: 1,
    payload: z.strictObject({ partyId: id, kind: z.enum(LANDLORD_KINDS) }),
  },
  /** The landlord page's `from` tag was kept on the landlord's row, which holds it. */
  'landlord.tag_kept': { subject: 'landlords', version: 1, payload: none },
  /** A new private link for the landlord; the one before it no longer opens. */
  'landlord.link_issued': { subject: 'landlords', version: 1, payload: none },
  'landlord.link_revoked': { subject: 'landlords', version: 1, payload: none },
  /** The offer form started a WhatsApp confirmation; the one before it no longer confirms. */
  'landlord.confirmation_started': { subject: 'landlords', version: 1, payload: none },
  /** The landlord's join message carried the live code from their number: the browser's page opens. */
  'landlord.number_confirmed': { subject: 'landlords', version: 1, payload: none },
  /** The join message was answered, so its code confirms nothing more. */
  'landlord.confirmation_closed': { subject: 'landlords', version: 1, payload: none },
  /** The office's note on a customer or a home: the words are on the row. */
  'note.added': { subject: 'notes', version: 1, payload: none },
  /** The getting-in or parking words of a home were written by the office: the words are on the row. */
  'property.access_noted': { subject: 'properties', version: 1, payload: none },
  /** Ben's note on a landlord, and whether it records that he spoke to them. */
  'landlord.noted': {
    subject: 'landlord_notes',
    version: 1,
    payload: z.strictObject({ landlordId: id, spoke: z.boolean() }),
  },
  'tenancy.started': {
    subject: 'tenancies',
    version: 1,
    payload: z.strictObject({ landlordId: id, propertyId: id, tenantPartyId: id }),
  },
  'tenancy.ended': {
    subject: 'tenancies',
    version: 1,
    payload: z.strictObject({ propertyId: id, tenantPartyId: id }),
  },
  /** The welcome message for the tenancy was taken by the provider. */
  'tenancy.welcomed': { subject: 'tenancies', version: 1, payload: none },
  /** A paper was added to a let home. */
  'home_paper.added': {
    subject: 'home_papers',
    version: 1,
    payload: z.strictObject({ propertyId: id, kind: z.enum(HOME_PAPER_KINDS) }),
  },
  /** The bedrooms of a home, or that it has no gas supply, were written by its landlord. */
  'home_facts.set': { subject: 'properties', version: 1, payload: z.strictObject({ propertyId: id }) },
  /** The landlord said they updated their rental-database entry for a paper, so no day-21 reminder follows. */
  'home_paper.entry_updated': {
    subject: 'home_papers',
    version: 1,
    payload: z.strictObject({ propertyId: id }),
  },
  /** A tenant's issue was put right with a safe fix, or a request that can wait was put on the home's list. */
  'home_issue.recorded': {
    subject: 'home_issues',
    version: 1,
    payload: z.strictObject({
      propertyId: id,
      kind: z.enum(HOME_ISSUE_KINDS),
      jobId: id.nullable(),
    }),
  },
  /** A wish was put on a home's next visit, or came back from a visit that did not do it. */
  'home_issue.visit_set': {
    subject: 'home_issues',
    version: 1,
    payload: z.strictObject({ visitId: id.nullable() }),
  },
  /** The handyman did a wish inside a visit. */
  'home_issue.done': { subject: 'home_issues', version: 1, payload: z.strictObject({ visitId: id }) },
  /** A wish, or a fix that did not hold, became a repair at the home. */
  'home_issue.repair_opened': {
    subject: 'home_issues',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  'home_issue.dismissed': { subject: 'home_issues', version: 1, payload: none },
  /** Where one thing is in a let home was written, or written again. The words stay in the row. */
  'home_place.set': {
    subject: 'home_places',
    version: 1,
    payload: z.strictObject({ propertyId: id, kind: z.enum(HOME_PLACE_KINDS) }),
  },
  /** An item was put on a let home's inventory. */
  'home_item.added': {
    subject: 'home_items',
    version: 1,
    payload: z.strictObject({ propertyId: id }),
  },
  /** An item was taken off a let home's inventory. The row is kept. */
  'home_item.removed': {
    subject: 'home_items',
    version: 1,
    payload: z.strictObject({ propertyId: id }),
  },
  /** A home's next visit now waits for a day. */
  'home_visit.planned': {
    subject: 'home_visits',
    version: 1,
    payload: z.strictObject({ landlordId: id, propertyId: id, dueOn: z.iso.date() }),
  },
  /** A visit was given a day in a handyman's diary, or moved to another. */
  'home_visit.booked': {
    subject: 'home_visits',
    version: 1,
    payload: z.strictObject({
      contractorPartyId: id,
      day: z.iso.date(),
      slot: z.enum(HOME_VISIT_SLOTS),
      bookingNo: z.number().int().positive(),
    }),
  },
  'home_visit.unbooked': {
    subject: 'home_visits',
    version: 1,
    payload: z.strictObject({ bookingNo: z.number().int().positive() }),
  },
  /** A tenant's written notice of the booked day was taken by the provider. */
  'home_visit.tenant_told': {
    subject: 'home_visits',
    version: 1,
    payload: z.strictObject({ tenancyId: id, bookingNo: z.number().int().positive() }),
  },
  'home_visit.landlord_told': {
    subject: 'home_visits',
    version: 1,
    payload: z.strictObject({ bookingNo: z.number().int().positive() }),
  },
  /** The handyman said on a home visit that he is running late: as `job.running_late`. */
  'home_visit.running_late': {
    subject: 'home_visits',
    version: 1,
    payload: z.strictObject({
      day: z.iso.date(),
      minutes: z.number().int().min(1),
      round: z.number().int().min(1),
      later: z.number().int().min(0),
    }),
  },
  'home_visit.started': { subject: 'home_visits', version: 1, payload: none },
  'home_visit.finished': {
    subject: 'home_visits',
    version: 1,
    payload: z.strictObject({ payPence: z.number().int().positive().optional() }),
  },
  /** A new link to the visit's report; the one before it no longer opens. */
  'home_visit.report_link_issued': { subject: 'home_visits', version: 1, payload: none },
  'home_visit.report_link_revoked': { subject: 'home_visits', version: 1, payload: none },
  'home_visit.report_sent': { subject: 'home_visits', version: 1, payload: none },
  'home_visit_check.added': {
    subject: 'home_visit_checks',
    version: 1,
    payload: z.strictObject({ visitId: id, kind: z.enum(HOME_CHECK_KINDS) }),
  },
  'home_visit_check.saved': {
    subject: 'home_visit_checks',
    version: 1,
    payload: z.strictObject({ visitId: id, state: z.enum(HOME_CHECK_STATES) }),
  },
  /** The handyman filmed a room: the clip is on the check and Handy is to read it. */
  'home_visit_check.video_added': {
    subject: 'home_visit_checks',
    version: 1,
    payload: z.strictObject({ visitId: id }),
  },
  /** Handy's reading of the room's clip is on the check, for the handyman to confirm or change. */
  'home_visit_check.drafted': {
    subject: 'home_visit_checks',
    version: 1,
    payload: z.strictObject({ visitId: id, items: z.number().int().min(0) }),
  },
  /** The handyman confirmed Handy's reading of the room as it stands, with `items` added to the home's file. */
  'home_visit_check.draft_confirmed': {
    subject: 'home_visit_checks',
    version: 1,
    payload: z.strictObject({ visitId: id, items: z.number().int().min(0) }),
  },
  /** The score was taken off the visit when an erasure reached it. */
  'home_visit.upkeep_cleared': {
    subject: 'home_visits',
    version: 1,
    payload: z.strictObject({}),
  },
  /** How well the tenant looked after the home, as the handyman scored it for the landlord. */
  'home_visit.upkeep_scored': {
    subject: 'home_visits',
    version: 1,
    // The score is personal data about a tenant: it stays in home_visits.upkeep_score, never in the record.
    payload: z.strictObject({}),
  },
  /** Something that needs more than the visit includes became a repair job to be priced. */
  'home_visit_check.repair_opened': {
    subject: 'home_visit_checks',
    version: 1,
    payload: z.strictObject({ visitId: id, jobId: id }),
  },
  'objective.created': { subject: 'objectives', version: 1, payload: none },
  'job.created': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ objectiveId: id, stage: z.enum(JOB_STAGES) }),
  },
  'job.customer_timeframe_recorded': { subject: 'jobs', version: 1, payload: none },
  /** The job took its customer's first touch. Once per job. */
  'job.touch_tagged': { subject: 'jobs', version: 1, payload: TouchPayload },
  /** The job came from a seasonal offer: its key and how the desk learned it. One per job. */
  'job.offer_tagged': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ offerKey: z.string().min(1), source: z.enum(['form', 'whatsapp', 'lead']) }),
  },
  'landlord_recap.issued': {
    subject: 'landlord_recaps',
    version: 1,
    payload: z.strictObject({ planId: id }),
  },
  'landlord_plan.started': {
    subject: 'landlord_plans',
    version: 1,
    payload: z.strictObject({
      landlordId: id,
      agreementVersion: z.number().int().positive(),
      freeHomes: z.number().int().nonnegative().optional(),
    }),
  },
  /** The first payment arrived: the plan runs from this day. */
  'landlord_plan.joined': {
    subject: 'landlord_plans',
    version: 1,
    payload: z.strictObject({ landlordId: id, joinedOn: z.iso.date() }),
  },
  'landlord_plan.card_page_opened': { subject: 'landlord_plans', version: 1, payload: none },
  'landlord_plan.card_page_expired': { subject: 'landlord_plans', version: 1, payload: none },
  'landlord_plan.card_saved': { subject: 'landlord_plans', version: 1, payload: none },
  'landlord_plan.card_forgotten': { subject: 'landlord_plans', version: 1, payload: none },
  'landlord_plan.limits_set': {
    subject: 'landlord_plans',
    version: 1,
    payload: z.strictObject({
      spendingLimitPence: z.number().int().nonnegative(),
      emergencyLimitPence: z.number().int().nonnegative(),
    }),
  },
  /** The landlord asked to leave, from this day; null takes the request back. */
  'landlord_plan.leaving': {
    subject: 'landlord_plans',
    version: 1,
    payload: z.strictObject({ endsOn: z.iso.date().nullable() }),
  },
  'landlord_plan.ended': {
    subject: 'landlord_plans',
    version: 1,
    payload: z.strictObject({ reason: z.enum(LANDLORD_PLAN_END_REASONS) }),
  },
  'landlord_plan_home.added': {
    subject: 'landlord_plan_homes',
    version: 1,
    payload: z.strictObject({ planId: id, propertyId: id }),
  },
  'landlord_plan_home.removed': {
    subject: 'landlord_plan_homes',
    version: 1,
    payload: z.strictObject({ planId: id, propertyId: id }),
  },
  'landlord_charge.raised': {
    subject: 'landlord_charges',
    version: 1,
    payload: z.strictObject({
      planId: id,
      periodStart: z.iso.date(),
      pence: z.number().int().positive(),
      homes: z.number().int().positive(),
    }),
  },
  'landlord_charge.try_started': { subject: 'landlord_charges', version: 1, payload: none },
  'landlord_charge.try_unfinished': { subject: 'landlord_charges', version: 1, payload: none },
  'landlord_charge.declined': {
    subject: 'landlord_charges',
    version: 1,
    payload: z.strictObject({
      declines: z.number().int().positive(),
      reason: z.enum(CARD_DECLINE_REASONS),
      /** True once no try is left and it is a person's. */
      gaveUp: z.boolean(),
    }),
  },
  /** A new card was saved: the saved card is tried again today. */
  'landlord_charge.retry_asked': { subject: 'landlord_charges', version: 1, payload: none },
  'landlord_charge.paid': {
    subject: 'landlord_charges',
    version: 1,
    payload: z.strictObject({ pence: z.number().int().positive() }),
  },
  'landlord_charge.voided': { subject: 'landlord_charges', version: 1, payload: none },
  'landlord_charge.refunded': {
    subject: 'landlord_charges',
    version: 1,
    payload: z.strictObject({ pence: z.number().int().positive() }),
  },
  /** A tenant's repair became the landlord's to pay for: the landlord is now the job's customer. */
  'job.handed_to_landlord': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ landlordPartyId: id, tenantPartyId: id, propertyId: id }),
  },
  /** An unpriced repair handed to a landlord was corrected to a home that is not a rental: its requester pays again. */
  'job.returned_to_requester': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ requesterPartyId: id, formerPayerPartyId: id, propertyId: id }),
  },
  /** A landlord's own job at a let home was booked, so its tenant is now the one visited. */
  'job.tenant_noted': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ tenantPartyId: id, propertyId: id }),
  },
  /**
   * The name on the job's quote and invoice was set, changed or taken off. The name itself stays on
   * the payer's party row.
   */
  'job.payer_named': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ payerPartyId: id, cleared: z.boolean() }),
  },
  /** A tenant's repair booked without asking, within the limit on its landlord's plan. */
  'job.booked_within_limit': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ planId: id, checkoutId: id }),
  },
  /** The days the tenant said they are in; the days themselves stay on the job. */
  'job.tenant_days_recorded': { subject: 'jobs', version: 1, payload: none },
  /** The landlord paid and left the day to the tenant: their link is made and the named day stands until they pick. */
  'job.tenant_picks_opened': { subject: 'jobs', version: 1, payload: none },
  /**
   * The landlord left the day to the tenant on this checkout, but no handyman held a day yet: the link
   * opens once one does, and only if this checkout is the one that was paid.
   */
  'job.tenant_picks_chosen': { subject: 'jobs', version: 1, payload: z.strictObject({ checkoutId: id }) },
  /**
   * The job moved to a stage the state machine allows (`transition` in @handy-os/domain, the write in
   * @handy-os/desk). `evidence` names the row or event that justified the move, ids only. Version 2
   * added it; a version 1 event has the move alone.
   */
  'job.stage_changed': {
    subject: 'jobs',
    version: 2,
    payload: z.strictObject({
      from: z.enum(JOB_STAGES),
      to: z.enum(JOB_STAGES),
      evidence: TransitionEvidence.optional(),
    }),
  },
  /** The handyman tapped on my way, arrived, or complete. The step is the whole payload. */
  'job.progress_reported': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ step: z.enum(PROGRESS_STEPS) }),
  },
  /**
   * He gave back a job he had set off for or arrived at. His last tap, the step here, no longer
   * stands: whoever takes the job next taps on my way and arrived for himself.
   */
  'job.progress_cleared': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ step: z.enum(['on_my_way', 'arrived']) }),
  },
  /**
   * The handyman tapped I'm here on a visit that needs the customer's early-start yes and has none:
   * she was asked at the door and the start is held until she says yes.
   */
  'job.early_start_door_asked': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ bookingId: z.uuid() }),
  },
  /**
   * He said he is running late. `round` counts his reports that day: a customer is told once for
   * each, and a later report replaces what an earlier one has not yet sent. `later` is how many
   * visits after this one that day it reaches.
   */
  'job.running_late': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({
      day: z.iso.date(),
      minutes: z.number().int().min(1),
      round: z.number().int().min(1),
      later: z.number().int().min(0),
    }),
  },
  /**
   * Completion has passed. New completions require independent customer sign-off and validation;
   * older records may contain a customer verdict reported by the handyman. No personal words.
   */
  'job.completed': {
    subject: 'job_completions',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      signOff: z.enum(['signature', 'happy', 'not_happy']),
    }),
  },
  'job.handyman_signed_off': {
    subject: 'job_completions',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  'job.customer_signed_off': {
    subject: 'job_completions',
    version: 1,
    payload: z.strictObject({ jobId: id, verdict: z.enum(['happy', 'not_happy']) }),
  },
  'job.completion_validated': {
    subject: 'job_completions',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      passed: z.boolean(),
      failures: z.array(z.string().regex(/^[a-z_]+(?::[0-9a-f-]+)?$/)),
    }),
  },
  'job.escalated_to_operator': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({ reason: z.enum(ESCALATION_REASONS) }),
  },
  /**
   * The operator program carried out a staff member's refund or cancel on this job, through the
   * desk's own services, whose events record the change under the person who decided it. This one
   * records that the program made it, who decided it, and who ran the program: the person at the
   * server's shell, or whose sign-in opened it. Recorded before the payment provider is asked, so every
   * refund or cancel the program makes has one; what came of it is in the desk's own events.
   */
  'job.money_fix_run': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({
      command: z.enum(['job-refund', 'job-cancel']),
      decidedBy: id,
      ranBy: id,
      /** The refund asked for; for a cancel, what it gives back. */
      amountPence: Pence,
    }),
  },
  'task.created': { subject: 'tasks', version: 1, payload: z.strictObject({ jobId: id }) },
  /** The customer accepted that this work will not be done as agreed: it is changed or taken off. */
  'task.cancelled': {
    subject: 'tasks',
    version: 1,
    payload: z.strictObject({ jobId: id, extraWorkId: id }),
  },
  /** A booked job passed to another handyman, and this task of it with the job. */
  'task.assignee_changed': {
    subject: 'tasks',
    version: 1,
    payload: z.strictObject({ jobId: id, fromPartyId: id, toPartyId: id }),
  },
  'task.dependency_added': {
    subject: 'task_dependencies',
    version: 1,
    payload: z.strictObject({ taskId: id, dependsOnTaskId: id }),
  },
  'offer.made': {
    subject: 'offers',
    version: 2,
    payload: z.strictObject({
      jobId: id,
      contractorPartyId: id,
      rank: z.number().int().min(1),
      quoteVersionId: id.optional(),
    }),
  },
  /**
   * A job held for a handyman who fits it but has opened no working days: the offer row exists and
   * is not sent, and its answer clock has not started. `offer.made` follows if it is sent to him.
   */
  'offer.held': {
    subject: 'offers',
    version: 1,
    payload: z.strictObject({ jobId: id, contractorPartyId: id, rank: z.number().int().min(1) }),
  },
  /** Version 2 adds the reason he gave for declining, when he chose to give one. */
  'offer.responded': {
    subject: 'offers',
    version: 2,
    payload: z.strictObject({
      response: z.enum(OFFER_RESPONSES),
      declineReason: z.enum(OFFER_DECLINE_REASONS).optional(),
    }),
  },
  'assignment.made': {
    subject: 'assignments',
    version: 1,
    payload: z.strictObject({ jobId: id, contractorPartyId: id, role: z.enum(ASSIGNMENT_ROLES) }),
  },
  'assignment.released': { subject: 'assignments', version: 1, payload: none },
  /**
   * Ben decided to pay a handyman who started a job and left it nothing for it. No payable is made; the
   * decision stands in the place of a part, so a part is decided once.
   */
  'assignment.part_waived': {
    subject: 'assignments',
    version: 1,
    payload: z.strictObject({ jobId: id, contractorPartyId: id }),
  },
  /**
   * A handyman taken off a booked job the desk is moving is owed nothing for it and charged nothing:
   * his pay for the job is released with no penalty, whether the business moved it or he gave notice.
   */
  'assignment.pay_released': {
    subject: 'assignments',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      reason: z.enum(BOOKING_MOVE_REASONS),
      penaltyPence: z.literal(0),
    }),
  },
  /**
   * The customer was not told the handyman's name for this assignment, and why: he has no first name
   * on record, or his personal data was erased. Nothing stands in for a name (ruling 276).
   */
  'assignment.customer_notice_skipped': {
    subject: 'assignments',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      reason: z.enum(['no_first_name', 'handyman_erased', 'template_not_approved']),
    }),
  },
  /**
   * A handyman's answer to one sub-category changed: his own yes or no, or Ben taking his yes away
   * (`by` is `desk`, the answer `no`). One event per change; the same answer again records none.
   */
  'handyman.ability_answered': {
    subject: 'handyman_abilities',
    version: 1,
    payload: z.strictObject({
      partyId: id,
      subcategory: z.enum(JOB_SUBCATEGORIES),
      answer: z.enum(['yes', 'no']),
      by: z.enum(['handyman', 'desk']),
    }),
  },
  /**
   * The commitment record (`commitments`, @handy-os/orchestration): a promise or duty somebody must keep
   * is opened with its holder, due time and next step; it moves state, changes holder, is
   * acknowledged, and closes with the evidence that closed it.
   */
  'commitment.opened': { subject: 'commitments', version: 1, payload: CommitmentOpenedPayload },
  'commitment.moved': { subject: 'commitments', version: 1, payload: CommitmentMovedPayload },
  'commitment.held': { subject: 'commitments', version: 1, payload: CommitmentHeldPayload },
  'commitment.acknowledged': { subject: 'commitments', version: 1, payload: CommitmentAcknowledgedPayload },
  'commitment.revised': { subject: 'commitments', version: 1, payload: CommitmentRevisedPayload },
  'commitment.closed': { subject: 'commitments', version: 1, payload: CommitmentClosedPayload },
  /**
   * The effect key (`effect_intents`, @handy-os/db `recordEffect`): one outside effect, a message, a charge
   * or a refund, recorded before it is sent and moved as the provider answers. Ids and states only.
   */
  'effect_intent.recorded': { subject: 'effect_intents', version: 1, payload: EffectIntentRecordedPayload },
  'effect_intent.moved': { subject: 'effect_intents', version: 1, payload: EffectIntentMovedPayload },
  /**
   * A scoped grant (`access_grants`, @handy-os/identity `grantScoped`): one holder may do named
   * operations on named records for a window. Never a role. Its scope words stay on the row.
   */
  'grant.issued': {
    subject: 'access_grants',
    version: 1,
    payload: z.strictObject({
      holderPartyId: z.uuid(),
      subjects: z.array(z.uuid()).min(1),
      operations: z.array(z.string().regex(SCOPED_OPERATION_PATTERN)).min(1),
      version: z.number().int().min(1),
      validFrom: z.string(),
      validUntil: z.string().nullable(),
    }),
  },
  /** A grant was revoked: its version goes up by one and it allows nothing from then on. */
  'grant.revoked': {
    subject: 'access_grants',
    version: 1,
    payload: z.strictObject({ holderPartyId: z.uuid(), version: z.number().int().min(2) }),
  },
  'contractor.profile_set': {
    subject: 'contractor_profiles',
    version: 1,
    payload: z.strictObject({ partyId: id }),
  },
  /**
   * Ben gave a handyman one of the business's pool numbers as his masked number, or took it back
   * (`assigned` false). Ids only, never the number.
   */
  'contractor.masked_number_set': {
    subject: 'contractor_profiles',
    version: 1,
    payload: z.strictObject({ partyId: id, assigned: z.boolean() }),
  },
  /** A handyman's rates: what the price writer prices his quotes at (WP5). */
  'contractor.rate_card_set': {
    subject: 'contractor_rate_cards',
    version: 1,
    payload: z.strictObject({
      partyId: id,
      hourlyPence: pence,
      minimumChargePence: pence,
      materialsMarkupBps: z.number().int().min(0).max(10_000),
    }),
  },
  /** `isActive` is the daytime. Version 2 added the evening switch; a version 1 event had none. */
  'availability.pattern_set': {
    subject: 'availability_patterns',
    version: 2,
    payload: z.strictObject({
      partyId: id,
      dayOfWeek: z.number().int().min(0).max(6),
      isActive: z.boolean(),
      evening: z.boolean().optional(),
    }),
  },
  /** `isAvailable` is the daytime. Version 2 added the evening switch; a version 1 event had none. */
  'availability.exception_set': {
    subject: 'availability_exceptions',
    version: 2,
    payload: z.strictObject({ partyId: id, day, isAvailable: z.boolean(), evening: z.boolean().optional() }),
  },
  'availability.exception_cleared': {
    subject: 'availability_exceptions',
    version: 1,
    payload: z.strictObject({ partyId: id, day }),
  },
  /** A handyman is on call for the night that starts on `night`, or has taken it back. */
  'availability.on_call_set': {
    subject: 'on_call_nights',
    version: 1,
    payload: z.strictObject({ partyId: id, night: day }),
  },
  'availability.on_call_cleared': {
    subject: 'on_call_nights',
    version: 1,
    payload: z.strictObject({ partyId: id, night: day }),
  },
  /**
   * A night make-safe visit: opened when an emergency at a plan home met someone on call, offered to
   * each handyman on the chain, taken, reached, made safe, or handed to Ben.
   */
  'night_visit.opened': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      visitJobId: id,
      planId: id,
      pricePence: z.number().int().positive(),
    }),
  },
  'night_visit.charge_started': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ jobId: id, partyId: id, checkoutId: id }),
  },
  /**
   * The hold of the handyman whose charge was being taken ended without it settling: it lapsed never
   * sent to the provider, the provider refused it, or the card was declined. `checkoutId` is that
   * charge's, set whenever a hold is.
   */
  'night_visit.hold_cleared': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ jobId: id, partyId: id, checkoutId: id.nullable() }),
  },
  'night_visit.ended': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  'night_visit.offered': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ jobId: id, partyId: id, expiresAt: z.iso.datetime() }),
  },
  'night_visit.passed': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ jobId: id, partyId: id }),
  },
  /** Ben's phone was pushed for a visit nobody on call took: how many devices, never the words. */
  'night_visit.alerted': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ recipients: z.number().int().min(1), delivered: z.number().int().min(0) }),
  },
  'night_visit.with_ben': { subject: 'night_visits', version: 1, payload: z.strictObject({ jobId: id }) },
  'night_visit.accepted': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ jobId: id, partyId: id, arrivalAt: z.iso.datetime() }),
  },
  'night_visit.reached': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ jobId: id, partyId: id }),
  },
  'night_visit.made_safe': {
    subject: 'night_visits',
    version: 1,
    payload: z.strictObject({ jobId: id, partyId: id }),
  },
  'availability.date_blocked': { subject: 'blocked_dates', version: 1, payload: z.strictObject({ day }) },
  'availability.date_unblocked': { subject: 'blocked_dates', version: 1, payload: z.strictObject({ day }) },
  /**
   * A business setting has a new value (`writeSetting` in @handy-os/db). Version 2 added the number
   * of the value in the key's history (`setting_versions`); a version 1 event names the key alone.
   */
  'setting.changed': {
    subject: 'settings',
    version: 2,
    payload: z.strictObject({ key: z.string().min(1), version: z.number().int().positive().optional() }),
  },
  /** A founder setting change asked for, waiting for its co-sign. The value stays in the row. */
  'setting.proposed': {
    subject: 'setting_proposals',
    version: 1,
    payload: z.strictObject({ settingId: z.string().min(1), signer: z.enum(['ben', 'second_signer']) }),
  },
  /** A waiting change co-signed (and made live), declined, withdrawn by a newer one, or gone stale. */
  'setting.proposal_decided': {
    subject: 'setting_proposals',
    version: 1,
    payload: z.strictObject({
      settingId: z.string().min(1),
      status: z.enum(['approved', 'declined', 'withdrawn', 'stale']),
    }),
  },
  /** One value in a setting's history, written with the change that made it. The value stays in the row. */
  'setting.version_recorded': {
    subject: 'setting_versions',
    version: 1,
    payload: z.strictObject({ key: z.string().min(1), version: z.number().int().positive() }),
  },
  'consent.recorded': {
    subject: 'consents',
    version: 1,
    payload: z.strictObject({ kind: z.enum(CONSENT_KINDS), scope: z.enum(CONSENT_SCOPES) }),
  },
  /** An opt-out lifted. A person lifting a stop by hand names why (ruling 131); the ledger's own lifts name nothing. */
  'consent.lifted': {
    subject: 'consents',
    version: 1,
    payload: z.strictObject({ reason: z.enum(STOP_LIFT_REASONS).optional() }),
  },
  /**
   * A refusal of quote reminders ("NO REMINDERS", or a ticked box on a form that made a new customer),
   * kept beside its marketing opt-out (HAO-1956). It tells the first quote follow-up, which stays a
   * service message, from a marketing withdrawal that bars it too.
   */
  'reminder.refused': {
    subject: 'consents',
    version: 1,
    payload: z.strictObject({ turnId: id }),
  },
  /**
   * What a web form's reminder box said, kept on the enquiry itself: a form's address proves no one
   * (ruling 126), so the choice never reaches an existing customer's record (HAO-1956, HAO-1997).
   * `offeredTo` names the identifiers this form created for a new customer while the box was left
   * unticked: the only addresses the form counts as having offered the refusal to.
   */
  'enquiry.reminder_choice': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ noReminders: z.boolean(), offeredTo: z.array(id) }),
  },
  /**
   * The refusal of quote reminders offered on this outbound turn, to the address it names (HAO-2015).
   * Its idempotency key is the offer's once-only key for that channel, address revision and attempt,
   * so the gate can never offer twice where one offer still stands. `revision` is the address record's
   * revision it was claimed at: the seq of its last `party.identifier_changed`, or 0.
   */
  'reminder.offered': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      identifierId: id,
      channel: z.enum(['whatsapp', 'sms', 'email']),
      revision: z.number().int().nonnegative(),
      attempt: z.number().int().nonnegative(),
    }),
  },
  /**
   * The offer on this turn was reported delivered to the address and revision it was claimed for: its
   * own WhatsApp bubble, or the one text or email carrying it (`deliveryId`). The record a quote
   * reminder is allowed by. It is never taken back: a later failure of another bubble, or the rest of
   * the reply going by text or email, leaves what already arrived.
   */
  'reminder.offer_delivered': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      identifierId: id,
      channel: z.enum(['whatsapp', 'sms', 'email']),
      revision: z.number().int().nonnegative(),
      deliveryId: z.string().min(1),
    }),
  },
  /**
   * The offer's own part on this turn, its last WhatsApp bubble, was reported failed after the rest of
   * the reply had moved to another channel, where the turn's own receipts no longer follow it. Only
   * now may the offer go again at that address.
   */
  'reminder.offer_failed': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      identifierId: id,
      channel: z.enum(['whatsapp', 'sms', 'email']),
      revision: z.number().int().nonnegative(),
      deliveryId: z.string().min(1),
    }),
  },
  'document.recorded': {
    subject: 'documents',
    version: 1,
    payload: z.strictObject({ kind: z.enum(DOCUMENT_KINDS) }),
  },
  /** A document that came in on a turn naming no job is put on the job the turn was put on. */
  'document.job_unattributed': { subject: 'documents', version: 1, payload: z.strictObject({ jobId: id }) },
  'document.job_attributed': { subject: 'documents', version: 1, payload: z.strictObject({ jobId: id }) },
  /** The object is in the durable store, so the row may say `stored`. Idempotent once it already does. */
  'document.stored': {
    subject: 'documents',
    version: 1,
    payload: z.strictObject({ durability: z.literal('stored') }),
  },
  /**
   * Web-sized copies of an uploaded file were made and stored beside it
   * (`documents.image_variants`): the names the row holds. The original is kept as it was.
   */
  'document.variants_made': {
    subject: 'documents',
    version: 1,
    payload: z.strictObject({
      variants: z.array(z.enum(COPY_NAMES as [CopyName, ...CopyName[]])).min(1),
    }),
  },
  'conversation.opened': { subject: 'conversations', version: 1, payload: z.strictObject({ partyId: id }) },
  'conversation.control_changed': {
    subject: 'conversations',
    version: 1,
    payload: z.strictObject({ from: z.enum(CONVERSATION_CONTROLS), to: z.enum(CONVERSATION_CONTROLS) }),
  },
  'conversation.channel_state_changed': {
    subject: 'conversations',
    version: 1,
    payload: z.strictObject({ channel: z.enum(CHANNELS) }),
  },
  /** The conversation was tied to the job it is about. */
  'conversation.job_linked': { subject: 'conversations', version: 1, payload: z.strictObject({ jobId: id }) },
  /**
   * A person took the thread (PRD.md section 7, non-negotiable 7): the lead agent is muted and nothing
   * automated reaches the customer until it is released. The actor is the person; the case it was
   * taken from, when it was taken from one.
   */
  'human.took_thread': {
    subject: 'conversations',
    version: 1,
    /** `via` is set when a staff message took the thread, which the customer's wait can hand back. */
    payload: z.strictObject({
      caseFileId: id.optional(),
      via: z.literal('staff_message').optional(),
      /** The take this one puts back after a failed send displaced it: the hold, and its waiting work, carry on as that take. */
      restores: id.optional(),
    }),
  },
  /** The thread went back to the desk, by a person's release or, after a staff message, by the customer's wait (the actor is then `system:staff_return`). */
  'human.released_thread': {
    subject: 'conversations',
    version: 1,
    payload: z.strictObject({ caseFileId: id.optional() }),
  },
  /**
   * A customer message written while a staff message held the chat went back to the desk's inbound
   * queue to be read again as new (the wait ran out, or a person pressed Release). It is spent by the
   * message's next intake settlement: the AI's read in between is the return reply, the one that may
   * save a promise staff made. `rollback` marks the pickup that follows a failed Send's undo: it keeps
   * the message from being picked up twice, and carries no promise and restarts no reminder.
   */
  'turn.returned_to_desk': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ holdId: id, rollback: z.literal(true).optional() }),
  },
  'turn.recorded': {
    subject: 'turns',
    version: 3,
    payload: z.strictObject({
      conversationId: id,
      direction: z.enum(TURN_DIRECTIONS),
      channel: z.enum(CHANNELS),
      /** The sender-registry row an outbound turn left under (@handy-os/comms). */
      sender: z.string().min(1).optional(),
      scopeVersion: z.number().int().nonnegative().optional(),
      quoteVersionId: id.optional(),
      datePicker: z.boolean().optional(),
      unansweredSince: id.optional(),
      inboundSequence: z.number().int().nonnegative().optional(),
      postCallFollowup: z.boolean().optional(),
      /** The first quote check-in, which a refusal of quote reminders does not bar (@handy-os/comms). */
      firstQuoteCheckIn: z.boolean().optional(),
      /**
       * A quote reminder about this quote version: it goes by another channel later only to an address
       * an offer to refuse reminders reached before that quote went (@handy-os/comms, HAO-2015), and
       * only while the business switch it names (`switchKey`, the second follow-up's) is still on.
       */
      quoteReminder: z
        .strictObject({
          quoteVersionId: id,
          switchKey: z.literal('quoting.second_follow_up.enabled').optional(),
        })
        .optional(),
      mediaReplyRequired: z.boolean().optional(),
      /**
       * A handyman's job-thread reply sent as the answer to this complaint (its first turn). Only such a reply, once
       * sent or delivered, stops the aftercare follow-up of that complaint.
       */
      answersComplaint: id.optional(),
      /** The customer message this outbound turn is the one fixed guarantee question for, on `jobId`. */
      claimQuestionFor: id.optional(),
      /** The web form enquiry turn this send acknowledges: the link a form's unticked reminder box is counted as offered through. */
      answersEnquiry: id.optional(),
      /** The job the turn is about, when that is known as it is recorded. */
      jobId: id.optional(),
      candidateJobIds: z.array(id).optional(),
      scopeReadersRequired: z.boolean().optional(),
      /** A landlord's join message, answered by its own work. */
      landlordJoin: z.literal(true).optional(),
    }),
    // Every inbound turn is handed to the desk but a landlord's join message; an outbound one is the
    // desk's own, or a person's.
    outbox: [DESK_INBOUND_TOPIC],
    outboxIf: (payload) => {
      const turn = payload as { direction: string; landlordJoin?: boolean };
      return turn.direction === 'inbound' && !turn.landlordJoin;
    },
  },
  // The desk's record of a conversation (@handy-os/desk). The record itself, with the customer's
  // words, is in the row; these say only that it was opened and that it changed.
  'casefile.opened': {
    subject: 'case_files',
    version: 1,
    payload: z.strictObject({ conversationId: id, partyId: id }),
  },
  'casefile.recorded': {
    subject: 'case_files',
    version: 1,
    payload: z.strictObject({
      revision: z.number().int().min(2),
      stage: z.string().min(1),
      open: z.boolean(),
    }),
  },
  /**
   * Ben marked the case scoped (PRD.md section 6, requirement 12; WP4): the gate passes on what the
   * brief holds, and the lead agent is asked to move the case on. Recorded beside the save that put
   * the mark on the record.
   */
  'casefile.marked_scoped': {
    subject: 'case_files',
    version: 1,
    payload: z.strictObject({ revision: z.number().int().min(2) }),
  },
  /**
   * The desk read the case's customer context afresh and the reading changed (the segmentation
   * design, slice 1). Axis values, confidence bands, the arm and the rules' version only: the
   * evidence quotes stay in the case file's record, where erasure reaches them. In the shadow version
   * `presented` is always `default`.
   */
  'case.picture_updated': {
    subject: 'case_files',
    version: 1,
    payload: z.strictObject({ schemaVersion: z.literal(1), pictureVersion: z.number().int().positive() }),
  },
  'case.presentation_selected': {
    subject: 'case_files',
    version: 1,
    payload: z.strictObject({
      pictureVersion: z.number().int().nonnegative(),
      receiptId: z.string(),
      purpose: z.enum(['reply', 'quote']),
      /** The version the customer was placed in; absent for one placed before the test began. */
      tailoring: TailoringVersion.optional(),
      /** Whether the desk held a said cue (whose property, urgency, price focus or a worry) at the time. */
      saidCue: z.boolean().optional(),
    }),
  },
  'case.context_read': {
    subject: 'case_files',
    version: 1,
    payload: ContextReadPayload,
  },
  /** Ben marked a context reading right or wrong: the precision measure before any of it is switched on. */
  'case.context_marked': {
    subject: 'case_files',
    version: 1,
    payload: ContextMarkedPayload,
  },
  /**
   * The decision log (EVALS.md section 8, TECHNICAL-DECISIONS.md 14): every agent decision, with the
   * agent, the action, the tool and its arguments as ids only, and the autonomy level at the time.
   * The subject is the case the agent was working; the event's `jobId`, `turnId` in the payload and
   * `runId` tie it to the job, the turn and the run. The one-line rationale is words, so it is not
   * here: `decisionId` names the `decision_rationales` row that holds it, where erasure can reach
   * it. The source for the ladder, for dataset growth and for replay.
   */
  'agent.decided': {
    subject: 'case_files',
    version: 2,
    payload: decisionPayload,
  },
  /**
   * A rule did something on its own: a piece of queued work ran (HAO-1117, the foundation's
   * "every action on the decision record"). A rule is fixed code, so its reason is its name,
   * `rule`; `skill` is whose stage it keeps moving. The subject is the business; `jobId` ties it to
   * the job when the work was about one. Recorded when the work finishes, once per queued job.
   */
  'rule.acted': {
    subject: 'businesses',
    version: 1,
    payload: z.strictObject({
      rule: z.enum(QUEUE_JOB_TYPES),
      skill: z.enum(SKILL_IDS),
      /** Present when the queue had given the work up and a recovery handler acted on it. */
      phase: z.literal('recovered').optional(),
    }),
  },
  'router.decided': {
    subject: 'turns',
    version: 1,
    payload: decisionPayload,
  },
  /** A decision's rationale was stored, in the same transaction as its `agent.decided`. */
  'agent.rationale_recorded': {
    subject: 'decision_rationales',
    version: 1,
    payload: z.union([
      z.strictObject({ caseFileId: id }),
      z.strictObject({ turnId: id }),
      z.strictObject({ growthDraftId: id }),
    ]),
  },
  /** A growth draft (a page or an offer the agent drafted) was put up for the founder's yes. */
  'growth_draft.saved': {
    subject: 'growth_drafts',
    version: 1,
    payload: z.strictObject({ kind: z.enum(GROWTH_DRAFT_KINDS) }),
  },
  /**
   * The founder's verdict on a growth draft, on the decision record: `skill` is growth, and the
   * founder's reason is words, so it is in the erasable `decision_rationales` row `decisionId` names.
   * `changed` is approved after the founder edited it.
   */
  'growth_draft.decided': {
    subject: 'growth_drafts',
    version: 1,
    payload: z.strictObject({
      decisionId: id,
      skill: z.literal('growth'),
      state: z.enum(['approved', 'changed', 'rejected']),
    }),
  },
  /** The founder's unsaved words for a page draft were kept for its preview link, until the link expires. */
  'growth_draft.preview_saved': {
    subject: 'growth_drafts',
    version: 1,
    payload: z.strictObject({}),
  },
  /** The kept unsaved words of a page draft were deleted once their preview link had expired. */
  'growth_draft.preview_cleared': {
    subject: 'growth_drafts',
    version: 1,
    payload: z.strictObject({}),
  },
  /** The weekly Search Console read was kept (`read`) or refused by Google (`refused`). */
  'search_console.read': {
    subject: 'search_console_reads',
    version: 1,
    payload: z.strictObject({ state: z.enum(SEARCH_CONSOLE_STATES), rows: z.number().int().min(0) }),
  },
  /** The weekly Google Maps rank check was kept (`read`) or stopped by the monthly spend cap (`capped`). */
  'maps_rank.run': {
    subject: 'maps_rank_runs',
    version: 1,
    payload: z.strictObject({
      state: z.enum(MAPS_RANK_STATES),
      searches: z.number().int().min(0),
      points: z.number().int().min(0),
    }),
  },
  /** One search at one grid point was kept; the rank is null when the profile is not in the list. */
  'maps_rank.point': {
    subject: 'maps_rank_points',
    version: 1,
    payload: z.strictObject({ rank: z.number().int().min(1).nullable() }),
  },
  /** The founder was shown that the spend cap stopped a Maps rank check. */
  'maps_rank.cap_shown': {
    subject: 'maps_rank_runs',
    version: 1,
    payload: z.strictObject({}),
  },
  /** One page at one host was inspected in the week's indexing check; the row holds the figures. */
  'page_indexing.inspected': {
    subject: 'page_indexing_reads',
    version: 1,
    payload: z.strictObject({ host: z.enum(PAGE_INDEXING_HOSTS), inGoogle: z.boolean() }),
  },
  /** The week's indexing check finished for every website page and its news was kept. */
  'page_indexing.kept': {
    subject: 'page_indexing_weeks',
    version: 1,
    payload: z.strictObject({ listed: z.number().int().min(0), inGoogle: z.number().int().min(0) }),
  },
  /** The founder was shown what changed in the week's indexing check. */
  'page_indexing.news_shown': {
    subject: 'page_indexing_weeks',
    version: 1,
    payload: z.strictObject({}),
  },
  /** A send to treg was reserved at its ceiling, answered, held unread, not sent for the monthly cap, refused, or failed; the charge is the figure counted for the month, in millionths of a dollar. */
  'treg.call': {
    subject: 'treg_calls',
    version: 1,
    payload: z.strictObject({
      tool: z.string().min(1).max(120),
      outcome: z.enum(TREG_OUTCOMES),
      chargeMicro: z.number().int().min(0),
    }),
  },
  /** The panel showed the founder that treg calls stopped (the cap, a refusal, or a call whose answer was lost). */
  'treg.stop_shown': {
    subject: 'treg_calls',
    version: 1,
    payload: z.strictObject({ refusal: z.enum(TREG_REFUSALS).nullable() }),
  },
  /** The founder was shown that Google refused the Search Console key. */
  'search_console.refusal_shown': {
    subject: 'search_console_reads',
    version: 1,
    payload: z.strictObject({}),
  },
  /** A growth draft nobody answered for the lapse period was closed. */
  'growth_draft.lapsed': {
    subject: 'growth_drafts',
    version: 1,
    payload: z.strictObject({}),
  },
  /**
   * An approved page draft became a record the website draws. `state` is `published` (the page at its
   * path) or `held` (a revision: version B of a page test, shown only by a running test). `replacedId`
   * is the record of the same state this one took the place of.
   */
  'page_record.published': {
    subject: 'page_records',
    version: 1,
    payload: z.strictObject({
      growthDraftId: id,
      state: z.enum(['published', 'held']),
      replacedId: id.optional(),
    }),
  },
  /** A record went down: the founder pressed Unpublish, or a newer approval took its place. */
  'page_record.unpublished': {
    subject: 'page_records',
    version: 1,
    payload: z.strictObject({ reason: z.enum(['unpublished', 'replaced']) }),
  },
  /** A person's verdict on a decision, after the fact. The reviewer is the actor, the review time is `occurredAt`. */
  'agent.decision_reviewed': {
    subject: 'case_files',
    version: 1,
    payload: z.strictObject({
      decisionEventId: id,
      verdict: z.enum(DECISION_VERDICTS),
      /** The reviewer marked the failure high severity: it blocks promotion and demotes (EVALS.md section 5). */
      highSeverity: z.boolean().optional(),
      /** What went wrong, in the closed review vocabulary; never a sentence. */
      tags: z.array(z.enum(REVIEW_TAGS)).max(REVIEW_TAGS.length).optional(),
    }),
  },
  /**
   * An action's level on the autonomy ladder moved (PRD.md requirement 27). The subject is the
   * `settings` row the level is kept in; `segment` null is every segment.
   */
  'autonomy.level_changed': {
    subject: 'settings',
    version: 1,
    payload: z.strictObject({
      action: DecisionAction,
      segment: z
        .string()
        .regex(/^[a-z][a-z0-9_]*$/)
        .nullable(),
      from: z.enum(AUTONOMY_LEVELS),
      to: z.enum(AUTONOMY_LEVELS),
      cause: z.enum(AUTONOMY_CHANGE_CAUSES),
    }),
  },
  /**
   * An entry of the lead agent's state config was written (@handy-os/desk, `putStateConfig`). The
   * instructions, tools and budgets are in the row, reviewed in the repository before they are
   * synced; the event says which state changed and to which version, so a turn's decision can be
   * read against the version it ran under.
   */
  'state_config.set': {
    subject: 'state_config',
    version: 1,
    payload: z.strictObject({ state: z.enum(LEAD_STATES), version: z.number().int().min(1) }),
  },
  /**
   * The knowledge base (@handy-os/desk `knowledge-base.ts`). The question and the words are in the
   * rows, never here: the event says which entry or version changed and to what state.
   */
  'knowledge_base_entry.created': {
    subject: 'knowledge_base_entries',
    version: 1,
    payload: z.strictObject({
      topic: z.enum(KB_TOPICS),
      status: z.enum(KB_ENTRY_STATUSES),
      factCheck: z.enum(KB_FACT_CHECKS),
    }),
  },
  /** A person checked a seeded entry's facts: it may now be approved. */
  'knowledge_base_entry.fact_checked': {
    subject: 'knowledge_base_entries',
    version: 1,
    payload: z.strictObject({ from: z.enum(KB_FACT_CHECKS) }),
  },
  /** An entry's question or topic was changed. */
  'knowledge_base_entry.changed': {
    subject: 'knowledge_base_entries',
    version: 1,
    payload: z.strictObject({ topic: z.enum(KB_TOPICS) }),
  },
  /** An entry's draft was approved: its words are the ones the agents read from now. */
  'knowledge_base_entry.approved': {
    subject: 'knowledge_base_entries',
    version: 1,
    payload: z.strictObject({ versionId: id, version: z.number().int().min(1) }),
  },
  /** An entry was retired: no agent reads it again unless a new draft of it is approved. */
  'knowledge_base_entry.retired': {
    subject: 'knowledge_base_entries',
    version: 1,
    payload: z.strictObject({ from: z.enum(KB_ENTRY_STATUSES) }),
  },
  /** A draft of an entry's words was written: the first, or a new one beside the approved words. */
  'knowledge_base_version.drafted': {
    subject: 'knowledge_base_versions',
    version: 1,
    payload: z.strictObject({ entryId: id, version: z.number().int().min(1) }),
  },
  /** A draft still waiting was rewritten in place. */
  'knowledge_base_version.revised': {
    subject: 'knowledge_base_versions',
    version: 1,
    payload: z.strictObject({ entryId: id, version: z.number().int().min(1) }),
  },
  /** A draft was approved, by a signer of its topic's kind (or, for a seed row, by the ruling that signed it). */
  'knowledge_base_version.approved': {
    subject: 'knowledge_base_versions',
    version: 1,
    payload: z.strictObject({
      entryId: id,
      version: z.number().int().min(1),
      signs: z.enum(KB_SIGNERS),
    }),
  },
  /**
   * The handyman Feed (@handy-os/orchestration `feed.ts`). Titles, tips and comments are in the rows,
   * never here: an event says which post, part or comment changed and to what state.
   */
  /**
   * Customer picks (@handy-os/orchestration `picks.ts`). A handyman's offer on a job: his price, day
   * and free extra are on the row, never here.
   */
  'job_offer.made': {
    subject: 'job_offers',
    version: 1,
    payload: z.strictObject({ jobId: id, contractorPartyId: id, quoteVersionId: id, bookingId: id }),
  },
  /**
   * The customer booked him on another of his free days: the offer now holds that day
   * (`bookingId`), and the day it held before (`replacedBookingId`) was given up.
   */
  'job_offer.moved': {
    subject: 'job_offers',
    version: 1,
    payload: z.strictObject({ bookingId: id, replacedBookingId: id }),
  },
  /** The customer picked an offer: this one won, or lost and why in a word, or it ran out. */
  'job_offer.closed': {
    subject: 'job_offers',
    version: 1,
    payload: z.strictObject({ outcome: z.enum(JOB_OFFER_OUTCOMES), wonByOfferId: id.nullable() }),
  },
  /** A paid job at Handy's price: put up to claim or booked straight, claimed, dropped, or given up. */
  'job_claim.opened': {
    subject: 'job_claims',
    version: 1,
    payload: z.strictObject({ jobId: id, urgent: z.boolean(), status: z.enum(JOB_CLAIM_STATUSES) }),
  },
  /** An earlier time offered to a flexible customer, and what became of it. */
  'gap_offer.asked': {
    subject: 'gap_offers',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      claimId: id,
      contractorPartyId: id,
      day: z.iso.date(),
      slot: z.enum(DIARY_SLOTS),
      expiresAt: z.iso.datetime(),
    }),
  },
  'gap_offer.closed': {
    subject: 'gap_offers',
    version: 1,
    payload: z.strictObject({ jobId: id, status: z.enum(GAP_OFFER_STATUSES).exclude(['pending']) }),
  },
  /**
   * The customer's yes to starting inside the 14-day cancellation period (CCR 2013, reg 36) was
   * recorded on the claim, with the version of the words and how it came. The words and the time are
   * on the row.
   */
  'job_claim.early_start_requested': {
    subject: 'job_claims',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      requestVersion: z.number().int().positive(),
      how: z.enum(EARLY_START_HOWS),
    }),
  },
  'job_claim.changed': {
    subject: 'job_claims',
    version: 1,
    payload: z.strictObject({
      status: z.enum(JOB_CLAIM_STATUSES),
      contractorPartyId: id.nullable(),
      bookingId: id.nullable(),
      /** A drop inside 48 hours of the job: he may not claim until then. */
      barsUntil: z.iso.datetime().nullable(),
    }),
  },
  /** A handyman was chosen for a WhatsApp alert about a job on the Feed: a paid job to claim, or one open for offers. */
  'picks_alert.chosen': {
    subject: 'picks_alerts',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      contractorPartyId: id,
      kind: z.enum(PICKS_ALERT_KINDS),
      subjectId: id,
    }),
  },
  /** A handyman sent his Gas Safe card for Ben to check. The licence number stays on the row. */
  'gas_card.sent': { subject: 'gas_cards', version: 1, payload: z.strictObject({ partyId: id }) },
  /** Ben checked the card against the register. */
  'gas_card.checked': {
    subject: 'gas_cards',
    version: 1,
    payload: z.strictObject({ partyId: id, registrationEndsOn: day }),
  },
  /** Ben refused the card, or a newer one he sent replaced it before Ben looked. */
  'gas_card.refused': { subject: 'gas_cards', version: 1, payload: z.strictObject({ partyId: id }) },
  /** A checked card stopped covering gas work: it ran out, or Ben ended it. */
  'gas_card.lapsed': {
    subject: 'gas_cards',
    version: 1,
    payload: z.strictObject({ partyId: id, by: z.enum(['ran_out', 'ben']) }),
  },
  /** Ben vetted a handyman for customer picks: approved by him, and insured until a day. */
  'contractor.vetted': {
    subject: 'contractor_profiles',
    version: 1,
    payload: z.strictObject({ partyId: id, approved: z.boolean(), insuredUntil: day.nullable() }),
  },
  /**
   * A handyman chose the free extra his quotes carry, or cleared it (`chosen` false). Which line of
   * Handy's list it is stays on his profile: the payload is ids and state.
   */
  'contractor.free_extra_set': {
    subject: 'contractor_profiles',
    version: 1,
    payload: z.strictObject({ partyId: id, chosen: z.boolean() }),
  },
  'feed_post.posted': {
    subject: 'feed_posts',
    version: 1,
    payload: z.strictObject({
      kind: z.enum(FEED_POST_KINDS),
      jobId: id.nullable(),
      parts: z.number().int().min(0),
      media: z.number().int().min(0),
    }),
  },
  /** The job a post is of was finished: the post now has its real time and the handyman who did it. */
  'feed_post.timed': {
    subject: 'feed_posts',
    version: 1,
    payload: z.strictObject({ jobId: id, actualMinutes: z.number().int().positive() }),
  },
  /**
   * A post's title or its parts' estimates were put right after posting. The parts themselves change
   * only when the customer changed the work and its quote was re-priced (`reviseJobPost`).
   */
  'feed_post.revised': {
    subject: 'feed_posts',
    version: 1,
    payload: z.strictObject({ parts: z.number().int().min(0) }),
  },
  'feed_post.taken_down': {
    subject: 'feed_posts',
    version: 1,
    payload: z.strictObject({ reason: z.enum(FEED_TAKE_DOWN_REASONS) }),
  },
  /** Erasure removed the customer's job words and media from a post (its title and parts). */
  'feed_post.redacted': { subject: 'feed_posts', version: 1, payload: redaction },
  /** A handyman set his time for one part of a post. Locked once set. */
  'feed_guess.set': {
    subject: 'feed_guesses',
    version: 1,
    payload: z.strictObject({
      postId: id,
      part: z.number().int().min(0),
      minutes: z.number().int().positive(),
    }),
  },
  /** A handyman set, changed or took back his one reaction to a post. */
  'feed_reaction.set': {
    subject: 'feed_reactions',
    version: 1,
    payload: z.strictObject({ postId: id, kind: z.enum(FEED_REACTIONS).nullable() }),
  },
  'feed_comment.posted': {
    subject: 'feed_comments',
    version: 1,
    payload: z.strictObject({ postId: id }),
  },
  /** Approved words a later approval replaced. They stay as history. */
  'knowledge_base_version.superseded': {
    subject: 'knowledge_base_versions',
    version: 1,
    payload: z.strictObject({ entryId: id, version: z.number().int().min(1), byVersionId: id }),
  },
  /** Intake failed on a provider's message, so its content is kept to be taken in again. */
  'inbound_receipt.kept': {
    subject: 'inbound_receipts',
    version: 1,
    payload: z.strictObject({ channel: z.enum(INBOUND_RECEIPT_CHANNELS) }),
  },
  'inbound_receipt.settled': {
    subject: 'inbound_receipts',
    version: 1,
    payload: z.strictObject({ status: z.enum(INBOUND_RECEIPT_STATUSES).exclude(['pending']) }),
  },
  /**
   * Mail to a staff address was kept in the email log: taken from the provider's webhook, or
   * imported from what the provider already stored.
   */
  'email_log.kept': {
    subject: 'email_log',
    version: 1,
    payload: z.strictObject({ source: z.enum(EMAIL_LOG_SOURCES), unverified: z.boolean() }),
  },
  /** Someone with the email page opened a kept email, so it is no longer unread. */
  'email_log.read': { subject: 'email_log', version: 1, payload: z.strictObject({}) },
  // The outbound gate (@handy-os/comms). A send is a pending turn first, then one of these.
  'turn.send_unknown': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      channel: z.enum(MESSAGE_CHANNELS),
      reason: z.enum(['provider_outcome_unknown', 'pending_aged']),
    }),
  },
  /** A historical attempt's later delivery evidence does not settle its replacement attempt. */
  'turn.delivery_receipt_reconciled': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      channel: z.enum(MESSAGE_CHANNELS),
      deliveryId: z.string().min(1),
      status: z.literal('delivered'),
    }),
  },
  'turn.sent': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      channel: z.enum(MESSAGE_CHANNELS),
      /** Set when WhatsApp did not carry it and SMS or email did, with why. */
      fellBackFrom: z.enum(MESSAGE_CHANNELS).optional(),
      whatsappFailure: z.enum(WHATSAPP_FAILURES).optional(),
      /** The provider's error codes, in the order the attempts failed. */
      providerCodes: z.array(z.number().int()),
    }),
  },
  'turn.send_failed': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      channel: z.enum(MESSAGE_CHANNELS),
      whatsappFailure: z.enum(WHATSAPP_FAILURES).optional(),
      providerCodes: z.array(z.number().int()),
    }),
  },
  'turn.recovery_diagnostic_changed': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ retained: z.boolean() }),
  },
  'turn.delivered': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ channel: z.enum(MESSAGE_CHANNELS) }),
  },
  /** The turn was attributed to the one job it is about. Not a new message, so the desk is not called. */
  'turn.job_unattributed': { subject: 'turns', version: 1, payload: z.strictObject({ jobId: id }) },
  'turn.job_attributed': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ jobId: id, scopeReadPending: z.boolean().optional() }),
    outbox: [DESK_INBOUND_TOPIC],
    outboxIf: (payload) => (payload as { scopeReadPending?: boolean }).scopeReadPending === true,
  },
  /**
   * Her message named none of her live jobs, or asked to book again while her desk file is open on
   * a job still going, so it is held for Ben with no job. The subject is its first turn; `turnIds`
   * is every turn held with it, `jobIds` the jobs still going it was held between.
   */
  'turn.held_for_job': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      jobIds: z.array(id).min(1),
      turnIds: z.array(id).min(1),
      materialReviewRequired: z.boolean().optional(),
    }),
  },
  /**
   * The desk's queue settled an inbound turn: what the intake did with it. The stall watch reads
   * the last one as the reason a customer's turn is still unanswered (apps/worker customer-waiting.ts).
   */
  'turn.intake_settled': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ outcome: z.enum(INTAKE_OUTCOMES), reason: z.enum(INTAKE_REASONS).optional() }),
  },
  /**
   * A complaint about work done went to the handyman who did the job (the founder, 26 Nov 2026): her
   * message is put on that job's thread for him, he is told, and Ben is told on a card that holds
   * nothing. The subject is the complaint's turn; her words stay in its row.
   */
  'turn.complaint_passed': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      contractorPartyId: id,
      /** The first turn of the burst this complaint arrived in, which carries the card; the turn itself when alone. */
      burstFirstTurnId: id.optional(),
    }),
  },
  /** Ben closed a held message's card without putting it on a job: he answered her himself. Its subject is the hold's first turn. */
  'turn.hold_done': { subject: 'turns', version: 1, payload: none },
  /** The gate refused a send before any provider was asked. Its subject is the party it was for. */
  'send.refused': {
    subject: 'parties',
    version: 1,
    payload: z.strictObject({
      sender: z.string().min(1),
      reason: z.enum(SEND_REFUSALS),
      channel: z.enum(MESSAGE_CHANNELS).optional(),
      purpose: z.enum(OUTBOUND_PURPOSES).optional(),
    }),
  },
  'sender.registered': {
    subject: 'sender_identities',
    version: 1,
    payload: z.strictObject({ channel: z.enum(SENDER_CHANNELS) }),
  },
  'sender.retired': { subject: 'sender_identities', version: 1, payload: none },
  'call.recorded': {
    subject: 'calls',
    version: 1,
    payload: z.strictObject({ direction: z.enum(CALL_DIRECTIONS), status: z.enum(CALL_STATUSES) }),
  },
  'call.status_changed': {
    subject: 'calls',
    version: 1,
    payload: z.strictObject({ from: z.enum(CALL_STATUSES), to: z.enum(CALL_STATUSES) }),
  },
  'call.recording_attached': { subject: 'calls', version: 1, payload: z.strictObject({ documentId: id }) },
  /** The call's recording was asked for and the durable store does not hold it yet, or would not give it. */
  'call.recording_not_stored': { subject: 'calls', version: 1, payload: z.strictObject({ documentId: id }) },
  /** The call's transcript was written onto its conversation turn. The words stay on the turn. */
  'call.transcript_attached': {
    subject: 'calls',
    version: 1,
    payload: z.strictObject({ turnId: id, documentId: id.optional() }),
  },
  /** A job's customer and handyman reach each other through the handyman's masked number (PRD 18). Ids only, never a number. */
  'masking.session_opened': {
    subject: 'masked_sessions',
    version: 1,
    payload: z.strictObject({ jobId: id, customerPartyId: id, contractorPartyId: id }),
  },
  /** The job ended: its masked number keeps reaching the handyman until the grace runs out. */
  'masking.session_ended': {
    subject: 'masked_sessions',
    version: 1,
    payload: z.strictObject({ expiresAt: z.iso.datetime() }),
  },
  'masking.session_closed': {
    subject: 'masked_sessions',
    version: 1,
    payload: z.strictObject({ reason: z.enum(MASKED_SESSION_CLOSE_REASONS) }),
  },
  'bridge.opened': {
    subject: 'bridge_calls',
    version: 1,
    payload: z.strictObject({ direction: z.enum(CALL_DIRECTIONS), status: z.enum(BRIDGE_STATUSES) }),
  },
  'bridge.advanced': {
    subject: 'bridge_calls',
    version: 1,
    payload: z.strictObject({ from: z.enum(BRIDGE_STATUSES), to: z.enum(BRIDGE_STATUSES) }),
  },
  /** A provider id or a document pointer was recorded, and the status did not move. */
  'bridge.noted': { subject: 'bridge_calls', version: 1, payload: none },
  /**
   * The bridged call is over, however it ended (WORK-PACKAGES.md WP2): the instant the brief and the
   * follow-up template are timed from. `outcome` is where the bridge ended; no number, no words.
   */
  'call.ended': {
    subject: 'bridge_calls',
    version: 1,
    payload: z.strictObject({
      direction: z.enum(CALL_DIRECTIONS),
      outcome: z.enum(BRIDGE_STATUSES),
      durationSeconds: z.number().int().min(0).nullable(),
      voicemail: z.boolean().optional(),
    }),
  },
  /**
   * The office was sent a push alert about this call (`call.alert`): which kind, and how many of the
   * recipients the provider took it for. Never the alert's words, a name or a number.
   */
  'call.alert_sent': {
    subject: 'bridge_calls',
    version: 1,
    payload: z.strictObject({
      kind: z.enum(CALL_ALERT_KINDS),
      recipients: z.number().int().min(1),
      delivered: z.number().int().min(0),
    }),
  },
  /**
   * The office was sent a push backup that a prepaid service (OpenRouter, Twilio, Deepgram) is low or
   * out, because WhatsApp could not be trusted to carry the warning. One per service, level (0 when
   * it is out) and day. Never the alert's words or an amount.
   */
  'service.balance_alert_sent': {
    subject: 'businesses',
    version: 1,
    payload: z.strictObject({
      service: z.enum(BALANCE_SERVICES),
      level: z.number().min(0),
      recipients: z.number().int().min(1),
      delivered: z.number().int().min(0),
    }),
  },
  /** The transcript was handed to the conversation. The words stay on the turn, not here. */
  'bridge.transcribed': {
    subject: 'bridge_calls',
    version: 1,
    payload: z.strictObject({ documentId: id.optional() }),
  },
  /** Completion wakes the desk even when live-confirmed facts have no transcript. */
  'turn.call_completed': { subject: 'turns', version: 1, payload: none, outbox: [DESK_INBOUND_TOPIC] },
  'turn.call_facts_confirmed': { subject: 'turns', version: 1, payload: none, outbox: [DESK_INBOUND_TOPIC] },
  /** Ben unticked its sender's spam tag: the desk reads the turn again, as from a customer. */
  'turn.spam_released': { subject: 'turns', version: 1, payload: none, outbox: [DESK_INBOUND_TOPIC] },
  /** A night's counts over the day's real chats were stored. Numbers only; the day is on the row. */
  'desk_score.recorded': { subject: 'desk_score_days', version: 1, payload: z.strictObject({ day }) },
  /** The month's chats were drawn for Ben to mark. */
  'desk_marks.drawn': {
    subject: 'desk_chat_marks',
    version: 1,
    payload: z.strictObject({ month: z.string().regex(/^\d{4}-\d{2}$/) }),
  },
  /** Ben marked a drawn chat good or not good. */
  'desk_marks.marked': {
    subject: 'desk_chat_marks',
    version: 1,
    payload: z.strictObject({ mark: z.enum(['good', 'not_good']) }),
  },
  /** The judge's verdict on a drawn chat was stored beside Ben's. */
  'desk_marks.judged': {
    subject: 'desk_chat_marks',
    version: 1,
    payload: z.strictObject({ verdict: z.enum(['good', 'not_good']) }),
  },
  'spam_tag.added': {
    subject: 'spam_tags',
    version: 1,
    payload: z.strictObject({ partyId: id, status: z.enum(SPAM_TAG_STATUSES) }),
  },
  'spam_tag.checked': { subject: 'spam_tags', version: 1, payload: none },
  'spam_tag.removed': { subject: 'spam_tags', version: 1, payload: none },
  'spam_tag.redacted': { subject: 'spam_tags', version: 1, payload: redaction },
  'turn.transcript_recorded': {
    /** A ready transcript wakes the desk after the original ringing turn was recorded. */
    outbox: [DESK_INBOUND_TOPIC],
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ documentId: id.optional() }),
  },
  /** A call turn got its summary. The words stay on the turn; the cost of writing them is here. */
  'turn.call_summarised': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ model: z.string().min(1).max(80), costPence: z.number().min(0).nullable() }),
  },
  /** A customer's voice notes on the turn, transcribed at intake: their words are now the turn's (ruling 206). */
  'turn.voice_note_transcribed': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ notes: z.number().int().positive() }),
  },
  'turn.voice_note_failed': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ notes: z.number().int().positive() }),
  },
  'ledger.entry_posted': {
    subject: 'ledger_entries',
    version: 1,
    payload: z.strictObject({ kind: z.enum(LEDGER_ENTRY_KINDS), postings: z.number().int().min(2) }),
  },
  'ledger.posting_recorded': {
    subject: 'ledger_postings',
    version: 1,
    payload: z.strictObject({
      entryId: id,
      account: z.enum(LEDGER_ACCOUNTS),
      direction: z.enum(POSTING_DIRECTIONS),
      amountPence: Pence.min(1),
    }),
  },
  'invoice.issued': {
    subject: 'invoices',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      paymentOption: z.enum(PAYMENT_OPTIONS),
      totalGrossPence: Pence,
      vatPence: Pence,
      dueOnAcceptancePence: Pence,
      cisInScope: z.boolean(),
    }),
  },
  /**
   * The invoice now charges more: the customer accepted extra work, so it carries the accepted quote;
   * a fee was added; or a person added a line of work the customer agreed to (the actor is that
   * person). The balance is the new outstanding amount. One invoice row; this is not a second invoice.
   */
  'invoice.extended': {
    subject: 'invoices',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      totalGrossPence: Pence,
      vatPence: Pence,
      balancePence: Pence,
      cisInScope: z.boolean(),
    }),
  },
  'invoice.paid': { subject: 'invoices', version: 1, payload: none },
  /**
   * The balance was presented: the outstanding amount as a ledger view, with its due date. One
   * invoice row; this is not a second invoice.
   */
  'invoice.balance_presented': {
    subject: 'invoices',
    version: 1,
    payload: z.strictObject({ jobId: id, balancePence: Pence, dueOn: IsoDate }),
  },
  /**
   * A person vouched that the work is done in place of the completion check (the handyman's and the
   * customer's sign-offs and the photos), and the balance was presented on their word. The actor is
   * that person.
   */
  'invoice.completion_vouched': {
    subject: 'invoices',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  /**
   * A person took one line off the invoice before its balance was presented: work sold and not done.
   * The line as it was charged, then the invoice's new total, VAT and outstanding balance. Version 2
   * added `quoteLineKey`: the line of the quote the invoice was priced from that the taken-off line
   * charged for, so accepted extra work that prices the invoice again from a later version leaves
   * that line's part off while the version keeps it. Absent for a line staff had added outside the
   * quote, a fee, or a line no quote line charges; a version 1 event names none.
   */
  'invoice.line_removed': {
    subject: 'invoices',
    version: 2,
    payload: z.strictObject({
      jobId: id,
      category: z.enum(LINE_CATEGORIES),
      kind: z.enum(LINE_KINDS),
      grossPence: Pence,
      quoteLineKey: z.string().min(1).max(80).optional(),
      totalGrossPence: Pence,
      vatPence: Pence,
      balancePence: Pence,
    }),
  },
  /**
   * A person voided an unpaid balance carried over from the old app: nobody owes it. Its opening
   * entry was reversed in the same transaction; `balancePence` is what stopped being owed, and
   * `payLinkWithdrawn` says the provider withdrew a pay link the customer held for it first.
   */
  'invoice.voided': {
    subject: 'invoices',
    version: 1,
    payload: z.strictObject({ jobId: id, balancePence: Pence.min(1), payLinkWithdrawn: z.boolean() }),
  },
  /**
   * The invoice or a reminder reached the customer on no channel it was meant for. The operator's
   * list carries it. No address and no words: those stay on the turns.
   */
  'invoice.notice_undelivered': {
    subject: 'invoices',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  'payment.received': {
    subject: 'payments',
    version: 1,
    payload: z.strictObject({
      invoiceId: id,
      kind: z.enum(PAYMENT_KINDS),
      amountPence: Pence.min(1),
      /** The date the payment creates a tax point for. */
      taxPoint: IsoDate,
      vatDuePence: Pence,
    }),
  },
  /**
   * A handyman's pay for a job was agreed: when it became his, or when the customer approved a new
   * version while he held it. Pence and ids only; `changePence` is the new figure less the old.
   */
  'pay.agreed': {
    subject: 'agreed_pay',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      assignmentId: id,
      contractorPartyId: id,
      quoteVersionId: id,
      basis: z.enum(AGREED_PAY_BASES),
      payRule: z.enum(PAY_RULES),
      labourPence: Pence,
      routeBandPence: Pence,
      giftPence: Pence,
      changePence: z.number().int(),
      /** The acceptance this agreement followed (extra work's version, an option addition): the notice of it reads this change. */
      causeId: id.optional(),
    }),
  },
  /**
   * What an accepted change did to a handyman's pay when it wrote no row of its own: it changed no
   * figure (`no_change`), or its change was worked out later from its own version, ahead of a newer row
   * that already stood (`recovered`). The notice of that acceptance reads it. Pence and ids only.
   */
  'pay.acceptance_settled': {
    subject: 'assignments',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      assignmentId: id,
      contractorPartyId: id,
      causeId: id,
      outcome: z.enum(['no_change', 'recovered']),
      changePence: z.number().int(),
    }),
  },
  'payout.approved': {
    subject: 'payouts',
    version: 1,
    payload: z.strictObject({
      jobId: id.optional(),
      homeVisitId: id.optional(),
      contractorPartyId: id,
      labourPence: Pence,
      materialsPence: Pence,
      cisDeductionPence: Pence,
      vatPence: Pence,
      netPence: Pence,
    }),
  },
  'payout.paid': { subject: 'payouts', version: 1, payload: z.strictObject({ paidOn: IsoDate }) },
  /**
   * A person undid a paid payout from the console (PRD 25). The reversing entry is in the ledger;
   * no bank was asked to move money back. `reason` is a closed word.
   */
  'payout.reversed': {
    subject: 'payouts',
    version: 1,
    payload: z.strictObject({ entryId: id, reason: z.enum(PAYOUT_REVERSAL_REASONS), netPence: Pence }),
  },
  /** A weekly run asked the bank to transfer it. `attempt` counts the runs that have tried. */
  'payout.sending': {
    subject: 'payouts',
    version: 1,
    payload: z.strictObject({ runId: id, attempt: z.number().int().min(1) }),
  },
  /** The bank refused it. `failure` is the bank's word, never its message. */
  'payout.failed': {
    subject: 'payouts',
    version: 1,
    payload: z.strictObject({
      runId: id,
      attempt: z.number().int().min(1),
      failure: z.string().regex(/^[a-z][a-z0-9_]*$/),
    }),
  },
  'payout.run_started': {
    subject: 'payout_runs',
    version: 1,
    payload: z.strictObject({
      provider: z.enum(BANK_PAYOUT_PROVIDERS),
      weekEndingOn: IsoDate,
      payouts: z.number().int().min(0),
    }),
  },
  /** The run finished and was reconciled against the ledger: what the bank sent against what was posted. */
  'payout.run_completed': {
    subject: 'payout_runs',
    version: 1,
    payload: z.strictObject({
      status: z.enum(PAYOUT_RUN_STATUSES),
      payoutsSent: z.number().int().min(0),
      payoutsFailed: z.number().int().min(0),
      sentPence: Pence,
      postedPence: Pence,
    }),
  },
  /** The handyman as the bank knows him was recorded. The counterparty reference stays on the row. */
  'contractor.payout_recipient_set': {
    subject: 'payout_recipients',
    version: 1,
    payload: z.strictObject({ partyId: id, provider: z.enum(BANK_PAYOUT_PROVIDERS) }),
  },
  /** HMRC's answer to a verification. The UTR and verification number stay on the row. */
  'contractor.cis_verified': {
    subject: 'cis_verifications',
    version: 1,
    payload: z.strictObject({
      partyId: id,
      cisStatus: z.enum(CIS_STATUSES),
      rateBps: z.number().int().min(0).max(10_000),
      verifiedOn: IsoDate,
      source: z.enum(CIS_VERIFICATION_SOURCES),
    }),
  },
  /** His payment and deduction statement for a tax month was issued, due by the 19th. */
  'cis.statement_issued': {
    subject: 'cis_statements',
    version: 1,
    payload: z.strictObject({
      partyId: id,
      version: z.number().int().positive().default(1),
      taxMonthStartsOn: IsoDate,
      dueOn: IsoDate,
      grossPence: Pence,
      deductedPence: Pence,
      payments: z.number().int().min(0),
    }),
  },
  'contractor.tax_profile_set': {
    subject: 'contractor_tax_profiles',
    version: 1,
    payload: z.strictObject({ partyId: id, cisStatus: z.enum(CIS_STATUSES), vatRegistered: z.boolean() }),
  },
  'contractor.self_billing_agreed': {
    subject: 'self_billing_agreements',
    version: 1,
    payload: z.strictObject({ partyId: id, startsOn: IsoDate, reviewDueOn: IsoDate }),
  },
  'contractor.self_billing_reviewed': {
    subject: 'self_billing_agreements',
    version: 1,
    payload: z.strictObject({ reviewDueOn: IsoDate }),
  },
  'contractor.self_billing_ended': {
    subject: 'self_billing_agreements',
    version: 1,
    payload: z.strictObject({ endsOn: IsoDate }),
  },
  'contractor.agreement_accepted': {
    subject: 'contractor_agreements',
    version: 1,
    payload: z.strictObject({
      partyId: id,
      version: z.number().int().min(1),
      clauses: z.array(z.enum(AGREEMENT_CLAUSES)).min(1),
    }),
  },
  'sku.added': {
    subject: 'skus',
    version: 1,
    payload: z.strictObject({
      code: z.string().min(1),
      kind: z.enum(SKU_KINDS),
      category: z.enum(JOB_CATEGORIES),
    }),
  },
  /**
   * A price-list material's trade cost as a supplier stood behind it at `capturedAt`, by an import
   * run. Recorded on every run that sees the item, so an unchanged price still says it was confirmed.
   */
  'sku.priced': {
    subject: 'skus',
    version: 1,
    payload: z.strictObject({
      importId: id,
      supplier: z.enum(MATERIAL_SUPPLIERS),
      group: z.enum(MATERIAL_GROUPS),
      unitCostPence: pence,
      previousUnitCostPence: pence.nullable(),
      capturedAt: z.iso.datetime(),
    }),
  },
  /**
   * A Screwfix crawl began: `steps` actor runs to read, one per allowlisted category and top-up
   * keyword, within `maxChargeUsd`. The run is recorded before any actor is started, so a retry
   * finds it and never starts (and pays for) a second crawl.
   */
  'material_import.started': {
    subject: 'material_imports',
    version: 1,
    payload: z.strictObject({
      supplier: z.enum(MATERIAL_SUPPLIERS),
      source: z.enum(MATERIAL_IMPORT_SOURCES),
      steps: z.number().int().min(0),
      maxChargeUsd: z.number().positive(),
    }),
  },
  /** A running crawl moved on: a step's actor run started, a page of its dataset read in, or a step ended. */
  'material_import.progressed': {
    subject: 'material_imports',
    version: 1,
    payload: z.strictObject({
      step: z.number().int().min(0),
      itemsRead: z.number().int().min(0),
      added: z.number().int().min(0),
      priced: z.number().int().min(0),
      skipped: z.number().int().min(0),
    }),
  },
  /** A run of the materials import ended: what it brought in, counted. */
  'material_import.recorded': {
    subject: 'material_imports',
    version: 1,
    payload: z.strictObject({
      supplier: z.enum(MATERIAL_SUPPLIERS),
      source: z.enum(MATERIAL_IMPORT_SOURCES),
      outcome: z.enum(['completed', 'failed']),
      added: z.number().int().min(0),
      priced: z.number().int().min(0),
      skipped: z.number().int().min(0),
    }),
  },
  /** Ben added a merchant's branch, or changed where it is or when it opens. */
  'merchant_branch.added': {
    subject: 'merchant_branches',
    version: 1,
    payload: z.strictObject({ merchant: z.enum(MATERIAL_SUPPLIERS) }),
  },
  'merchant_branch.changed': {
    subject: 'merchant_branches',
    version: 1,
    payload: z.strictObject({ merchant: z.enum(MATERIAL_SUPPLIERS), active: z.boolean() }),
  },
  /**
   * A job's parts for one merchant were listed for the day and lead that hold it: counts and pence
   * only, before VAT. `allowancePence` is what the quote allowed for the same parts. Nothing is
   * issued, bought or posted.
   */
  'supplier_order.prepared': {
    subject: 'supplier_orders',
    version: 1,
    payload: z.strictObject({
      merchant: z.enum(MATERIAL_SUPPLIERS),
      quoteVersionId: id,
      branchId: id.nullable(),
      lines: z.number().int().min(1),
      costPence: pence,
      allowancePence: pence,
    }),
  },
  'supplier_order.line_added': {
    subject: 'supplier_order_lines',
    version: 1,
    payload: z.strictObject({ orderId: id, quantity: z.number().int().min(1), unitCostPence: pence }),
  },
  'supplier_order.withdrawn': {
    subject: 'supplier_orders',
    version: 1,
    payload: z.strictObject({ reason: z.enum(SUPPLIER_ORDER_WITHDRAWALS) }),
  },
  'pricing.fact_confirmed': {
    subject: 'jobs',
    version: 1,
    payload: z.strictObject({
      customerPartyId: id,
      fact: z.enum(['bundle', 'portfolio']),
      lineCount: z.number().int().min(0).max(100),
      lineKeys: z.array(z.string().min(1).max(80)).max(100).optional(),
      scopeVersion: z.number().int().nonnegative(),
      visitCount: z.literal(1).optional(),
    }),
  },
  /**
   * A draft's price stood unsent because no approved handyman covers the job: where to recruit. The
   * record outlives a later booking, so a week's count is not lost when someone is found. Sub-categories
   * and a postcode district only, never an address.
   */
  'quote.nobody_could_take': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ jobId: id, subCategories: z.array(z.string()), area: z.string() }),
  },
  'quote.opened': { subject: 'quotes', version: 1, payload: z.strictObject({ jobId: id }) },
  'quote.version_drafted': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ quoteId: id, versionNo, totalPence: pence, depositPence: pence }),
  },
  /**
   * Extra work inside the handyman's time steps, offered to the customer. It does not replace the
   * quote that stands until they accept it.
   */
  'quote.version_offered': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ quoteId: id, versionNo, totalPence: pence, depositPence: pence }),
  },
  /**
   * A handyman's own price for the job, inside the band of Handy's (customer picks). It does not
   * replace the quote that stands until the customer picks him.
   */
  'quote.version_proposed': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      quoteId: id,
      versionNo,
      totalPence: pence,
      depositPence: pence,
      /** Handy's price it was measured against, and the version that carried it. */
      handyPricePence: pence,
      handyVersionId: id,
    }),
  },
  /** The quote agent's verdict on whether the scope is confident enough to sell Handy's price at once. */
  'quote.instant_price_judged': {
    subject: 'quotes',
    version: 1,
    payload: z.strictObject({
      scopeVersion: z.number().int().nonnegative(),
      instant: z.boolean(),
      reason: z.enum(INSTANT_JUDGED_REASONS),
    }),
  },
  /**
   * Handy's price for this job is sold fast-track (the founder's decision of 22 Nov 2026): fixed when
   * it was first sold at once with fast-track on, with the premium it is sold at. Set once: a later
   * setting never moves it.
   */
  'quote.fast_track_set': {
    subject: 'quotes',
    version: 1,
    payload: z.strictObject({ premiumBps: z.number().int().min(0).max(5000) }),
  },
  /**
   * Retired: the fixed-price guarantee set on a job sold at once on an unsure scope (22 Nov 2026). No
   * longer appended; stays in the vocabulary because the event record cannot be erased.
   */
  'quote.fixed_price_cover_set': {
    subject: 'quotes',
    version: 1,
    payload: z.strictObject({ coverPence: z.number().int().nonnegative() }),
  },
  /** Ben decided for this job whether Handy's price is sold at once; null cleared his override. */
  'quote.instant_price_overridden': {
    subject: 'quotes',
    version: 1,
    payload: z.strictObject({
      scopeVersion: z.number().int().nonnegative(),
      instant: z.boolean().nullable(),
    }),
  },
  /**
   * The price-first test (the captain, HAO-846), recording only: for a quote draft, each open question
   * with how far the total would move if its assumption were wrong, priced as an either-or option is, in
   * basis points of the total (0 where the model said no answer could change the price; null where it
   * could not be measured), whether it has two clear answers, and whether the count-based desk
   * would ask it (its impact reopens the gate on a draft held for the customer's answers). Ids and numbers only: it changes no quote and sends nothing.
   */
  'quote.price_first_recorded': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      quoteId: id,
      questions: z.array(
        z.strictObject({
          impact: z.enum(OPEN_QUESTION_IMPACTS),
          swingBp: z.number().int().min(0).max(10_000).nullable(),
          twoAnswers: z.boolean(),
          asked: z.boolean(),
        }),
      ),
    }),
  },
  'quote.auto_send_decided': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      quoteId: id,
      eligible: z.boolean(),
      reviewSample: z.boolean(),
      skuIds: z.array(id),
      reasons: z.array(
        z.enum([
          'disabled',
          'no_lines',
          'not_catalogue',
          'low_confidence',
          'open_questions',
          'unsupported_scope',
          'needs_review',
          'ladder_not_auto',
          'ladder_evidence',
          'over_cap',
          'profit_floor',
          'pricing_limits',
          'flagged',
        ]),
      ),
    }),
  },
  'quote.version_approved': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      quoteId: id,
      versionNo,
      totalPence: pence,
      depositPence: pence,
      /** Where the version sat when it was approved: outside means the operator stood behind it. */
      envelope: z.enum(ENVELOPE_CHECKS),
      /** Set when a clock approved it, so the decision record can tell its action from a person's. */
      source: z.enum(QUOTE_APPROVAL_SOURCES).optional(),
    }),
  },
  'quote.version_held_for_review': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      quoteId: id,
      versionNo,
      totalPence: pence,
      reasons: z.array(z.enum(QUOTE_REVIEW_REASONS)).min(1),
    }),
  },
  /**
   * A person passed a price that needed its check: one held for review, or a big or complex draft
   * never held that they sent from its unsent card. The system approves and sends it next.
   */
  'quote.version_review_released': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ quoteId: id, versionNo }),
  },
  /** A price already promised is honoured though it is under the contribution floor. Once a version. */
  /** Ben's "Save without resending": the version's price stands under the link the customer already holds, and no send follows. */
  'quote.version_saved_under_link': { subject: 'quote_versions', version: 1, payload: z.strictObject({}) },
  'quote.below_floor_honoured': { subject: 'quote_versions', version: 1, payload: z.strictObject({}) },
  /** The customer's price page had no day to offer, and later had one again. */
  'quote.no_dates_found': { subject: 'quote_versions', version: 1, payload: z.strictObject({}) },
  'quote.dates_found': { subject: 'quote_versions', version: 1, payload: z.strictObject({}) },
  'quote.version_held': {
    subject: 'quote_versions',
    version: 1,
    payload: z
      .strictObject({
        quoteId: id,
        versionNo,
        totalPence: pence,
        breaches: z.array(z.enum(ENVELOPE_BREACH_KINDS)),
        economicsFailed: z.literal(true).optional(),
        /** Handy's price for extra work a handyman described, waiting for his send or the operator. */
        foundWork: z.literal(true).optional(),
      })
      .refine((value) => value.breaches.length > 0 || value.economicsFailed === true || value.foundWork, {
        message: 'A held quote records a time-envelope breach, a final contribution failure or found work',
      }),
  },
  'quote.version_declined': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ quoteId: id, versionNo }),
  },
  'quote.version_superseded': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ quoteId: id, versionNo, supersededByVersionId: id }),
  },
  'quote.line_priced': {
    subject: 'quote_lines',
    version: 1,
    payload: z.strictObject({
      quoteVersionId: id,
      position: z.number().int().min(0),
      category: z.enum(JOB_CATEGORIES),
      minutes: z.number().int().min(0),
      labourPence: pence,
      materialsPence: pence,
      floorPence: pence.nullable(),
      ceilingPence: pence.nullable(),
      vatRateBps: z.number().int().min(0),
    }),
  },
  /** The handyman sent the draft back with his answer to its open questions; a redraft follows (WP5). */
  'quote.clarified': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ quoteId: id, versionNo }),
  },
  'quote.economics_checked': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      accountingAssumptionVersion: z.string(),
      paymentOption: z.enum(['deposit_then_balance', 'pay_in_full']),
      netSalesPence: z.number().int().nonnegative(),
      variableCostsPence: z.number().int().nonnegative(),
      contributionPence: z.number().int(),
      passed: z.boolean(),
    }),
  },
  /**
   * Something the customer did on the quote page, or the payment landing (`paid`), with the page
   * variation their link was shown (docs/handover/quote-express, section 6). No row changes: it is
   * the first-party record the A/B tests are read from, kept once per kind for a quote version.
   */
  'quote_page.interaction': {
    subject: 'quote_versions',
    version: 1,
    payload: QuotePageInteractionPayload,
  },
  'quote.flex_options_set': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ quoteId: id, versionNo }),
  },
  /** One line's standing moved: approved with its version, or accepted or declined by the customer (WP5). */
  'quote.line_status_set': {
    subject: 'quote_lines',
    version: 1,
    payload: z.strictObject({
      quoteVersionId: id,
      from: z.enum(QUOTE_LINE_STATUSES),
      to: z.enum(QUOTE_LINE_STATUSES),
    }),
  },
  /**
   * A line the customer kept, priced again as if the lines kept were the whole quote, when the
   * customer answered the lines: its adjustment (the job's rules' share, the time block among them)
   * moved, and so did its labour when the visit's minimum was shared differently over the lines kept;
   * its materials did not. The labour figures are absent on events written before the visit minimum.
   */
  'quote.line_kept_repriced': {
    subject: 'quote_lines',
    version: 1,
    payload: z.strictObject({
      quoteVersionId: id,
      fromAdjustmentPence: z.number().int(),
      toAdjustmentPence: z.number().int(),
      fromLabourPence: z.number().int().optional(),
      toLabourPence: z.number().int().optional(),
      keptLines: z.number().int().min(1),
    }),
  },
  /**
   * The customer's pick between either-or options changed which of them the approved version counts:
   * its total, deposit and date prices moved to the picked ones.
   */
  'quote.version_option_kept': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      keptLineIds: z.array(id).min(1),
      fromTotalPence: pence,
      toTotalPence: pence,
      depositPence: pence,
    }),
  },
  /**
   * The customer chose priced service options with their booking: each is an accepted line of the
   * approved version, at the business's one price for it, recorded in the version's price factors.
   */
  'quote.service_options_chosen': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      quoteId: id,
      versionNo,
      options: z.array(z.enum(SERVICE_OPTIONS)).min(1),
      optionsPence: pence,
    }),
  },
  /**
   * The customer booked Pick a Day on a banded day, or another choice replaced it (`day` null): the
   * day's route band, as the version stored it, is recorded on the version's price record for the
   * handyman's pay (hos-day-packer-strategy; the captain's Q1, "handyman keeps premium").
   */
  'quote.date_route_chosen': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      quoteId: id,
      versionNo,
      day: z.iso.date().nullable(),
      band: z.enum(['nearby', 'worked', 'new_day', 'new_day_far']).nullable(),
      bandPence: pence,
      /** The evening visit's fee the checkout charged; absent when the booking is not an evening. */
      eveningPence: pence.optional(),
      /** The VAT inside the band: his pay takes the band net of it. Absent on a choice recorded before it was kept. */
      vatPence: pence.optional(),
      /** What a visit alone on the day added to reach the lone-visit floor, inside `bandPence`; absent when nothing was. */
      lonePence: pence.optional(),
    }),
  },
  'quote.line_material_priced': {
    subject: 'quote_line_materials',
    version: 2,
    payload: z.discriminatedUnion('source', [
      z.strictObject({
        source: z.literal('price_list'),
        quoteLineId: id,
        skuId: id,
        quantity: z.number().int().min(1),
        unitCostPence: pence,
        /** The customer supplies it: it is on the line and nothing is charged for it. */
        customerSupplies: z.boolean().optional(),
      }),
      /** An estimate for a part the price list does not hold. Its name stays on the row. */
      z.strictObject({
        source: z.literal('allowance'),
        quoteLineId: id,
        quantity: z.number().int().min(1),
        unitCostPence: pence,
        customerSupplies: z.boolean().optional(),
      }),
      z.strictObject({
        source: z.literal('receipt'),
        quoteLineId: id,
        documentId: id,
        quantity: z.number().int().min(1),
        unitCostPence: pence,
      }),
    ]),
  },
  /**
   * A line's category and sub-categories set again, by the re-file of the moved-over lines. Its
   * price is never touched: only who the line is offered to, and which category's rate a later
   * reprice reads.
   */
  'quote.line_refiled': {
    subject: 'quote_lines',
    version: 1,
    payload: z.strictObject({
      quoteVersionId: id,
      lineKey: z.string().min(1).max(80),
      fromCategory: z.enum(JOB_CATEGORIES),
      category: z.enum(JOB_CATEGORIES),
      subcategories: z.array(z.enum(JOB_SUBCATEGORIES)).max(JOB_SUBCATEGORIES.length),
    }),
  },
  'quote.estimate_adjusted': {
    subject: 'estimate_adjustments',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      quoteVersionId: id,
      lineKey: z.string().min(1).max(80),
      category: z.enum(JOB_CATEGORIES),
      aiMinutes: z.number().int().min(0),
      minutes: z.number().int().min(0),
      stepMinutes: z.number().int().min(1),
      /** What he said is different about the job, when the time is far from the usual one. */
      reason: z.enum(TIME_CHANGE_REASONS).optional(),
    }),
  },
  'exception.raised': {
    subject: 'exceptions',
    version: 1,
    payload: z.strictObject({
      /** The job it is about; absent before there is one, when it is about a conversation instead. */
      jobId: id.optional(),
      conversationId: id.optional(),
      /** A visit is not a job: a card about its payout names the visit. */
      homeVisitId: id.optional(),
      kind: z.enum(EXCEPTION_KINDS),
      escalations: z.array(z.enum(ESCALATIONS)).min(1).optional(),
      reason: z.string().regex(/^[a-z][a-z0-9_]*$/),
      urgency: z.number().int().min(0).max(100),
      assignee: z.enum(EXCEPTION_ASSIGNEES),
    }),
  },
  /** A card closed as refunded carries why the refund was given (`REFUND_REASONS`, PRD 26). */
  'exception.resolved': {
    subject: 'exceptions',
    version: 1,
    payload: z.strictObject({
      resolution: z.enum(EXCEPTION_RESOLUTIONS),
      communicationDecision: z.enum(['confirm_opt_out', 'decline_opt_out']).optional(),
      refundReason: z.enum(REFUND_REASONS).optional(),
    }),
  },
  'exception.refund_requested': {
    subject: 'exceptions',
    version: 1,
    payload: z.strictObject({ attempt: z.string(), refundReason: z.enum(REFUND_REASONS) }),
  },
  /** The provider did not confirm a refund. The card stays open, carrying the reason. */
  'exception.refund_failed': {
    subject: 'exceptions',
    version: 1,
    payload: z.strictObject({ reason: z.string().regex(/^[a-z][a-z0-9_]*$/) }),
  },
  'exception.reassigned': {
    subject: 'exceptions',
    version: 1,
    payload: z.strictObject({
      from: z.enum(EXCEPTION_ASSIGNEES),
      to: z.enum(EXCEPTION_ASSIGNEES),
    }),
  },
  /** What an open exception is about was corrected, such as a receipt he sent again with new figures. */
  'exception.context_changed': {
    subject: 'exceptions',
    version: 1,
    payload: z.strictObject({}),
  },
  /**
   * The customer did not answer Ben's call for the callback they booked: the booking stays open and Ben
   * is rung for it once more at `dueAt` (rule C17). `bridgeId` is the call they missed.
   */
  'exception.follow_up_scheduled': {
    subject: 'exceptions',
    version: 1,
    payload: z.strictObject({ bridgeId: id, dueAt: z.iso.datetime() }),
  },
  /** A quote that lapsed was issued again, at the price the reissue rule gives. */
  'quote.version_reissued': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({
      quoteId: id,
      versionNo,
      totalPence: pence,
      depositPence: pence,
      kind: z.enum(QUOTE_REISSUE_KINDS),
      /** The lapsed version it replaced. */
      reissuedFromVersionId: id,
    }),
  },
  'quote.link_created': { subject: 'quote_links', version: 1, payload: z.strictObject({ quoteId: id }) },
  /** The customer first opened a version of their quote: its price is held until `lockedUntil`. */
  'quote.price_locked': {
    subject: 'quote_price_locks',
    version: 1,
    payload: z.strictObject({ quoteVersionId: id, lockedUntil: z.iso.datetime() }),
  },
  /** One of the two reminders a landlord gets for a tenant's repair price they have not answered. */
  'quote.landlord_reminded': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({ jobId: id, quoteVersionId: id, step: z.enum(LANDLORD_REMINDER_STEPS) }),
  },
  /**
   * A follow-up to a quote link went (`turnId` is the subject): which one, and which words, so the
   * replies and bookings after each can be read. Never the words themselves.
   */
  'quote.followed_up': {
    subject: 'turns',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      quoteVersionId: id,
      anchorTurnId: id,
      step: z.enum(QUOTE_FOLLOW_UP_STEPS),
      line: z.enum(QUOTE_FOLLOW_UP_LINES),
      channel: z.enum(CHANNELS),
      /** Whose words went: the founder's approved ones, or the desk's own, written for this customer. Absent on records made before it was kept, and on a send that a retry recorded. */
      variant: z.enum(['approved', 'desk_written']).optional(),
    }),
  },
  /**
   * Ben is to ring this customer: they opened a quote over the ring line and hesitated (packages/quoting
   * `raiseRingItems`). One per quote version. It holds nothing: the desk carries on with the customer.
   */
  'quote.ring_due': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ jobId: id, quoteVersionId: id }),
  },
  /** The ring item is done with: Ben rang, said there is no need, or the day it fell due ended unrung. */
  'quote.ring_closed': {
    subject: 'quote_versions',
    version: 1,
    payload: z.strictObject({ jobId: id, quoteVersionId: id, outcome: z.enum(QUOTE_RING_OUTCOMES) }),
  },
  /**
   * A team day's second part was placed in a partner's diary (`job_parts`): the lead holds the job's
   * booking, the partner takes the lines the lead has no yes for, on the lead's day. Placing the same
   * part again (a new hold of the job) moves the one row and records one more event.
   */
  'job.part_placed': {
    subject: 'job_parts',
    version: 1,
    payload: z.strictObject({
      leadPartyId: id,
      partnerPartyId: id,
      day,
      slot: z.enum(DIARY_SLOTS),
      minutes: z.number().int().min(1),
      lines: z.number().int().min(1),
    }),
  },
  'booking.held': {
    subject: 'bookings',
    version: 1,
    payload: z.strictObject({
      contractorPartyId: id,
      day,
      slot: z.enum(DIARY_SLOTS),
      days: z.number().int().min(1),
      holdExpiresAt: z.iso.datetime(),
      /** The customer asked to start inside the cancellation period; the words are on the booking. */
      earlyStartRequested: z.literal(true).optional(),
    }),
  },
  'booking.confirmed': {
    subject: 'bookings',
    version: 1,
    payload: z.strictObject({
      contractorPartyId: id,
      day,
      slot: z.enum(DIARY_SLOTS),
      days: z.number().int().min(1),
    }),
  },
  /** The booked place moved, or the work on it grew, because extra work was accepted. */
  'booking.moved': {
    subject: 'bookings',
    version: 1,
    payload: z.strictObject({
      day,
      slot: z.enum(DIARY_SLOTS),
      days: z.number().int().min(1),
      minutes: z.number().int().min(1),
    }),
  },
  /** The same yes, recorded on the booking. */
  'booking.early_start_requested': {
    subject: 'bookings',
    version: 1,
    payload: z.strictObject({
      requestVersion: z.number().int().positive(),
      how: z.enum(EARLY_START_HOWS),
    }),
  },
  'booking.released': {
    subject: 'bookings',
    version: 1,
    payload: z.strictObject({ reason: z.enum(BOOKING_RELEASE_REASONS) }),
  },
  /**
   * The desk asked to move a booked job: to another handyman on the same day, or to another day.
   * `contractorPartyId` is the handyman who held it when it was asked. Nothing about the booking's
   * day, price or deposit changes with this event.
   */
  'booking.move_requested': {
    subject: 'bookings',
    version: 1,
    payload: z.strictObject({
      kind: z.enum(BOOKING_MOVE_KINDS),
      reason: z.enum(BOOKING_MOVE_REASONS),
      contractorPartyId: id,
    }),
  },
  /** The booked place passed to another handyman: the same day, the same part of it. */
  'booking.handyman_changed': {
    subject: 'bookings',
    version: 1,
    payload: z.strictObject({
      fromContractorPartyId: id,
      toContractorPartyId: id,
      day,
      slot: z.enum(DIARY_SLOTS),
    }),
  },
  /** A move the desk asked for is finished. The business moved it, so the fee is nothing. */
  'booking.move_closed': {
    subject: 'bookings',
    version: 1,
    payload: z.strictObject({
      kind: z.enum(BOOKING_MOVE_KINDS),
      outcome: z.enum(BOOKING_MOVE_OUTCOMES),
      feePence: z.literal(0),
    }),
  },
  /** He sent his words: the new job, its site note and Ben's card were made together. */
  'site_quote.briefed': {
    subject: 'site_quotes',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  /** The handyman described extra work on site: Handy is asked to price it. */
  'extra.work_found': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  /** Handy priced the work described: the handyman's to send, or held for the operator. */
  'extra.work_priced': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      quoteVersionId: id,
      standing: z.enum(['checking', 'held']),
    }),
  },
  /** Handy read the handyman's video: what is said on it and shown is kept with the find. */
  'extra.video_read': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  /** Handy asked the handyman about the work before pricing it. */
  'extra.work_questions_asked': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({ jobId: id, questions: z.number().int().min(1) }),
  },
  /** He answered, and it is priced with his answers. */
  'extra.work_questions_answered': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({ jobId: id }),
  },
  /** The handyman said Handy's reading was not right, and gave it again: it is priced again. */
  'extra.work_corrected': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({ jobId: id, round: z.number().int().min(1) }),
  },
  /** The operator was asked to price it. */
  'extra.work_sent_to_operator': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({ jobId: id, reason: z.enum(FOUND_WORK_BEN_REASONS) }),
  },
  /** Extra work offered to the customer. `standing` is proposed for them, or held for the operator. */
  'extra.work_proposed': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({
      jobId: id,
      quoteVersionId: id,
      standing: z.enum(['proposed', 'held']),
    }),
  },
  'extra.work_accepted': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({
      quoteVersionId: id,
      /** Absent when it only takes agreed work off. */
      taskId: id.optional(),
      /** Set when only the extra work was given a later visit. */
      visit: z.strictObject({ day, slot: z.enum(DIARY_SLOTS), minutes: z.number().int().min(1) }).optional(),
    }),
  },
  /** A later extra-work visit took more work, or less, on the days it has. */
  'extra.visit_resized': {
    subject: 'extra_work',
    version: 1,
    payload: z.strictObject({ jobId: id, slot: z.enum(DIARY_SLOTS), minutes: z.number().int().min(1) }),
  },
  'extra.work_declined': {
    subject: 'extra_work',
    version: 1,
    /** Absent when the operator declined it before it was priced. */
    payload: z.strictObject({ quoteVersionId: id.optional() }),
  },
  /** Closed without the customer's answer: its quote version was replaced, or the job was finished. */
  'extra.work_withdrawn': {
    subject: 'extra_work',
    version: 1,
    /** Absent when it was closed before it was priced. */
    payload: z.strictObject({ quoteVersionId: id.optional() }),
  },
  'checkout.opened': {
    subject: 'checkouts',
    version: 1,
    payload: z.strictObject({
      quoteVersionId: id,
      /** Null for an instant booking at Handy's price: its day is held for the job's claim, and has no booking to name yet. */
      bookingId: id.nullable(),
      paymentOption: z.enum(PAYMENT_OPTIONS),
      amountPence: Pence.min(1),
    }),
  },
  'checkout.payment_requested': {
    subject: 'checkouts',
    version: 1,
    payload: z.strictObject({ provider: z.string().min(1) }),
  },
  'checkout.closed': {
    subject: 'checkouts',
    version: 1,
    payload: z.strictObject({ status: z.enum(CHECKOUT_STATUSES) }),
  },
  'checkout.paid': {
    subject: 'checkouts',
    version: 1,
    payload: z.strictObject({ invoiceId: id, paymentId: id }),
  },
  /** A move into an evening ended the paid two-hour window: the visit is now told as the part of the day. */
  'checkout.window_settled': {
    subject: 'checkouts',
    version: 1,
    payload: z.strictObject({ jobId: id, windowPence: Pence }),
  },
  /** Money arrived for a checkout that no longer stood: held on the ledger, unallocated, for a person to decide. */
  'checkout.payment_unallocated': {
    subject: 'checkouts',
    version: 1,
    payload: z.strictObject({ ledgerEntryId: id, amountPence: Pence.min(1) }),
  },
  /**
   * A drive time we computed and kept. The keys are a postcode sector or a coarse coordinate cell,
   * never a full postcode or a door, and the payload carries no address.
   */
  'travel.recorded': {
    subject: 'travel_times',
    version: 1,
    payload: z.strictObject({
      fromKey: z.string().min(1).max(32),
      toKey: z.string().min(1).max(32),
      minutes: z
        .number()
        .int()
        .min(0)
        .max(24 * 60),
      source: z.enum(TRAVEL_TIME_SOURCES),
    }),
  },
  /**
   * Erasure and retention (@handy-os/compliance). A row's personal content was removed in place: the
   * row stays so nothing that points at it breaks, the stored file is deleted, and these events say
   * that it happened and why. Ids and state only.
   */
  'erasure.requested': {
    subject: 'erasure_requests',
    version: 1,
    payload: z.strictObject({ partyId: id, verifiedBy: z.enum(ERASURE_VERIFICATIONS) }),
  },
  'erasure.completed': {
    subject: 'erasure_requests',
    version: 1,
    payload: z.strictObject({
      /** How many rows of each kind were redacted, and how many kept for a legal obligation. */
      redacted: z.record(z.string().regex(/^[a-z_]+$/), z.number().int().min(0)),
      kept: z.record(z.string().regex(/^[a-z_]+$/), z.number().int().min(0)),
    }),
  },
  'party.erased': { subject: 'parties', version: 1, payload: redaction },
  'party.identifier_erased': { subject: 'party_identifiers', version: 1, payload: redaction },
  'job.redacted': { subject: 'jobs', version: 1, payload: redaction },
  /** The words of the job's title went under erasure; the objective and what points at it stay. */
  'objective.redacted': { subject: 'objectives', version: 1, payload: redaction },
  /** The words a handyman typed for a quote made on site went under erasure. */
  'site_quote.redacted': { subject: 'site_quotes', version: 1, payload: redaction },
  /** The customer's reason and the access notes went from a completion; its verdict and the work record stay. */
  'job.completion_redacted': { subject: 'job_completions', version: 1, payload: redaction },
  /** A quote version's prose went under erasure; every amount, line and status stays. */
  'quote.version_redacted': { subject: 'quote_versions', version: 1, payload: redaction },
  'property.redacted': { subject: 'properties', version: 1, payload: redaction },
  /** The name a tenant was added under was removed under erasure. */
  'tenancy.redacted': { subject: 'tenancies', version: 1, payload: redaction },
  /** The words of a home's file (where things are, and what is in it) were removed under erasure. */
  'home_place.redacted': { subject: 'home_places', version: 1, payload: redaction },
  'home_item.redacted': { subject: 'home_items', version: 1, payload: redaction },
  'landlord_note.redacted': { subject: 'landlord_notes', version: 1, payload: redaction },
  'note.redacted': { subject: 'notes', version: 1, payload: redaction },
  /** The handyman's words about a room or check were removed under erasure. */
  'home_visit_check.redacted': { subject: 'home_visit_checks', version: 1, payload: redaction },
  /** A tenant's words on a home's issue or wish were removed under erasure. */
  'home_issue.redacted': { subject: 'home_issues', version: 1, payload: redaction },
  'turn.redacted': { subject: 'turns', version: 1, payload: redaction },
  /** A kept message's sender, words and attachments were removed: it was taken in, aged out or erased. */
  'inbound_receipt.redacted': { subject: 'inbound_receipts', version: 1, payload: redaction },
  /** A kept staff email's sender, subject, words and attachments were removed under erasure or retention. */
  'email_log.redacted': { subject: 'email_log', version: 1, payload: redaction },
  'casefile.redacted': { subject: 'case_files', version: 1, payload: redaction },
  'document.erased': { subject: 'documents', version: 1, payload: redaction },
  'bridge.redacted': { subject: 'bridge_calls', version: 1, payload: redaction },
  /** The note Ben wrote closing a card about the person was removed under erasure. */
  'exception.redacted': { subject: 'exceptions', version: 1, payload: redaction },
  /** A decision's rationale was removed under erasure; the decision and its event stay. */
  'agent.rationale_redacted': { subject: 'decision_rationales', version: 1, payload: redaction },
} as const satisfies Record<string, EventDefinition>;

export type EventType = keyof typeof EVENT_REGISTRY;
export const EVENT_TYPES = Object.keys(EVENT_REGISTRY) as EventType[];
export type EventPayload<T extends EventType> = z.infer<(typeof EVENT_REGISTRY)[T]['payload']>;

export const isEventType = (value: unknown): value is EventType =>
  typeof value === 'string' && Object.hasOwn(EVENT_REGISTRY, value);

/** One state change, as a command hands it to the event path. */
export interface NewEvent<T extends EventType = EventType> {
  type: T;
  actor: Actor;
  /** The id of the row the event is about, in the table the event type names. */
  subjectId: string;
  payload: EventPayload<T>;
  /**
   * What makes this change this change and no other, unique within the business. A command that is
   * retried with the same key is refused rather than recorded twice.
   */
  idempotencyKey: string;
  /** When it happened, if that is not now (an import, a webhook that arrived late). */
  occurredAt?: Date;
  jobId?: string;
  partyId?: string;
  channel?: (typeof CHANNELS)[number];
  /** The agent run that caused it, when one did. */
  runId?: string;
}
