/**
 * Ben's home on the desk: `GET /v1/desk/home`. The system's report first, then the team.
 *
 * The home itself is one calm card: how many things need him, one flow bar of the live jobs by
 * stage (New, Chatting, Quote, Sent, Booked) with the stuck ones in red, and the list of what needs
 * him, one line and one button each. The same read carries the team board and what the system did
 * on its own, which sit one tap away. Every proposal is a fixed rule over the rows; no model writes
 * any of it. The Pipeline tab reads the same answer: every live job from first contact to booked,
 * and a call with no job yet, each in one place (`PIPELINE_PLACES`).
 *
 * What reaches the screen about a place is a postcode district. About a customer, nothing at all:
 * no name, no number, no address. A handyman is his name, which the desk already shows. The objects
 * are strict so a contact detail cannot be added to this answer without changing this file.
 */
import { z } from 'zod';
import { EXCEPTION_ASSIGNEES, EXCEPTION_KINDS, UNASSIGNED_REASONS } from './exceptions';
import { IsoDate } from './money';
import { QUOTE_REACHES, QuoteStop } from './quote-express';
import { DIARY_SLOTS, JOB_STAGES, PROGRESS_STEPS, QUOTE_FOLLOW_UP_STEPS } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();
const count = z.number().int().nonnegative();
const pence = z.number().int().nonnegative();
const percent = z.number().int().min(0).max(100);
const reasonWord = z.string().regex(/^[a-z][a-z0-9_]*$/);
// No limit: a job's title is all its quote lines, and one refused title fails the whole read.
const title = z.string();

/** A postcode district: the outward half alone (`NG7`), never a full postcode. */
export const HomeDistrict = z.string().regex(/^[A-Z]{1,2}\d[A-Z\d]?$/);

/**
 * Hold reasons the queue raises to be watched, not decided. Each clears itself when the rows move
 * on, so it never counts as something that needs Ben.
 *
 *   late_start   the booked start has passed and the handyman has not set off
 */
export const WATCH_HOLD_REASONS = ['late_start'] as const;
export type WatchHoldReason = (typeof WATCH_HOLD_REASONS)[number];

/**
 * Unassigned reasons that are watched the same way, with nothing for Ben to decide.
 *
 *   awaiting_handyman_days   an offer held unsent for a handyman with no working days; retired, so an
 *                            open card is watched only until the system closes it
 */
export const WATCH_UNASSIGNED_REASONS = ['awaiting_handyman_days'] as const;

/** True for a queue item that is watched, not decided (`WATCH_HOLD_REASONS`, `WATCH_UNASSIGNED_REASONS`). */
export const isWatchItem = (item: { kind: string; reason?: string | null }): boolean =>
  (item.kind === 'held' && (WATCH_HOLD_REASONS as readonly string[]).includes(item.reason ?? '')) ||
  (item.kind === 'unassigned' && (WATCH_UNASSIGNED_REASONS as readonly string[]).includes(item.reason ?? ''));

/**
 * The faces of a failed completion check's card (`completion_validation_failed`). An unhappy customer
 * comes first, then another card holding the job, then missing proof.
 */
export const COMPLETION_CHECK_FACES = ['unhappy', 'held', 'unchecked'] as const;
export type CompletionCheckFace = (typeof COMPLETION_CHECK_FACES)[number];

export function completionCheckFaceOf(item: {
  completionFailures?: readonly string[] | undefined;
  completion?: { otherCard?: unknown } | undefined;
}): CompletionCheckFace {
  if (item.completionFailures?.includes('customer_not_happy')) return 'unhappy';
  return item.completion?.otherCard ? 'held' : 'unchecked';
}

/**
 * What the board marks amber on a customer's row: worth watching, not yet Ben's.
 *
 *   late_start         the booked start has passed and he has not set off
 *   customer_waiting   the customer's message has waited on him past `HOME_NUDGE_AFTER_MINUTES`
 *   awaiting_handyman_days   the job is held for a handyman who has opened no working days
 *   quote_quiet        the quote is not booked and they have not replied: follow-up 2 has gone, or
 *                      its time has passed, and the quote is under `QUOTE_QUIET_WATCH_DAYS` old
 */
export const HOME_WATCHES = [
  'late_start',
  'customer_waiting',
  'awaiting_handyman_days',
  'quote_quiet',
] as const;
export type HomeWatch = (typeof HOME_WATCHES)[number];

/** How long after a quote reached the customer the home stops watching it. */
export const QUOTE_QUIET_WATCH_DAYS = 7;

/** How long a customer's message waits on the handyman before the home offers to nudge him. */
export const HOME_NUDGE_AFTER_MINUTES = 120;

/** A customer row's flag: red is on Ben's queue, amber is a watch. */
export const HomeFlag = z.discriminatedUnion('tone', [
  z.strictObject({ tone: z.literal('red'), kind: z.enum(EXCEPTION_KINDS), exceptionId: z.string().min(1) }),
  z.strictObject({ tone: z.literal('amber'), watch: z.enum(HOME_WATCHES) }),
]);
export type HomeFlag = z.infer<typeof HomeFlag>;

/** One live customer's job on the board. The job's title and district, never who or where exactly. */
export const HomeCustomer = z.strictObject({
  jobId: id,
  title,
  district: HomeDistrict.nullable(),
  stage: z.enum(JOB_STAGES),
  progress: z.enum(PROGRESS_STEPS).nullable(),
  /** The first booked day, when the job is booked. */
  bookedDay: IsoDate.nullable(),
  flag: HomeFlag.nullable(),
});
export type HomeCustomer = z.infer<typeof HomeCustomer>;

/** One weekday of a handyman's week: which halves are booked, and whether he is off. */
export const HomeDay = z.strictObject({ day: IsoDate, am: z.boolean(), pm: z.boolean(), off: z.boolean() });
export type HomeDay = z.infer<typeof HomeDay>;

/** A handyman's card: his Monday to Friday, the customer price booked this week, and his live customers. */
export const HomeHandyman = z.strictObject({
  partyId: id,
  name: z.string(),
  week: z.array(HomeDay).length(5),
  /** Booked halves over the halves he works; null when he works none this week. */
  bookedPercent: percent.nullable(),
  /** The customer price of his jobs whose first booked day is this week. */
  bookedPence: pence,
  /** Red first, then amber, then booked soonest. */
  customers: z.array(HomeCustomer),
});
export type HomeHandyman = z.infer<typeof HomeHandyman>;

const handymanRef = z.strictObject({ partyId: id, name: z.string() });

/** A fixed action waiting for Ben's one tap, with the rows it stands on. */
export const HomeProposal = z.discriminatedUnion('kind', [
  /** A job's offers ran out: offer it round again, or give it to the handyman with the most room. */
  z.strictObject({
    kind: z.literal('offer_again'),
    exceptionId: z.string().min(1),
    jobId: id,
    title,
    district: HomeDistrict.nullable(),
    reason: z.enum(UNASSIGNED_REASONS),
    since: at,
    /** The handyman not yet offered it with the emptiest week; null when there is nobody. */
    giveTo: handymanRef.nullable(),
  }),
  /** A customer's message has waited on the handyman: send him the customer-message notice again. */
  z.strictObject({
    kind: z.literal('nudge'),
    jobId: id,
    title,
    district: HomeDistrict.nullable(),
    handyman: handymanRef,
    waitingSince: at,
  }),
]);
export type HomeProposal = z.infer<typeof HomeProposal>;

/** A queue item that needs Ben's judgement. It opens its own card (`/desk/item/:exceptionId`). */
export const HomeJudgement = z.strictObject({
  exceptionId: z.string().min(1),
  kind: z.enum(EXCEPTION_KINDS),
  reason: reasonWord.nullable(),
  jobId: id.nullable(),
  title,
  district: HomeDistrict.nullable(),
  since: at,
  assignee: z.enum(EXCEPTION_ASSIGNEES),
});
export type HomeJudgement = z.infer<typeof HomeJudgement>;

/**
 * What happened, read from the event record: what the system did on its own, and what customers and
 * handymen did.
 *
 *   scoped          the desk marked a case scoped
 *   quote_drafted   a quote was drafted
 *   quote_sent      a quote was approved and sent without a person
 *   offered         a job was offered to a handyman
 *   booked          a customer booked and paid
 *   chased          a customer was followed up
 *   enquiry         a new enquiry arrived
 *   customer_wrote  a customer wrote; messages in a row are one item, at the newest
 *   customer_called  a customer rang; calls in a row are one item, at the newest
 *   set_off         a handyman set off
 *   arrived         a handyman arrived
 *   finished        a handyman signed the job off
 *   offer_card_closed   the system closed a card of the retired offers to one handyman at a time
 *   notice_card_closed  the system closed a card for one undelivered notice to a handyman whose
 *                       number is not on WhatsApp
 *   call_card_closed  the system closed a call card the desk's rules would not raise
 *   card_retired      the system closed any other card its rules would not raise
 *   spam_tagged       the desk tagged a stranger's number or address as spam
 *   spam_ignored      a tagged sender wrote or rang again, and nothing was done
 *   spam_unticked     a person unticked a tag
 */
export const HOME_DONE_KINDS = [
  'scoped',
  'quote_drafted',
  'quote_sent',
  'offered',
  'booked',
  'chased',
  'enquiry',
  'customer_wrote',
  'customer_called',
  'stop_honoured',
  'handoff_card_closed',
  'set_off',
  'arrived',
  'finished',
  'offer_card_closed',
  'notice_card_closed',
  'call_card_closed',
  'card_retired',
  'spam_tagged',
  'spam_ignored',
  'spam_unticked',
] as const;
export type HomeDoneKind = (typeof HOME_DONE_KINDS)[number];

export const HomeDone = z.strictObject({
  /** The event's id. */
  id,
  at,
  kind: z.enum(HOME_DONE_KINDS),
  /** Null for a message or a call from a customer who has no job yet. */
  jobId: id.nullable(),
  /** The customer it is about (the job's, or whoever wrote or rang), so the desk can group by them and open their record. */
  customerPartyId: id.optional(),
  customerName: z.string().optional(),
  title,
  district: HomeDistrict.nullable(),
  /** The handyman an offer, a booking or a step of the visit names. */
  handymanName: z.string().nullable(),
  /** How sure the desk was, in per cent, on `spam_tagged`. */
  sure: z.number().int().optional(),
});
export type HomeDone = z.infer<typeof HomeDone>;

/** The most of these items one answer carries, newest first. */
export const HOME_DONE_LIMIT = 200;

/**
 * The stages of the home's one flow bar, in order. Each live job is in at most one:
 *
 *   new        an enquiry that has just arrived and is not being scoped yet
 *   chatting   being scoped with the customer (by the desk, or by the handyman who holds it) and no
 *              quote drafted yet
 *   quote      a quote is drafted and not yet sent: on offer to handymen, or with one to check
 *   sent       the quote has gone to the customer, who has not booked
 *   booked     booked this week, or overdue from an earlier one, and not yet done
 *
 * A job booked only for a later week is on no segment.
 */
export const FLOW_STAGES = ['new', 'chatting', 'quote', 'sent', 'booked'] as const;
export type FlowStage = (typeof FLOW_STAGES)[number];

/**
 * Whose move it is on a job, as a fixed rule over its stage: `you` when it is on Ben's list, the
 * desk while it scopes or places it, the handyman who holds it, or the customer once a quote is
 * with them, or while the desk's question to them has no answer.
 */
export const HOME_TURNS = ['you', 'desk', 'handyman', 'customer'] as const;
export type HomeTurn = (typeof HOME_TURNS)[number];

/** One job on a segment's list: what it is, where, who holds it, and whose move it is. */
export const HomeFlowJob = z.strictObject({
  jobId: id,
  title,
  district: HomeDistrict.nullable(),
  /** The handyman who holds it; null when nobody does. */
  holder: z.string().nullable(),
  turn: z.enum(HOME_TURNS),
  /** On Ben's list: an offer ran out with nobody holding it, or the customer was kept waiting. */
  stuck: z.boolean(),
  /**
   * Since when whoever's turn it is has had it: the customer's first message not yet answered, the
   * desk's last word to the customer, when the handyman was given the job. Absent on a booked job,
   * which is known by its day.
   */
  waitingSince: at.optional(),
  /** The newest thing on the job's record. */
  lastAt: at.optional(),
  /** Money has been taken for it. */
  paid: z.boolean().optional(),
});
export type HomeFlowJob = z.infer<typeof HomeFlowJob>;

export const HomeFlowSegment = z.strictObject({
  stage: z.enum(FLOW_STAGES),
  count,
  /** How many of its jobs are stuck; the segment is red when any is. */
  stuck: count,
  /** Stuck first, then by title. */
  jobs: z.array(HomeFlowJob),
});
export type HomeFlowSegment = z.infer<typeof HomeFlowSegment>;

/** An unbooked quote that has gone quiet. It is watched: nothing about it waits on Ben. */
export const HomeQuietQuote = z.strictObject({
  jobId: id,
  title,
  district: HomeDistrict.nullable(),
  /** When this version's link first reached the customer. */
  quotedAt: at,
  reach: z.enum(QUOTE_REACHES),
  /** The recorded reason they stopped, while no later step has taken them past it. */
  stop: QuoteStop.nullable(),
  /** The follow-ups that have gone, in the order they are due. */
  followUps: z.array(z.enum(QUOTE_FOLLOW_UP_STEPS)),
});
export type HomeQuietQuote = z.infer<typeof HomeQuietQuote>;

/**
 * A customer Ben is to ring once: they opened a quote over the ring line, hesitated and have not
 * booked. It is not a held item and holds nothing; the desk carries on with the customer.
 */
export const HomeRing = z.strictObject({
  versionId: id,
  jobId: id,
  /** The conversation the call is placed from; null when the customer has none. */
  conversationId: id.nullable(),
  title,
  totalPence: pence,
  reach: z.enum(QUOTE_REACHES),
  quotedAt: at,
  dueAt: at,
  /** They have already spoken to a person on the phone, so Ben picks up from that call. */
  spoke: z.boolean(),
  /** What the quote prices, line by line. */
  lines: z.array(z.string()),
  /** The chat so far, oldest first. */
  chat: z.array(z.strictObject({ from: z.enum(['customer', 'us']), at: z.string(), text: z.string() })),
  /** The summary of the customer's latest call, when it has one. */
  call: z.string().nullable(),
});
export type HomeRing = z.infer<typeof HomeRing>;

/**
 * The places of the pipeline, in order. Each live job from first contact to booked is in exactly one:
 *
 *   calls      a call is ringing, was missed, or has just ended, and nothing has moved the job on
 *   messages   a first message with no answer yet
 *   chatting   the desk or a person is working the job out
 *   pricing    a quote is drafted and not sent
 *   sent       the quote has gone to the customer, who has not accepted it
 *   paid       paid, and waiting for a handyman or a day
 *   booked     booked this week, or overdue from an earlier one, and not yet done
 *   on_hold    stopped until Ben acts, whatever its stage
 *
 * A job booked only for a later week is in no place, unless it is on hold.
 */
export const PIPELINE_PLACES = [
  'calls',
  'messages',
  'chatting',
  'pricing',
  'sent',
  'paid',
  'booked',
  'on_hold',
] as const;
export type PipelinePlace = (typeof PIPELINE_PLACES)[number];

/**
 * Queue reasons that put nothing on hold. The first seven are notes, which tell Ben something. The
 * rest ask him to ring the customer while the job carries on (`raiseCallTask`: the call never holds
 * the job up).
 */
export const PIPELINE_UNSTOPPING_REASONS: readonly string[] = [
  'complaint_with_handyman',
  'regulated_work',
  'lead_flag',
  'late_start',
  'commercial_acceptance_pullback',
  'withheld_call',
  'call_not_fit',
  'call_task',
  'call_back_now',
  'callback_booked',
  'call_thread',
];

/** How long a call with no job yet and no card stays under Calls in after it ends. */
export const PIPELINE_CALL_ENDED_MINUTES = 60;

/** Where a job or a call stands within its place, as a fixed rule over its rows. */
export const PIPELINE_STANDINGS = [
  'ringing',
  'on_call',
  'missed_call',
  'call_ended',
  'first_message',
  'desk_replying',
  'customer_turn',
  'person_has_chat',
  'working_out',
  'quote_drafted',
  'quote_sent',
  'needs_handyman',
  'needs_day',
  'booked',
  'on_the_way',
  'on_site',
  'checking',
] as const;
export type PipelineStanding = (typeof PIPELINE_STANDINGS)[number];

/** One live job on the pipeline, or one call that has no job yet. */
export const PipelineCard = z.strictObject({
  /** The job's id, or `call:<bridge id>` for a call with no job yet. */
  key: z.string().min(1),
  place: z.enum(PIPELINE_PLACES),
  jobId: id.nullable(),
  /** Who rang, for a call with no job yet: an id, so their record can be opened. */
  callerPartyId: id.nullable(),
  /** The card of Ben's to open when it is pressed; null when none waits on it. */
  exceptionId: z.string().min(1).nullable(),
  title,
  district: HomeDistrict.nullable(),
  /** The handyman who holds it; null when nobody does. */
  holder: z.string().nullable(),
  standing: z.enum(PIPELINE_STANDINGS),
  /** When it rang, was written to, or was put to Ben; null where the rows give no such time. */
  since: at.nullable(),
  /** The booked day and half, when it is booked. */
  bookedDay: IsoDate.nullable(),
  slot: z.enum(DIARY_SLOTS).nullable(),
  /** Why it is on hold: set exactly when its place is `on_hold`, with `exceptionId` its card. */
  hold: z
    .strictObject({
      kind: z.enum(EXCEPTION_KINDS),
      reason: reasonWord.nullable(),
      /** Which face a failed completion check's card shows, so both name it alike. */
      check: z.enum(COMPLETION_CHECK_FACES).optional(),
    })
    .nullable(),
});
export type PipelineCard = z.infer<typeof PipelineCard>;

export const DeskHomeView = z.strictObject({
  at,
  /** The UK day this is. */
  day: IsoDate,
  /** Monday to Friday of this UK week. */
  week: z.array(IsoDate).length(5),
  /** The live jobs by stage: the home's one flow bar, New to Booked. */
  flow: z.array(HomeFlowSegment).length(FLOW_STAGES.length),
  /** The Pipeline tab's cards: by place, and the longest waiting first within one. */
  pipeline: z.array(PipelineCard),
  numbers: z.strictObject({
    /** Queue items with Ben, watches left out. */
    needsYou: count,
    enquiriesToday: count,
    /** Booked halves over working halves, across the team; null when nobody works this week. */
    weekBookedPercent: percent.nullable(),
    /** The customer price of jobs whose first booked day is this week. */
    bookedThisWeekPence: pence,
  }),
  proposals: z.array(HomeProposal),
  judgement: z.array(HomeJudgement),
  done: z.array(HomeDone),
  /** How far back `done` goes when the limit cut it short; null when it holds the whole week. */
  doneSince: at.nullable().optional(),
  /** Red first, then amber, then the fullest week. */
  team: z.array(HomeHandyman),
  /** Live jobs nobody holds. */
  unheld: z.array(HomeCustomer),
  /** The `quote_quiet` watches, newest quote first. */
  quietQuotes: z.array(HomeQuietQuote),
  /** Customers Ben is to ring, the longest-waiting first. */
  rings: z.array(HomeRing),
});
export type DeskHomeView = z.infer<typeof DeskHomeView>;

/**
 * The desk's live stream (server-sent events), apart from `API_ROUTES` because it answers no schema:
 * each `notice` event says only that something changed for the business, and the browser reads again.
 * An EventSource cannot set headers, so the business is named in the `business` query.
 */
export const DESK_LIVE_ROUTE = {
  path: '/v1/desk/live',
  anyOf: ['approvals.decide'],
  /** A comment line this often keeps a quiet stream open through proxies. */
  heartbeatMs: 25_000,
} as const;

/** How much is left on a prepaid service, from the levels its alarm warns at. */
export const SERVICE_HEALTH_STATES = ['fine', 'low', 'very_low', 'out', 'cannot_read'] as const;
export type ServiceHealthState = (typeof SERVICE_HEALTH_STATES)[number];

/** The Services chip's panel: each prepaid service's health and balance, and what bills by plan. */
export const ServicesView = z.strictObject({
  services: z.array(
    z.strictObject({
      name: z.string(),
      state: z.enum(SERVICE_HEALTH_STATES),
      /** Null when the balance could not be read. */
      amount: z.number().nullable(),
      currency: z.string().nullable(),
      topUpUrl: z.url(),
      readAt: at,
    }),
  ),
  /** Services with nothing to top up. */
  billedByPlan: z.array(z.string()),
});
export type ServicesView = z.infer<typeof ServicesView>;

/**
 * One closed week's main numbers, Monday to Sunday, London: the founder's week counts Ben also sees,
 * and what customers paid in, summed from the ledger.
 */
export const DeskVitalsWeek = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  /** Jobs first heard of in the week. */
  enquiries: z.number().int().nonnegative(),
  /** The week's jobs whose quote was sent, and how many of those were booked. */
  quotesSent: z.number().int().nonnegative(),
  quotesBooked: z.number().int().nonnegative(),
  /** What customers paid in during the week. Refunds are not taken off. */
  paidInPence: pence,
});
export type DeskVitalsWeek = z.infer<typeof DeskVitalsWeek>;

/** The desk's vitals: the last week that has closed, against the week before. */
export const DeskVitalsView = z.object({ week: DeskVitalsWeek, previousWeek: DeskVitalsWeek });
export type DeskVitalsView = z.infer<typeof DeskVitalsView>;

/**
 * What Ask the desk may propose, and nothing else: each is a button Ben already has, run on his click
 * through that button's own route and capability. None sends, prices, refunds, books or closes a card.
 */
export const ASK_ACTIONS = ['take_thread', 'release_thread', 'note_customer', 'note_home'] as const;
export type AskAction = (typeof ASK_ACTIONS)[number];

/** The route each proposal runs on, by its key in `API_ROUTES`. */
export const ASK_ACTION_ROUTES = {
  take_thread: 'deskTakeThread',
  release_thread: 'deskReleaseThread',
  note_customer: 'deskCustomerNote',
  note_home: 'deskHomeNote',
} as const satisfies Record<AskAction, string>;

export const AskProposal = z.object({
  action: z.enum(ASK_ACTIONS),
  /** The one customer it is about. */
  subjectName: z.string(),
  /** The route's own path words, such as the conversation or the customer. */
  params: z.record(z.string(), z.string()),
  /** The body of the route: a note's words. */
  body: z.object({ text: z.string() }).optional(),
  /** What it does, in words, for the confirm line. */
  words: z.string(),
});
export type AskProposal = z.infer<typeof AskProposal>;

export const DESK_HOME_ROUTES = {
  /** What is left on each prepaid service, read at most every 5 minutes. Stores nothing. */
  deskServices: { path: '/v1/desk/services', anyOf: ['approvals.decide'], response: ServicesView },
  /** Ben's home: the report, then the team board. It decides and sends nothing. */
  deskHome: { path: '/v1/desk/home', anyOf: ['approvals.decide'], response: DeskHomeView },
  /** Last week's main numbers against the week before, for the desk's top bar: the founder and Ben. */
  deskVitals: { path: '/v1/desk/vitals', anyOf: ['vitals.view'], response: DeskVitalsView },
  /**
   * Nudge the handyman about a customer's message waiting on him: the `customer_message` notice
   * again, through the queue and the one gate. At most once an hour per job.
   */
  deskNudgeHandyman: {
    path: '/v1/desk/jobs/:jobId/nudge',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: z.object({ queued: z.boolean() }),
  },
  /**
   * The Ask the desk bar on Ben's Today screen. It writes nothing: it answers from the record and, for
   * a line that names one of `ASK_ACTIONS` for one customer, returns one proposal that Ben commits with
   * his click on the button's own route (`ASK_ACTION_ROUTES`). A line asking for anything else (a
   * price, refund, message, booking, payment, closing a card) is refused. It calls no model.
   */
  deskAsk: {
    path: '/v1/desk/ask',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({ text: z.string().trim().min(1).max(300) }),
    response: z.object({
      kind: z.enum(['answer', 'proposal', 'refused']),
      text: z.string(),
      /** What the answer names, each a customer Ben can open. */
      rows: z.array(z.object({ label: z.string(), partyId: z.uuid() })),
      proposal: AskProposal.optional(),
    }),
  },
} as const;
