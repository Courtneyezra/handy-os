/**
 * The day packer over one invented Nottingham week: how the days a customer is shown are built when
 * she picks a date and when she takes Flex, and how a three-job day is planned. Synthetic handyman,
 * jobs and places; the drive is the local straight-line estimate, so nothing is asked of a network.
 *
 * Set `HANDY_PRINT_DAY_PLAN=1` to print the suggested days and the day plan.
 */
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
import {
  capacityOverDays,
  confirmBooking,
  holdSlot,
  openDays,
  setStandingDay,
  setTypedDay,
  type LatLng,
  type SlotType,
} from '@handy-os/scheduling';
import { suggestedDay } from './day';
import { suggestSlots, type SuggestSlotsInput } from './suggest-slots';
import { addTestHandyman, addTestJob } from './testing';
import { estimateTravelTime } from './travel';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Monday 9 November 2026, 09:00 in the UK (GMT). Tomorrow is Tuesday 10th. */
const NOW = new Date('2026-11-09T09:00:00Z');
/** Thursday 12th, 07:00 in the UK: the morning of the three-job day. */
const THURSDAY_MORNING = new Date('2026-11-12T07:00:00Z');
const FIXTURE = systemActor('test');
const provider = estimateTravelTime();
const print = (label: string, value: unknown) => {
  if (process.env.HANDY_PRINT_DAY_PLAN) console.log(`${label}\n${JSON.stringify(value, null, 2)}`);
};
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

/** Rough district centres. Invented doors. */
const PLACES = {
  base: { postcode: 'NG1 1AA', latitude: 52.9548, longitude: -1.1581 },
  sherwood: { postcode: 'NG5 1AA', latitude: 52.9867, longitude: -1.1462 },
  city: { postcode: 'NG1 5AW', latitude: 52.953, longitude: -1.149 },
  lenton: { postcode: 'NG7 2RD', latitude: 52.945, longitude: -1.188 },
  mansfield: { postcode: 'NG18 1AA', latitude: 53.143, longitude: -1.196 },
  newJob: { postcode: 'NG5 2AB', latitude: 52.99, longitude: -1.14 },
} as const;
type Place = (typeof PLACES)[keyof typeof PLACES];
const point = (place: Place): LatLng => ({ latitude: place.latitude, longitude: place.longitude });

/** A job he leads, booked on a day when a slot is given; accepted but not yet booked otherwise. */
async function leadJob(
  partyId: string,
  place: Place,
  minutes: number,
  booking: { day: string; slot: SlotType } | null,
): Promise<string> {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['carpentry'],
    minutes,
    location: point(place),
    postcode: place.postcode,
  });
  await inFirst(async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: partyId,
      offerId: null,
      role: 'lead',
      assignedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: FIXTURE,
      subjectId: id,
      payload: { jobId, contractorPartyId: partyId, role: 'lead' },
      idempotencyKey: `test:assignment.made:${id}`,
      occurredAt: NOW,
      jobId,
      partyId,
    });
    if (booking) {
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: partyId, ...booking, minutes, by: FIXTURE },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: FIXTURE }, NOW);
    }
  });
  return jobId;
}

/**
 * His week, Monday to Friday 08:00 to 17:00, based in the city centre:
 *  - Tue 10: nothing.
 *  - Wed 11: a two-hour morning in Mansfield (NG18), about 13 miles north.
 *  - Thu 12: two booked mornings, Sherwood (NG5) and the city (NG1), and an accepted two-hour job in
 *    Lenton (NG7) not yet booked, which the packer puts on Thursday afternoon.
 *  - Fri 13: a day off he typed in.
 *  - Mon 16: nothing.
 */
async function hisWeek() {
  const partyId = await addTestHandyman(t.db, seeded.first, {
    skills: ['carpentry'],
    base: point(PLACES.base),
    radiusMiles: 20,
    // Vouched 09:00 to 18:00 the day before; rewritten to his real hours below.
    now: new Date(NOW.getTime() - 86_400_000),
    displayName: 'Dee Packer',
  });
  await inFirst(async (scope) => {
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId, dayOfWeek, startTime: '08:00', endTime: '17:00', isActive: true, by: FIXTURE },
        NOW,
      );
    await setTypedDay(scope, { partyId, day: '2026-11-13', isAvailable: false, by: FIXTURE }, NOW);
  });
  const jobs = {
    mansfield: await leadJob(partyId, PLACES.mansfield, 120, { day: '2026-11-11', slot: 'am' }),
    sherwood: await leadJob(partyId, PLACES.sherwood, 90, { day: '2026-11-12', slot: 'am' }),
    city: await leadJob(partyId, PLACES.city, 90, { day: '2026-11-12', slot: 'am' }),
    lenton: await leadJob(partyId, PLACES.lenton, 120, null),
  };
  return { partyId, jobs };
}

const flexInput = (partyId: string, tier: SuggestSlotsInput['tier']): SuggestSlotsInput => ({
  handymanPartyId: partyId,
  place: PLACES.newJob,
  tier,
  windowDays: tier === 'flex' ? 7 : 14,
  jobMinutes: 60,
});

describe('the day packer over a Nottingham week', () => {
  it('splits an 08:00 to 17:00 day into a morning and an afternoon, and the resolver offers only open days', async () => {
    const { partyId } = await hisWeek();
    const diary = await inFirst((scope) =>
      capacityOverDays(scope, { contractorPartyId: partyId, from: '2026-11-10', days: 7 }, NOW),
    );
    const shown = diary.map((d) => `${d.day} ${d.basis} am=${d.freeMinutes.am} pm=${d.freeMinutes.pm}`);
    print('RESOLVER', shown);
    expect(shown).toEqual([
      '2026-11-10 standing_pattern am=240 pm=240',
      // The Mansfield job takes two hours of the four, and a second would leave 45 minutes beside it.
      '2026-11-11 standing_pattern am=75 pm=240',
      // Sherwood and the city take three hours, and the room beside each leaves nothing to sell.
      '2026-11-12 standing_pattern am=0 pm=240',
      '2026-11-13 holiday am=0 pm=0',
      '2026-11-14 nothing am=0 pm=0',
      '2026-11-15 nothing am=0 pm=0',
      '2026-11-16 standing_pattern am=240 pm=240',
    ]);
    // What the customer's page offers when she picks the date herself (Priority, Pick a Day).
    const picks = openDays(diary, 60).map((d) => `${d.day} ${d.slots.join('+')}`);
    print('CUSTOMER PICKS (60 min)', picks);
    expect(picks).toEqual(['2026-11-10 am+pm', '2026-11-11 am+pm', '2026-11-12 pm', '2026-11-16 am+pm']);
  });

  it('Flex puts the day he is already in Sherwood first, never the Mansfield day, and Pick a Day lists the open days in order', async () => {
    const { partyId } = await hisWeek();
    const flex = await inFirst((scope) =>
      suggestSlots(scope, flexInput(partyId, 'flex'), NOW, { provider, vroom: null }),
    );
    print('FLEX', flex);
    expect(flex.source).toBe('estimate');
    const [first, ...rest] = flex.days;
    expect(first).toMatchObject({ date: '2026-11-12', slot: 'pm', jobsThatDay: 3 });
    expect(first!.routeReason).toMatch(/^Thu 12 Nov: 3 jobs already nearby in /);
    for (const district of ['NG1', 'NG5', 'NG7']) expect(first!.routeReason).toContain(district);
    // The day near his work adds less drive than an empty day's round trip from his base.
    for (const day of rest) {
      expect(day.jobsThatDay).toBe(0);
      expect(day.addedDriveMinutes).toBeGreaterThan(first!.addedDriveMinutes);
    }
    expect(flex.days.map((d) => d.date)).toEqual(['2026-11-12', '2026-11-10', '2026-11-16']);
    // Wednesday's only work is 13 miles away: past the 25-minute drive limit, so it is no Flex day.
    // Friday is his day off.
    expect(flex.days.map((d) => d.date)).not.toContain('2026-11-11');
    expect(flex.days.map((d) => d.date)).not.toContain('2026-11-13');

    const pick = await inFirst((scope) =>
      suggestSlots(scope, { ...flexInput(partyId, 'pick_a_day'), limit: 10 }, NOW, { provider, vroom: null }),
    );
    print('PICK A DAY (route view)', pick);
    expect(pick.days.map((d) => d.date)).toEqual([...pick.days.map((d) => d.date)].sort());
    for (const day of pick.days) expect(['2026-11-13', '2026-11-14', '2026-11-15']).not.toContain(day.date);
  });

  it.each([
    { slot: 'am' as const, minutes: 240 },
    { slot: 'pm' as const, minutes: 240 },
    { slot: 'full_day' as const, minutes: 480 },
  ])('keeps the booked $slot visible after its start', async ({ slot, minutes }) => {
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: ['carpentry'],
      base: point(PLACES.base),
      radiusMiles: 20,
      now: new Date(NOW.getTime() - 86_400_000),
    });
    const jobId = await leadJob(partyId, PLACES.city, minutes, { day: '2026-11-12', slot });
    for (const hour of ['10', '16', '19']) {
      const day = await inFirst((scope) =>
        suggestedDay(scope, partyId, new Date(`2026-11-12T${hour}:00:00Z`), { provider }),
      );
      expect(day.stops).toEqual([
        expect.objectContaining({ jobId, durationMinutes: minutes, booking: 'confirmed' }),
      ]);
    }
  });

  it.each([
    { slot: 'am' as const, minutes: 240, start: '10:00' },
    { slot: 'pm' as const, minutes: 240, start: '14:00' },
    { slot: 'full_day' as const, minutes: 480, start: '10:00' },
  ])('retains the promised late-window $slot start when narrowed', async ({ slot, minutes, start }) => {
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: ['carpentry'],
      base: point(PLACES.base),
      now: new Date(NOW.getTime() - 86_400_000),
    });
    await inFirst((scope) =>
      setTypedDay(
        scope,
        {
          partyId,
          day: '2026-11-12',
          isAvailable: true,
          startTime: '10:00',
          endTime: '18:00',
          by: FIXTURE,
        },
        NOW,
      ),
    );
    const jobId = await leadJob(partyId, PLACES.city, minutes, { day: '2026-11-12', slot });
    for (const narrowed of [false, true]) {
      if (narrowed)
        await inFirst((scope) =>
          setTypedDay(
            scope,
            {
              partyId,
              day: '2026-11-12',
              isAvailable: true,
              startTime: '15:00',
              endTime: '18:00',
              by: FIXTURE,
            },
            new Date(NOW.getTime() + 1000),
          ),
        );
      for (const hour of ['07', '11', '19']) {
        const day = await inFirst((scope) =>
          suggestedDay(scope, partyId, new Date(`2026-11-12T${hour}:00:00Z`), { provider }),
        );
        expect(day.stops).toEqual([
          expect.objectContaining({
            jobId,
            durationMinutes: minutes,
            startAt: `2026-11-12T${start}:00.000Z`,
          }),
        ]);
      }
    }
  });

  it('uses each booked day own start for a multi-day job', async () => {
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: ['carpentry'],
      base: point(PLACES.base),
      now: new Date(NOW.getTime() - 86_400_000),
    });
    for (const [day, startTime, endTime] of [
      ['2026-11-12', '08:00', '17:00'],
      ['2026-11-13', '10:00', '18:00'],
    ] as const) {
      await inFirst((scope) =>
        setTypedDay(
          scope,
          {
            partyId,
            day,
            isAvailable: true,
            startTime,
            endTime,
            by: FIXTURE,
          },
          NOW,
        ),
      );
    }
    const jobId = await leadJob(partyId, PLACES.city, 960, { day: '2026-11-12', slot: 'full_day' });
    for (const [date, start] of [
      ['2026-11-12', '08:00'],
      ['2026-11-13', '10:00'],
    ] as const) {
      for (const hour of ['07', '11', '19']) {
        const day = await inFirst((scope) =>
          suggestedDay(scope, partyId, new Date(`${date}T${hour}:00:00Z`), { provider }),
        );
        expect(day.stops).toEqual([
          expect.objectContaining({
            jobId,
            startAt: `${date}T${start}:00.000Z`,
            durationMinutes: 480,
          }),
        ]);
      }
    }
  });

  it('keeps both confirmed mornings after his working day narrows', async () => {
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: ['carpentry'],
      base: point(PLACES.base),
      now: new Date(NOW.getTime() - 86_400_000),
    });
    const first = await leadJob(partyId, PLACES.city, 60, { day: '2026-11-12', slot: 'am' });
    const second = await leadJob(partyId, PLACES.city, 60, { day: '2026-11-12', slot: 'am' });
    await inFirst((scope) =>
      setTypedDay(
        scope,
        { partyId, day: '2026-11-12', isAvailable: true, startTime: '12:00', endTime: '18:00', by: FIXTURE },
        NOW,
      ),
    );
    const day = await inFirst((scope) => suggestedDay(scope, partyId, THURSDAY_MORNING, { provider }));
    expect(day.stops.map(({ jobId }) => jobId).sort()).toEqual([first, second].sort());
    expect(day.stops.every(({ booking }) => booking === 'confirmed')).toBe(true);
  });

  it('plans the three-job Thursday: the booked mornings in visit order, the Lenton job after lunch', async () => {
    const { partyId, jobs } = await hisWeek();
    const day = await inFirst((scope) => suggestedDay(scope, partyId, THURSDAY_MORNING, { provider }));
    const names = new Map(Object.entries(jobs).map(([name, id]) => [id, name]));
    const plan = day.stops.map((stop) => ({
      job: names.get(stop.jobId!),
      area: stop.area,
      booking: stop.booking,
      startsUk: new Date(stop.startAt).toISOString().slice(11, 16),
      minutes: stop.durationMinutes,
      driveBefore: stop.driveMinutesBefore,
    }));
    print('THURSDAY PLAN', { day: day.day, plan, payPence: day.totalPayPence, aimPence: day.aimPence });
    expect(day.day).toBe('2026-11-12');
    expect(day.withinDriveLimit).toBe(true);
    expect(plan.map((stop) => stop.job)).toHaveLength(3);
    expect(plan[2]).toMatchObject({ job: 'lenton', booking: null, startsUk: '13:00' });
    // The two booked mornings come first, in the order that drives least between them.
    expect(plan.slice(0, 2).map((stop) => stop.booking)).toEqual(['confirmed', 'confirmed']);
    for (const stop of plan.slice(1)) expect(stop.driveBefore).toBeLessThanOrEqual(25);
  });
});
