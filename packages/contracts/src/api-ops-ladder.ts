/**
 * The autonomy ladder and Ben's after-the-fact review (WP9, PRD 27, EVALS.md section 8).
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';

export const OPS_LADDER_ROUTES = {
  opsLadder: { path: '/v1/ops/ladder', anyOf: ['desk.view_all'], response: z.object({}) },
  opsLadderChange: {
    path: '/v1/ops/ladder/change',
    method: 'POST',
    anyOf: ['business.manage'],
    body: z.object({}),
    response: z.object({}),
  },
  opsReview: { path: '/v1/ops/review', anyOf: ['approvals.decide'], response: z.object({}) },
  opsReviewCase: { path: '/v1/ops/review/:caseFileId', anyOf: ['approvals.decide'], response: z.object({}) },
  opsReviewDecision: {
    path: '/v1/ops/review/decisions/:eventId',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: z.object({}),
  },
} as const satisfies Record<string, ApiRoute>;
