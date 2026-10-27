/**
 * Suggested days for the quote's date tiers on a database, ordered by a recorded vroom-express answer
 * (`fixtures/vroom-solution.json`) and, without one, by the estimate. Every day is one the one
 * resolver offers. Fakes only. No network.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { confirmBooking, holdSlot, setStandingDay, type SlotType } from '@handy-os/scheduling';
import recorded from './fixtures/vroom-solution.json' with { type: 'json' };
import { suggestSlots, type SuggestSlotsInput } from './suggest-slots';
import { addTestHandyman, addTestJob, milesNorth } from './testing';
import type { TravelTimeProvider } from './travel';
import { vroomRouting, type VroomFetch, type VroomProblem } from './vroom';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Monday 9 November 2026, 09:00 in the UK. The window opens on Tuesday 10th. */
const NOW = new Date('2026-11-09T09:00:00Z');
const FIXTURE = systemActor('test');

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

async function leadJob(
  partyId: string,
  job: { id?: string; minutes: number; postcode?: string; north: number },
  day: string,
  slot: SlotType | null,
): Promise<string> {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    ...(job.id ? { id: job.id } : {}),
    skills: ['carpentry'],
    minutes: job.minutes,
    location: milesNorth(job.north),
    ...(job.postcode ? { postcode: job.postcode } : {}),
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
    if (slot) {
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: partyId, day, slot, minutes: job.minutes, by: FIXTURE },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: FIXTURE }, NOW);
    }
  });
  return jobId;
}

/**
 * His week: Tuesday has an hour's job four miles north of town, Wednesday is booked solid,
 * Thursday is free, Friday has an hour's job in NG9 just north of town, and he does not work
 * Saturdays. The new job is half a mile north.
 */
async function hisWeek(): Promise<string> {
  const partyId = await addTestHandyman(t.db, seeded.first, {
    skills: ['carpentry'],
    base: milesNorth(1),
    radiusMiles: 15,
    now: NOW,
  });
  await leadJob(partyId, { minutes: 60, north: 4 }, '2026-11-10', 'am');
  await leadJob(partyId, { minutes: 480, north: 2 }, '2026-11-11', 'full_day');
  await leadJob(partyId, { minutes: 60, north: 0.3, postcode: 'NG9 2AB' }, '2026-11-13', 'am');
  return partyId;
}

const input = (partyId: string, tier: SuggestSlotsInput['tier']): SuggestSlotsInput => ({
  handymanPartyId: partyId,
  place: { postcode: 'NG7 1AA', ...milesNorth(0.5) },
  tier,
  windowDays: 5,
  jobMinutes: 90,
});

/** The sidecar, answering only a problem it was recorded answering, and what it was asked. */
function recordedVroom(baseUrl = 'http://vroom.railway.internal:3000') {
  const asked: VroomProblem[] = [];
  const fetch: VroomFetch = async (_url, init) => {
    const problem = JSON.parse(init.body) as VroomProblem;
    asked.push(problem);
    const exchange = recorded.exchanges.find((e) => isDeepStrictEqual(e.request, problem));
    if (!exchange) throw new Error(`no recorded vroom-express answer for ${init.body}`);
    return { ok: true, status: 200, json: async () => exchange.response };
  };
  return { vroom: vroomRouting(baseUrl, fetch), asked };
}

const hisWeekRequest = recorded.exchanges.find((e) => e.name === 'his-week')!.request;

describe('suggested days for a tier', () => {
  it('offers only days the resolver offers, and Flex puts the day that adds least drive first', async () => {
    const partyId = await hisWeek();
    const { vroom, asked } = recordedVroom();
    const flex = await inFirst((scope) => suggestSlots(scope, input(partyId, 'flex'), NOW, { vroom }));

    // One problem for the window: two vehicles a day, each existing job twice, the new job once a day.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.vehicles).toHaveLength(6);
    expect(asked[0]!.jobs).toHaveLength(7);
    expect(asked[0]!.matrices.car.durations).toHaveLength(4);
    expect(asked[0]).toEqual(hisWeekRequest);
    expect(JSON.stringify(asked[0])).not.toMatch(/NG7|NG9|latitude|longitude/);

    expect(flex.source).toBe('vroom');
    // Fill first: Thursday adds the least drive, but it is a day he has no work on, which counts as
    // forty minutes more; Tuesday, where he already works, comes before it.
    expect(flex.days.map((day) => [day.date, day.addedDriveMinutes])).toEqual([
      ['2026-11-13', 0],
      ['2026-11-10', 3],
      ['2026-11-12', 2],
    ]);
    // Wednesday is booked solid and Saturday is not a working day.
    expect(flex.days.map((day) => day.date)).not.toContain('2026-11-11');
    expect(flex.days.map((day) => day.date)).not.toContain('2026-11-14');
    expect(flex.days[0]).toMatchObject({
      slot: 'pm',
      jobsThatDay: 1,
      routeReason: "Fri 13 Nov: 1 job already nearby in NG9, adds about 0 minutes' drive",
    });
    expect(flex.days[1]).toMatchObject({ jobsThatDay: 1 });
    expect(flex.days[2]!.routeReason).toMatch(/^Thu 12 Nov: a free day, about \d+ minutes? from his base$/);
    expect(flex.days.every((day) => !/£|\d+p\b/.test(day.routeReason))).toBe(true);
  });

  it('lists Pick a Day in date order, for the customer to choose', async () => {
    const partyId = await hisWeek();
    const { vroom } = recordedVroom();
    const pick = await inFirst((scope) => suggestSlots(scope, input(partyId, 'pick_a_day'), NOW, { vroom }));
    expect(pick.days.map((day) => day.date)).toEqual(['2026-11-10', '2026-11-12', '2026-11-13']);
  });

  it('estimates the drive on this machine with no sidecar, or when the sidecar fails', async () => {
    const partyId = await hisWeek();
    const estimated = await inFirst((scope) => suggestSlots(scope, input(partyId, 'relax'), NOW));
    expect(estimated.source).toBe('estimate');
    // Friday's job is on the way out of town; Tuesday's is four miles north, past the new one.
    expect(estimated.days[0]!.date).toBe('2026-11-13');
    expect(estimated.days.map((day) => day.date).sort()).toEqual(['2026-11-10', '2026-11-12', '2026-11-13']);

    const failing = vroomRouting('http://127.0.0.1:3000', async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }));
    const fellBack = await inFirst((scope) =>
      suggestSlots(scope, input(partyId, 'relax'), NOW, { vroom: failing }),
    );
    expect(fellBack.source).toBe('estimate');
    expect(fellBack.days).toEqual(estimated.days);
  });

  it('scores feasible visit orders and sends booking and candidate half windows to VROOM', async () => {
    const matrix = [
      [0, 10, 14, 14],
      [10, 0, 10, 10],
      [14, 10, 0, 20],
      [14, 10, 20, 0],
    ];
    const provider: TravelTimeProvider = {
      source: 'estimate',
      legs: async (points) =>
        points.map((from) =>
          points.map((to) => {
            const row = [0, 1, 2, 3].findIndex(
              (n) => Math.abs(milesNorth(n).latitude - from.latitude) < 0.000001,
            );
            const column = [0, 1, 2, 3].findIndex(
              (n) => Math.abs(milesNorth(n).latitude - to.latitude) < 0.000001,
            );
            return { minutes: matrix[row]![column]!, metres: 100 };
          }),
        ),
    };
    for (const [bookedSlot, bookedMinutes] of [
      ['am', 60],
      ['pm', 60],
      ['am', 180],
      ['pm', 180],
    ] as const) {
      const partyId = await addTestHandyman(t.db, seeded.first, {
        skills: ['carpentry'],
        days: [2],
        base: milesNorth(0),
        now: NOW,
      });
      await leadJob(partyId, { minutes: bookedMinutes, north: 1 }, '2026-11-10', bookedSlot);
      await leadJob(partyId, { minutes: 60, north: 2 }, '2026-11-10', null);
      const request = {
        ...input(partyId, 'flex'),
        place: { ...milesNorth(3) },
        windowDays: 1,
        jobMinutes: 60,
      };
      for (const tier of ['pick_a_day', 'flex', 'relax'] as const) {
        const result = await inFirst((scope) => suggestSlots(scope, { ...request, tier }, NOW, { provider }));
        expect(result.days).toHaveLength(1);
        expect(result.days[0]).toMatchObject({
          slot: bookedSlot === 'am' ? 'pm' : 'am',
          addedDriveMinutes: 20,
        });
        expect(result.days[0]!.routeReason).toContain("adds about 20 minutes' drive");
      }
      const { vroom, asked } = recordedVroom('http://127.0.0.1:3000');
      const routed = await inFirst((scope) => suggestSlots(scope, request, NOW, { provider, vroom }));
      expect(routed.source).toBe('vroom');
      expect(routed.days[0]!.addedDriveMinutes).toBe(20);
      expect(asked).toHaveLength(1);
      const problem = asked[0]!;
      const bookedWindow =
        bookedSlot === 'am'
          ? [[9 * 3600, 13 * 3600 - bookedMinutes * 60]]
          : [[14 * 3600, 18 * 3600 - bookedMinutes * 60]];
      for (const id of [1, 1001])
        expect(problem.jobs.find((job) => job.id === id)!.time_windows).toEqual(bookedWindow);
      const selectedWindow = bookedSlot === 'am' ? [[14 * 3600, 17 * 3600]] : [[9 * 3600, 12 * 3600]];
      expect(problem.jobs.find((job) => job.id === 1000)!.time_windows).toEqual(selectedWindow);
      for (const id of [2, 1002])
        expect(problem.jobs.find((job) => job.id === id)!.time_windows).toEqual(selectedWindow);
      const a = problem.jobs.find((job) => job.id === 1)!.location_index;
      const b = problem.jobs.find((job) => job.id === 2)!.location_index;
      const base = problem.vehicles[0]!.start_index;
      const travel = problem.matrices.car.durations;
      expect((travel[base]![a]! + travel[a]![b]! + travel[b]![base]!) / 60).toBe(34);
    }
  });

  it('sends VROOM his own morning and afternoon when his day is not the standard one', async () => {
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: ['carpentry'],
      days: [2],
      base: milesNorth(0),
      now: NOW,
    });
    // An 08:00 to 17:00 Tuesday: a morning to 13:00 and an afternoon from 13:00 (captain, 25 Oct 2026).
    await inFirst((scope) =>
      setStandingDay(
        scope,
        { partyId, dayOfWeek: 2, startTime: '08:00', endTime: '17:00', isActive: true, by: FIXTURE },
        new Date(NOW.getTime() - 60_000),
      ),
    );
    await leadJob(partyId, { minutes: 60, north: 1 }, '2026-11-10', 'am');
    const { vroom, asked } = recordedVroom('http://127.0.0.1:3000');
    await inFirst((scope) =>
      suggestSlots(
        scope,
        { ...input(partyId, 'flex'), place: { ...milesNorth(3) }, windowDays: 1, jobMinutes: 60 },
        NOW,
        { vroom },
      ),
    );
    const problem = asked[0]!;
    expect(problem.jobs.find((job) => job.id === 1)!.time_windows).toEqual([[8 * 3600, 12 * 3600]]);
    expect(problem.jobs.find((job) => job.id === 1000)!.time_windows).toEqual([[13 * 3600, 16 * 3600]]);
  });

  it('checks both half-day placements beside a booking and unbooked lead work', async () => {
    for (const bookedSlot of ['am', 'pm'] as const) {
      const partyId = await addTestHandyman(t.db, seeded.first, {
        skills: ['carpentry'],
        days: [2],
        base: milesNorth(0.2),
        now: NOW,
      });
      await leadJob(partyId, { minutes: 60, north: 0.2 }, '2026-11-10', bookedSlot);
      await leadJob(partyId, { minutes: 180, north: 0.2 }, '2026-11-10', null);
      for (const tier of ['pick_a_day', 'flex', 'relax'] as const) {
        const { vroom, asked } = recordedVroom();
        const crowded = await inFirst((scope) =>
          suggestSlots(
            scope,
            {
              ...input(partyId, tier),
              place: { ...milesNorth(0.2) },
              windowDays: 1,
              jobMinutes: 210,
            },
            NOW,
            { vroom },
          ),
        );
        expect(crowded.days).toEqual([]);
        expect(asked).toEqual([]);
        const fits = await inFirst((scope) =>
          suggestSlots(
            scope,
            {
              ...input(partyId, tier),
              place: { ...milesNorth(0.2) },
              windowDays: 1,
              jobMinutes: 60,
            },
            NOW,
          ),
        );
        expect(fits.days).toHaveLength(1);
        expect(fits.days[0]).toMatchObject({
          date: '2026-11-10',
          slot: bookedSlot === 'am' ? 'pm' : 'am',
          jobsThatDay: 2,
        });
      }
    }
  });

  it('returns bookable halves for a short insertion beside a digit-prefixed lead job', async () => {
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: ['carpentry'],
      days: [2],
      base: milesNorth(0.2),
      now: NOW,
    });
    await leadJob(
      partyId,
      { id: '01234567-89ab-4cde-8fab-0123456789ab', minutes: 180, north: 0.2 },
      '2026-11-10',
      null,
    );
    for (const tier of ['pick_a_day', 'flex', 'relax'] as const) {
      for (const minutes of [120, 240]) {
        const result = await inFirst((scope) =>
          suggestSlots(
            scope,
            {
              ...input(partyId, tier),
              place: { ...milesNorth(0.2) },
              windowDays: 1,
              jobMinutes: minutes,
            },
            NOW,
          ),
        );
        expect(result.days).toHaveLength(1);
        expect(result.days[0]).toMatchObject({ date: '2026-11-10', slot: 'am' });
      }
    }
    const result = await inFirst((scope) =>
      suggestSlots(
        scope,
        {
          ...input(partyId, 'flex'),
          place: { ...milesNorth(0.2) },
          windowDays: 1,
          jobMinutes: 120,
        },
        NOW,
      ),
    );
    const candidateId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      skills: ['carpentry'],
      minutes: 120,
      location: milesNorth(0.2),
    });
    const day = result.days[0]!;
    const held = await inFirst((scope) =>
      holdSlot(
        scope,
        {
          jobId: candidateId,
          contractorPartyId: partyId,
          day: day.date,
          slot: day.slot,
          minutes: 120,
          by: FIXTURE,
        },
        NOW,
      ),
    );
    expect(held).toMatchObject({ slot: day.slot });
  });

  it('derives a full-day slot when the inserted job spans both halves', async () => {
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: ['carpentry'],
      days: [2],
      base: milesNorth(0.2),
      now: NOW,
    });
    await leadJob(partyId, { minutes: 180, north: 0.2 }, '2026-11-10', null);
    const result = await inFirst((scope) =>
      suggestSlots(
        scope,
        {
          ...input(partyId, 'flex'),
          place: { ...milesNorth(0.2) },
          windowDays: 1,
          jobMinutes: 270,
        },
        NOW,
      ),
    );
    expect(result.days).toHaveLength(1);
    expect(result.days[0]).toMatchObject({ slot: 'full_day', jobsThatDay: 1 });
  });

  it('suggests nothing for a job longer than a working day, or a window with no room', async () => {
    const partyId = await hisWeek();
    const long = await inFirst((scope) =>
      suggestSlots(scope, { ...input(partyId, 'flex'), jobMinutes: 600 }, NOW),
    );
    expect(long.days).toEqual([]);
    // Only Wednesday, which is booked solid.
    const full = await inFirst((scope) =>
      suggestSlots(scope, { ...input(partyId, 'flex'), startOffsetDays: 2, windowDays: 1 }, NOW),
    );
    expect(full.days).toEqual([]);
  });
});
