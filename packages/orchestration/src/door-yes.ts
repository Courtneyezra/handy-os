/**
 * The ask at the door: the handyman taps I'm here on a visit inside the customer's 14-day
 * cancellation period and she has not asked us to start (Consumer Contracts Regulations 2013, reg 36).
 * The start is held, she is sent the Yes message once, and his app says to wait for her. If the yes
 * has not come after `EARLY_START_DOOR_WAIT_MINUTES`, Ben has a card to move the visit past the 14
 * days or cancel it (`jobCancel`, which refunds everything). The yes itself is written by
 * `recordEarlyStartRequest`, never here.
 *
 * Who is held: the same customers `needsEarlyStartYes` asks. A landlord's or manager's job, and a
 * tenant's repair a landlord pays for, are never held: the tenant opens the door and the payer books
 * as a business. A job with no paid checkout has no 14 days to count from and is not held.
 */
import {
  EARLY_START_DOOR_WAIT_MINUTES,
  earlyStartWaitWords,
  systemActor,
  type QueueJobPayload,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import type { GateDeps } from '@handy-os/comms';
import { quotePagePresentation, raiseEarlyStartUnanswered } from '@handy-os/desk';
import { needsEarlyStartYes } from '@handy-os/domain';
import { landlordOwnJobOf } from '@handy-os/identity';
import { landlordQuoteOf } from '@handy-os/quoting';
import { bookedVisit, loadJobBooking, sendEarlyStartDoorAsk, ukDay } from '@handy-os/scheduling';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { liveClaimOf, lockJob } from './picks';

const { checkouts, events, jobs } = schema;

const DOOR_ACTOR = systemActor('early_start_door');

/** The visit that needs a yes and has none: its booking and the job's customer. */
export interface YesNeeded {
  bookingId: string;
}

/**
 * Whether the job's visit needs the customer's early-start yes and has none, read as the job
 * stands. Null for a visit that needs none, has one on its booking or claim, or is not booked.
 */
export async function earlyStartYesNeeded(scope: BusinessScope, jobId: string): Promise<YesNeeded | null> {
  const booking = await loadJobBooking(scope, jobId);
  if (!booking || booking.status !== 'confirmed' || booking.earlyStartRequest) return null;
  if ((await liveClaimOf(scope, jobId))?.earlyStartRequest) return null;
  if ((await landlordQuoteOf(scope, jobId)) || (await landlordOwnJobOf(scope, jobId))) return null;

  const [paid] = await scope.tx
    .select({
      paidAt: checkouts.paidAt,
      arrival: checkouts.arrival,
      quoteVersionId: checkouts.quoteVersionId,
    })
    .from(checkouts)
    .where(
      and(
        eq(checkouts.businessId, scope.businessId),
        eq(checkouts.jobId, jobId),
        eq(checkouts.status, 'paid'),
      ),
    )
    .orderBy(desc(checkouts.paidAt))
    .limit(1);
  if (!paid?.paidAt) return null;

  const { fears } = await quotePagePresentation(scope, { jobId, versionIds: [paid.quoteVersionId] });
  const needed = needsEarlyStartYes({
    // A visit sold with no time picked (Priority, Let us pick) is asked whatever its day.
    way: paid.arrival?.kind === 'day' ? 'let_us_pick' : 'day',
    audience: fears,
    paidOn: ukDay(paid.paidAt),
    visitDay: booking.firstDay,
  });
  return needed ? { bookingId: booking.id } : null;
}

/**
 * The customer's first name while she has been asked at the door and has not said yes; null
 * otherwise. What the handyman's job sheet shows.
 */
export async function doorYesWait(
  scope: BusinessScope,
  jobId: string,
): Promise<{ customerFirstName: string } | null> {
  const needed = await earlyStartYesNeeded(scope, jobId);
  if (!needed) return null;
  const [asked] = await scope.tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.businessId, scope.businessId),
        eq(events.type, 'job.early_start_door_asked'),
        eq(events.subjectId, jobId),
        eq(events.idempotencyKey, doorAskedKey(needed.bookingId)),
      ),
    );
  if (!asked) return null;
  const visit = await bookedVisit(scope, needed.bookingId);
  return { customerFirstName: visit?.customerFirstName ?? '' };
}

const doorAskedKey = (bookingId: string) => `job.early_start_door_asked:${bookingId}`;

export interface HeldAtDoor {
  words: string;
  /** Sends the Yes message once; call it after the transaction that held the start has committed. */
  send: (db: Database, context: BusinessContext, deps: GateDeps) => Promise<void>;
}

/**
 * Hold the start: record that she is being asked, queue the wait that ends in Ben's card, and give
 * the words his app shows. Asked again for the same booking it records and queues nothing new. Call
 * inside the job's transaction, with the job locked.
 */
export async function holdStartForYes(
  scope: BusinessScope,
  input: { jobId: string; bookingId: string },
  now: Date,
): Promise<HeldAtDoor> {
  const visit = await bookedVisit(scope, input.bookingId);
  const queued = await enqueueJob(
    scope,
    {
      type: 'job.early_start_door_wait',
      payload: { jobId: input.jobId, bookingId: input.bookingId },
      dedupeKey: `job.early_start_door_wait:${input.bookingId}`,
      runAt: new Date(now.getTime() + EARLY_START_DOOR_WAIT_MINUTES * 60_000),
    },
    now,
  );
  if (queued.enqueued)
    await appendEvent(scope, {
      type: 'job.early_start_door_asked',
      actor: DOOR_ACTOR,
      subjectId: input.jobId,
      payload: { bookingId: input.bookingId },
      idempotencyKey: doorAskedKey(input.bookingId),
      occurredAt: now,
      jobId: input.jobId,
    });
  return {
    words: earlyStartWaitWords(visit?.customerFirstName ?? ''),
    send: async (db, context, deps) => {
      if (!visit) return;
      await sendEarlyStartDoorAsk(db, context, visit, `early_start_door:${input.bookingId}`, deps);
    },
  };
}

/**
 * The wait is over: if the handyman is still held at the door with no yes, Ben has the card. Nothing
 * is raised once she has said yes, he has started, or the visit moved or was cancelled.
 */
export async function runDoorWait(
  db: Database,
  context: BusinessContext,
  work: QueueJobPayload<'job.early_start_door_wait'>,
  now: Date,
): Promise<'raised' | 'nothing_to_raise'> {
  return withBusiness(db, context, async (scope) => {
    await lockJob(scope, work.jobId);
    const [job] = await scope.tx
      .select({ stage: jobs.stage, step: jobs.progressStep })
      .from(jobs)
      .where(and(eq(jobs.businessId, scope.businessId), eq(jobs.id, work.jobId), isNull(jobs.closedAt)));
    if (!job || job.stage !== 'in_progress' || job.step !== 'on_my_way') return 'nothing_to_raise';
    const needed = await earlyStartYesNeeded(scope, work.jobId);
    if (needed?.bookingId !== work.bookingId) return 'nothing_to_raise';
    await raiseEarlyStartUnanswered(scope, {
      jobId: work.jobId,
      bookingId: work.bookingId,
      by: DOOR_ACTOR,
      at: now,
    });
    return 'raised';
  });
}
