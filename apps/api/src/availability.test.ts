/**
 * A handyman's diary through its route: Ben keeps anyone's and vouches for what he writes, a handyman
 * keeps his own, and the fortnight it answers with is the one resolver's. An embedded Postgres and a
 * stub login; every person here is invented.
 */
import { randomUUID } from 'node:crypto';
import {
  API_ROUTES,
  AvailabilityChangeView,
  BUSINESS_HEADER,
  HandymanAvailabilityView,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { createTestDatabase, seedTestBusinesses } from '@handy-os/db/testing';
import { assignRole, createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { memoryObjectStore } from '@handy-os/money';
import { addTestJob } from '@handy-os/orchestration/testing';
import { confirmBooking, holdSlot, importStandingDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { seedFixtureHandyman } from './quote-fixtures';

/** Monday 26 October 2026, 10:00 in the UK (GMT). */
const NOW = new Date('2026-10-26T10:00:00Z');
const TUE = '2026-10-27';
const WED = '2026-10-28';
const SAT = '2026-10-31';
const by = systemActor('availability-test');

let t: Awaited<ReturnType<typeof createTestDatabase>>;
let seeded: Awaited<ReturnType<typeof seedTestBusinesses>>;
let app: ReturnType<typeof createApp>;
let imported: string;
let elsewhere: string;
let benName: string;
/** The clock moves a second on each write, as two people's writes do; reads are at the same instant. */
let clock = NOW;
let handymanName: string;

/** A handyman brought across at cutover: his week is stored, and nobody has vouched for it. */
async function importedHandyman(name: string): Promise<string> {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const partyId = randomUUID();
    await scope.tx.insert(schema.parties).values({
      id: partyId,
      businessId: scope.businessId,
      kind: 'person',
      displayName: name,
      createdFrom: 'seed',
    });
    await appendEvent(scope, {
      type: 'party.created',
      actor: by,
      subjectId: partyId,
      payload: { kind: 'person', createdFrom: 'seed' },
      idempotencyKey: `availability-test:party:${partyId}`,
      partyId,
    });
    await assignRole(scope, { partyId, role: 'contractor', by });
    for (const dayOfWeek of [1, 2, 3, 4, 5])
      await importStandingDay(
        scope,
        {
          partyId,
          dayOfWeek,
          startTime: '08:00',
          endTime: '17:00',
          isActive: true,
          by: systemActor('cutover'),
        },
        NOW,
      );
    return partyId;
  });
}

const nameOf = (partyId: string) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const [row] = await scope.tx
      .select({ name: schema.parties.displayName })
      .from(schema.parties)
      .where(and(eq(schema.parties.businessId, scope.businessId), eq(schema.parties.id, partyId)));
    return row!.name;
  });

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  imported = await importedHandyman('Cutover Craig');
  elsewhere = await seedFixtureHandyman(t.db, seeded.second, 'Elsewhere Ed', NOW);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, { partyId: seeded.first.parties.operator, provider: 'clerk', subject: 'ben', by });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'handyman',
      by,
    });
  });
  benName = await nameOf(seeded.first.parties.operator);
  handymanName = await nameOf(seeded.first.parties.contractor);
  app = createApp({
    photos: memoryObjectStore(),
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider(
        Object.fromEntries(
          ['ben', 'handyman'].map((person) => [
            person,
            { provider: 'clerk', subject: person, expiresAt: new Date('2026-10-27T10:00:00Z') },
          ]),
        ),
      ),
    },
  });
}, 120_000);
afterAll(() => t.close());

const path = (partyId: string) => API_ROUTES.handymanAvailability.path.replace(':partyId', partyId);
const headers = (person: string) => ({
  authorization: `Bearer ${person}`,
  [BUSINESS_HEADER]: seeded.first.businessId,
});
const read = (partyId: string, person = 'ben') => app.request(path(partyId), { headers: headers(person) });
const write = (partyId: string, body: unknown, person = 'ben') => {
  clock = new Date(clock.getTime() + 1000);
  return app.request(path(partyId), {
    method: 'POST',
    headers: { ...headers(person), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
};
/** The diary a read answers, or that a saved change answers with. */
const view = async (response: Response) => {
  expect(response.status).toBe(200);
  const body = (await response.json()) as { saved?: boolean };
  if (body.saved === undefined) return HandymanAvailabilityView.parse(body);
  const change = AvailabilityChangeView.parse(body);
  expect(change.saved).toBe(true);
  return change.diary;
};
const changed = async (response: Response) => {
  expect(response.status).toBe(200);
  return AvailabilityChangeView.parse(await response.json());
};
const dayOf = (diary: HandymanAvailabilityView, day: string) => diary.diary.find((d) => d.day === day)!;
const WEEKDAYS = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
  dayOfWeek,
  isActive: true,
  startTime: '08:00',
  endTime: '17:00',
}));

describe('Ben keeps a handyman’s diary', () => {
  it('vouches for a week brought across at cutover, which then sells mornings, afternoons and full days', async () => {
    const before = await view(await read(imported));
    expect(before).toMatchObject({ name: 'Cutover Craig', state: 'unconfirmed' });
    expect(before.week.map((row) => row.vouchedBy)).toEqual([null, null, null, null, null]);
    expect(before.diary.every((day) => !day.offered)).toBe(true);

    const after = await view(await write(imported, { week: WEEKDAYS }));
    expect(after.state).toBe('published');
    expect(
      after.week.every((row) => row.vouchedBy === benName && row.vouchedAt === clock.toISOString()),
    ).toBe(true);
    // His own hours, 08:00 to 17:00, are a morning and an afternoon (captain, 25 Oct 2026).
    expect(dayOf(after, TUE)).toMatchObject({
      offered: true,
      basis: 'standing_pattern',
      startTime: '08:00',
      endTime: '17:00',
      morningMinutes: 240,
      afternoonMinutes: 240,
    });
    expect(dayOf(after, SAT)).toMatchObject({ offered: false, basis: 'nothing' });

    const rows = await t.admin<{ confirmed_by: string }>(
      'select confirmed_by from availability_patterns where party_id = $1',
      [imported],
    );
    expect(rows.map((row) => row.confirmed_by)).toEqual(
      Array(5).fill(partyActor(seeded.first.parties.operator)),
    );
  });

  it('types a day off and a one-off working day, and takes a typed day back', async () => {
    const typed = await view(
      await write(imported, {
        days: [
          { day: WED, isAvailable: false },
          { day: SAT, isAvailable: true, startTime: '09:00', endTime: '13:00' },
        ],
      }),
    );
    expect(dayOf(typed, WED)).toMatchObject({ offered: false, basis: 'holiday' });
    expect(dayOf(typed, SAT)).toMatchObject({
      offered: true,
      basis: 'typed_day',
      morningMinutes: 240,
      afternoonMinutes: 0,
    });
    expect(typed.typedDays).toEqual([
      {
        day: WED,
        isAvailable: false,
        startTime: null,
        endTime: null,
        setBy: benName,
        setAt: clock.toISOString(),
      },
      {
        day: SAT,
        isAvailable: true,
        startTime: '09:00',
        endTime: '13:00',
        setBy: benName,
        setAt: clock.toISOString(),
      },
    ]);

    const cleared = await view(await write(imported, { clearDays: [WED] }));
    expect(dayOf(cleared, WED)).toMatchObject({ offered: true, basis: 'standing_pattern' });
    expect(cleared.typedDays.map((day) => day.day)).toEqual([SAT]);
    // Taking back a day nothing is typed on changes nothing.
    expect((await write(imported, { clearDays: [WED] })).status).toBe(200);
  });

  it('switches a weekday off, keeping who did it', async () => {
    const off = await view(
      await write(imported, {
        week: [{ dayOfWeek: 2, isActive: false, startTime: '08:00', endTime: '17:00' }],
      }),
    );
    expect(off.week.find((row) => row.dayOfWeek === 2)).toMatchObject({
      isActive: false,
      vouchedBy: benName,
    });
    expect(dayOf(off, TUE)).toMatchObject({ offered: false });
  });

  it('refuses a change that cannot stand, and writes none of it', async () => {
    const refused = async (body: unknown, status: number, error: string) => {
      const response = await write(imported, body);
      expect([response.status, await response.json()]).toEqual([status, { error }]);
    };
    await refused({}, 400, 'invalid');
    await refused({ days: [{ day: '2026-10-25', isAvailable: false }] }, 422, 'past_day');
    await refused(
      { days: [{ day: WED, isAvailable: false, startTime: '09:00', endTime: '12:00' }] },
      400,
      'invalid',
    );
    await refused({ days: [{ day: WED, isAvailable: true }] }, 400, 'invalid');
    await refused({ days: [{ day: WED, isAvailable: false }], clearDays: [WED] }, 400, 'invalid');
    await refused(
      { week: [{ dayOfWeek: 3, isActive: true, startTime: '17:00', endTime: '08:00' }] },
      400,
      'invalid',
    );
    // A good day in a bad change is not written either.
    await refused(
      {
        days: [
          { day: WED, isAvailable: false },
          { day: '2026-10-20', isAvailable: false },
        ],
      },
      422,
      'past_day',
    );
    expect(dayOf(await view(await read(imported)), WED)).toMatchObject({ basis: 'standing_pattern' });
  });

  it('has no diary for someone who is not a handyman here, nor for another business’s handyman', async () => {
    expect((await read(seeded.first.parties.customer)).status).toBe(404);
    expect((await read(elsewhere)).status).toBe(404);
    expect((await read('not-a-party')).status).toBe(404);
    expect((await write(elsewhere, { clearDays: [WED] })).status).toBe(404);
  });
});

describe('a day off over Handy work is never silent', () => {
  const THU = '2026-10-29';
  /** A job of his, booked on a day and part, as a customer who paid would leave it. */
  const booked = async (partyId: string, day: string, title?: string) => {
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      skills: ['carpentry'],
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: partyId, day, slot: 'am', minutes: 60, by },
        clock,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by }, clock);
    });
    return { jobId, title: title ?? 'Test job' };
  };
  const clashCards = (jobId: string) =>
    t.admin<{ kind: string; reason: string }>(
      `select kind, reason from exceptions where job_id = $1 and resolved_at is null`,
      [jobId],
    );

  it('shows the Handy work on his days at its real start and length, this week and next', async () => {
    const THU_NEXT = '2026-11-05';
    const { jobId } = await booked(imported, THU_NEXT);
    const diary = await view(await read(imported));
    expect(diary.bookings.filter((row) => row.jobId === jobId)).toEqual([
      {
        jobId,
        title: 'Test job',
        area: expect.anything() as unknown,
        day: THU_NEXT,
        startTime: '08:00',
        minutes: 60,
        status: 'confirmed',
      },
    ]);
  });

  it('names the booked job and writes nothing until told to keep it or move it', async () => {
    const { jobId } = await booked(imported, THU);
    const asked = await changed(await write(imported, { days: [{ day: THU, isAvailable: false }] }));
    expect(asked).toMatchObject({
      saved: false,
      clashes: [{ jobId, title: 'Test job', day: THU, slot: 'am', status: 'confirmed' }],
    });
    expect(dayOf(asked.diary, THU)).toMatchObject({ basis: 'standing_pattern' });
    expect(asked.diary.typedDays.some((day) => day.day === THU)).toBe(false);

    const moved = await changed(
      await write(imported, { days: [{ day: THU, isAvailable: false }], clashes: 'move' }),
    );
    expect(moved.saved).toBe(true);
    expect(dayOf(moved.diary, THU)).toMatchObject({ offered: false, basis: 'holiday' });
    // Moving it sends her the date picker by itself (ruling 252, the founder’s decision of 18 Nov 2026): no card for Ben.
    expect(await clashCards(jobId)).toEqual([]);
    expect(
      await t.admin(
        `select payload from queue.jobs where type = 'booking.day_move' and payload->>'jobId' = $1`,
        [jobId],
      ),
    ).toEqual([{ payload: expect.objectContaining({ jobId, reason: 'date_clash' }) }]);
    const [booking] = await t.admin<{ status: string }>('select status from bookings where job_id = $1', [
      jobId,
    ]);
    expect(booking).toEqual({ status: 'confirmed' });
    // The day is off already: typing it off again asks nothing.
    expect(await changed(await write(imported, { days: [{ day: THU, isAvailable: false }] }))).toMatchObject({
      saved: true,
    });
  });

  it('names work when a typed working bank holiday is taken back', async () => {
    const day = '2026-12-28';
    await write(imported, { days: [{ day, isAvailable: true, startTime: '08:00', endTime: '17:00' }] });
    const { jobId } = await booked(imported, day);
    expect(await changed(await write(imported, { clearDays: [day] }))).toMatchObject({
      saved: false,
      clashes: [{ jobId, day, status: 'confirmed' }],
    });
  });

  it('keeps the work on a weekday switched off when told to, and raises nothing', async () => {
    const FRI = '2026-10-30';
    const { jobId } = await booked(imported, FRI);
    const friday = { dayOfWeek: 5, isActive: false, startTime: '08:00', endTime: '17:00' };
    expect(await changed(await write(imported, { week: [friday] }))).toMatchObject({
      saved: false,
      clashes: [{ jobId, day: FRI }],
    });
    const kept = await changed(await write(imported, { week: [friday], clashes: 'keep' }));
    expect(kept.saved).toBe(true);
    expect(kept.diary.week.find((row) => row.dayOfWeek === 5)).toMatchObject({ isActive: false });
    expect(await clashCards(jobId)).toEqual([]);
  });
});

describe('a handyman keeps his own diary', () => {
  it('reads and vouches for his own days, and sees nobody else’s', async () => {
    const own = seeded.first.parties.contractor;
    expect((await read(own, 'handyman')).status).toBe(200);
    const after = await view(await write(own, { days: [{ day: WED, isAvailable: false }] }, 'handyman'));
    expect(after.typedDays).toEqual([
      expect.objectContaining({ day: WED, isAvailable: false, setBy: handymanName }),
    ]);
    expect((await read(imported, 'handyman')).status).toBe(404);
    expect((await write(imported, { clearDays: [SAT] }, 'handyman')).status).toBe(404);
  });
});
