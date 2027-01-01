/**
 * A refund the provider did not confirm when it was asked stays held under its effect key, and its card
 * stays on Ben's list (the founder's, past the refund limit). `confirmHeldRefund` is the provider's later
 * word on it, from its signed webhook: it reads what the provider holds under the same key, never asking
 * it to give money back, and records that answer once. It posts nothing; the caller posts a confirmed
 * refund through `refundCustomer`, whose key makes a replay post nothing twice.
 *
 * There is no approval record of its own: the refund card (the founder's past the limit, Ben's for the
 * Handy Guarantee) already is the approval.
 */
import type { Actor } from '@handy-os/contracts';
import type { BusinessContext, Database } from '@handy-os/db';
import { refundOnce } from './effects';
import type { PaymentProvider, ProviderRefund, RefundRequest } from './provider';

export type HeldRefund =
  | { outcome: 'confirmed' | 'failed'; refund: ProviderRefund }
  /** Not settled: the provider's pending answer, or none while nothing it holds can be named. */
  | { outcome: 'held'; refund: ProviderRefund | null };

export async function confirmHeldRefund(
  db: Database,
  business: BusinessContext,
  payments: Pick<PaymentProvider, 'name' | 'refundPayment' | 'findRefund'>,
  request: RefundRequest,
  at: Date,
  by?: Actor,
): Promise<HeldRefund> {
  // The webhook may land while the press that asked is still waiting on the same create.
  const refund = await refundOnce(db, business, payments, request, at, by, {
    askAfterInFlight: true,
    readOnly: true,
  });
  if (!refund || refund.status === 'pending') return { outcome: 'held', refund };
  return { outcome: refund.status === 'succeeded' ? 'confirmed' : 'failed', refund };
}
