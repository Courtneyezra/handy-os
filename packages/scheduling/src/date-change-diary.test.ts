/**
 * A booked visit keeps the start it was given (R5): an afternoon booked on an 08:00 to 17:00 day
 * starts at 13:00, and marking that day off afterwards (which leaves the day no hours) does not
 * move it back to the standard 14:00, for the late-change fee or for whether it can still be moved.
 */
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignRole } from '@handy-os/identity';
import { setStandingDay, setTypedDay } from './availability';
import { confirmBooking, holdSlot, loadJobBooking } from './bookings';
import {
  backfillBookingStarts,
  bookingStart,
  BookingNotConfirmedError,
  confirmDateChange,
  dateChangePicker,
  holdDateChange,
} from './index';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Friday 23 October 2026, 09:00 in the UK (BST). The visit is Monday 26th, after the clocks go back. */
const NOW = new Date('2026-10-23T08:00:00Z');
const MON = '2026-10-26';
const TEST = systemActor('test');
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

/** A handyman whose weekdays run 08:00 to 17:00, and a scheduled job of his. */
async function eightToFive(legacy = false, day = MON): Promise<{ partyId: string; jobId: string }> {
  return inFirst(async (scope) => {
    const partyId = randomUUID();
    await scope.tx.insert(schema.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName: 'Test Handyman',
      createdFrom: 'staff',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: TEST,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `test:party.created:${partyId}`,
    });
    await assignRole(scope, { partyId, role: 'contractor', by: TEST });
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '08:00', endTime: '17:00', isActive: true, by: TEST },
        NOW,
      );
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId: seeded.first.objectiveId,
      customerPartyId: seeded.first.parties.customer,
      stage: 'scheduled',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId: seeded.first.objectiveId, stage: 'scheduled' },
      idempotencyKey: `test:job.created:${jobId}`,
      jobId,
    });
    const held = await holdSlot(
      scope,
      { jobId, contractorPartyId: partyId, day, slot: 'pm', minutes: 120, by: TEST },
      NOW,
    );
    await confirmBooking(scope, { bookingId: held.bookingId, by: TEST }, NOW);
    if (legacy)
      await scope.tx
        .update(schema.bookings)
        .set({ startsAt: null })
        .where(eq(schema.bookings.id, held.bookingId));
    return { partyId, jobId };
  });
}

describe('a booked visit keeps its start', () => {
  it('an 08:00 to 17:00 afternoon starts at 13:00, and a day off typed since does not move it', async () => {
    const { partyId, jobId } = await eightToFive();
    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect((await inFirst((scope) => bookingStart(scope, booking))).toISOString()).toBe(
      '2026-10-26T13:00:00.000Z',
    );

    // He marks Monday off afterwards: the day has no hours now.
    await inFirst((scope) =>
      setTypedDay(
        scope,
        { partyId, day: MON, isAvailable: false, by: TEST },
        new Date(NOW.getTime() + 60_000),
      ),
    );

    const picker = (at: string) => inFirst((scope) => dateChangePicker(scope, jobId, new Date(at)));
    // 13:00 on Sunday is 24 hours before: free. Half an hour later it is inside the 24 hours: £15.
    expect((await picker('2026-10-25T13:00:00Z')).feePence).toBe(0);
    expect((await picker('2026-10-25T13:30:00Z')).feePence).toBe(1500);
    // 13:30 on Monday the visit has started: it can no longer be moved.
    await expect(picker('2026-10-26T13:30:00Z')).rejects.toThrow(BookingNotConfirmedError);
  });

  it('a visit booked further ahead than a confirmation lasts still starts by the week it was sold on', async () => {
    // Monday 16 November, 24 days after the week was confirmed.
    const { jobId } = await eightToFive(true, '2026-11-16');
    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect((await inFirst((scope) => bookingStart(scope, booking))).toISOString()).toBe(
      '2026-11-16T13:00:00.000Z',
    );
  });

  // Confirmed days only closes a lapsed week to new sales, not to a day already held while she paid.
  it('confirms a change of date held before the week lapsed', async () => {
    const { jobId } = await eightToFive(false, '2026-11-16');
    // The week was confirmed at NOW: 14 days later, to the minute, is the last moment it sells.
    const heldAt = new Date(NOW.getTime() + 14 * 86_400_000 - 60_000);
    const confirmedAt = new Date(heldAt.getTime() + 5 * 60_000);
    const moved = await inFirst(async (scope) => {
      const change = await holdDateChange(scope, { jobId, day: '2026-11-18', slot: 'pm', by: TEST }, heldAt);
      return confirmDateChange(
        scope,
        { jobId, changeId: change.changeId, acceptedFeePence: 0, by: TEST },
        confirmedAt,
      );
    });
    expect(moved).toMatchObject({ moved: true, feePence: 0 });
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toMatchObject({ firstDay: '2026-11-18' });
  });

  it('backfills a legacy afternoon through the resolver and charges before its own start', async () => {
    const { jobId } = await eightToFive(true);
    await inFirst(backfillBookingStarts);
    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect(booking.startsAt?.toISOString()).toBe('2026-10-26T13:00:00.000Z');
    expect(
      (await inFirst((scope) => dateChangePicker(scope, jobId, new Date('2026-10-25T13:30:00Z')))).feePence,
    ).toBe(1500);
  });

  it('uses the window opening for an unresolved legacy day off', async () => {
    const { jobId, partyId } = await eightToFive(true);
    await inFirst((scope) => setTypedDay(scope, { partyId, day: MON, isAvailable: false, by: TEST }, NOW));
    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect((await inFirst((scope) => bookingStart(scope, booking))).toISOString()).toBe(
      '2026-10-26T08:00:00.000Z',
    );
  });
  it('never supplies a standard afternoon when the legacy half cannot be resolved', async () => {
    const { jobId, partyId } = await eightToFive(true);
    await inFirst((scope) =>
      setTypedDay(
        scope,
        {
          partyId,
          day: MON,
          isAvailable: true,
          startTime: '08:00',
          endTime: '12:00',
          by: TEST,
        },
        NOW,
      ),
    );
    await inFirst(backfillBookingStarts);
    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect(booking.startsAt).toBeNull();
    expect((await inFirst((scope) => bookingStart(scope, booking))).toISOString()).toBe(
      '2026-10-26T08:00:00.000Z',
    );
  });
  it('uses a legacy afternoon window opening directly for fees and move cutoffs', async () => {
    const { jobId, partyId } = await eightToFive(true);
    await inFirst(async (scope) => {
      await setStandingDay(
        scope,
        {
          partyId,
          dayOfWeek: 1,
          startTime: '14:00',
          endTime: '18:00',
          isActive: true,
          by: TEST,
        },
        new Date(NOW.getTime() + 60_000),
      );
      await setTypedDay(scope, { partyId, day: MON, isAvailable: false, by: TEST }, NOW);
    });
    const booking = (await inFirst((scope) => loadJobBooking(scope, jobId)))!;
    expect((await inFirst((scope) => bookingStart(scope, booking))).toISOString()).toBe(
      '2026-10-26T14:00:00.000Z',
    );
    expect(
      (await inFirst((scope) => dateChangePicker(scope, jobId, new Date('2026-10-25T14:30:00Z')))).feePence,
    ).toBe(1500);
    await expect(
      inFirst((scope) => dateChangePicker(scope, jobId, new Date('2026-10-26T14:30:00Z'))),
    ).rejects.toThrow(BookingNotConfirmedError);
  });
});
