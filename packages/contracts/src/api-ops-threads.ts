/**
 * Thread takeover and release from the ops console (WP9, PRD 11, non-negotiable 7).
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';

export const OPS_THREAD_ROUTES = {
  deskThread: {
    path: '/v1/desk/threads/:conversationId',
    anyOf: ['approvals.decide'],
    response: z.object({}),
  },
  deskTakeThread: {
    path: '/v1/desk/threads/:conversationId/take',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: z.object({}),
  },
  deskReleaseThread: {
    path: '/v1/desk/threads/:conversationId/release',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: z.object({}),
  },
} as const satisfies Record<string, ApiRoute>;
