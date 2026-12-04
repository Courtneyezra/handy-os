/**
 * Ben's home on the desk: `GET /v1/desk/home`. The system's report first, then the team.
 *
 * The home itself is one calm card: how many things need him, one flow bar of the live jobs by
 * stage (New, Chatting, Quote, Sent, Booked) with the stuck ones in red, and the list of what needs
 * him, one line and one button each. The same read carries the team board and what the system did
 * on its own, which sit one tap away. Every proposal is a fixed rule over the rows; no model writes
 * any of it.
 *
 * What reaches the screen about a place is a postcode district. About a customer, nothing at all:
 * no name, no number, no address. A handyman is his name, which the desk already shows. The objects
 * are strict so a contact detail cannot be added to this answer without changing this file.
 */
import { z } from 'zod';
import { EXCEPTION_ASSIGNEES, EXCEPTION_KINDS, UNASSIGNED_REASONS } from './exceptions';
import { IsoDate } from './money';
import { QUOTE_REACHES, QuoteStop } from './quote-express';
import { JOB_STAGES, PROGRESS_STEPS, QUOTE_FOLLOW_UP_STEPS } from './vocabulary';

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
 * Unassigned reasons that are watched the same way: the chain is still working the job by itself.
 *
 *   awaiting_handyman_days   the job is held for a handyman until he opens working days; it goes to
 *                            him when he does, or moves on when the hold runs out
 */
export const WATCH_UNASSIGNED_REASONS = ['awaiting_handyman_days'] as const;

/** True for a queue item that is watched, not decided (`WATCH_HOLD_REASONS`, `WATCH_UNASSIGNED_REASONS`). */
export const isWatchItem = (item: { kind: string; reason?: string | null }): boolean =>
  (item.kind === 'held' && (WATCH_HOLD_REASONS as readonly string[]).includes(item.reason ?? '')) ||
  (item.kind === 'unassigned' && (WATCH_UNASSIGNED_REASONS as readonly string[]).includes(item.reason ?? ''));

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
 * What the system did on its own, read from the event record.
 *
 *   scoped          the desk marked a case scoped
 *   quote_drafted   a quote was drafted
 *   quote_sent      a quote was approved and sent without a person
 *   offered         a job was offered to a handyman
 *   booked          a customer booked and paid
 *   chased          a customer was followed up
 */
export const HOME_DONE_KINDS = [
  'scoped',
  'quote_drafted',
  'quote_sent',
  'offered',
  'booked',
  'chased',
] as const;
export type HomeDoneKind = (typeof HOME_DONE_KINDS)[number];

export const HomeDone = z.strictObject({
  /** The event's id. */
  id,
  at,
  kind: z.enum(HOME_DONE_KINDS),
  jobId: id,
  title,
  district: HomeDistrict.nullable(),
  /** The handyman an offer or a booking names. */
  handymanName: z.string().nullable(),
});
export type HomeDone = z.infer<typeof HomeDone>;

/** The most done-for-you items one answer carries, newest first. */
export const HOME_DONE_LIMIT = 50;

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
 * with them.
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

export const DeskHomeView = z.strictObject({
  at,
  /** The UK day this is. */
  day: IsoDate,
  /** Monday to Friday of this UK week. */
  week: z.array(IsoDate).length(5),
  /** The live jobs by stage: the home's one flow bar, New to Booked. */
  flow: z.array(HomeFlowSegment).length(FLOW_STAGES.length),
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
  /** Red first, then amber, then the fullest week. */
  team: z.array(HomeHandyman),
  /** Live jobs nobody holds. */
  unheld: z.array(HomeCustomer),
  /** The `quote_quiet` watches, newest quote first. */
  quietQuotes: z.array(HomeQuietQuote),
});
export type DeskHomeView = z.infer<typeof DeskHomeView>;

export const DESK_HOME_ROUTES = {
  /** Ben's home: the report, then the team board. It decides and sends nothing. */
  deskHome: { path: '/v1/desk/home', anyOf: ['approvals.decide'], response: DeskHomeView },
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
} as const;
