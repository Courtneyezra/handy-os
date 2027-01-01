import { z } from 'zod';
import { JOB_SUBCATEGORIES } from './job-subcategories';
import {
  DeskJobMoneyView,
  DeskVisitPayView,
  JobManualPayoutRequest,
  JobPayView,
  LeftJobPartRequest,
} from './pay';
import { CustomerTimeframe } from './customer-timeframe';
import { TouchClaim } from './touch';
import { WEBSITE_PAGE_TESTS, WEBSITE_PAGE_VERSIONS, WebsiteTestEntry } from './website-tests';
import { CustomerCharacterView } from './customer-character';
import {
  PRESENTATION_PROOF,
  QuotePagePresentation,
  ServiceOptionSet,
  standardQuotePresentation,
} from './customer-picture';
import { ARRIVAL_WINDOW_STARTS } from './arrival';
import { TregCapUsd } from './treg';
import { MeasuringAgentEdit, MeasuringAgentView } from './measuring-agent';
import { CustomerPriceEdit, CustomerPriceView } from './customer-price';
import {
  QUOTE_PAGE_EXPERIMENTS,
  QUOTE_WAYS,
  QUOTE_WAYS_TO_BOOK,
  QuoteCheckoutSettings,
  QuotePageVariation,
  QuoteSheetSettings,
} from './quote-express';
import {
  BusinessReviews,
  BusinessReviewsRequest,
  HeroImageRequest,
  QuoteShowcaseView,
  QuoteVideo,
  QuoteVideosRequest,
  TeamMemberStoredRequest,
  TeamPhotoUploadRequest,
  TeamRequest,
  WORK_EXAMPLE_MEDIA,
  WorkExampleStoredRequest,
  WorkExampleUploadRequest,
  WorkExampleUploadView,
  WorkGalleryRequest,
} from './quote-showcase';
import {
  ANOMALY_CHECKS,
  EXCEPTION_ASSIGNEES,
  EXCEPTION_KINDS,
  EXCEPTION_CONTEXT,
  EXCEPTION_RESOLUTIONS,
  ESCALATIONS,
  CommunicationRecovery,
  FAILED_PAYMENT_STAGES,
  REFUND_REASONS,
  UNASSIGNED_REASONS,
  UNSENT_QUOTE_STATES,
  VISIT_REASONS,
  QUOTE_REVIEW_REASONS,
} from './exceptions';
import {
  CancellationPolicy,
  HOUSE_RULE_SETTINGS,
  ALLOCATION_STRATEGY_NAMES,
  FOUNDER_SETTING_GROUPS,
  LATE_HANDBACK_RULE_NAMES,
  FOUNDER_SETTING_SIGNERS,
  ServiceAreas,
} from './settings';
import { CAPABILITIES, ROLES, type Capability } from './roles';
import { ScreenView, ViewSpec } from './screen-view';
import { OverseeOutreach } from './oversee-outreach';
import { OverseeTeam } from './oversee-team';
import { OverseeWork } from './oversee-work';
import { OverseeLoop } from './oversee-loop';
import { EvalScoreboardView } from './api-eval-scoreboard';
import { OPS_INSIGHT_ROUTES } from './api-ops-insight';
import { OPS_LADDER_ROUTES } from './api-ops-ladder';
import { OPS_MONEY_ROUTES } from './api-ops-money';
import { OPS_THREAD_ROUTES } from './api-ops-threads';
import { KNOWLEDGE_ROUTES } from './api-knowledge';
import { DESK_SCORE_ROUTES } from './api-desk-score';
import { OFFERS_ROUTES } from './api-offers';
import { GROWTH_ROUTES } from './growth-drafts';
import { OPERATE_ROUTES } from './operate';
import { OUTREACH_ROUTES } from './outreach';
import { PAGE_RECORD_ROUTES } from './page-records';
import { DESK_HOME_ROUTES } from './api-desk-home';
import { DESK_TEAM_ROUTES } from './api-desk-team';
import { FEED_ROUTES } from './api-feed';
import { HandymanVisitCard, HOME_VISIT_ROUTES } from './api-home-visits';
import { NIGHT_VISIT_ROUTES } from './api-night-visits';
import { LANDLORD_ROUTES } from './api-landlords';
import { DeskInvoiceRow, DeskQuoteRow } from './api-desk-money';
import { DESK_RECORD_ROUTES } from './api-desk-records';
import { HomeFileView } from './api-home-file';
import { LANDLORD_PAGE_ROUTES } from './api-landlord-page';
import { LANDLORD_PLAN_ROUTES } from './landlord-plan';
import { GAS_CARD_ROUTES } from './api-gas-card';
import { DeskSupplierOrders, MerchantBranchesView, MerchantBranchSave, PartsByMerchant } from './api-parts';
import { PICKS_DESK_ROUTES, PICKS_QUOTE_PAGE_ROUTES, TenantAtHome } from './api-picks';
import {
  AbilityRemoveRequest,
  AddHandymanRequest,
  HandymanAbilitiesView,
  HandymanAbilityRequest,
  HANDYMAN_LOGIN_STATES,
  HANDYMAN_PROFILE_GAPS,
  HandymanActiveRequest,
  HandymanActiveView,
  HandymanDetails,
  HandymanInvitationView,
  HandymanInviteRequest,
  HANDYMAN_SCENE_SLOTS,
  HandymanPhotoStoredRequest,
  HandymanPhotoUploadRequest,
  HandymanPhotoUploadView,
  HandymanPhotoView,
  HandymanRates,
  HandymanSavedView,
} from './api-handymen';
import {
  BANK_PAYOUT_PROVIDERS,
  CIS_STATUSES,
  CIS_VERIFICATION_SOURCES,
  PAYMENT_OPTIONS,
  PAYOUT_RUN_STATUSES,
} from './money';
import {
  BOOKING_MOVE_KINDS,
  BOOKING_MOVE_REASONS,
  DESK_MOVE_REASONS,
  RUNNING_LATE_MINUTES,
  BRIDGE_STATUSES,
  CHANNELS,
  CONSENT_SCOPES,
  CONVERSATION_CONTROLS,
  DIARY_SLOTS,
  DOCUMENT_DURABILITIES,
  DOCUMENT_KINDS,
  FOUND_WORK_BEN_REASONS,
  FOUND_WORK_MAX_PHOTOS,
  FOUND_WORK_MAX_QUESTIONS,
  FOUND_WORK_VOICE_MAX_SECONDS,
  FOUND_WORK_CHANGES,
  ENVELOPE_BREACH_KINDS,
  ERASURE_VERIFICATIONS,
  ESTIMATE_CONFIDENCES,
  FLEX_TIERS,
  JOB_CATEGORIES,
  JOB_STAGES,
  OFFER_RESPONSES,
  OPEN_QUESTION_IMPACTS,
  PROGRESS_STEPS,
  QUOTE_REISSUE_KINDS,
  QUOTE_VERSION_STATUSES,
  SERVICE_OPTIONS,
  SIGN_OFF_VERDICTS,
  TASK_STATUSES,
  TURN_STATUSES,
  MESSAGE_CHANNELS,
  INSTANT_PRICE_REASONS,
  SEND_REFUSALS,
  DESK_START_QUOTE_REFUSALS,
  SITE_QUOTE_STATUSES,
} from './vocabulary';

/**
 * The API's contract: every route under /v1, what it answers, and who may ask.
 *
 * `apps/api` answers these shapes and `apps/web` reads them, and neither imports the other, so this
 * file is the one place the two agree. A route's answer is parsed against its schema on both sides:
 * the API never sends a shape it did not promise, and the web app never renders one it did not expect.
 *
 * The schemas are open (`z.object`, not strict): a lane that adds a field to an answer does not break
 * a web build that has not learnt it yet.
 *
 * A route with no method is a GET. `placeCall` and the job commands are POSTs.
 */

/** The header a request names its business in: the business's id. A claim, checked against the login's links. */
export const BUSINESS_HEADER = 'x-handy-business';

/** The key, in a Clerk user's public metadata, under which an invitation's pointer travels. */
export const CLERK_METADATA_KEY = 'handy_os';

const id = z.uuid();
/** A moment, as ISO 8601 in UTC. */
const at = z.iso.datetime();
const minutes = z.number().int().nonnegative();
const pence = z.number().int().nonnegative();
const count = z.number().int().nonnegative();

/** What every refusal answers with. The word says what kind of refusal, never why in detail. */
export const ApiError = z.object({
  error: z.string(),
  /**
   * A refused answer to an offer says why: `taken`, `expired` or `closed`. A held reply that did not
   * go on approval says which of `HELD_REPLY_REFUSALS`.
   */
  reason: z.string().optional(),
});
export type ApiError = z.infer<typeof ApiError>;

/** Why a held reply did not go when a person approved it, for its card to explain. */
export const HELD_REPLY_REFUSALS = [
  'text_changed',
  'text_not_allowed',
  'window_shut',
  'opted_out',
  'no_address',
  'personal_contact',
  'superseded',
  'unconfirmed',
  'not_delivered',
] as const;
export type HeldReplyRefusal = (typeof HELD_REPLY_REFUSALS)[number];

// ---------------------------------------------------------------- who is asking

export const MeView = z.object({
  businessId: id,
  businessName: z.string(),
  partyId: id,
  displayName: z.string(),
  roles: z.array(z.enum(ROLES)),
  /** What this person may do here, as `can` answered it. The web app shows and hides by these, never by a role's name. */
  capabilities: z.array(z.enum(CAPABILITIES)),
});
export type MeView = z.infer<typeof MeView>;

// ---------------------------------------------------------------- a job, as a card

/** A job in a list: enough to recognise it, never the door it is behind or who lives there. */
export const JobCard = z.object({
  customerTimeframe: CustomerTimeframe.optional(),
  /** A signed customer photo for a compact work card, when one can be read. */
  thumbnailUrl: z.string().nullable().optional(),
  jobId: id,
  title: z.string(),
  stage: z.enum(JOB_STAGES),
  /** Where, coarsely: the town and the outward half of the postcode. */
  area: z.string().nullable(),
  /** The estimated time across the job's tasks; null while nothing has been estimated. */
  estimatedMinutes: minutes.nullable(),
  photoCount: count,
  materialCount: count,
  createdAt: at,
});
export type JobCard = z.infer<typeof JobCard>;

/** One offer of a job to one handyman, as the desk sees the chain. */
export const OfferTrail = z.object({
  offerId: id,
  contractorName: z.string(),
  rank: z.number().int().min(1),
  offeredAt: at,
  expiresAt: at,
  /** Null while the handyman has not answered. */
  response: z.enum(OFFER_RESPONSES).nullable(),
  respondedAt: at.nullable(),
  /**
   * True for an offer to a handyman who had opened no working days: he accepts it only by picking a
   * day inside the customer's window. Before 18 Nov 2026 such an offer was held unsent instead.
   */
  awaitingDays: z.boolean(),
});
export type OfferTrail = z.infer<typeof OfferTrail>;

/** The customer's window a job is matched and booked inside, as the desk inferred it at scoping. */
export const WINDOW_URGENCY = ['urgent', 'this_week', 'next_two_weeks', 'flexible', 'by_date'] as const;

/**
 * He has opened no working days: he accepts this offer only by picking at least one of `days`, all
 * inside the customer's window (`urgency`, to `through`). Absent when his diary already has a day.
 */
export const OfferPickDays = z.object({
  urgency: z.enum(WINDOW_URGENCY),
  through: z.iso.date(),
  days: z.array(z.iso.date()).min(1),
});
export type OfferPickDays = z.infer<typeof OfferPickDays>;

// ---------------------------------------------------------------- the handyman's list

export const OfferCard = z.object({
  offerId: id,
  job: JobCard,
  offeredAt: at,
  expiresAt: at,
  /** Out of the offer clock's hours at `clockAt`: the count waits for the next opening. */
  paused: z.boolean(),
  /** The working time left at `clockAt`, counted only inside the offer clock. */
  workingSecondsLeft: z.number().int().nonnegative(),
  /** The offer's whole working allowance. */
  workingSecondsTotal: z.number().int().positive(),
  /** When the clock fields were read. */
  clockAt: at,
  /** Why him, as the matcher recorded it. */
  skills: z.array(z.string()),
  distanceMiles: z.number().nonnegative().nullable(),
  /** True when the job was placed at the centre of its postcode district: the miles are approximate. */
  distanceFromDistrict: z.boolean(),
  /** How far past his usual area (his radius) the job is, in miles; null when it is inside it. */
  outsideRadiusMiles: z.number().nonnegative().nullable(),
  /**
   * The on-site time his pay is for: the priced quote's minutes, allowances included. The one time
   * figure the offer shows, and what his pay per hour is worked out on.
   */
  payMinutes: minutes.nullable(),
  /**
   * His pay for the priced quote on this job, the same figure as his quote check.
   */
  payPence: z.number().int().nonnegative(),
  /** Always null: materials he buys are paid back against a receipt, not promised on the offer. */
  materialsBackPence: z.number().int().nonnegative().nullable(),
  pickDays: OfferPickDays.optional(),
});
export type OfferCard = z.infer<typeof OfferCard>;

/** The operator's outstanding handyman payments, oldest work first. */
export const DeskPayoutsView = z.object({
  jobs: z.array(
    z.object({
      jobId: id,
      title: z.string(),
      handymanName: z.string().nullable(),
      /** Set on the line of a part owed to a handyman who left the job; absent on the lead's own. */
      leftJobPartyId: id.optional(),
      money: DeskJobMoneyView,
    }),
  ),
  visits: z.array(DeskVisitPayView),
});
export type DeskPayoutsView = z.infer<typeof DeskPayoutsView>;

/** His payment and deduction statement for one tax month, as it was issued: the figures and the words. */
export const CisStatementCard = z.object({
  statementId: id,
  version: z.number().int().positive(),
  current: z.boolean(),
  taxMonthStartsOn: z.iso.date(),
  taxMonthEndsOn: z.iso.date(),
  /** The 19th: fourteen days after the tax month ends. */
  dueOn: z.iso.date(),
  issuedAt: at,
  grossPence: z.number().int().nonnegative(),
  materialsPence: z.number().int().nonnegative(),
  deductedPence: z.number().int().nonnegative(),
  payablePence: z.number().int().nonnegative(),
  payments: z.number().int().nonnegative(),
  text: z.string(),
});
export type CisStatementCard = z.infer<typeof CisStatementCard>;

/** The statement for one payout: his labour, materials, what was withheld and what he is paid. */
export const JobStatementCard = z.object({
  payoutId: id,
  /** What it pays for: a job, or a home visit. Exactly one is set. */
  jobId: id.nullable(),
  homeVisitId: id.nullable(),
  statementNumber: z.number().int().min(1),
  document: z.enum(['job_statement', 'self_billed_invoice']),
  signedOffOn: z.iso.date(),
  paidOn: z.iso.date().nullable(),
  status: z.enum(['due', 'sending', 'paid', 'failed', 'reversed']),
  labourPence: z.number().int().nonnegative(),
  materialsPence: z.number().int().nonnegative(),
  cisDeductionPence: z.number().int().nonnegative(),
  vatPence: z.number().int().nonnegative(),
  netPence: z.number().int().nonnegative(),
  text: z.string(),
});
export type JobStatementCard = z.infer<typeof JobStatementCard>;

/** The handyman's statements: the monthly deduction statements issued to him, and one per job. */
export const HandymanStatementsView = z.object({
  monthly: z.array(CisStatementCard),
  jobs: z.array(JobStatementCard),
});
export type HandymanStatementsView = z.infer<typeof HandymanStatementsView>;

/** One payout on his weekly statement: the work it pays and how it was worked out. */
export const WeeklyStatementLine = JobStatementCard.pick({
  payoutId: true,
  jobId: true,
  homeVisitId: true,
  statementNumber: true,
  signedOffOn: true,
  paidOn: true,
  status: true,
  labourPence: true,
  materialsPence: true,
  cisDeductionPence: true,
  vatPence: true,
  netPence: true,
});
export type WeeklyStatementLine = z.infer<typeof WeeklyStatementLine>;

/**
 * One week of his pay. `run` identifies the bank attempt, not proof of payment; null for manual
 * payments, unassigned reversals and payouts waiting for the next run (`upcoming`).
 */
export const WeeklyStatement = z.object({
  weekEndingOn: z.iso.date(),
  upcoming: z.boolean(),
  run: z.object({ runId: id, status: z.enum(PAYOUT_RUN_STATUSES) }).nullable(),
  paidPence: z.number().int().nonnegative(),
  owedPence: z.number().int().nonnegative(),
  lines: z.array(WeeklyStatementLine),
});
export type WeeklyStatement = z.infer<typeof WeeklyStatement>;

/** His pay week by week, newest first, read from the weekly payout runs and his payouts. */
export const HandymanWeeklyStatementsView = z.object({
  weeks: z.array(WeeklyStatement),
  nextRunOn: z.iso.date(),
});
export type HandymanWeeklyStatementsView = z.infer<typeof HandymanWeeklyStatementsView>;

export const PayoutRunCard = z.object({
  runId: id,
  provider: z.enum(BANK_PAYOUT_PROVIDERS),
  weekEndingOn: z.iso.date(),
  startedAt: at,
  finishedAt: at.nullable(),
  status: z.enum(PAYOUT_RUN_STATUSES),
  payoutsSent: z.number().int().nonnegative(),
  payoutsFailed: z.number().int().nonnegative(),
  sentPence: z.number().int().nonnegative(),
  postedPence: z.number().int().nonnegative(),
});
export type PayoutRunCard = z.infer<typeof PayoutRunCard>;

/** The weekly payout runs, newest first, and when the next one goes. */
export const DeskPayoutRunsView = z.object({
  runs: z.array(PayoutRunCard),
  nextRunOn: z.iso.date(),
  /** Payouts approved and waiting for the next run. */
  waiting: z.number().int().nonnegative(),
});
export type DeskPayoutRunsView = z.infer<typeof DeskPayoutRunsView>;

/** One subcontractor's line on the monthly return (CIS300) for a tax month. */
export const CisReturnRow = z.object({
  partyId: id,
  legalName: z.string(),
  utr: z.string().nullable(),
  verificationReference: z.string().nullable(),
  grossPence: z.number().int().nonnegative(),
  materialsPence: z.number().int().nonnegative(),
  deductedPence: z.number().int().nonnegative(),
});
export type CisReturnRow = z.infer<typeof CisReturnRow>;

/** The figures the monthly return asks for, as an export. Nothing here is filed with HMRC. */
export const CisReturnView = z.object({
  taxMonthStartsOn: z.iso.date(),
  taxMonthEndsOn: z.iso.date(),
  /** Due to HMRC by the 19th. */
  dueOn: z.iso.date(),
  employerReference: z.string().nullable(),
  rows: z.array(CisReturnRow),
  totals: z.object({
    grossPence: z.number().int().nonnegative(),
    materialsPence: z.number().int().nonnegative(),
    deductedPence: z.number().int().nonnegative(),
  }),
  /** The same rows as comma-separated text, one line per subcontractor, with a header. */
  csv: z.string(),
});
export type CisReturnView = z.infer<typeof CisReturnView>;

/** A quarter's VAT return figures, worked from the ledger. Nothing here is filed with HMRC. */
export const VatReturnView = z.object({
  /** The scheme the records prove for the quarter's sales and purchases; `mixed` when they prove more than one, `unknown` when none is proved. */
  scheme: z.enum(['not_registered', 'standard', 'flat_rate', 'mixed', 'unknown']),
  schemes: z.array(z.enum(['not_registered', 'standard', 'flat_rate'])),
  /** `current_fallback`: some entry has no provable scheme, so none is claimed for it. */
  schemeBasis: z.enum(['recorded', 'current_fallback']),
  flatRateBps: z.number().int().min(0).max(10_000).nullable(),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  boxes: z.object({
    vatDueOnSalesPence: z.number().int(),
    totalVatDuePence: z.number().int(),
    vatReclaimedPence: z.number().int(),
    /** Never negative: `settlement` says whether it is paid to or reclaimed from HMRC. */
    netVatPence: z.number().int().nonnegative(),
    /** Null while `unprovenBoxes` names the box: the records cannot establish it. */
    salesPence: z.number().int().nullable(),
    purchasesPence: z.number().int().nullable(),
  }),
  settlement: z.enum(['payable', 'reclaimable', 'nil']),
  /** Boxes the ledger cannot supply, so the return is not complete without them. */
  unavailableBoxes: z.array(z.string()),
  /** Boxes the records cannot establish, each with why; their figure is withheld rather than guessed. */
  unprovenBoxes: z.array(z.object({ box: z.string(), reason: z.string() })),
  /** Says the figures are unfiled and that an adviser checks them first. */
  adviserNote: z.string(),
  csv: z.string(),
});
export type VatReturnView = z.infer<typeof VatReturnView>;

/** Sales, refunds, payouts, CIS deductions, fees and VAT for a period, as a plain CSV. */
export const BookkeepingExportView = z.object({
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  rowCount: z.number().int().nonnegative(),
  adviserNote: z.string(),
  csv: z.string(),
});
export type BookkeepingExportView = z.infer<typeof BookkeepingExportView>;

/** HMRC's answer to verifying a handyman, as Ben records it. */
export const CisVerificationRequest = z.object({
  utr: z.string().regex(/^\d{10}$/),
  cisStatus: z.enum(CIS_STATUSES),
  verificationReference: z.string().trim().min(1).max(40),
  verifiedOn: z.iso.date(),
  source: z.enum(CIS_VERIFICATION_SOURCES),
});
export type CisVerificationRequest = z.infer<typeof CisVerificationRequest>;

export const CisVerificationView = z.object({
  verificationId: id,
  partyId: id,
  cisStatus: z.enum(CIS_STATUSES),
  rateBps: z.number().int().min(0).max(10_000),
  verifiedOn: z.iso.date(),
});
export type CisVerificationView = z.infer<typeof CisVerificationView>;

/** The handyman as the bank knows him: the provider's counterparty reference, never his account number. */
export const PayoutRecipientRequest = z.object({
  provider: z.enum(BANK_PAYOUT_PROVIDERS),
  recipientReference: z.string().trim().min(1).max(200),
});
export type PayoutRecipientRequest = z.infer<typeof PayoutRecipientRequest>;

export const PayoutRecipientView = z.object({
  recipientId: id,
  partyId: id,
  provider: z.enum(BANK_PAYOUT_PROVIDERS),
});
export type PayoutRecipientView = z.infer<typeof PayoutRecipientView>;

/** A UK mobile in E.164: one of the business's own numbers, never a person's. */
const businessMobile = z.string().regex(/^\+447\d{9}$/);

/**
 * Ben gives a handyman one of the business's spare pool numbers as his masked number, or takes it
 * back (null): customers then reach Ben on it, not him.
 */
export const MaskedNumberRequest = z.object({ maskedNumber: businessMobile.nullable() });
export type MaskedNumberRequest = z.infer<typeof MaskedNumberRequest>;

export const MaskedNumberView = z.object({ partyId: id, maskedNumber: businessMobile.nullable() });
export type MaskedNumberView = z.infer<typeof MaskedNumberView>;
/**
 * The console's dead-letter list: the queued work the worker gave up on after its last attempt
 * (TECHNICAL-DECISIONS.md 3). A payload is ids and state; an error is one line, never a person's words.
 */
export const DeadLetterItem = z.object({
  id: id,
  type: z.string(),
  payload: z.record(z.string(), z.unknown()),
  attempts: count,
  maxAttempts: z.number().int().positive(),
  lastError: z.string().nullable(),
  runAt: at,
  createdAt: at,
  diedAt: at.nullable(),
});
export type DeadLetterItem = z.infer<typeof DeadLetterItem>;
export const DeadLetterView = z.object({ jobs: z.array(DeadLetterItem) });
export type DeadLetterView = z.infer<typeof DeadLetterView>;

/** One kept staff email in the desk's list. `from` and `subject` are null once erasure or retention removed them. */
export const EmailLogItem = z.object({
  id: id,
  from: z.string().nullable(),
  fromName: z.string().nullable(),
  to: z.array(z.string()),
  subject: z.string().nullable(),
  receivedAt: at,
  unread: z.boolean(),
  /** Failed both SPF and DKIM when it arrived; kept, but not to be trusted. */
  unverified: z.boolean(),
  attachmentCount: count,
});
export type EmailLogItem = z.infer<typeof EmailLogItem>;
export const EmailLogView = z.object({ emails: z.array(EmailLogItem), unread: count });
export type EmailLogView = z.infer<typeof EmailLogView>;

/** One kept email opened: its words, its attachments with short-lived read links, and the customer it came from. */
export const EmailLogOpened = EmailLogItem.extend({
  cc: z.array(z.string()),
  text: z.string().nullable(),
  attachments: z.array(
    z.object({
      filename: z.string().nullable(),
      contentType: z.string(),
      size: count,
      /** Null while the file is not readable: removed, or not yet in the store. */
      url: z.string().nullable(),
    }),
  ),
  customer: z.object({ partyId: id, name: z.string().nullable(), jobId: id.nullable() }).nullable(),
});
export type EmailLogOpened = z.infer<typeof EmailLogOpened>;

export const AssignedJobCard = JobCard.extend({
  /** Why this quote is with Handy rather than the customer. */
  quoteAttention: z.enum(['held', 'approved_not_sent', 'pricing']).optional(),
  customerName: z.string(),
  assignedAt: at,
  pay: JobPayView.optional(),
  /** When the customer last agreed the work; absent with no agreement on record. */
  agreedOn: at.optional(),
  /** First day of the confirmed booking, used to order Work cards. */
  bookingDay: z.iso.date().optional(),
  /** Actual booked days; gaps are not booked. Use membership for today's work. */
  bookingDays: z.array(z.iso.date()).optional(),
  bookingSlot: z.enum(DIARY_SLOTS).optional(),
  /** The later visits accepted extra work was given, beside the booking; absent when there is none. */
  extraVisits: z
    .array(z.object({ days: z.array(z.iso.date()).min(1), slot: z.enum(DIARY_SLOTS) }))
    .optional(),
});
export type AssignedJobCard = z.infer<typeof AssignedJobCard>;

/** Everything in front of one handyman, in the order he deals with it. */
export const HandymanWorkView = z.object({
  /** Offers still open to him: not answered, not timed out. Soonest to run out first. */
  offers: z.array(OfferCard),
  /** His jobs whose quote is with the customer. */
  quoted: z.array(AssignedJobCard),
  /** His jobs the customer has accepted, before completed work enters verification. */
  booked: z.array(AssignedJobCard),
  /** Jobs whose work is done and is being checked before payment. */
  verifying: z.array(AssignedJobCard).optional(),
  completed: z.array(AssignedJobCard).optional(),
  /** Held amendments and approved quotes whose link has not left the outbound gate. */
  withDesk: z.array(AssignedJobCard).optional(),
  /** His home visits: those booked, soonest first, then those finished in the last four weeks. */
  visits: z.array(HandymanVisitCard).optional(),
  /**
   * How jobs are given out while the day packer is on (`allocation.strategy` is not `as_built`):
   * what the app's guide tells him. Absent while Handy gives jobs out as before.
   */
  jobGuide: z
    .object({
      strategy: z.enum(ALLOCATION_STRATEGY_NAMES),
      headStartMinutes: z.number().int().nonnegative(),
      /** The hand-back time a booking is made with (`picks.hand_back_minutes`), in whole minutes. */
      handBackMinutes: z.number().int().positive(),
      lateHandback: z.enum(['last_in_line', 'bar']),
    })
    .optional(),
});
export type HandymanWorkView = z.infer<typeof HandymanWorkView>;

/**
 * One job in HandyCam's Amend job list. Where and when, never what the customer pays: the card
 * carries no price, and a job's address is only here once it is booked to him.
 */
export const HandycamJob = z.object({
  jobId: id,
  title: z.string(),
  customerName: z.string(),
  /** One line, for "I'm at ...". Null while the job has no full address yet. */
  address: z.string().nullable(),
  /** The first booked day today or later; the list is in this order. */
  day: z.iso.date(),
  today: z.boolean(),
  slot: z.enum(DIARY_SLOTS),
  /** His last tap today: on my way, arrived, or complete. Null before any, and always null for a later day. */
  step: z.enum(['on_my_way', 'arrived', 'complete']).nullable(),
});
export type HandycamJob = z.infer<typeof HandycamJob>;

/**
 * One customer New quote lists: a customer of one of his jobs today or this week, at a home on record
 * for them. `fromJobId` is the job of his that names them; the new quote is for their home, not that job.
 * A name and a place, never a price.
 */
export const HandycamCustomer = z.object({
  fromJobId: id,
  customerName: z.string(),
  address: z.string(),
  day: z.iso.date(),
  today: z.boolean(),
});
export type HandycamCustomer = z.infer<typeof HandycamCustomer>;

/**
 * What HandyCam's button shows. `enabled` follows the setting `handyman.handycam`; with it off the
 * list is empty and the app draws no button.
 */
export const HandycamView = z.object({
  enabled: z.boolean(),
  jobs: z.array(HandycamJob),
  /** Whose quote New quote can be: the customers of his jobs today and this week, at a home on record. */
  customers: z.array(HandycamCustomer),
});
export type HandycamView = z.infer<typeof HandycamView>;

/**
 * A find on a job as HandyCam draws it: the screen contract's view and layout for the handyman's
 * role, already refused by the server if either carried a price or copy the role is not approved for.
 * `view` and `spec` are absent for a find Handy never prices (gas, asbestos): its safety words stay
 * on today's Found Work.
 */
export const HandycamFind = z.object({
  extraWorkId: id,
  /** He may say the reading is not right and record it again. */
  canCorrect: z.boolean(),
  /** Handy's questions, in order, while it waits for his answers. */
  questions: z.array(z.string()),
  view: ScreenView.optional(),
  spec: ViewSpec.optional(),
});
export type HandycamFind = z.infer<typeof HandycamFind>;

export const HandycamFindView = z.object({
  enabled: z.boolean(),
  find: HandycamFind.nullable(),
});
export type HandycamFindView = z.infer<typeof HandycamFindView>;

// ---------------------------------------------------------------- the job sheet

/**
 * How the person asking stands to the job. `offered`: a handyman deciding whether to take it, who
 * sees the work but not the customer or the door. `assigned`: its handyman. `desk`: staff.
 */
export const JOB_VIEWERS = ['desk', 'assigned', 'offered'] as const;
export type JobViewer = (typeof JOB_VIEWERS)[number];

export const EVENT_ACTOR_KINDS = ['person', 'agent', 'system'] as const;
export type EventActorKind = (typeof EVENT_ACTOR_KINDS)[number];

/** A move the desk has asked for on a booked job, still open: nothing has changed for the customer yet. */
export const JobMoveOpen = z.object({
  kind: z.enum(BOOKING_MOVE_KINDS),
  reason: z.enum(BOOKING_MOVE_REASONS),
  requestedAt: at,
});
export type JobMoveOpen = z.infer<typeof JobMoveOpen>;

/** The booked place as the desk sees it, with whether it may be moved and any move already asked for. */
export const JobBookingView = z.object({
  days: z.array(z.iso.date()).min(1),
  slot: z.enum(DIARY_SLOTS),
  /** Booked, not yet started, and the job still scheduled: the desk may move it. */
  movable: z.boolean(),
  /**
   * Whether the customer can be sent the link to choose another day: only a booking paid through its
   * checkout has the date picker on its quote page.
   */
  dayMovable: z.boolean(),
  move: JobMoveOpen.nullable(),
});
export type JobBookingView = z.infer<typeof JobBookingView>;

/** Where Ben moves a booked job, and why. */
export const MoveJobRequest = z.strictObject({
  to: z.enum(BOOKING_MOVE_KINDS),
  reason: z.enum(DESK_MOVE_REASONS),
});
export type MoveJobRequest = z.infer<typeof MoveJobRequest>;

/**
 * What the move did. To another handyman: `offered` to the next one, or `with_ben` when nobody could
 * be asked. To another day: `link_sent` to the customer, or `link_held` when it could not be sent and
 * is on Ben's queue. In every case the booking, its price and its deposit stand until somebody answers.
 */
export const MOVE_JOB_OUTCOMES = ['offered', 'with_ben', 'link_sent', 'link_held'] as const;
export type MoveJobOutcome = (typeof MOVE_JOB_OUTCOMES)[number];
export const MoveJobResult = z.object({
  jobId: id,
  to: z.enum(BOOKING_MOVE_KINDS),
  outcome: z.enum(MOVE_JOB_OUTCOMES),
});
export type MoveJobResult = z.infer<typeof MoveJobResult>;

/** Why a move was refused (409). */
export const MOVE_JOB_REFUSALS = ['not_booked', 'offer_open', 'not_paid_online'] as const;
export type MoveJobRefusal = (typeof MOVE_JOB_REFUSALS)[number];

/**
 * What cancelling a job did with the money (the Handy Guarantee: if we cancel, the customer gets back
 * what they paid). `refunded`: the payment provider confirmed it. `on_your_list`: it did not, so a
 * refund card for what is left is on Ben's list. `already_refunded`: earlier refunds had given back
 * everything paid. `nothing_paid`: nothing was ever paid.
 */
export const CANCEL_JOB_REFUNDS = ['refunded', 'on_your_list', 'already_refunded', 'nothing_paid'] as const;
export type CancelJobRefund = (typeof CANCEL_JOB_REFUNDS)[number];
export const CancelJobResult = z.object({
  jobId: id,
  refund: z.enum(CANCEL_JOB_REFUNDS),
  /** What the payment provider confirmed it gave back now: nothing while the refund is on Ben's list. */
  refundPence: pence,
});
export type CancelJobResult = z.infer<typeof CancelJobResult>;

/** Why a cancel was refused (409): the work has started, or the job is already over. */
export const CANCEL_JOB_REFUSALS = ['not_cancellable'] as const;
export type CancelJobRefusal = (typeof CANCEL_JOB_REFUSALS)[number];

/**
 * Whether the desk may cancel the job now: `refundPence` is what the customer would be given back,
 * what they paid less `refundedPence`, which earlier refunds gave back already.
 */
export const JobCancelView = z.object({ refundPence: pence, refundedPence: pence });
export type JobCancelView = z.infer<typeof JobCancelView>;

/** A part the extra work is priced with: its name, how many and who supplies it. Never what it costs. */
const ExtraWorkPart = z.object({
  name: z.string(),
  quantity: z.number().int().min(1),
  /** The customer supplies it, so it is not charged. */
  customerSupplies: z.literal(true).optional(),
});

/** One thing a find does to the job. `was` names the agreed line a changed one redoes. */
const ExtraWorkChange = z.object({
  change: z.enum(FOUND_WORK_CHANGES),
  title: z.string(),
  was: z.string().optional(),
});

/** The extra work nobody has answered, as the handyman sees it. It carries no customer price. */
export const JobSheetExtraWork = z.object({
  extraWorkId: id,
  status: z.enum(['pricing', 'asking', 'checking', 'held', 'proposed']),
  /** His typed words, when he gave any. Absent on extra materials raised from a receipt. */
  description: z.string().optional(),
  hasVideo: z.boolean(),
  /** He sent a voice note in place of a video. */
  hasVoice: z.boolean().optional(),
  photoCount: z.number().int().min(0),
  /** What Handy asks him about the work, waiting for his answers. */
  questions: z.array(z.string()).optional(),
  /** The operator has been asked to price it. */
  withBen: z.boolean(),
  /** He may still say the reading is not right and give it again. */
  canCorrect: z.boolean(),
  /** It names gas work, which Handy never prices. `safety` is the safety step when he told of a smell. */
  gas: z.object({ safety: z.string().optional() }).optional(),
  /** It names asbestos, which he must not disturb and Handy never prices. */
  asbestos: z.literal(true).optional(),
  /** The work as it was understood: each change, the time and pay it adds or takes off, and the parts. */
  priced: z
    .object({
      title: z.string(),
      changes: z.array(ExtraWorkChange.extend({ minutes: z.number().int().min(0) })),
      /** The job's time on site, after less before. */
      minutesChange: z.number().int(),
      parts: z.array(ExtraWorkPart),
      payChangePence: z.number().int(),
    })
    .optional(),
});
export type JobSheetExtraWork = z.infer<typeof JobSheetExtraWork>;

/** One line of the work as the customer agreed it. No price. */
export const HandymanAgreedLine = z.object({
  lineKey: z.string(),
  description: z.string(),
  minutes,
  included: z.array(z.string()),
  notIncluded: z.array(z.string()),
  /** Who brings the materials, in a sentence. Null when the quote names none for the line. */
  supply: z.string().nullable(),
  checkOnArrival: z.array(z.string()),
  /** Set when an agreement after the first added or changed the line. `was` is its earlier title. */
  changed: z.object({ on: at, added: z.boolean(), was: z.string().optional() }).optional(),
});
export type HandymanAgreedLine = z.infer<typeof HandymanAgreedLine>;

/**
 * The work the customer agreed: what they paid for, with the extra work they accepted and the options
 * they added since. Before they pay, the quote they were given. Never a draft, a held change or any
 * price.
 */
export const HandymanAgreedWork = z.object({
  /** When they last agreed it. Null while waiting, and on a booked job with no agreement on record. */
  agreedOn: at.nullable(),
  waitingForCustomer: z.boolean(),
  versionNo: z.number().int().min(1),
  lines: z.array(HandymanAgreedLine),
  /** Agreed lines a later agreement took off. */
  removed: z.array(z.object({ description: z.string(), on: at })),
});
export type HandymanAgreedWork = z.infer<typeof HandymanAgreedWork>;

/**
 * The quote and the money on a job as the desk's opened job states them. `quote` is the version
 * standing on the job's scope, drafted or sent; `leftPence` is null until there is an invoice, and
 * nothing once the job is cancelled.
 */
export const JobDeskFacts = z.object({
  quote: z
    .object({
      totalPence: z.number().int(),
      lines: z.array(z.object({ description: z.string(), pence: z.number().int() })),
      /** When its link first reached the customer. */
      sentAt: at.nullable(),
      /** When the customer first opened it: later opens are not recorded. */
      openedAt: at.nullable(),
      followUps: z.number().int().nonnegative(),
      /** Priced in the old app and never sent from here. */
      fromOldApp: z.boolean(),
    })
    .nullable(),
  /** Every version of the job's quote that reached the customer, newest first: what they agreed stays here. */
  versions: z.array(DeskQuoteRow),
  paidPence: z.number().int(),
  refundedPence: z.number().int().nonnegative(),
  leftPence: z.number().int().nullable(),
  /** Where the job is, so its address opens the home record; null while the job has no home on file. */
  home: z.object({ propertyId: id, address: z.string() }).nullable().optional(),
  /** The parts listed by merchant, with their cost before VAT beside the quote's allowance. */
  supplierOrders: DeskSupplierOrders.optional(),
});
export type JobDeskFacts = z.infer<typeof JobDeskFacts>;

export const JobSheet = z.object({
  job: JobCard,
  viewer: z.enum(JOB_VIEWERS),
  scope: z.object({
    summary: z.string().nullable(),
    version: z.number().int().min(1),
    /** Quote work before booking creates executable tasks. Time is a suggestion the handyman can edit. */
    lines: z
      .array(
        z.object({
          description: z.string(),
          minutes,
          aiMinutes: minutes.nullable(),
          assumptions: z.array(z.string()),
          notIncluded: z.array(z.string()),
        }),
      )
      .optional(),
  }),
  tasks: z.array(
    z.object({
      taskId: id,
      title: z.string(),
      trade: z.string().nullable(),
      estimatedMinutes: minutes.nullable(),
      status: z.enum(TASK_STATUSES),
    }),
  ),
  /** What to bring or pick up. */
  materials: z.array(
    z.object({
      name: z.string(),
      quantity: z.number().nonnegative().nullable(),
      unit: z.string().nullable(),
      unitCostPence: z.number().int().nonnegative().optional(),
    }),
  ),
  /**
   * A booked job sold on a scope the quote agent was unsure of: its handyman checks it, against the
   * customer's photos where there are any. Absent for anybody the job has only been offered to.
   */
  checkFirst: z.literal(true).optional(),
  /**
   * The job's photos. `url` is null when this process's store does not know the file. `taskId` is
   * set when the photo is of one task.
   */
  photos: z.array(
    z.object({
      documentId: id,
      kind: z.enum(DOCUMENT_KINDS),
      url: z.string().nullable(),
      taskId: id.optional(),
    }),
  ),
  /** The handyman's last tap, and the day he is booked. Omitted for a handyman who has only been offered the job. */
  progress: z.object({ step: z.enum(PROGRESS_STEPS), day: z.iso.date() }).optional(),
  /**
   * Set while the customer has been asked at the door for the yes to start inside her 14 days and
   * has not given it: his app tells him to wait. `customerFirstName` is what it calls her.
   */
  waitingForYes: z.strictObject({ customerFirstName: z.string() }).optional(),
  /** Extra work nobody has answered. Shown to the handyman on the job with `progress`. */
  extraWork: JobSheetExtraWork.optional(),
  /** For the job's lead alone, once there is a quote the customer has agreed or been given. */
  agreed: HandymanAgreedWork.optional(),
  /** For the job's lead alone: where to collect the parts, by merchant. Never a cost. */
  parts: z.array(PartsByMerchant).optional(),
  /** Where things are in the home and what is in it. With `visit`: the desk, and the handyman once the job is his. */
  homeFile: HomeFileView.optional(),
  /** The later visits accepted extra work was given. Shown with `progress`; absent when there is none. */
  extraVisits: z
    .array(z.object({ days: z.array(z.iso.date()).min(1), slot: z.enum(DIARY_SLOTS) }))
    .optional(),
  /**
   * Who and where. The desk always sees it. The assigned handyman sees it only once the job is
   * booked (scheduled, in progress, or being checked) and still open. Offered, he never does.
   */
  visit: z
    .object({
      customerName: z.string(),
      address: z.object({
        line1: z.string().nullable(),
        line2: z.string().nullable(),
        town: z.string().nullable(),
        postcode: z.string().nullable(),
      }),
      accessNotes: z.string().nullable(),
      parkingNotes: z.string().nullable(),
      /**
       * The customer's own number, in E.164. Only on the desk's sheet, for staff who may see it
       * (`customers.see_contact`), and only when one is on file. Never on a handyman's.
       */
      customerPhone: z.string().optional(),
      /** The office's notes on the customer, the tenant and the home, oldest first. The handyman's sheet only. */
      notes: z.array(z.object({ about: z.enum(['customer', 'home']), text: z.string(), at })).optional(),
    })
    .nullable(),
  lead: z.object({ partyId: id, name: z.string(), assignedAt: at }).nullable(),
  /**
   * What the customer wrote when they said they were not happy, once Ben has asked for it to be put
   * right and until the completion check passes. Never for a handyman who has only been offered the job.
   */
  putRight: z.object({ words: z.string() }).optional(),
  /** The booked place and any move of it. Staff only; absent for a handyman, null when nothing is booked. */
  booking: JobBookingView.nullable().optional(),
  /**
   * Whether the desk may cancel the job now: paid or booked, and before the work starts. Staff only;
   * absent for a handyman, null when it cannot be cancelled.
   */
  cancel: JobCancelView.nullable().optional(),
  /** Staff only; absent for a handyman. */
  desk: JobDeskFacts.optional(),
  /**
   * The payer's name on the job's quote and invoice, null while they are in the customer's own, and
   * why it cannot change now. Staff only; absent for a handyman.
   */
  quoteName: z
    .object({
      name: z.string().nullable(),
      organisation: z.boolean(),
      locked: z.enum(['tenant_repair', 'invoiced']).nullable(),
    })
    .optional(),
  /** Until when this job, booked to the handyman reading it, is his to hand back with no cost. Absent otherwise. */
  handBackUntil: at.optional(),
  /** The offer chain. Staff only; empty for a handyman. */
  offers: z.array(OfferTrail),
  /** What has happened to the job, oldest first, from the event record. Staff only; empty for a handyman. */
  timeline: z.array(z.object({ type: z.string(), at, actor: z.enum(EVENT_ACTOR_KINDS) })),
});
export type JobSheet = z.infer<typeof JobSheet>;

// ---------------------------------------------------------------- customer picks: instant price

/**
 * Whether a job's quote is sold at Handy's price at once, as the first available handyman, and why
 * (customer picks, 21 Nov 2026). `note` is the quote agent's reason, for Ben only.
 */
export const InstantPriceView = z.object({
  jobId: z.uuid(),
  instant: z.boolean(),
  reason: z.enum(INSTANT_PRICE_REASONS),
  note: z.string().nullable(),
  overriddenBy: z.string().nullable(),
  scopeVersion: z.number().int().nonnegative(),
  /**
   * Sold at once on a scope the quote agent was unsure of (22 Nov 2026), at the same price as a sure scope:
   * the job's photos are checked before a handyman goes. False when Ben's override decides it.
   */
  checkFirst: z.boolean(),
});
export type InstantPriceView = z.infer<typeof InstantPriceView>;

/** Ben's decision for one job: true sells at once, false guide range only, null hands it back to the verdict. */
export const InstantPriceOverrideRequest = z.strictObject({ instant: z.boolean().nullable() });
export type InstantPriceOverrideRequest = z.infer<typeof InstantPriceOverrideRequest>;

// ---------------------------------------------------------------- the desk's exceptions

/**
 * One item on Ben's queue. The kinds and their rank live in `./exceptions`. `since` is when it
 * started needing someone. The queue is ranked by `urgency` (how much is at stake), then by `since`
 * (the longest wait first when the stake is equal). `assignee` `founder` is above Ben's limit: he
 * sees it and does not decide it.
 *
 * The checkout lane raises `unallocated_payment` when money books nothing, `paid_without_date` when
 * a paid job has no date, and `held` with reason `paid_version_replaced` when a later version
 * replaces the one the customer paid for.
 */
const reasonWord = z.string().regex(/^[a-z][a-z0-9_]*$/);
const exception = {
  /** Stable for as long as the exception stands: its kind and the row it is about. */
  id: z.string().min(1),
  /** Null when there is no job yet: a failed message or call on an enquiry. */
  job: JobCard.nullable(),
  conversationId: id.nullable().optional(),
  customerName: z.string(),
  /**
   * On a tenant's repair, the landlord, who pays for the job and confirms the work. `customerName` is
   * then the tenant, whom the visit is arranged with. Absent on every other job.
   */
  payerName: z.string().optional(),
  /** The customer the card is about: Ben's desk folds one customer's cards into one stack. */
  customerPartyId: id.optional(),
  /** When that customer last wrote or rang in: a card Ben put aside comes back when this moves on. */
  customerHeardAt: at.optional(),
  since: at,
  urgency: z.number().int().min(0).max(100),
  assignee: z.enum(EXCEPTION_ASSIGNEES),
};

export const UnassignedException = z.object({
  ...exception,
  kind: z.literal('unassigned'),
  reason: z.enum(UNASSIGNED_REASONS),
  offers: z.array(OfferTrail),
  /** The job is tree work: only a qualified tree team can take it, and Ben places it. */
  treeWork: z.boolean().optional(),
  /** The business's handymen, any of whom Ben may place the job on. */
  handymen: z.array(z.object({ partyId: id, name: z.string() })),
});
export type UnassignedException = z.infer<typeof UnassignedException>;

/**
 * Extra work a handyman described that Ben is to price: Handy had no price in time, a check held it,
 * it did not cover its costs, or the handyman said twice the reading was wrong. He sets the lines
 * (`deskFoundWorkPrice`) or turns the work down.
 */
export const FoundWorkException = z.object({
  ...exception,
  kind: z.literal('found_work'),
  reason: z.enum(FOUND_WORK_BEN_REASONS),
  handymanName: z.string(),
  /** The handyman's typed words; empty when he sent only the video. */
  description: z.string(),
  video: z.object({ documentId: id, url: z.string().nullable() }).nullable(),
  /** What Handy heard said and saw on the video, once it has read it. */
  videoWords: z.string().nullable(),
  questions: z.array(z.object({ question: z.string(), answer: z.string().nullable() })),
  photos: z.array(z.object({ documentId: id, url: z.string().nullable() })),
  /** The work already agreed, which the operator may change or take off. */
  agreed: z.array(z.object({ lineKey: z.string(), title: z.string(), pricePence: z.number().int() })),
  /** The agreed lines Handy would take off outright. */
  removeLineKeys: z.array(z.string()),
  /** Handy's lines and price for it; empty while Handy has none. */
  estimate: z.array(
    z.object({
      lineKey: z.string(),
      /** The agreed line this one redoes. */
      replaces: z.string().optional(),
      title: z.string(),
      category: z.enum(JOB_CATEGORIES),
      minutes: z.number().int().nonnegative(),
      pricePence: z.number().int().nonnegative(),
      parts: z.array(z.object({ name: z.string(), quantity: z.number(), skuCode: z.string().optional() })),
    }),
  ),
});
export type FoundWorkException = z.infer<typeof FoundWorkException>;

export const OutsideGuardrailsException = z.object({
  ...exception,
  kind: z.literal('outside_guardrails'),
  /** Why it is outside: a time beyond the allowed range, a line nothing estimated, or a line he sent to Ben. */
  reason: z.enum(ENVELOPE_BREACH_KINDS),
  handymanName: z.string(),
  /**
   * The time the estimate gave, and the time the handyman asked for, on the line that left the steps.
   * Zero estimated minutes is a line nothing estimated.
   */
  estimatedMinutes: minutes,
  proposedMinutes: minutes,
  /** The server step size and count defining the allowed time range around the estimate. */
  stepMinutes: z.number().int().positive(),
  maxSteps: z.number().int().nonnegative(),
  /**
   * The lines that left his envelope, as the held quote words them: the ones Ben is to look at.
   * Absent on a card raised before lines were kept.
   */
  lines: z.array(z.string()).optional(),
});
export type OutsideGuardrailsException = z.infer<typeof OutsideGuardrailsException>;

export const ComplaintException = z.object({
  ...exception,
  kind: z.literal('complaint'),
  reason: reasonWord,
  /** What the job has had back already: a refund that takes it past £250 is the founder's. */
  refundedPence: z.number().int().nonnegative(),
  /** Why the provider did not confirm the last refund tried on it. */
  refundFailed: reasonWord.optional(),
  /**
   * A refund out with the provider whose answer is not known, one it may still confirm or one asked
   * whose answer never came: a retry is for this amount, on this card, and nothing closes it.
   */
  pendingPence: z.number().int().nonnegative().optional(),
});
export type ComplaintException = z.infer<typeof ComplaintException>;

export const RefundException = z.object({
  ...exception,
  kind: z.literal('refund'),
  amountPence: z.number().int().nonnegative(),
  /** Why the refund was asked for (`REFUND_REASONS`). */
  reason: reasonWord.optional(),
  /** Why the provider did not confirm the last refund tried on it. */
  refundFailed: reasonWord.optional(),
  /**
   * A refund out with the provider whose answer is not known, one it may still confirm or one asked
   * whose answer never came: a retry is for this amount, on this card, and nothing closes it.
   */
  pendingPence: z.number().int().nonnegative().optional(),
  /** We cancelled the job: the Handy Guarantee gives back what was paid, so it is refunded, never refused. */
  guarantee: z.literal(true).optional(),
});
export type RefundException = z.infer<typeof RefundException>;

export const UnallocatedPaymentException = z.object({
  ...exception,
  kind: z.literal('unallocated_payment'),
  amountPence: z.number().int().nonnegative(),
  /** Paid for a version of the quote whose scope has changed since: the scope needs checking. */
  needsScopeReview: z.literal(true).optional(),
  /** A refund gave back all the money held on the job, so only the scope check is left to do. */
  returned: z.literal(true).optional(),
});
export type UnallocatedPaymentException = z.infer<typeof UnallocatedPaymentException>;

export const PaidWithoutDateException = z.object({
  ...exception,
  kind: z.literal('paid_without_date'),
});
export type PaidWithoutDateException = z.infer<typeof PaidWithoutDateException>;

export const ReceiptToCheckException = z.object({
  ...exception,
  kind: z.literal('receipt_to_check'),
  /** A receipt he added on the day, with what he says he paid. Null for a receipt on the quote. */
  material: z
    .object({
      name: z.string(),
      quantity: z.number().int().positive(),
      receiptUnitPence: z.number().int().positive(),
    })
    .nullable(),
  /**
   * A signed URL for the receipt photo, minted when the queue is read. Null when the store does not
   * hold the object. Omitted by a client that has not learnt the field.
   */
  photoUrl: z.string().nullable().optional(),
  /** The photo is of a shelf price or a web page, taken at quote time: the receipt is still owed. */
  pricePhoto: z.literal(true).optional(),
});
export type ReceiptToCheckException = z.infer<typeof ReceiptToCheckException>;

export const MessageUnsentException = z.object({
  ...exception,
  kind: z.literal('message_unsent'),
  /** Why it did not arrive: a word, never the message. */
  reason: reasonWord,
  /**
   * Set on the card for a handyman whose number is not on WhatsApp. It has no job, and its
   * `customerName` is the handyman's.
   */
  handymanPartyId: id.optional(),
});
export type MessageUnsentException = z.infer<typeof MessageUnsentException>;

export const CallToReconcileException = z.object({
  ...exception,
  kind: z.literal('call_to_reconcile'),
});
export type CallToReconcileException = z.infer<typeof CallToReconcileException>;

export const BelowPaidException = z.object({
  ...exception,
  kind: z.literal('below_paid'),
  /** The total of the extra work's quote, less than what the customer had already paid. */
  proposedTotalPence: z.number().int().nonnegative(),
  paidPence: z.number().int().nonnegative(),
});
export type BelowPaidException = z.infer<typeof BelowPaidException>;

/** The weekly run could not finish a handyman's payout: the bank refused it, or sent an amount the ledger does not hold. */
export const PayoutFailedException = z.object({
  ...exception,
  kind: z.literal('payout_failed'),
  payoutId: id,
  /** Set when the payout is a home visit's; a job's is on the card's job. */
  homeVisitId: id.optional(),
  handymanName: z.string(),
  /** The bank's word for the refusal, or `unreconciled`. */
  failure: reasonWord,
  attempts: z.number().int().min(1),
  owedPence: z.number().int().nonnegative(),
  sentPence: z.number().int().nonnegative().optional(),
  postedPence: z.number().int().nonnegative().optional(),
});
export type PayoutFailedException = z.infer<typeof PayoutFailedException>;

/**
 * The case router sent a message to Ben first (PRD 2): `reason` is the escalation with the most at
 * stake, `escalations` all it named. `conversationId` is the thread to read, take over or answer.
 */
export const EscalationException = z.object({
  ...exception,
  kind: z.literal('escalation'),
  reason: z.enum(ESCALATIONS),
  escalations: z.array(z.enum(ESCALATIONS)).min(1),
  conversationId: id.nullable(),
  turnId: id.optional(),
});
export type EscalationException = z.infer<typeof EscalationException>;

/** A customer's payment failed after the checkout took it. A later success of the same stage clears it. */
export const PaymentFailedException = z.object({
  ...exception,
  kind: z.literal('payment_failed'),
  stage: z.enum(FAILED_PAYMENT_STAGES),
  amountPence: z.number().int().nonnegative(),
});
export type PaymentFailedException = z.infer<typeof PaymentFailedException>;

/** A rule over the job's money broke (`ANOMALY_CHECKS`): what the rule allows, and what the ledger holds. */
export const AnomalyException = z.object({
  ...exception,
  kind: z.literal('anomaly'),
  check: z.enum(ANOMALY_CHECKS),
  expectedPence: z.number().int().nonnegative(),
  actualPence: z.number().int().nonnegative(),
  /** The paid payout the break is about, which may be reversed from the console. */
  payoutId: id.optional(),
  /** That payout's own net and payee, read from the payout; the figures above may sum several payouts of the job. */
  payoutNetPence: z.number().int().nonnegative().optional(),
  payoutHandymanName: z.string().optional(),
});
export type AnomalyException = z.infer<typeof AnomalyException>;

/**
 * What a `completion_validation_failed` card shows besides the check's failures and the customer's
 * words, read as the card is: the money held, who did the work, who holds the job now, and the card
 * on the job that holds it.
 */
export const CompletionCard = z.object({
  /** What the held invoice still asks for. Null when the job has no invoice. */
  invoiceDuePence: pence.nullable(),
  /** What has been received for the job and not given back: the most a refund can return. */
  refundablePence: pence,
  doneBy: z.object({ name: z.string(), at }).nullable(),
  /** Whoever holds the job now, who is asked to put it right. Null when nobody does. */
  handyman: z.object({ partyId: id, name: z.string(), mobile: z.string().nullable() }).nullable(),
  /** The first other open card that holds the job's completion. */
  otherCard: z
    .object({ id: z.string().min(1), kind: z.enum(EXCEPTION_KINDS), reason: reasonWord })
    .optional(),
});
export type CompletionCard = z.infer<typeof CompletionCard>;

/** Ben's steps on a failed completion check: none of them closes the card by his word alone. */
export const CompletionAction = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('ask_handyman'),
    /** Who to give the job to first, only when nobody holds it. */
    contractorPartyId: id.optional(),
  }),
  z.strictObject({ action: z.literal('check') }),
  z.strictObject({
    action: z.literal('refund'),
    amountPence: z.number().int().positive(),
    reason: z.enum(REFUND_REASONS),
  }),
]);
export type CompletionAction = z.infer<typeof CompletionAction>;

export const CompletionActionResult = z.discriminatedUnion('outcome', [
  /** The handyman has been told. */
  z.object({ outcome: z.literal('asked') }),
  /** The check ran. `failures` is empty when it passed and the invoice goes. */
  z.object({ outcome: z.literal('checked'), failures: z.array(z.string()) }),
  z.object({ outcome: z.literal('refunded') }),
  /** Over the limit: the refund is on the founder's queue and nothing has gone back yet. */
  z.object({ outcome: z.literal('with_founder') }),
]);
export type CompletionActionResult = z.infer<typeof CompletionActionResult>;

/** The quote on a `quote_not_sent` card, as it stands now. `pence` is what the quote asks for a line. */
export const UnsentQuote = z.object({
  draftedAt: z.iso.datetime(),
  state: z.enum(UNSENT_QUOTE_STATES),
  totalPence: z.number().int(),
  lines: z.array(z.object({ description: z.string(), pence: z.number().int() })),
  /** What the draft could not settle: its price may rest on an answer nobody has. */
  openQuestions: z.array(z.string()).optional(),
  /** The handyman who holds the job: sending puts his approval aside. */
  handymanName: z.string().optional(),
});
export type UnsentQuote = z.infer<typeof UnsentQuote>;

export const HeldException = z.object({
  ...exception,
  kind: z.literal('held'),
  /** On a Gas Safe card to check: the handyman whose card it is. */
  handymanPartyId: z.string().optional(),
  commercialPullback: EXCEPTION_CONTEXT.held.shape.commercialPullback,
  /** The hold's reason: a word of the desk's hold vocabulary (`refund_request`). Never a person's words. */
  reason: reasonWord,
  handymen: UnassignedException.shape.handymen.optional(),
  completionFailures: z.array(z.string()).optional(),
  completionReason: z.string().nullable().optional(),
  completion: CompletionCard.optional(),
  reviewDueAt: z.iso.datetime().optional(),
  callback: z.object({ startsAt: z.iso.datetime(), endsAt: z.iso.datetime() }).optional(),
  /** Ben's call to a new lead (`call_task`, PRD requirement 5): when it is due, and what came with the lead. */
  callTask: z
    .object({
      dueAt: z.iso.datetime(),
      outOfHours: z.boolean(),
      mediaCount: z.number().int().min(0),
      formFields: z.array(z.string()),
      firstTurnId: id.optional(),
      conversationId: id,
      customerPartyId: id,
      contact: z.array(z.object({ kind: z.string(), value: z.string() })),
      message: z.string(),
      media: z.array(z.object({ documentId: id, url: z.string().nullable() })),
    })
    .optional(),
  /** The video of what is left to fix that a night visit's handyman filed (`night_visit_more`); `url` is null when the store does not hold it. */
  nightVisitVideo: z.object({ documentId: id, url: z.string().nullable() }).optional(),
  /** The home visit a card is about: it has no job. */
  homeVisit: z
    .object({ visitId: id, landlordId: id, address: z.string(), day: z.iso.date().nullable() })
    .optional(),
  /** The handyman needs to see the job before he quotes it (`visit_needed`): why, and the line it is about. */
  visit: z.object({ why: z.enum(VISIT_REASONS), lineDescription: z.string().optional() }).optional(),
  /** The card is about a repair a tenant reported, whose days are the tenant's (`no_bookable_dates`). */
  tenantsRepair: z.boolean().optional(),
  /** The customer was told their price was coming and it cannot go (`quote_wait`): since when, and why. */
  quoteWait: z
    .object({ waitingSince: z.iso.datetime(), why: z.enum(UNSENT_QUOTE_STATES).optional() })
    .optional(),
  /**
   * A quote drafted and never sent (`quote_not_sent`): what it holds, and whether it can still go.
   * Absent once the quote is sent or closed.
   */
  unsentQuote: UnsentQuote.optional(),
  /** A price waiting for Ben before it goes (`quote_review`): why, and the draft. */
  review: z
    .object({
      versionId: id,
      reasons: z.array(z.enum(QUOTE_REVIEW_REASONS)),
      /** What the customer pays booking this price now with the lines its total counts. */
      totalPence: pence,
      /** The most they would pay keeping dearer either-or options; absent where no choice costs more. */
      dearestTotalPence: pence.optional(),
      /** A tenant's repair whose tenant has not said when they are in: a passed price waits for it. */
      awaitingTenantDays: z.boolean().optional(),
      lines: z.array(z.object({ lineKey: z.string(), description: z.string(), minutes, pence })),
    })
    .optional(),
  /** What was said on the call a call card is about (`withheld_call`, `call_on_handyman_job`), once transcribed. */
  callWords: z.string().optional(),
  /** The chat so far, as it stood when the call a `call_thread` card is about started: oldest first. */
  callThread: z
    .array(z.object({ from: z.enum(['customer', 'us']), at: z.string(), text: z.string() }))
    .optional(),
  /** On a `call_thread` card: the one thing the quote gate still needs, when scoping took the staff-call route (HAO-1988). */
  callGap: z.object({ key: z.string().min(1), detail: z.string().min(1) }).optional(),
  /** On a `call_thread` card: the call we placed is waiting for Ready, and Ring me now rings the office for it. */
  callWaiting: z.object({ bridgeId: id }).optional(),
  leadFlagNotes: z.array(z.string()).optional(),
  economics: EXCEPTION_CONTEXT.held.shape.economics,
  /** The desk's models are refusing every call (`desk_model_unavailable`): the refusal's status and how many conversations wait on it. */
  deskModel: EXCEPTION_CONTEXT.held.shape.deskModel,
  /** The customer's message a `which_job` item holds: read it with `deskHeldTurn`, route it with `deskRouteHeldTurn`. */
  turnId: id.optional(),
  recovery: z
    .object({
      ...CommunicationRecovery.shape,
      conversationId: id,
      customerPartyId: id,
      request: z.string(),
      /** On a `quote_frozen` card: the other changes held on the quote, which closing the card settles too. */
      alsoAsked: z.array(z.string()).optional(),
      /** The number or email address Ben may close this card as spam for, ignoring what it sends later. */
      senderToIgnore: z.string().optional(),
      originalMessage: z.string().nullable(),
      outgoingMessage: z.string().nullable(),
      outgoingStatus: z.enum(TURN_STATUSES).nullable(),
      reason: z.string().nullable(),
      evidence: z.array(z.string()),
      control: z.enum(CONVERSATION_CONTROLS),
      contactStopped: z.boolean(),
      closureProposed: z.boolean().optional(),
      /** A reply the autonomy ladder holds for approval: approved, it is sent as written (`outgoingMessage`). */
      sendProposed: z.boolean().optional(),
      /** The channel a held reply goes on when approved. */
      sendChannel: z.enum(MESSAGE_CHANNELS).optional(),
      notification: z.literal('not_recorded'),
      acknowledgement: z.literal('not_recorded'),
    })
    .optional(),
});
export type HeldException = z.infer<typeof HeldException>;

export const ExceptionItem = z.discriminatedUnion('kind', [
  UnassignedException,
  OutsideGuardrailsException,
  ComplaintException,
  RefundException,
  FoundWorkException,
  UnallocatedPaymentException,
  PaidWithoutDateException,
  ReceiptToCheckException,
  MessageUnsentException,
  CallToReconcileException,
  BelowPaidException,
  PayoutFailedException,
  EscalationException,
  PaymentFailedException,
  AnomalyException,
  HeldException,
]);
export type ExceptionItem = z.infer<typeof ExceptionItem>;

/** What a card is about, named: its job, or the home visit a card without one is for. */
export const exceptionTitle = (item: ExceptionItem): string | undefined =>
  item.job?.title ??
  (item.kind === 'held' && item.homeVisit ? `Home visit: ${item.homeVisit.address}` : undefined);

/**
 * The exceptions queue, ranked: the first item is the one to deal with first.
 * `runningFine` is how many open jobs are not in this list. Absent when the caller did not count them.
 */
export const ExceptionsView = z.object({
  items: z.array(ExceptionItem),
  /**
   * What Ben may choose to refund on a job without the founder: the business's refund limit. A refund
   * the Handy Guarantee owes because the desk cancelled the job is outside it.
   */
  refundLimitPence: z.number().int().nonnegative().optional(),
  runningFine: z.number().int().nonnegative().optional(),
  leads: z
    .array(
      z.object({
        conversationId: id,
        customerName: z.string(),
        firstInboundAt: z.iso.datetime(),
        firstHumanContactAt: z.iso.datetime().nullable(),
        elapsedMinutes: z.number().int().nonnegative(),
        workingMinutes: z.number().int().nonnegative(),
        overdue: z.boolean(),
      }),
    )
    .optional(),
});
export type ExceptionsView = z.infer<typeof ExceptionsView>;

/** What resolving or reassigning an exception answers. */
export const ExceptionActionResult = z.object({
  id: z.string().min(1),
  /**
   * `reoffered`: a handyman has the offer now. `escalated`: there was nobody new, and the card stays.
   * `held`: the next handyman has opened no working days, so the job waits for his, unsent.
   */
  outcome: z.enum(['resolved', 'reassigned', 'assigned', 'reoffered', 'escalated', 'held']),
});
export type ExceptionActionResult = z.infer<typeof ExceptionActionResult>;

/** Facts Ben confirms on the live call; a fit decision never promises a price or a diary slot. */
export const BenCallFacts = z.strictObject({
  name: z.string().trim().min(1).max(120),
  postcode: z.string().trim().max(12),
  job: z.string().trim().min(1).max(500),
  fit: z.enum(['clear', 'uncertain', 'not_fit']),
  /**
   * The time the customer asked on the call to be rung, in their own words ("after 5"). A note for
   * whoever rings next: no message carries it and no call is booked from it.
   */
  ringAt: z.string().trim().min(1).max(120).optional(),
});
export type BenCallFacts = z.infer<typeof BenCallFacts>;
export const BenCallsView = z.object({
  items: z.array(
    z.object({
      bridgeId: id,
      status: z.string(),
      facts: BenCallFacts.extend({ name: z.string(), job: z.string() }),
    }),
  ),
});

// ---------------------------------------------------------------- the desk's jobs

/** What marks a job as one for Ben to keep an eye on (ruling 159): a badge, never a notification (ruling 251). */
export const KEEP_AN_EYE_REASONS = ['big', 'complex', 'commercial'] as const;
export type KeepAnEyeReason = (typeof KEEP_AN_EYE_REASONS)[number];

export const DeskJobCard = JobCard.extend({
  /** Absent when nothing marks the job, and on a finished one. */
  keepAnEye: z.array(z.enum(KEEP_AN_EYE_REASONS)).min(1).optional(),
  customerName: z.string(),
  /** Whose job it is: the person a verified erasure request is carried out for. */
  customerPartyId: id,
  /** The handyman who holds the job; null while nobody does. */
  leadName: z.string().nullable(),
  /**
   * The customer's own number, in E.164, for staff who may see it (`customers.see_contact`).
   * Absent for anyone else, and when no number is on file.
   */
  customerPhone: z.string().optional(),
  /** The last message or call either way with the customer; absent where there has been none. */
  lastContactAt: at.optional(),
});
export type DeskJobCard = z.infer<typeof DeskJobCard>;

/** Every open job in the business, newest first. Read-only. */
export const DeskJobsView = z.object({ jobs: z.array(DeskJobCard) });
export type DeskJobsView = z.infer<typeof DeskJobsView>;

/** A job a figure on the founder's view opens. The title is the work, never a contact detail. */
const JobRef = z.object({ jobId: id, title: z.string() });
export type JobRef = z.infer<typeof JobRef>;

/**
 * Ben's 8am brief, as the desk shows it. `available` is false before 08:00 Europe/London: there is
 * no brief yet, and the queue is still there. Once it is open, the lines are that morning's words
 * and `items` is the queue in the queue's order, so the message and the list agree. Nothing here
 * is sent; a message leaves only through the outbound gate.
 */
export const DeskBriefView = z.object({
  available: z.boolean(),
  /** The London date the brief is for. */
  day: z.iso.date(),
  /** When today's brief opens. Present only while it has not. */
  opensAt: at.optional(),
  needsYou: z.number().int().nonnegative(),
  runningFine: z.number().int().nonnegative(),
  /** The short lines, in order. Empty before 8am. */
  lines: z.array(z.string()),
  overnight: z.object({
    enquiries: z.number().int().nonnegative(),
    scoped: z.number().int().nonnegative(),
    waiting: z.number().int().nonnegative(),
  }),
  today: z.object({
    jobs: z.number().int().nonnegative(),
    everyOneHasAHandyman: z.boolean(),
    /** Landlords' home visits booked today, absent when none. None of them is one of the `jobs`. */
    homeVisits: z.number().int().nonnegative().optional(),
  }),
  items: z.array(
    z.object({
      id: z.string().min(1),
      kind: z.enum(EXCEPTION_KINDS),
      title: z.string(),
      assignee: z.enum(EXCEPTION_ASSIGNEES),
    }),
  ),
});
export type DeskBriefView = z.infer<typeof DeskBriefView>;

/**
 * The handymen the desk can offer work to, and the ones whose work Ben has stopped (`active` false).
 * `applied` has the role and no profile yet; `onboarded` has a profile. Identity and insurance are
 * false when this record does not hold the document.
 */
export const DeskHandyman = z.object({
  partyId: id,
  name: z.string(),
  stage: z.enum(['applied', 'onboarded']),
  /** He holds the handyman's role: he can be offered work, sign in, and his number reaches him. */
  active: z.boolean(),
  /** His own mobile and email as the business holds them; null when it holds none. */
  mobile: z.string().nullable(),
  email: z.string().nullable(),
  /** What the matcher reads: his trades, his base's postcode as Ben gave it, how far he travels. */
  skills: z.array(z.string()),
  basePostcode: z.string().nullable(),
  basePoint: z
    .object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) })
    .nullable(),
  radiusMiles: z.number().nullable(),
  /** His own rates; null when his quotes are priced at the business's. */
  rates: HandymanRates.nullable(),
  /** His sign-in: where his invitation stands, and when the live one runs out. */
  login: z.object({ state: z.enum(HANDYMAN_LOGIN_STATES), expiresAt: at.nullable() }),
  identityOnFile: z.boolean(),
  insuranceOnFile: z.boolean(),
  insuranceExpiresOn: z.iso.date().nullable(),
  /**
   * Ben's vetting for customer picks (`deskHandymanVetting`): when he approved him, and the last day
   * his insurance covers. He is shown and alerted to jobs only while he is approved and that day has
   * not passed; null is not approved, and no insurance date on record.
   */
  approvedAt: at.nullable(),
  insuredUntil: z.iso.date().nullable(),
  /** His name and address for paperwork are on record: what a verification is recorded against. */
  taxProfileOnFile: z.boolean(),
  /** HMRC's latest answer about him; null when he has never been verified, and cannot be paid. */
  cis: z
    .object({
      cisStatus: z.enum(CIS_STATUSES),
      rateBps: z.number().int().min(0).max(10_000),
      verifiedOn: z.iso.date(),
      source: z.enum(CIS_VERIFICATION_SOURCES),
    })
    .nullable(),
  /** The banks that know him as a payee, and since when. Never his account number. */
  payoutRecipients: z.array(z.object({ provider: z.enum(BANK_PAYOUT_PROVIDERS), since: at })),
  /**
   * The business's number his customers see for him and reach him on (PRD requirement 18); null
   * until Ben gives him one, and then none of his jobs is masked.
   */
  maskedNumber: z.string().nullable(),
  /** The sub-categories he has answered yes to: what Ben can take away. */
  abilityYes: z.array(z.enum(JOB_SUBCATEGORIES)),
  /** A signed URL for his quote-page photo; null when he has none. */
  photoUrl: z.string().nullable(),
  /** A signed URL for each quote-page scene he has (`HANDYMAN_SCENE_SLOTS`); a slot is absent while unset. */
  sceneUrls: z.partialRecord(z.enum(HANDYMAN_SCENE_SLOTS), z.string()).optional(),
  /** His quote-page introduction; null when he has none. */
  intro: z.string().nullable(),
  /** What his profile still lacks (`HANDYMAN_PROFILE_GAPS`), in that order; empty when complete. */
  profileGaps: z.array(z.enum(HANDYMAN_PROFILE_GAPS)),
});
export type DeskHandyman = z.infer<typeof DeskHandyman>;

export const DeskHandymenView = z.object({
  people: z.array(DeskHandyman),
  /** The business's pool numbers no handyman holds: what Ben can give one. */
  spareMaskedNumbers: z.array(z.string()),
});
export type DeskHandymenView = z.infer<typeof DeskHandymenView>;

/**
 * One customer as the desk sees them: how to reach them, their jobs, and what has happened across
 * all of those jobs, newest first. The timeline carries event types and times, never a person's words.
 */
/**
 * What became of a message, where the event's type alone does not say. A message of theirs: they
 * wrote or rang. One of ours: the first to them (`we_wrote`), a reply, or one that did not or may
 * not have arrived. A settled message of theirs: what the desk did when it did not simply answer.
 */
export const DESK_MESSAGE_OUTCOMES = [
  'wrote',
  'called',
  'we_called',
  'we_wrote',
  'we_replied',
  'not_sent',
  'send_unknown',
  'sending',
  'read_as_not_a_customer',
  'read_as_not_a_job',
  'stopped_unread',
  'no_reply_needed',
  'no_reply_sent',
  'passed_to_handyman',
  'desk_failed',
] as const;
export type DeskMessageOutcome = (typeof DESK_MESSAGE_OUTCOMES)[number];

/** The staff route to an invoice's PDF. A file, so apart from `API_ROUTES`; asks `desk.view_all`. */
export const DESK_INVOICE_PDF_PATH = '/v1/desk/invoices/:invoiceId/pdf';

export const DeskCustomerView = z.object({
  partyId: id,
  name: z.string(),
  /** How they can be reached, the best first. */
  contact: z.array(z.object({ kind: z.string(), value: z.string() })),
  /**
   * Their spam tick, once they have been tagged or listed: whether their messages are ignored now,
   * which of their addresses, and since when it has stood so.
   */
  spam: z.object({ ticked: z.boolean(), addresses: z.array(z.string()).min(1), since: at }).optional(),
  jobs: z.array(
    z.object({
      jobId: id,
      title: z.string(),
      stage: z.enum(JOB_STAGES),
      createdAt: at,
      address: z.string().nullable(),
      /** The home record the address opens; null where the job has no home on file. */
      propertyId: id.nullable(),
      bookedDay: z.iso.date().nullable(),
      handyman: z.string().nullable(),
      /** What they paid for the job comes to. Null until they have, and on a job someone else pays for. */
      acceptedPence: z.number().int().nullable(),
    }),
  ),
  /** What they owe across their open invoices, and what they have paid in all. */
  money: z.object({ owedPence: z.number().int(), paidPence: z.number().int() }),
  /** The tool character and level Ben's card shows; display only. Absent on an older response. */
  character: CustomerCharacterView.optional(),
  /** Set while they have asked us to stop contacting them. */
  stopContact: z.object({ since: at, scopes: z.array(z.enum(CONSENT_SCOPES)).min(1) }).nullable(),
  /** How their first message or call reached us, and when. */
  firstContact: z.object({ channel: z.enum(CHANNELS), at }).nullable(),
  /** Every quote they have had, newest first. A job someone else pays for shows none. */
  quotes: z.array(DeskQuoteRow),
  /** Every invoice made out to them, newest first. */
  invoices: z.array(DeskInvoiceRow),
  /**
   * Set while the desk's reading is that they are no customer: no job, nothing sent to them, and
   * their last settled message was read as spam or a sales pitch, stopped before it was read, or
   * otherwise read as not from a customer.
   */
  notCustomer: z.enum(['spam', 'stopped', 'other']).nullable(),
  /** The newest events, the record's own bookkeeping left out. */
  timeline: z.array(
    z.object({
      id,
      type: z.string(),
      at,
      /** Who did it: this person, one of the business's staff or handymen, another person, or the system. */
      by: z.enum(['them', 'staff', 'handyman', 'someone', 'agent', 'system']),
      outcome: z.enum(DESK_MESSAGE_OUTCOMES).nullable(),
      /** The job it happened on, when it was about one. */
      jobId: id.nullable(),
      /** The sum and invoice a payment or invoice line is about, and the price a sent quote line carried. */
      amountPence: z.number().int().optional(),
      invoiceNumber: z.number().int().optional(),
      versionNo: z.number().int().optional(),
    }),
  ),
  /** How many events there are to show, the ones past `timeline` included. */
  total: z.number().int().nonnegative(),
});
export type DeskCustomerView = z.infer<typeof DeskCustomerView>;

/** A time of day on the 24-hour clock, 'HH:MM'. */
const timeOfDay = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/);

/**
 * Where a day of a handyman's diary stands, as the one resolver reads it: why it is open (his typed
 * day, his standing week), or why not (past, no longer working with us, blocked by the business, a
 * day off, a bank holiday, nothing opens it).
 */
export const DIARY_DAY_BASES = [
  'typed_day',
  'standing_pattern',
  'holiday',
  'nothing',
  'past',
  'not_engaged',
  'blocked',
  'bank_holiday',
] as const;
export type DiaryDayBasis = (typeof DIARY_DAY_BASES)[number];

/**
 * The state of a standing week: `published` offers days; `lapsed` has days whose confirmation is too
 * old, and none still open; `unconfirmed` has days nobody has vouched for, so nothing is offered;
 * `switched_off` has every day off; `never_published` has none; `retired` belongs to someone who no
 * longer works with us.
 */
export const STANDING_WEEK_STATES = [
  'published',
  'lapsed',
  'unconfirmed',
  'switched_off',
  'never_published',
  'retired',
] as const;
export type StandingWeekState = (typeof STANDING_WEEK_STATES)[number];

/**
 * Held for a paid flexible job nobody has picked: the handyman whose diary holds it may shut the time
 * too, and Handy moves the hold whichever he chooses for any other work there (`clashes`).
 * Absent on any other work.
 */
const movableHold = z.literal(true).optional();

/**
 * One handyman's diary as whoever keeps it sees it (PRD requirement 15's diary capacity): his standing
 * week with who vouched for each day, the days typed in from today, and the next fortnight as
 * customers will be offered it. `vouchedBy` is a person's name, or null for a day nobody has vouched
 * for; "Handy" stands for a system that wrote it.
 */
export const HandymanAvailabilityView = z.object({
  partyId: id,
  name: z.string(),
  state: z.enum(STANDING_WEEK_STATES),
  week: z.array(
    z.object({
      /** 0 is Sunday, 6 is Saturday. */
      dayOfWeek: z.number().int().min(0).max(6),
      isActive: z.boolean(),
      /** The weekday's evening, apart from its daytime (`isActive`). */
      evening: z.boolean(),
      startTime: timeOfDay,
      endTime: timeOfDay,
      vouchedBy: z.string().nullable(),
      vouchedAt: at.nullable(),
      /** Confirmed too long ago: customers are not offered this weekday until it is confirmed again. */
      lapsed: z.boolean(),
    }),
  ),
  /** The days typed in from today on: a day off, a one-off day with its hours, or an evening. */
  typedDays: z.array(
    z.object({
      day: z.iso.date(),
      isAvailable: z.boolean(),
      evening: z.boolean(),
      startTime: timeOfDay.nullable(),
      endTime: timeOfDay.nullable(),
      setBy: z.string(),
      setAt: at,
    }),
  ),
  /** The nights from today he is on call for out-of-hours emergencies, soonest first (call-out pay only). */
  onCallNights: z.array(z.iso.date()),
  /**
   * From today, the days as the resolver reads them: the minutes still free in each half and in the
   * evening. `offered`, `basis` and the hours are the daytime's, which is what customers are offered.
   */
  diary: z.array(
    z.object({
      day: z.iso.date(),
      offered: z.boolean(),
      basis: z.enum(DIARY_DAY_BASES),
      startTime: timeOfDay.nullable(),
      endTime: timeOfDay.nullable(),
      morningMinutes: z.number().int().nonnegative(),
      afternoonMinutes: z.number().int().nonnegative(),
      eveningMinutes: z.number().int().nonnegative(),
    }),
  ),
  /**
   * The Handy work booked or held on his days from this week's Monday through the fortnight shown: one
   * row a day a job takes, at its start on the UK wall clock and for the minutes it takes that day.
   * The job's title and area, never a door.
   */
  bookings: z.array(
    z.object({
      jobId: id,
      title: z.string(),
      area: z.string().nullable(),
      day: z.iso.date(),
      startTime: timeOfDay,
      minutes: z.number().int().positive(),
      /**
       * `confirmed` is booked. `to_claim` is held for a paid job no handyman has claimed: not this
       * handyman's work yet. `held` is any other live hold (`BOOKING_STATUSES`).
       */
      status: z.enum(['held', 'confirmed', 'to_claim']),
      movable: movableHold,
    }),
  ),
  /** The home visits on those days, booked or finished, a row each, placed as `bookings` are. */
  homeVisits: z
    .array(
      z.object({
        visitId: id,
        landlordId: id,
        area: z.string().nullable(),
        day: z.iso.date(),
        startTime: timeOfDay,
        minutes: z.number().int().positive(),
      }),
    )
    .optional(),
});
export type HandymanAvailabilityView = z.infer<typeof HandymanAvailabilityView>;

/**
 * A change to a handyman's diary, made and vouched for by whoever sends it. `week` sets weekdays of
 * the standing week (switching one off keeps its hours); `days` types days in, from today on (a day
 * off has no hours; a one-off working day has its hours); `clearDays` takes typed days back, so the
 * standing week decides them again. A day is named once.
 *
 * `evening` is the evening's own switch. A weekday written without it keeps its own. A typed working
 * day without it keeps the evening the date has now; a day typed off without it takes the evening
 * too. A typed day that names only its `evening` leaves the daytime as the date now stands.
 */
export const AvailabilityChangeRequest = z
  .strictObject({
    week: z
      .array(
        z.strictObject({
          dayOfWeek: z.number().int().min(0).max(6),
          isActive: z.boolean(),
          evening: z.boolean().optional(),
          startTime: timeOfDay,
          endTime: timeOfDay,
        }),
      )
      .max(7)
      .optional(),
    days: z
      .array(
        z.strictObject({
          day: z.iso.date(),
          isAvailable: z.boolean().optional(),
          evening: z.boolean().optional(),
          startTime: timeOfDay.optional(),
          endTime: timeOfDay.optional(),
        }),
      )
      .max(92)
      .optional(),
    clearDays: z.array(z.iso.date()).max(92).optional(),
    /**
     * Nights to mark on call or take back, by the day each begins on, from today on. A night is
     * named once. It shuts nothing in the diary, so it never clashes with work.
     */
    onCall: z
      .array(z.strictObject({ night: z.iso.date(), onCall: z.boolean() }))
      .max(92)
      .optional(),
    /**
     * What to do with Handy work on a day the change shuts (captain, 25 Oct 2026: never silent).
     * `keep`: he still does it, and the day is shut to anything new. `move`: its customer is sent the
     * date picker to choose another day (ruling 252). Absent, a change that shuts a day with work on
     * it is not written: the answer names the work, for a person to choose. Whatever this says, a
     * handyman's own change is not written when it would shut a day held for a job nobody has claimed
     * (`to_claim`, `awaiting_payment`), or close its held half with a typed day's hours: only
     * `diaries.manage` decides that. A `movable` hold is the exception: `move` saves it, and so does
     * `keep` where the change also shuts other work, which is kept while the hold still moves.
     */
    clashes: z.enum(['keep', 'move']).optional(),
  })
  .refine(
    (change) =>
      Boolean(
        change.week?.length || change.days?.length || change.clearDays?.length || change.onCall?.length,
      ),
    {
      message: 'a change names at least one weekday, day or night',
    },
  );
export type AvailabilityChangeRequest = z.infer<typeof AvailabilityChangeRequest>;

/** Handy work on a day a diary change would shut: the job, its first such day and its place. */
export const AvailabilityClash = z.object({
  jobId: id,
  title: z.string(),
  day: z.iso.date(),
  slot: z.enum(DIARY_SLOTS),
  /**
   * `confirmed` is booked. `to_claim` is held for a paid job no handyman has claimed, and
   * `awaiting_payment` while a customer pays for a job that is then to be claimed: neither is this
   * handyman's work. `held` is any other live hold (`BOOKING_STATUSES`).
   */
  status: z.enum(['held', 'confirmed', 'to_claim', 'awaiting_payment']),
  movable: movableHold,
});
export type AvailabilityClash = z.infer<typeof AvailabilityClash>;

/**
 * The answer to a diary change. `saved` false: nothing was written, because the change would shut a
 * day with Handy work on it (`clashes`) and did not say whether to keep or move it, or because that
 * work is a job nobody has claimed and the handyman asking may not shut its day, or may only by
 * saying what to do (`movable`). `saved` true:
 * the change is written; `clashes` names the work it shut a day under, and was kept or sent to Ben.
 */
export const AvailabilityChangeView = z.object({
  saved: z.boolean(),
  clashes: z.array(AvailabilityClash),
  diary: HandymanAvailabilityView,
});
export type AvailabilityChangeView = z.infer<typeof AvailabilityChangeView>;

const Count = z.object({
  count: z.number().int().nonnegative(),
  jobs: z.array(JobRef),
});

/** A share. `rate` is null when there is nothing to divide by. `jobs` are the ones in the numerator. */
const Rate = z.object({
  rate: z.number().min(0).max(1).nullable(),
  numerator: z.number().int().nonnegative(),
  denominator: z.number().int().nonnegative(),
  jobs: z.array(JobRef),
});

/** A typical duration, in seconds. Null when it cannot be counted. */
const Typical = z.object({
  seconds: z.number().int().nonnegative().nullable(),
  jobs: z.array(JobRef),
});

/** The founder funnel's steps, in the order a job meets them. */
export const FOUNDER_FUNNEL_STEPS = [
  'Enquiries',
  'Scoped',
  'Quote sent',
  'Opened',
  'Book tapped',
  'Accepted',
  'Booked',
] as const;

const FunnelRow = z.object({
  label: z.enum(FOUNDER_FUNNEL_STEPS),
  count: z.number().int().nonnegative(),
  jobs: z.array(JobRef),
});

/**
 * One closed week, Monday to Sunday, London. Counts are of what had happened by the end of that
 * week, so a later week does not change them. A figure that cannot be counted has a null rate or
 * duration rather than a guess.
 */
export const FounderWeek = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  /**
   * The share the Vision is judged by: of the jobs fully paid in the week (their invoice was paid in
   * it), those nobody touched. A job is touched by a card raised on it or its conversation, a person
   * taking the conversation, or a person's own reply, at any time before that payment. Closed weeks
   * stay fixed because the cutoff is the job's own payment. `jobs` are the untouched ones.
   */
  untouched: Rate,
  /** The paid jobs that were touched, each with who touched it (a card, or a person) and why. */
  touched: z.array(
    z.object({
      jobId: id,
      title: z.string(),
      touches: z.array(
        z.object({
          by: z.enum(['card', 'person']),
          why: z.enum([...EXCEPTION_KINDS, 'took_thread', 'replied']),
          /** The card's recorded reason, where the desk names a kind by it (an escalation for a complaint). */
          reason: z.string().optional(),
        }),
      ),
    }),
  ),
  enquiries: Count,
  /** Of the week's jobs whose quote was sent, how many were booked. */
  quoteToBooking: Rate,
  firstReply: Typical,
  enquiryToQuote: Typical,
  funnel: z.array(FunnelRow),
  largestDrop: z
    .object({
      from: z.string(),
      to: z.string(),
      count: z.number().int().positive(),
      jobs: z.array(JobRef),
    })
    .nullable(),
  /** The same steps for the jobs whose first inbound message came on each channel. */
  channels: z.array(z.object({ channel: z.enum(CHANNELS), funnel: z.array(FunnelRow) })),
  handymen: z.object({
    firstTook: Rate,
    typicalAnswer: Typical,
    draftedAsIs: Rate,
    /**
     * Quotes that first went to the customer that week with no photo or video from them: the
     * measure of how often a quote is priced from the description alone.
     */
    sentWithoutMedia: Rate,
    neededBen: Count,
  }),
  /**
   * Flexible bookings ("Let us pick"): those paid for in the week, and the days handymen picked for
   * flexible jobs in it.
   */
  flexible: z.object({ booked: Count, picked: Count }),
  /**
   * Quotes of the ring line or more approved in the week, one per job, and how many of each were paid.
   * `rung` and `notRung` are the customers a ring fell due for, by whether Ben rang; `rest` are the
   * quotes no ring fell due for (they paid at once, or never hesitated). `linePence` is 0 while Ben
   * rings nobody.
   */
  ring: z.object({
    linePence: z.number().int().nonnegative(),
    rung: z.object({ quotes: z.number().int().nonnegative(), paid: z.number().int().nonnegative() }),
    notRung: z.object({ quotes: z.number().int().nonnegative(), paid: z.number().int().nonnegative() }),
    rest: z.object({ quotes: z.number().int().nonnegative(), paid: z.number().int().nonnegative() }),
  }),
});
export type FounderWeek = z.infer<typeof FounderWeek>;

/**
 * One closed month. `available` false is a figure this record cannot count: `count` is then null
 * and nothing is invented in its place. `people` is set for the roster; `jobs` for the work.
 */
const FounderFigure = z.object({
  available: z.boolean(),
  count: z.number().int().nonnegative().nullable(),
  jobs: z.array(JobRef),
  people: z.array(z.object({ partyId: id, name: z.string() })),
});

export const FounderMonth = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  reviews: FounderFigure,
  rework: FounderFigure,
  repeatCustomers: FounderFigure,
  roster: FounderFigure,
  rosterNew: FounderFigure,
});
export type FounderMonth = z.infer<typeof FounderMonth>;

/**
 * Bookings of the quote links opened in the last `BOOKINGS_WINDOW_DAYS` days, by customer group and
 * way to book. A group is a closed word (`unknown` when the desk has not read it, `none` for price
 * focus), or a postcode district for `area`. `low` and `high` are the 95% range of the booked share (Wilson), so a small
 * group reads as the guess it is; both are null with nothing opened. Counts are of jobs, except `ways`,
 * which counts checkouts opened with each way; the record holds ids and closed words only.
 */
export const BOOKINGS_WINDOW_DAYS = 90;
/**
 * `offer` groups by the seasonal offer a job came from (its name), or `No offer`. `worries` groups by
 * each worry the desk read from what the customer wrote (`none` when it read none): a customer with
 * two worries is counted in both groups, so its groups add up to more than the jobs opened.
 */
export const BOOKING_DIMENSIONS = [
  'property',
  'urgency',
  'priceFocus',
  'worries',
  'area',
  'channel',
  'offer',
] as const;
const BookedShare = z.object({
  opened: z.number().int().nonnegative(),
  booked: z.number().int().nonnegative(),
  rate: z.number().min(0).max(1).nullable(),
  low: z.number().min(0).max(1).nullable(),
  high: z.number().min(0).max(1).nullable(),
});
/**
 * Today's tailoring against the standard version (HAO-1096): quoted customers placed in each version,
 * and how many booked, counted from the moment the test began, not over the 90-day window above.
 */
const TailoredAgainstStandardGroup = BookedShare.extend({
  /** Customers who opened their quote link. */
  quoteOpened: z.number().int().nonnegative(),
  /** Customers who tapped Book. */
  bookTapped: z.number().int().nonnegative(),
  /** Customers who wrote back within a day of the quote going out. */
  wroteBack: z.number().int().nonnegative(),
});
export const TailoredAgainstStandard = z.object({
  /** Whether new customers are being placed now. */
  enabled: z.boolean(),
  /** When the test was first switched on; null while it never has been. */
  since: z.iso.datetime().nullable(),
  standardPercent: z.number().int().min(0).max(100),
  /** Every period over which the share held, oldest first; each counts the customers placed in it. */
  periods: z.array(
    z.object({
      from: z.iso.datetime(),
      standardPercent: z.number().int().min(0).max(100),
      tailored: TailoredAgainstStandardGroup,
      standard: TailoredAgainstStandardGroup,
      /** Standard minus tailored within this period alone; null while either has no one. */
      difference: z.object({ points: z.number(), low: z.number(), high: z.number() }).nullable(),
    }),
  ),
  tailored: TailoredAgainstStandardGroup,
  standard: TailoredAgainstStandardGroup,
  /**
   * Standard minus tailored, in percentage points of the booked share, with its 95% range; null while
   * either has no one. With more than one period it combines each period's own difference, weighted
   * by its size, so a drift in booking rate over time cannot favour either version.
   */
  difference: z.object({ points: z.number(), low: z.number(), high: z.number() }).nullable(),
  /** The same comparison for customers the desk held a said cue for and for those with none, among those placed from `byCueFrom` (the latest period). */
  byCueFrom: z.iso.datetime().nullable(),
  byCue: z.array(
    z.object({
      saidCue: z.boolean(),
      tailored: BookedShare,
      standard: BookedShare,
    }),
  ),
  /** Customers left out: a tenant's repair a landlord pays for always gets the tailored version. */
  excluded: z.number().int().nonnegative(),
});
export type TailoredAgainstStandard = z.infer<typeof TailoredAgainstStandard>;

/**
 * Jobs paid in full (a balance invoice settled, never a deposit) in the window, by the page their
 * customer first landed on, and by the campaign. Each group names the jobs behind its count.
 */
export const PaidJobGroup = z.object({
  /** The page path or campaign tag; `unknown` for a job that carries none. */
  group: z.string().min(1),
  paid: z.number().int().nonnegative(),
  /** Newest first, at most `PAID_JOBS_LISTED`; `paid` counts them all. */
  jobs: z.array(z.object({ jobId: id, paidAt: z.iso.datetime(), customer: z.string() })),
});
export type PaidJobGroup = z.infer<typeof PaidJobGroup>;
export const PAID_JOBS_LISTED = 50;

export const FounderBookings = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  funnel: z.object({
    sent: z.number().int().nonnegative(),
    opened: z.number().int().nonnegative(),
    bookTapped: z.number().int().nonnegative(),
    booked: z.number().int().nonnegative(),
  }),
  dimensions: z.array(
    z.object({
      dimension: z.enum(BOOKING_DIMENSIONS),
      groups: z.array(BookedShare.extend({ group: z.string().min(1) })),
    }),
  ),
  /**
   * Each way to book: of the checkouts opened with it, how many were paid. `opened` counts
   * checkouts, not jobs, so a customer who tried two ways is in both.
   */
  ways: z.array(BookedShare.extend({ way: z.enum(QUOTE_WAYS) })),
  /** Each page test: whether it runs, and how each variant's links booked. */
  tests: z.array(
    z.object({
      test: z.enum(Object.keys(QUOTE_PAGE_EXPERIMENTS) as [keyof typeof QUOTE_PAGE_EXPERIMENTS]),
      running: z.boolean(),
      variants: z.array(BookedShare.extend({ variant: z.string().min(1) })),
    }),
  ),
  tailoring: TailoredAgainstStandard,
  paidBy: z.object({
    page: z.array(PaidJobGroup),
    campaign: z.array(PaidJobGroup),
    /** By the version of a tested website page the customer first landed on (`home-price-first`). */
    version: z.array(PaidJobGroup),
  }),
  /** Each website page test: its state and share, and the paid jobs by the version first seen. */
  websiteTests: z.array(
    z.object({
      test: z.enum(WEBSITE_PAGE_TESTS),
      state: z.enum(['off', 'running', 'locked']),
      share: z.number().int().min(0).max(100),
      lockedTo: z.enum(WEBSITE_PAGE_VERSIONS),
      versions: z.array(PaidJobGroup),
    }),
  ),
});
export type FounderBookings = z.infer<typeof FounderBookings>;

/**
 * The founder's week and month. The week is the last one that has closed, against the week before.
 * The month is the same. Refunds Ben chose past the limit on the job are the open ones, not tied to
 * the week.
 */
export const FounderView = z.object({
  /**
   * What Ben may choose to refund on a job without the founder: the business's refund limit. A refund
   * the Handy Guarantee owes because the desk cancelled the job is outside it.
   */
  refundLimitPence: z.number().int().nonnegative().optional(),
  /** Pages and offers the Handy agent drafted that wait for the founder's yes now. */
  growthDraftsWaiting: z.number().int().nonnegative(),
  week: FounderWeek,
  previousWeek: FounderWeek,
  month: FounderMonth,
  previousMonth: FounderMonth,
  /** Jobs as they stand now whose quote or booking waits on the handymen: nobody fits, or no day is free. */
  waitingForHandyman: z.array(z.object({ job: JobRef, since: at, why: z.enum(['nobody_fits', 'no_days']) })),
  /** Prices under the contribution floor honoured in the last seven days because they were agreed before. */
  honouredBelowFloor: z.array(z.object({ job: JobRef, since: at })),
  founderRefunds: z.array(
    z.object({
      id: z.string().min(1),
      amountPence: z.number().int().nonnegative(),
      since: at,
      job: JobRef,
    }),
  ),
});
export type FounderView = z.infer<typeof FounderView>;

/**
 * Where a founder setting's value comes from today: the business has set it, it is a setting still at
 * its default, or it is still fixed in code and becomes a setting in a later change.
 */
export const FOUNDER_SETTING_SOURCES = ['set', 'default', 'code'] as const;
export type FounderSettingSource = (typeof FOUNDER_SETTING_SOURCES)[number];

/**
 * A change waiting for its co-sign (the captain's answer D8): Ben's for the settings that touch his
 * working day or money, a second staff signer's for the handyman pay share. It goes live only when a
 * person other than the one who asked co-signs it, and only if the setting has not changed since.
 */
export const SETTING_PROPOSAL_STATUSES = ['pending', 'approved', 'declined', 'withdrawn', 'stale'] as const;
export type SettingProposalStatus = (typeof SETTING_PROPOSAL_STATUSES)[number];
export const SettingProposalView = z.object({
  id: z.string().min(1),
  settingId: z.string().min(1),
  label: z.string().min(1),
  signer: z.enum(FOUNDER_SETTING_SIGNERS),
  changes: z.array(z.object({ label: z.string().min(1), before: z.string(), after: z.string() })),
  notes: z.array(z.string().min(1)),
  reason: z.string().nullable(),
  proposedBy: z.string().min(1),
  proposedAt: at,
  /** Whether the person asking may co-sign it: they hold the signer's capability and did not ask for it. */
  canDecide: z.boolean(),
});
export type SettingProposalView = z.infer<typeof SettingProposalView>;

/** One founder setting as it stands: what it is now, in plain words, and its last change. */
export const FounderSettingView = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  source: z.enum(FOUNDER_SETTING_SOURCES),
  signer: z.enum(FOUNDER_SETTING_SIGNERS),
  /** One line: the value now. */
  summary: z.string().min(1),
  /** The parts of it, label and value. */
  facts: z.array(z.object({ label: z.string().min(1), value: z.string().min(1) })),
  /** Its value as the settings page edits it; null while it is not changed in the app. */
  edit: z.unknown().nullable(),
  /** The latest change to any of its keys; null while nobody has changed it. */
  lastChange: z.object({ by: z.string().min(1), at, versions: z.number().int().nonnegative() }).nullable(),
  /** A change the page opens ready to preview, for a business it is meant for; absent otherwise. */
  prepared: z.unknown().nullable().optional(),
  /** A change asked for and waiting for its co-sign; null when none waits. */
  pending: SettingProposalView.nullable().optional(),
});
export type FounderSettingView = z.infer<typeof FounderSettingView>;

/**
 * What the founder may change of each setting that can be changed in the app, in the words of the
 * settings page, each held to its guardrails. A setting not here is shown and not changed yet.
 */
const pounds = (most: number) => z.number().int().min(0).max(most);
export const FOUNDER_SETTING_EDITS = {
  price_card: z.strictObject({
    hourlyPence: z.number().int().min(2_500).max(15_000),
    minimumChargePence: pounds(50_000),
    materialsMarkupPercent: z.number().int().min(0).max(60),
    /** The least a TV mounting line's labour is charged: the card's minimum for that category. */
    tvMountMinimumPence: pounds(50_000),
    emergency: z
      .strictObject({
        hourlyPence: z.number().int().min(2_500).max(30_000),
        minimumChargePence: pounds(100_000),
      })
      .nullable(),
  }),
  date_options: z.strictObject({
    tiers: z
      .array(
        z.strictObject({
          tier: z.enum(FLEX_TIERS),
          discountPercent: z.number().int().min(0).max(30),
          premium: z
            .strictObject({
              labourPercent: z.number().int().min(0).max(50),
              minPence: pounds(20_000),
              maxPence: pounds(50_000),
            })
            .nullable(),
        }),
      )
      .min(1),
  }),
  quote_page: QuoteCheckoutSettings,
  /** Which page tests split quote links. A test off shows every link its baseline. */
  quote_page_tests: z.strictObject({
    page: z.boolean(),
    defaultDay: z.boolean(),
    barTheme: z.boolean(),
    giftCard: z.boolean(),
  }),
  /** Start, stop or lock a test of a website page: the home page, a city's page or a service's. */
  website_page_tests: z.strictObject({
    home: WebsiteTestEntry,
    city: WebsiteTestEntry,
    service: WebsiteTestEntry,
  }),
  welcome_gift: z.strictObject({
    enabled: z.boolean(),
    minQuotePence: z.number().int().min(10_000).max(100_000),
    maxMinutes: z.number().int().min(15).max(90),
  }),
  service_options: z.strictObject({
    options: z
      .array(
        z.strictObject({
          option: z.enum(SERVICE_OPTIONS),
          enabled: z.boolean(),
          fixedPence: pounds(20_000),
          percent: z.number().int().min(0).max(20),
        }),
      )
      .min(1),
  }),
  /** Who a booked day goes to: the packer's strategy, the head start on the Feed, and the late hand-back rule. */
  allocation: z.strictObject({
    strategy: z.enum(ALLOCATION_STRATEGY_NAMES),
    headStartMinutes: z.number().int().min(0).max(120),
    lateHandback: z.enum(LATE_HANDBACK_RULE_NAMES),
  }),
  refund_limit: z.strictObject({ pence: z.number().int().min(0).max(100_000) }),
  spam_floor: z.strictObject({ percent: z.number().int().min(0).max(100) }),
  tailoring: z.strictObject({ enabled: z.boolean(), standardPercent: z.number().int().min(0).max(100) }),
  deposit: z.strictObject({
    labourPercent: z.number().int().min(0).max(50),
    payInFullPercent: z.number().int().min(0).max(10),
  }),
  pay_share: z.strictObject({ percent: z.number().int().min(30).max(80) }),
  service_area: z.strictObject({ areas: ServiceAreas }),
  cancellation: CancellationPolicy,
  emoji: z.strictObject({ style: HOUSE_RULE_SETTINGS['voice.emoji'] }),
  call_offer: z.strictObject({
    policy: HOUSE_RULE_SETTINGS['calls.offer_policy'],
    thresholdPence: HOUSE_RULE_SETTINGS['calls.offer_threshold_pence'],
  }),
  quote_call: z.strictObject({ enabled: HOUSE_RULE_SETTINGS['calls.quote_call_line'] }),
  /** Whether the weekly run drafts pages and offers for the founder's yes. */
  growth_drafts: z.strictObject({ enabled: z.boolean() }),
  /** The most a month of treg calls may cost, in US dollars. */
  growth_treg_cap: z.strictObject({ usd: TregCapUsd }),
  ring_line: z.strictObject({ pence: HOUSE_RULE_SETTINGS['calls.ring_line_pence'] }),
  /** Where the aftercare skill sends a happy customer to review the business; empty stands the ask down. */
  review_link: z.strictObject({ url: z.string().max(300) }),
} as const;
export type FounderSettingEditId = keyof typeof FOUNDER_SETTING_EDITS;
export type FounderSettingEdit<K extends FounderSettingEditId = FounderSettingEditId> = z.infer<
  (typeof FOUNDER_SETTING_EDITS)[K]
>;
export const isFounderSettingEditId = (id: string): id is FounderSettingEditId =>
  Object.hasOwn(FOUNDER_SETTING_EDITS, id);

/**
 * What a change would do, worked out before it is made and with nothing written: each part before
 * and after, recent quotes re-priced through the price rules where the change moves a price, and
 * anything the founder should know. The key ties a save to this preview of this value.
 */
export const FounderSettingPreview = z.object({
  previewKey: z.string().min(1),
  changes: z.array(z.object({ label: z.string().min(1), before: z.string(), after: z.string() })),
  quotes: z.array(
    z.object({ title: z.string().min(1), beforePence: z.number().int(), afterPence: z.number().int() }),
  ),
  notes: z.array(z.string().min(1)),
});
export type FounderSettingPreview = z.infer<typeof FounderSettingPreview>;

export const FounderSettingSave = z.object({
  edit: z.unknown(),
  previewKey: z.string().min(1),
  reason: z.string().trim().max(500).optional(),
});

/** The founder's settings, read only: grouped as the settings page shows them. */
export const FounderSettingsView = z.object({
  groups: z.array(
    z.object({
      id: z.enum(FOUNDER_SETTING_GROUPS.map((g) => g.id) as [string, ...string[]]),
      title: z.string().min(1),
      settings: z.array(FounderSettingView),
    }),
  ),
});
export type FounderSettingsView = z.infer<typeof FounderSettingsView>;

// ---------------------------------------------------------------- the customer's quote page

/**
 * The customer's quote page is not behind a login: whoever holds the quote's link reads the quote
 * and may accept it. Its routes are apart from `API_ROUTES`, under `/public`, and the link's token
 * is the whole credential.
 *
 *   open         the quote stands and its price is held (or nobody has opened it yet)
 *   expired      the customer opened it and its price lock has lapsed; it is reissued only when
 *                they ask: on the page, once (`canRefresh`), or of the business after that
 *   accepted     the deposit (or all of it) is paid
 *   unavailable  there is no approved quote to show: it is being priced, or revised
 */
export const QUOTE_PAGE_STATES = ['open', 'expired', 'accepted', 'unavailable'] as const;
export type QuotePageState = (typeof QUOTE_PAGE_STATES)[number];

/**
 * How far a booked visit has got, as the customer reads the same link:
 * booked, then on the way, arrived, and done (photos, then the balance).
 */
export const CUSTOMER_VISITS = ['booked', 'on_the_way', 'arrived', 'done'] as const;
export type CustomerVisit = (typeof CUSTOMER_VISITS)[number];

/** Why the customer asked the office to look at a finished job. A word, never her sentence. */
export const QUOTE_CONCERN_REASONS = ['not_happy', 'not_right'] as const;
export type QuoteConcernReason = (typeof QUOTE_CONCERN_REASONS)[number];

const day = z.iso.date();
const slot = z.enum(DIARY_SLOTS);

/**
 * The customer's answer to one line of the quote (PRD requirement 20): the line's standing in
 * `quote_lines.status` (WP5) as the page reads it. Accepted lines are the job; a declined one is
 * left for another visit.
 */
export const QUOTE_LINE_ANSWERS = ['accepted', 'declined'] as const;
export type QuoteLineAnswer = (typeof QUOTE_LINE_ANSWERS)[number];

/** A line's key, as the page names it back: the line's identity across the versions of one quote. */
const lineKey = z.string().min(1).max(80);

/** One job on the quote, as the customer reads it. */
export const QuotePageLine = z.object({
  /** The line's key, which the page names when the customer declines it. */
  key: lineKey,
  /** The customer's answer, once recorded. Null until then. */
  answer: z.enum(QUOTE_LINE_ANSWERS).nullable(),
  description: z.string(),
  /** What the customer pays for the line, VAT included. The lines add up to the total. */
  pricePence: pence,
  /** Whether the price includes materials the business supplies. */
  includesMaterials: z.boolean(),
  notIncluded: z.array(z.string()),
  /** The line's job category, for its icon. Absent from a page served before it was carried. */
  category: z.enum(JOB_CATEGORIES).optional(),
  /**
   * What will be done, in three or four steps ("Protect floors: dust sheets down before any work
   * starts"), as the approved version records it ("What we'll do"). Absent or empty when none was drafted.
   */
  steps: z.array(z.string()).optional(),
  /** What the price assumes, as the approved version records it ("Priced assuming"). */
  assumptions: z.array(z.string()).optional(),
  /**
   * The materials the business supplies for the line, by name and quantity only: never a cost, a
   * supplier, a code or a receipt.
   */
  materials: z
    .array(
      z.object({
        name: z.string().min(1),
        quantity: z.number().positive(),
        /** An allowance: an estimate for a part still to be confirmed. The page says so. */
        estimate: z.boolean().optional(),
        /** The customer supplies it: listed, and nothing is charged for it. */
        customerSupplies: z.boolean().optional(),
      }),
    )
    .optional(),
  /**
   * The part of `pricePence` that is the customer's materials charge, VAT included. Not a trade cost.
   * The page shows it on every line beside the labour figure, which is the rest of `pricePence`.
   */
  materialsPence: pence.optional(),
  /** Set on the line that is the customer's welcome gift: what it would have cost. The line's price is £0. */
  giftListPricePence: pence.optional(),
  /** Set on a line that is a service option the customer chose: which one. */
  serviceOption: z.enum(SERVICE_OPTIONS).optional(),
  /**
   * Set while the line is one of an either-or pair the customer has not answered: the two lines of one
   * `group` show together and the customer keeps one, naming the other as declined. `counted` marks
   * the one the quote's total holds until they choose.
   */
  eitherOr: z.object({ group: lineKey, counted: z.boolean() }).optional(),
});
export type QuotePageLine = z.infer<typeof QuotePageLine>;

/**
 * A priced service option any customer may add to the quote: the business's one price for it,
 * shown before booking. The price is `fixedPence`, plus `percentBps` of what the work kept comes
 * to at the chosen date tier; the choice's price (`QuoteChoicePrice.serviceOptions`) works it out.
 */
export const ServiceOptionOffer = z.object({
  option: z.enum(SERVICE_OPTIONS),
  label: z.string().min(1),
  summary: z.string().min(1),
  fixedPence: pence,
  percentBps: z.number().int().min(0).max(10_000),
  /** The time it adds to the visit, booked in the handyman's diary with the work. */
  minutes: z.number().int().nonnegative(),
  /** Why this customer pays nothing for it, when they do not: a landlord's first job, or their plan. */
  free: z.enum(['first_job', 'plan']).optional(),
});
export type ServiceOptionOffer = z.infer<typeof ServiceOptionOffer>;

/**
 * The words "Book again" writes to the desk: the handyman she asks for, the completed job's reference,
 * and a prompt, so this one message can carry the new work.
 */
export const bookAgainMessage = (jobId: string, handymanFirstName: string | null) =>
  `Book again with ${handymanFirstName ?? 'the same handyman'} (job ${jobId}) - what I need doing: `;

/** The words "Add another job" starts the customer's chat with: the new work follows them. */
export const ANOTHER_JOB_MESSAGE = 'Hi, I have another job I would like a price for: ';

export const DateChangeHold = z.object({
  changeId: z.uuid(),
  holdExpiresAt: z.iso.datetime(),
  feePence: pence,
  /** The evening fee this move charges (above 0) or gives back (below 0); absent when it moves neither. */
  eveningPence: z.number().int().optional(),
  /** What a paid two-hour window comes to, settled (taken off the invoice) by a move into an evening; absent when there is none. */
  windowPence: z.number().int().optional(),
});
export type DateChangeHold = z.infer<typeof DateChangeHold>;
export const DateChangeChoice = z.strictObject({ day: z.iso.date(), slot: z.enum(DIARY_SLOTS) });
/**
 * A paid customer with no day picks one. An evening she did not pay for needs her agreeing to its fee
 * (`acceptedEveningPence`); one that ends a paid two-hour window needs her agreeing to the window's
 * credit (`acceptedWindowPence`), apart from the fee.
 */
export const PaidDayChoice = DateChangeChoice.extend({
  acceptedEveningPence: z.number().int().optional(),
  acceptedWindowPence: z.number().int().optional(),
});
/** Confirming a move: the late fee, the evening difference and the paid window's credit, each as she agreed to it. */
export const DateChangeConfirmation = z.strictObject({
  changeId: z.uuid(),
  acceptedFeePence: z.union([z.literal(0), z.literal(1500)]),
  acceptedEveningPence: z.number().int().optional(),
  acceptedWindowPence: z.number().int().optional(),
});

/**
 * Who picks the day within a tier: the customer picks one date (`exact_date`), offers up to
 * `maxDates` and the route picks one (`up_to_dates`), or leaves the window to the business, which
 * confirms the day `confirmNoticeHours` ahead (`business_picks`).
 */
export const DATE_TIER_CHOOSERS = ['exact_date', 'up_to_dates', 'business_picks'] as const;
export type DateTierChooser = (typeof DATE_TIER_CHOOSERS)[number];

/**
 * Pick a Day's route bands (hos-day-packer-strategy): a day he already works near the job
 * (`nearby`, no extra), one he works further away (`worked`), one the job opens (`new_day`), and one
 * it opens with a long round trip (`new_day_far`). Published, the same for everyone.
 */
export const ROUTE_BAND_KINDS = ['nearby', 'worked', 'new_day', 'new_day_far'] as const;
export type RouteBandKind = (typeof ROUTE_BAND_KINDS)[number];

/**
 * One date tier as the page offers it (PRD requirement 21): its rule from config and its price for
 * the whole quote, worked out by the price writer, never on the page. The tier's id is one of
 * `FLEX_TIERS` (`pick_a_day`, `flex`, `relax`, `priority`); the page names it back and decides
 * nothing from it. Priority is on the page only while the diary has a day in its reach.
 */
export const QuoteDateTier = z.object({
  tier: z.enum(FLEX_TIERS),
  label: z.string(),
  summary: z.string(),
  chooser: z.enum(DATE_TIER_CHOOSERS),
  /** Off the price, in basis points. Pick a Day's is 0. */
  discountBps: z.number().int().min(0).max(10_000),
  discountLabel: z.string(),
  /** How many days the customer may offer: one, unless the route picks among them. */
  maxDates: z.number().int().min(1),
  /** The days the job may land in, from the first bookable day. */
  windowDays: z.number().int().min(1),
  /** For `business_picks`: how far ahead the chosen day is confirmed. */
  confirmNoticeHours: z.number().int().nonnegative(),
  popular: z.boolean(),
  /**
   * The quote at this tier with every line in it (or the lines kept, and the service options a
   * choice adds, when the choice's price gives it), VAT included, and what it saves.
   */
  totalPence: pence,
  discountPence: pence,
  /** What Priority's published premium adds, and how it is worded ("+20% on labour"). Absent on other tiers. */
  premiumPence: pence.optional(),
  premiumLabel: z.string().optional(),
  /** What the fast-track booking adds as its own line, on Handy's instant price sold fast-track. Absent otherwise. */
  fastTrackPence: pence.optional(),
  /** What the £50 price step took off the labour so the total sits £1 under the step. Absent where it did not apply. */
  stepPence: pence.optional(),
  /** Pick a Day where every date carries a route charge: the cheapest date's, which the tier's total holds. */
  routeBandPence: pence.optional(),
  /** The pay-in-full amount and saving at this tier with every line in it. */
  payInFull: z.object({ duePence: pence, discountPence: pence }).optional(),
  /** The deposit at this tier with every line in it. */
  depositPence: pence,
  serviceOptions: z.array(z.object({ option: z.enum(SERVICE_OPTIONS), pricePence: pence })).optional(),
  /**
   * The days on offer, soonest first, with their parts and the reason the day suits the handyman's
   * route. On Pick a Day with route bands, each day's band: what choosing it adds, shown on the day.
   */
  days: z.array(
    z.object({
      day,
      slots: z.array(slot).min(1),
      reason: z.string().nullable(),
      totalPence: pence.optional(),
      band: z.object({ kind: z.enum(ROUTE_BAND_KINDS), pence, label: z.string() }).optional(),
    }),
  ),
});
export type QuoteDateTier = z.infer<typeof QuoteDateTier>;

export const QuotePriceAdjustment = z.object({
  label: z.string().min(1),
  pence: z.number().int(),
  reason: z.string().min(1),
});
export type QuotePriceAdjustment = z.infer<typeof QuotePriceAdjustment>;

/** The price a landlord pressed Approve on: the charge is refused if another now stands. */
export const QuoteApproveRequest = z.strictObject({
  versionId: z.uuid(),
  /** The landlord leaves the day to their tenant, who is sent a link to pick a weekday daytime. */
  tenantPicks: z.boolean().optional(),
  /** On the landlord's own job, which no tenant gives days for: the day and part of it they picked. */
  day: day.optional(),
  slot: slot.optional(),
});
export type QuoteApproveRequest = z.infer<typeof QuoteApproveRequest>;

/**
 * What a payment in progress is for, beyond the quote's lines: the tier it was started at (null on a
 * quote that offers none) and that tier's label, and what the tier takes off, Priority adds and the
 * day held adds by its route band. The jobs kept and the service options chosen are the quote's
 * lines at the prices charged, and the fast-track line is the quote's own (`fastTrackPence`). The
 * fixed-price guarantee line (`fixedPriceCoverPence`) appears only on a checkout started before the
 * guarantee was dropped.
 */
export const QuoteCheckoutPrice = z.object({
  tier: z.enum(FLEX_TIERS).nullable(),
  label: z.string().nullable(),
  discountPence: pence,
  premiumPence: pence.optional(),
  routeBandPence: pence.optional(),
  /** The evening's own fee line, when the payment is for an evening. */
  eveningPence: pence.optional(),
  /** The tier was not kept with a payment opened before it was, so `tier` null here is unread, not Pick a day. */
  tierUnknown: z.literal(true).optional(),
  /** What the £50 price step took off the labour, so the rows add up to the total. */
  stepPence: pence.optional(),
});
export type QuoteCheckoutPrice = z.infer<typeof QuoteCheckoutPrice>;

/** The breakdown a checkout agreed, kept with it as it was charged; the tier's label is read from the quote when shown. */
export type SavedCheckoutPrice = Omit<QuoteCheckoutPrice, 'label'>;

/** The fewest finished jobs in a postcode district before a quote page may say it has done work there. */
export const LOCAL_PROOF_MIN_JOBS = 5;

export const QuotePageView = z.object({
  dateChangeFeePence: pence.optional(),
  /** The business has asked to move this booking to another day: the customer chooses one, with no fee. */
  dateChangeAsked: z.literal(true).optional(),
  /** Paid, and the job has no day: the customer picks one from `dates`, at the price already paid, plus or less an evening's fee (`pickDayEvening`). */
  pickDay: z.literal(true).optional(),
  /**
   * We cancelled the job (state `unavailable`): nothing can be paid, booked or moved. `paid` says the
   * customer had paid, which the Handy Guarantee refunds.
   */
  cancelled: z.strictObject({ paid: z.boolean() }).optional(),
  /** With `pickDay`: what an evening adds to what she paid, what a daytime day gives back of it, and (`windowPence`) the credit for a paid two-hour window an evening ends, which she agrees to apart from the fee. */
  pickDayEvening: z
    .object({ chargePence: pence, refundPence: pence, windowPence: pence.optional() })
    .optional(),
  state: z.enum(QUOTE_PAGE_STATES),
  business: z.object({
    name: z.string(),
    /** Its VAT number, when it is registered: the price then has VAT on every line. */
    vatNumber: z.string().nullable(),
    /** The number the customer messages the business on, in E.164. */
    whatsapp: z.string().nullable(),
    phone: z.string().nullable().optional(),
  }),
  /**
   * The first name to greet by: the customer's, or the payer's once one is named. Null for a company,
   * and when the record holds no name (never a placeholder).
   */
  customerFirstName: z.string().nullable(),
  /** A payer's name is on this quote, so the page offers to share it with them. */
  payerNamed: z.literal(true).optional(),
  /** The first name of the handyman assigned to the job. */
  handymanName: z.string().nullable(),
  /**
   * The quote's skin: the handyman who accepted the job, as the customer meets him (ruling 45). His
   * first name, and the photo and introduction the business has set on his profile, each null until
   * set. Null while no handyman holds the job: the page is then the business's own. Absent from a
   * page served before it was carried.
   */
  skin: z
    .object({
      name: z.string().min(1),
      photoUrl: z.url({ protocol: /^https?$/ }).nullable(),
      intro: z.string().min(1).max(400).nullable(),
      /**
       * The trades he takes on, as the business recorded them on his profile (`HANDYMAN_SKILLS`
       * keys). Absent from a page served before it was carried.
       */
      trades: z.array(z.string().min(1)).optional(),
      /**
       * His banner, guarantee and estimator scenes, as this link's own addresses for them. A key is
       * absent while the business has not set it. His job scenes are not listed: the one that fits
       * the quote is the page's `heroImageUrl`.
       */
      scenes: z
        .partialRecord(z.enum(['banner', 'guarantee', 'estimator']), z.url({ protocol: /^https?$/ }))
        .optional(),
    })
    .nullable()
    .optional(),
  jobTitle: z.string(),
  /** On a landlord's page, the home the job is at, for the landlord who may let several. */
  repairHome: z.string().optional(),
  /**
   * Present only on a tenant's repair opened by its landlord, or on a landlord's or manager's own job
   * at a home they keep: the page then reassures and approves rather than sells. A homeowner's view
   * has none.
   */
  landlord: z
    .object({
      /** The card on their plan, when one is held: Approve charges the deposit to it. */
      savedCard: z.object({ brand: z.string().nullable(), last4: z.string().nullable() }).nullable(),
      /** Their limit for a repair without asking, and whether this price is within it. */
      limitPence: pence,
      withinLimit: z.boolean(),
      /** The days the tenant said they are in. Empty on the landlord's own job. */
      tenantDays: z.array(z.object({ day, slot: z.enum(['am', 'pm']).nullable() })),
      /** Booked by the plan without the landlord pressing anything, under their limit. */
      bookedUnderLimit: z.boolean(),
      /**
       * The landlord's or manager's own job, at a home they keep, with no tenant to give days: they
       * pick the day from those Handy's price can start, or leave it to their tenant where
       * `tenantAtHome`, and Approve books it. Absent on a tenant's repair.
       */
      ownJob: z.literal(true).optional(),
      /** On their own job, someone rents the home now and can be left to pick the day. */
      tenantAtHome: z.literal(true).optional(),
    })
    .optional(),
  /** Null only when the page is `unavailable`. */
  quote: z
    .object({
      /**
       * The plain-English explanation the page leads with: what the work is and why it costs what it
       * does (PRD requirement 20). Null where none was written.
       */
      explanation: z.string().nullable(),
      /**
       * Whether the customer may decline lines here: the business records line answers and none is
       * recorded yet. Once answered, each line's `answer` says how.
       */
      answerable: z.boolean(),
      /** Services that come with this quote at no charge: a landlord's, for a repair their tenant reported. */
      included: z.array(z.enum(SERVICE_OPTIONS)).min(1).optional(),
      /**
       * The first offered line of each either-or pair the customer has answered with the other one.
       * It is gone from `lines`, and a later choice still names it among its `declined`. A second
       * line passed over is never listed: a choice that names neither already keeps the first.
       */
      declinedOptions: z.array(lineKey).optional(),
      versionId: z.string().uuid().optional(),
      /**
       * The date tiers on offer, Pick a Day first (PRD requirement 21). Empty where the quote offers
       * none: the customer then picks from `dates`, at the price above.
       */
      dateTiers: z.array(QuoteDateTier),
      /** The words the pricing engine wrote for this customer. Null where it wrote none. */
      headline: z.string().nullable(),
      message: z.string().nullable(),
      bullets: z.array(z.string()),
      lines: z.array(QuotePageLine),
      /** Frozen, explained commercial movements already included in the line prices. */
      adjustments: z.array(QuotePriceAdjustment).default([]),
      /**
       * How this version is set out for this customer: what leads, how much detail, the tone, the
       * proof to show (its words are `proof`), the concerns to answer, whether to say who approves
       * or pays, and the Handy Guarantee's promises, their order and the worried questions above
       * them. They are the directives kept when the version was drafted, never chosen
       * again from what was learned since; a version made from it by an edit or a reissue keeps
       * them. Standard throughout where none were kept. They change no price, line or date.
       */
      presentation: QuotePagePresentation.default(standardQuotePresentation),
      totalPence: pence,
      /** What choosing an evening adds to the total: the fee this version froze. Absent where the quote offers no evening. */
      eveningFeePence: pence.optional(),
      /** The same for an evening booked as Priority, the late-night rush; absent on a quote written before it was kept. */
      eveningPriorityFeePence: pence.optional(),
      /** What the fast-track booking adds to the total as its own line, on Handy's instant price sold fast-track. Absent otherwise. */
      fastTrackPence: pence.optional(),
      /** The retired fixed-price guarantee's own line, on a quote paid while it was still charged. Absent otherwise. */
      fixedPriceCoverPence: pence.optional(),
      /** What the £50 price step took off the labour so the total sits £1 under the step. Absent where it did not apply. */
      stepPence: pence.optional(),
      /** The VAT inside the total. */
      vatPence: pence,
      /** Book with a deposit: what is paid now, and what is left for when the work is done. */
      deposit: z.object({ duePence: pence, balancePence: pence }),
      /** Or pay it all now, for a discount. */
      payInFull: z.object({ duePence: pence, discountPence: pence }),
      /** How long the work is expected to take on site. */
      estimatedMinutes: z.number().int().nonnegative(),
    })
    .nullable(),
  /** When the price stops being held. Null until the customer has opened the quote: the clock runs from then. */
  priceLockedUntil: at.nullable(),
  /** Whether the customer may refresh the expired quote here: its one reissue, at five per cent more. */
  canRefresh: z.boolean(),
  /** The days the customer can pick, soonest first, and the parts of each. Empty unless the page is `open`. */
  dates: z.array(z.object({ day, slots: z.array(slot).min(1) })),
  /**
   * The window the dates were looked for in, as the desk inferred it at scoping (the founder's
   * decision of 18 Nov 2026): "we looked for dates this week". `dates` stay inside it. `wider` is the
   * window the customer is offered to widen to (`QUOTE_PAGE_ROUTES.widenWindow`): the first one out
   * that adds an open day, else the next one out; null once it is any time. Absent when no window
   * narrows the dates, or the page is not `open`.
   */
  window: z
    .object({
      urgency: z.enum(WINDOW_URGENCY),
      through: day,
      byDate: day.nullable(),
      wider: z.enum(WINDOW_URGENCY).nullable(),
      /** Open days outside the window, in the diary or the eligible handymen's: widening would show them. */
      laterDates: z.boolean(),
    })
    .optional(),
  /**
   * The Flex and Relax days are being suggested afresh from the handyman's diary (they had gone
   * stale): read the page again shortly for them. Absent when nothing is being suggested.
   */
  datesRefreshing: z.boolean().optional(),
  /**
   * The way to book advised from what the customer said they need; the page never says what was
   * read. The page recommends and picks it only with three ways on and while it can be booked, else
   * it opens on its ordinary default. `priorityWithheld`: this job cannot be promised within
   * Priority's reach, so the page offers no Priority at all, not even as full. `soonestDay`: for a
   * customer who needs the soonest day and is offered no Priority, withheld or with nobody free,
   * the first day the job can be booked.
   */
  wayAdvice: z
    .object({
      recommend: z.enum(QUOTE_WAYS),
      priorityWithheld: z.literal(true).optional(),
      soonestDay: day.optional(),
    })
    .optional(),
  /**
   * A payment in progress: the customer started it and the provider has not said how it ended. Until
   * `holdExpiresAt`, when its window ends, the page offers no other date or way to pay, unless the
   * customer cancels it.
   */
  checkout: z
    .object({
      day,
      slot,
      paymentOption: z.enum(PAYMENT_OPTIONS),
      amountPence: pence,
      payUrl: z.string(),
      holdExpiresAt: at,
      /**
       * True when it was started in the device wallet: there is no pay page to go back to, so the
       * page offers only to wait or to cancel it. Absent for a payment on the provider's page.
       */
      wallet: z.boolean().optional(),
      /**
       * What it is for, so the page lists the rows its total is made of. Absent where no choice the
       * quote offers now charges what this payment does.
       */
      price: QuoteCheckoutPrice.optional(),
    })
    .nullable(),
  /**
   * Once accepted: what was paid, what is left, and the date. `days` is empty if the date could not
   * be kept. `invoiceUrl` is the branded invoice, once the balance has been presented.
   */
  booking: z
    .object({
      days: z.array(day),
      slot: slot.nullable(),
      paidPence: pence,
      balancePence: pence,
      invoiceUrl: z.string().nullable(),
      /** The provider's page for the balance, once it is presented and something is still due. */
      balancePayUrl: z.string().nullable().optional(),
      /** The later visits accepted extra work was given, beside the booked days. Absent when none. */
      extraVisits: z
        .array(z.object({ days: z.array(z.iso.date()).min(1), slot: z.enum(DIARY_SLOTS) }))
        .optional(),
    })
    .nullable(),
  /**
   * Once accepted: how far the visit has got. `done` is the job-done page. Absent before acceptance.
   */
  visit: z.enum(CUSTOMER_VISITS).optional(),
  /**
   * Completion photos, as labels. No public file address is served yet, so the page shows the label
   * in place of the picture. Absent before acceptance; empty when none have arrived.
   */
  photos: z.array(z.object({ label: z.string().min(1).max(40) })).optional(),
  completion: z
    .object({
      customerSigned: z.boolean(),
      /** The customer's answer, once given; a dispute is `not_happy`. */
      verdict: z.enum(['happy', 'not_happy']).nullable().optional(),
      status: z.enum(['awaiting_customer', 'passed', 'failed']),
    })
    .optional(),
  /**
   * Claims the business has set for the customer to read. Each is absent until that setting is set.
   * The page never invents one, and never prints a rating or "insured" that was not set.
   */
  trust: z
    .object({
      /** `invoice.dbs`, when set. */
      identity: z.string().min(1).max(80).optional(),
      /** `invoice.insured`, when set. */
      insured: z.string().min(1).max(80).optional(),
      /** `invoice.review_summary`, when set. */
      rating: z.string().min(1).max(80).optional(),
      /** Insurance policy facts, only when the business has entered current proof in its settings. */
      insurance: z
        .object({
          insurer: z.string().min(1).max(80),
          validFrom: z.iso.date(),
          validUntil: z.iso.date(),
          limits: z.array(z.string().min(1).max(120)).min(1).max(8),
        })
        .optional(),
    })
    .optional(),
  /**
   * The business's own words for each kind of proof a customer may want to see, from its settings:
   * how invoices and job records are provided (`proof.invoice_records`), its photo record of the
   * work (`proof.proof_of_work`), and who it vets (`invoice.dbs`, the same claim as
   * `trust.identity`). The same for every customer; `quote.presentation.showProof` says which this
   * one asked about. A kind the business has not written is absent, and the page never writes one.
   */
  proof: z.partialRecord(z.enum(PRESENTATION_PROOF), z.string().min(1).max(200)).optional(),
  /**
   * What this link's own job record lets the page say in the customer's words and from the
   * business's own finished jobs. Words and facts only, never a price. Each part is absent when the
   * record does not support it: no deadline said, no earlier finished job for this customer, or
   * fewer than `LOCAL_PROOF_MIN_JOBS` finished jobs in the job's postcode district.
   */
  context: z
    .object({
      /** The customer's own wording of when they need it, as the job recorded it. */
      deadline: z
        .object({
          label: z.string().min(1).max(200),
          byDate: z.iso.date(),
        })
        .optional(),
      /** The business has finished an earlier job for this customer. Never beside `payerNamed`. */
      returning: z.literal(true).optional(),
      /**
       * Finished jobs in the job's postcode district, rounded down to a step of five so the page
       * never claims more than the record holds. Never below `LOCAL_PROOF_MIN_JOBS`.
       */
      localProof: z
        .object({ district: z.string().min(2).max(4), jobs: z.number().int().min(LOCAL_PROOF_MIN_JOBS) })
        .optional(),
    })
    .optional(),
  /**
   * The business's own Google rating and reviews, as the business copied them from its Google
   * profile (`quoting.reviews`). Never one handyman's. Absent while the business has set none.
   */
  reviews: BusinessReviews.omit({ checkedOn: true }).optional(),
  /**
   * The picture behind the page's greeting, as this link's own address for it: the scene of the
   * handyman who holds the job that fits the quote's kind of work, else the photo the business set.
   * Decoration only: never this customer's job or the handyman's real work. Absent while neither is set.
   */
  heroImageUrl: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * The hero's web-sized copies as an `img` `srcset` ("<url> 800w, <url> 1600w"), each an address
   * that names one set of bytes for ever. Absent while the hero has none (a photo set before they
   * were made): the page then shows `heroImageUrl` alone, which is the original.
   */
  heroImageSrcSet: z.string().min(1).max(2000).optional(),
  /**
   * Examples of the kind of work the business does, curated by the business (`quoting.work_gallery`).
   * The page puts no label on a tile and never ties one to the handyman.
   * Each `url` is this link's own address for the file. Absent while the gallery is empty.
   */
  workGallery: z
    .array(
      z.object({
        url: z.url({ protocol: /^https?$/ }),
        media: z.enum(WORK_EXAMPLE_MEDIA),
        caption: z.string().min(1).max(80),
        /** The business's own work, not an illustration: a video so marked is a reel. Absent for an example. */
        real: z.literal(true).optional(),
        /**
         * A video's first frame as a web-sized still, at this link's cacheable image address. Absent
         * for a photo, and for a video whose poster has not been made: the page then paints a dark card.
         */
        posterUrl: z.url({ protocol: /^https?$/ }).optional(),
        /**
         * A video's short muted preview clip, this link's own address for it
         * (`QUOTE_PAGE_ROUTES.workPreview`). Absent for a photo, and for a video that has none: its
         * card then moves with `url`.
         */
        previewUrl: z.url({ protocol: /^https?$/ }).optional(),
      }),
    )
    .min(1)
    .optional(),
  /**
   * The photos and videos the customer herself sent of this job, oldest first: only hers, only this
   * job's. Each `url` is this link's own address for the file (`QUOTE_PAGE_ROUTES.customerMedia`),
   * which redirects to a short-lived signed read. Absent while she has sent none.
   */
  customerMedia: z
    .array(
      z.object({
        url: z.url({ protocol: /^https?$/ }),
        media: z.enum(['photo', 'video']),
      }),
    )
    .min(1)
    .optional(),
  /**
   * The people the business shows on the price card (`quoting.team`), in its order: a first name, a
   * short role, and this link's own address for the photo. Never a rating, a job count or a check
   * per person. Absent while the business has added none.
   */
  team: z
    .array(
      z.object({
        firstName: z.string().min(1).max(24),
        role: z.string().min(1).max(32),
        photoUrl: z.url({ protocol: /^https?$/ }),
      }),
    )
    .min(1)
    .optional(),
  /**
   * The business's Wistia videos (`quoting.videos`), shown click to play, each with the poster it
   * shows before it plays (the business's, else Wistia's swatch). Absent while it has set none.
   */
  videos: z
    .array(QuoteVideo.extend({ posterUrl: z.url({ protocol: /^https$/ }) }))
    .min(1)
    .optional(),
  /**
   * How the Express page is set out for this link (docs/handover/quote-express): the variant of
   * each A/B test it is shown, the ready-to-pay sheet's settings, and the device wallet when the
   * payment provider offers one. None of
   * it is a price. Absent from a page served before it was carried: the page is then the baseline,
   * paid for by card.
   */
  express: z
    .object({
      variation: QuotePageVariation,
      /**
       * The ready-to-pay sheet, where the business has it on. Absent: the grown bar and Review and
       * pay.
       */
      sheet: QuoteSheetSettings.optional(),
      /**
       * How the price card offers the visit. Absent from a page served before the ways existed: one
       * Book, as that page was.
       */
      ways: z.enum(QUOTE_WAYS_TO_BOOK).optional(),
      /**
       * The device wallet (Apple Pay, Google Pay) through the provider's express element: its
       * public key, and whether the wallet sheet offers the visit day as its delivery options
       * (off unless the business has switched it on). Absent when the provider has none.
       */
      wallet: z
        .object({
          provider: z.enum(['stripe']),
          publishableKey: z.string().min(1),
          visitDays: z.boolean(),
        })
        .optional(),
    })
    .optional(),
  /**
   * Where "book again" goes: a WhatsApp message to the Handy desk naming the job, or the web form
   * carrying it when the business has no WhatsApp number. A form proves nothing of who sent it, so
   * there the job is only a note for the desk. Set only once the job is done or closed.
   */
  bookAgainPath: z.string().min(1).optional(),
  /**
   * The extras a customer who has booked may still add, at the price they were offered before
   * booking: added to what is paid after the job, until the day before the visit. Absent when none is
   * left or the time to add them has passed.
   */
  extrasToAdd: z
    .array(
      ServiceOptionOffer.pick({ option: true, label: true, summary: true }).extend({ pricePence: pence }),
    )
    .min(1)
    .optional(),
  /**
   * Where "Add another job" goes while a job is booked: the business's chat with the words started,
   * or its enquiry form when it has no WhatsApp number. The desk prices the new job as any other.
   */
  addJobPath: z.string().min(1).optional(),
  /** The preferred handyman could not take the repeat job; booking the displayed replacement is the customer’s choice. */
  repeatHandymanUnavailable: z.boolean().optional(),
  /**
   * Whether the customer is to give the job's address now, and the full postcode already held for it,
   * to fill in for them. Never the street address itself. On an open quote that can be booked here,
   * `needed` means there is no full postcode, which paying requires. On a paid quote it is sent only
   * while the job has no full address and has not ended. `search` is sent where the form can offer
   * address suggestions (`QUOTE_PAGE_ROUTES.addressSearch`).
   */
  serviceAddress: z
    .object({ needed: z.boolean(), postcode: z.string().nullable(), search: z.literal(true).optional() })
    .optional(),
  /**
   * The welcome gift on offer (the old app's welcome offer): one small job, done free on the same
   * visit, for a customer this business has not had a paid job from. Absent when the business has
   * it off, the customer is not eligible, or the pool is empty. Every rule is a business setting;
   * the page only shows what is here, and the checkout checks the pick again.
   */
  welcomeGift: z
    .object({
      /** The small jobs to pick one from: the business's own fixed-price services, at its list price. */
      options: z
        .array(
          z.object({
            id: z.uuid(),
            label: z.string().min(1),
            category: z.enum(JOB_CATEGORIES),
            listPricePence: pence,
            minutes: z.number().int().positive(),
          }),
        )
        .min(1),
      /** The kept lines must come to this, VAT included, for the gift to stay on the visit. */
      minQuotePence: pence,
      /** Set when the gift is a seasonal offer's: its name, so the page says "Christmas offer: one small job, on us". */
      offerName: z.string().min(1).optional(),
    })
    .optional(),
  /**
   * The priced service options the customer may add while they book: the same for every customer,
   * at the business's price. Absent when none is on offer, or once some are chosen: those are then
   * lines of the quote, each `lines` entry marked with its `serviceOption`.
   */
  serviceOptions: z.array(ServiceOptionOffer).min(1).optional(),
  /**
   * Extra work the handyman found on site, waiting for the customer to accept or decline before he
   * does it. `pricePence` is the new lines' own price; `otherWorkChanged` says he also changed the
   * time of work already booked; `lines` and `totalPence` are the job as it would then stand. Null
   * when nothing is waiting for them.
   */
  extraWork: z
    .object({
      /** Which proposal this is: the page's answer names it, so a later one is never answered for it. */
      extraWorkId: z.uuid(),
      title: z.string(),
      /** What the price changes by: the new lines less any agreed ones that come off. */
      pricePence: z.number().int(),
      /** The handyman's video of the work, when he made one and the store holds it. */
      videoUrl: z.string().nullable(),
      /** His photos of it, each a signed read link. The page shows them only where there is no video. */
      photoUrls: z.array(z.string()).optional(),
      /** Each line added, changed or taken off, and what it changes the price by. */
      changes: z.array(
        ExtraWorkChange.extend({
          pricePence: z.number().int(),
          /** The quote line this is about: the page matches it to a `lines` key, not by title. */
          lineKey: z.string().optional(),
        }),
      ),
      otherWorkChanged: z.boolean(),
      lines: z.array(QuotePageLine),

      totalPence: pence,
      /** The day only the extra work would be done, when the visit already booked cannot hold it. */
      later: z.object({ day: z.iso.date(), slot: z.enum(DIARY_SLOTS) }).nullable(),
      /** No day ahead can take it, so it cannot be accepted as things stand. */
      noDay: z.boolean(),
      /** Set when `handyman.handycam` is on: the page draws this as the payer's approval page. Absent otherwise. */
      payerPage: z.literal(true).optional(),
    })
    .nullable(),
  /** The changes to the work the customer has already answered, oldest first. Absent when none. */
  extraWorkRecord: z
    .array(
      z.object({
        extraWorkId: z.uuid(),
        outcome: z.enum(['accepted', 'declined']),
        at: z.iso.datetime(),
        title: z.string(),
        pricePence: z.number().int(),
        changes: z.array(ExtraWorkChange.extend({ pricePence: z.number().int() })),
        videoUrl: z.string().nullable(),
        photoUrls: z.array(z.string()).optional(),
      }),
    )
    .min(1)
    .optional(),
});
export type QuotePageView = z.infer<typeof QuotePageView>;

/**
 * The customer's answer to the extra work the page showed them, named by its id. Accepting names
 * the later visit the page showed, its day and part of the day, and nothing when it showed none: a
 * visit that has changed is refused.
 */
export const QuoteExtraWorkAnswer = z.strictObject({
  extraWorkId: z.uuid(),
  later: z.strictObject({ day: z.iso.date(), slot: z.enum(DIARY_SLOTS) }).optional(),
});
export type QuoteExtraWorkAnswer = z.infer<typeof QuoteExtraWorkAnswer>;

/** The customer says a finished job is not right. Opens one complaint for Ben. */
export const QuoteConcernRequest = z.strictObject({
  reason: z.enum(QUOTE_CONCERN_REASONS),
});
export type QuoteConcernRequest = z.infer<typeof QuoteConcernRequest>;

/**
 * The 14-day words the quote page's guarantee list and the booking confirmation give a homeowner
 * (Consumer Contracts Regulations 2013, regs 29 and 36): before they pay, and once they have.
 * Not next to the pay button, which carries no cancellation words.
 */
export const CANCELLATION_PERIOD_TITLE = 'You have 14 days from booking to cancel.';
export const CANCELLATION_PERIOD_DETAIL =
  "If you ask us to start sooner and then cancel, you pay for the work done. Once it's finished, you can't cancel.";
export const CANCELLATION_PERIOD_WORDS = `${CANCELLATION_PERIOD_TITLE} ${CANCELLATION_PERIOD_DETAIL}`;

/**
 * The words the customer's yes to an early start is recorded with, and the version they are kept
 * under. Change the words only with a new version.
 *
 * Version 1 is what a quote page opened before checkout stopped asking sent as a ticked box
 * (`startWithinCancellationPeriod`); it is kept as that, with its own words. Version 3 is the yes
 * given on the booking confirmation, at the door, or by booking a day inside the 14 (`EARLY_START_YES_VERSION`).
 */
export const EARLY_START_REQUEST = {
  version: 1,
  wording:
    'I ask for the work to start within the 14-day cancellation period. I understand that if I cancel after the work has started I will pay for the work done up to then, and that once the work is finished I can no longer cancel.',
} as const;

/**
 * The version a yes given after paying is kept under. Its words are whatever the message or the
 * handyman's prompt showed, passed to the writer by that caller: the writer holds no copy of them.
 */
export const EARLY_START_YES_VERSION = 3;

/** What the handyman's app tells him while the customer has been asked at the door and has not said yes. */
export const earlyStartWaitWords = (customerFirstName: string): string =>
  `Wait for ${customerFirstName.trim() ? `${customerFirstName.trim()}'s` : "the customer's"} yes before you start.`;

/**
 * Book and pay in one step: the date and the part of the day, and the deposit or all of it.
 *
 * Where the quote offers date tiers, `tier` names one: Pick a Day takes `day` and `slot`; Flex takes
 * the `days` the customer offers, and the route picks one; Relax takes no day, and the business
 * picks one in its window. `declined` names the lines the customer leaves out (PRD requirements 20
 * and 21). Without them, every line, at the quote's own price, on `day` and `slot`.
 */
export const QuoteCheckoutRequest = z
  .strictObject({
    day: day.optional(),
    slot: slot.optional(),
    paymentOption: z.enum(PAYMENT_OPTIONS),
    tier: z.enum(FLEX_TIERS).optional(),
    days: z.array(day).min(1).max(14).optional(),
    declined: z.array(lineKey).max(50).optional(),
    /** The welcome gift the customer picked: one of `welcomeGift.options`, by id. */
    gift: z.uuid().optional(),
    /**
     * A quote page opened before checkout stopped asking for a tick sends this for Priority. It is
     * optional and kept as version 1 of the request; no page sends it now, and nothing needs it.
     */
    startWithinCancellationPeriod: z.literal(true).optional(),
    /** The service options the customer adds: each one of `serviceOptions`. */
    options: ServiceOptionSet.optional(),
    /** The two hours the customer wants, when they add the arrival window: needs Pick a Day and sits inside the part of the day picked. */
    arrivalWindow: z.enum(ARRIVAL_WINDOW_STARTS).optional(),
    /**
     * The tenant a landlord gives when they add `tenant_liaison` at a home with no tenant on record:
     * recorded as living there, and sent the day picker's link once the visit is booked.
     */
    tenant: TenantAtHome.optional(),
    /**
     * Pay in the device wallet: the answer is a `QuoteWalletCheckoutStarted`, whose secret the
     * provider's script confirms the payment with, in place of a pay page.
     */
    wallet: z.literal(true).optional(),
  })
  .refine((request) => request.tier !== undefined || (request.day && request.slot), {
    message: 'a date and a part of the day, or a tier',
  });
export type QuoteCheckoutRequest = z.infer<typeof QuoteCheckoutRequest>;

/** What the quote comes to for a choice: the lines the customer keeps and the tier, before they book. */
export const QuoteChoicePriceRequest = z.strictObject({
  tier: z.enum(FLEX_TIERS).optional(),
  declined: z.array(lineKey).max(50).default([]),
  /** The welcome gift picked: its minutes go into the days on offer. Its price is £0. */
  gift: z.uuid().optional(),
  /** The service options added: their prices go into the total, and their minutes into the days. */
  options: ServiceOptionSet.default([]),
  /** The day picked on Pick a Day: its route band goes into the total. */
  day: day.optional(),
  /** The part of the day picked: an evening adds its fee to the total. */
  slot: slot.optional(),
});
export type QuoteChoicePriceRequest = z.input<typeof QuoteChoicePriceRequest>;

/** The price of a choice, as the price writer works it out and the charge would take it. */
export const QuoteChoicePrice = z.object({
  adjustments: z.array(QuotePriceAdjustment).optional(),
  dates: z.array(z.object({ day, slots: z.array(slot).min(1) })).optional(),
  dateTiers: z.array(QuoteDateTier).optional(),
  /**
   * Each service option on offer, priced for this choice: what it would add, whether or not it is
   * chosen. The total and every tier's total include the ones chosen.
   */
  serviceOptions: z.array(z.object({ option: z.enum(SERVICE_OPTIONS), pricePence: pence })).optional(),
  payInFull: z.object({ duePence: pence, discountPence: pence }).optional(),
  totalPence: pence,
  /** What the tier takes off the lines kept. */
  discountPence: pence,
  /** What Priority's premium adds to the lines kept; absent on other tiers. */
  premiumPence: pence.optional(),
  /** What an evening visit adds by the fee its version froze; absent for any other part of the day. */
  eveningPence: pence.optional(),
  /** What the day picked on Pick a Day adds by its route band; absent otherwise. */
  routeBandPence: pence.optional(),
  /** What the fast-track booking adds as its own line, on Handy's instant price sold fast-track; absent otherwise. */
  fastTrackPence: pence.optional(),
  /** What the £50 price step took off the labour so the total sits £1 under the step. Absent where it did not apply. */
  stepPence: pence.optional(),
  /**
   * Each job kept, at its price for this choice before the tier: the lines kept are priced as if
   * they were the whole quote, so a job's price can move when another is crossed out (the time
   * block). The page shows these in place of the quote's own line prices.
   */
  lines: z.array(z.object({ key: lineKey, pricePence: pence })).optional(),
  vatPence: pence,
  deposit: z.object({ duePence: pence, balancePence: pence }),
  /**
   * Customer picks, on a job sold by guide range only: Handy's guide range for this choice (the lines
   * kept and the tier), inclusive, whole pounds. Absent when Handy's price is bookable now.
   */
  guide: z.object({ lowPence: pence, highPence: pence }).optional(),
});
export type QuoteChoicePrice = z.infer<typeof QuoteChoicePrice>;

/** "Message us" was asked for: whether the business's WhatsApp went to the customer, and its number. */
export const QuoteMessageUsSent = z.object({
  sent: z.boolean(),
  /** The business's WhatsApp number in E.164, which the page opens. Null when it has none. */
  whatsapp: z.string().nullable(),
});
export type QuoteMessageUsSent = z.infer<typeof QuoteMessageUsSent>;

/** Where the customer pays, what for, and until when their date is kept. */
export const QuoteNeedsConfirmation = z.object({ needsConfirmation: z.literal(true) });

export const QuoteCheckoutStarted = z.object({ payUrl: z.string(), amountPence: pence, holdExpiresAt: at });
export type QuoteCheckoutStarted = z.infer<typeof QuoteCheckoutStarted>;

/**
 * A wallet payment started: the date is held and the provider has a payment waiting to be
 * confirmed. `clientSecret` is the provider's, for its own script and this one payment; the page
 * hands it over and keeps it nowhere.
 */
export const QuoteWalletCheckoutStarted = z.object({
  clientSecret: z.string().min(1),
  amountPence: pence,
  holdExpiresAt: at,
});
export type QuoteWalletCheckoutStarted = z.infer<typeof QuoteWalletCheckoutStarted>;

/** The quote page's routes. `:token` is the quote link's token. */
export const CustomerCompletionRequest = z
  .strictObject({
    verdict: z.enum(['happy', 'not_happy']),
    reason: z.string().trim().min(1).max(2000).optional(),
  })
  .refine((value) => value.verdict !== 'not_happy' || !!value.reason, { message: 'A reason is required.' });
export type CustomerCompletionRequest = z.infer<typeof CustomerCompletionRequest>;

/** The customer widens the window to the one the page offered as `window.wider`. */
export const QuoteWidenWindowRequest = z.strictObject({ to: z.enum(WINDOW_URGENCY) });
export type QuoteWidenWindowRequest = z.infer<typeof QuoteWidenWindowRequest>;

/**
 * What the public website shows of the quote page's showcase (`quoting.reviews`, `quoting.work_gallery`,
 * `quoting.team`, `quoting.videos`): the same shaping as the quote page, each part but the
 * cancellation terms absent while the business has set none (the terms come from the cancellation
 * setting and are always present), with addresses that name the business instead of a quote link. No customer
 * or handyman data.
 */
export const PublicShowcaseView = z.object({
  /** The cancellation terms customers are told, in words: always present, the default terms until the business sets its own. */
  cancellation: z.object({ terms: z.string().min(1).max(400) }),
  reviews: BusinessReviews.omit({ checkedOn: true }).optional(),
  workGallery: z
    .array(
      z.object({
        url: z.url({ protocol: /^https?$/ }),
        media: z.enum(WORK_EXAMPLE_MEDIA),
        caption: z.string().min(1).max(80),
        real: z.literal(true).optional(),
        posterUrl: z.url({ protocol: /^https?$/ }).optional(),
      }),
    )
    .min(1)
    .optional(),
  team: z
    .array(
      z.object({
        firstName: z.string().min(1).max(24),
        role: z.string().min(1).max(32),
        photoUrl: z.url({ protocol: /^https?$/ }),
      }),
    )
    .min(1)
    .optional(),
  videos: z
    .array(QuoteVideo.extend({ posterUrl: z.url({ protocol: /^https$/ }) }))
    .min(1)
    .optional(),
});
export type PublicShowcaseView = z.infer<typeof PublicShowcaseView>;

/** The website's public routes into the showcase. No sign-in and no token: the business id is the whole of which business. */
export const PUBLIC_SHOWCASE_ROUTES = {
  /** GET: the showcase as `PublicShowcaseView`. Cacheable for a few minutes. */
  view: '/public/v1/showcase/:businessId',
  /** GET: one web-sized WebP copy of a showcase picture, named by its hash, cacheable for ever. */
  image: '/public/v1/showcase/:businessId/images/:documentId/:sha256.webp',
  /** GET: a gallery file or team photo as a redirect to a short-lived signed read. */
  media: '/public/v1/showcase/:businessId/media/:documentId',
} as const;

export const QUOTE_PAGE_ROUTES = {
  completion: '/public/v1/quotes/:token/completion',
  /** GET: the quote as it stands. Reads only. */
  view: '/public/v1/quotes/:token',
  /**
   * GET: the photo of the handyman who holds the job, the page's skin. Redirects to a short-lived
   * signed read of it; 404 when he has none. The page's `skin.photoUrl` points here while the
   * photo has no web-sized copy.
   */
  handymanPhoto: '/public/v1/quotes/:token/handyman-photo',
  /**
   * GET: one example from the business's work gallery. Redirects to a short-lived signed read of it;
   * 404 when it is not in the gallery. The page's `workGallery[].url` points here for a video, and
   * for a photo with no web-sized copy.
   */
  workExample: '/public/v1/quotes/:token/work/:documentId',
  /**
   * GET: a gallery video's muted preview clip. Redirects to a short-lived signed read of it; 404
   * when the video is not in the gallery or has no clip. The page's `workGallery[].previewUrl`.
   */
  workPreview: '/public/v1/quotes/:token/work/:documentId/preview',
  /**
   * GET: one web-sized copy (WebP) of a picture the page shows: its hero, a gallery example or
   * video poster, the handyman's face or one of his scenes, or a team member's face. `:sha256` is
   * the copy's own hash, so the address names one set of bytes for ever: answered with the bytes,
   * cacheable for a year and immutable, with that hash as its ETag. 404 when the picture is not on
   * this page or the copy is not one of its own.
   */
  pageImage: '/public/v1/quotes/:token/images/:documentId/:sha256.webp',
  /** GET: the page's hero image. Redirects to a short-lived signed read; 404 while none is set. */
  heroImage: '/public/v1/quotes/:token/hero',
  /**
   * GET: one of the customer's own photos or videos of this link's job. Redirects to a short-lived
   * signed read of it; 404 when it is not hers, not this job's, erased or not yet stored. The page's
   * `customerMedia[].url` points here.
   */
  customerMedia: '/public/v1/quotes/:token/media/:documentId',
  /**
   * GET: one scene of the handyman who holds the job (`HANDYMAN_SCENE_SLOTS`). Redirects to a
   * short-lived signed read of it; 404 when he has none in that slot. The page's `skin.scenes` point
   * here while a scene has no web-sized copy.
   */
  handymanScene: '/public/v1/quotes/:token/scene/:slot',
  /**
   * GET: one team member's photo. Redirects to a short-lived signed read of it; 404 when the photo
   * is not on the team. The page's `team[].photoUrl` points here while the photo has no web-sized
   * copy.
   */
  teamPhoto: '/public/v1/quotes/:token/team/:documentId',
  /** POST: the customer has the page open. The first one starts the price lock. Answers the view. */
  open: '/public/v1/quotes/:token/open',
  /** POST a `QuoteCheckoutRequest`: hold the date and start the payment. Answers `QuoteCheckoutStarted`. */
  checkout: '/public/v1/quotes/:token/checkout',
  /** POST: the customer asks for an expired quote again, its one reissue. Answers the view. */
  refresh: '/public/v1/quotes/:token/refresh',
  /** POST: the customer cancels the payment in progress, to choose again. Answers the view. */
  cancel: '/public/v1/quotes/:token/cancel',
  /** POST a `QuoteExtraWorkAnswer`: the customer accepts the extra work the page showed. Answers the view. */
  acceptExtraWork: '/public/v1/quotes/:token/extra-work/accept',
  /** POST a `QuoteExtraWorkAnswer`: the customer declines the extra work the page showed. Answers the view. */
  declineExtraWork: '/public/v1/quotes/:token/extra-work/decline',
  /** POST a `QuoteConcernRequest`: the customer says the finished job is not right. Answers the view. */
  concern: '/public/v1/quotes/:token/concern',
  /**
   * POST a `QuoteWidenWindowRequest`: the customer widens the window the dates are looked for in, to
   * a wider one. Answers the view.
   */
  widenWindow: '/public/v1/quotes/:token/window',
  /** POST a `DateChangeChoice`: a paid customer whose job has no day books one. Answers the view. */
  pickDay: '/public/v1/quotes/:token/day',
  holdDateChange: '/public/v1/quotes/:token/date-change/hold',
  confirmDateChange: '/public/v1/quotes/:token/date-change/confirm',
  /** POST a `QuoteChoicePriceRequest`: what the lines kept come to at a tier. Reads only. Answers `QuoteChoicePrice`. */
  price: '/public/v1/quotes/:token/price',
  /**
   * POST a `QuoteApproveRequest`: a landlord approves a tenant's repair, or their own job on the day
   * they picked or left to their tenant (`tenantPicks`), at the price shown, charged to the card on their plan. Answers the view; refused with
   * `quote_changed` (the price shown is no longer the one that stands), `price_expired`,
   * `no_saved_card`, `not_bookable`, `payment_in_progress` (a payment is already being taken),
   * `pick_a_day` (their own job, with no day picked), `slot_unavailable` (the day picked has gone) or
   * `card_declined` (402). A day on a tenant's repair is 422, and so is `tenantPicks` on their own job
   * where nobody rents the home or beside a day.
   */
  approveSavedCard: '/public/v1/quotes/:token/approve',
  /** POST: the customer asks to message the business. Its WhatsApp goes to them through the gate. Answers `QuoteMessageUsSent`. */
  messageUs: '/public/v1/quotes/:token/message-us',
  /** POST a `QuotePageInteraction`: something the customer did on the page, kept for the A/B tests. Answers `{ ok: true }`. */
  interaction: '/public/v1/quotes/:token/interactions',
  /**
   * POST a `QuoteServiceAddressRequest`: the customer gives the job's full service address, once they
   * have paid or, on an open quote, before. Answers the view; refused with a
   * `QuoteServiceAddressRefusal`.
   */
  serviceAddress: '/public/v1/quotes/:token/address',
  /**
   * POST a `QuoteExtrasRequest`: the customer adds extras to the job they have booked, until the day
   * before the visit. Nothing is charged then: they join what is paid after the job. Answers the
   * view; refused with a `QuoteExtrasRefusal`.
   */
  extras: '/public/v1/quotes/:token/extras',
  /**
   * POST a `QuoteAddressSearchRequest`: addresses near the job that match what the customer is typing.
   * Answers `QuoteAddressSuggestions`; refused with a `QuoteAddressSearchRefusal`. Nothing is kept.
   */
  addressSearch: '/public/v1/quotes/:token/address/search',
  /**
   * POST a `QuoteAddressPickRequest`: the parts of one suggested address, to fill the form with. Answers
   * `QuoteAddressPicked`; refused with a `QuoteAddressSearchRefusal`. Nothing is kept: the address is
   * saved only when the customer sends it to `serviceAddress`.
   */
  addressPick: '/public/v1/quotes/:token/address/pick',
  /** Customer picks: the named offers and instant booking (./api-picks). */
  ...PICKS_QUOTE_PAGE_ROUTES,
} as const;

/** A full UK postcode, written as a person might: outward code, an optional space, inward code. */
const FULL_UK_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;

/** The job's full service address, as the customer types it on the quote page. */
export const QuoteServiceAddressRequest = z.strictObject({
  line1: z.string().trim().min(1).max(120),
  line2: z.string().trim().max(120).optional(),
  town: z.string().trim().min(1).max(80),
  postcode: z.string().trim().max(10).regex(FULL_UK_POSTCODE),
});
export type QuoteServiceAddressRequest = z.infer<typeof QuoteServiceAddressRequest>;

/** The extras a customer adds to a booked job: each one the page offered. */
export const QuoteExtrasRequest = z.strictObject({
  options: z.array(z.enum(SERVICE_OPTIONS)).min(1).max(SERVICE_OPTIONS.length),
});
export type QuoteExtrasRequest = z.infer<typeof QuoteExtrasRequest>;

/** The fewest characters worth asking the address provider about, and the most it is sent. */
export const QUOTE_ADDRESS_SEARCH_MIN = 3;
export const QUOTE_ADDRESS_SEARCH_MAX = 100;
/**
 * One address entry, from the first keystroke to the pick: the page makes it, and the provider bills
 * the entry's requests together by it.
 */
const addressSession = z.uuid();

export const QuoteAddressSearchRequest = z.strictObject({
  input: z.string().trim().min(QUOTE_ADDRESS_SEARCH_MIN).max(QUOTE_ADDRESS_SEARCH_MAX),
  session: addressSession,
});
export type QuoteAddressSearchRequest = z.infer<typeof QuoteAddressSearchRequest>;

export const QuoteAddressSuggestions = z.object({
  suggestions: z.array(z.object({ id: z.string(), main: z.string(), secondary: z.string() })).max(5),
});
export type QuoteAddressSuggestions = z.infer<typeof QuoteAddressSuggestions>;

export const QuoteAddressPickRequest = z.strictObject({
  id: z
    .string()
    .max(300)
    .regex(/^[A-Za-z0-9_-]+$/),
  session: addressSession,
});
export type QuoteAddressPickRequest = z.infer<typeof QuoteAddressPickRequest>;

/** A picked address as the form's fields. A part the provider does not hold is empty, for her to type. */
export const QuoteAddressPicked = z.object({
  line1: z.string().max(120),
  line2: z.string().max(120),
  town: z.string().max(80),
  postcode: z.string().max(10),
});
export type QuoteAddressPicked = z.infer<typeof QuoteAddressPicked>;

/** Where a quote link points: the address that is sent, with the link preview in its head. */
export const quoteLinkPath = (token: string): string => `/q/${encodeURIComponent(token)}`;
/** Where the API serves a balance invoice's PDF. The token is the whole credential. */
export const invoicePdfPath = (token: string): string =>
  `/public/v1/invoices/${encodeURIComponent(token)}.pdf`;
/** Where the web app shows a quote. */
export const quotePagePath = (token: string): string => `/quote/${encodeURIComponent(token)}`;

/**
 * The public web form. The business is the address, not a field. A phone or an email is how a reply
 * can be sent; the route refuses a form that has neither.
 */
export const FormEnquiryRequest = z.strictObject({
  submissionId: id,
  name: z.string().max(120).optional(),
  phone: z.string().max(40).optional(),
  email: z.string().max(254).optional(),
  message: z.string().trim().min(1).max(4000),
  postcode: z.string().max(12).optional(),
  /**
   * The seasonal offer the page the customer came from advertised. A key no offer holds, or one
   * outside its dates, is accepted and ignored, so a page cached past the close never fails a form.
   */
  offer: z.string().max(48).optional(),
  /**
   * Where the customer first landed on the website and the campaign tags they came with. Kept only
   * as a closed shape (`cleanTouch`); a field that is wrong is dropped, never a reason to refuse.
   */
  touch: TouchClaim.optional().catch(undefined),
  /** The hidden field a person never sees: a bot fills it in (the router's pre-filter, WP1). */
  honeypot: z.string().max(200).optional(),
  /** How long the form was open before it was sent, in milliseconds, as the page measured it. */
  elapsedMs: z.number().int().min(0).optional(),
});
export type FormEnquiryRequest = z.infer<typeof FormEnquiryRequest>;

/** The form was recorded, or it was the same submission again. Either way the page says so. */
export const FormEnquiryAccepted = z.object({ ok: z.literal(true) });
export type FormEnquiryAccepted = z.infer<typeof FormEnquiryAccepted>;

/** Where the web form posts. The business id is the whole of which business the enquiry joins. */
export const formEnquiryPath = (businessId: string): string =>
  `/v1/forms/${encodeURIComponent(businessId)}/enquiry`;

// ---------------------------------------------------------------- the suggested day

/** Whether a stop on his day is still an offer or already his. */
export const DAY_STOP_STATES = ['offer', 'accepted'] as const;
export type DayStopState = (typeof DAY_STOP_STATES)[number];

/**
 * One job or home visit on the suggested day. His pay, never the customer's price. The area is the
 * town and the district.
 */
export const SuggestedDayStop = z.object({
  /** Null on a home visit, which is not a job. */
  jobId: id.nullable(),
  /** Set on a home visit. Its `payPence` is what finishing the visit earns him. */
  visitId: id.optional(),
  title: z.string(),
  area: z.string().nullable(),
  state: z.enum(DAY_STOP_STATES),
  offerId: id.nullable(),
  expiresAt: at.nullable(),
  /** When the work starts, UTC. */
  startAt: at,
  durationMinutes: minutes,
  /** The drive from the previous job. The first job is 0: the run from home is not part of the day. */
  driveMinutesBefore: minutes,
  payPence: z.number().int().nonnegative(),
  /**
   * The customer's booking for it on this day (PRD requirement 19): `held` while they pay the
   * deposit, `confirmed` once paid. Absent or null when nothing is booked.
   */
  booking: z.enum(['held', 'confirmed']).nullable().optional(),
  /** Where to collect the job's parts, by merchant: never a cost. Absent until they are listed. */
  parts: z.array(PartsByMerchant).optional(),
});
export type SuggestedDayStop = z.infer<typeof SuggestedDayStop>;

/**
 * One suggested day for one handyman: the jobs in order, and his pay against the aim.
 * An empty `stops` is a clear day.
 */
export const SuggestedDayView = z.object({
  day: z.iso.date(),
  aimPence: z.number().int().positive(),
  totalPayPence: z.number().int().nonnegative(),
  jobCount: count,
  workMinutes: minutes,
  withinDriveLimit: z.boolean(),
  maxDriveMinutes: z.number().int().positive(),
  stops: z.array(SuggestedDayStop),
});
export type SuggestedDayView = z.infer<typeof SuggestedDayView>;

/**
 * One date the customer can be offered, in the order the picker should show it. A customer is given
 * the day alone; why it is ranked there is the handyman's day and his pay, and only the desk sees it.
 */
export const SuggestedDate = z.object({
  day: z.iso.date(),
  /** The desk only. A handyman is already nearby that day. */
  grouped: z.boolean().optional(),
  /** The desk only. How far that day's pay would be from the aim, in pence. */
  aimGapPence: z.number().int().nonnegative().optional(),
  /** The desk only. His pay for that day. */
  payPence: z.number().int().nonnegative().optional(),
});
export type SuggestedDate = z.infer<typeof SuggestedDate>;

/** The dates a job could be booked, best first. */
export const SuggestedDatesView = z.object({
  jobId: id,
  days: z.array(SuggestedDate),
});
export type SuggestedDatesView = z.infer<typeof SuggestedDatesView>;

// ---------------------------------------------------------------- the handyman's messages

/**
 * The app choices for a handyman's fixed quick replies, not approved Meta template ids.
 * The bodies live with the sender (`HANDYMAN_MESSAGE_TEMPLATES` in @handy-os/comms);
 * these are the ids the request may name.
 */
export const HANDYMAN_PRESET_IDS = [
  'on_my_way',
  'running_late',
  'arrived',
  'need_access',
  'ask_for_photos',
] as const;
export type HandymanPresetId = (typeof HANDYMAN_PRESET_IDS)[number];

export const HandymanPreset = z.object({
  id: z.enum(HANDYMAN_PRESET_IDS),
  label: z.string(),
  body: z.string(),
});
export type HandymanPreset = z.infer<typeof HandymanPreset>;

/** One message on the job's thread. No phone number and no address: she sees the business number. */
export const ThreadMessage = z.object({
  id,
  at,
  direction: z.enum(['in', 'out']),
  /** Who it reads as. The desk's own replies are `desk`; his are `handyman`. */
  from: z.enum(['customer', 'handyman', 'desk']),
  body: z.string(),
  /** Unsupported customer attachments remain visible after he takes over contact. */
  unopened: z.array(z.enum(['voice note', 'document'])).optional(),
  /** A phone call on the job: `body` is its transcript, a line per speaker ("[Handyman]: ..."). */
  call: z.literal(true).optional(),
  /** A call the office took or made on his job, not his own: he should read what was said. */
  office: z.literal(true).optional(),
  /** The customer's photos and videos on this message, each a signed read link. */
  media: z.array(z.object({ url: z.string(), kind: z.enum(['photo', 'video']) })).optional(),
  status: z.enum(['received', 'pending', 'sent', 'delivered']),
});
export type ThreadMessage = z.infer<typeof ThreadMessage>;

export const ThreadWindow = z.object({
  state: z.enum(['open', 'shut']),
  /** Where a message would go now. Null when there is no address to send to. */
  channel: z.enum(['whatsapp', 'sms', 'email']).nullable(),
  /** When an open WhatsApp window shuts. Null otherwise. */
  opensUntil: at.nullable(),
  /** Plain words when he cannot type freely, or when nothing can be sent. */
  notice: z.string().nullable(),
});
export type ThreadWindow = z.infer<typeof ThreadWindow>;

/** The Messages tab: the thread, the window, and the quick messages. No phone number and no address. */
export const HandymanThreadView = z.object({
  jobId: id,
  customerName: z.string(),
  banner: z.string(),
  window: ThreadWindow,
  presets: z.array(HandymanPreset),
  messages: z.array(ThreadMessage),
  events: z.array(
    z.object({
      id,
      at,
      label: z.string(),
      tone: z.enum(['neutral', 'success', 'warning']),
    }),
  ),
  /** The newest complaint passed to him on this job that no reply of his has answered yet. */
  openComplaintTurnId: id.nullable().optional(),
  /** Every turn of the offered complaint's own burst, the first included, as it was recorded. */
  openComplaintTurnIds: z.array(id).optional(),
});
export type HandymanThreadView = z.infer<typeof HandymanThreadView>;

/** One existing job thread. Read receipts are unavailable; needsReply is a latest-turn hint. */
export const HandymanConversation = z.object({
  jobId: id,
  customerName: z.string(),
  title: z.string(),
  area: z.string().nullable(),
  photoUrl: z.string().nullable(),
  lastMessage: ThreadMessage,
  needsReply: z.boolean(),
});
export type HandymanConversation = z.infer<typeof HandymanConversation>;

export const HandymanInboxView = z.object({
  conversations: z.array(HandymanConversation),
});
export type HandymanInboxView = z.infer<typeof HandymanInboxView>;

/**
 * A receipt he added on the day: the material, how many, what he paid, and the receipt photo already
 * stored on the job. It is for Ben to check. It does not change the quote, and it is not added to his pay.
 */
export const JobReceiptRequest = z.object({
  name: z.string().trim().min(1).max(80),
  quantity: z.number().int().min(1).max(1_000),
  receiptUnitPence: z.number().int().min(1).max(100_000_000),
  documentId: id,
  /** The quote line the material was bought for. Absent: measured against the whole job's materials. */
  lineKey: z.string().trim().min(1).max(80).optional(),
});
export type JobReceiptRequest = z.infer<typeof JobReceiptRequest>;

/**
 * What became of the receipt. `repaid`: within what the quote allowed for materials, so it is in his
 * pay with no check. `overspend`: above it by `overspendPence`; Ben checks the receipt, and the
 * customer is asked to approve the difference before the work continues (`askedCustomer`).
 */
export const JobReceiptResult = z.object({
  documentId: id,
  outcome: z.enum(['repaid', 'overspend']).optional(),
  overspendPence: z.number().int().nonnegative().optional(),
  askedCustomer: z.boolean().optional(),
});
export type JobReceiptResult = z.infer<typeof JobReceiptResult>;

/** What he sends. A preset wins when both are set: its signed words, not the text beside it. */
export const HandymanMessageRequest = z.object({
  text: z.string().optional(),
  preset: z.enum(HANDYMAN_PRESET_IDS).optional(),
  /** The complaint handoff this message answers (the thread view's `openComplaintTurnId`). */
  answersComplaint: id.optional(),
  idempotencyKey: z.string().min(1).max(200),
});
export type HandymanMessageRequest = z.infer<typeof HandymanMessageRequest>;

/**
 * What the send did. `blocked` was stopped by a safety check: nothing was sent, and the words say
 * what to change. `failed` did not reach them; he can try the same message again.
 */
export const HandymanMessageResult = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('sent'),
    turnId: id,
    channel: z.enum(['whatsapp', 'sms', 'email']),
    fellBackToSms: z.boolean(),
    body: z.string(),
  }),
  z.object({
    outcome: z.literal('blocked'),
    explanations: z.array(z.string().min(1)).min(1),
    presets: z.array(HandymanPreset),
  }),
  z.object({
    outcome: z.literal('failed'),
    explanation: z.string().min(1),
  }),
]);
export type HandymanMessageResult = z.infer<typeof HandymanMessageResult>;

/**
 * A message held because it named none of her live jobs, as the desk reads it to decide: her
 * words, oldest first, how many photos each brought, and the jobs it was held between.
 */
export const HeldTurnView = z.object({
  materialReviewRequired: z.boolean().optional(),
  turnId: id,
  customerName: z.string(),
  messages: z.array(
    z.object({
      id,
      at,
      channel: z.string(),
      body: z.string(),
      photos: z.number().int().nonnegative(),
    }),
  ),
  jobs: z.array(JobCard),
  /** The jobs that are still live: only these can take the message. With none, he can only close the card. */
  routableJobIds: z.array(id),
  attributedJobId: id.optional(),
});
export type HeldTurnView = z.infer<typeof HeldTurnView>;

/** Ben's answer to a message held because it named none of her live jobs: the job it is about. */
export const CloseHeldTurnRequest = z.object({ note: z.string().trim().min(1).optional() });
export const RouteHeldTurnRequest = z.object({ jobId: id });
export type RouteHeldTurnRequest = z.infer<typeof RouteHeldTurnRequest>;

export const RouteHeldTurnResult = z.object({ outcome: z.literal('routed'), jobId: id });
export type RouteHeldTurnResult = z.infer<typeof RouteHeldTurnResult>;

export const CloseHeldTurnResult = z.object({ outcome: z.literal('done') });
export type CloseHeldTurnResult = z.infer<typeof CloseHeldTurnResult>;

// ---------------------------------------------------------------- the routes

// ---------------------------------------------------------------- the handyman's quote

/** A material on the quote, as the handyman sees it: the item and how many, never what it costs the customer. */
export const HandymanMaterial = z.object({
  skuCode: z.string().nullable(),
  name: z.string(),
  quantity: z.number().int().positive(),
  /** True when he added it from a receipt or price photo. The price list has no such row. */
  receipt: z.boolean(),
  /** Set for a receipt or price photo already filed. He does not type it again. */
  receiptDocumentId: id.optional(),
  /** Unit cost backed by the receipt or price photo. Returned read-only, never the customer's price. */
  receiptUnitPence: z.number().int().positive().optional(),
  /** Priced from a shelf or web price photo at quote time: the receipt is owed after purchase. */
  pricePhoto: z.literal(true).optional(),
  /** An allowance: an estimate for a part the price list does not hold. Shown, and not his to edit here. */
  estimate: z.literal(true).optional(),
  /** The customer supplies it: nothing is charged and he does not buy it. */
  customerSupplies: z.literal(true).optional(),
});
export type HandymanMaterial = z.infer<typeof HandymanMaterial>;

/** One line, with its server-defined time envelope. No price. */
export const HandymanQuoteLine = z.object({
  lineKey: z.string(),
  description: z.string(),
  /** The line's job category, for its icon when there are no photos. Absent from a view served before it was carried. */
  category: z.enum(JOB_CATEGORIES).optional(),
  /** Scope notes already stored on the priced quote line. */
  assumptions: z.array(z.string()).optional(),
  notIncluded: z.array(z.string()).optional(),
  /** What will be done, step by step, as the draft words it for the customer. Empty when none was drafted. */
  steps: z.array(z.string()).optional(),
  minutes: minutes,
  aiMinutes: minutes.nullable(),
  /** Server step defining the envelope width, not the UI tap size. Null without an estimate. */
  stepMinutes: z.number().int().positive().nullable(),
  allowedLowMinutes: minutes.nullable(),
  allowedHighMinutes: minutes.nullable(),
  materials: z.array(HandymanMaterial),
  /** How sure the draft was of this line's time and materials. Null when the draft gave no confidence. */
  confidence: z.enum(ESTIMATE_CONFIDENCES).nullable().optional(),
  /** On a redraft: the line is new, or its wording, time or materials changed from the version he sent back. */
  changedInRedraft: z.boolean().optional(),
});
export type HandymanQuoteLine = z.infer<typeof HandymanQuoteLine>;

/**
 * The quote the assigned handyman approves or edits. His pay is the only money on it. The standing
 * version is the one a decision names; a held version, when there is one, is `pendingDecision`.
 */
export const HandymanQuoteView = z.object({
  /** A successful outbound-gate send for this standing version. Approval alone is not a send. */
  linkSent: z.boolean().optional(),
  jobId: id,
  quoteId: id,
  versionId: id,
  versionNo: z.number().int().min(1),
  status: z.enum(QUOTE_VERSION_STATUSES),
  /** A draft can be changed. An approved quote is already with the customer. */
  editable: z.boolean(),
  pendingDecision: z.boolean(),
  /** What he is paid for this version. Not the customer's price. */
  payPence: z.number().int().nonnegative(),
  /**
   * How this version is set out for the customer, from the directives kept with it when it was
   * drafted: how much detail, and what it leads with. Standard where none were kept. It is how the
   * quote reads, never why: no picture fact, evidence or customer wording is here, and no price.
   * Absent from a view served before it was carried.
   */
  customerVersion: QuotePagePresentation.pick({ detail: true, leadWith: true }).optional(),
  /**
   * Whether the welcome gift is on offer to this customer with this quote: one small job done free
   * on the same visit, which the business pays him for. Never what it is worth to the customer.
   * Absent from a view served before it was carried.
   */
  welcomeGift: z.boolean().optional(),
  /**
   * True when the customer has sent no photo or video of the job: he is quoting from the
   * description, so he confirms every assumption before it goes and may ask for photos. Absent from
   * a view served before it was carried.
   */
  withoutMedia: z.boolean().optional(),
  maxSteps: z.number().int().nonnegative(),
  lines: z.array(HandymanQuoteLine),
  /**
   * The either-or options the customer is offered, each in place of one line above. He times and
   * approves each like a line; `payPence` leaves them out. Absent when the quote has none.
   */
  alternatives: z.array(HandymanQuoteLine.extend({ insteadOfLineKey: z.string() })).optional(),
  /** What the draft could not settle, each with how much it could move the quote (PRD requirement 13). */
  openQuestions: z
    .array(z.object({ question: z.string(), impact: z.enum(OPEN_QUESTION_IMPACTS) }))
    .optional(),
  /**
   * He sent this draft back with his note, and the quote agent is redrafting it: nothing on it can be
   * decided until the redraft stands (PRD requirement 14).
   */
  sentBack: z.boolean().optional(),
  /** He flagged that he must see the job before he quotes it: Ben decides, and the draft waits. */
  visitFlagged: z.boolean().optional(),
  /** This draft is the quote agent's redraft of the version he sent back. */
  redraftOf: z.object({ versionNo: z.number().int().min(1) }).optional(),
  /** Price-list materials he may add, by name. No costs. */
  catalogue: z.array(z.object({ skuCode: z.string(), name: z.string() })),
  /**
   * The rates the quote is priced at, read-only (PRD requirement 17): his pay an hour for each line's
   * kind of work and the markup on materials. No edit carries them. `source` is `profile` once his
   * profile keeps his rates, `business` while they come from the business's pricing settings.
   */
  rates: z.object({
    source: z.enum(['profile', 'business']),
    materialsMarkupPercent: z.number().nonnegative(),
    lines: z.array(z.object({ lineKey: z.string(), payPencePerHour: z.number().int().nonnegative() })),
  }),
});
export type HandymanQuoteView = z.infer<typeof HandymanQuoteView>;

// ---------------------------------------------------------------- a change to a quote's inputs

/** The longest a line's time on site may be, in minutes. */
export const MAX_LINE_MINUTES = 6_000;
/** The most of one material a line may carry. */
export const MAX_MATERIAL_QUANTITY = 500;
export const MAX_MATERIALS_PER_LINE = 60;
export const MAX_TITLE_LENGTH = 160;

const editWords = (max: number, items: number) => z.array(z.string().trim().min(1).max(max)).max(items);
const editMinutes = z.number().int().min(1).max(MAX_LINE_MINUTES);

/** A material from the price list, by its code. */
export const QuoteEditSkuMaterial = z.strictObject({
  skuCode: z.string().trim().min(1).max(80),
  quantity: z.number().int().min(1).max(MAX_MATERIAL_QUANTITY),
});
/** A material he bought, priced from the receipt photo already on the job. */
export const QuoteEditReceiptMaterial = z.strictObject({
  name: z.string().trim().min(1).max(80),
  quantity: z.number().int().min(1).max(MAX_MATERIAL_QUANTITY),
  receiptUnitPence: z.number().int().min(1).max(100_000_000),
  receiptDocumentId: z.uuid(),
});

/**
 * One line's change. A person changes the inputs and never the price: there is no field a price
 * could be sent in, and the strict shape refuses one anyway. `materials`, when given, is the line's
 * whole list as it should now stand.
 */
export const QuoteLineEdit = z.strictObject({
  lineKey: z.string().trim().min(1).max(80),
  remove: z.literal(true).optional(),
  minutes: editMinutes.optional(),
  materials: z
    .array(z.union([QuoteEditSkuMaterial, QuoteEditReceiptMaterial]))
    .max(MAX_MATERIALS_PER_LINE)
    .optional(),
  assumptions: editWords(240, 12).optional(),
  notIncluded: editWords(120, 8).optional(),
  /** What will be done, step by step, as the customer reads it. Wording only: never a price. */
  steps: editWords(120, 6).optional(),
  add: z
    .union([
      z.strictObject({
        title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
        category: z.enum(JOB_CATEGORIES),
        // No time at all only on a line that is materials alone: a receipt above what the quote allowed.
        minutes: z.number().int().min(0).max(MAX_LINE_MINUTES),
      }),
      z.strictObject({
        skuCode: z.string().trim().min(1).max(80),
        unitCount: z.number().int().min(1).max(MAX_MATERIAL_QUANTITY).optional(),
        selectedTier: z.string().trim().min(1).max(80).optional(),
      }),
    ])
    .optional(),
});
export type QuoteLineEdit = z.infer<typeof QuoteLineEdit>;

/** A change to a quote's inputs: the lines it touches. A line not named is left as it is. */
export const QuoteEditRequest = z.strictObject({ lines: z.array(QuoteLineEdit).max(100) });
export type QuoteEditRequest = z.infer<typeof QuoteEditRequest>;

/** The most one job of a quote made by hand, or one part typed on it, may be: £1,000,000. */
const MAX_TYPED_PENCE = 100_000_000;
const typedPence = z.number().int().min(1).max(MAX_TYPED_PENCE);

/**
 * A part on a quote made by hand: one from the price list by its code; one typed with what it costs,
 * which the customer reads as an estimate; or one the standing quote already prices from a receipt on
 * the job.
 */
export const ManualQuoteMaterial = z.union([
  QuoteEditSkuMaterial.extend({ customerSupplies: z.boolean().optional() }),
  z.strictObject({
    name: z.string().trim().min(1).max(80),
    quantity: z.number().int().min(1).max(MAX_MATERIAL_QUANTITY),
    /** 0 only on a part the customer supplies. */
    unitCostPence: z.number().int().min(0).max(MAX_TYPED_PENCE),
    customerSupplies: z.boolean().optional(),
  }),
  QuoteEditReceiptMaterial,
]);
export type ManualQuoteMaterial = z.infer<typeof ManualQuoteMaterial>;

/**
 * One job on a quote made by hand, as it should stand. Ben types a price only in `typedPricePence`:
 * what the customer pays for this job, parts included. It is held to the contribution floor.
 */
export const ManualQuoteJob = z.strictObject({
  lineKey: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
  category: z.enum(JOB_CATEGORIES),
  /** The skills the job needs, from Handy's filing; empty or absent is the whole category. A change of category drops them. */
  subcategories: z.array(z.enum(JOB_SUBCATEGORIES)).max(JOB_SUBCATEGORIES.length).optional(),
  minutes: editMinutes,
  materials: z.array(ManualQuoteMaterial).max(MAX_MATERIALS_PER_LINE),
  steps: editWords(120, 6),
  assumptions: editWords(240, 12),
  notIncluded: editWords(120, 8),
  typedPricePence: typedPence.optional(),
  /** On a job Handy drafted: how many identical items its time covers. */
  unitCount: z.number().int().min(2).max(MAX_MATERIAL_QUANTITY).optional(),
  /** Of `minutes`, a TV mount's time on its extras, charged on top of its category's minimum. */
  extraMinutes: editMinutes.optional(),
  /**
   * The line key of the job this one is the other option of: the customer keeps one of the two. It is
   * priced as it would be in that job's place and counted in no total until kept.
   */
  insteadOf: z.string().trim().min(1).max(80).optional(),
});
export type ManualQuoteJob = z.infer<typeof ManualQuoteJob>;

/** The heading Handy wrote for the jobs it drafted, and its summary of the work. */
export const ManualQuoteWords = z.strictObject({
  headline: z.string().trim().min(1).max(120),
  jobTopLine: z.string().trim().max(200),
  summary: z.string().trim().max(1500),
});
export type ManualQuoteWords = z.infer<typeof ManualQuoteWords>;

/** `emergency` prices every job's labour at the business's published emergency attendance rate. */
export const ManualQuoteRequest = z.strictObject({
  jobs: z.array(ManualQuoteJob).min(1).max(100),
  emergency: z.boolean().optional(),
  /** Absent, the quote keeps the standing heading or is headed by its jobs' own titles. */
  words: ManualQuoteWords.optional(),
});
export type ManualQuoteRequest = z.infer<typeof ManualQuoteRequest>;
export const ManualQuoteSendRequest = ManualQuoteRequest.extend({
  previewKey: z.string().regex(/^[a-f0-9]{64}$/),
  /**
   * Keep the change on the quote the customer was already sent, without messaging them again. Only
   * while they have not opened it: the same link then shows the new price.
   */
  save: z.boolean().optional(),
});
/** The published emergency attendance rate: labour by the hour, and the least an emergency is charged. */
export const EmergencyRate = z.object({
  version: z.number().int().positive(),
  hourlyPence: pence,
  minimumChargePence: pence,
});
export type EmergencyRate = z.infer<typeof EmergencyRate>;
/**
 * Why a quote Ben sends would not go to the customer now: `nobody_to_offer` waits until a handyman
 * fits the job or Ben places it, and `tenant_days` until the tenant of a landlord's repair says when they are in; both are
 * saved. The others cannot be sent: a message still being read, a change of the work held for his
 * decision, a message not yet put on a job, or a customer with no phone number or email address.
 */
export const MANUAL_QUOTE_HOLDS = [
  'nobody_to_offer',
  'tenant_days',
  'message_waiting',
  'change_held',
  'which_job',
  'no_address',
] as const;

/** The quote as the customer would read it, priced and written nowhere. */
export const ManualQuotePreview = z.object({
  /**
   * Names this price. A send carries it back, and is refused once the price would differ or the
   * customer has written since.
   */
  previewKey: z.string(),
  /** The rate an emergency quote was priced at; absent on any other. */
  emergencyRate: EmergencyRate.optional(),
  headline: z.string(),
  totalPence: pence,
  depositPence: pence,
  jobs: z.array(
    z.object({
      lineKey: z.string(),
      title: z.string(),
      minutes: z.number().int().nonnegative(),
      amountPence: pence,
      /** What Handy's price list gives for this job, beneath a typed price. */
      handyAmountPence: pence,
      typed: z.boolean(),
      /** The least a typed price on this job can be; given where the typed one is under it. */
      leastPence: pence.optional(),
      tooLow: z.boolean(),
      steps: z.array(z.string()),
      materials: z.array(
        z.object({ name: z.string(), quantity: z.number().int().positive(), estimate: z.boolean() }),
      ),
    }),
  ),
  /** The either-or options, each with what it comes to in its pair's place; absent where there are none. */
  options: z
    .array(
      z.object({
        lineKey: z.string(),
        insteadOf: z.string(),
        title: z.string(),
        minutes: z.number().int().nonnegative(),
        amountPence: pence,
      }),
    )
    .optional(),
  /** What the longer visit takes off; null where it takes nothing. */
  longerVisitDiscountPence: pence.nullable(),
  dates: z.array(z.object({ tier: z.string(), label: z.string(), totalPence: pence })),
  /** The message that carries the link, in its fixed words, with the link left out. */
  message: z.string(),
  /** The landlord the quote goes to, where the job is their tenant's repair; null on any other. */
  landlord: z.string().nullable(),
  held: z.enum(MANUAL_QUOTE_HOLDS).nullable(),
  /** False where a price is under the contribution floor, or `held` is one that cannot be sent. */
  canSend: z.boolean(),
  /** The quote this one replaces, at the same link; null on a job with none. */
  replaces: z.object({ versionId: id, byHandy: z.boolean(), sent: z.boolean() }).nullable(),
});
export type ManualQuotePreview = z.infer<typeof ManualQuotePreview>;

/** What became of a quote Ben sent. */
export const ManualQuoteSent = z.object({
  versionId: id,
  created: z.boolean(),
  /** The change was kept under the link the customer already holds, and no message went. */
  saved: z.boolean().optional(),
  /** Why it waits instead of going; null once its message is queued. */
  held: z.enum(MANUAL_QUOTE_HOLDS).nullable(),
  /**
   * Whether its message went: `retrying` is tried again by itself, `undeliverable` is not. Null
   * while it waits, or where the message is left to the queue.
   */
  delivery: z.enum(['sent', 'retrying', 'undeliverable']).nullable(),
  /** Why the gate would not send it, where that is what makes it undeliverable. */
  refusal: z.enum(SEND_REFUSALS).optional(),
  /** The address the customer opens it at; null while it waits, or where no public address is set. */
  link: z.string().nullable(),
});
export type ManualQuoteSent = z.infer<typeof ManualQuoteSent>;

/**
 * Ben starts a quote for someone he names: a person typed in (`new`), who may turn out to be a
 * customer already, or a past customer picked from the list (`past`).
 */
export const DeskStartQuoteRequest = z.discriminatedUnion('who', [
  z.strictObject({
    who: z.literal('new'),
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(1).max(40),
    postcode: z.string().trim().min(1).max(12),
  }),
  z.strictObject({
    who: z.literal('past'),
    partyId: id,
    /** Asked only where none of their jobs holds one. */
    postcode: z.string().trim().min(1).max(12).optional(),
  }),
]);
export type DeskStartQuoteRequest = z.infer<typeof DeskStartQuoteRequest>;

/** What came of it. Only `started` writes anything. */
export const DeskStartQuoteResult = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('started'), jobId: id }),
  /** They are a customer with a job to quote already: that one is quoted, or one of them is picked. */
  z.object({
    outcome: z.literal('open_jobs'),
    name: z.string(),
    jobs: z.array(z.object({ jobId: id, title: z.string(), stage: z.enum(JOB_STAGES) })).min(1),
  }),
  /** The postcode is in no area the business covers; `district` is its outward half. */
  z.object({ outcome: z.literal('outside_area'), district: z.string() }),
  z.object({
    outcome: z.literal('refused'),
    reason: z.enum(DESK_START_QUOTE_REFUSALS),
  }),
]);
export type DeskStartQuoteResult = z.infer<typeof DeskStartQuoteResult>;

export const ManualQuoteStartView = z.object({
  jobId: id,
  /** False once the customer has accepted, or the job is closed: its quote is not changed here. */
  available: z.boolean(),
  customer: z.object({ name: z.string(), area: z.string().nullable() }),
  /**
   * Present on a job Ben opened from the desk: whether it is the only job held for this customer, or
   * a past customer's new one. Its conversation is empty until something is said about it.
   */
  openedFor: z.enum(['new', 'past']).optional(),
  /** The tenant who reported it, where the job is already their landlord's: the conversation is theirs. */
  tenant: z.string().nullable(),
  /** The quote the job holds: none, one not yet sent, or one the customer has been sent. */
  quote: z.enum(['none', 'draft', 'sent']),
  /** Sent and not yet opened by the customer: a change can be saved under the link they already hold. */
  unopened: z.boolean(),
  versionId: id.nullable(),
  /** The standing quote's jobs, there to change; empty where the job has no quote. */
  jobs: z.array(ManualQuoteJob),
  emergency: z.boolean(),
  /** The rate an emergency is priced at, shown to Ben where he prices one. */
  emergencyRate: EmergencyRate.nullable(),
  /** Handy's quoting agent fills in a job Ben types. False where no model is connected. */
  handyFills: z.boolean(),
  /** Handy can draft the whole quote: the job holds none, and there is something of the customer's to read. */
  handyDrafts: z.boolean(),
});
export type ManualQuoteStartView = z.infer<typeof ManualQuoteStartView>;

/** The most Ben may type or paste for Handy to make jobs of. */
export const MAX_HANDY_WORDS = 4000;

/** Words Ben typed or pasted, beside the jobs already on his quote, which Handy leaves alone. */
export const ManualQuoteFillRequest = z.strictObject({
  words: z.string().trim().min(1).max(MAX_HANDY_WORDS),
  listed: z
    .array(z.strictObject({ title: z.string().trim().min(1).max(MAX_TITLE_LENGTH), minutes: editMinutes }))
    .max(100),
});
export type ManualQuoteFillRequest = z.infer<typeof ManualQuoteFillRequest>;

/** Jobs Handy drafted for Ben to change and send. Nothing is saved and nothing is sent. */
export const ManualQuoteDraft = z.object({
  jobs: z.array(ManualQuoteJob),
  /** The names of the jobs' price-list parts, by code. */
  partNames: z.record(z.string(), z.string()),
  /** Handy's heading and summary for exactly these jobs; null where it wrote none. */
  words: ManualQuoteWords.nullable(),
  /** What Handy would have Ben look at before sending. `lineKey` is null on a note about no one job. */
  notes: z.array(z.object({ lineKey: z.string().nullable(), text: z.string() })),
});
export type ManualQuoteDraft = z.infer<typeof ManualQuoteDraft>;

export interface ApiRoute {
  /** The path under the API's origin; `:name` is a parameter. */
  readonly path: string;
  /** GET when absent. A POST route reads a JSON body of `body`'s shape and changes state. */
  readonly method?: 'GET' | 'POST';
  /** The capabilities that open the route: holding any one is enough. The API asks `can` for each. */
  readonly anyOf: readonly Capability[];
  /** The JSON body a POST route reads. Absent on a GET. */
  readonly body?: z.ZodType;
  /** The query parameters a GET route reads, each optional. A route that names none reads none. */
  readonly query?: readonly string[];
  readonly response: z.ZodType;
}

/** The call a handyman or the desk has just placed. */
export const PlaceCallView = z.object({
  bridgeId: id,
  status: z.enum(BRIDGE_STATUSES),
});
export type PlaceCallView = z.infer<typeof PlaceCallView>;

/** Ring me now: `rang` when the office is being rung, `in_line` when the call waits its turn, `not_waiting` when it already rang, ended or was claimed. */
export const ReadyCallView = z.object({ outcome: z.enum(['rang', 'in_line', 'not_waiting']) });
export type ReadyCallView = z.infer<typeof ReadyCallView>;

/** On my way, or arrived. Complete is its own request: it carries the sign-off. */
export const JobProgressRequest = z.strictObject({
  step: z.enum(['on_my_way', 'arrived']),
});
export type JobProgressRequest = z.infer<typeof JobProgressRequest>;

export const RunningLateRequest = z.strictObject({ minutes: z.literal(RUNNING_LATE_MINUTES) });
export type RunningLateRequest = z.infer<typeof RunningLateRequest>;

/**
 * A file the assignee will PUT to a signed URL. Photos and a signature are images; so is a receipt,
 * and a shelf or web price photo taken at quote time.
 */
const JOB_FILE_KINDS = [
  'before',
  'after',
  'receipt',
  'signature',
  'price_photo',
  'extra_work_photo',
  'extra_work_video',
  'extra_work_voice',
] as const;

export const JobFileUploadRequest = z.strictObject({
  kind: z.enum(JOB_FILE_KINDS),
  taskId: id.optional(),
  contentType: z.string(),
  byteLength: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type JobFileUploadRequest = z.infer<typeof JobFileUploadRequest>;

/** Confirm the object is in the store. An empty body: the document id is in the path. */
export const JobFileStoredRequest = z.strictObject({});
export type JobFileStoredRequest = z.infer<typeof JobFileStoredRequest>;

export const JobFileStoredResult = z.object({
  documentId: id,
  durability: z.enum(DOCUMENT_DURABILITIES),
  /** A signed read URL, or null when the store does not hold the object. */
  url: z.string().nullable(),
});
export type JobFileStoredResult = z.infer<typeof JobFileStoredResult>;

/** Where to PUT the bytes, or, when the same file is already confirmed `stored`, that document. */
export const JobFileUploadResult = z.union([
  z.object({
    documentId: id,
    /** Where the phone PUTs the bytes. Absolute. The URL is the credential. */
    uploadUrl: z.string().min(1),
    headers: z.record(z.string(), z.string()),
  }),
  JobFileStoredResult,
]);
export type JobFileUploadResult = z.infer<typeof JobFileUploadResult>;

/**
 * The completion gate: a signature already stored, or a verdict, the leftover report, and the photos
 * already stored. The signature's bytes were uploaded through `jobFileUpload`, not on this body.
 */
export const JobCompleteRequest = z.strictObject({
  verdict: z.enum(SIGN_OFF_VERDICTS).nullable().optional(),
  reason: z.string().max(2000).nullable().optional(),
  signatureDocumentId: id.optional(),
  nothingToReport: z.boolean(),
  snags: z.string().max(2000).nullable().optional(),
  extras: z.string().max(2000).nullable().optional(),
  accessNotes: z.string().max(2000).nullable().optional(),
});
export type JobCompleteRequest = z.infer<typeof JobCompleteRequest>;

const extraWorkWords = z.string().trim().min(1).max(1000);
const extraWorkPhotos = z.array(id).max(FOUND_WORK_MAX_PHOTOS);

/**
 * Extra work found on site, or agreed work that is to change or come off: a video of the handyman
 * showing and saying it, with any words and photos besides. A category, a time, parts or a price is
 * refused: Handy prices it, or the operator does.
 */
export const ExtraWorkRequest = z
  .strictObject({
    videoId: id.optional(),
    voiceId: id.optional(),
    /** How long the voice note runs, as the recorder counted it: what the reading is metered by. */
    voiceSeconds: z.number().int().min(1).max(FOUND_WORK_VOICE_MAX_SECONDS).optional(),
    description: extraWorkWords.optional(),
    photoIds: extraWorkPhotos.optional(),
  })
  .refine((found) => (found.videoId === undefined) !== (found.voiceId === undefined), {
    message: 'a video or a voice note, not both and not neither',
  })
  .refine((found) => (found.voiceId === undefined) === (found.voiceSeconds === undefined), {
    message: 'a voice note comes with its length',
  });
export type ExtraWorkRequest = z.infer<typeof ExtraWorkRequest>;

/**
 * A quote made on site (HandyCam's New quote). The handyman sends his recording, words and photos, and
 * Handy drafts the new job's first quote from them. He never gives a time, a part or a price.
 */
export const SiteQuoteRequest = ExtraWorkRequest;
export type SiteQuoteRequest = z.infer<typeof SiteQuoteRequest>;

/** The handyman sends Handy's price on to the customer. */
export const ExtraWorkSendRequest = z.strictObject({ extraWorkId: id });
export type ExtraWorkSendRequest = z.infer<typeof ExtraWorkSendRequest>;

/** The handyman's answers to Handy's questions about the work, one for each, in their order. */
export const ExtraWorkRepliesRequest = z.strictObject({
  extraWorkId: id,
  answers: z.array(z.string().trim().min(1).max(500)).min(1).max(FOUND_WORK_MAX_QUESTIONS),
});
export type ExtraWorkRepliesRequest = z.infer<typeof ExtraWorkRepliesRequest>;

/** He says Handy's reading is not right, and gives a new video, words, photos or all of them. */
export const ExtraWorkNotRightRequest = z
  .strictObject({
    extraWorkId: id,
    videoId: id.optional(),
    voiceId: id.optional(),
    voiceSeconds: z.number().int().min(1).max(FOUND_WORK_VOICE_MAX_SECONDS).optional(),
    description: extraWorkWords.optional(),
    photoIds: extraWorkPhotos.optional(),
  })
  .refine((found) => found.videoId === undefined || found.voiceId === undefined, {
    message: 'a video or a voice note, not both',
  })
  .refine((found) => (found.voiceId === undefined) === (found.voiceSeconds === undefined), {
    message: 'a voice note comes with its length',
  });
export type ExtraWorkNotRightRequest = z.infer<typeof ExtraWorkNotRightRequest>;

/**
 * The operator's price for a find: the new lines, their time and parts, and the agreed lines that
 * come off. A line that keeps one of Handy's names it by `lineKey`; one that redoes an agreed line
 * names that line in `replaces`; a part is a catalogue item, or one Handy's line allowed for, named
 * as Handy named it. The money is the price card's.
 */
export const FoundWorkPriceRequest = z
  .strictObject({
    lines: z
      .array(
        z.strictObject({
          lineKey: z.string().trim().min(1).max(80).optional(),
          replaces: z.string().trim().min(1).max(80).optional(),
          title: z.string().trim().min(1).max(160),
          category: z.enum(JOB_CATEGORIES),
          minutes: z.number().int().min(1).max(6000),
          parts: z
            .array(
              z.union([
                z.strictObject({
                  skuCode: z.string().trim().min(1).max(80),
                  quantity: z.number().int().min(1),
                }),
                z.strictObject({
                  name: z.string().trim().min(1).max(160),
                  quantity: z.number().int().min(1),
                }),
              ]),
            )
            .max(60),
        }),
      )
      .max(12),
    removeLineKeys: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
  })
  .refine((value) => value.lines.length > 0 || !!value.removeLineKeys?.length, {
    message: 'A price adds, changes or removes at least one line',
  });
export type FoundWorkPriceRequest = z.infer<typeof FoundWorkPriceRequest>;

/** Accept or decline extra work. Naming it refuses the answer when another proposal is the open one. */
export const ExtraWorkAnswerRequest = z.strictObject({ extraWorkId: id.optional() });
export type ExtraWorkAnswerRequest = z.infer<typeof ExtraWorkAnswerRequest>;

const ProgressResponse = z.object({
  step: z.enum(['on_my_way', 'arrived']),
  words: z.string(),
  /** Set when I'm here was held: the customer has not yet asked us to start inside her 14 days. */
  waitingForYes: z.boolean().optional(),
});
const CompleteResponse = z.object({ step: z.literal('complete'), words: z.string() });
const RunningLateResponse = z.object({
  /** Today's customers who are being told their new arrival time. */
  told: z.number().int().min(0),
  /** Today's customers whose visit no longer fits his hours: sent the date picker, or told Handy will be in touch. */
  toMove: z.number().int().min(0),
});
export type RunningLateResponse = z.infer<typeof RunningLateResponse>;
/** The job a new quote made, and the record of it. */
const SiteQuoteStartedResponse = z.object({ jobId: id, siteQuoteId: id });
/**
 * Where a quote made on site stands, for the handyman who made it: what it is for and whose it is,
 * never a price or a total. `with_ben` says only that Ben has it.
 */
export const SiteQuoteView = z.object({
  jobId: id,
  siteQuoteId: id,
  customerName: z.string(),
  address: z.string().nullable(),
  status: z.enum(SITE_QUOTE_STATUSES),
  /** What Handy made of the work, in his words, once it is read: what he can check. Empty before. */
  work: z.array(z.string()),
  /**
   * Once the customer has paid, where the job really stands: offered to him first until `offerEndsAt`,
   * up for any handyman, taken by him, or taken by another. `none` before it is up for claim.
   */
  offer: z.enum(['none', 'offered_to_you', 'posted', 'yours', 'taken']),
  offerEndsAt: z.iso.datetime().nullable(),
});
export type SiteQuoteView = z.infer<typeof SiteQuoteView>;
const SiteQuoteBriefedResponse = z.object({
  siteQuoteId: id,
  status: z.enum(['pricing', 'with_ben']),
});

const ExtraFoundResponse = z.object({
  extraWorkId: id,
  status: z.enum(['pricing', 'asking', 'checking', 'held', 'proposed']),
});
/** `held`: his answers name gas work or asbestos, and the operator has it. */
const ExtraRepliedResponse = z.object({ extraWorkId: id, status: z.enum(['pricing', 'held']) });
/** `held` or `pricing`: it could not be offered at that price, and the operator or Handy prices it again. */
const ExtraSentResponse = z.object({ extraWorkId: id, status: z.enum(['proposed', 'held', 'pricing']) });
const ExtraNotRightResponse = z.object({ extraWorkId: id, status: z.enum(['pricing', 'held']) });
const ExtraAcceptedResponse = z.object({
  extraWorkId: id,
  status: z.literal('accepted'),
  /** The first task the new lines made. Null when the find only takes agreed work off. */
  taskId: id.nullable(),
  lineKey: z.string(),
  day: z.iso.date(),
  laterDay: z.iso.date().nullable(),
});
const ExtraDeclinedResponse = z.object({
  extraWorkId: id,
  status: z.literal('declined'),
  lineKey: z.string(),
});

/** One number or email address tagged as spam. */
export const DeskSpamTag = z.object({
  id,
  partyId: id,
  name: z.string(),
  address: z.string(),
  channel: z.enum(CHANNELS),
  /** `tagged` waits for Ben's look. */
  status: z.enum(['tagged', 'checked']),
  /** How sure the desk was, in per cent; null where a person tagged it. */
  sure: z.number().int().min(0).max(100).nullable(),
  taggedAt: at,
  /** The first words of the message, or of the voicemail. */
  words: z.string().max(160),
  /** The tagging call went to voicemail or was heard: the words are what they said. */
  call: z.boolean(),
  /** How often they have written or rung since. */
  again: z.number().int().min(0),
  lastAt: at,
});
export type DeskSpamTag = z.infer<typeof DeskSpamTag>;

/**
 * The routes. A route is a GET unless it says POST. `placeCall` places a bridged call. The handyman's
 * message leaves through the one outbound gate. Ben's routing of a held message sends nothing. The
 * job's progress, photos, completion and extra work are the handyman's taps and the customer's
 * answer to extra work.
 */
export const API_ROUTES = {
  ...DESK_RECORD_ROUTES,
  ...LANDLORD_ROUTES,
  ...LANDLORD_PAGE_ROUTES,
  ...LANDLORD_PLAN_ROUTES,
  ...HOME_VISIT_ROUTES,
  ...NIGHT_VISIT_ROUTES,
  me: { path: '/v1/me', anyOf: [], response: MeView },
  handymanWork: {
    path: '/v1/handyman/work',
    anyOf: ['offers.respond', 'jobs.view_assigned'],
    response: HandymanWorkView,
  },
  handymanInbox: {
    path: '/v1/handyman/messages',
    anyOf: ['jobs.view_assigned'],
    response: HandymanInboxView,
  },
  handymanDay: {
    path: '/v1/handyman/day',
    anyOf: ['offers.respond', 'jobs.view_assigned'],
    response: SuggestedDayView,
  },
  /** A quote he made on site: where it stands, with no price. */
  handymanSiteQuote: {
    path: '/v1/jobs/:jobId/site-quote',
    anyOf: ['jobs.report_progress'],
    response: SiteQuoteView,
  },
  /** HandyCam's button: whether it is on, and the jobs Amend job lists, today's first. */
  handymanHandycam: {
    path: '/v1/handyman/handycam',
    anyOf: ['jobs.view_assigned'],
    response: HandycamView,
  },
  /** A job's latest find as HandyCam's screens draw it: read, waiting, approved or declined. */
  handymanHandycamFind: {
    path: '/v1/jobs/:jobId/handycam',
    anyOf: ['jobs.view_assigned'],
    response: HandycamFindView,
  },
  jobDates: {
    path: '/v1/jobs/:jobId/dates',
    anyOf: ['desk.view_all', 'quotes.accept'],
    response: SuggestedDatesView,
  },
  jobSheet: {
    path: '/v1/jobs/:jobId',
    anyOf: ['desk.view_all', 'jobs.view_assigned', 'offers.respond'],
    response: JobSheet,
  },
  handymanQuote: {
    path: '/v1/jobs/:jobId/quote',
    anyOf: ['quotes.approve_within_guardrails', 'jobs.view_assigned'],
    response: HandymanQuoteView,
  },
  /** Ben's merchant branches: where each merchant's parts can be collected. */
  deskMerchantBranches: {
    path: '/v1/desk/merchant-branches',
    anyOf: ['desk.view_all'],
    response: MerchantBranchesView,
  },
  deskMerchantBranchSave: {
    path: '/v1/desk/merchant-branches',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: MerchantBranchSave,
    response: MerchantBranchesView,
  },
  deskCalls: { path: '/v1/desk/calls', anyOf: ['desk.view_all'], response: BenCallsView },
  /** Whether the job's quote is sold at Handy's price at once, and why. */
  deskInstantPrice: {
    path: '/v1/desk/jobs/:jobId/instant-price',
    anyOf: ['desk.view_all'],
    response: InstantPriceView,
  },
  /** Ben decides for one job whether Handy's price is sold at once. */
  deskInstantPriceOverride: {
    path: '/v1/desk/jobs/:jobId/instant-price',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: InstantPriceOverrideRequest,
    response: InstantPriceView,
  },
  deskCallFacts: {
    path: '/v1/desk/calls/:bridgeId/facts',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: BenCallFacts,
    response: z.object({ saved: z.literal(true) }),
  },
  deskExceptions: { path: '/v1/desk/exceptions', anyOf: ['approvals.decide'], response: ExceptionsView },
  openingBalances: {
    path: '/v1/desk/opening-invoices/payment-links',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({ dryRun: z.boolean().default(true), invoiceId: id.optional() }),
    response: z.object({
      items: z.array(
        z.object({
          invoiceId: id,
          jobId: id,
          balancePence: pence,
          outcome: z.enum(['would_send', 'linked', 'already_linked', 'opted_out', 'nothing_due']),
          channels: z.array(z.enum(['email', 'whatsapp'])),
          pendingNotice: z.boolean(),
        }),
      ),
    }),
  },
  /** Close a card as spam with nothing sent, and ignore what its sender writes from here on. */
  closeAsSpam: {
    path: '/v1/desk/exceptions/:exceptionId/spam',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({}),
    response: ExceptionActionResult,
  },
  /** Every tag in force, for the "Spam to check" card and "All tags". */
  deskSpamTags: {
    path: '/v1/desk/spam',
    anyOf: ['approvals.decide'],
    response: z.object({ tags: z.array(DeskSpamTag) }),
  },
  /** "Looks right": on the tags named, or on every one still waiting when none is. */
  confirmSpam: {
    path: '/v1/desk/spam/confirm',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({ ids: z.array(id).min(1).max(200).optional() }),
    response: z.object({ outcome: z.literal('done') }),
  },
  /** The tick put back on someone Ben unticked. */
  tagSender: {
    path: '/v1/desk/customers/:partyId/tag-spam',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({}),
    response: z.object({ outcome: z.literal('done') }),
  },
  /** The untick, the undo of `closeAsSpam` too: their latest message is answered. */
  stopIgnoringSender: {
    path: '/v1/desk/customers/:partyId/stop-ignoring',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({}),
    response: z.object({ outcome: z.literal('done') }),
  },
  resolveException: {
    path: '/v1/desk/exceptions/:exceptionId/resolve',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({
      resolution: z.enum([...EXCEPTION_RESOLUTIONS, 'confirm_opt_out', 'decline_opt_out']),
      /**
       * How it was settled. Required to close held and complaint cards; approving a reply the
       * autonomy ladder held needs none.
       */
      note: z.string().trim().min(1).max(500).optional(),
      /**
       * Approving a reply the autonomy ladder held, with the approver's changes: these words go
       * instead of the agent's. Refused on any other card, and on a held template.
       */
      editedBody: z.string().trim().min(1).max(1500).optional(),
      /**
       * Closing a held question or an escalation, the note is Ben's answer and the desk replies to
       * the customer with it. Without this, the card closes as handled and nothing is sent (ruling 38:
       * "one tap to release or answer", two actions).
       */
      reply: z.literal(true).optional(),
      /**
       * Approving a `quote_review` card sends its price: the version the approver saw, refused once
       * another has replaced it.
       */
      versionId: id.optional(),
      /** What to refund when a complaint is closed as a refund. */
      amountPence: z.number().int().positive().optional(),
      /**
       * Why the refund is given (PRD 26). When not named, a complaint's refund is for the complaint
       * and a refund card's is the reason it was raised with.
       */
      refundReason: z.enum(REFUND_REASONS).optional(),
    }),
    response: ExceptionActionResult,
  },
  /**
   * Ben changes the lines of a price held for his check (`quote_review`): the new price is held again
   * and nothing is sent.
   */
  deskHeldPriceChange: {
    path: '/v1/desk/exceptions/:exceptionId/price',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({ versionId: id, lines: QuoteEditRequest.shape.lines.min(1) }),
    response: z.object({ versionId: id, totalPence: z.number().int().nonnegative() }),
  },
  /** Ben acts on a failed completion check (`completion_validation_failed`): ask, check again or refund. */
  deskCompletionAction: {
    path: '/v1/desk/exceptions/:exceptionId/completion',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: CompletionAction,
    response: CompletionActionResult,
  },
  /**
   * The operator prices extra work a handyman described (`found_work`): the price goes straight to
   * the customer.
   */
  deskFoundWorkPrice: {
    path: '/v1/desk/exceptions/:exceptionId/found-work',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: FoundWorkPriceRequest,
    response: z.object({ versionId: id, pricePence: z.number().int().nonnegative() }),
  },
  /** Read-only exact identifier lookup; the body keeps phone and email out of HTTP URLs and spans. */
  deskErasurePerson: {
    path: '/v1/desk/erasure/people',
    method: 'POST',
    body: z.object({ identifier: z.string().trim().min(1).max(320) }),
    anyOf: ['data.erase'],
    response: z.object({
      person: z
        .object({
          partyId: id,
          name: z.string(),
          jobCount: z.number().int().nonnegative(),
          contactCount: z.number().int().nonnegative(),
        })
        .nullable(),
    }),
  },
  /**
   * Carry out a customer's verified request to erase their personal data (@handy-os/compliance
   * `eraseParty`). Cannot be undone. 409 `not_a_customer` for a handyman or staff, 409
   * `work_in_hand` while a job of theirs is accepted, booked, in progress or awaiting sign-off.
   */
  erasePerson: {
    path: '/v1/desk/people/:partyId/erasure',
    method: 'POST',
    anyOf: ['data.erase'],
    body: z.object({ verifiedBy: z.enum(ERASURE_VERIFICATIONS) }),
    response: z.object({
      requestId: id,
      redacted: z.record(z.string(), z.number().int().min(0)),
      kept: z.record(z.string(), z.number().int().min(0)),
    }),
  },
  reassignException: {
    path: '/v1/desk/exceptions/:exceptionId/reassign',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z
      .object({
        to: z.enum(EXCEPTION_ASSIGNEES).optional(),
        contractorPartyId: id.optional(),
        /** Put an unassigned job round the handymen again. */
        reoffer: z.literal(true).optional(),
      })
      .refine(
        (body) =>
          [body.to, body.contractorPartyId, body.reoffer].filter((given) => given !== undefined).length === 1,
        { message: 'say who it goes to, or to offer it round again' },
      ),
    response: ExceptionActionResult,
  },
  deskManualQuote: {
    path: '/v1/desk/jobs/:jobId/manual-quote',
    anyOf: ['approvals.decide'],
    response: ManualQuoteStartView,
  },
  /**
   * Start the quote draft of a customer an earlier fault left waiting. Queues one run that sends
   * nothing: it ends in a price held for the operator's check or a message waiting on its card.
   */
  deskRestartQuote: {
    path: '/v1/desk/jobs/:jobId/restart-quote',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({}),
    response: z.strictObject({ queued: z.literal(true) }),
  },
  /**
   * Ben issues a lapsed quote again at the price that lapsed, because our own delay caused the lapse
   * (answer 141). The event records him as who and the kind `held` as why. Nothing is sent.
   */
  deskReissueQuoteHeld: {
    path: '/v1/desk/jobs/:jobId/reissue-quote-held',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({}),
    response: z.strictObject({
      jobId: id,
      versionId: id,
      kind: z.enum(QUOTE_REISSUE_KINDS),
      previousTotalPence: z.number().int().nonnegative(),
      totalPence: z.number().int().nonnegative(),
    }),
  },
  /** One paid model request, and up to two price searches: Handy drafts the whole quote from the customer's conversation. */
  deskManualQuoteDraft: {
    path: '/v1/desk/jobs/:jobId/manual-quote/draft',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({}),
    response: ManualQuoteDraft,
  },
  /** One paid model request: Handy makes jobs of words Ben typed or pasted. */
  deskManualQuoteFill: {
    path: '/v1/desk/jobs/:jobId/manual-quote/fill',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: ManualQuoteFillRequest,
    response: ManualQuoteDraft,
  },
  deskManualQuotePreview: {
    path: '/v1/desk/jobs/:jobId/manual-quote/preview',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: ManualQuoteRequest,
    response: ManualQuotePreview,
  },
  deskManualQuoteSend: {
    path: '/v1/desk/jobs/:jobId/manual-quote/send',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: ManualQuoteSendRequest,
    response: ManualQuoteSent,
  },
  /** Open a job for Ben to quote, for someone who has not written in or a past customer. Sends nothing. */
  deskStartQuote: {
    path: '/v1/desk/quotes',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: DeskStartQuoteRequest,
    response: DeskStartQuoteResult,
  },
  deskJobs: { path: '/v1/desk/jobs', anyOf: ['desk.view_all'], response: DeskJobsView },
  /** The 8am brief. Before 08:00 London it says the brief has not opened. It sends nothing. */
  deskBrief: { path: '/v1/desk/brief', anyOf: ['approvals.decide'], response: DeskBriefView },
  /** The handymen Ben can offer work to, and whether identity and insurance are on file. */
  deskHandymen: { path: '/v1/desk/handymen', anyOf: ['approvals.decide'], response: DeskHandymenView },
  /** One customer: contact, jobs, and the timeline across all their jobs. */
  deskCustomer: {
    path: '/v1/desk/customers/:partyId',
    anyOf: ['desk.view_all'],
    response: DeskCustomerView,
  },
  /** The same, found by one of their jobs. */
  deskJobCustomer: {
    path: '/v1/desk/jobs/:jobId/customer',
    anyOf: ['desk.view_all'],
    response: DeskCustomerView,
  },
  /**
   * The customer's quote page for one job as it stands, for the desk to look at. It records no open,
   * starts no price lock and writes nothing.
   */
  deskQuotePreview: {
    path: '/v1/desk/jobs/:jobId/quote-preview',
    anyOf: ['desk.view_all'],
    response: QuotePageView,
  },
  /** The founder's last closed week and month. The owner, who holds the business. */
  founderView: { path: '/v1/founder', anyOf: ['business.manage'], response: FounderView },
  /** Bookings by customer group and way to book, and the page tests. The owner. */
  founderBookings: {
    path: '/v1/founder/bookings',
    anyOf: ['business.manage'],
    response: FounderBookings,
  },
  /** The measuring agent: its mode, locks, the split in force for each page test, and its log. The owner. */
  measuringAgent: {
    path: '/v1/founder/measuring-agent',
    anyOf: ['business.manage'],
    response: MeasuringAgentView,
  },
  /** Set the agent's mode, lock or unlock a test, or undo its changes to one, newest first. */
  measuringAgentEdit: {
    path: '/v1/founder/measuring-agent',
    method: 'POST',
    anyOf: ['settings.manage'],
    body: MeasuringAgentEdit,
    response: MeasuringAgentView,
  },
  /** Prices that follow the customer: mode, lock, each cell's factor, its reach and the agent's log. The owner. */
  customerPrice: {
    path: '/v1/founder/customer-price',
    anyOf: ['business.manage'],
    response: CustomerPriceView,
  },
  /** Turn it on (only with the founder's word that the price paragraph's wording is signed off) or off, lock or unlock the agent, or undo its newest change. */
  customerPriceEdit: {
    path: '/v1/founder/customer-price',
    method: 'POST',
    anyOf: ['settings.manage'],
    body: CustomerPriceEdit,
    response: CustomerPriceView,
  },
  /** The evaluation harness's latest run per tier, read only: the founder and Ben. */
  founderEvals: {
    path: '/v1/founder/evals',
    anyOf: ['business.manage', 'desk.view_all'],
    response: EvalScoreboardView,
  },
  /** A quarter's VAT return figures, from the ledger under the business's VAT scheme. `:quarterStart` is its first day. The owner. */
  founderVatReturn: {
    path: '/v1/founder/vat-returns/:quarterStart',
    anyOf: ['business.manage'],
    response: VatReturnView,
  },
  /** The bookkeeping export for a period, `:from` to `:to` both included. The owner. */
  founderBookkeepingExport: {
    path: '/v1/founder/bookkeeping-export/:from/:to',
    anyOf: ['business.manage'],
    response: BookkeepingExportView,
  },
  /** The founder's settings as they stand, read only: whoever may change settings. */
  founderSettings: {
    path: '/v1/founder/settings',
    anyOf: ['settings.manage'],
    response: FounderSettingsView,
  },
  /** What changing a setting to this would do, with nothing written. */
  founderSettingPreview: {
    path: '/v1/founder/settings/:settingId/preview',
    method: 'POST',
    anyOf: ['settings.manage'],
    body: z.unknown(),
    response: FounderSettingPreview,
  },
  /** Change a setting to the value just previewed. */
  founderSettingSave: {
    path: '/v1/founder/settings/:settingId',
    method: 'POST',
    anyOf: ['settings.manage'],
    body: FounderSettingSave,
    response: FounderSettingView,
  },
  /** The changes waiting for a co-sign: Ben's on his queue, a second signer's on the settings page. */
  settingProposals: {
    path: '/v1/settings/proposals',
    anyOf: ['approvals.decide', 'settings.manage'],
    response: z.object({ proposals: z.array(SettingProposalView) }),
  },
  /** Co-sign a change, or decline it. Whoever asked for it may not. */
  settingProposalDecide: {
    path: '/v1/settings/proposals/:proposalId',
    method: 'POST',
    anyOf: ['approvals.decide', 'settings.manage'],
    body: z.strictObject({ decision: z.enum(['approve', 'decline']) }),
    response: z.object({ status: z.enum(SETTING_PROPOSAL_STATUSES) }),
  },
  /** Ben's answer on a ring item: he rang, or there is no need. */
  deskRingResolve: {
    path: '/v1/desk/rings/:versionId',
    method: 'POST',
    anyOf: ['desk.reply'],
    body: z.strictObject({ outcome: z.enum(['rung', 'no_need']) }),
    response: z.object({ status: z.literal('closed') }),
  },
  deskLeadCall: {
    path: '/v1/desk/conversations/:conversationId/calls',
    method: 'POST',
    anyOf: ['desk.reply'],
    response: PlaceCallView,
  },
  /**
   * Ben's call to a job's customer, the office rung first and the call kept on the job. Not
   * `placeCall`, which rings the job's handyman.
   */
  deskJobCall: {
    path: '/v1/desk/jobs/:jobId/calls',
    method: 'POST',
    anyOf: ['desk.reply'],
    response: PlaceCallView,
  },
  /** Ready for a call we placed that waits for it: the office's phone is rung (`call.ring`). */
  deskReadyCall: {
    path: '/v1/desk/calls/:bridgeId/ready',
    method: 'POST',
    anyOf: ['desk.reply'],
    response: ReadyCallView,
  },
  placeCall: {
    path: '/v1/jobs/:jobId/calls',
    method: 'POST',
    anyOf: ['customers.contact_assigned', 'desk.reply'],
    response: PlaceCallView,
  },
  /** The thread on one job. The assigned handyman, and the desk. An offered handyman sees nothing. */
  handymanThread: {
    path: '/v1/jobs/:jobId/thread',
    anyOf: ['jobs.view_assigned', 'desk.view_all'],
    response: HandymanThreadView,
  },
  /** His message to the customer, through the business number. */
  handymanMessage: {
    path: '/v1/jobs/:jobId/messages',
    method: 'POST',
    anyOf: ['customers.contact_assigned'],
    response: HandymanMessageResult,
  },
  /** A message held for `which_job`, for the desk to read. Never a handyman's. */
  deskHeldTurn: {
    path: '/v1/desk/held-turns/:turnId',
    anyOf: ['approvals.decide'],
    response: HeldTurnView,
  },
  /**
   * Put a message held for `which_job` on the job it is about. `:turnId` is the exception's
   * `turnId`. Nothing is sent to the customer.
   */
  /** Close a held message's card after answering her himself. Its turns stay on no job; nothing is sent. */
  deskCloseHeldTurn: {
    path: '/v1/desk/held-turns/:turnId/done',
    method: 'POST',
    anyOf: ['approvals.decide'],
    response: CloseHeldTurnResult,
  },
  deskRouteHeldTurn: {
    path: '/v1/desk/held-turns/:turnId/route',
    method: 'POST',
    anyOf: ['approvals.decide'],
    response: RouteHeldTurnResult,
  },
  jobProgress: {
    path: '/v1/jobs/:jobId/progress',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: ProgressResponse,
  },
  /** He is running late on a job he has a visit for today: that customer and each later one are told. */
  jobRunningLate: {
    path: '/v1/jobs/:jobId/running-late',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: RunningLateResponse,
  },
  /** He is running late on a home visit booked today: its tenants and each later customer are told. */
  handymanVisitRunningLate: {
    path: '/v1/handyman/visits/:visitId/running-late',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    body: RunningLateRequest,
    response: RunningLateResponse,
  },
  /**
   * Ask for a signed upload URL for a photo, a receipt or a signature. The assignee PUTs the bytes
   * to `uploadUrl`, then `jobFileStored` records that the object is there.
   */
  jobFileUpload: {
    path: '/v1/jobs/:jobId/files',
    method: 'POST',
    anyOf: ['jobs.report_progress', 'quotes.approve_within_guardrails'],
    body: JobFileUploadRequest,
    response: JobFileUploadResult,
  },
  /** The object named by `jobFileUpload` is in the store. Idempotent. */
  jobFileStored: {
    path: '/v1/jobs/:jobId/files/:documentId',
    method: 'POST',
    anyOf: ['jobs.report_progress', 'quotes.approve_within_guardrails'],
    body: JobFileStoredRequest,
    response: JobFileStoredResult,
  },
  /** A receipt for a material he bought on the day, for Ben to check. The quote is not touched. */
  jobReceipt: {
    path: '/v1/jobs/:jobId/receipts',
    method: 'POST',
    anyOf: ['quotes.approve_within_guardrails', 'jobs.report_progress'],
    body: JobReceiptRequest,
    response: JobReceiptResult,
  },
  jobPay: {
    path: '/v1/jobs/:jobId/pay',
    anyOf: ['jobs.view_assigned'],
    response: JobPayView,
  },
  deskPayouts: { path: '/v1/desk/payouts', anyOf: ['desk.view_all'], response: DeskPayoutsView },
  /** The email log: mail kept from the staff addresses, newest first, with how many are unread. */
  deskEmail: { path: '/v1/desk/email', anyOf: ['email.read'], response: EmailLogView },
  deskEmailOne: { path: '/v1/desk/email/:emailId', anyOf: ['email.read'], response: EmailLogOpened },
  /** Opening a kept email marks it read. */
  deskEmailRead: {
    path: '/v1/desk/email/:emailId/read',
    method: 'POST',
    anyOf: ['email.read'],
    body: z.object({}),
    response: z.object({ ok: z.literal(true) }),
  },
  /** The queued work the worker gave up on, newest first. */
  deskDeadLetters: { path: '/v1/desk/queue/dead', anyOf: ['desk.view_all'], response: DeadLetterView },
  /**
   * Oversee: every commitment of the business as the screen-view contract, for the desk's own seats. The
   * reader's role is the one the answer is checked against, so a role that never sees a price is
   * given none.
   */
  deskOversee: { path: '/v1/desk/oversee', anyOf: ['desk.view_all'], response: ScreenView },
  /** Oversee's work by skill: the same commitments grouped by job, conversation or visit, with each skill's last and next step. */
  deskOverseeWork: { path: '/v1/desk/oversee/work', anyOf: ['desk.view_all'], response: OverseeWork },
  /** Oversee's Loop: the eight stages of the growth loop, who runs each, this week's counts and the cards open on each. */
  deskOverseeLoop: { path: '/v1/desk/oversee/loop', anyOf: ['desk.view_all'], response: OverseeLoop },
  deskOverseeOutreach: {
    path: '/v1/desk/oversee/outreach',
    anyOf: ['desk.view_all'],
    response: OverseeOutreach,
  },
  /** Oversee's team record: each working handyman's paperwork status and quality score as the team skill kept them. */
  deskOverseeTeam: { path: '/v1/desk/oversee/team', anyOf: ['desk.view_all'], response: OverseeTeam },
  deskJobMoney: {
    path: '/v1/desk/jobs/:jobId/money',
    anyOf: ['desk.view_all'],
    response: DeskJobMoneyView,
  },
  /** Approve the handyman payout after completion. The V1 sign-off address remains compatible. */
  signOffJob: {
    path: '/v1/desk/jobs/:jobId/sign-off',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: DeskJobMoneyView,
  },
  /** Ben's part of the agreed pay for a handyman who left a job after starting it. */
  approveLeftJobPart: {
    path: '/v1/desk/jobs/:jobId/left-job-part',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: LeftJobPartRequest,
    response: DeskJobMoneyView,
  },
  recordManualPayout: {
    path: '/v1/desk/jobs/:jobId/manual-payout',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: JobManualPayoutRequest,
    response: DeskJobMoneyView,
  },
  /** His own statements: the monthly deduction statements issued to him, and one per job. */
  handymanStatements: {
    path: '/v1/handyman/statements',
    anyOf: ['jobs.view_assigned'],
    response: HandymanStatementsView,
  },
  /** His pay week by week, including failed attempts, manual payments and reversals. */
  handymanWeeklyStatements: {
    path: '/v1/handyman/statements/weekly',
    anyOf: ['jobs.view_assigned'],
    response: HandymanWeeklyStatementsView,
  },
  deskPayoutRuns: { path: '/v1/desk/payout-runs', anyOf: ['desk.view_all'], response: DeskPayoutRunsView },
  /** The monthly return's figures for the tax month a date falls in. `:date` is any day in it. */
  deskCisReturn: {
    path: '/v1/desk/cis/returns/:date',
    anyOf: ['desk.view_all'],
    response: CisReturnView,
  },
  /** A handyman's diary as its keeper sees it: Ben for anyone, the handyman for himself. */
  handymanAvailability: {
    path: '/v1/handymen/:partyId/availability',
    anyOf: ['diaries.manage', 'diary.manage_own'],
    response: HandymanAvailabilityView,
  },
  /** Ben, or the handyman for himself, sets the standing week and days off, vouching for them. */
  setHandymanAvailability: {
    path: '/v1/handymen/:partyId/availability',
    method: 'POST',
    anyOf: ['diaries.manage', 'diary.manage_own'],
    body: AvailabilityChangeRequest,
    response: AvailabilityChangeView,
  },
  /** Ben records HMRC's answer to verifying a handyman. Nothing is paid without one. */
  deskCisVerification: {
    path: '/v1/desk/handymen/:partyId/cis-verification',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: CisVerificationRequest,
    response: CisVerificationView,
  },
  /** Ben records the handyman as the bank knows him, so the weekly run can pay him. */
  deskPayoutRecipient: {
    path: '/v1/desk/handymen/:partyId/payout-recipient',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: PayoutRecipientRequest,
    response: PayoutRecipientView,
  },
  /** Ben adds a handyman: his party, the handyman's role, his profile, and his invitation if asked. */
  deskAddHandyman: {
    path: '/v1/desk/handymen',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: AddHandymanRequest,
    response: HandymanSavedView,
  },
  /** Ben changes a handyman's details: name, mobile, email, trades, base, radius and rates. */
  deskEditHandyman: {
    path: '/v1/desk/handymen/:partyId',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: HandymanDetails,
    response: HandymanSavedView,
  },
  /**
   * Ben asks to upload a handyman's quote-page photo: a signed URL bound to the declared type, size
   * and sha256. The bytes go there, never through the API.
   */
  deskHandymanPhoto: {
    path: '/v1/desk/handymen/:partyId/photo',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: HandymanPhotoUploadRequest,
    response: HandymanPhotoUploadView,
  },
  /** The photo's bytes are in the store: check them and make it his quote-page photo. */
  deskHandymanPhotoStored: {
    path: '/v1/desk/handymen/:partyId/photo/:documentId/stored',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: HandymanPhotoStoredRequest,
    response: HandymanPhotoView,
  },
  /** What the quote page shows the business as: its Google reviews and its gallery of example work. */
  deskQuoteShowcase: {
    path: '/v1/desk/quote-showcase',
    anyOf: ['showcase.manage'],
    response: QuoteShowcaseView,
  },
  /** Set the business's Google rating and reviews as copied from Google, or clear them. */
  deskQuoteReviews: {
    path: '/v1/desk/quote-showcase/reviews',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: BusinessReviewsRequest,
    response: QuoteShowcaseView,
  },
  /** Ask to upload one example of the business's work: a signed URL bound to its type, size and sha256. */
  deskWorkExample: {
    path: '/v1/desk/quote-showcase/work',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: WorkExampleUploadRequest,
    response: WorkExampleUploadView,
  },
  /** The example's bytes are in the store: check them and add it to the end of the gallery. */
  deskWorkExampleStored: {
    path: '/v1/desk/quote-showcase/work/:documentId/stored',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: WorkExampleStoredRequest,
    response: QuoteShowcaseView,
  },
  /**
   * Set the page's hero image to a photo uploaded through `deskWorkExample` (its bytes checked, never
   * added to the gallery), or clear it with null.
   */
  deskHeroImage: {
    path: '/v1/desk/quote-showcase/hero',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: HeroImageRequest,
    response: QuoteShowcaseView,
  },
  /** The gallery's order and captions as they should now stand: reorder, recaption or remove. */
  deskWorkGallery: {
    path: '/v1/desk/quote-showcase/gallery',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: WorkGalleryRequest,
    response: QuoteShowcaseView,
  },
  /** Ask to upload one team member's photo: a signed URL bound to its type, size and sha256. */
  deskTeamPhoto: {
    path: '/v1/desk/quote-showcase/team',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: TeamPhotoUploadRequest,
    response: WorkExampleUploadView,
  },
  /** The photo's bytes are in the store: check them and add the person to the end of the team. */
  deskTeamMemberStored: {
    path: '/v1/desk/quote-showcase/team/:documentId/stored',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: TeamMemberStoredRequest,
    response: QuoteShowcaseView,
  },
  /** The team's order, names and roles as they should now stand: reorder, rename or remove. */
  deskTeam: {
    path: '/v1/desk/quote-showcase/team-order',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: TeamRequest,
    response: QuoteShowcaseView,
  },
  /** The page's Wistia videos as they should now stand; an empty list hides them. */
  deskQuoteVideos: {
    path: '/v1/desk/quote-showcase/videos',
    method: 'POST',
    anyOf: ['showcase.manage'],
    body: QuoteVideosRequest,
    response: QuoteShowcaseView,
  },
  /** Ben sends a handyman a new sign-in invitation, withdrawing any he has not accepted. */
  deskInviteHandyman: {
    path: '/v1/desk/handymen/:partyId/invitation',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: HandymanInviteRequest,
    response: HandymanInvitationView,
  },
  /**
   * Ben stops a handyman's work (his role and his logins go, and his number reaches the desk), or
   * restarts it (his role comes back; he needs a new invitation to sign in).
   */
  deskHandymanActive: {
    path: '/v1/desk/handymen/:partyId/active',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: HandymanActiveRequest,
    response: HandymanActiveView,
  },
  /** Ben gives a handyman his masked number, or takes it back. */
  deskHandymanMaskedNumber: {
    path: '/v1/desk/handymen/:partyId/masked-number',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: MaskedNumberRequest,
    response: MaskedNumberView,
  },
  /** "What I can do": his yes or no to each sub-category. */
  handymanAbilities: {
    path: '/v1/handyman/abilities',
    anyOf: ['offers.respond'],
    response: HandymanAbilitiesView,
  },
  /** He answers yes or no to one sub-category. */
  handymanAbilityAnswer: {
    path: '/v1/handyman/abilities',
    method: 'POST',
    anyOf: ['offers.respond'],
    body: HandymanAbilityRequest,
    response: HandymanAbilitiesView,
  },
  /** Ben takes a yes away from a handyman. */
  deskHandymanAbilityRemove: {
    path: '/v1/desk/handymen/:partyId/abilities/remove',
    method: 'POST',
    anyOf: ['handymen.manage'],
    body: AbilityRemoveRequest,
    response: HandymanAbilitiesView,
  },
  jobComplete: {
    path: '/v1/jobs/:jobId/complete',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: CompleteResponse,
  },
  jobExtraWork: {
    path: '/v1/jobs/:jobId/extra-work',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: ExtraFoundResponse,
  },
  /** HandyCam's New quote: a new job for the customer of this job of his, with its own first quote to come. */
  jobSiteQuoteStart: {
    path: '/v1/jobs/:jobId/site-quote/start',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: SiteQuoteStartedResponse,
  },
  /** He sends the recording; `:jobId` is the new job. */
  jobSiteQuote: {
    path: '/v1/jobs/:jobId/site-quote',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: SiteQuoteBriefedResponse,
  },
  jobExtraWorkSend: {
    path: '/v1/jobs/:jobId/extra-work/send',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: ExtraSentResponse,
  },
  jobExtraWorkReplies: {
    path: '/v1/jobs/:jobId/extra-work/replies',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: ExtraRepliedResponse,
  },
  jobExtraWorkNotRight: {
    path: '/v1/jobs/:jobId/extra-work/not-right',
    method: 'POST',
    anyOf: ['jobs.report_progress'],
    response: ExtraNotRightResponse,
  },
  jobExtraWorkAccept: {
    path: '/v1/jobs/:jobId/extra-work/accept',
    method: 'POST',
    anyOf: ['quotes.accept', 'approvals.decide'],
    response: ExtraAcceptedResponse,
  },
  jobExtraWorkDecline: {
    path: '/v1/jobs/:jobId/extra-work/decline',
    method: 'POST',
    anyOf: ['quotes.accept', 'approvals.decide'],
    response: ExtraDeclinedResponse,
  },
  /**
   * Ben moves a booked job. To another handyman, the same day: the handyman who held it is released
   * and the job is put round the others through the offer chain as it stands, falling to Ben's queue
   * when nobody takes it. To another day: the customer is sent the link to choose one, and nothing
   * changes until they do. The price lock and the deposit carry over and there is no fee. 409 with a
   * reason (`MOVE_JOB_REFUSALS`); 503 `notices_not_configured` when the link cannot be sent at all.
   */
  deskMoveJob: {
    path: '/v1/desk/jobs/:jobId/move',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: MoveJobRequest,
    response: MoveJobResult,
  },
  /**
   * Ben cancels a job before its work starts: the handyman's day is freed, the job is closed as
   * cancelled, and everything the customer paid goes back at once through the payment provider, at
   * any amount, with no founder's yes (the Handy Guarantee). A refund the provider does not confirm
   * stays on Ben's list as a refund card. The customer is texted and the handyman notified. 409
   * `not_cancellable` once the work has started or the job is over, a second press included.
   */
  deskCancelJob: {
    path: '/v1/desk/jobs/:jobId/cancel',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.strictObject({}),
    response: CancelJobResult,
  },
  /** Ben opens a complaint on a job. A second ask while it is open returns the same card. */
  raiseJobComplaint: {
    path: '/v1/jobs/:jobId/complaints',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: z.object({ id: z.string().min(1), assignee: z.enum(EXCEPTION_ASSIGNEES) }),
  },
  /**
   * Ben asks for a refund. When it would take the job's refunds past £250, the card is the founder's.
   * Nothing is posted until it is resolved.
   */
  raiseJobRefund: {
    path: '/v1/jobs/:jobId/refunds',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({ amountPence: z.number().int().positive(), reason: z.enum(REFUND_REASONS) }),
    response: z.object({ id: z.string().min(1), assignee: z.enum(EXCEPTION_ASSIGNEES) }),
  },
  // The ops console (WP9): each area keeps its routes in its own file.
  ...OPS_MONEY_ROUTES,
  ...OPS_THREAD_ROUTES,
  ...OPS_LADDER_ROUTES,
  ...OPS_INSIGHT_ROUTES,
  // Ben's knowledge base (rulings 11, 182, 267).
  ...KNOWLEDGE_ROUTES,
  // The nightly score over real chats and Ben's monthly marks (HAO-952 part 2).
  ...DESK_SCORE_ROUTES,
  ...OFFERS_ROUTES,
  ...GROWTH_ROUTES,
  ...OPERATE_ROUTES,
  ...OUTREACH_ROUTES,
  ...PAGE_RECORD_ROUTES,
  // Ben's home: the report, then the team board.
  ...DESK_HOME_ROUTES,
  ...DESK_TEAM_ROUTES,
  // The handyman Feed, and Ben's posting and taking down.
  ...FEED_ROUTES,
  ...PICKS_DESK_ROUTES,
  ...GAS_CARD_ROUTES,
} as const satisfies Record<string, ApiRoute>;

export type ApiRouteKey = keyof typeof API_ROUTES;
export type ApiResponse<K extends ApiRouteKey> = z.infer<(typeof API_ROUTES)[K]['response']>;

/** Whether a set of capabilities opens a route. A route that asks for none is open to anyone signed in. */
export function routeOpenTo(key: ApiRouteKey, capabilities: readonly Capability[]): boolean {
  const { anyOf } = API_ROUTES[key] as ApiRoute;
  return anyOf.length === 0 || anyOf.some((capability) => capabilities.includes(capability));
}
