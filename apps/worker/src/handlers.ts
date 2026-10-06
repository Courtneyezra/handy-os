/**
 * What the worker runs for each kind of queued work: the whole vocabulary, so a job type with no
 * handler does not compile.
 */
import { withBusiness, type Database } from '@handy-os/db';
import { expireCheckout, loadCheckout, type PaymentProvider } from '@handy-os/money';
import { offerChainWork, type MatchingNotifier, type OfferChainOptions } from '@handy-os/orchestration';
import type { QueueHandlers } from './queue';

export interface HandlerDependencies {
  db: Database;
  /** What tells people. The outbound gate's adapter, when there is one; a fake in tests. */
  notifier: MatchingNotifier;
  /** The payment provider whose payments a closed checkout withdraws. The fake, until a live one is built. */
  payments: PaymentProvider;
  /** How the offer chain chooses the next handyman, when it is not the plain matcher. */
  offerChain?: OfferChainOptions;
}

export function queueHandlers({ db, notifier, payments, offerChain }: HandlerDependencies): QueueHandlers {
  const offers = offerChainWork(db, notifier, offerChain);
  return {
    'offer.notify': (work, now) => offers['offer.notify'](work, now),
    'offer.expire': (work, now) => offers['offer.expire'](work, now),
    'escalation.notify': (work) => offers['escalation.notify'](work),
    'checkout.expire': (work, now) =>
      withBusiness(db, { businessId: work.businessId }, (scope) =>
        expireCheckout(scope, work.payload.checkoutId, now),
      ),
    // Outside any transaction: the provider is asked after the close has committed.
    'checkout.cancel_payment': async (work) => {
      const checkout = await withBusiness(db, { businessId: work.businessId }, (scope) =>
        loadCheckout(scope, work.payload.checkoutId),
      );
      if (!checkout?.providerReference || checkout.provider !== payments.name) return false;
      if (checkout.status === 'open' || checkout.status === 'paid') return false;
      await payments.cancelPayment(checkout.providerReference);
      return true;
    },
  };
}
