/**
 * A job's place in the diary, on a database: what is held or booked comes off what the one resolver
 * offers, a hold ends by itself, and two jobs are never given the same time.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignRole } from '@handy-os/identity';
import { setStandingDay } from './availability';
import { setAvailabilitySetting } from './availability-settings';
import {
  bookingFits,
  confirmBooking,
  holdSlot,
  loadJobBooking,
  releaseHold,
  rewalkBooking,
  stretchedSlot,
  SLOT_HOLD_MINUTES,
} from './bookings';
import { openDays, workingDaysFrom } from './capacity';
import { capacityOverDays, dayCapacity } from './resolver';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. */
const NOW = new Date('2026-10-06T09:00:00Z');
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const TEST = systemActor('test');
const WED = '2026-10-07';
const FRI = '2026-10-09';
const MON = '2026-10-12';

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

/** A new handyman who works the weekdays, nine to six. */
async function newHandyman(): Promise<string> {
  return inFirst(async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.parties).values({
      id,
      businessId: scope.businessId,
      kind: 'person',
      displayName: 'Test Handyman',
      createdFrom: 'staff',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: TEST,
      subjectId: id,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `test:party.created:${id}`,
    });
    await assignRole(scope, { partyId: id, role: 'contractor', by: TEST });
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId: id, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: true, by: TEST },
        NOW,
      );
    return id;
  });
}

/** A new job for the seeded customer. */
async function newJob(): Promise<string> {
  return inFirst(async (scope) => {
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId: seeded.first.objectiveId,
      customerPartyId: seeded.first.parties.customer,
      stage: 'quoted',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId: seeded.first.objectiveId, stage: 'quoted' },
      idempotencyKey: `test:job.created:${jobId}`,
      jobId,
    });
    return jobId;
  });
}

const free = async (contractorPartyId: string, day: string, now: Date = NOW) =>
  (await inFirst((scope) => dayCapacity(scope, { contractorPartyId, day }, now))).freeMinutes;

describe('holding a place', () => {
  it('takes the minutes off the half it is in, and the picker offers what is left', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    const held = await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day: WED, slot: 'am', minutes: 90, by: TEST },
        NOW,
      ),
    );
    expect(held).toMatchObject({ days: [WED], slot: 'am', created: true });
    expect(held.holdExpiresAt).toEqual(later(SLOT_HOLD_MINUTES));
    // 240 less the 90 held, less the 45 a second job there would leave beside it.
    expect(await free(handyman, WED)).toEqual({ am: 105, pm: 240 });

    const days = await inFirst((scope) =>
      capacityOverDays(scope, { contractorPartyId: handyman, from: WED, days: 2 }, NOW),
    );
    // A three-hour job no longer fits Wednesday morning; one of an hour and three quarters still does.
    expect(openDays(days, 180)).toEqual([
      { day: WED, slots: ['pm'] },
      { day: '2026-10-08', slots: ['am', 'pm'] },
    ]);
    expect(openDays(days, 105)[0]).toEqual({ day: WED, slots: ['am', 'pm'] });
  });

  it('never gives two jobs the same time, in the same business only', async () => {
    const handyman = await newHandyman();
    const [first, second] = [await newJob(), await newJob()];
    const hold = (jobId: string, slot: 'am' | 'pm', minutes: number) =>
      inFirst((scope) =>
        holdSlot(scope, { jobId, contractorPartyId: handyman, day: WED, slot, minutes, by: TEST }, NOW),
      );
    await hold(first, 'am', 240);
    expect(await failure(hold(second, 'am', 60))).toMatch(/SlotUnavailableError/);
    await expect(hold(second, 'pm', 60)).resolves.toMatchObject({ created: true });
    expect(await free(handyman, WED)).toEqual({ am: 0, pm: 135 });
  });

  it('is one place per job: choosing again gives up the last choice, and choosing the same holds it for the full time again', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    const hold = (day: string, now: Date = NOW) =>
      inFirst((scope) =>
        holdSlot(scope, { jobId, contractorPartyId: handyman, day, slot: 'pm', minutes: 200, by: TEST }, now),
      );
    const one = await hold(WED);
    const same = await hold(WED, later(5));
    expect(same).toMatchObject({ bookingId: one.bookingId, created: false });
    expect(same.holdExpiresAt).toEqual(later(5 + SLOT_HOLD_MINUTES));
    expect(await t.admin(`select hold_expires_at from bookings where id = $1`, [one.bookingId])).toEqual([
      { hold_expires_at: later(5 + SLOT_HOLD_MINUTES) },
    ]);

    const two = await hold(FRI, later(6));
    expect(two.bookingId).not.toBe(one.bookingId);
    expect(await free(handyman, WED, later(6))).toEqual({ am: 240, pm: 240 });
    expect(await free(handyman, FRI, later(6))).toEqual({ am: 240, pm: 0 });
    const rows = await t.admin(
      `select status, released_reason from bookings where job_id = $1 order by held_at`,
      [jobId],
    );
    expect(rows).toEqual([
      { status: 'released', released_reason: 'replaced' },
      { status: 'held', released_reason: null },
    ]);
  });

  it('refuses a day the diary cannot take: a day off, a slot that does not suit the job', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    const hold = (day: string, slot: 'am' | 'pm' | 'full_day', minutes: number) =>
      inFirst((scope) =>
        holdSlot(scope, { jobId, contractorPartyId: handyman, day, slot, minutes, by: TEST }, NOW),
      );
    expect(await failure(hold('2026-10-10', 'am', 60))).toMatch(/SlotUnavailableError/);
    // More than a half day takes whole days; a short job takes a morning or an afternoon.
    expect(await failure(hold(WED, 'am', 300))).toMatch(/SlotUnavailableError/);
    expect(await failure(hold(WED, 'full_day', 60))).toMatch(/SlotUnavailableError/);
    expect(await failure(hold('7 Oct', 'am', 60))).toMatch(/YYYY-MM-DD/);
    expect(await inFirst((scope) => loadJobBooking(scope, jobId))).toBeNull();
  });

  it('gives a job of several days his next working days, whole', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    const held = await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day: FRI, slot: 'full_day', minutes: 600, by: TEST },
        NOW,
      ),
    );
    // Friday, then Monday: the weekend is skipped, never required.
    expect(held.days).toEqual([FRI, MON]);
    expect(await free(handyman, FRI)).toEqual({ am: 0, pm: 0 });
    expect(await free(handyman, MON)).toEqual({ am: 0, pm: 0 });

    const week = await inFirst((scope) =>
      capacityOverDays(scope, { contractorPartyId: handyman, from: '2026-10-08', days: 6 }, NOW),
    );
    // Thursday cannot start a two-day job any more: its second day would be Tuesday, past the Friday that is taken.
    expect(workingDaysFrom(week, 600)).toEqual(['2026-10-08', '2026-10-13']);
    expect(openDays(week, 300).map((d) => d.day)).toEqual(['2026-10-08', '2026-10-13']);
  });
});

describe('a hold ends by itself, and paying books it', () => {
  it('stops counting once it has run out, with nothing to tidy it away', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day: WED, slot: 'am', minutes: 240, by: TEST },
        NOW,
      ),
    );
    expect(await free(handyman, WED, later(SLOT_HOLD_MINUTES - 1))).toEqual({ am: 0, pm: 240 });
    expect(await free(handyman, WED, later(SLOT_HOLD_MINUTES))).toEqual({ am: 240, pm: 240 });
  });

  it('books the held place when the customer pays, once however often it is said', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    const held = await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day: WED, slot: 'am', minutes: 240, by: TEST },
        NOW,
      ),
    );
    const confirm = (now: Date) =>
      inFirst((scope) => confirmBooking(scope, { bookingId: held.bookingId, by: TEST }, now));
    expect(await confirm(later(5))).toMatchObject({ booked: true, days: [WED], slot: 'am' });
    expect(await confirm(later(6))).toMatchObject({ booked: true });
    // Booked, it no longer runs out.
    expect(await free(handyman, WED, later(24 * 60))).toEqual({ am: 0, pm: 240 });
    const events = await t.admin(`select type from events where subject_id = $1 order by seq`, [
      held.bookingId,
    ]);
    expect(events.map((e) => e.type)).toEqual(['booking.held', 'booking.confirmed']);

    // A booked job is not held again, and its booking is not a hold to give up.
    expect(
      await failure(
        inFirst((scope) =>
          holdSlot(
            scope,
            { jobId, contractorPartyId: handyman, day: FRI, slot: 'am', minutes: 240, by: TEST },
            NOW,
          ),
        ),
      ),
    ).toMatch(/JobAlreadyBookedError/);
    expect(
      await inFirst((scope) =>
        releaseHold(scope, { bookingId: held.bookingId, reason: 'payment_failed', by: TEST }, NOW),
      ),
    ).toEqual({ released: false });
  });

  it('books a hold that ran out if the day is still free, and says so when somebody else has it', async () => {
    const handyman = await newHandyman();
    const [slow, quick, late] = [await newJob(), await newJob(), await newJob()];
    const hold = (jobId: string, day: string, now: Date) =>
      inFirst((scope) =>
        holdSlot(scope, { jobId, contractorPartyId: handyman, day, slot: 'am', minutes: 240, by: TEST }, now),
      );
    const afterHold = later(SLOT_HOLD_MINUTES + 1);

    // Nobody took Friday morning in the meantime: paying late still books it.
    const friday = await hold(late, FRI, NOW);
    expect(
      await inFirst((scope) => confirmBooking(scope, { bookingId: friday.bookingId, by: TEST }, afterHold)),
    ).toMatchObject({ booked: true });

    // Wednesday morning went to somebody quicker once the slow hold ran out.
    const wednesday = await hold(slow, WED, NOW);
    await hold(quick, WED, afterHold);
    expect(
      await inFirst((scope) =>
        confirmBooking(scope, { bookingId: wednesday.bookingId, by: TEST }, afterHold),
      ),
    ).toMatchObject({ booked: false });
    const [row] = await t.admin(`select status, released_reason from bookings where id = $1`, [
      wednesday.bookingId,
    ]);
    expect(row).toEqual({ status: 'released', released_reason: 'slot_taken' });
    expect(await inFirst((scope) => loadJobBooking(scope, slow))).toBeNull();
  });

  it.each([
    // Each half is three hours: beside the 60 booked meanwhile and 45 between, 120 no longer fits.
    { slot: 'am' as const, startTime: '10:00', endTime: '17:00', minutes: 120, booked: false },
    { slot: 'pm' as const, startTime: '09:00', endTime: '16:00', minutes: 120, booked: false },
    { slot: 'am' as const, startTime: '10:00', endTime: '17:00', minutes: 60, booked: true },
    { slot: 'pm' as const, startTime: '09:00', endTime: '16:00', minutes: 60, booked: true },
  ])(
    'checks actual remaining capacity for an expired $minutes minute $slot hold',
    async ({ slot, startTime, endTime, minutes, booked }) => {
      const handyman = await newHandyman();
      await inFirst((scope) =>
        setStandingDay(
          scope,
          {
            partyId: handyman,
            dayOfWeek: 3,
            startTime,
            endTime,
            isActive: true,
            by: TEST,
          },
          later(1),
        ),
      );
      const [slow, quick] = [await newJob(), await newJob()];
      const held = await inFirst((scope) =>
        holdSlot(
          scope,
          {
            jobId: slow,
            contractorPartyId: handyman,
            day: WED,
            slot,
            minutes,
            by: TEST,
          },
          later(2),
        ),
      );
      const afterHold = later(SLOT_HOLD_MINUTES + 3);
      const other = await inFirst((scope) =>
        holdSlot(
          scope,
          {
            jobId: quick,
            contractorPartyId: handyman,
            day: WED,
            slot,
            minutes: 60,
            by: TEST,
          },
          afterHold,
        ),
      );
      await inFirst((scope) => confirmBooking(scope, { bookingId: other.bookingId, by: TEST }, afterHold));
      expect(
        await inFirst((scope) =>
          confirmBooking(
            scope,
            {
              bookingId: held.bookingId,
              by: TEST,
            },
            afterHold,
          ),
        ),
      ).toMatchObject({ booked, closedDays: [] });
      expect((await inFirst((scope) => loadJobBooking(scope, quick)))?.status).toBe('confirmed');
      const [row] = await t.admin('select status, released_reason from bookings where id = $1', [
        held.bookingId,
      ]);
      expect(row).toEqual(
        booked
          ? { status: 'confirmed', released_reason: null }
          : { status: 'released', released_reason: 'slot_taken' },
      );
    },
  );

  // A lapsed confirmation stops new sales; it must not tell Ben a day already sold has been shut.
  it('books a held day whose week lapsed while she paid, and does not report the day shut', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    // Confirmed at NOW: 14 days later, to the minute, is the last moment it sells.
    const holdAt = new Date(NOW.getTime() + 14 * 86_400_000 - 60_000);
    const paidAt = new Date(holdAt.getTime() + 5 * 60_000);
    const day = '2026-10-22';
    const booked = await inFirst(async (scope) => {
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day, slot: 'am', minutes: 60, by: TEST },
        holdAt,
      );
      return confirmBooking(scope, { bookingId: held.bookingId, by: TEST }, paidAt);
    });
    expect(booked).toMatchObject({ booked: true, closedDays: [] });
    expect(
      await inFirst((scope) =>
        dayCapacity(scope, { contractorPartyId: handyman, day: '2026-10-23' }, paidAt),
      ),
    ).toMatchObject({ offered: false });
  });

  it('gives up a hold when the payment fails', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    const held = await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day: WED, slot: 'pm', minutes: 100, by: TEST },
        NOW,
      ),
    );
    const give = () =>
      inFirst((scope) =>
        releaseHold(scope, { bookingId: held.bookingId, reason: 'payment_failed', by: TEST }, later(2)),
      );
    expect(await give()).toEqual({ released: true });
    expect(await give()).toEqual({ released: false });
    expect(await free(handyman, WED, later(2))).toEqual({ am: 240, pm: 240 });
    expect(
      await failure(
        inFirst((scope) => releaseHold(scope, { bookingId: randomUUID(), reason: 'replaced', by: TEST })),
      ),
    ).toMatch(/BookingNotFoundError/);
  });

  it('keeps one business’s bookings out of another’s diary', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day: WED, slot: 'am', minutes: 240, by: TEST },
        NOW,
      ),
    );
    const seen = await withBusiness(t.db, seeded.second, ({ tx }) =>
      tx.select({ id: schema.bookings.id, jobId: schema.bookings.jobId }).from(schema.bookings),
    );
    // The seed's job holds its booking and the day its lapsed customer-picks offer held.
    expect([...new Set(seen.map((b) => b.jobId))]).toEqual([seeded.second.jobId]);
  });
});

describe('re-walking a booking for extra work', () => {
  it('records each move once per cause, even when a later one lands on the same place', async () => {
    const handyman = await newHandyman();
    const jobId = await newJob();
    const held = await inFirst((scope) =>
      holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day: MON, slot: 'am', minutes: 60, by: TEST },
        NOW,
      ),
    );
    await inFirst((scope) => confirmBooking(scope, { bookingId: held.bookingId, by: TEST }, NOW));
    const rewalk = (minutes: number, cause: string) =>
      inFirst((scope) =>
        rewalkBooking(scope, { bookingId: held.bookingId, minutes, slot: 'am', by: TEST, cause }, NOW),
      );
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
    expect(await rewalk(90, first)).toMatchObject({ day: MON, slot: 'am', minutes: 90, moved: true });
    expect(await rewalk(60, second)).toMatchObject({ day: MON, slot: 'am', minutes: 60, moved: true });
    expect(await rewalk(90, third)).toMatchObject({ day: MON, slot: 'am', minutes: 90, moved: true });
    const moves = await t.admin(
      `select idempotency_key from events where subject_id = $1 and type = 'booking.moved' order by seq`,
      [held.bookingId],
    );
    expect(moves).toHaveLength(3);
  });
});

// The approved plan for keeping room in each day: no two jobs sell back to back.
describe('room kept between jobs', () => {
  const hold = (contractorPartyId: string, jobId: string, minutes: number, now: Date = NOW) =>
    inFirst((scope) =>
      holdSlot(scope, { jobId, contractorPartyId, day: WED, slot: 'am', minutes, by: TEST }, now),
    );
  const book = async (contractorPartyId: string, minutes: number) => {
    const jobId = await newJob();
    const { bookingId } = await hold(contractorPartyId, jobId, minutes);
    await inFirst((scope) => confirmBooking(scope, { bookingId, by: TEST }, NOW));
    return { jobId, bookingId };
  };
  const between = (minutes: number) =>
    inFirst((scope) => setAvailabilitySetting(scope, 'scheduling.between_jobs_minutes', minutes, TEST));
  afterEach(() => between(45));

  it('offers a morning holding a two-hour job a second of up to 75 minutes, never another two hours', async () => {
    const handyman = await newHandyman();
    await book(handyman, 120);
    expect(await free(handyman, WED)).toEqual({ am: 75, pm: 240 });
    expect(await failure(hold(handyman, await newJob(), 120))).toMatch(/SlotUnavailableError/);
    expect(await failure(hold(handyman, await newJob(), 76))).toMatch(/SlotUnavailableError/);
    await expect(hold(handyman, await newJob(), 75)).resolves.toMatchObject({ created: true });
  });

  it('asks nothing extra of a job alone in its half day: four hours still fit', async () => {
    const handyman = await newHandyman();
    await expect(hold(handyman, await newJob(), 240)).resolves.toMatchObject({ created: true });
  });

  it('keeps as many minutes as the business sets', async () => {
    const handyman = await newHandyman();
    await book(handyman, 120);
    await between(0);
    expect((await free(handyman, WED)).am).toBe(120);
    expect(await failure(between(241))).toMatch(/from 0 to 240/);
  });

  it('leaves jobs already booked back to back where they are, even as one of them shrinks', async () => {
    const handyman = await newHandyman();
    await between(0);
    const first = await book(handyman, 120);
    await book(handyman, 120);
    await between(45);
    const stretch = (minutes: number) =>
      inFirst(async (scope) => {
        const booking = (await loadJobBooking(scope, first.jobId))!;
        return stretchedSlot(scope, { ...booking, bookingId: booking.id }, minutes, NOW);
      });
    expect(await stretch(110)).toBe('am');
    await inFirst((scope) =>
      rewalkBooking(
        scope,
        { bookingId: first.bookingId, minutes: 110, slot: 'am', by: TEST, cause: randomUUID() },
        NOW,
      ),
    );
    // Growing is new time asked of that morning, so it must leave the room, and a visit never moves
    // to find it: the same ten minutes back fit only where no room is kept.
    expect(await stretch(120)).toBeNull();
    await between(0);
    expect(await stretch(120)).toBe('am');
  });

  // A day whose week lapsed while she paid is read from what is taken, not from what is offered.
  it('refuses a late payment on a lapsed day where no room between the two jobs is left', async () => {
    const handyman = await newHandyman();
    const lapses = NOW.getTime() + 14 * 86_400_000;
    const at = (minutesBefore: number) => new Date(lapses - minutesBefore * 60_000);
    const day = '2026-10-20';
    const take = (jobId: string, minutes: number, now: Date) =>
      inFirst((scope) =>
        holdSlot(scope, { jobId, contractorPartyId: handyman, day, slot: 'am', minutes, by: TEST }, now),
      );
    const slow = await take(await newJob(), 60, at(SLOT_HOLD_MINUTES + 30));
    const quick = await take(await newJob(), 150, at(10));
    await inFirst((scope) => confirmBooking(scope, { bookingId: quick.bookingId, by: TEST }, at(9)));
    expect(
      await inFirst((scope) => confirmBooking(scope, { bookingId: slow.bookingId, by: TEST }, at(-1))),
    ).toMatchObject({ booked: false });
  });
});

describe('passing a morning that grew into a full day to another handyman', () => {
  // A full day takes both halves, however short the work in it: two jobs are never given the same time.
  it('needs both halves of the day free in his diary', async () => {
    const [first, busy, free] = [await newHandyman(), await newHandyman(), await newHandyman()];
    const book = async (contractorPartyId: string, slot: 'am' | 'pm') => {
      const jobId = await newJob();
      const held = await inFirst((scope) =>
        holdSlot(scope, { jobId, contractorPartyId, day: MON, slot, minutes: 60, by: TEST }, NOW),
      );
      await inFirst((scope) => confirmBooking(scope, { bookingId: held.bookingId, by: TEST }, NOW));
      return { jobId, bookingId: held.bookingId };
    };
    const grown = await book(first, 'am');
    await inFirst((scope) =>
      rewalkBooking(
        scope,
        { bookingId: grown.bookingId, minutes: 150, slot: 'full_day', by: TEST, cause: randomUUID() },
        NOW,
      ),
    );
    await book(busy, 'pm');
    const booking = (await inFirst((scope) => loadJobBooking(scope, grown.jobId)))!;
    expect(await inFirst((scope) => bookingFits(scope, booking, busy, NOW))).toBeNull();
    expect(await inFirst((scope) => bookingFits(scope, booking, free, NOW))).not.toBeNull();
  });
});
