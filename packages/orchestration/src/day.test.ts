/**
 * The suggested day on a database: a cached drive, the handyman ranked first being the one it brings
 * closest to £200, and a grouped day offered before an empty one. Fakes only. No network.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { eq } from 'drizzle-orm';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addDays, confirmBooking, holdSlot, resolveDay, setTypedDay, weekdayOf } from '@handy-os/scheduling';
import { forwardUtilisation, routedDayMatch, suggestedDates, suggestedDay, ukWallToUtc } from './day';
import { readDayPlanSettings, setAllocationSetting } from './settings';
import {
  addTestHandyman,
  addTestJob,
  milesNorth,
  TEST_CENTRE,
  type TestHandyman,
  type TestJob,
} from './testing';
import { driveMinutes, osrmTravelTime, type TravelTimeProvider } from './travel';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. */
const NOW = new Date('2026-10-06T09:00:00Z');
const FIXTURE = systemActor('test');

let n = 0;
const newSkill = () => `day_skill_${++n}`;

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const handyman = (h: Omit<TestHandyman, 'now'>) => addTestHandyman(t.db, seeded.first, { ...h, now: NOW });
const job = (j: Omit<TestJob, 'customerPartyId'>) =>
  addTestJob(t.db, seeded.first, { ...j, customerPartyId: seeded.first.parties.customer });

async function lead(
  jobId: string,
  contractorPartyId: string,
  /** A job he was given in the past and has since let go: it counts for fairness, not for his day. */
  given?: { daysAgo: number },
): Promise<void> {
  await inFirst(async (scope) => {
    const id = randomUUID();
    const assignedAt = given ? new Date(NOW.getTime() - given.daysAgo * 86_400_000) : NOW;
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      offerId: null,
      role: 'lead',
      assignedAt,
      ...(given ? { releasedAt: assignedAt, releasedReason: 'reassigned' } : {}),
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: FIXTURE,
      subjectId: id,
      payload: { jobId, contractorPartyId, role: 'lead' },
      idempotencyKey: `test:assignment.made:${id}`,
      occurredAt: NOW,
      jobId,
      partyId: contractorPartyId,
    });
  });
}

/** Set the fill-first threshold: fairness weighs nothing while diaries are less full than this. */
const fillFirstBelow = (percent: number) =>
  inFirst((scope) =>
    writeSetting(scope, { key: 'matching.fill_first_below_percent', value: percent, by: FIXTURE }),
  );

/** He was offered a job, on a job of its own, so many days ago, and declined it. */
async function offeredBefore(contractorPartyId: string, daysAgo: number): Promise<void> {
  const jobId = await job({ skills: ['day_floor_past'], minutes: 60, priced: true });
  await inFirst(async (scope) => {
    const id = randomUUID();
    const offeredAt = new Date(NOW.getTime() - daysAgo * 86_400_000);
    await scope.tx.insert(schema.offers).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId,
      rank: 1,
      offeredAt,
      expiresAt: new Date(offeredAt.getTime() + 30 * 60_000),
      response: 'declined',
      respondedAt: offeredAt,
    });
    await appendEvent(scope, {
      type: 'offer.responded',
      actor: FIXTURE,
      subjectId: id,
      payload: { response: 'declined' },
      idempotencyKey: `test:offer.responded:${id}`,
      occurredAt: offeredAt,
      jobId,
      partyId: contractorPartyId,
    });
  });
}

describe('the UK wall clock', () => {
  it('is an hour ahead of UTC in October, and the same hour after the clocks change', () => {
    expect(ukWallToUtc('2026-10-12', 9 * 60).toISOString()).toBe('2026-10-12T08:00:00.000Z');
    expect(ukWallToUtc('2026-10-26', 9 * 60).toISOString()).toBe('2026-10-26T09:00:00.000Z');
  });
});

const travelRows = (businessId: string) =>
  t.admin<{ from_key: string; to_key: string; minutes: number; source: string }>(
    `select from_key, to_key, minutes, source from travel_times
     where business_id = $1 order by from_key, to_key`,
    [businessId],
  );

describe('the travel cache', () => {
  it('keeps a measured pair, once, and the event carries the cell rather than a door', async () => {
    let asked = 0;
    const provider: TravelTimeProvider = {
      source: 'osrm',
      async legs(points) {
        asked += 1;
        return points.map((_, row) =>
          points.map((__, column) =>
            row === column ? { minutes: 0, metres: 0 } : { minutes: 12, metres: 4500 },
          ),
        );
      },
    };
    const places = [
      { id: 'from-cell', latitude: 52.95, longitude: -1.16 },
      { id: 'to-cell', latitude: 53.1, longitude: -1.16 },
    ];
    const first = await inFirst((scope) => driveMinutes(scope, places, { provider, persist: true }));
    expect(first.minutes('from-cell', 'to-cell')).toBe(12);
    expect(first.minutes('to-cell', 'from-cell')).toBe(12);
    expect(asked).toBe(1);

    const pair = (await travelRows(seeded.first.businessId)).filter(
      (row) => row.from_key === '52.95,-1.16' || row.from_key === '53.10,-1.16',
    );
    expect(pair).toEqual([
      { from_key: '52.95,-1.16', to_key: '53.10,-1.16', minutes: 12, source: 'osrm' },
      { from_key: '53.10,-1.16', to_key: '52.95,-1.16', minutes: 12, source: 'osrm' },
    ]);

    const again = await inFirst((scope) => driveMinutes(scope, places, { provider, persist: true }));
    expect(again.minutes('from-cell', 'to-cell')).toBe(12);
    expect(asked).toBe(1);
    expect(
      (await travelRows(seeded.first.businessId)).filter((row) => row.from_key === '52.95,-1.16'),
    ).toHaveLength(1);

    const events = await t.admin<{
      payload: { fromKey: string; toKey: string; minutes: number; source: string };
    }>(
      `select payload from events
       where business_id = $1 and type = 'travel.recorded' and payload->>'fromKey' = '52.95,-1.16'`,
      [seeded.first.businessId],
    );
    expect(events.map((event) => event.payload)).toEqual([
      { fromKey: '52.95,-1.16', toKey: '53.10,-1.16', minutes: 12, source: 'osrm' },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/NG1 1AA|Test Street/);
  });

  it('never stores an estimate, so a self-hosted table configured later still measures the pair', async () => {
    const places = [
      { id: 'guess-from', latitude: 52.91, longitude: -1.3 },
      { id: 'guess-to', latitude: 53.02, longitude: -1.3 },
    ];
    const guessed = await inFirst((scope) => driveMinutes(scope, places, { persist: true }));
    expect(guessed.minutes('guess-from', 'guess-to')).toBeGreaterThan(0);
    const stored = () =>
      travelRows(seeded.first.businessId).then((rows) =>
        rows.filter((row) => row.from_key === '52.91,-1.30'),
      );
    expect(await stored()).toEqual([]);

    let asked = 0;
    const osrm: TravelTimeProvider = {
      source: 'osrm',
      async legs(points) {
        asked += 1;
        return points.map((_, row) =>
          points.map((__, column) =>
            row === column ? { minutes: 0, metres: 0 } : { minutes: 19, metres: 9000 },
          ),
        );
      },
    };
    const measured = await inFirst((scope) => driveMinutes(scope, places, { provider: osrm, persist: true }));
    expect(asked).toBe(1);
    expect(measured.minutes('guess-from', 'guess-to')).toBe(19);
    expect(await stored()).toEqual([
      { from_key: '52.91,-1.30', to_key: '53.02,-1.30', minutes: 19, source: 'osrm' },
    ]);
  });

  it('estimates the drive when the self-hosted table is down, and stores nothing', async () => {
    const places = [
      { id: 'down-from', latitude: 52.88, longitude: -1.4 },
      { id: 'down-to', latitude: 52.99, longitude: -1.4 },
    ];
    const down = osrmTravelTime('http://10.0.0.8:5000', async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }));
    const table = await inFirst((scope) => driveMinutes(scope, places, { provider: down, persist: true }));
    const estimate = await inFirst((scope) => driveMinutes(scope, places));
    expect(table.minutes('down-from', 'down-to')).toBe(estimate.minutes('down-from', 'down-to'));
    expect(table.minutes('down-from', 'down-to')).toBeGreaterThan(0);
    expect(
      (await travelRows(seeded.first.businessId)).filter((row) => row.from_key === '52.88,-1.40'),
    ).toEqual([]);
  });

  it('does not store two stops in one sector as a drive, and still estimates the minutes', async () => {
    let asked = 0;
    const provider: TravelTimeProvider = {
      source: 'estimate',
      async legs() {
        asked += 1;
        throw new Error('a same-sector pair is not asked');
      },
    };
    const places = [
      { id: 'door-a', postcode: 'NG1 1AA', latitude: 52.95, longitude: -1.15 },
      { id: 'door-b', postcode: 'NG1 1AB', latitude: 52.96, longitude: -1.15 },
    ];
    const table = await inFirst((scope) => driveMinutes(scope, places, { provider, persist: true }));
    expect(asked).toBe(0);
    expect(table.minutes('door-a', 'door-b')).toBeGreaterThan(0);
    const stored = (await travelRows(seeded.first.businessId)).filter(
      (row) => row.from_key === 'NG1 1' && row.to_key === 'NG1 1',
    );
    expect(stored).toEqual([]);
  });
});

describe('who the job is offered to', () => {
  it('ranks first the handyman the job brings closest to £200, even when he is further away', async () => {
    const skill = newSkill();
    const far = await handyman({ skills: [skill], base: milesNorth(8), radiusMiles: 20 });
    const near = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    const held = await job({ skills: [skill], minutes: 300, location: milesNorth(0.2) });
    await lead(held, far);
    const jobId = await job({ skills: [skill], minutes: 60 });

    const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW));
    expect(ranked[0]?.contractorPartyId).toBe(far);
    expect(ranked.map((c) => c.contractorPartyId)).toEqual([far, near]);
  });

  it('fairness: once diaries are full enough, of two whose days take it equally, the one given a job longest ago is asked first (PRD 15)', async () => {
    // Fairness weighs in only at or above the fill-first threshold; at 0 it always does.
    await fillFirstBelow(0);
    try {
      await fairnessDecides();
    } finally {
      await fillFirstBelow(60);
    }
  });

  it('fill first: while diaries are thin, the handyman whose day the job fills is asked before one who waited longer', async () => {
    const skill = newSkill();
    const busy = await handyman({ skills: [skill], base: milesNorth(1) });
    const idle = await handyman({ skills: [skill], base: milesNorth(1) });
    // He was given a job beside it today; the other has never had one.
    const held = await job({ skills: [skill], minutes: 90, location: milesNorth(0.1) });
    await lead(held, busy);
    const jobId = await job({ skills: [skill], minutes: 60 });
    const order = async () =>
      (await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW))).map((c) => c.contractorPartyId);
    expect(await order()).toEqual([busy, idle]);
    // Shared weights, as when diaries are full: the wait outweighs this modest difference in fit.
    await fillFirstBelow(0);
    try {
      expect(await order()).toEqual([idle, busy]);
    } finally {
      await fillFirstBelow(60);
    }
  });

  it('the floor: a handyman offered nothing for a week is asked first, though another day fits better', async () => {
    for (const [farDays, nearDays, expected] of [
      // Both were offered work within the week: the day decides, as before.
      [2, 3, 'far'],
      // Near's last offer was eight days ago: the floor puts him first.
      [2, 8, 'near'],
    ] as const) {
      const skill = newSkill();
      const far = await handyman({ skills: [skill], base: milesNorth(8), radiusMiles: 20 });
      const near = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
      const held = await job({ skills: [skill], minutes: 300, location: milesNorth(0.2) });
      await lead(held, far);
      await offeredBefore(far, farDays);
      await offeredBefore(near, nearDays);
      const jobId = await job({ skills: [skill], minutes: 60 });
      const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW));
      expect(ranked.map((c) => c.contractorPartyId)).toEqual(expected === 'far' ? [far, near] : [near, far]);
    }
  });

  async function fairnessDecides(): Promise<void> {
    for (const [first, second] of [
      [1, 10],
      [10, 1],
    ] as const) {
      const skill = newSkill();
      const a = await handyman({ skills: [skill], base: milesNorth(1) });
      const b = await handyman({ skills: [skill], base: milesNorth(1) });
      const past = await job({ skills: [skill], minutes: 60 });
      await lead(past, a, { daysAgo: first });
      await lead(past, b, { daysAgo: second });
      const jobId = await job({ skills: [skill], minutes: 60 });
      const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW));
      const waitedLonger = first > second ? a : b;
      expect(ranked.map((c) => c.contractorPartyId)[0]).toBe(waitedLonger);
      expect(ranked.find((c) => c.contractorPartyId === waitedLonger)?.daysSinceLastJob).toBe(10);
    }
  }

  it('fairness never overturns a day the job clearly fits better', async () => {
    const skill = newSkill();
    const far = await handyman({ skills: [skill], base: milesNorth(8), radiusMiles: 20 });
    const near = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    const held = await job({ skills: [skill], minutes: 300, location: milesNorth(0.2) });
    // He was given the job that fills his day today; the other has never had one.
    await lead(held, far);
    const jobId = await job({ skills: [skill], minutes: 60 });
    const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW));
    expect(ranked.map((c) => c.contractorPartyId)).toEqual([far, near]);
  });

  it('rating: of two whose days take it equally, the better rated is asked first, and it is on the offer', async () => {
    for (const [ratingA, ratingB] of [
      [2, 5],
      [5, 2],
    ] as const) {
      const skill = newSkill();
      const a = await handyman({ skills: [skill], base: milesNorth(1), rating: ratingA });
      const b = await handyman({ skills: [skill], base: milesNorth(1), rating: ratingB });
      const jobId = await job({ skills: [skill], minutes: 60 });
      const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW));
      const better = ratingA > ratingB ? a : b;
      expect(ranked[0]).toMatchObject({ contractorPartyId: better, rating: 5, daysSinceLastJob: null });
    }
  });

  it('keeps the nearest handyman when the further day is more than 25 minutes away', async () => {
    const skill = newSkill();
    const far = await handyman({ skills: [skill], base: milesNorth(8), radiusMiles: 20 });
    const near = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    // East of the new job, about ten miles: a different cell from the cached twelve-minute leg.
    const held = await job({
      skills: [skill],
      minutes: 360,
      location: {
        latitude: TEST_CENTRE.latitude,
        longitude: TEST_CENTRE.longitude + 10 / (69.1 * Math.cos((TEST_CENTRE.latitude * Math.PI) / 180)),
      },
    });
    await lead(held, far);
    const jobId = await job({ skills: [skill], minutes: 60 });

    const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW));
    expect(ranked[0]?.contractorPartyId).toBe(near);
  });
});

describe('how full his fortnight is', () => {
  /** Monday 12 October 2026, 08:00 in the UK: ten weekdays in the fortnight, no bank holiday. */
  const MONDAY = new Date('2026-10-12T07:00:00Z');
  const WEEK = { startTime: '09:00', endTime: '18:00' };
  const fortnight = (booked: (day: string) => boolean, now = MONDAY, room = 0) =>
    Array.from({ length: 14 }, (_, i) => {
      const day = addDays('2026-10-12', i);
      const weekend = weekdayOf(day) === 0 || weekdayOf(day) === 6;
      return resolveDay(
        {
          day,
          engaged: true,
          blocked: false,
          typed: null,
          standing: weekend ? null : WEEK,
          taken: booked(day) ? { am: room ? 120 : 240, pm: room ? 0 : 240 } : null,
          between: booked(day) ? { am: room, pm: 0 } : null,
        },
        now,
      );
    });

  it('counts a day booked solid as full, and the days he does not work as nothing', () => {
    const diary = fortnight((day) => day !== '2026-10-23');
    expect(diary.filter((day) => day.offered)).toHaveLength(1);
    expect(forwardUtilisation(diary, [], MONDAY)).toBeCloseTo(0.9);
  });

  it('is empty when nothing is booked, and full when every working day is', () => {
    expect(
      forwardUtilisation(
        fortnight(() => false),
        [],
        MONDAY,
      ),
    ).toBe(0);
    expect(
      forwardUtilisation(
        fortnight(() => true),
        [],
        MONDAY,
      ),
    ).toBe(1);
  });

  // Keeping room in each day: the room between jobs is not work, so it does not make him fuller.
  it('counts the work in a day, not the room kept beside it', () => {
    // Ten working days of eight hours, each holding one two-hour job and 45 minutes kept clear.
    expect(
      forwardUtilisation(
        fortnight(() => true, MONDAY, 45),
        [],
        MONDAY,
      ),
    ).toBeCloseTo(0.25);
  });

  it('does not count a half of today past its cut-off as taken', () => {
    const afternoon = new Date('2026-10-12T15:00:00Z');
    expect(
      forwardUtilisation(
        fortnight(() => false, afternoon),
        [],
        afternoon,
      ),
    ).toBe(0);
  });
});

describe('his suggested day', () => {
  it('shows a booked job on its booked day, and does not take its time twice', async () => {
    const skill = newSkill();
    const partyId = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    const booked = await job({ skills: [skill], minutes: 180, location: milesNorth(0.2) });
    await lead(booked, partyId);
    await inFirst(async (scope) => {
      const held = await holdSlot(
        scope,
        {
          jobId: booked,
          contractorPartyId: partyId,
          day: '2026-10-08',
          slot: 'am',
          minutes: 180,
          by: FIXTURE,
        },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: FIXTURE }, NOW);
    });

    const day = await inFirst((scope) => suggestedDay(scope, partyId, NOW));
    expect(day.day).toBe('2026-10-08');
    expect(day.stops.map((stop) => stop.jobId)).toEqual([booked]);
    // His diary says it is booked, not merely accepted (PRD requirement 19).
    expect(day.stops.map((stop) => stop.booking)).toEqual(['confirmed']);
    expect(day.workMinutes).toBe(180);

    // Thursday has an hour of the morning and the afternoon left: a four-hour job still fits beside it.
    const jobId = await job({ skills: [skill], minutes: 240, location: milesNorth(0.3) });
    const dates = await inFirst((scope) => suggestedDates(scope, jobId, NOW));
    expect(dates.find((date) => date.day === '2026-10-08')).toMatchObject({ grouped: true });
  });
});

describe('today after the morning has closed', () => {
  it('starts his day after lunch, not at nine', async () => {
    const skill = newSkill();
    const partyId = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    await lead(await job({ skills: [skill], minutes: 60, location: milesNorth(0.2) }), partyId);
    // 13:30 in the UK: the morning is shut, the afternoon still open.
    const afterNoon = new Date('2026-10-06T12:30:00Z');
    const day = await inFirst((scope) => suggestedDay(scope, partyId, afterNoon));
    expect(day.day).toBe('2026-10-06');
    expect(day.stops.map((stop) => stop.startAt)).toEqual(['2026-10-06T13:00:00.000Z']);
  });

  it('starts no earlier than now, in the morning or the afternoon', async () => {
    for (const [now, start] of [
      // 10:45 in the UK: the morning is open, but nine o'clock has gone.
      ['2026-10-06T09:45:00Z', '2026-10-06T09:45:00.000Z'],
      // 14:40 in the UK: the morning is shut and the afternoon is under way.
      ['2026-10-06T13:40:00Z', '2026-10-06T13:40:00.000Z'],
    ] as const) {
      const skill = newSkill();
      const partyId = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
      await lead(await job({ skills: [skill], minutes: 60, location: milesNorth(0.2) }), partyId);
      const day = await inFirst((scope) => suggestedDay(scope, partyId, new Date(now)));
      expect(day.day, now).toBe('2026-10-06');
      expect(
        day.stops.map((stop) => stop.startAt),
        now,
      ).toEqual([start]);
    }
  });
});

describe('a booked morning after he narrows the day', () => {
  it('keeps the booking whole, and the day still takes work beside it', async () => {
    const skill = newSkill();
    const partyId = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    const booked = await job({ skills: [skill], minutes: 240, location: milesNorth(0.2) });
    await lead(booked, partyId);
    await inFirst(async (scope) => {
      const held = await holdSlot(
        scope,
        {
          jobId: booked,
          contractorPartyId: partyId,
          day: '2026-10-07',
          slot: 'am',
          minutes: 240,
          by: FIXTURE,
        },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: FIXTURE }, NOW);
      await setTypedDay(
        scope,
        { partyId, day: '2026-10-07', isAvailable: true, startTime: '10:00', endTime: '18:00', by: FIXTURE },
        NOW,
      );
    });

    const day = await inFirst((scope) => suggestedDay(scope, partyId, NOW));
    expect(day.day).toBe('2026-10-07');
    expect(day.withinDriveLimit).toBe(true);
    expect(day.stops.map(({ jobId, startAt }) => ({ jobId, startAt }))).toEqual([
      { jobId: booked, startAt: '2026-10-07T08:00:00.000Z' },
    ]);

    const jobId = await job({ skills: [skill], minutes: 120, location: milesNorth(0.3) });
    await lead(jobId, partyId);
    const dates = await inFirst((scope) => suggestedDates(scope, jobId, NOW));
    expect(dates.find((date) => date.day === '2026-10-07')).toMatchObject({ grouped: true });
  });
});

describe('an afternoon booking', () => {
  it('starts after lunch, with his other work kept in the morning', async () => {
    const skill = newSkill();
    const partyId = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    const booked = await job({ skills: [skill], minutes: 120, location: milesNorth(0.2) });
    const free = await job({ skills: [skill], minutes: 120, location: milesNorth(0.25) });
    await lead(booked, partyId);
    await lead(free, partyId);
    await inFirst(async (scope) => {
      const held = await holdSlot(
        scope,
        {
          jobId: booked,
          contractorPartyId: partyId,
          day: '2026-10-09',
          slot: 'pm',
          minutes: 120,
          by: FIXTURE,
        },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: FIXTURE }, NOW);
    });

    const day = await inFirst((scope) => suggestedDay(scope, partyId, NOW));
    expect(day.day).toBe('2026-10-09');
    expect(day.stops.map(({ jobId, startAt }) => ({ jobId, startAt }))).toEqual([
      { jobId: free, startAt: '2026-10-09T08:00:00.000Z' },
      { jobId: booked, startAt: '2026-10-09T13:00:00.000Z' },
    ]);
  });
});

describe('a routing table that does not answer', () => {
  it('is waited for once in a match, and every other candidate is estimated', async () => {
    const skill = newSkill();
    const first = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    const second = await handyman({ skills: [skill], base: milesNorth(2), radiusMiles: 15 });
    await lead(await job({ skills: [skill], minutes: 120, location: milesNorth(3) }), first);
    await lead(await job({ skills: [skill], minutes: 120, location: milesNorth(4) }), second);
    const jobId = await job({ skills: [skill], minutes: 60 });

    let asked = 0;
    const hangs: TravelTimeProvider = {
      source: 'osrm',
      legs(_points, deadline) {
        asked += 1;
        return new Promise((_, reject) => deadline?.addEventListener('abort', () => reject(deadline.reason)));
      },
    };
    const ranked = await inFirst((scope) =>
      routedDayMatch(scope, { jobId }, NOW, { provider: hangs, deadline: AbortSignal.timeout(100) }),
    );
    expect(ranked.map((candidate) => candidate.contractorPartyId).sort()).toEqual([first, second].sort());
    expect(asked).toBe(1);
  });
});

describe('a routing table that is not ours', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await inFirst((scope) => setAllocationSetting(scope, 'allocation.strategy', 'as_built', FIXTURE));
  });

  it('is never asked, and the offer and the dates go ahead on the estimate', async () => {
    // As built asks no table at all, so only a packer strategy reaches the check on whose table it is.
    await inFirst((scope) => setAllocationSetting(scope, 'allocation.strategy', 'full_days', FIXTURE));
    vi.stubEnv('HANDY_OSRM_URL', 'https://osrm.handy.example');
    const fetch = vi.spyOn(globalThis, 'fetch');
    const skill = newSkill();
    const first = await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    const second = await handyman({ skills: [skill], base: milesNorth(2), radiusMiles: 15 });
    await lead(await job({ skills: [skill], minutes: 120, location: milesNorth(3) }), first);
    await lead(await job({ skills: [skill], minutes: 120, location: milesNorth(4) }), second);
    const jobId = await job({ skills: [skill], minutes: 60 });

    const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW));
    expect(ranked.length).toBeGreaterThan(0);
    expect((await inFirst((scope) => suggestedDates(scope, jobId, NOW))).length).toBeGreaterThan(0);
    expect((await inFirst((scope) => suggestedDay(scope, first, NOW))).stops.length).toBeGreaterThan(0);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});

/**
 * The road-times step (STRATEGY.md, booking engine step 6): our own table answers only
 * while a packer strategy is on. As built, the drive stays the straight-line estimate whatever
 * `HANDY_OSRM_URL` names, and switching back to as built reads every drive as before.
 */
describe('our own road table and the allocation strategy', () => {
  const TABLE = 'http://10.0.0.8:5000';
  // Sherwood and the city's south-west edge: 2.6 miles apart on a straight line, seven minutes at 22 mph.
  const PLACES = [
    { id: 'sherwood', latitude: 52.9867, longitude: -1.1462 },
    { id: 'lenton', latitude: 52.95, longitude: -1.16 },
  ];
  const strategy = (value: string) =>
    inFirst((scope) => setAllocationSetting(scope, 'allocation.strategy', value, FIXTURE));
  const table = () => {
    const asked = vi.fn(
      async (_url: string) =>
        new Response(
          JSON.stringify({
            code: 'Ok',
            durations: [
              [0, 1260],
              [1320, 0],
            ],
            distances: [
              [0, 9000],
              [9100, 0],
            ],
          }),
        ),
    );
    vi.stubGlobal('fetch', asked);
    vi.stubEnv('HANDY_OSRM_URL', TABLE);
    return asked;
  };
  const read = () => inFirst((scope) => driveMinutes(scope, PLACES, { persist: true }));
  const both = (drive: Awaited<ReturnType<typeof read>>) => [
    drive.minutes('sherwood', 'lenton'),
    drive.minutes('lenton', 'sherwood'),
  ];
  const cached = () => travelRows(seeded.first.businessId);

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await strategy('as_built');
  });

  it('is never asked as built, whatever HANDY_OSRM_URL names: the drive is the estimate', async () => {
    const asked = table();
    await strategy('as_built');
    expect(both(await read())).toEqual([7, 7]);
    expect(asked).not.toHaveBeenCalled();
  });

  it('is asked once under a packer strategy, with one-kilometre cells only, and keeps nothing', async () => {
    const asked = table();
    const before = await cached();
    await strategy('full_days');
    expect(both(await read())).toEqual([21, 22]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0]![0]).toBe(
      `${TABLE}/table/v1/driving/-1.15,52.99;-1.16,52.95?annotations=duration,distance`,
    );
    expect(await cached()).toEqual(before);
  });

  it('reads the estimate again once switched back to as built, and asks nothing more', async () => {
    const asked = table();
    await strategy('full_days');
    await read();
    await strategy('as_built');
    expect(both(await read())).toEqual([7, 7]);
    expect(asked).toHaveBeenCalledTimes(1);
  });
});

describe('the dates a customer is shown', () => {
  it('offers the grouped day before the empty one', async () => {
    const skill = newSkill();
    const far = await handyman({ skills: [skill], base: milesNorth(8), radiusMiles: 20 });
    await handyman({ skills: [skill], base: milesNorth(1), radiusMiles: 15 });
    // Tuesday morning only, so the six-hour job cannot sit on it and packs onto Wednesday.
    await inFirst((scope) =>
      setTypedDay(
        scope,
        {
          partyId: far,
          day: '2026-10-06',
          isAvailable: true,
          startTime: '09:00',
          endTime: '13:00',
          by: FIXTURE,
        },
        NOW,
      ),
    );
    const held = await job({ skills: [skill], minutes: 360, location: milesNorth(0.2) });
    await lead(held, far);
    const jobId = await job({ skills: [skill], minutes: 60 });

    const dates = await inFirst((scope) => suggestedDates(scope, jobId, NOW));
    expect(dates[0]).toMatchObject({
      day: '2026-10-07',
      grouped: true,
      aimGapPence: 2500,
      payPence: 17500,
    });
    expect(dates[1]).toMatchObject({ day: '2026-10-06', grouped: false, aimGapPence: 17500 });
  });
  it('reads the diary of the handyman who holds the job, not the matcher’s first choice', async () => {
    const skill = newSkill();
    await handyman({ skills: [skill], base: milesNorth(0.5), radiusMiles: 15 });
    const fridays = await handyman({ skills: [skill], base: milesNorth(6), radiusMiles: 20, days: [5] });
    const jobId = await job({ skills: [skill], minutes: 60 });
    const unheld = await inFirst((scope) => suggestedDates(scope, jobId, NOW));
    expect(unheld.some((date) => new Date(date.day).getUTCDay() !== 5)).toBe(true);

    await lead(jobId, fridays);
    const dates = await inFirst((scope) => suggestedDates(scope, jobId, NOW));
    expect(dates.length).toBeGreaterThan(0);
    expect(dates.every((date) => new Date(date.day).getUTCDay() === 5)).toBe(true);
  });
});

describe('day settings that cannot be read', () => {
  it('keeps the defaults when a stored aim is not a number and an outside provider is named', async () => {
    await inFirst(async (scope) => {
      for (const [key, value] of [
        ['routing.day_aim_pence', 'lots'],
        ['routing.outside_provider', 'google'],
      ] as const) {
        await writeSetting(scope, { key, value, by: FIXTURE });
      }
    });
    const settings = await inFirst((scope) => readDayPlanSettings(scope));
    expect(settings).toEqual({
      dayAimPence: 20_000,
      maxDriveMinutes: 25,
      groupedDaysFirst: true,
      outsideProvider: 'none',
      newDayCostMinutes: 40,
    });
  });
});

describe('customer timeframe in routed days', () => {
  it('ranks preferred days while retaining and packing availability after the preference', async () => {
    const skill = newSkill();
    const near = await handyman({ skills: [skill], base: milesNorth(1), days: [3] });
    const soon = await handyman({ skills: [skill], base: milesNorth(3), days: [2] });
    const jobId = await job({ skills: [skill], minutes: 60 });
    const timing = async (urgency: 'urgent' | 'by_date', byDate: string | null) =>
      inFirst(async (scope) => {
        await scope.tx
          .update(schema.jobs)
          .set({ customerTimeframe: { urgency, byDate, label: 'invented preference' } })
          .where(eq(schema.jobs.id, jobId));
        await appendEvent(scope, {
          type: 'job.customer_timeframe_recorded',
          actor: FIXTURE,
          subjectId: jobId,
          payload: {},
          idempotencyKey: `test:timeframe:${jobId}:${urgency}:${byDate}`,
        });
      });
    await timing('urgent', null);
    const ranked = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW, { persist: false }));
    expect(ranked.map((candidate) => candidate.contractorPartyId)).toEqual([soon, near]);
    await timing('by_date', '2026-10-06');
    const dates = await inFirst((scope) => suggestedDates(scope, jobId, NOW));
    expect(dates[0]?.day).toBe('2026-10-06');
    expect(dates.some((date) => date.day > '2026-10-06')).toBe(true);
    await timing('by_date', '2026-10-05');
    const later = await inFirst((scope) => routedDayMatch(scope, { jobId }, NOW, { persist: false }));
    expect(later.map((candidate) => candidate.contractorPartyId).sort()).toEqual([near, soon].sort());
    await lead(jobId, near);
    const lateDates = await inFirst((scope) => suggestedDates(scope, jobId, NOW));
    expect(lateDates.length).toBeGreaterThan(0);
    expect(lateDates.every((date) => date.day > '2026-10-05')).toBe(true);
    const plan = await inFirst((scope) => suggestedDay(scope, near, NOW));
    expect(plan.day).toBe('2026-10-07');
    expect(plan.stops.map((stop) => stop.jobId)).toContain(jobId);
  });
});
