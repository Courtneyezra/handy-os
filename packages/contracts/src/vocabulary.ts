/**
 * The closed vocabularies of the core model. Each is a tuple so it serves three readers at once: a
 * TypeScript union, a zod enum, and the CHECK constraint the database carries for the column
 * (packages/db builds its constraints from these, so the three cannot disagree).
 */

export const PARTY_KINDS = ['person', 'org'] as const;
export type PartyKind = (typeof PARTY_KINDS)[number];

/** Why a name cannot be put on a job's quote and invoice. */
export const PAYER_NAME_REFUSALS = ['not_a_name', 'tenant_repair', 'invoiced'] as const;
export type PayerNameRefusal = (typeof PAYER_NAME_REFUSALS)[number];

/** Where a party was first recorded from. */
export const PARTY_SOURCES = [
  'web_form',
  'call',
  'whatsapp',
  'sms',
  'email',
  'import',
  'staff',
  'seed',
] as const;
export type PartySource = (typeof PARTY_SOURCES)[number];

export const IDENTIFIER_KINDS = ['phone_e164', 'email', 'whatsapp_id', 'google_sub'] as const;
export type IdentifierKind = (typeof IDENTIFIER_KINDS)[number];

/**
 * The hosted services that can prove who is signing in. The provider says who; what that person is
 * here, and what they may do, is this system's own record (a login identity and role assignments).
 */
export const LOGIN_PROVIDERS = ['clerk'] as const;
export type LoginProvider = (typeof LOGIN_PROVIDERS)[number];

/** The channels a turn can arrive or leave on. */
export const CHANNELS = ['whatsapp', 'sms', 'email', 'form', 'call'] as const;
export type Channel = (typeof CHANNELS)[number];

/** A person's role inside an organisation party. */
export const MEMBERSHIP_ROLES = ['owner', 'staff', 'tenant', 'landlord_agent'] as const;
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number];

/** A landlord lets their own homes; a manager looks after homes for one or several owners. */
export const LANDLORD_KINDS = ['landlord', 'manager'] as const;
export type LandlordKind = (typeof LANDLORD_KINDS)[number];

export const OBJECTIVE_STATUSES = ['open', 'in_progress', 'done', 'cancelled'] as const;
export type ObjectiveStatus = (typeof OBJECTIVE_STATUSES)[number];

/** A job's stage is a summary of the living case, never a gate (plan section 3.9). */
export const JOB_STAGES = [
  'enquiry',
  'scoping',
  'chat_scoping',
  'quoted',
  'accepted',
  'scheduled',
  'in_progress',
  'verifying',
  'done',
  'closed',
  'cancelled',
  'not_serviceable',
] as const;
export type JobStage = (typeof JOB_STAGES)[number];

/** The stages before the customer accepts: a job at one of them can be quoted, or quoted again. */
export const STAGES_BEFORE_ACCEPTANCE: readonly JobStage[] = ['enquiry', 'scoping', 'chat_scoping', 'quoted'];

/**
 * Why a quote cannot be started for the person typed: their number or postcode does not read as one,
 * none of a past customer's jobs holds a postcode, the number is one of the team's, or staging does
 * not list it.
 */
export const DESK_START_QUOTE_REFUSALS = [
  'phone_invalid',
  'postcode_invalid',
  'postcode_needed',
  'not_a_customer',
  'not_allowed_in_staging',
] as const;
export type DeskStartQuoteRefusal = (typeof DESK_START_QUOTE_REFUSALS)[number];

export const JOB_COMPLEXITIES = ['solo_light', 'solo_materials', 'multi_loose', 'multi_managed'] as const;
export type JobComplexity = (typeof JOB_COMPLEXITIES)[number];

export const TASK_STATUSES = ['pending', 'blocked', 'in_progress', 'done', 'verified', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/**
 * The handyman's taps once a job is booked, in the only order they happen: he sets off, he arrives,
 * the work is signed off. Completion is the last and is refused until the completion gate passes.
 */
export const PROGRESS_STEPS = ['on_my_way', 'arrived', 'complete'] as const;
export type ProgressStep = (typeof PROGRESS_STEPS)[number];

/**
 * Extra work found on site, or a change to work already agreed. `pricing` waits for Handy's price of
 * what the handyman showed; `asking` waits for him to answer Handy's questions about it;
 * `checking` is priced and waits for him to send it; `held` waits for the operator, who prices or
 * decides it; `proposed` waits for the customer, who accepts or declines it before that work is done.
 * `withdrawn` was closed without their answer: a later version replaced it, or the job was finished.
 */
export const EXTRA_WORK_STATUSES = [
  'pricing',
  'asking',
  'checking',
  'proposed',
  'held',
  'accepted',
  'declined',
  'withdrawn',
] as const;
export type ExtraWorkStatus = (typeof EXTRA_WORK_STATUSES)[number];

/** The statuses of extra work nobody has answered yet: a job has at most one such. */
export const OPEN_EXTRA_WORK_STATUSES = ['pricing', 'asking', 'checking', 'proposed', 'held'] as const;

/**
 * Why extra work the handyman described is Ben's to price. `no_price`: Handy had none in time.
 * `checks`: a check every quote gets holds it. `margin`: it does not cover its costs. `corrected`:
 * the handyman said twice that Handy's reading was not right. `gas` and `asbestos`: it names them, and
 * Handy never prices either. Only `no_price` leaves Handy's later price the handyman's to send.
 */
export const FOUND_WORK_BEN_REASONS = [
  'no_price',
  'checks',
  'margin',
  'corrected',
  'gas',
  'asbestos',
] as const;
export type FoundWorkBenReason = (typeof FOUND_WORK_BEN_REASONS)[number];

/**
 * A quote a handyman makes from site for a customer he is with (HandyCam's New quote): a separate job
 * with its own first quote. `filming` waits for his recording; `pricing` for Handy; `priced` is approved and
 * its link not yet gone; `sent` is with the customer; `with_ben` is Ben's and nothing has been sent.
 */
export const SITE_QUOTE_STATUSES = ['filming', 'pricing', 'priced', 'sent', 'with_ben'] as const;
export type SiteQuoteStatus = (typeof SITE_QUOTE_STATUSES)[number];

/**
 * Why a quote made on site is Ben's with no quote sent: Handy never prices `gas` work or `asbestos`;
 * it is `tree_work` (K9); the draft still has a `clarify` question (Q3); or the price is `outside` the
 * pricing limits or a tenant's home the landlord would not pay for (Q3), which the price writer holds.
 */
export const SITE_QUOTE_BEN_REASONS = ['gas', 'asbestos', 'tree_work', 'clarify', 'outside'] as const;
export type SiteQuoteBenReason = (typeof SITE_QUOTE_BEN_REASONS)[number];

/**
 * Who is offered a job he quoted on site once it is paid: `first_offer`, the quoting handyman first for
 * `SITE_QUOTE_FIRST_OFFER_MINUTES`, then posted as usual; `as_usual`, posted like any paid job.
 */
export const SITE_QUOTE_OWNERS = ['first_offer', 'as_usual'] as const;
export type SiteQuoteOwner = (typeof SITE_QUOTE_OWNERS)[number];
export const SITE_QUOTE_FIRST_OFFER_MINUTES = 30;

/** The days ahead, with today, whose jobs' customers New quote lists. */
export const SITE_QUOTE_CUSTOMER_DAYS = 7;

/** How long Handy has to price extra work before the operator is asked to. */
export const FOUND_WORK_PRICE_WAIT_MS = 2 * 60_000;

/** The most photos one description of extra work carries. */
export const FOUND_WORK_MAX_PHOTOS = 6;

/** The most questions Handy asks the handyman about extra work, in its one round of asking. */
export const FOUND_WORK_MAX_QUESTIONS = 3;

/** The largest video of extra work taken, as a phone records it. */
export const FOUND_WORK_VIDEO_MAX_BYTES = 100 * 1024 * 1024;

/** The longest video of extra work: recording stops here, and Handy reads no further. */
export const FOUND_WORK_VIDEO_MAX_SECONDS = 180;

/** The longest voice note of extra work: it stops itself there, as a video does. */
export const FOUND_WORK_VOICE_MAX_SECONDS = 180;

/** The largest voice note of extra work. Three minutes of speech is about 2 MB; this leaves room for a phone's wav. */
export const FOUND_WORK_VOICE_MAX_BYTES = 30 * 1024 * 1024;

/** What a find does to the job: adds a line, redoes an agreed one, or takes an agreed one off. */
export const FOUND_WORK_CHANGES = ['added', 'changed', 'removed'] as const;
export type FoundWorkChangeKind = (typeof FOUND_WORK_CHANGES)[number];

/**
 * The customer's word on finished work. `not_happy` still completes the job; the reason stays on the
 * completion row, never on the event record.
 */
export const SIGN_OFF_VERDICTS = ['happy', 'not_happy'] as const;
export type SignOffVerdict = (typeof SIGN_OFF_VERDICTS)[number];

/** Who or what can carry out a task. */
export const TASK_CAPABILITIES = ['ai_agent', 'human', 'software'] as const;
export type TaskCapability = (typeof TASK_CAPABILITIES)[number];

/**
 * How an offer ended. `lapsed` is an offer that was never sent: the job was held for a handyman who
 * had opened no working days, and the hold ended (its time ran out, the days he opened did not fit,
 * or the desk moved the job on). It is never an answer of his and never counts against him.
 */
export const OFFER_RESPONSES = ['accepted', 'declined', 'timed_out', 'lapsed'] as const;
export type OfferResponse = (typeof OFFER_RESPONSES)[number];

/**
 * Why he declined, when he chooses to say. Optional, and never read by matching: declining costs
 * nothing. It is kept on the decline's event so Ben can see a radius or a skill that no longer fits.
 */
export const OFFER_DECLINE_REASONS = ['too_far', 'busy', 'not_my_trade', 'pay_too_low'] as const;
export type OfferDeclineReason = (typeof OFFER_DECLINE_REASONS)[number];

export const ASSIGNMENT_ROLES = ['lead', 'specialist'] as const;
export type AssignmentRole = (typeof ASSIGNMENT_ROLES)[number];

/**
 * Why an agreed pay row was written: `assigned` when the job became his, `quote_revised` when the
 * customer approved a new version while he held it, `backfilled` for a lead who held the job before
 * the record existed.
 */
export const AGREED_PAY_BASES = ['assigned', 'quote_revised', 'backfilled'] as const;
export type AgreedPayBasis = (typeof AGREED_PAY_BASES)[number];

/** Which of a quote version's own pay rules worked the figure out: his hourly card, the pay tiers, or his share of the labour. */
export const PAY_RULES = ['rate_card', 'tiers', 'share'] as const;
export type PayRule = (typeof PAY_RULES)[number];

/**
 * Why a job went to the operator rather than to a handyman. `no_match`: nobody fitted on skills, area
 * and availability. `chain_exhausted`: everyone who fitted was offered it and declined or did not answer.
 * `expiries_exhausted`: offers ran out of time unanswered as many times as the business allows (three
 * by default, PRD requirement 15), whoever else might still fit.
 */
export const ESCALATION_REASONS = ['no_match', 'chain_exhausted', 'expiries_exhausted'] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];

/**
 * A masked session (TECHNICAL-DECISIONS 10): one job's customer and handyman, on the handyman's own
 * masked number, open while they may reach each other through it, closed after (PRD requirement 18).
 */
export const MASKED_SESSION_STATES = ['open', 'closed'] as const;
export type MaskedSessionState = (typeof MASKED_SESSION_STATES)[number];
/**
 * Why a masked session closed: the handyman let the job go, the job ended and its grace ran out, it
 * was replaced (another handyman, or his number changed), or Ben took his number away.
 */
export const MASKED_SESSION_CLOSE_REASONS = ['released', 'expired', 'replaced', 'number_withdrawn'] as const;
export type MaskedSessionCloseReason = (typeof MASKED_SESSION_CLOSE_REASONS)[number];

export const CONSENT_KINDS = ['opt_out', 'consent'] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

export const CONSENT_SCOPES = ['marketing', 'all', 'call'] as const;
export type ConsentScope = (typeof CONSENT_SCOPES)[number];

/**
 * Why a person lifted an all-contact stop (ruling 131): the customer sent it by mistake, the desk
 * read a stop into words that were not one, or the customer asked to hear from the business again.
 * A closed word, so the event that records it carries no words a person wrote.
 */
export const STOP_LIFT_REASONS = ['sent_in_error', 'misread', 'customer_asked_to_resume'] as const;
export type StopLiftReason = (typeof STOP_LIFT_REASONS)[number];

/** Where a kept staff email came from: its webhook, or the first-run import of what the provider stored. */
export const EMAIL_LOG_SOURCES = ['webhook', 'import'] as const;
export type EmailLogSource = (typeof EMAIL_LOG_SOURCES)[number];

export const DOCUMENT_KINDS = [
  'customer_photo',
  'customer_video',
  'before',
  'after',
  'signature',
  'invoice_pdf',
  'certificate',
  'quote_pdf',
  'call_recording',
  'voice_note_transcript',
  /** A photo of a receipt for a material that is not on the price list. */
  'receipt',
  /**
   * A photo of a shelf price or a web page for a material not on the price list, taken at quote time
   * before it is bought: the price he keys is the one it shows, Ben checks it, and the receipt is owed
   * after purchase.
   */
  'price_photo',
  /** A handyman's photo of extra work he found on a job, sent with his video of it. */
  'extra_work_photo',
  /** His video showing and saying what extra work is needed, or how agreed work changes. */
  'extra_work_video',
  /** His voice note, in place of a video, saying what extra work is needed. Never played to a customer. */
  'extra_work_voice',
  /**
   * A handyman's own photo, the face the customer's quote page shows for him once he holds the job.
   * Ben uploads it; it belongs to the handyman's party, not to a job.
   */
  'profile_photo',
  /**
   * An example of the kind of work the business does, for the quote page's gallery: a photo or a
   * short video the business curates. Not of a job and not of a person; never a handyman's upload.
   */
  'work_example',
  /**
   * A photo of one of the business's team for the price card's face strip. The business uploads it;
   * it belongs to no job and no party, so a customer's erasure never reaches it. Taking the person
   * off the team takes it off the page, and the file stays in the store.
   */
  'team_photo',
  /** A photo the handyman took on a home visit: of a room or check, or before or after a small fix. */
  'visit_photo',
  /** A photo of an item in a let home's inventory, filed by the landlord or Ben; it goes with the landlord's files. */
  'home_item_photo',
  /** A file attached to mail a staff address received; it belongs to that email's log row. */
  'email_attachment',
  /** A photo of one side of a handyman's Gas Safe card, sent by him. It belongs to his party. */
  'gas_safe_card',
  /**
   * A handyman's narrated clip of one room of a let home on a visit. It shows rooms, not people, and
   * is kept for its own period (`visit_video` in @handy-os/compliance's retention policy).
   */
  'visit_video',
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/**
 * The kinds of gas work a Gas Safe card lists, natural gas only. A closed list: Ben records the end
 * date of each one the card shows.
 */
export const GAS_WORK_KINDS = [
  'boiler',
  'cooker',
  'range_cooker',
  'fire_or_space_heater',
  'water_heater',
  'warm_air',
  'tumble_dryer',
  'meters',
  'pipework',
] as const;
export type GasWorkKind = (typeof GAS_WORK_KINDS)[number];

/**
 * A handyman's Gas Safe card: `sent` until Ben looks, then `checked` or `refused`. `lapsed` is a
 * checked card that ran out, or that Ben ended early.
 */
export const GAS_CARD_STATUSES = ['sent', 'checked', 'refused', 'lapsed'] as const;
export type GasCardStatus = (typeof GAS_CARD_STATUSES)[number];

/** The accreditation a checked Gas Safe card gives. Nothing else may give it. */
export const GAS_SAFE_ACCREDITATION = 'gas_safe';

/** `planned`: it waits for a day. `booked`: it has a day in a handyman's diary. `done`: he finished it. */
export const HOME_VISIT_STATUSES = ['planned', 'booked', 'done'] as const;
export type HomeVisitStatus = (typeof HOME_VISIT_STATUSES)[number];

/**
 * A night make-safe visit: `offered` while the on-call chain is being asked, `with_ben` once every
 * handyman on it has passed or Ben alone is left, then `accepted`, `reached` and `safe` as the
 * handyman who took it gets there and makes the emergency safe. `off`: nobody took it, or the card
 * was declined, and the repair's own booking runs as it always did.
 */
export const NIGHT_VISIT_STATUSES = ['offered', 'with_ben', 'accepted', 'reached', 'safe', 'off'] as const;
export type NightVisitStatus = (typeof NIGHT_VISIT_STATUSES)[number];

/** The half day a home visit is booked in. */
export const HOME_VISIT_SLOTS = ['am', 'pm'] as const;
export type HomeVisitSlot = (typeof HOME_VISIT_SLOTS)[number];

/** What a line of a visit's checklist is about. */
export const HOME_CHECK_KINDS = ['room', 'smoke_alarm', 'co_alarm', 'damp'] as const;
export type HomeCheckKind = (typeof HOME_CHECK_KINDS)[number];

/** `not_here`: the home has no such room or alarm, which the handyman says rather than leaving it blank. */
export const HOME_CHECK_STATES = ['good', 'fixed', 'needs_work', 'not_here'] as const;
export type HomeCheckState = (typeof HOME_CHECK_STATES)[number];

/**
 * What a home keeps of what its tenants report that is not a repair yet. A `sorted` issue was put
 * right by the tenant with a safe fix and needed no call-out; `reopened` is one whose fix did not
 * hold, now a repair. A `wish` is a request that is not urgent: it waits `wished`, rides a home
 * visit's hour (`next_visit`, then `done`), or is priced as a repair (`priced`).
 */
export const HOME_ISSUE_KINDS = ['sorted', 'wish'] as const;
export type HomeIssueKind = (typeof HOME_ISSUE_KINDS)[number];
export const HOME_ISSUE_STATUSES = [
  'sorted',
  'reopened',
  'wished',
  'next_visit',
  'done',
  'priced',
  'dismissed',
] as const;
export type HomeIssueStatus = (typeof HOME_ISSUE_STATUSES)[number];
/** The longest title an issue keeps. */
export const HOME_ISSUE_TITLE_MAX = 120;
/** The longest clip of a room a visit takes, and the most bytes it may be: the phone's recording rate fits the one in the other. */
export const HOME_VISIT_VIDEO_MAX_SECONDS = 60;
export const HOME_VISIT_VIDEO_MAX_BYTES = 20 * 1024 * 1024;
export const HOME_VISIT_VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'] as const;

/** How well a tenant looked after the home over a visit: 1 is poor, 5 is excellent. Seen by the landlord only. */
export const UPKEEP_SCORES = [1, 2, 3, 4, 5] as const;

/** A paper kept for a let home, each with the date it runs out. `licence` is a council licence. */
export const HOME_PAPER_KINDS = ['gas_safety', 'electrical', 'energy', 'licence'] as const;
export type HomePaperKind = (typeof HOME_PAPER_KINDS)[number];

/** The messages a landlord gets about a paper on the plan (words in ./api-landlord-page). */
export const HOME_PAPER_NOTICES = ['expiring', 'filed', 'update_due'] as const;
export type HomePaperNotice = (typeof HOME_PAPER_NOTICES)[number];

/**
 * Where the things a handyman or a tenant needs in a hurry are in a let home. The alarms are two
 * places because a smoke alarm and a carbon monoxide alarm are rarely together.
 */
export const HOME_PLACE_KINDS = [
  'stopcock',
  'gas_meter',
  'gas_shutoff',
  'electricity_meter',
  'fuse_box',
  'boiler',
  'water_heater',
  'smoke_alarms',
  'co_alarms',
] as const;
export type HomePlaceKind = (typeof HOME_PLACE_KINDS)[number];

/** `stored`: the durable file store holds it. `local_only`: it does not yet, and the row says so. */
export const DOCUMENT_DURABILITIES = ['stored', 'local_only'] as const;
export type DocumentDurability = (typeof DOCUMENT_DURABILITIES)[number];

/**
 * How long a record is kept. The periods behind each class are configuration in @handy-os/compliance
 * (`retention-policy.ts`), with conservative defaults until the record of processing fixes them.
 */
export const RETENTION_CLASSES = [
  'financial_record',
  'job_record',
  'conversation',
  'call_recording',
  'transient',
] as const;
export type RetentionClass = (typeof RETENTION_CLASSES)[number];

/**
 * Why a row's personal content was removed. `erasure`: the person asked (a verified erasure request).
 * `retention`: its retention period ran out. Either way the row stays, so nothing that points at it
 * breaks, and the event record is untouched.
 */
export const REDACTION_REASONS = ['erasure', 'retention'] as const;
export type RedactionReason = (typeof REDACTION_REASONS)[number];

/**
 * How the person asking for erasure was shown to be the person whose data it is. A code, never the
 * evidence itself. `same_number`: the request came from the number on record; `call_back`: Ben rang
 * the number on record and they confirmed; `written`: a signed or emailed request matched to the
 * address on record.
 */
export const ERASURE_VERIFICATIONS = ['same_number', 'call_back', 'written'] as const;
export type ErasureVerification = (typeof ERASURE_VERIFICATIONS)[number];

/** The automatic desk, the assigned handyman, or Ben's explicit takeover. */
export const CONVERSATION_CONTROLS = ['desk', 'handyman', 'human'] as const;
export type ConversationControl = (typeof CONVERSATION_CONTROLS)[number];

export const TURN_DIRECTIONS = ['inbound', 'outbound'] as const;
export type TurnDirection = (typeof TURN_DIRECTIONS)[number];

/** What the desk's intake did with an inbound turn when its queue row settled (apps/worker desk-intake.ts). */
export const INTAKE_OUTCOMES = ['handled', 'routed', 'held_for_job', 'skipped', 'failed'] as const;
export type IntakeOutcomeKind = (typeof INTAKE_OUTCOMES)[number];
/**
 * Why, in one word: a skip's reason, or what the desk decided for a turn it read (`send`, `none`,
 * `hold`). `exhausted` is a turn the queue gave up on.
 */
export const INTAKE_REASONS = [
  'not_an_inbound_turn',
  'no_party',
  'not_a_customer',
  'call',
  'already_handled',
  'prefiltered',
  /** The desk read it as someone selling and tagged the sender. */
  'spam_tagged',
  'router_unattached',
  'masked_relay',
  /** A handyman's Yes to the weekly question about his working days. */
  'week_confirmed',
  /** Historical: an SMS or email held for Ben with a holding reply, before the founder's decision of 18 Nov 2026. */
  'not_conversational',
  'communication_held',
  /** The router asked the one fixed guarantee question on a finished job and sent nothing else. */
  'claim_asked',
  /** The guarantee question was held or refused by the gate, so no answer is waited for. */
  'claim_unsent',
  /** The guarantee question's delivery had not settled when intake finished. */
  'claim_unsettled',
  'acknowledgement',
  'greeting',
  'send',
  'none',
  'hold',
  'exhausted',
] as const;
export type IntakeReason = (typeof INTAKE_REASONS)[number];

/**
 * Where a turn has got to. An inbound turn is `received` and stays so. An outbound turn is written
 * `pending` by the outbound gate before any provider is asked, then `sent` when one accepts it,
 * `delivered` when the provider says it arrived, `failed` on confirmed rejection/non-delivery,
 * or `unknown` when acceptance cannot be established. Unknown never permits automatic replay.
 */
export const TURN_STATUSES = ['received', 'pending', 'sent', 'delivered', 'failed', 'unknown'] as const;
export type TurnStatus = (typeof TURN_STATUSES)[number];

/** The channels the business holds an address of its own on: a number or a mailbox it sends from and is reached at. */
export const SENDER_CHANNELS = ['whatsapp', 'sms', 'call', 'email'] as const;
export type SenderChannel = (typeof SENDER_CHANNELS)[number];

/** The channels the outbound gate can put words on. A form has no reply path and a call is not a message. */
export const MESSAGE_CHANNELS = ['whatsapp', 'sms', 'email'] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

/** The channels whose messages are kept to be taken in again when intake fails. */
export const INBOUND_RECEIPT_CHANNELS = ['whatsapp', 'sms'] as const satisfies readonly MessageChannel[];
export type InboundReceiptChannel = (typeof INBOUND_RECEIPT_CHANNELS)[number];

/**
 * A kept message: `pending` while the queue retries it, `recorded` once it is a turn, `refused` when
 * intake would not take it, `failed` when every try failed and Ben has its card.
 */
export const INBOUND_RECEIPT_STATUSES = ['pending', 'recorded', 'refused', 'failed'] as const;
export type InboundReceiptStatus = (typeof INBOUND_RECEIPT_STATUSES)[number];

/**
 * Why a message is sent. `marketing` is anything the business
 * chose to start; `service_reply` is an answer to the person's own enquiry or a message their job
 * needs. Identity's optOutCovers combines this purpose with sender policy to decide what an opt-out
 * bars (rulings 196, 213, 214).
 */
export const OUTBOUND_PURPOSES = ['marketing', 'service_reply'] as const;
export type OutboundPurpose = (typeof OUTBOUND_PURPOSES)[number];

/** Why the outbound gate refused a send before any provider was asked. */
export const SEND_REFUSALS = [
  'superseded',
  'not_registered',
  'not_permitted',
  'no_run_id',
  'switched_off',
  'person_in_control',
  'opted_out',
  /** Marketing to a person who has not given marketing consent, while the business requires it. */
  'no_marketing_consent',
  'window_shut',
  'no_address',
  'no_sender_identity',
  'empty',
  /** The words carry another person's own number or email address (PRD non-negotiable 6). */
  'personal_contact',
] as const;
export type SendRefusal = (typeof SEND_REFUSALS)[number];

/** Why a WhatsApp send did not go as WhatsApp. */
export const WHATSAPP_FAILURES = [
  'uk_landline',
  'not_on_whatsapp',
  'sender_misconfigured',
  'window_shut',
  'provider_error',
] as const;
export type WhatsAppFailure = (typeof WHATSAPP_FAILURES)[number];

/**
 * What kind of line a phone number is, as the provider's lookup reads it. Only a `mobile` takes an
 * SMS (PRD requirement 4: line type is checked before any SMS).
 */
export const LINE_TYPES = ['mobile', 'landline', 'voip', 'unknown'] as const;
export type LineType = (typeof LINE_TYPES)[number];

export const CALL_DIRECTIONS = ['inbound', 'outbound'] as const;
export type CallDirection = (typeof CALL_DIRECTIONS)[number];

/** A call's state as the provider reports it. The last five are final. */
export const CALL_STATUSES = [
  'queued',
  'ringing',
  'in_progress',
  'completed',
  'busy',
  'no_answer',
  'failed',
  'canceled',
] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

/**
 * Where a bridged call is. It only moves forward. The open ones (`ringing_assignee`,
 * `ringing_business`, `connecting`, `connected`) are the call still in progress.
 */
export const BRIDGE_STATUSES = [
  'ringing_assignee',
  'ringing_business',
  'connecting',
  'connected',
  'completed',
  'assignee_missed',
  'customer_missed',
  'missed',
  'refused',
  'failed',
] as const;
export type BridgeStatus = (typeof BRIDGE_STATUSES)[number];

/** Where a bridged call's recording stands. Null on the row means it is not being recorded. */
export const BRIDGE_RECORDINGS = ['pending', 'recorded', 'transcribed', 'untranscribed'] as const;
export type BridgeRecording = (typeof BRIDGE_RECORDINGS)[number];

export const SETTING_KINDS = ['value', 'switch'] as const;
export type SettingKind = (typeof SETTING_KINDS)[number];

/** Where a stored drive time came from. `osrm` is our own engine; `estimate` is the stand-in until it is hosted. */
export const TRAVEL_TIME_SOURCES = ['osrm', 'estimate'] as const;
export type TravelTimeSource = (typeof TRAVEL_TIME_SOURCES)[number];

export const OUTBOX_STATUSES = ['pending', 'delivered', 'failed'] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** `dead`: every attempt failed and nothing will try it again without a person. */
export const QUEUE_JOB_STATUSES = ['pending', 'done', 'dead'] as const;
export type QueueJobStatus = (typeof QUEUE_JOB_STATUSES)[number];

/**
 * The one job vocabulary. Every quote line, every SKU and every reference rate is in exactly one of
 * these; nothing prices, matches or reports on a category that is not here.
 */
export const JOB_CATEGORIES = [
  'general_fixing',
  'flat_pack',
  'tv_mounting',
  'carpentry',
  'plumbing_minor',
  'electrical_minor',
  'painting',
  'tiling',
  'plastering',
  'lock_change',
  'guttering',
  'pressure_washing',
  'fencing',
  'garden_maintenance',
  'bathroom_fitting',
  'kitchen_fitting',
  'door_fitting',
  'flooring',
  'curtain_blinds',
  'silicone_sealant',
  'shelving',
  'furniture_repair',
  'waste_removal',
  'windows',
  'appliances',
  'paving_decking',
  'garden_buildings',
  'other',
] as const;
export type JobCategory = (typeof JOB_CATEGORIES)[number];

export const isJobCategory = (value: unknown): value is JobCategory =>
  (JOB_CATEGORIES as readonly unknown[]).includes(value);

/**
 * The trades a handyman is matched on: each job category as the matcher reads it, with `_minor`
 * dropped (`jobNeeds` in @handy-os/scheduling). What Ben ticks when he adds a handyman.
 */
export const HANDYMAN_SKILLS: readonly string[] = [
  ...new Set(JOB_CATEGORIES.map((category) => category.replace(/_minor$/, ''))),
];

/** The trades added after the first list: until a handyman answers for one, his old Other tick stands for it. */
export const ADDED_TRADES: readonly string[] = [
  'windows',
  'appliances',
  'paving_decking',
  'garden_buildings',
];

/** Whether a handyman's ticked trades cover a trade a job needs: the tick itself, or for an added trade, the old Other tick. */
export const holdsTrade = (held: readonly string[], needed: string): boolean =>
  held.includes(needed) || (ADDED_TRADES.includes(needed) && held.includes('other'));

/** What a SKU is: a piece of work with a list price, or a material on the price list at its cost. */
export const SKU_KINDS = ['service', 'material'] as const;
export type SkuKind = (typeof SKU_KINDS)[number];

/**
 * Where a material on the price list is bought. Screwfix is the counter for small items; the others
 * are builders' merchants for the bulky ones, whose trade prices come from the business's own account
 * as a price list. Adding a merchant is adding it here.
 */
export const MATERIAL_SUPPLIERS = ['screwfix', 'travis_perkins', 'jewson', 'selco'] as const;
export type MaterialSupplier = (typeof MATERIAL_SUPPLIERS)[number];

/** How each merchant is named to a person. */
export const MATERIAL_SUPPLIER_NAMES: Readonly<Record<MaterialSupplier, string>> = {
  screwfix: 'Screwfix',
  travis_perkins: 'Travis Perkins',
  jewson: 'Jewson',
  selco: 'Selco',
};

export const isMaterialSupplier = (value: unknown): value is MaterialSupplier =>
  (MATERIAL_SUPPLIERS as readonly unknown[]).includes(value);

/**
 * Where an order of a job's parts for one merchant stands. `prepared`: the list stands for the day
 * and lead it was made for. `withdrawn`: the job was cancelled, or its agreed work, day or lead
 * changed and a new list took its place. Nothing is issued, bought or posted from either.
 */
export const SUPPLIER_ORDER_STATES = ['prepared', 'withdrawn'] as const;
export type SupplierOrderState = (typeof SUPPLIER_ORDER_STATES)[number];

/** Why a prepared order was withdrawn. */
export const SUPPLIER_ORDER_WITHDRAWALS = [
  'job_cancelled',
  'work_changed',
  'day_changed',
  'lead_changed',
] as const;
export type SupplierOrderWithdrawal = (typeof SUPPLIER_ORDER_WITHDRAWALS)[number];

/** Which kind of supplier a material comes from: the Screwfix counter or a builders' merchant. */
export const SUPPLY_ROUTES = ['screwfix', 'merchant'] as const;
export type SupplyRoute = (typeof SUPPLY_ROUTES)[number];

/** The route each supplier is. */
export const SUPPLIER_ROUTE: Record<MaterialSupplier, SupplyRoute> = {
  screwfix: 'screwfix',
  travis_perkins: 'merchant',
  jewson: 'merchant',
  selco: 'merchant',
};

/**
 * What kind of material an item is, for deciding which route supplies it (the `materials.sourcing`
 * setting): the bulky groups from a merchant, the small ones from Screwfix.
 */
export const MATERIAL_GROUPS = [
  'timber',
  'sheet',
  'plasterboard',
  'aggregates',
  'bulk_paint',
  'fixings',
  'fittings',
  'sealants',
  'small_electrical',
  'small_plumbing',
  'decorating',
  'tiling',
  'consumables',
] as const;
export type MaterialGroup = (typeof MATERIAL_GROUPS)[number];

/** How a run of the materials import was started: the weekly clock, or a person with a price list. */
export const MATERIAL_IMPORT_SOURCES = ['apify', 'csv'] as const;
export type MaterialImportSource = (typeof MATERIAL_IMPORT_SOURCES)[number];

/**
 * Where a run of the materials import stands. A Screwfix crawl is `running` while its actor runs' pages are
 * read in, one transaction a page; a merchant's price list goes straight to its end.
 */
export const MATERIAL_IMPORT_OUTCOMES = ['running', 'completed', 'failed'] as const;
export type MaterialImportOutcome = (typeof MATERIAL_IMPORT_OUTCOMES)[number];

/** How a service SKU is priced: one price, a price per unit, or a price per named tier. */
export const SKU_SHAPES = ['fixed', 'per_unit', 'tiered'] as const;
export type SkuShape = (typeof SKU_SHAPES)[number];

/**
 * Where a quote version stands. `draft` is the engine's own, waiting for the assigned handyman;
 * `offered` is extra work he found on site, inside his time steps, waiting for the customer to accept
 * before it replaces the quote; `approved` may go to the customer; `revision` is a redraft of a quote
 * its handyman approved, for a change the customer made to the work, waiting for him to approve it;
 * `held` is outside the envelope and waiting for the operator; `declined` was refused; `superseded`
 * was replaced by a later version.
 */
export const QUOTE_VERSION_STATUSES = [
  'draft',
  'offered',
  'approved',
  // The approved version stays the customer's to book beside it until he approves it, and then it
  // replaces that version (ruling 243: the old link stays payable until the new one goes).
  'revision',
  // A handyman's own price for the job, within the band of Handy's (customer picks, 21 Nov 2026).
  // It stands beside the quote that stands until the customer picks him.
  'proposed',
  'held',
  'declined',
  'superseded',
] as const;
export type QuoteVersionStatus = (typeof QUOTE_VERSION_STATUSES)[number];

/**
 * Why a job's quote is or is not sold at Handy's price at once, as the first available handyman
 * (customer picks, 21 Nov 2026). The quote agent judges the scope; the price writer refuses instant
 * on an unsure line or an open question that could change the work; Ben may override per job.
 */
export const INSTANT_PRICE_REASONS = [
  'confident_scope',
  'model_unsure',
  'open_questions',
  'line_unsure',
  'not_judged',
  'ben_instant',
  'ben_guide',
] as const;
export type InstantPriceReason = (typeof INSTANT_PRICE_REASONS)[number];
/** The reasons a judgement records: Ben's two are his override's, never the model's. */
export const INSTANT_JUDGED_REASONS = [
  'confident_scope',
  'model_unsure',
  'open_questions',
  'line_unsure',
] as const satisfies readonly InstantPriceReason[];

/**
 * Fast-track (the founder's decision of 22 Nov 2026): Handy's instant price sold as a paid
 * convenience, with a premium for booking now. `off` sells no job fast-track, `on` every instant job
 * judged while it is on.
 */
export const FAST_TRACK_MODES = ['off', 'on'] as const;
export type FastTrackMode = (typeof FAST_TRACK_MODES)[number];

/** Whether an edited version sits inside what the assigned handyman may approve himself. */
export const ENVELOPE_CHECKS = ['inside', 'outside'] as const;
export type EnvelopeCheck = (typeof ENVELOPE_CHECKS)[number];

/**
 * Why a version is outside the envelope. A time further than the handyman
 * may move it, a line nothing estimated, and a line he sent to the operator himself. The old
 * percentage band is not a reason any more.
 */
export const ENVELOPE_BREACH_KINDS = ['time_outside_steps', 'no_ai_estimate', 'sent_to_operator'] as const;
export type EnvelopeBreachKind = (typeof ENVELOPE_BREACH_KINDS)[number];

/** Where a material on a quote line was priced from. */
/**
 * Where a material on a quote line came from: the price list, a receipt, or an allowance (an
 * estimate for a part the price list does not hold, which the handyman confirms when he prices).
 */
export const MATERIAL_SOURCES = ['price_list', 'receipt', 'allowance'] as const;
export type MaterialSource = (typeof MATERIAL_SOURCES)[number];

/**
 * How the engine arrived at a line's labour price. Every one of them is the engine: no vocabulary
 * word exists for a price a person typed, because nobody types one.
 */
export const PRICE_BASES = [
  'model',
  'catalogue',
  'fixed_tier',
  'reference',
  'scaled',
  'rate_card',
  'service_option',
] as const;
export type PriceBasis = (typeof PRICE_BASES)[number];

/**
 * The priced service options any customer may add to their quote (the pricing-strategy calls of
 * 22 Oct 2026: EVE's segments retired, what different customers value sold to anyone at one price).
 * Each one's price is the business's setting (`quoting.service_options`), never who the customer is.
 * A chosen option is a line of the quote, priced on the `service_option` basis.
 *
 *   photo_report     before and after photos of the work, with a short written report
 *   tenant_liaison   access arranged with the tenant, and the tenant kept told
 *   arrival_window   a guaranteed two-hour arrival window on the day
 *   key_collection   the keys collected before the visit and returned after it
 *   alarm_check      each smoke and carbon monoxide alarm tested, with a photo of each
 */
export const SERVICE_OPTIONS = [
  'photo_report',
  'tenant_liaison',
  'arrival_window',
  'key_collection',
  'alarm_check',
] as const;
export type ServiceOption = (typeof SERVICE_OPTIONS)[number];

/**
 * Where one line of a quote stands (WP5, PRD requirement 20). `proposed` is the draft's line, waiting
 * for the handyman; `approved_by_handyman` is a line of a version he (or the operator) approved;
 * `accepted` and `declined` are the customer's answer to that line. Approved lines form the job.
 */
export const QUOTE_LINE_STATUSES = ['proposed', 'approved_by_handyman', 'accepted', 'declined'] as const;
export type QuoteLineStatus = (typeof QUOTE_LINE_STATUSES)[number];

/**
 * The follow-ups a customer may get after a quote link: two in our own words inside WhatsApp's 24
 * hours, and a day-3 reminder by a marketing template (the founder's cadence, 30 Nov 2026).
 */
export const QUOTE_FOLLOW_UP_STEPS = ['first', 'second', 'day_three'] as const;
export type QuoteFollowUpStep = (typeof QUOTE_FOLLOW_UP_STEPS)[number];

/**
 * Which words a follow-up used. The first follow-up's go by how far the customer got on the quote
 * page: never opened it, opened it, or tapped Book and has not paid. From £300, a customer who has
 * not spoken to us and not turned a call down gets `call` instead of `book` or `opened`: the offer of a
 * call, once. Each of the others has one.
 */
export const QUOTE_FOLLOW_UP_LINES = ['unopened', 'opened', 'book', 'call', 'second', 'day_three'] as const;
export type QuoteFollowUpLine = (typeof QUOTE_FOLLOW_UP_LINES)[number];

/** How a ring item ends: Ben rang, Ben said there is no need, or its call-hours day ended unrung. */
export const QUOTE_RING_OUTCOMES = ['rung', 'no_need', 'lapsed'] as const;
export type QuoteRingOutcome = (typeof QUOTE_RING_OUTCOMES)[number];

/**
 * The date tiers a quote offers (PRD requirement 21): Pick a Day at full price, Flex and Relax with
 * a discount, and Priority, the next working day or within 48 hours, at a published premium on
 * labour (call C3a, 22 Oct 2026). Their windows, discounts and premium are config
 * (`packages/quoting/flex-tiers.json`); the price writer applies them, never a model.
 */
export const FLEX_TIERS = ['pick_a_day', 'flex', 'relax', 'priority'] as const;
export type FlexTier = (typeof FLEX_TIERS)[number];

/** How much an open question on a draft quote could move it (PRD requirement 13). */
export const OPEN_QUESTION_IMPACTS = ['high', 'medium', 'low'] as const;
export type OpenQuestionImpact = (typeof OPEN_QUESTION_IMPACTS)[number];

/** Who or what set a line's time. */
export const TIME_SOURCES = ['history', 'model', 'fallback', 'catalogue', 'handyman', 'operator'] as const;
export type TimeSource = (typeof TIME_SOURCES)[number];

export const ESTIMATE_CONFIDENCES = ['low', 'medium', 'high'] as const;
export type EstimateConfidence = (typeof ESTIMATE_CONFIDENCES)[number];

/**
 * What the handyman says is different about a job when the time he sets for a line is far from the
 * usual time: picked from icons, never typed, so an event can carry it.
 */
export const TIME_CHANGE_REASONS = ['access', 'surface', 'more_work', 'materials', 'other'] as const;
export type TimeChangeReason = (typeof TIME_CHANGE_REASONS)[number];

/**
 * What reissuing a lapsed quote did to its price. `uplift` is the one reissue at five per cent over
 * what the customer first saw (answer 153); `held` is that same one reissue at the original price,
 * because our own delay caused the lapse (answer 141); `renewal` is the one renewal after either, at
 * the price the reissue set (answer 180).
 */
export const QUOTE_REISSUE_KINDS = ['uplift', 'held', 'renewal'] as const;
export type QuoteReissueKind = (typeof QUOTE_REISSUE_KINDS)[number];

/** The part of a working day a booking takes: a morning, an afternoon, an evening (6pm to 9pm), or all of the daytime. */
export const DIARY_SLOTS = ['am', 'pm', 'full_day', 'evening'] as const;
export type DiarySlot = (typeof DIARY_SLOTS)[number];

/**
 * Where a place in a handyman's diary stands. `held` is kept until a time and then lapses by itself:
 * for example while a customer pays, behind a handyman's offer, for a proposed new date, or for a
 * paid job nobody has claimed. `confirmed` is booked; `released` was given up, and says why.
 */
export const BOOKING_STATUSES = ['held', 'confirmed', 'released'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** Why a place in the diary was given up. */
export const BOOKING_RELEASE_REASONS = [
  'replaced',
  'payment_failed',
  'slot_taken',
  // Customer picks: a held day for a handyman's offer that the customer did not pick, that lapsed,
  // or a claimed job's day he dropped.
  'offer_not_picked',
  'offer_lapsed',
  'claim_dropped',
  // An earlier time held while a flexible customer decided, which they did not take.
  'gap_not_taken',
  // The desk cancelled the job before its work started.
  'job_cancelled',
] as const;
export type BookingReleaseReason = (typeof BOOKING_RELEASE_REASONS)[number];

/**
 * Where the desk is moving a booked job: to another handyman on the same day, or to another day with
 * the same handyman. One move is open on a booking at a time.
 */
export const BOOKING_MOVE_KINDS = ['handyman', 'day'] as const;
export type BookingMoveKind = (typeof BOOKING_MOVE_KINDS)[number];

/**
 * Why it is being moved: the business chose to, the handyman gave notice that he cannot do it, or he
 * is running too late to fit it into his day.
 */
export const DESK_MOVE_REASONS = ['desk', 'handyman_notice'] as const;
export type DeskMoveReason = (typeof DESK_MOVE_REASONS)[number];
/**
 * `running_late` is the system's alone: it lets a visit be moved after its start has passed.
 * `tenant_picks` keeps the day we named open for a tenant to move, free, until their days run out.
 */
export const BOOKING_MOVE_REASONS = [...DESK_MOVE_REASONS, 'running_late', 'tenant_picks'] as const;
export type BookingMoveReason = (typeof BOOKING_MOVE_REASONS)[number];

/** How late a handyman can say he is running: 15, 30 or 60 minutes, or one of the longer waits. */
export const RUNNING_LATE_MINUTES = [15, 30, 60, 90, 120, 180, 240] as const;
export type RunningLateMinutes = (typeof RUNNING_LATE_MINUTES)[number];

/**
 * How an open move ended: the new handyman has the place, the customer chose the new day, or a
 * handyman who was running late got there after all.
 */
export const BOOKING_MOVE_OUTCOMES = ['handyman_changed', 'day_changed', 'visit_kept'] as const;
export type BookingMoveOutcome = (typeof BOOKING_MOVE_OUTCOMES)[number];

/**
 * Where a customer's book-and-pay stands. `open` is waiting for the money; `paid` is the money
 * received and the invoice issued; `abandoned` was replaced by another choice of date or way to
 * pay; `failed` is a payment the provider refused; `expired` outlived the price lock it was opened
 * under; `superseded` was for a quote version that a later one replaced.
 */
export const CHECKOUT_STATUSES = ['open', 'paid', 'abandoned', 'failed', 'expired', 'superseded'] as const;
export type CheckoutStatus = (typeof CHECKOUT_STATUSES)[number];

/** The agents that decide (PRD.md section 6): the router, the lead agent and the quote agent. */
export const AGENT_NAMES = ['router', 'lead', 'quote'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];

/**
 * The handyman Feed (@handy-os/orchestration `feed.ts`): where Handy's own handymen guess how long a
 * past job took on a tape measure, blind, then see the real time and each other's guesses.
 *
 *   job      a finished job, posted by itself when the handyman marks it complete: the customer's
 *            photos and videos, the job's title and lines, its postcode district, and the time from
 *            arrived to complete
 *   tip      a tip from Handy: words and optional media, nothing to guess
 *   staged   a job Handy filmed itself: media, a title and the time it took on camera
 *   past     a job brought in from the business's records before Handy OS: its title, lines, district
 *            and the customer's media, with no job row behind it and, usually, no real time
 */
export const FEED_POST_KINDS = ['job', 'tip', 'staged', 'past'] as const;
export type FeedPostKind = (typeof FEED_POST_KINDS)[number];

/** A post is live in the Feed, or taken down: by the desk, or because its customer was erased. */
export const FEED_POST_STATUSES = ['live', 'taken_down'] as const;
export type FeedPostStatus = (typeof FEED_POST_STATUSES)[number];

export const FEED_TAKE_DOWN_REASONS = ['desk', 'erasure'] as const;
export type FeedTakeDownReason = (typeof FEED_TAKE_DOWN_REASONS)[number];

/** The three reactions, one per handyman per post: way off, cowboy, spot on. */
export const FEED_REACTIONS = ['laugh', 'cowboy', 'bullseye'] as const;
export type FeedReaction = (typeof FEED_REACTIONS)[number];

/**
 * A guess on the tape, in minutes: a quarter of an hour at least, in quarter-hour steps, at most
 * three working days of eight hours. The tape's own steps (quarters to half a day, then half days)
 * are the screen's; the record keeps the minutes.
 */
export const FEED_GUESS_MIN_MINUTES = 15;
export const FEED_GUESS_MAX_MINUTES = 24 * 60;
export const FEED_GUESS_STEP_MINUTES = 15;

// ---------------------------------------------------------------- customer picks (21 Nov 2026)

/**
 * A handyman's own offer on a job. Handy's price is the only price since December 2026, so no offer
 * is made any more; these stay for the offers on record, and one still standing then lapses.
 */
export const JOB_OFFER_STATUSES = ['standing', 'won', 'not_picked', 'lapsed'] as const;
export type JobOfferStatus = (typeof JOB_OFFER_STATUSES)[number];

/** What became of an offer on record, in a word: won, or why not. */
export const JOB_OFFER_OUTCOMES = ['won', 'sooner_date', 'price', 'rating', 'lapsed'] as const;
export type JobOfferOutcome = (typeof JOB_OFFER_OUTCOMES)[number];

/**
 * A flexible booking (the customer's "Let us pick"): she pays with no day, a day is held for the job
 * and a handyman picks the one he will do it on, up to this many days after she books.
 */
export const FLEXIBLE_PICK_DAYS = 14;
/** The soonest day held for a flexible booking, in days after she books: room to tell her in time. */
export const FLEXIBLE_HELD_FROM_DAYS = 4;
/** She is told the day at least this many hours before it starts. */
export const FLEXIBLE_DAY_NOTICE_HOURS = 48;
/** This many days before the held day, a flexible job nobody has picked is booked to its holder. */
export const FLEXIBLE_BOOK_HOLDER_DAYS = 3;

/**
 * A short-notice gap: a free time of a handyman's that starts within this many hours, which he may
 * offer to a flexible customer. Nothing of theirs moves unless they say yes.
 */
export const GAP_NOTICE_HOURS = 48;
/** How long they have to say yes; the time is held in his diary meanwhile. */
export const GAP_ANSWER_HOURS = 2;
/** They are asked only from this hour of the UK day until this one. */
export const GAP_ASK_FROM_HOUR = 8;
export const GAP_ASK_UNTIL_HOUR = 20;

/**
 * An earlier time offered to a flexible customer: waiting for them, taken, turned down, run out with
 * no answer, overtaken by another change to the job, or never sent to them.
 */
export const GAP_OFFER_STATUSES = ['pending', 'accepted', 'declined', 'lapsed', 'void', 'unsent'] as const;
export type GapOfferStatus = (typeof GAP_OFFER_STATUSES)[number];

/** A paid job nobody has claimed is put in front of Ben after this long on the Feed. */
export const JOB_UNCLAIMED_ALERT_MINUTES = 30;
/** Dropping a claimed job inside this many hours of its start bars him from claiming. */
export const CLAIM_DROP_BAR_WITHIN_HOURS = 48;
/** How long that bar lasts. */
export const CLAIM_DROP_BAR_DAYS = 7;
/** Insurance with this many days left or fewer is said to be running out; 0 days left is the last day. */
export const INSURANCE_WARNING_DAYS = 30;

/**
 * Who has a paid job at Handy's price (customer picks):
 *
 *   awaiting_payment  the customer pressed book on Handy's price and is paying
 *   open              paid and up on the Feed: the first eligible handyman to claim it gets it
 *   claimed           a handyman holds it, booked to him as it was paid or claimed since
 *   dropped           he gave it back; a new `open` claim follows, urgent unless handed back in time
 *   cancelled         the payment never came, Ben placed it himself, or the desk cancelled the job
 */
/**
 * How a customer's yes to an early start came to us: in a message, at the door, by booking a day
 * inside the 14, or as the tick of a quote page opened before checkout stopped asking.
 */
export const EARLY_START_HOWS = ['message', 'door', 'booked_day', 'older_page'] as const;
export type EarlyStartHow = (typeof EARLY_START_HOWS)[number];

export const JOB_CLAIM_STATUSES = ['awaiting_payment', 'open', 'claimed', 'dropped', 'cancelled'] as const;
export type JobClaimStatus = (typeof JOB_CLAIM_STATUSES)[number];

/**
 * A WhatsApp alert to a handyman about a job on the Feed (customer picks):
 *
 *   claimable  a paid job is up to claim, posted or reposted after being given back. Always sent
 *              to every eligible handyman, never capped.
 *   offers     retired: it asked for a handyman's own price. Kept for the alerts on record.
 */
export const PICKS_ALERT_KINDS = ['claimable', 'offers'] as const;
export type PicksAlertKind = (typeof PICKS_ALERT_KINDS)[number];

/**
 * What customer picks tells the customer (@handy-os/comms `picks-notice.ts`), through the one gate,
 * once:
 *
 *   booked_instant  they booked Handy's price and paid and the job went up to claim: booked, a
 *                   handyman's name to follow unless one holds it by the time this goes
 *   booked_flexible they paid for a flexible booking: booked, the last day it will be done by, and
 *                   that they are told the day before it
 *
 * `prices_coming`, `offer_arrived` and `offers_roundup` spoke of handymen's own prices. Nothing
 * sends them; they are kept so that one queued before they were retired is read and dropped.
 */
export const PICKS_CUSTOMER_NOTICE_KINDS = [
  'booked_instant',
  'booked_flexible',
  'prices_coming',
  'offer_arrived',
  'offers_roundup',
] as const;
export type PicksCustomerNoticeKind = (typeof PICKS_CUSTOMER_NOTICE_KINDS)[number];

/**
 * Why the office is sent a push alert about a call (`call.alert`, @handy-os/comms `call-alert.ts`):
 *
 *   office_ringing   the office leg of a call has started ringing: who it is, in place of a whisper
 *   handyman_missed  a customer rang the handyman on their job and he did not take it, or was on another call
 *   office_busy      a caller rang while the office was on another call, and was told we will ring back
 *   office_heads_up  a call the system will place for the office: asks for Ready before the phone rings
 *   office_missed    the office did not take a call: no Ready in time, or the ring went unanswered
 *   customer_no_answer  the customer did not answer a call the office was connected for
 */
export const CALL_ALERT_KINDS = [
  'office_ringing',
  'handyman_missed',
  'office_busy',
  'office_heads_up',
  'office_missed',
  'customer_no_answer',
] as const;
export type CallAlertKind = (typeof CALL_ALERT_KINDS)[number];

/** The prepaid services whose balance the watch reads, and whose low balance has a push backup. */
export const BALANCE_SERVICES = ['OpenRouter', 'Twilio', 'Deepgram'] as const;
export type BalanceService = (typeof BALANCE_SERVICES)[number];

/**
 * Tree work: the key the desk writes on a job's scope when it holds the job for Ben's hand price
 * (docs/desk-rulebook.md, rule K9), and the accreditation a handyman must hold before the job can be
 * offered or booked to him. Only the tree team holds it, so Ben's manual price cannot book the job to anyone else.
 */
export const TREE_WORK_SCOPE_KEY = 'treeWork';
export const TREE_WORK_ACCREDITATION = 'tree surgery';

/** What a clock records on a `quote.version_approved` it caused; a person's or the price's own approval has none. */
export const QUOTE_APPROVAL_SOURCES = ['unsent_quote_watch'] as const;
export type QuoteApprovalSource = (typeof QUOTE_APPROVAL_SOURCES)[number];
