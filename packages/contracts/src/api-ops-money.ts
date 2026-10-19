/**
 * Ben's money actions from the ops console: refunds with a recorded reason and payout reversals (WP9, PRD 23, 25, 26).
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';

export const OPS_MONEY_ROUTES = {
  /** Ben (or the founder) reverses a paid payout with a recorded reason. Posts through the ledger only. */
  deskReversePayout: {
    path: '/v1/desk/payouts/:payoutId/reverse',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: z.object({}),
    response: z.object({}),
  },
} as const satisfies Record<string, ApiRoute>;
