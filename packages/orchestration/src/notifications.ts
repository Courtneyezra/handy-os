/**
 * Telling people what the offer chain did. Orchestration never sends a message: a message leaves the
 * system only through the outbound gate in @handy-os/comms. apps/worker implements this port for an
 * offer. A job handed to the operator is Ben's queue (`raiseUnassigned`), not a message. The fake
 * in `@handy-os/orchestration/testing` is what the offer-chain tests stand on.
 *
 * A notice carries ids and state. Who the party is, how to reach them, in what words and at what
 * hour are the adapter's to decide. It is handed over at least once: a retry carries the same
 * `idempotencyKey`, so an adapter that sent it the first time does not send it again.
 */
import type { EscalationReason } from '@handy-os/contracts';
import { schema, withBusiness, type Database } from '@handy-os/db';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { isJobOpen } from './offers';
import { readOfferTimeoutMinutes } from './settings';

const { assignments, jobs, offers } = schema;

/** A job has been offered to a handyman, who has until `expiresAt` to answer. */
export interface OfferMadeNotice {
  businessId: string;
  offerId: string;
  jobId: string;
  contractorPartyId: string;
  expiresAt: Date;
  /** The business's offer timeout, in working minutes: what "please answer within" says. */
  answerWithinMinutes: number;
  idempotencyKey: string;
}

/** A job has nobody to do it and is the operator's to place. */
export interface JobUnassignedNotice {
  businessId: string;
  jobId: string;
  reason: EscalationReason;
  idempotencyKey: string;
}

export interface MatchingNotifier {
  offerMade(notice: OfferMadeNotice): Promise<void | 'sent' | 'held'>;
  jobUnassigned(notice: JobUnassignedNotice): Promise<void>;
}

/** `skipped`: by the time it came to be sent there was nothing left to say. */
export type Delivery = 'sent' | 'skipped' | 'held';

/**
 * Hand a handyman's offer to the notifier. Skipped when the offer has already been answered or has
 * run out: telling him then would offer him a job that has moved on.
 */
export async function deliverOfferNotice(
  db: Database,
  notifier: MatchingNotifier,
  job: { businessId: string; offerId: string },
  now: Date,
): Promise<Delivery> {
  const read = await withBusiness(db, job, async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(offers)
      .where(
        and(
          eq(offers.businessId, scope.businessId),
          eq(offers.id, job.offerId),
          isNull(offers.response),
          eq(offers.awaitingDays, false),
          gt(offers.expiresAt, now),
        ),
      );
    return row ? { offer: row, minutes: await readOfferTimeoutMinutes(scope) } : null;
  });
  if (!read) return 'skipped';
  const { offer } = read;
  const result = await notifier.offerMade({
    businessId: job.businessId,
    offerId: offer.id,
    jobId: offer.jobId,
    contractorPartyId: offer.contractorPartyId,
    expiresAt: offer.expiresAt,
    answerWithinMinutes: read.minutes,
    idempotencyKey: `offer.notify:${offer.id}`,
  });
  return result ?? 'sent';
}

/**
 * Tell the operator a job has nobody to do it. Skipped when somebody has taken it since, a handyman
 * is being asked again, or the job is over.
 */
export async function deliverEscalationNotice(
  db: Database,
  notifier: MatchingNotifier,
  job: { businessId: string; jobId: string; reason: EscalationReason; idempotencyKey: string },
): Promise<Delivery> {
  const placed = await withBusiness(db, job, async ({ tx, businessId }) => {
    const [row] = await tx
      .select({ stage: jobs.stage, closedAt: jobs.closedAt })
      .from(jobs)
      .where(and(eq(jobs.businessId, businessId), eq(jobs.id, job.jobId)));
    if (!row || !isJobOpen(row)) return true;
    const [lead] = await tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(
        and(
          eq(assignments.businessId, businessId),
          eq(assignments.jobId, job.jobId),
          eq(assignments.role, 'lead'),
          isNull(assignments.releasedAt),
        ),
      );
    if (lead) return true;
    const [open] = await tx
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.businessId, businessId), eq(offers.jobId, job.jobId), isNull(offers.response)));
    return open !== undefined;
  });
  if (placed) return 'skipped';
  await notifier.jobUnassigned({
    businessId: job.businessId,
    jobId: job.jobId,
    reason: job.reason,
    idempotencyKey: job.idempotencyKey,
  });
  return 'sent';
}
