/**
 * The desk moves a booked job. One rule, two ways:
 *
 *   another handyman, the same day   `moveJobToAnotherHandyman` (here): the handyman who holds it
 *                                    is released with his pay for it, and the job goes back up on the
 *                                    Feed, urgent, on its booked day (`putBackOnFeed`); whoever
 *                                    claims it is given the booking as it stands. Ben is alerted.
 *   another day                      `askCustomerForAnotherDay` (here): the customer must agree, so
 *                                    they are sent the link to their quote page's date picker. The
 *                                    move is only recorded as asked for; the booking changes when
 *                                    they choose (`confirmDateChange`), and not before.
 *
 * Either way the price and the deposit carry over: nothing here or in what it calls writes a price,
 * an invoice or a payment, and a move the business asked for has no fee.
 *
 * `moveBookedJob` is the one action a screen calls; `jobBookingState` is what a screen reads to
 * offer it. Proved by job-move.test.ts.
 */
import {
  isUuid,
  partyActor,
  type Actor,
  type BookingMoveKind,
  type BookingMoveReason,
  type MoveJobRefusal,
} from '@handy-os/contracts';
import { appendEvent, schema, type BusinessScope } from '@handy-os/db';
import { PermissionDeniedError, requireCapability, type Principal } from '@handy-os/identity';
import { loadPaidCheckout } from '@handy-os/money';
import { createQuoteLink, loadQuoteForJob, lockJobQuoteLinks } from '@handy-os/quoting';
import {
  bookingStart,
  loadJobBooking,
  lockDiary,
  lockedBooking,
  openMoveOf,
  requestBookingMove,
  ukDay,
  type BookingMove,
  type BookingRow,
} from '@handy-os/scheduling';
import { and, count, eq, isNull } from 'drizzle-orm';
import { isJobOpen, JobNotBookedError, lockJobRow, releaseLead } from './assignments';
import { JobNotFoundError } from './matcher';
import { putBackOnFeed } from './picks';

const { assignments, events, jobs } = schema;

/** A move the desk asked for that cannot be made as things stand, with the reason the screen shows. */
export class JobMoveRefusedError extends Error {
  constructor(
    readonly jobId: string,
    readonly reason: MoveJobRefusal,
  ) {
    super(`job ${jobId} cannot be moved: ${reason.replaceAll('_', ' ')}`);
    this.name = 'JobMoveRefusedError';
  }
}

/** The customer is to be sent the link to choose another day: who they are, and the link's token. */
export interface DayMoveAsked {
  jobId: string;
  bookingId: string;
  customerPartyId: string;
  /** The quote link the date picker is on. */
  token: string;
  requestedAt: Date;
  /** Which asking this is for the booking, from 1: a later ask sends the link again. */
  round: number;
}

async function liveLeadOf(scope: BusinessScope, jobId: string): Promise<string | null> {
  const [lead] = await scope.tx
    .select({ contractorPartyId: assignments.contractorPartyId })
    .from(assignments)
    .where(
      and(
        eq(assignments.businessId, scope.businessId),
        eq(assignments.jobId, jobId),
        eq(assignments.role, 'lead'),
        isNull(assignments.releasedAt),
      ),
    );
  return lead?.contractorPartyId ?? null;
}

/**
 * Ask the customer to choose another day for a booked job. Only the asking is recorded: the booking,
 * its handyman, its price and its deposit stand until the customer picks a day on their quote page,
 * and while the move is open that picker charges no fee. Asked again, the link is simply sent again.
 *
 * Refused for a job with no confirmed booking still ahead of it (`not_booked`), one whose handyman
 * is being changed (`offer_open`: the days would be read from a diary that is no longer its own),
 * and one not paid for through its checkout (`not_paid_online`: its quote page has no date picker).
 */
export async function askCustomerForAnotherDay(
  scope: BusinessScope,
  input: { jobId: string; reason: BookingMoveReason; by: Principal },
  now: Date = new Date(),
): Promise<DayMoveAsked> {
  requireCapability(input.by, 'approvals.decide');
  if (input.by.businessId !== scope.businessId)
    throw new PermissionDeniedError(input.by.partyId, 'approvals.decide');
  return dayMoveFor(
    scope,
    { jobId: input.jobId, reason: input.reason, by: partyActor(input.by.partyId) },
    now,
  );
}

/**
 * The system asks the customer to choose another day itself: a booked date its handyman's diary has
 * shut (ruling 252, the founder's decision of 18 Nov 2026). The same rule as the desk's ask, and the same refusals; a day
 * move this actor already has open is not asked again, so a retried send sends the same link.
 */
export async function askForAnotherDayAutomatically(
  scope: BusinessScope,
  input: { jobId: string; reason: BookingMoveReason; by: Actor },
  now: Date = new Date(),
): Promise<DayMoveAsked> {
  return dayMoveFor(scope, { ...input, reuseOpen: true }, now);
}

async function dayMoveFor(
  scope: BusinessScope,
  input: { jobId: string; reason: BookingMoveReason; by: Actor; reuseOpen?: boolean },
  now: Date,
): Promise<DayMoveAsked> {
  if (!isUuid(input.jobId)) throw new JobNotFoundError(input.jobId);
  // The repair record and links come before the job row, the order the gate and checkout take them.
  await lockJobQuoteLinks(scope, input.jobId);
  const [job] = await scope.tx
    .select({
      id: jobs.id,
      stage: jobs.stage,
      closedAt: jobs.closedAt,
      customerPartyId: jobs.customerPartyId,
    })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, input.jobId)))
    .for('no key update');
  if (!job) throw new JobNotFoundError(input.jobId);
  if (!isJobOpen(job) || job.stage !== 'scheduled') throw new JobMoveRefusedError(job.id, 'not_booked');
  const standing = await loadJobBooking(scope, job.id);
  if (!standing || standing.status !== 'confirmed') throw new JobMoveRefusedError(job.id, 'not_booked');
  await lockDiary(scope, standing.contractorPartyId);
  const booking = await lockedBooking(scope, standing.id);
  // Lateness is known on the day, so it may ask after the booked hour; not once a first day is worked.
  const lateToday = input.reason === 'running_late' && booking.firstDay === ukDay(now);
  if (booking.status !== 'confirmed' || (!lateToday && (await bookingStart(scope, booking)) <= now))
    throw new JobMoveRefusedError(job.id, 'not_booked');
  // The picker reads the days of the handyman who holds the booking: he must still hold the job.
  if (booking.moveKind === 'handyman' || (await liveLeadOf(scope, job.id)) !== booking.contractorPartyId)
    throw new JobMoveRefusedError(job.id, 'offer_open');
  if (!(await loadPaidCheckout(scope, job.id))) throw new JobMoveRefusedError(job.id, 'not_paid_online');
  const quote = await loadQuoteForJob(scope, job.id);
  if (!quote) throw new JobMoveRefusedError(job.id, 'not_paid_online');

  const by = input.by;
  const open = openMoveOf(booking);
  const move =
    input.reuseOpen && open?.kind === 'day' && open.requestedBy === by
      ? { requestedAt: open.requestedAt, round: await movesAsked(scope, booking.id) }
      : await requestBookingMove(scope, { booking, kind: 'day', reason: input.reason, by }, now);
  const link = await createQuoteLink(scope, { quoteId: quote.quoteId, by });
  // The customer has no link to choose a day on while it is held for review or is a successor's.
  if (!link.payerToken) throw new JobMoveRefusedError(job.id, 'link_held');
  return {
    jobId: job.id,
    bookingId: booking.id,
    customerPartyId: job.customerPartyId,
    token: link.payerToken,
    requestedAt: move.requestedAt,
    round: move.round,
  };
}

/** How many times a move has been asked for on the booking: the open one's round. */
async function movesAsked(scope: BusinessScope, bookingId: string): Promise<number> {
  const [row] = await scope.tx
    .select({ n: count() })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.subjectId, bookingId),
        eq(events.type, 'booking.move_requested'),
      ),
    );
  return row?.n ?? 0;
}

/** The job's claim open on the Feed, if it has one. */
async function openClaimOf(scope: BusinessScope, jobId: string): Promise<{ id: string } | null> {
  const [open] = await scope.tx
    .select({ id: schema.jobClaims.id })
    .from(schema.jobClaims)
    .where(
      and(
        eq(schema.jobClaims.businessId, scope.businessId),
        eq(schema.jobClaims.jobId, jobId),
        eq(schema.jobClaims.status, 'open'),
      ),
    );
  return open ?? null;
}

export type JobMoveStep = { to: 'handyman'; claimId: string | null } | { to: 'day'; asked: DayMoveAsked };

/**
 * The desk moves a booked job to another handyman, the same day. The handyman who holds it is
 * released at once, and his pay for the job with him: no penalty, whether the business moved it or
 * he gave notice. The job goes back up on the Feed, urgent, on its booked day, and whoever claims it
 * is given the booking as it stands: the same day, the same price and the same deposit.
 */
export async function moveJobToAnotherHandyman(
  scope: BusinessScope,
  input: { jobId: string; reason: BookingMoveReason; by: Principal },
  now: Date = new Date(),
): Promise<{ claimId: string | null }> {
  requireCapability(input.by, 'approvals.decide');
  if (input.by.businessId !== scope.businessId)
    throw new PermissionDeniedError(input.by.partyId, 'approvals.decide');
  const job = await lockJobRow(scope, input.jobId);
  if (!isJobOpen(job) || job.stage !== 'scheduled') throw new JobNotBookedError(job.id);
  // Already back up on the Feed for another handyman to claim: not moved again until one does.
  if (await openClaimOf(scope, job.id)) throw new JobMoveRefusedError(job.id, 'offer_open');
  const standing = await loadJobBooking(scope, job.id);
  if (!standing || standing.status !== 'confirmed') throw new JobNotBookedError(job.id);
  await lockDiary(scope, standing.contractorPartyId);
  const booking = await lockedBooking(scope, standing.id);
  if (booking.status !== 'confirmed' || (await bookingStart(scope, booking)) <= now)
    throw new JobNotBookedError(job.id);
  const by = partyActor(input.by.partyId);
  if (!booking.moveKind)
    await requestBookingMove(scope, { booking, kind: 'handyman', reason: input.reason, by }, now);
  for (const assignmentId of await releaseLead(scope, job.id, by, now, 'moved'))
    await appendEvent(scope, {
      type: 'assignment.pay_released',
      actor: by,
      subjectId: assignmentId,
      payload: { jobId: job.id, reason: input.reason, penaltyPence: 0 },
      idempotencyKey: `assignment.pay_released:${assignmentId}`,
      occurredAt: now,
      jobId: job.id,
      partyId: booking.contractorPartyId,
    });
  const posted = await putBackOnFeed(scope, { jobId: job.id, by }, now);
  return { claimId: posted?.claimId ?? null };
}

/**
 * Move a booked job: the one action behind "Move this job", wherever it is shown. To another
 * handyman it answers with the claim it went back up as; to another day, with the link to send the
 * customer (the caller sends it once this transaction has committed: a send is the gate's own
 * transaction).
 */
export async function moveBookedJob(
  scope: BusinessScope,
  input: { jobId: string; to: BookingMoveKind; reason: BookingMoveReason; by: Principal },
  now: Date = new Date(),
): Promise<JobMoveStep> {
  if (input.to === 'day') return { to: 'day', asked: await askCustomerForAnotherDay(scope, input, now) };
  try {
    return { to: 'handyman', ...(await moveJobToAnotherHandyman(scope, input, now)) };
  } catch (error) {
    if (error instanceof JobNotBookedError) throw new JobMoveRefusedError(input.jobId, 'not_booked');
    throw error;
  }
}

/** A job's booked place as the desk sees it: the days, whether it may be moved, and any move open on it. */
export interface JobBookingState {
  bookingId: string;
  contractorPartyId: string;
  days: string[];
  slot: BookingRow['slot'];
  /** Booked, not yet started, the job still scheduled and in front of nobody. */
  movable: boolean;
  /** The customer can be sent the picker: paid through its checkout, and its handyman still holds it. */
  dayMovable: boolean;
  move: BookingMove | null;
}

/** What "Move this job" needs to know about a job. Null when it has no confirmed booking. Reads only. */
export async function jobBookingState(
  scope: BusinessScope,
  jobId: string,
  now: Date = new Date(),
): Promise<JobBookingState | null> {
  if (!isUuid(jobId)) return null;
  const booking = await loadJobBooking(scope, jobId);
  if (!booking || booking.status !== 'confirmed') return null;
  const [job] = await scope.tx
    .select({ stage: jobs.stage, closedAt: jobs.closedAt })
    .from(jobs)
    .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, jobId)));
  // A job back up on the Feed for another handyman to claim is not moved again until he does.
  const open = await openClaimOf(scope, jobId);
  const ahead =
    !!job && isJobOpen(job) && job.stage === 'scheduled' && (await bookingStart(scope, booking)) > now;
  const held = (await liveLeadOf(scope, jobId)) === booking.contractorPartyId;
  return {
    bookingId: booking.id,
    contractorPartyId: booking.contractorPartyId,
    days: booking.days,
    slot: booking.slot,
    movable: ahead && !open,
    dayMovable: ahead && held && booking.moveKind !== 'handyman' && !!(await loadPaidCheckout(scope, jobId)),
    move: openMoveOf(booking),
  };
}
