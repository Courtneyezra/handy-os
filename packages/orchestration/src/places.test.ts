/**
 * The one placer (HAO-1822, part 3): `placesFor` is null while `allocation.strategy` is `as_built`, and
 * once on it answers who may take the job, each date's best handyman and the places they give, with
 * the booking check and the day timeline applied. Invented handymen and jobs on a throwaway database.
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { confirmBooking, holdSlot, type LatLng } from '@handy-os/scheduling';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { driveMinutes } from './travel';
import { placesFor } from './places';
import { vetHandyman } from './picks';
import { setAllocationSetting } from './settings';
import { addTestHandyman, addTestJob, milesNorth, TEST_CENTRE } from './testing';

/** Monday 9 November 2026, 09:00 in the UK (GMT). */
const NOW = new Date('2026-11-09T09:00:00Z');
const THURSDAY = '2026-11-12';
const BY = systemActor('places-test');
const SHERWOOD: LatLng = { latitude: 52.9867, longitude: -1.1462 };
const NEW_JOB: LatLng = { latitude: 52.99, longitude: -1.14 };

let t: TestDatabase;
let business: SeededBusiness;
const inBusiness = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
const strategy = (value: string) =>
  inBusiness((scope) => setAllocationSetting(scope, 'allocation.strategy', value, BY));
const people = { ann: '', bea: '' };
let newJob = '';

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  const add = async (name: string, base: LatLng) => {
    const partyId = await addTestHandyman(t.db, business, {
      skills: ['carpentry'],
      base,
      radiusMiles: 20,
      now: NOW,
      displayName: name,
    });
    await inBusiness((scope) =>
      vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW),
    );
    return partyId;
  };
  people.ann = await add('Ann', TEST_CENTRE);
  people.bea = await add('Bea', milesNorth(6));
  const job = (place: LatLng, postcode: string, minutes: number) =>
    addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['carpentry'],
      minutes,
      location: place,
      postcode,
    });
  // Bea holds a paid Thursday morning in Sherwood, a few hundred metres from the new job.
  const booked = await job(SHERWOOD, 'NG5 1AA', 90);
  await inBusiness(async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId: booked,
      contractorPartyId: people.bea,
      offerId: null,
      role: 'lead',
      assignedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: id,
      payload: { jobId: booked, contractorPartyId: people.bea, role: 'lead' },
      idempotencyKey: `places-test:assignment:${id}`,
      occurredAt: NOW,
      jobId: booked,
      partyId: people.bea,
    });
    const held = await holdSlot(
      scope,
      { jobId: booked, contractorPartyId: people.bea, day: THURSDAY, slot: 'am', minutes: 90, by: BY },
      NOW,
    );
    await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, NOW);
  });
  newJob = await job(NEW_JOB, 'NG5 2AB', 60);
}, 300_000);
afterAll(() => t?.close());

describe('placesFor', () => {
  it('answers null while allocation.strategy is as_built, so every caller keeps its own order', async () => {
    await strategy('as_built');
    expect(await inBusiness((scope) => placesFor(scope, newJob, { now: NOW }))).toBeNull();
  });

  it('puts the handyman already working nearby first on that Thursday afternoon, and names him for the date', async () => {
    await strategy('full_days');
    const placed = await inBusiness((scope) =>
      placesFor(scope, newJob, {
        now: NOW,
        window: { onDay: THURSDAY, slot: 'pm', accept: 'pm', minutes: 60 },
      }),
    );
    expect(placed?.strategy).toBe('full_days');
    expect(placed?.handymen.map((h) => h.partyId)).toEqual([people.bea, people.ann]);
    expect(placed?.dates.map((d) => [d.day, d.partyId])).toEqual([[THURSDAY, people.bea]]);
  });

  it('gives no place in the morning Bea has paid for: she is not the pick for it', async () => {
    await strategy('full_days');
    const placed = await inBusiness((scope) =>
      placesFor(scope, newJob, {
        now: NOW,
        window: { onDay: THURSDAY, slot: 'am', accept: 'am', minutes: 60 },
      }),
    );
    expect(placed?.fits.get(people.bea)?.places).toEqual([]);
    expect(placed?.dates.map((d) => d.partyId)).toEqual([people.ann]);
  });

  it('weighs only the one handyman named, as a claim by him does', async () => {
    await strategy('full_days');
    const placed = await inBusiness((scope) =>
      placesFor(scope, newJob, {
        now: NOW,
        only: people.ann,
        window: { onDay: THURSDAY, slot: 'pm', accept: 'pm' },
      }),
    );
    expect(placed?.handymen.map((h) => h.partyId)).toEqual([people.ann]);
  });

  it('routes only the nearest by base: Ann, two miles off in the city centre, before Bea four miles off', async () => {
    await strategy('full_days');
    const placed = await inBusiness((scope) =>
      placesFor(scope, newJob, { now: NOW, limit: 1, window: { onDay: THURSDAY, slot: 'pm', accept: 'pm' } }),
    );
    expect(placed?.handymen.map((h) => h.partyId)).toEqual([people.ann]);
  });
});

/** Part 6, our own road table: configured by `HANDY_OSRM_URL` and asked through `driveMinutes` with one-kilometre cells. */
describe('our own road table', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const PLACES = [
    { id: 'a', latitude: 52.9867, longitude: -1.1462 },
    { id: 'b', latitude: 52.95, longitude: -1.16 },
  ];
  const road = () => {
    const asked = vi.fn(async (url: string) => {
      void url;
      return new Response(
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
      );
    });
    vi.stubGlobal('fetch', asked);
    vi.stubEnv('HANDY_OSRM_URL', 'http://osrm.railway.internal:5000');
    return asked;
  };

  it('is asked once, with one-kilometre cells only, and gives the table minutes', async () => {
    const asked = road();
    const drive = await inBusiness((scope) => driveMinutes(scope, PLACES, { persist: false }));
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0]![0]).toBe(
      'http://osrm.railway.internal:5000/table/v1/driving/-1.15,52.99;-1.16,52.95?annotations=duration,distance',
    );
    expect([drive.minutes('a', 'b'), drive.minutes('b', 'a')]).toEqual([21, 22]);
  });
});
