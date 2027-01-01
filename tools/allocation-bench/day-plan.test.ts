/**
 * Intent (the road-times step, STRATEGY.md booking engine step 6): on the road table the bench scores
 * each day on the handyman's Day exactly as the app returned it, and a day the Day showed only in part
 * is off plan, never planned. The Day here is the app's own, read from a database; no network.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { systemActor, type SuggestedDayView } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignLead, suggestedDay } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, milesNorth } from '@handy-os/orchestration/testing';
import { confirmBooking, holdSlot } from '@handy-os/scheduling';
import { captureDay, planFor } from './day-walk';

const BY = systemActor('bench-test');
/** Booked on Tuesday 6 October 2026 at 10:00 in the UK. */
const BOOKED_AT = new Date('2026-10-06T09:00:00Z');
const DAY = '2026-10-07';
/** The Day is read early on the day itself, as the bench reads it before the handyman sets off. */
const READ_AT = new Date('2026-10-07T06:00:00Z');
/** Midnight on the UK wall clock on that day: an hour before midnight UTC in October. */
const UK_MIDNIGHT = Date.parse('2026-10-06T23:00:00Z');

let t: TestDatabase;
let seeded: SeededBusinesses;
let day: SuggestedDayView;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  const partyId = await addTestHandyman(t.db, seeded.first, {
    skills: ['bench_day_plan'],
    base: milesNorth(1),
    radiusMiles: 15,
    now: BOOKED_AT,
  });
  for (const [location, slot, minutes] of [
    [milesNorth(0.2), 'am', 60],
    [milesNorth(4), 'am', 60],
    [milesNorth(2), 'pm', 120],
  ] as const) {
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      skills: ['bench_day_plan'],
      minutes,
      location,
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      await assignLead(scope, { jobId, contractorPartyId: partyId, by: BY }, BOOKED_AT);
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: partyId, day: DAY, slot, minutes, by: BY },
        BOOKED_AT,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, BOOKED_AT);
    });
  }
  day = await withBusiness(t.db, seeded.first, (scope) => suggestedDay(scope, partyId, READ_AT));
});
afterAll(() => t.close());

/** Each job's index in the month, numbered against the Day's order so that sorting by index reorders it. */
const indexOf = (jobId: string) => {
  const at = day.stops.findIndex((stop) => stop.jobId === jobId);
  return at < 0 ? undefined : day.stops.length - at;
};

it('keeps the Day the app returned stop for stop: its order, start times, minutes and drives', () => {
  // The Day must be one a reordering or a retiming would change: a second morning visit after a drive,
  // so not at the morning's opening, and an afternoon visit after the lunch gap, so not straight on.
  expect(day.day).toBe(DAY);
  expect(day.stops).toHaveLength(3);
  const [first, second, third] = day.stops.map((stop) => (Date.parse(stop.startAt) - UK_MIDNIGHT) / 60_000);
  expect(second).toBeGreaterThan(first! + day.stops[0]!.durationMinutes);
  expect(day.stops[1]!.driveMinutesBefore).toBeGreaterThan(0);
  expect(third).toBeGreaterThan(second! + day.stops[1]!.durationMinutes + day.stops[2]!.driveMinutesBefore);

  expect(captureDay(day, indexOf)).toEqual({
    day: DAY,
    stops: day.stops.map((stop, i) => ({
      jobIndex: day.stops.length - i,
      startMinute: (Date.parse(stop.startAt) - UK_MIDNIGHT) / 60_000,
      durationMinutes: stop.durationMinutes,
      driveMinutesBefore: stop.driveMinutesBefore,
    })),
  });
});

it('plans a day only when the Day showed exactly its visits, and leaves a part-shown day off plan', () => {
  const captured = captureDay(day, indexOf);
  const visits = [{ jobIndex: 1 }, { jobIndex: 2 }, { jobIndex: 3 }];
  expect(planFor(captured, visits)).toEqual(captured.stops);
  // The day ended with a visit the Day never showed.
  expect(planFor(captured, [...visits, { jobIndex: 4 }])).toBeNull();
  // The Day showed a stop the day did not keep.
  expect(planFor(captured, visits.slice(1))).toBeNull();
  // The Day held a stop that is none of the month's jobs, such as an open offer, where a visit should be.
  const withOther = captureDay(day, (jobId) => (jobId === day.stops[0]!.jobId ? undefined : indexOf(jobId)));
  expect(planFor(withOther, visits)).toBeNull();
  // The Day never showed this day.
  expect(planFor(undefined, visits)).toBeNull();
});
