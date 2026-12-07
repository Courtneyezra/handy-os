/**
 * The days a flexible booking can be picked on, read from a handyman's diary on a database. Fakes
 * only. No network.
 */
import { randomUUID } from 'node:crypto';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { confirmBooking, holdSlot } from '@handy-os/scheduling';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flexibleDays } from './flexible';
import { addTestHandyman, addTestJob, milesNorth } from './testing';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Tuesday 10 November 2026, 10:00 in the UK: 48 hours on is Thursday mid-morning. */
const NOW = new Date('2026-11-10T10:00:00Z');
const FIXTURE = systemActor('test');

const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);

const job = (north: number) =>
  addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['carpentry'],
    minutes: 90,
    location: milesNorth(north),
  });

/** An hour and a half's work of his own, booked on a morning that many miles north of town (south, below nought). */
async function booked(partyId: string, north: number, day: string): Promise<void> {
  const jobId = await job(north);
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
    const held = await holdSlot(
      scope,
      { jobId, contractorPartyId: partyId, day, slot: 'am', minutes: 90, by: FIXTURE },
      NOW,
    );
    await confirmBooking(scope, { bookingId: held.bookingId, by: FIXTURE }, NOW);
  });
}

// The accepted plan for a flexible price: a handyman picks any day from 2 to 14 days ahead, she is
// told it at least 48 hours before, and only a day near his other work is called close to it.
describe('the days a flexible job can be picked on', () => {
  it('offers the afternoon two days ahead when its morning is too soon, and calls only a near job close', async () => {
    const partyId = await addTestHandyman(t.db, seeded.first, {
      skills: ['carpentry'],
      base: milesNorth(0),
      radiusMiles: 20,
      now: NOW,
    });
    await booked(partyId, 3.2, '2026-11-13');
    await booked(partyId, -4, '2026-11-16');
    const jobId = await job(3);

    const days = await inFirst((scope) =>
      flexibleDays(
        scope,
        {
          jobId,
          partyIds: [partyId],
          minutes: 90,
          from: '2026-11-12',
          through: '2026-11-16',
          excluded: [],
        },
        NOW,
      ),
    );
    const on = (day: string) => days.find((offered) => offered.day === day);

    expect(on('2026-11-12')).toMatchObject({ slot: 'pm', near: false });
    expect(on('2026-11-13')).toMatchObject({ jobsThatDay: 1, near: true });
    expect(on('2026-11-16')).toMatchObject({ jobsThatDay: 1, near: false });
  });
});
