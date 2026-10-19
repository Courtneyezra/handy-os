/**
 * Thread takeover and release from the ops console (WP9, PRD 11, non-negotiable 7).
 *
 * Ben takes any customer's thread in one tap and the agent is muted until he releases it. A thread
 * is found by its conversation, or by the job whose customer it is (an exception card knows the job).
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { CONVERSATION_CONTROLS } from './vocabulary';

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
});
export type ThreadView = z.infer<typeof ThreadView>;

/** The thread after a take or a release. `changed` is false when it was already so. */
export const ThreadChangeResult = ThreadView.extend({ changed: z.boolean() });
export type ThreadChangeResult = z.infer<typeof ThreadChangeResult>;

export const ConversationThreadView = ThreadView.extend({
  messages: z.array(
    z.object({
      id: z.string(),
      at: z.iso.datetime(),
      direction: z.enum(['inbound', 'outbound']),
      body: z.string(),
    }),
  ),
});

export const OPS_THREAD_ROUTES = {
  deskThread: {
    path: '/v1/desk/threads/:conversationId',
    anyOf: ['approvals.decide'],
    response: ConversationThreadView,
  },
  /** The thread of the job's customer. */
  deskJobThread: { path: '/v1/desk/jobs/:jobId/thread', anyOf: ['approvals.decide'], response: ThreadView },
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
} as const satisfies Record<string, ApiRoute>;
