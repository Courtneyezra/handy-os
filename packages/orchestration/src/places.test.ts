/**
 * The one placer (HAO-1822, part 3): `placesFor` is null while `allocation.strategy` is `as_built`, and
 * once on it answers who may take the job, each date's best handyman and the places they give, with
 * the booking check and the day timeline applied. Invented handymen and jobs on a throwaway database.
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { confirmBooking, holdSlot, type LatLng } from '@handy-os/scheduling';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { packerFits } from './day';
import { placesFor } from './places';
import { vetHandyman } from './picks';
import { readDayPlanSettings, setAllocationSetting, setOutsideRoutingProvider } from './settings';
import type { TrafficCheck } from './traffic';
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

/**
 * Part 6, the traffic check (HAO-876's answer: our own road times choose, Google's traffic times check
 * each booked day). Bea's paid Thursday morning is in Sherwood; the new job is a few hundred metres away.
 */
describe('the traffic check of a booked day', () => {
  const outside = (value: string) => inBusiness((scope) => setOutsideRoutingProvider(scope, value, BY));
  const slowRoads = (minutes: number) => {
    const calls: Array<{ points: Array<{ latitude: number; longitude: number }>; departAt: Date }> = [];
    const check: TrafficCheck = {
      async legs(points, departAt) {
        calls.push({ points: [...points], departAt });
        return points.map((_, i) => points.map((__, j) => (i === j ? 0 : minutes)));
      },
    };
    return { calls, check };
  };
  const thursdayPm = (traffic: TrafficCheck) =>
    inBusiness(async (scope) => {
      const fits = await packerFits(scope, newJob, [people.bea], NOW, {
        onDay: THURSDAY,
        slot: 'pm',
        accept: 'pm',
        minutes: 60,
        strategy: 'full_days',
        traffic,
        persist: false,
      });
      return fits.get(people.bea)?.places ?? [];
    });

  it('asks nothing while routing.outside_provider is none, and offers the day as our own table does', async () => {
    await outside('none');
    const { calls, check } = slowRoads(60);
    const places = await thursdayPm(check);
    expect(calls).toEqual([]);
    expect(places.map((place) => place.day)).toEqual([THURSDAY]);
  });

  it("drops a day Google finds too slow to share, and sends only the day's own stops at one-kilometre cells", async () => {
    await outside('google_traffic');
    const { calls, check } = slowRoads(60);
    const places = await thursdayPm(check);
    expect(places).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.departAt.toISOString()).toBe('2026-11-12T08:00:00.000Z');
    for (const point of calls[0]!.points) {
      expect(Math.round(point.latitude * 100) / 100).toBe(point.latitude);
      expect(Math.round(point.longitude * 100) / 100).toBe(point.longitude);
    }
  });

  it('keeps the day but adds the slower drive, so its route band is no better, when it still fits the cap', async () => {
    await outside('none');
    const before = (await thursdayPm(slowRoads(0).check))[0]!;
    await outside('google_traffic');
    const after = (await thursdayPm(slowRoads(20).check))[0]!;
    expect(after.day).toBe(THURSDAY);
    expect(after.addedDriveMinutes).toBeGreaterThan(before.addedDriveMinutes);
    expect(after.bandRank).toBeGreaterThanOrEqual(before.bandRank ?? 0);
  });

  it('names only none or google_traffic as the outside provider, and reads any other stored value as none', async () => {
    await expect(outside('mapbox')).rejects.toThrow('none, google_traffic');
    await inBusiness((scope) =>
      writeSetting(scope, { key: 'routing.outside_provider', value: 'mapbox', by: BY }),
    );
    expect((await inBusiness((scope) => readDayPlanSettings(scope))).outsideProvider).toBe('none');
    await outside('none');
  });

  it('asks nothing under as_built, whatever the setting names', async () => {
    await outside('google_traffic');
    await strategy('as_built');
    const { calls, check } = slowRoads(60);
    const placed = await inBusiness((scope) =>
      placesFor(scope, newJob, { now: NOW, window: { onDay: THURSDAY, slot: 'pm', accept: 'pm' } }),
    );
    expect(placed).toBeNull();
    expect(calls).toEqual([]);
    expect(check).toBeDefined();
    await outside('none');
  });
});
