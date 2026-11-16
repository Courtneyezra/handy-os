/**
 * The offer chain's side of the queue: what apps/worker runs when an offer's notice or clock comes
 * up, and when a job goes to the operator. Each opens its own `withBusiness` transaction for the
 * business the queue job belongs to, and each is safe to run twice.
 */
import type { QueueJobPayload } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  deliverEscalationNotice,
  deliverOfferNotice,
  type Delivery,
  type MatchingNotifier,
} from './notifications';
import {
  expireOffer,
  heldOffersOf,
  lapseOfferHold,
  releaseHeldOffer,
  retryOfferChain,
  type ChainStep,
  type OfferChainOptions,
} from './offers';

/** A queue job as the worker hands it over. */
export interface QueuedWork<
  T extends
    | 'offer.notify'
    | 'offer.expire'
    | 'offer.retry'
    | 'offer.hold_lapse'
    | 'offer.days_saved'
    | 'escalation.notify',
> {
  /** The queue's own id for this piece of work: the same on every attempt. */
  id: string;
  businessId: string;
  payload: QueueJobPayload<T>;
}

export interface OfferChainWork {
  'offer.notify'(work: QueuedWork<'offer.notify'>, now: Date): Promise<Delivery>;
  'offer.expire'(
    work: QueuedWork<'offer.expire'>,
    now: Date,
  ): Promise<{ expired: boolean; next: ChainStep | null }>;
  'offer.retry'(work: QueuedWork<'offer.retry'>, now: Date): Promise<ChainStep>;
  'offer.hold_lapse'(
    work: QueuedWork<'offer.hold_lapse'>,
    now: Date,
  ): Promise<{ lapsed: boolean; next: ChainStep | null }>;
  /** What became of each job that was held for his days, in the order they were held. */
  'offer.days_saved'(work: QueuedWork<'offer.days_saved'>, now: Date): Promise<ChainStep[]>;
  'escalation.notify'(work: QueuedWork<'escalation.notify'>): Promise<Delivery>;
}

/** The offer chain's queue work, over a database and whatever tells people. */
export function offerChainWork(
  db: Database,
  notifier: MatchingNotifier,
  options: OfferChainOptions = {},
): OfferChainWork {
  return {
    'offer.notify': (work, now) =>
      deliverOfferNotice(db, notifier, { businessId: work.businessId, offerId: work.payload.offerId }, now),
    'offer.expire': (work, now) =>
      withBusiness(db, work, (scope) => expireOffer(scope, { offerId: work.payload.offerId }, now, options)),
    'offer.retry': (work, now) =>
      withBusiness(db, work, (scope) => retryOfferChain(scope, work.payload, now, options)),
    'offer.hold_lapse': (work, now) =>
      withBusiness(db, work, (scope) =>
        lapseOfferHold(scope, { offerId: work.payload.offerId }, now, options),
      ),
    // One transaction a job, so each takes its own job's lock and one that fails holds up no other.
    'offer.days_saved': async (work, now) => {
      const held = await withBusiness(db, work, (scope) =>
        heldOffersOf(scope, work.payload.contractorPartyId),
      );
      const steps: ChainStep[] = [];
      for (const offerId of held)
        steps.push(
          await withBusiness(db, work, (scope) => releaseHeldOffer(scope, { offerId }, now, options)),
        );
      return steps;
    },
    'escalation.notify': (work) =>
      deliverEscalationNotice(db, notifier, {
        businessId: work.businessId,
        jobId: work.payload.jobId,
        reason: work.payload.reason,
        idempotencyKey: `escalation.notify:${work.id}`,
      }),
  };
}
