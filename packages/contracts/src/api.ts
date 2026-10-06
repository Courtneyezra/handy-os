import { z } from 'zod';
import { CAPABILITIES, ROLES, type Capability } from './roles';
import { BRIDGE_STATUSES, DOCUMENT_KINDS, JOB_STAGES, OFFER_RESPONSES, TASK_STATUSES } from './vocabulary';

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
 * A route with no method is a GET. `placeCall` is the one POST: it places a bridged call.
 */

/** The header a request names its business in: the business's id. A claim, checked against the login's links. */
export const BUSINESS_HEADER = 'x-handy-business';

/** The key, in a Clerk user's public metadata, under which an invitation's pointer travels. */
export const CLERK_METADATA_KEY = 'handy_os';

const id = z.uuid();
/** A moment, as ISO 8601 in UTC. */
const at = z.iso.datetime();
const minutes = z.number().int().nonnegative();
const count = z.number().int().nonnegative();

/** What every refusal answers with. The word says what kind of refusal, never why in detail. */
export const ApiError = z.object({ error: z.string() });
export type ApiError = z.infer<typeof ApiError>;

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
});
export type OfferTrail = z.infer<typeof OfferTrail>;

// ---------------------------------------------------------------- the handyman's list

export const OfferCard = z.object({
  offerId: id,
  job: JobCard,
  offeredAt: at,
  expiresAt: at,
  /** Why him, as the matcher recorded it. */
  skills: z.array(z.string()),
  distanceMiles: z.number().nonnegative().nullable(),
});
export type OfferCard = z.infer<typeof OfferCard>;

export const AssignedJobCard = JobCard.extend({
  customerName: z.string(),
  assignedAt: at,
});
export type AssignedJobCard = z.infer<typeof AssignedJobCard>;

/** Everything in front of one handyman, in the order he deals with it. */
export const HandymanWorkView = z.object({
  /** Offers still open to him: not answered, not timed out. Soonest to run out first. */
  offers: z.array(OfferCard),
  /** His jobs with a draft quote waiting for him to check. */
  toApprove: z.array(AssignedJobCard),
  /** His jobs whose quote is with the customer. */
  quoted: z.array(AssignedJobCard),
  /** His jobs the customer has accepted, up to the work being signed off. */
  booked: z.array(AssignedJobCard),
});
export type HandymanWorkView = z.infer<typeof HandymanWorkView>;

// ---------------------------------------------------------------- the job sheet

/**
 * How the person asking stands to the job. `offered`: a handyman deciding whether to take it, who
 * sees the work but not the customer or the door. `assigned`: its handyman. `desk`: staff.
 */
export const JOB_VIEWERS = ['desk', 'assigned', 'offered'] as const;
export type JobViewer = (typeof JOB_VIEWERS)[number];

export const EVENT_ACTOR_KINDS = ['person', 'agent', 'system'] as const;
export type EventActorKind = (typeof EVENT_ACTOR_KINDS)[number];

export const JobSheet = z.object({
  job: JobCard,
  viewer: z.enum(JOB_VIEWERS),
  scope: z.object({ summary: z.string().nullable(), version: z.number().int().min(1) }),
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
    }),
  ),
  /** The job's photos. `url` is null until the file store is wired: the row is on record, the file is not served yet. */
  photos: z.array(z.object({ documentId: id, kind: z.enum(DOCUMENT_KINDS), url: z.string().nullable() })),
  /**
   * Who and where. Null for a handyman who has only been offered the job, and for its handyman once
   * it is done, closed or cancelled.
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
    })
    .nullable(),
  lead: z.object({ partyId: id, name: z.string(), assignedAt: at }).nullable(),
  /** The offer chain. Staff only; empty for a handyman. */
  offers: z.array(OfferTrail),
  /** What has happened to the job, oldest first, from the event record. Staff only; empty for a handyman. */
  timeline: z.array(z.object({ type: z.string(), at, actor: z.enum(EVENT_ACTOR_KINDS) })),
});
export type JobSheet = z.infer<typeof JobSheet>;

// ---------------------------------------------------------------- the desk's exceptions

/**
 * What can stop a job and need a person at the desk:
 *
 *   unassigned          the offer chain ran out, and nobody holds the job
 *   outside_guardrails  a handyman changed a quote's time beyond the band he may change it by himself
 *   held                the desk held something for a person: a complaint, a refund, and the rest of
 *                       the hold vocabulary
 *
 * Only `unassigned` can be read from the core tables. The other two are fed by the pricing and desk
 * lanes when they exist; their shape is agreed here so the screen is ready for them.
 */
export const EXCEPTION_KINDS = ['unassigned', 'outside_guardrails', 'held'] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

/** Why a job is unassigned: everyone offered it said no or did not answer, or there was nobody to offer it to. */
export const UNASSIGNED_REASONS = ['offers_ran_out', 'nobody_to_offer'] as const;
export type UnassignedReason = (typeof UNASSIGNED_REASONS)[number];

const exception = {
  /** Stable for as long as the exception stands: its kind and the row it is about. */
  id: z.string().min(1),
  job: JobCard,
  customerName: z.string(),
  /** When it started needing someone. The queue is ranked on this: the longest wait is first. */
  since: at,
};

export const UnassignedException = z.object({
  ...exception,
  kind: z.literal('unassigned'),
  reason: z.enum(UNASSIGNED_REASONS),
  offers: z.array(OfferTrail),
});
export type UnassignedException = z.infer<typeof UnassignedException>;

export const OutsideGuardrailsException = z.object({
  ...exception,
  kind: z.literal('outside_guardrails'),
  handymanName: z.string(),
  /** The time the estimate gave, and the time the handyman asked for. */
  estimatedMinutes: minutes,
  proposedMinutes: minutes,
  /** The band he may move the time by without asking, as a percentage either way. */
  bandPercent: z.number().nonnegative(),
});
export type OutsideGuardrailsException = z.infer<typeof OutsideGuardrailsException>;

export const HeldException = z.object({
  ...exception,
  kind: z.literal('held'),
  /** The hold's reason: a word of the desk's hold vocabulary (`complaint`, `refund_request`). Never a person's words. */
  reason: z.string().regex(/^[a-z][a-z0-9_]*$/),
});
export type HeldException = z.infer<typeof HeldException>;

export const ExceptionItem = z.discriminatedUnion('kind', [
  UnassignedException,
  OutsideGuardrailsException,
  HeldException,
]);
export type ExceptionItem = z.infer<typeof ExceptionItem>;

/** The exceptions queue, ranked: the first item is the one to deal with first. */
export const ExceptionsView = z.object({ items: z.array(ExceptionItem) });
export type ExceptionsView = z.infer<typeof ExceptionsView>;

// ---------------------------------------------------------------- the desk's jobs

export const DeskJobCard = JobCard.extend({
  customerName: z.string(),
  /** The handyman who holds the job; null while nobody does. */
  leadName: z.string().nullable(),
});
export type DeskJobCard = z.infer<typeof DeskJobCard>;

/** Every open job in the business, newest first. Read-only. */
export const DeskJobsView = z.object({ jobs: z.array(DeskJobCard) });
export type DeskJobsView = z.infer<typeof DeskJobsView>;

// ---------------------------------------------------------------- the routes

export interface ApiRoute {
  /** The path under the API's origin; `:name` is a parameter. */
  readonly path: string;
  /** Absent means GET. `placeCall` is POST. */
  readonly method?: 'GET' | 'POST';
  /** The capabilities that open the route: holding any one is enough. The API asks `can` for each. */
  readonly anyOf: readonly Capability[];
  readonly response: z.ZodType;
}

/** The call a handyman or the desk has just placed. */
export const PlaceCallView = z.object({
  bridgeId: id,
  status: z.enum(BRIDGE_STATUSES),
});
export type PlaceCallView = z.infer<typeof PlaceCallView>;

/** A route with no method is a GET and only reads. `placeCall` is a POST: it places a bridged call. */
export const API_ROUTES = {
  me: { path: '/v1/me', anyOf: [], response: MeView },
  handymanWork: {
    path: '/v1/handyman/work',
    anyOf: ['offers.respond', 'jobs.view_assigned'],
    response: HandymanWorkView,
  },
  jobSheet: {
    path: '/v1/jobs/:jobId',
    anyOf: ['desk.view_all', 'jobs.view_assigned', 'offers.respond'],
    response: JobSheet,
  },
  deskExceptions: { path: '/v1/desk/exceptions', anyOf: ['approvals.decide'], response: ExceptionsView },
  deskJobs: { path: '/v1/desk/jobs', anyOf: ['desk.view_all'], response: DeskJobsView },
  placeCall: {
    path: '/v1/jobs/:jobId/calls',
    method: 'POST',
    anyOf: ['customers.contact_assigned', 'desk.reply'],
    response: PlaceCallView,
  },
} as const satisfies Record<string, ApiRoute>;

export type ApiRouteKey = keyof typeof API_ROUTES;
export type ApiResponse<K extends ApiRouteKey> = z.infer<(typeof API_ROUTES)[K]['response']>;

/** Whether a set of capabilities opens a route. A route that asks for none is open to anyone signed in. */
export function routeOpenTo(key: ApiRouteKey, capabilities: readonly Capability[]): boolean {
  const { anyOf } = API_ROUTES[key] as ApiRoute;
  return anyOf.length === 0 || anyOf.some((capability) => capabilities.includes(capability));
}
