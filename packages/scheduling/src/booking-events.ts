/**
 * The one door for the four booking events that can change whether a handyman stands alone on a day:
 * confirmed, moved, handyman changed and released. Each is appended here, and the lone-pay recheck of its
 * job is queued in the same transaction, so a booking change can never leave the floor unchecked. The lint
 * refuses these events anywhere else (`eslint.config.mjs`). Proved by `booking-events.test.ts`.
 */
import type { EventType, NewEvent } from '@handy-os/contracts';
import { appendEvent, enqueueJob, type BusinessScope } from '@handy-os/db';
import { readLoneVisitSettings } from '@handy-os/quoting';

export const BOOKING_EVENTS_THAT_MOVE_A_DAY = [
  'booking.confirmed',
  'booking.moved',
  'booking.handyman_changed',
  'booking.released',
] as const satisfies readonly EventType[];
export type BookingDayEventType = (typeof BOOKING_EVENTS_THAT_MOVE_A_DAY)[number];

/**
 * Append a booking event and, while `routing.lone_visit_charge` is on, queue the job's recheck. The queue key
 * is the event's own idempotency key: one recheck for each event, never one for a job that a later event
 * would find already done.
 */
export async function appendBookingEvent<T extends BookingDayEventType>(
  scope: BusinessScope,
  event: NewEvent<T> & { jobId: string },
): Promise<void> {
  await appendEvent(scope, event);
  if (!(await readLoneVisitSettings(scope)).charge) return;
  await enqueueJob(
    scope,
    {
      type: 'lone_pay.recheck',
      payload: { jobId: event.jobId },
      dedupeKey: `lone_pay.recheck:${event.idempotencyKey}`,
    },
    event.occurredAt,
  );
}
