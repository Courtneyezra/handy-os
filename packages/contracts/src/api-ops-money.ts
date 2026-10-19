/**
 * Ben's money actions from the ops console (WP9; PRD section 6 requirements 23, 25 and 26;
 * non-negotiable 8). Refunds are asked for and closed through `raiseJobRefund` and
 * `resolveException`, each with a reason from `REFUND_REASONS`. A paid payout is reversed here.
 *
 * Spread into `API_ROUTES` (./api). This file imports only types from ./api, never values, so the
 * two do not import each other at run time.
 */
import { z } from 'zod';
import type { ApiRoute } from './api';
import { PAYOUT_REVERSAL_REASONS } from './exceptions';

export const PayoutReversalRequest = z.object({ reason: z.enum(PAYOUT_REVERSAL_REASONS) });
export type PayoutReversalRequest = z.infer<typeof PayoutReversalRequest>;

/** `reversed` false: it was already reversed, and nothing was posted again. */
export const PayoutReversalResult = z.object({
  payoutId: z.uuid(),
  reversed: z.boolean(),
  netPence: z.number().int().nonnegative(),
});
export type PayoutReversalResult = z.infer<typeof PayoutReversalResult>;

export const OPS_MONEY_ROUTES = {
  /**
   * A person reverses a paid payout with a recorded reason. It posts the mirror of the payout's
   * entries through the ledger and asks no bank for anything; 422 `not_paid` for a payout that is
   * not paid. An open anomaly card about the payout closes as `reversed`.
   */
  deskReversePayout: {
    path: '/v1/desk/payouts/:payoutId/reverse',
    method: 'POST',
    anyOf: ['approvals.decide'],
    body: PayoutReversalRequest,
    response: PayoutReversalResult,
  },
} as const satisfies Record<string, ApiRoute>;
