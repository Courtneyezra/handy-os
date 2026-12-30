/**
 * The day timeline (HAO-1822, part 3): one handyman's day walked in order, minute by minute. Grown
 * from `day-plan.ts`, it reads what the plan does not: the drive from the stop before (a merchant
 * stop included), the arrival window a customer was told, and the real time each visit ends.
 *
 * A visit that is paid or whose arrival window was told never moves: `walkDay` reports a breach
 * when the walk would push it, and `insertOrdered` refuses a place that does. The order of the
 * stops already on the day is kept; a new job is tried at every position and the half it is pinned
 * to is the only part of the day it may use. Pure: no IO, no clock.
 */
import {
  placeInHalf,
  placeWork,
  type DayShape,
  type DayStop,
  type DriveTable,
  type WorkPeriod,
} from './day-plan';

export interface TimelineStop {
  id: string;
  /** A merchant stop collects materials: it is driven to like a job, takes no half and earns no pay. */
  kind: 'job' | 'merchant';
  durationMinutes: number;
  payPence: number;
  /** The part of the day a booking holds the job to; nothing else is put there. */
  half?: 'am' | 'pm' | 'day' | null;
  bookedStartMinute?: number;
  withinHalf?: 'am' | 'pm';
  /** The arrival window the customer was told, in minutes from midnight; the arrival stays inside it. */
  told?: { from: number; to: number } | null;
  /** Paid: the visit keeps the start it has. */
  paid?: boolean;
}

export type TimelineBreach =
  | { stopId: string; reason: 'drive_unknown' }
  | { stopId: string; reason: 'drive_too_long'; minutes: number }
  | { stopId: string; reason: 'no_room' }
  | { stopId: string; reason: 'outside_told_window'; arriveMinute: number }
  | { stopId: string; reason: 'paid_visit_moved'; arriveMinute: number; wasMinute: number };

export interface TimelineVisit {
  id: string;
  kind: TimelineStop['kind'];
  /** When he arrives and starts, minutes from midnight, UK wall time. */
  arriveMinute: number;
  /** The real time the work ends; lunch is not worked through. */
  finishMinute: number;
  driveMinutesBefore: number;
}

export interface DayTimeline {
  visits: TimelineVisit[];
  breaches: TimelineBreach[];
  totalDriveMinutes: number;
  /** The end of the last visit; null for an empty day. */
  finishMinute: number | null;
  legal: boolean;
}

const asStop = (stop: TimelineStop): DayStop => ({
  id: stop.id,
  district: null,
  durationMinutes: stop.durationMinutes,
  payPence: stop.payPence,
  kept: true,
  half: stop.half ?? null,
  bookedStartMinute: stop.bookedStartMinute,
  withinHalf: stop.withinHalf,
});

function periodsOf(shape: DayShape): WorkPeriod[] {
  return [shape.am, shape.pm].filter((period): period is WorkPeriod => period !== null);
}

/**
 * The day in the order given. A paid visit's start is the one it would have alone on the day, so a
 * later drive that would push it is a breach, never a quiet move.
 */
export function walkDay(
  order: readonly TimelineStop[],
  drive: DriveTable,
  maxDriveMinutes: number,
  shape: DayShape,
): DayTimeline {
  const visits: TimelineVisit[] = [];
  const breaches: TimelineBreach[] = [];
  const booked = new Set(order.map((stop) => stop.half).filter(Boolean));
  let cursor = 0;
  let previous: string | null = null;
  let totalDrive = 0;
  for (const stop of order) {
    let driveMinutes = 0;
    if (previous) {
      const minutes = drive.minutes(previous, stop.id);
      if (minutes === null) breaches.push({ stopId: stop.id, reason: 'drive_unknown' });
      else if (minutes > maxDriveMinutes) breaches.push({ stopId: stop.id, reason: 'drive_too_long', minutes });
      driveMinutes = minutes ?? 0;
    }
    const ready = previous ? cursor + driveMinutes : 0;
    const earliest = stop.told ? Math.max(ready, stop.told.from) : ready;
    const slot =
      stop.kind === 'merchant'
        ? placeWork(earliest, stop.durationMinutes, periodsOf(shape))
        : placeInHalf(earliest, asStop(stop), booked, shape);
    if (!slot) {
      breaches.push({ stopId: stop.id, reason: 'no_room' });
      continue;
    }
    if (stop.told && slot.start > stop.told.to)
      breaches.push({ stopId: stop.id, reason: 'outside_told_window', arriveMinute: slot.start });
    // A paid visit with no told window keeps the start it has alone on the day. One with a told window
    // is held to the window the customer was told, which `outside_told_window` already checks: the
    // diary's own start (09:00) is not the commitment when the window opens later.
    if (stop.paid && !stop.told) {
      const alone = placeInHalf(0, asStop(stop), booked, shape);
      if (alone && slot.start !== alone.start)
        breaches.push({
          stopId: stop.id,
          reason: 'paid_visit_moved',
          arriveMinute: slot.start,
          wasMinute: alone.start,
        });
    }
    visits.push({
      id: stop.id,
      kind: stop.kind,
      arriveMinute: slot.start,
      finishMinute: slot.end,
      driveMinutesBefore: previous ? driveMinutes : 0,
    });
    totalDrive += previous ? driveMinutes : 0;
    cursor = slot.end;
    previous = stop.id;
  }
  return {
    visits,
    breaches,
    totalDriveMinutes: totalDrive,
    finishMinute: visits.length ? visits[visits.length - 1]!.finishMinute : null,
    legal: breaches.length === 0,
  };
}

export interface OrderedInsertion {
  /** Where in the day's order the job goes: 0 is first. */
  position: number;
  timeline: DayTimeline;
  /** The drive the job adds to the day. */
  addedDriveMinutes: number;
}

/**
 * Put a job into a day that already holds `existing`, keeping their order. Every position is
 * tried; a position that breaks the drive limit, leaves a visit with no room, takes a told visit
 * out of its window or moves a paid one is refused. Of the places left the least added drive wins,
 * then the earliest real finish, then the earlier position, so the answer never depends on the
 * order the callers read in. Null when no position holds the job.
 */
export function insertOrdered(
  existing: readonly TimelineStop[],
  candidate: TimelineStop,
  drive: DriveTable,
  maxDriveMinutes: number,
  shape: DayShape,
): OrderedInsertion | null {
  const before = walkDay(existing, drive, maxDriveMinutes, shape);
  // A day already breaking a rule cannot take more work on top of it.
  if (!before.legal) return null;
  let best: OrderedInsertion | null = null;
  for (let position = 0; position <= existing.length; position++) {
    const order = [...existing.slice(0, position), candidate, ...existing.slice(position)];
    const timeline = walkDay(order, drive, maxDriveMinutes, shape);
    if (!timeline.legal) continue;
    const added = Math.max(0, timeline.totalDriveMinutes - before.totalDriveMinutes);
    const better =
      !best ||
      added < best.addedDriveMinutes ||
      (added === best.addedDriveMinutes &&
        (timeline.finishMinute ?? 0) < (best.timeline.finishMinute ?? 0));
    if (better) best = { position, timeline, addedDriveMinutes: added };
  }
  return best;
}
