/**
 * Intent (HAO-1908 part lets-pick-top-up): a booking confirmed, moved, handyman changed or released queues the
 * job's lone-pay recheck in the same transaction while `routing.lone_visit_charge` is on, once for each
 * event, and queues nothing while it is off.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { assignRole } from '@handy-os/identity';
import { setLoneVisitSetting } from '@handy-os/quoting';
import { setStandingDay } from './availability';
import { confirmBooking, holdSlot, placeBooking, releaseHold, transferBooking } from './bookings';

let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

/** Tuesday 6 October 2026, 10:00 in the UK. */
const NOW = new Date('2026-10-06T09:00:00Z');
const TEST = systemActor('test');
const inFirst = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, seeded.first, work);
const rechecks = () =>
  t.admin<{ dedupe_key: string; payload: { jobId: string } }>(
    "select dedupe_key, payload from queue.jobs where type = 'lone_pay.recheck' order by created_at",
  );

beforeEach(async () => {
  await t.admin("delete from queue.jobs where type = 'lone_pay.recheck'");
  await inFirst((scope) => setLoneVisitSetting(scope, 'routing.lone_visit_charge', false, TEST));
});

const charge = () =>
  inFirst(async (scope) => {
    // The charge reads only with the packer on.
    await writeSetting(scope, { key: 'allocation.strategy', value: 'full_days', by: TEST });
    await setLoneVisitSetting(scope, 'routing.lone_visit_charge', true, TEST);
  });

async function handymanOfTest() {
  const handyman = randomUUID();
  await inFirst(async (scope) => {
    await scope.tx.insert(schema.parties).values({
      id: handyman,
      businessId: scope.businessId,
      kind: 'person',
      displayName: 'Test Handyman',
      createdFrom: 'staff',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: TEST,
      subjectId: handyman,
      payload: { kind: 'person', createdFrom: 'staff' },
      idempotencyKey: `test:party.created:${handyman}`,
    });
    await assignRole(scope, { partyId: handyman, role: 'contractor', by: TEST });
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await setStandingDay(
        scope,
        { partyId: handyman, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: true, by: TEST },
        NOW,
      );
  });
  return handyman;
}

async function heldBooking() {
  const handyman = await handymanOfTest();
  const jobId = randomUUID();
  await inFirst(async (scope) => {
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
  });
  const held = await inFirst((scope) =>
    holdSlot(
      scope,
      { jobId, contractorPartyId: handyman, day: '2026-10-07', slot: 'am', minutes: 240, by: TEST },
      NOW,
    ),
  );
  return { jobId, bookingId: held.bookingId, handyman };
}

it('queues one recheck of the job for a confirmation, however often the confirmation is said', async () => {
  await charge();
  const { jobId, bookingId } = await heldBooking();
  await inFirst((scope) => confirmBooking(scope, { bookingId, by: TEST }, NOW));
  await inFirst((scope) => confirmBooking(scope, { bookingId, by: TEST }, NOW));
  expect(await rechecks()).toEqual([
    { dedupe_key: `lone_pay.recheck:booking.confirmed:${bookingId}`, payload: { jobId } },
  ]);
});

it('queues a recheck when a hold is released', async () => {
  await charge();
  const { jobId, bookingId } = await heldBooking();
  await inFirst((scope) => releaseHold(scope, { bookingId, reason: 'replaced', by: TEST }, NOW));
  expect(await rechecks()).toEqual([
    { dedupe_key: `lone_pay.recheck:booking.released:${bookingId}`, payload: { jobId } },
  ]);
});

it('queues nothing while the charge is off, and still books the day', async () => {
  const { bookingId } = await heldBooking();
  await expect(
    inFirst((scope) => confirmBooking(scope, { bookingId, by: TEST }, NOW)),
  ).resolves.toMatchObject({
    booked: true,
  });
  expect(await rechecks()).toEqual([]);
});

it('queues nothing on a move, a release or a handyman transfer while the charge is off, though each event is still written', async () => {
  const moving = await heldBooking();
  await inFirst((scope) => confirmBooking(scope, { bookingId: moving.bookingId, by: TEST }, NOW));
  const other = await handymanOfTest();
  await inFirst((scope) =>
    transferBooking(scope, { bookingId: moving.bookingId, toContractorPartyId: other, by: TEST }, NOW),
  );
  await inFirst((scope) =>
    placeBooking(
      scope,
      {
        jobId: moving.jobId,
        contractorPartyId: other,
        day: '2026-10-08',
        slot: 'am',
        minutes: 240,
        by: TEST,
        tellCustomer: false,
      },
      NOW,
    ),
  );
  const released = await heldBooking();
  await inFirst((scope) =>
    releaseHold(scope, { bookingId: released.bookingId, reason: 'replaced', by: TEST }, NOW),
  );

  const written = await t.admin<{ type: string }>(
    "select distinct type from events where type like 'booking.%' and subject_id = any($1::uuid[])",
    [[moving.bookingId, released.bookingId]],
  );
  expect(written.map((row) => row.type).sort()).toEqual(
    expect.arrayContaining([
      'booking.confirmed',
      'booking.handyman_changed',
      'booking.moved',
      'booking.released',
    ]),
  );
  expect(await rechecks()).toEqual([]);
});

it('queues a recheck when a confirmed booking passes to another handyman', async () => {
  await charge();
  const { jobId, bookingId } = await heldBooking();
  await inFirst((scope) => confirmBooking(scope, { bookingId, by: TEST }, NOW));
  const other = await handymanOfTest();
  await inFirst((scope) => transferBooking(scope, { bookingId, toContractorPartyId: other, by: TEST }, NOW));
  expect((await rechecks()).map((row) => row.dedupe_key)).toEqual([
    `lone_pay.recheck:booking.confirmed:${bookingId}`,
    `lone_pay.recheck:booking.handyman_changed:${bookingId}:0`,
  ]);
  expect((await rechecks()).every((row) => row.payload.jobId === jobId)).toBe(true);
});

it('queues a recheck when a confirmed booking moves to another day', async () => {
  await charge();
  const { jobId, bookingId, handyman } = await heldBooking();
  await inFirst((scope) => confirmBooking(scope, { bookingId, by: TEST }, NOW));
  await inFirst((scope) =>
    placeBooking(
      scope,
      {
        jobId,
        contractorPartyId: handyman,
        day: '2026-10-08',
        slot: 'am',
        minutes: 240,
        by: TEST,
        tellCustomer: false,
      },
      NOW,
    ),
  );
  expect((await rechecks()).map((row) => row.dedupe_key)).toContain(
    `lone_pay.recheck:booking.moved:${bookingId}:placed:${NOW.toISOString()}`,
  );
});
