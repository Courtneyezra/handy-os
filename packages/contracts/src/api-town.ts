/**
 * The desk's town read (Handy Street, phase 1): the business at a glance, as the street draws it.
 *
 * `GET /v1/desk/town` answers with every job on the board and its standing, the handymen as van
 * numbers, today's events for those jobs, and today's numbers. `?since=<cursor>` answers with only
 * what the event record has added since: events are append-only, so a screen that asks every few
 * seconds with its last cursor stays current without reading the whole town again.
 *
 * What reaches the screen about a place or a person is a postcode district, a street's name with no
 * number, and a van number. The objects are strict and the patterns narrow on purpose: a customer's
 * name, a house number or a full postcode cannot be added to this answer without changing this file.
 */
import { z } from 'zod';
import type { EventType } from './events';
import { EXCEPTION_KINDS } from './exceptions';
import { IsoDate } from './money';
import { JOB_STAGES, PROGRESS_STEPS } from './vocabulary';

const id = z.uuid();
const at = z.iso.datetime();

/** A postcode district: the outward half alone (`NG7`), never a full postcode. */
export const TownDistrict = z.string().regex(/^[A-Z]{1,2}\d[A-Z\d]?$/);

/** A street's name: letters only, so it can never carry a house number. */
export const TownStreet = z
  .string()
  .max(40)
  .regex(/^[A-Za-z][A-Za-z' .-]*$/);

/** How far a job's quote has got. */
export const TOWN_QUOTE_STATES = ['none', 'drafted', 'sent', 'viewed'] as const;

/** One job on the board: its standing as the rows have it. Ids, state words and times. */
export const TownJob = z.strictObject({
  jobId: id,
  /** Null while the enquiry has not said where. */
  district: TownDistrict.nullable(),
  /** Null when no plain street is on file. */
  street: TownStreet.nullable(),
  stage: z.enum(JOB_STAGES),
  progress: z.enum(PROGRESS_STEPS).nullable(),
  /** The handyman who holds the job; `handymen` gives his van number. */
  handymanId: id.nullable(),
  /** The confirmed place in the diary: the UK days it takes, when the first starts, when it was booked. */
  slot: z
    .strictObject({ days: z.array(IsoDate).min(1), startsAt: at.nullable(), bookedAt: at.nullable() })
    .nullable(),
  quote: z.enum(TOWN_QUOTE_STATES),
  /** When the offer in front of a handyman runs out; null when no offer is open. */
  offerExpiresAt: at.nullable(),
  /** The open exceptions on the job, most urgent first. `id` is the queue's key for the item. */
  exceptions: z.array(z.strictObject({ id: z.string().min(1), kind: z.enum(EXCEPTION_KINDS), since: at })),
  /** The moment an unpaid balance becomes overdue: the start of the UK day after it falls due. */
  balanceOverdueAt: at.nullable(),
  paidAt: at.nullable(),
  /** The desk's speed-to-lead flag: waiting for a person past `call.speed_to_lead_minutes`. */
  waitingForPerson: z.boolean(),
  lastTownEventAt: at.nullable().optional(),
  finishedAt: at.nullable().optional(),
  paymentReceivedAt: at.nullable().optional(),
});
export type TownJob = z.infer<typeof TownJob>;

/** A handyman as the town shows him: a van number and the district he is based in. Never a name. */
export const TownHandyman = z.strictObject({
  handymanId: id,
  van: z.number().int().min(1),
  baseDistrict: TownDistrict.nullable(),
});
export type TownHandyman = z.infer<typeof TownHandyman>;

/** One event of a job on the board: the job page's event row, with the job it belongs to. */
export const TownEvent = z.strictObject({
  id,
  jobId: id,
  type: z.string(),
  actor: z.string(),
  subject: z.string(),
  subjectId: id,
  at,
  /** The ids the event names and nothing else. */
  payload: z.record(z.string(), z.unknown()),
});
export type TownEvent = z.infer<typeof TownEvent>;

/**
 * The events that change what the town shows of a job. The read follows these types; send and
 * delivery events qualify only when they belong to a recorded quote-link send.
 */
export const TOWN_EVENT_TYPES = [
  'job.created',
  'job.stage_changed',
  'job.progress_reported',
  'job.completed',
  'job.escalated_to_operator',
  'offer.made',
  'offer.responded',
  'assignment.made',
  'assignment.released',
  'quote.version_drafted',
  'quote.version_held',
  'quote.version_approved',
  'quote.link_created',
  'turn.sent',
  'turn.delivered',
  'quote.price_locked',
  'booking.confirmed',
  'booking.moved',
  'booking.released',
  'payment.received',
  'invoice.balance_presented',
  'invoice.paid',
  'exception.raised',
  'exception.resolved',
  'exception.reassigned',
  'extra.work_proposed',
  'extra.work_accepted',
  'human.took_thread',
  'human.released_thread',
] as const satisfies readonly EventType[];

export const DeskTownView = z.strictObject({
  /** Where the event record had got to. Ask again with `?since=` this to read only what is new. */
  cursor: z.string().regex(/^\d+$/),
  /** True for the whole town; false when this answers a cursor with only what changed. */
  full: z.boolean(),
  /** The UK day this is, and its midnight. */
  day: IsoDate,
  dayStart: at,
  at,
  /** The districts the business works in (`area.districts`); empty while it has not set them. */
  districts: z.array(TownDistrict),
  jobs: z.array(TownJob),
  /** Jobs the new events touched that are off the board now. Empty on a whole answer. */
  gone: z.array(id),
  handymen: z.array(TownHandyman),
  events: z.array(TownEvent),
  today: z.strictObject({
    enquiries: z.number().int().nonnegative(),
    quotesSent: z.number().int().nonnegative(),
    booked: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
    takingsPence: z.number().int().nonnegative(),
  }),
});
export type DeskTownView = z.infer<typeof DeskTownView>;

export const TOWN_ROUTES = {
  /** The town. `?since=<cursor>` reads only what changed after an earlier answer's cursor. */
  deskTown: {
    path: '/v1/desk/town',
    anyOf: ['desk.view_all'],
    query: ['since'],
    response: DeskTownView,
  },
} as const;
