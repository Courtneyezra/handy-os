/**
 * The ops console's read-only views: metrics, the eval view and the config viewers (WP9, PRD 28).
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';

export const OPS_INSIGHT_ROUTES = {
  opsMetrics: { path: '/v1/ops/metrics', anyOf: ['desk.view_all'], response: z.object({}) },
  opsEvals: { path: '/v1/ops/evals', anyOf: ['desk.view_all'], response: z.object({}) },
  opsConfig: { path: '/v1/ops/config', anyOf: ['desk.view_all'], response: z.object({}) },
} as const satisfies Record<string, ApiRoute>;
