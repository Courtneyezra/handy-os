import { SetPictureBody } from './customer-picture';
/**
 * Thread takeover and release from the ops console (WP9, PRD 11, non-negotiable 7), Ben's mark
 * that a case is scoped (PRD 12), and his mark on the case's customer context reading.
 *
 * Ben takes any customer's thread in one tap and the agent is muted until he releases it. A thread
 * is found by its conversation, or by the job whose customer it is (an exception card knows the job).
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { CustomerContextView, MarkContextBody } from './customer-context';
import { CONVERSATION_CONTROLS, STOP_LIFT_REASONS } from './vocabulary';

/** Who holds a customer's thread. */
export const ThreadView = z.object({
  conversationId: z.uuid(),
  jobId: z.uuid().nullable(),
  /** The desk (the agent), the assigned handyman, or a person who took it over. */
  control: z.enum(CONVERSATION_CONTROLS),
  /** A person holds it: the agent is muted until it is released. */
  held: z.boolean(),
  /** Who made the last change of control, by name when it was a person; null when nobody ever took it. */
  by: z.string().nullable(),
  since: z.iso.datetime().nullable(),
  /** The customer the thread is with. */
  partyId: z.uuid(),
  /**
   * Their all-contact stop, when one is live: every address it is on, which a lift must name in
   * full (ruling 131). Null when no all-contact stop is live; other holds can still prevent sends.
   */
  stop: z
    .object({
      addresses: z.array(
        z.object({ identifierId: z.uuid(), kind: z.enum(['phone_e164', 'email']), value: z.string() }),
      ),
    })
    .nullable(),
});
export type ThreadView = z.infer<typeof ThreadView>;

/** The thread after a take or a release. `changed` is false when it was already so. */
export const ThreadChangeResult = ThreadView.extend({ changed: z.boolean() });
export type ThreadChangeResult = z.infer<typeof ThreadChangeResult>;

/** A deliberate projection of stored decisions and business pricing; no prompts or model inputs. */
export const ThreadWhy = z.object({
  cases: z.array(
    z.object({
      caseFileId: z.uuid(),
      context: CustomerContextView,
      decisions: z.array(
        z.object({
          id: z.uuid(),
          at: z.iso.datetime(),
          agent: z.string(),
          action: z.string(),
          reason: z.string().nullable(),
        }),
      ),
    }),
  ),
  quotes: z.array(
    z.object({
      versionId: z.uuid(),
      version: z.number().int(),
      status: z.string(),
      totalPence: z.number().int(),
      depositPence: z.number().int(),
      factors: z.array(z.object({ name: z.string(), value: z.string() })),
    }),
  ),
});
export type ThreadWhy = z.infer<typeof ThreadWhy>;

/** Who wrote a message. `agent` takes in every automatic message; `human` is a person on Handy's side. */
export const ThreadWriter = z.object({
  kind: z.enum(['customer', 'agent', 'human']),
  /** A first name, or `Handy` for the agent; null where no name is held. */
  name: z.string().nullable(),
});
export type ThreadWriter = z.infer<typeof ThreadWriter>;

/** A call as the desk's chat shows it: one element, whoever rang whom. */
export const ThreadCall = z.object({
  state: z.enum(['in_progress', 'missed', 'ended']),
  /** The customer's first name. */
  customer: z.string().nullable(),
  durationSeconds: z.number().int().min(0).nullable(),
  summary: z.string().nullable(),
  /** The transcript's turns with each speaker named; null when there is none or it names nobody. */
  lines: z.array(z.object({ speaker: z.string(), said: z.string() })).nullable(),
});
export type ThreadCall = z.infer<typeof ThreadCall>;

export const ConversationThreadView = ThreadView.extend({
  why: ThreadWhy.optional(),
  messages: z.array(
    z.object({
      id: z.string(),
      at: z.iso.datetime(),
      direction: z.enum(['inbound', 'outbound']),
      body: z.string(),
      writer: ThreadWriter,
      /** Set on a call, whose `body` is then its transcript. */
      call: ThreadCall.optional(),
      /**
       * The label of the URL button the message carried when it went as a template. The quote's
       * link rides only in that button, so the words alone would read as sent without it.
       */
      button: z.string().optional(),
    }),
  ),
});

export type ConversationThreadView = z.infer<typeof ConversationThreadView>;
export type ConversationMessage = ConversationThreadView['messages'][number];

/** Ben opened a call that has no summary. `queued` is false when one was already asked for this way. */
export const SummariseCallResult = z.object({ queued: z.boolean() });
export type SummariseCallResult = z.infer<typeof SummariseCallResult>;

/**
 * Ben marks the job's case scoped (PRD.md section 6, requirement 12): the second way past the gate.
 * `changed` is false when it was already marked.
 */
export const MarkScopedResult = z.object({
  caseFileId: z.uuid(),
  jobId: z.uuid(),
  changed: z.boolean(),
  at: z.iso.datetime(),
});
export type MarkScopedResult = z.infer<typeof MarkScopedResult>;

export const JobEventTimeline = z.object({
  events: z.array(
    z.object({
      id: z.uuid(),
      type: z.string(),
      actor: z.string(),
      subject: z.string(),
      subjectId: z.uuid(),
      at: z.iso.datetime(),
      payload: z.record(z.string(), z.unknown()),
      decision: z
        .object({ eligible: z.boolean(), reasons: z.array(z.string()), reviewSample: z.boolean() })
        .optional(),
    }),
  ),
});
export type JobEventTimeline = z.infer<typeof JobEventTimeline>;

export const OPS_THREAD_ROUTES = {
  deskJobEvents: {
    path: '/v1/desk/jobs/:jobId/events',
    anyOf: ['desk.view_all'],
    response: JobEventTimeline,
  },
  deskThread: {
    path: '/v1/desk/threads/:conversationId',
    anyOf: ['approvals.decide'],
    response: ConversationThreadView,
  },
  deskSummariseCall: {
    method: 'POST',
    path: '/v1/desk/threads/:conversationId/calls/:turnId/summary',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: SummariseCallResult,
  },
  /** The thread of the job's customer. */
  deskJobThread: {
    path: '/v1/desk/jobs/:jobId/thread',
    anyOf: ['approvals.decide'],
    response: ThreadView.extend({ scopedAt: z.iso.datetime().nullable().optional() }),
  },
  deskTakeThread: {
    path: '/v1/desk/threads/:conversationId/take',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: ThreadChangeResult,
  },
  deskReleaseThread: {
    path: '/v1/desk/threads/:conversationId/release',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: ThreadChangeResult,
  },
  /**
   * Lift a person's all-contact stop (ruling 131): every address it is on is named, with a closed
   * reason word, and `confirmed` is the second tap. Unnamed addresses are reported, nothing lifted.
   */
  deskLiftStop: {
    path: '/v1/desk/people/:partyId/stop/lift',
    method: 'POST',
    anyOf: ['contacts.lift_stop'],
    body: z.object({
      identifierIds: z.array(z.uuid()).min(1),
      reason: z.enum(STOP_LIFT_REASONS),
      confirmed: z.literal(true),
    }),
    response: z.discriminatedUnion('outcome', [
      z.object({ outcome: z.literal('lifted'), lifted: z.number().int().positive() }),
      z.object({ outcome: z.literal('not_fully_named'), unnamed: z.number().int().positive() }),
      z.object({ outcome: z.literal('no_stop') }),
    ]),
  },
  /**
   * Mark the job's case scoped. 404 when the job has no case, 409 `past_the_gate` once the case is
   * past scoping, 409 `needs_type_and_location` while the case lacks either.
   */
  deskMarkScoped: {
    path: '/v1/desk/jobs/:jobId/scoped',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: MarkScopedResult,
  },
  /**
   * The customer context the desk read on the job's case (the shadow version: nothing the customer
   * sees changes), with its evidence and Ben's mark. Null when the job has no case.
   */
  deskJobContext: {
    path: '/v1/desk/jobs/:jobId/context',
    anyOf: ['approvals.decide'],
    response: CustomerContextView.nullable(),
  },
  /**
   * Ben marks the case's current reading right or wrong; a wrong mark sets what it should have read.
   * 404 when the job has no case, 409 `reading_moved_on` when the reading he marked is no longer
   * the current one, 409 `no_reading` before there is one.
   */
  deskSetPicture: {
    path: '/v1/desk/jobs/:jobId/context/picture',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: SetPictureBody,
    response: CustomerContextView,
  },
  deskMarkContext: {
    path: '/v1/desk/jobs/:jobId/context/mark',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: MarkContextBody,
    response: CustomerContextView,
  },
} as const satisfies Record<string, ApiRoute>;
