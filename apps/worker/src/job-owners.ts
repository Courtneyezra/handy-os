/**
 * Keeps every live job's owner on the event record (@handy-os/desk `recordJobOwner`). One sweep walks
 * the business's live jobs, each in a transaction of its own so one refused write leaves the rest.
 */
import { liveJobIds, recordJobOwner } from '@handy-os/desk';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';

export const JOB_OWNER_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/** Answers how many jobs got a new owner. A job that failed is told to `onError` and met again next sweep. */
export async function sweepJobOwners(
  db: Database,
  context: BusinessContext,
  options: { now?: Date; onError: (error: unknown) => void },
): Promise<number> {
  const ids = await withBusiness(db, context, (scope) => liveJobIds(scope));
  let changed = 0;
  for (const jobId of ids) {
    try {
      const owner = await withBusiness(db, context, (scope) => recordJobOwner(scope, jobId, options.now));
      if (owner) changed += 1;
    } catch (error) {
      options.onError(error);
    }
  }
  return changed;
}
