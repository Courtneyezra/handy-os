/**
 * Ben cancels a job before its work starts. The rule is `cancelJob`'s (@handy-os/orchestration); this
 * file says no when he may not, asks the payment provider for the refund once the cancel has been
 * recorded, makes the first try at texting the customer, and turns the result into what the screen
 * is told. The customer's message was queued with the cancel, so one this try does not send still goes.
 *
 * The refund goes through the desk's own refund step (`refundThroughProvider`), so it is posted and
 * its card closed only once the provider confirms it. One the provider refuses, or has not confirmed,
 * leaves the cancel standing and the card on Ben's list: the customer is still told, and so is the
 * handyman, whose notice was queued with the cancel.
 */
import type { CancelJobRefund, CancelJobResult } from '@handy-os/contracts';
import { partyActor } from '@handy-os/contracts';
import { withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import type { GateDeps } from '@handy-os/comms';
import { PermissionDeniedError, type Principal } from '@handy-os/identity';
import type { PaymentProvider } from '@handy-os/money';
import {
  cancelJob,
  JobCancelRefusedError,
  JobNotFoundError,
  tellCustomerOfCancel,
} from '@handy-os/orchestration';
import { DeskActionError, refundThroughProvider } from './exceptions';

/** A refusal the route turns into a status. Anything else is a fault. */
export class JobCancelError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 503,
    readonly code:
      'not_cancellable' | 'forbidden' | 'not_found' | 'notices_not_configured' | 'payments_not_configured',
  ) {
    super(code);
    this.name = 'JobCancelError';
  }
}

export async function cancelDeskJob(
  db: Database,
  principal: Principal,
  jobId: string,
  now: Date,
  deps: {
    notices: GateDeps | null;
    payments: PaymentProvider | null;
    /** Written in the cancel's own transaction, so it stands only if the cancel does, before the provider is asked. */
    alsoRecord?: (scope: BusinessScope) => Promise<void>;
  },
): Promise<CancelJobResult> {
  // Nothing is cancelled that could not be refunded or told.
  if (!deps.notices) throw new JobCancelError(503, 'notices_not_configured');
  if (!deps.payments) throw new JobCancelError(503, 'payments_not_configured');
  let cancelled;
  try {
    cancelled = await withBusiness(db, principal, async (scope) => {
      const made = await cancelJob(scope, { jobId, by: principal }, now);
      await deps.alsoRecord?.(scope);
      return made;
    });
  } catch (error) {
    if (error instanceof JobCancelRefusedError) throw new JobCancelError(409, 'not_cancellable');
    if (error instanceof JobNotFoundError) throw new JobCancelError(404, 'not_found');
    if (error instanceof PermissionDeniedError) throw new JobCancelError(403, 'forbidden');
    throw error;
  }

  let refund: CancelJobRefund = cancelled.notice.refundedBefore ? 'already_refunded' : 'nothing_paid';
  let refundPence = 0;
  let fault: unknown = null;
  if (cancelled.refund) {
    try {
      const done = await refundThroughProvider(
        db,
        principal,
        cancelled.refund,
        jobId,
        cancelled.refund.context.amountPence,
        { now, payments: deps.payments, reason: 'cancelled' },
      );
      // Only a refund the provider confirmed closes the card; anything else leaves it on the list. One
      // that found nothing left to give back, an earlier refund having settled meanwhile, gave nothing.
      refundPence = done.refundedPence;
      refund = done.outcome !== 'resolved' ? 'on_your_list' : refundPence ? 'refunded' : 'already_refunded';
    } catch (error) {
      // The card stays open with the provider's reason: Ben refunds it from his list.
      refund = 'on_your_list';
      if (!(error instanceof DeskActionError)) fault = error;
    }
  }
  await tellCustomerOfCancel(
    db,
    principal,
    cancelled.notice,
    { ...deps.notices, now: () => now },
    partyActor(principal.partyId),
  );
  if (fault) throw fault;
  return { jobId, refund, refundPence };
}
