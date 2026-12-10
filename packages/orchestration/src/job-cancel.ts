/**
 * The desk cancels a job before its work starts. The quote page's Handy Guarantee promises: "If we
 * ever have to cancel, you get a full refund of your deposit." One press does all of it:
 *
 *   `cancelJob` (one transaction)   every place the job holds in a diary is released, its claim on
 *                                   the Feed is closed, the handyman holding it is let go and his
 *                                   cancellation notice queued, the cards about placing it are
 *                                   cleared, and the job moves to `cancelled`. Everything the
 *                                   customer paid becomes a refund card: Ben's at any amount, since
 *                                   it gives back only what the ledger says was paid (the founder,
 *                                   10 Dec 2026).
 *   `tellCustomerOfCancel` (after)  the customer is texted, through the one gate; the payer is told
 *                                   what is being refunded, a tenant only that the visit is off.
 *
 * The refund itself is the desk's refund step, asked by the caller once this has committed: the
 * payment provider is asked, and only its confirmation is posted and closes the card. A refund it
 * does not confirm stays on Ben's list as that card.
 *
 * Only a job paid for or booked, and not yet started, can be cancelled here (`accepted` or
 * `scheduled`): once the handyman has set off, or the job is over, it is refused and nothing changes.
 */
import {
  exceptionKey,
  isUuid,
  JOB_CANCELLED_WORDS,
  partyActor,
  type Actor,
  type DiarySlot,
  type JobStage,
} from '@handy-os/contracts';
import { customerInputSequence, type GateDeps } from '@handy-os/comms';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  raiseMessageUnsent,
  raiseRefund,
  resolveException,
  transitionJobStage,
  type OpenException,
} from '@handy-os/desk';
import { formatPence } from '@handy-os/domain';
import { PermissionDeniedError, requireCapability, type Principal } from '@handy-os/identity';
import { cancelCheckout, loadOpenCheckout, paidAndNotRefunded } from '@handy-os/money';
import { lockDiary, releaseBooking, sendJobNotice, type BookingRow } from '@handy-os/scheduling';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { isJobOpen, lockJobRow, releaseLead } from './assignments';
import { liveClaimOf, setClaim } from './picks';

const { assignments, bookings, jobs, objectives } = schema;

/** The stages a job can be cancelled from: paid for or booked, and the work not started. */
const CANCELLABLE: readonly JobStage[] = ['accepted', 'scheduled'];

/** A cancel the job cannot take as it stands: started, already over, or cancelled before. */
export class JobCancelRefusedError extends Error {
  readonly reason = 'not_cancellable' as const;
  constructor(readonly jobId: string) {
    super(`job ${jobId} cannot be cancelled: its work has started or it is over`);
    this.name = 'JobCancelRefusedError';
  }
}

/** Who is told of a cancellation, and what about. */
export interface CancelNotice {
  jobId: string;
  /** The job's customer, who paid. */
  payerPartyId: string;
  /** A tenant's repair: the tenant, who is told the visit is off and nothing of money. */
  tenantPartyId: string | null;
  title: string;
  /** The booked place given up, when the job had one. */
  booked: { days: string[]; slot: DiarySlot } | null;
  /** What the customer had paid and is being given back. */
  refundPence: number;
}

export interface JobCancelled {
  notice: CancelNotice;
  /** The refund card for everything paid, for the caller to refund through; null with nothing paid. */
  refund: OpenException<'refund'> | null;
}

/** Whether a job can be cancelled now, read without a lock: what the job page offers. */
const cancellable = (job: { stage: JobStage; closedAt: Date | null }) =>
  isJobOpen(job) && CANCELLABLE.includes(job.stage);

/** The places a job holds in a diary: its booking, a day held for it, and any change of either. */
async function placesOf(scope: BusinessScope, jobId: string): Promise<BookingRow[]> {
  return scope.tx
    .select()
    .from(bookings)
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        eq(bookings.jobId, jobId),
        inArray(bookings.status, ['held', 'confirmed']),
      ),
    )
    .orderBy(asc(bookings.contractorPartyId));
}

/**
 * Cancel a job before its work starts. Refused with `JobCancelRefusedError` once the work has
 * started or the job is over, so a second press changes nothing and refunds nothing.
 */
export async function cancelJob(
  scope: BusinessScope,
  input: { jobId: string; by: Principal },
  now: Date,
): Promise<JobCancelled> {
  requireCapability(input.by, 'approvals.decide');
  if (input.by.businessId !== scope.businessId)
    throw new PermissionDeniedError(input.by.partyId, 'approvals.decide');
  const job = await lockJobRow(scope, input.jobId);
  if (!cancellable(job)) throw new JobCancelRefusedError(job.id);
  const by = partyActor(input.by.partyId);

  // Each diary the job is in is locked, in one order, and its places read again under the lock.
  for (const diary of new Set((await placesOf(scope, job.id)).map((place) => place.contractorPartyId)))
    await lockDiary(scope, diary);
  const places = await placesOf(scope, job.id);
  const standing = places.find((place) => place.status === 'confirmed' && !place.changeOfBookingId);
  for (const place of places) await releaseBooking(scope, place, 'job_cancelled', by, now);

  const claim = await liveClaimOf(scope, job.id);
  if (claim) await setClaim(scope, claim, { status: 'cancelled', closedAt: now }, by, now);
  const checkout = await loadOpenCheckout(scope, job.id);
  if (checkout) await cancelCheckout(scope, { checkoutId: checkout.id, by }, now);

  const leads = await scope.tx
    .select({ id: assignments.id, contractorPartyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, job.id),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  await releaseLead(scope, job.id, by, now, 'job_cancelled');
  for (const lead of leads)
    await enqueueJob(
      scope,
      {
        type: 'handyman.notify',
        payload: {
          jobId: job.id,
          contractorPartyId: lead.contractorPartyId,
          kind: 'job_cancelled',
          subjectId: lead.id,
        },
        dedupeKey: `handyman.job_cancelled:${lead.id}`,
      },
      now,
    );

  // Nobody needs to place a job that is not going ahead.
  for (const key of [exceptionKey.unassigned(job.id), exceptionKey.paidWithoutDate(job.id)])
    await resolveException(scope, { key, resolution: 'cleared', by, at: now });
  await transitionJobStage(scope, {
    jobId: job.id,
    to: 'cancelled',
    by,
    evidence: `desk_cancel:${job.id}`,
    at: now,
    columns: { closedAt: now },
  });

  const owed = await paidAndNotRefunded(scope, job.id);
  const refund = owed
    ? await raiseRefund(scope, {
        jobId: job.id,
        subjectId: `cancelled:${job.id}`,
        amountPence: owed,
        reason: 'cancelled',
        guarantee: true,
        by,
        at: now,
      })
    : null;

  const [about] = await scope.tx
    .select({
      customerPartyId: jobs.customerPartyId,
      tenantPartyId: jobs.tenantPartyId,
      title: objectives.title,
    })
    .from(jobs)
    .innerJoin(
      objectives,
      and(eq(objectives.businessId, jobs.businessId), eq(objectives.id, jobs.objectiveId)),
    )
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, job.id)));
  return {
    notice: {
      jobId: job.id,
      payerPartyId: about!.customerPartyId,
      tenantPartyId: about!.tenantPartyId,
      title: about!.title.trim(),
      booked: standing ? { days: standing.days, slot: standing.slot as DiarySlot } : null,
      refundPence: owed,
    },
    refund,
  };
}

/** What the job page offers: null when the job cannot be cancelled now. Reads only. */
export async function jobCancelState(
  scope: BusinessScope,
  jobId: string,
): Promise<{ refundPence: number } | null> {
  if (!isUuid(jobId)) return null;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || !cancellable(job)) return null;
  return { refundPence: await paidAndNotRefunded(scope, jobId) };
}

const DAY = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
/** "Wednesday 14 October". A booked day is a date, not a moment, so no zone moves it. */
const dayWords = (day: string) => DAY.format(new Date(`${day}T12:00:00Z`)).replace(',', '');

/**
 * The customer's message, in its fixed copy (`JOB_CANCELLED_WORDS`). The payer hears what is being
 * refunded, to the card it came from; a tenant, who is never shown a price, only that the visit is off.
 */
export function cancelWords(notice: CancelNotice, to: 'payer' | 'tenant'): string {
  const job = to === 'payer' ? 'your booking' : 'the visit';
  const slots = [notice.title ? `${job} for ${notice.title}` : job];
  if (notice.booked) slots.push(dayWords(notice.booked.days[0]!));
  const refund = to === 'payer' && notice.refundPence > 0;
  if (refund) slots.push(formatPence(notice.refundPence));
  const words =
    JOB_CANCELLED_WORDS[
      notice.booked ? (refund ? 'bookedRefund' : 'booked') : refund ? 'unbookedRefund' : 'unbooked'
    ];
  return words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!);
}

/**
 * Text the customer that the job is cancelled, once the cancel has committed: a send is the gate's
 * own transaction. A message the gate would not send is put on Ben's list, never dropped.
 */
export async function tellCustomerOfCancel(
  db: Database,
  context: BusinessContext,
  notice: CancelNotice,
  deps: GateDeps,
  by: Actor,
): Promise<void> {
  const tell = async (toPartyId: string, to: 'payer' | 'tenant') => {
    const idempotencyKey = `job.cancelled:${notice.jobId}:${to}`;
    const result = await sendJobNotice(
      db,
      context,
      {
        toPartyId,
        jobId: notice.jobId,
        preparedThrough: await withBusiness(db, context, (scope) => customerInputSequence(scope, toPartyId)),
        body: cancelWords(notice, to),
        idempotencyKey,
      },
      deps,
    );
    if (result.outcome === 'refused')
      await withBusiness(db, context, (scope) =>
        raiseMessageUnsent(scope, {
          jobId: notice.jobId,
          key: idempotencyKey,
          refusal: `job_cancelled_${result.reason}`,
          by,
          ...(deps.now ? { at: deps.now() } : {}),
        }),
      );
  };
  if (notice.tenantPartyId && notice.tenantPartyId !== notice.payerPartyId)
    await tell(notice.tenantPartyId, 'tenant');
  await tell(notice.payerPartyId, 'payer');
}
