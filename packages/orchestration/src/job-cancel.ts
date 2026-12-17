/**
 * The desk cancels a job before its work starts. The quote page's Handy Guarantee promises: "If we
 * ever have to cancel, you get a full refund of your deposit." One press does all of it:
 *
 *   `cancelJob` (one transaction)   every place the job holds in a diary is released, its claim on
 *                                   the Feed is closed, the handyman holding it is let go and his
 *                                   cancellation notice queued, the cards about placing it are
 *                                   cleared, a night make-safe visit it is the job of is called off,
 *                                   and the job moves to `cancelled`. What the customer paid and has
 *                                   not had back becomes a refund card: Ben's at any amount, since it
 *                                   gives back only what the ledger says was paid (the founder,
 *                                   10 Dec 2026). The customer's message is queued with it.
 *   `tellCustomerOfCancel` (after)  the customer is texted, through the one gate; the payer is told
 *                                   what is being refunded, a tenant only that the visit is off. The
 *                                   queued message (`job.cancelled_notice`) sends whatever this did
 *                                   not, under the same keys, so each is told once.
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
  queueMaxAttempts,
  systemActor,
  type Actor,
  type DiarySlot,
  type JobStage,
  type QueueJobPayload,
} from '@handy-os/contracts';
import {
  customerInputSequence,
  sendInSlots,
  slotKey,
  SMS_SLOT_MAX,
  type GateDeps,
  type SendResult,
} from '@handy-os/comms';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import {
  clearAddressCards,
  raiseMessageUnsent,
  raiseRefund,
  refundedOnJob,
  resolveException,
  transitionJobStage,
  type OpenException,
} from '@handy-os/desk';
import { formatPence } from '@handy-os/domain';
import { PermissionDeniedError, requireCapability, type Principal } from '@handy-os/identity';
import { accountBalance, cancelCheckout, loadOpenCheckout, paidAndNotRefunded } from '@handy-os/money';
import { lockDiary, releaseBooking, sendJobNotice, type BookingRow } from '@handy-os/scheduling';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { isJobOpen, lockJobRow, releaseLead } from './assignments';
import { endNightVisitByCancel } from './night-make-safe';
import { liveClaimOf, setClaim } from './picks';
import { withdrawSupplierOrders } from './supplier-orders';

const { assignments, bookings, exceptions, jobs, objectives } = schema;

/** The cards about a booked day that cannot stand or is being moved: none stands once the job is off. */
const PLACEMENT_CARDS = [
  'date_clash',
  'booking_change',
  'late_no_day',
  'no_bookable_dates',
  'early_start_unanswered',
] as const;

/** How long after the cancel its queued message falls due: after the desk's own first try. */
export const JOB_CANCELLED_RETRY_DELAY_MS = 2 * 60_000;

/** The keyed tries each cancel message can take: the desk's own, then one for each try of its queued send. */
const JOB_CANCELLED_SLOTS = 1 + queueMaxAttempts('job.cancelled_notice');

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

/** What a cancellation gave up and gives back, as it stood when it was made: the queued message's payload. */
export type CancelFacts = QueueJobPayload<'job.cancelled_notice'>;

/** Who is told of a cancellation, and what about. */
export interface CancelNotice extends CancelFacts {
  /** The job's customer, who paid. */
  payerPartyId: string;
  /** A tenant's repair: the tenant, who is told the visit is off and nothing of money. */
  tenantPartyId: string | null;
  title: string;
}

export interface JobCancelled {
  notice: CancelNotice;
  /** The refund card for what is left of what was paid, for the caller to refund through; null with nothing left. */
  refund: OpenException<'refund'> | null;
}

/** Whether a job can be cancelled now, read without a lock: what the job page offers. */
const cancellable = (job: { stage: JobStage; closedAt: Date | null }, heldAtDoor: boolean) =>
  isJobOpen(job) && (CANCELLABLE.includes(job.stage) || (heldAtDoor && job.stage === 'in_progress'));

/**
 * Whether the handyman has set off but is held at the door for the customer's early-start yes, which
 * Ben's `early_start_unanswered` card is open for: no work has started, so the job can still be
 * cancelled and refunded in full although its stage moved when he set off.
 */
async function heldAtDoor(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [card] = await scope.tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .innerJoin(jobs, and(eq(jobs.businessId, exceptions.businessId), eq(jobs.id, exceptions.jobId)))
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, jobId),
        isNull(exceptions.resolvedAt),
        eq(exceptions.kind, 'held'),
        eq(exceptions.reason, 'early_start_unanswered'),
        eq(jobs.progressStep, 'on_my_way'),
      ),
    );
  return !!card;
}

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
  if (!cancellable(job, await heldAtDoor(scope, job.id))) throw new JobCancelRefusedError(job.id);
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

  // The parts listed for it are no longer to be collected.
  await withdrawSupplierOrders(scope, { jobId: job.id, reason: 'job_cancelled', by }, now);

  // A night make-safe visit already accepted is off: nobody is told he is coming, and the repair is booked.
  await endNightVisitByCancel(scope, { visitJobId: job.id, by }, now);

  // Nobody needs to place, or move, a job that is not going ahead.
  const placing = await scope.tx
    .select({ key: exceptions.publicKey })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, job.id),
        isNull(exceptions.resolvedAt),
        eq(exceptions.kind, 'held'),
        inArray(exceptions.reason, [...PLACEMENT_CARDS]),
      ),
    );
  for (const key of [
    exceptionKey.unassigned(job.id),
    exceptionKey.paidWithoutDate(job.id),
    ...placing.map((card) => card.key),
  ])
    await resolveException(scope, { key, resolution: 'cleared', by, at: now });
  await clearAddressCards(scope, { jobId: job.id, by, at: now });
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
  // Earlier refunds gave it all back, money held unallocated included: nobody need place that money.
  if (!owed) await closeUnallocatedRefunded(scope, { jobId: job.id, by }, now);

  const facts: CancelFacts = {
    jobId: job.id,
    refundPence: owed,
    refundedBefore: (await refundedOnJob(scope, job.id)) > 0,
    booked: standing ? { days: standing.days, slot: standing.slot as DiarySlot } : null,
  };
  await enqueueJob(
    scope,
    {
      type: 'job.cancelled_notice',
      payload: facts,
      dedupeKey: `job.cancelled_notice:${job.id}`,
      runAt: new Date(now.getTime() + JOB_CANCELLED_RETRY_DELAY_MS),
    },
    now,
  );
  return { notice: await cancelNoticeOf(scope, facts), refund };
}

/** Who hears of a cancellation and what the job is called, read from the job. */
async function cancelNoticeOf(scope: BusinessScope, facts: CancelFacts): Promise<CancelNotice> {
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
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, facts.jobId)));
  return {
    ...facts,
    payerPartyId: about!.customerPartyId,
    tenantPartyId: about!.tenantPartyId,
    title: about!.title.trim(),
  };
}

/**
 * Refunds on this cancelled job have given back what it held unallocated: the Handy Guarantee's, once
 * the provider confirms it, or earlier ones that left it nothing to give. That money needs nobody to
 * place it any more, so once the job holds none, the cards asking for that close as refunded. A card
 * that also asks for the quote's scope to be checked stays for that check, and while any of the money
 * is still held every card stays.
 */
export async function closeUnallocatedRefunded(
  scope: BusinessScope,
  input: { jobId: string; by: Actor },
  now: Date,
): Promise<void> {
  if ((await accountBalance(scope, 'unallocated_receipts', { jobId: input.jobId })) > 0) return;
  const cards = await scope.tx
    .select({ key: exceptions.publicKey, context: exceptions.context })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.businessId, scope.businessId),
        eq(exceptions.jobId, input.jobId),
        isNull(exceptions.resolvedAt),
        eq(exceptions.kind, 'unallocated_payment'),
      ),
    );
  for (const card of cards)
    if (!(card.context as { needsScopeReview?: boolean }).needsScopeReview)
      await resolveException(scope, { key: card.key, resolution: 'refunded', by: input.by, at: now });
}

/** What the job page offers: null when the job cannot be cancelled now. Reads only. */
export async function jobCancelState(
  scope: BusinessScope,
  jobId: string,
): Promise<{ refundPence: number; refundedPence: number } | null> {
  if (!isUuid(jobId)) return null;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  if (!job || !cancellable(job, await heldAtDoor(scope, jobId))) return null;
  return {
    refundPence: await paidAndNotRefunded(scope, jobId),
    refundedPence: await refundedOnJob(scope, jobId),
  };
}

/**
 * The provider tells of a payment on a cancelled job: true, so the caller books nothing for it; false
 * for any other job. It is one the cancel's refund already covers, told again: the quote page takes no
 * payment once a job is accepted, and money for a checkout that no longer stood, or for a job already
 * paid for, is held unallocated before this is asked, and goes on Ben's list as that.
 */
export async function cancelledJob(scope: BusinessScope, jobId: string): Promise<boolean> {
  const [job] = await scope.tx
    .select({ stage: jobs.stage })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  return job?.stage === 'cancelled';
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
 * refunded, to the card it came from: everything paid, or the rest of it after earlier refunds. A
 * tenant, who is never shown a price, hears only that the visit is off.
 */
export function cancelWords(notice: CancelNotice, to: 'payer' | 'tenant'): string {
  const job = to === 'payer' ? 'your booking' : 'the visit';
  const named = notice.title ? `${job} for ${notice.title}` : job;
  // A job named at more length than a slot allows, or over more than one line, goes unnamed: the
  // words would match no approved copy, and the gate would refuse them.
  const slots = [named.length <= SMS_SLOT_MAX && !named.includes('\n') ? named : job];
  if (notice.booked) slots.push(dayWords(notice.booked.days[0]!));
  const refund = to === 'payer' && notice.refundPence > 0;
  if (refund) slots.push(formatPence(notice.refundPence));
  const rest = notice.refundedBefore ? 'Rest' : '';
  const words =
    JOB_CANCELLED_WORDS[
      notice.booked
        ? refund
          ? (`bookedRefund${rest}` as const)
          : 'booked'
        : refund
          ? (`unbookedRefund${rest}` as const)
          : 'unbooked'
    ];
  return words.replace(/\{\{(\d+)\}\}/g, (_, slot: string) => slots[Number(slot) - 1]!);
}

/**
 * Text the customer that the job is cancelled, once the cancel has committed: a send is the gate's
 * own transaction. Each message has one key, kept by the desk's first try (one slot) and the queued
 * send's tries after it (`retellCustomerOfCancel`), so it goes once. A message the gate refuses is put
 * on Ben's list, never dropped. `retry` means one has not gone yet.
 */
export async function tellCustomerOfCancel(
  db: Database,
  context: BusinessContext,
  notice: CancelNotice,
  deps: GateDeps,
  by: Actor,
  slots = 1,
): Promise<'sent' | 'refused' | 'retry' | 'exhausted'> {
  const tell = async (toPartyId: string, to: 'payer' | 'tenant') => {
    const key = `job.cancelled:${notice.jobId}:${to}`;
    let last: SendResult | null = null;
    const outcome = await sendInSlots(slots, async (slot) => {
      last = await sendJobNotice(
        db,
        context,
        {
          toPartyId,
          jobId: notice.jobId,
          preparedThrough: await withBusiness(db, context, (scope) =>
            customerInputSequence(scope, toPartyId),
          ),
          body: cancelWords(notice, to),
          idempotencyKey: slotKey(key, slot),
        },
        deps,
      );
      return last;
    });
    const refused = last as SendResult | null;
    if (outcome === 'refused' && refused?.outcome === 'refused')
      await withBusiness(db, context, async (scope) => {
        // A refusal already on the record went on the list when it happened, unless the list never got
        // it, the try having stopped between the two: then it goes on now. One Ben has dealt with since
        // is not raised again.
        if ('duplicate' in refused && refused.duplicate) {
          const [card] = await scope.tx
            .select({ id: exceptions.id })
            .from(exceptions)
            .where(
              and(
                eq(exceptions.businessId, scope.businessId),
                eq(exceptions.publicKey, exceptionKey.messageUnsent(key)),
              ),
            )
            .limit(1);
          if (card) return;
        }
        await raiseMessageUnsent(scope, {
          jobId: notice.jobId,
          key,
          refusal: `job_cancelled_${refused.reason}`,
          by,
          ...(deps.now ? { at: deps.now() } : {}),
        });
      });
    return outcome;
  };
  const outcomes = [];
  if (notice.tenantPartyId && notice.tenantPartyId !== notice.payerPartyId)
    outcomes.push(await tell(notice.tenantPartyId, 'tenant'));
  outcomes.push(await tell(notice.payerPartyId, 'payer'));
  for (const unsent of ['retry', 'exhausted'] as const) if (outcomes.includes(unsent)) return unsent;
  return outcomes.includes('sent') ? 'sent' : 'refused';
}

/** The queued send of a cancellation's messages (`job.cancelled_notice`): whatever the desk's own try did not send. */
export async function retellCustomerOfCancel(
  db: Database,
  context: BusinessContext,
  facts: CancelFacts,
  deps: GateDeps,
): Promise<'sent' | 'refused' | 'retry' | 'exhausted'> {
  const notice = await withBusiness(db, context, (scope) => cancelNoticeOf(scope, facts));
  return tellCustomerOfCancel(db, context, notice, deps, systemActor('notification'), JOB_CANCELLED_SLOTS);
}
