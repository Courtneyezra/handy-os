/**
 * The day-before reminder, on the queue. The clock is the queue row: a `booking.reminder_run` job
 * named for the visit day it covers, due the evening before. It queues one `booking.reminder` for
 * each booking confirmed for that day and puts the following day's run on the clock.
 *
 * A later extra-work visit is a visit like any other here, reminded under its job's booking.
 * Each reminder reads its booking again as it sends, so one cancelled, moved or waiting to be moved
 * meanwhile gets none. The words say "tomorrow", so nothing goes on any other day.
 */
import { ENDED_JOB_STAGES, sendInSlots, slotKey, type GateDeps } from '@handy-os/comms';
import { BOOKING_REMINDER_TEMPLATE, queueMaxAttempts, type JobStage } from '@handy-os/contracts';
import {
  enqueueJob,
  schema,
  withBusiness,
  type BusinessContext,
  type BusinessScope,
  type Database,
} from '@handy-os/db';
import { and, eq, isNull, notInArray, sql } from 'drizzle-orm';
import { bookedVisit, sendJobNotice, sendVisitNotice, visitArrivalWords } from './notices';
import { addDays, ukDateWords, ukDay, ukInstant } from './uk-time';

const { bookings, extraWork, jobs } = schema;

/** The UK wall-clock time reminders go, the day before the visit. */
export const BOOKING_REMINDER_UK_TIME = '18:00';

/** How many keyed tries one booking's reminder for one day can take: one for each try of its job. */
export const BOOKING_REMINDER_SLOTS = queueMaxAttempts('booking.reminder');

/**
 * Work reported done needs no reminder, whether or not it has been checked yet. Read when asked:
 * comms and scheduling import each other, so its list is not there yet while this module loads.
 */
const noVisitStages = (): JobStage[] => [...ENDED_JOB_STAGES, 'verifying'];

const dayBefore = (day: string, now: Date) => ukDay(now) === addDays(day, -1);

/** The bookings that still expect a visit on `day`, or the one named if it is among them. */
async function expectingVisit(scope: BusinessScope, day: string, bookingId?: string) {
  return scope.tx
    .select({ bookingId: bookings.id })
    .from(bookings)
    .innerJoin(jobs, and(eq(jobs.businessId, bookings.businessId), eq(jobs.id, bookings.jobId)))
    .where(
      and(
        eq(bookings.businessId, scope.businessId),
        ...(bookingId ? [eq(bookings.id, bookingId)] : []),
        eq(bookings.status, 'confirmed'),
        isNull(bookings.moveKind),
        sql`(${day}::date = any(${bookings.days}) or exists (
          select 1 from ${extraWork}
          where ${extraWork.businessId} = ${bookings.businessId} and ${extraWork.jobId} = ${bookings.jobId}
            and ${day}::date = any(${extraWork.visitDays})))`,
        isNull(jobs.closedAt),
        notInArray(jobs.stage, noVisitStages()),
      ),
    );
}

async function enqueueReminderRun(scope: BusinessScope, day: string, now: Date) {
  return enqueueJob(
    scope,
    {
      type: 'booking.reminder_run',
      payload: { day },
      dedupeKey: `booking.reminder_run:${day}`,
      runAt: ukInstant(addDays(day, -1), BOOKING_REMINDER_UK_TIME),
    },
    now,
  );
}

/**
 * Put tomorrow's reminders on the clock, as the worker does when it starts. Started after the time
 * they are due, they go at once; a run already queued or done is left as it is.
 */
export async function scheduleBookingReminders(
  db: Database,
  business: BusinessContext,
  now: Date,
): Promise<{ day: string; enqueued: boolean }> {
  return withBusiness(db, business, async (scope) => {
    const day = addDays(ukDay(now), 1);
    const { enqueued } = await enqueueReminderRun(scope, day, now);
    return { day, enqueued };
  });
}

export type ReminderRunOutcome =
  { outcome: 'queued'; reminders: number; next: string } | { outcome: 'too_late'; next: string };

/**
 * The run for one visit day. A run that comes round after its evening reminds nobody and moves on to
 * the first day still ahead.
 */
export async function runBookingReminders(
  db: Database,
  business: BusinessContext,
  day: string,
  now: Date,
): Promise<ReminderRunOutcome> {
  return withBusiness(db, business, async (scope) => {
    const following = addDays(day, 1);
    const tomorrow = addDays(ukDay(now), 1);
    const next = following > tomorrow ? following : tomorrow;
    await enqueueReminderRun(scope, next, now);
    if (!dayBefore(day, now)) return { outcome: 'too_late', next };
    const due = await expectingVisit(scope, day);
    for (const { bookingId } of due)
      await enqueueJob(
        scope,
        {
          type: 'booking.reminder',
          payload: { bookingId, day },
          dedupeKey: `booking.reminder:${bookingId}:${day}`,
        },
        now,
      );
    return { outcome: 'queued', reminders: due.length, next };
  });
}

/**
 * One booking's reminder for one day, sent once however often it is asked for. `retry` means it has
 * not gone and should be tried again later; `exhausted` that every keyed try failed.
 */
export async function sendBookingReminder(
  db: Database,
  context: BusinessContext,
  reminder: { bookingId: string; day: string },
  deps: GateDeps,
): Promise<'sent' | 'not_sendable' | 'refused' | 'retry' | 'exhausted'> {
  const now = (deps.now ?? (() => new Date()))();
  if (!dayBefore(reminder.day, now)) return 'not_sendable';
  const visit = await withBusiness(db, context, async (scope) =>
    (await expectingVisit(scope, reminder.day, reminder.bookingId)).length
      ? bookedVisit(scope, reminder.bookingId, reminder.day)
      : null,
  );
  if (!visit) return 'not_sendable';
  return sendInSlots(
    BOOKING_REMINDER_SLOTS,
    (slot) => {
      const key = slotKey(`booking.reminder:${reminder.bookingId}:${reminder.day}`, slot);
      // The approved reminder promises a message when he sets off, which a return for extra work does not send.
      if (visit.extraWork)
        return sendJobNotice(
          db,
          context,
          {
            toPartyId: visit.customerPartyId,
            preparedThrough: visit.preparedThrough,
            jobId: visit.jobId,
            body: `${visit.handymanName} will be back tomorrow, ${ukDateWords(visit.day)}, ${visitArrivalWords(visit)}, to do the extra work you accepted.`,
            idempotencyKey: key,
          },
          deps,
        );
      return sendVisitNotice(db, context, visit, BOOKING_REMINDER_TEMPLATE, key, deps);
    },
    { everyTry: true },
  );
}
