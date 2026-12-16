/**
 * The one-off agreed-pay backfill on the queue. The worker puts it on the queue when it starts, never
 * a migration: a deploy's old worker, which does not know the job type, must not meet it. The dedupe
 * key is permanent, so every later start adds nothing.
 */
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';

export const AGREED_PAY_BACKFILL_DEDUPE = 'agreed_pay.backfill';

export async function scheduleAgreedPayBackfill(db: Database, business: { businessId: string }, now: Date) {
  return withBusiness(db, business, (scope) =>
    enqueueJob(
      scope,
      { type: 'agreed_pay.backfill', payload: {}, dedupeKey: AGREED_PAY_BACKFILL_DEDUPE },
      now,
    ),
  );
}
