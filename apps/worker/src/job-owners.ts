/**
 * Keeps every live job's owner on the event record (@handy-os/desk `recordJobOwner`). One sweep walks
 * the business's live jobs, each in a transaction of its own so one refused write leaves the rest.
 */
import { liveJobIds, recordJobOwner } from '@handy-os/desk';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import { syncCommitments, type CommitmentSyncResult } from '@handy-os/orchestration';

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

/**
 * Brings the commitments in line with Ben's queue after the owners are recorded: a card opens one
 * held by its job's owner, a changed owner takes its commitments over, a resolved card closes its own.
 * One transaction, so the commitments never show half a sweep.
 */
export async function sweepCommitments(
  db: Database,
  context: BusinessContext,
  options: { now?: Date },
): Promise<CommitmentSyncResult> {
  return withBusiness(db, context, (scope) => syncCommitments(scope, options.now ?? new Date()));
}

/**
 * The worker's one sweep: the owners are recorded first, so a card's commitment is opened held by the
 * owner just recorded, never by the card kind's default. `production.ts` runs this and nothing else.
 */
export async function sweepOwnersThenCommitments(
  db: Database,
  context: BusinessContext,
  options: { now?: Date; onError: (error: unknown) => void },
): Promise<CommitmentSyncResult> {
  await sweepJobOwners(db, context, options);
  return sweepCommitments(db, context, { now: options.now });
}
