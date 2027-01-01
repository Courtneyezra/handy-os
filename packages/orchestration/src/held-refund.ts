/**
 * A refund of one held payment (rule H14): money the checkout lane held unallocated on a job, which
 * paid for nothing, given back by a refund card Ben signs (`heldPaymentKey` on its context). Pressing
 * Refund asks the provider for that payment alone and posts it from what the job holds unallocated
 * (`refundThroughProvider` in the API); a card closed any other way gives the money back to Ben here.
 */
import type { Actor } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';
import { raiseUnallocatedPayment } from '@handy-os/desk';
import { accountBalance } from '@handy-os/money';

/**
 * A held payment's refund card closed any way but refunded: the payment it would have given back is
 * still held, so its money card comes back to Ben for what is still held of it. Called in the
 * transaction that closed the refund card, after the job's lock. Nothing comes back once that money
 * has gone.
 */
export async function returnHeldPayment(
  scope: BusinessScope,
  input: { jobId: string; paymentKey: string; amountPence: number; by: Actor },
  now: Date,
): Promise<void> {
  const held = await accountBalance(scope, 'unallocated_receipts', { jobId: input.jobId });
  const amountPence = Math.min(input.amountPence, held);
  if (amountPence <= 0) return;
  await raiseUnallocatedPayment(scope, {
    jobId: input.jobId,
    paymentKey: input.paymentKey,
    amountPence,
    by: input.by,
    at: now,
  });
}
