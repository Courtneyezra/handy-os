/**
 * What the worker runs for each kind of queued work: the whole vocabulary, so a job type with no
 * handler does not compile.
 */
import type { Database } from '@handy-os/db';
import { offerChainWork, type MatchingNotifier, type OfferChainOptions } from '@handy-os/orchestration';
import type { QueueHandlers } from './queue';

export interface HandlerDependencies {
  db: Database;
  /** What tells people. The outbound gate's adapter, when there is one; a fake in tests. */
  notifier: MatchingNotifier;
  /** How the offer chain chooses the next handyman, when it is not the plain matcher. */
  offerChain?: OfferChainOptions;
}

export function queueHandlers({ db, notifier, offerChain }: HandlerDependencies): QueueHandlers {
  const offers = offerChainWork(db, notifier, offerChain);
  return {
    'offer.notify': (work, now) => offers['offer.notify'](work, now),
    'offer.expire': (work, now) => offers['offer.expire'](work, now),
    'escalation.notify': (work) => offers['escalation.notify'](work),
  };
}
