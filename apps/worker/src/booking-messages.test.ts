/**
 * A booked customer's two dated messages, through the production queue handlers: the confirmation
 * when a visit is booked and the reminder at 6pm UK the evening before.
 *
 * Intent: customers hear these from this system now that the old app is to stop sending them. Every
 * booking with a day is confirmed with its date and reminded the day before, on WhatsApp inside the
 * 24-hour window, by the approved template outside it, and by SMS until that template is configured.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { receiveMessage, retireSenderIdentity } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor, type JobStage } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addIdentifier, createParty } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import {
  confirmBooking,
  confirmDateChange,
  holdDateChange,
  holdSlot,
  lockedBooking,
  recordImportedBooking,
  requestBookingMove,
  runBookingReminders,
  scheduleBookingReminders,
  type SlotType,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const TEST = systemActor('booking-messages-test');
/** Monday 12 October 2026, 11:00 in the UK (summer time). */
const BOOKED_AT = new Date('2026-10-12T10:00:00Z');
const SID = `HX${'4'.repeat(32)}`;

let t: TestDatabase;
let business: SeededBusiness;
let other: SeededBusiness;
let now = BOOKED_AT;
let serial = 700;
beforeAll(async () => {
  t = await createTestDatabase();
  const seeded = await seedTestBusinesses(t.db);
  business = seeded.first;
  other = seeded.second;
});
afterAll(() => t.close());
beforeEach(async () => {
  now = BOOKED_AT;
  // Each test starts with nothing left on the clock and no template configured.
  await t.admin(`update queue.jobs set status = 'done' where status = 'pending'`);
  await configure({});
});

const inside = <T>(work: (scope: BusinessScope) => Promise<T>, at = business) => withBusiness(t.db, at, work);

const configure = (value: Record<string, { id: string; approved: true }>) =>
  inside((scope) => writeSetting(scope, { key: 'comms.approved_templates', value, by: TEST }));

/** What the production handlers send when the worker takes everything due at the present time. */
async function sentByWorker() {
  const providers = createFakeProviders(randomUUID());
  await createWorker({
    db: t.db,
    handlers: queueHandlers({ db: t.db, payments: createFakePaymentProvider(), providers }),
    clock: () => now,
  }).runDue();
  return providers.messaging.sent;
}

/** An invented customer, a handyman and a job with nothing booked yet. */
async function fixture(at = business) {
  const phone = `+447700900${serial++}`;
  const customer = await inside(async (scope) => {
    const id = await createParty(scope, { displayName: 'Priya Example', createdFrom: 'staff', by: TEST });
    await addIdentifier(scope, {
      partyId: id,
      address: { kind: 'phone_e164', value: phone },
      source: 'test',
      by: TEST,
    });
    return id;
  }, at);
  const skill = `test_${randomUUID()}`;
  const handyman = await addTestHandyman(t.db, at, { skills: [skill], now, displayName: 'Dave Example' });
  const jobId = await addTestJob(t.db, at, { customerPartyId: customer, skills: [skill], priced: true });
  /** She writes on WhatsApp, which opens her 24-hour window. */
  const writes = async () => {
    const arrived = await receiveMessage(
      t.db,
      at,
      {
        channel: 'whatsapp',
        from: phone,
        to: at.businessPhone,
        body: 'Hi, is the visit still on?',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => now },
    );
    if (arrived.outcome !== 'recorded') throw new Error('fixture needs a recorded turn');
  };
  /** Book him for her and confirm it, as a paid checkout or a claim does. */
  const book = (day: string, slot: SlotType, minutes = 120) =>
    inside(async (scope) => {
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day, slot, minutes, by: TEST },
        now,
      );
      const confirmed = await confirmBooking(scope, { bookingId: held.bookingId, by: TEST }, now);
      if (!confirmed.booked) throw new Error('fixture needs a booked visit');
      return held.bookingId;
    }, at);
  const stage = (to: JobStage) =>
    inside(async (scope) => {
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await scope.tx
        .update(schema.jobs)
        .set({ stage: to })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: jobId,
        payload: { from: job!.stage, to },
        idempotencyKey: `test:job.stage_changed:${jobId}:${to}`,
        jobId,
      });
    }, at);
  return { phone, handyman, jobId, writes, book, stage };
}

const runs = () =>
  t.admin<{ day: string; due: string }>(
    `select payload->>'day' as day, to_char(run_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as due
       from queue.jobs where business_id = $1 and type = 'booking.reminder_run' and status = 'pending'
      order by run_at`,
    [business.businessId],
  );

describe('the booking confirmation', () => {
  it.each([
    ['am', 120, 'Tuesday 20 October 2026', '2026-10-20', 'between 9am and 1pm'],
    ['pm', 120, 'Wednesday 21 October 2026', '2026-10-21', 'between 2pm and 6pm'],
    ['full_day', 400, 'Thursday 22 October 2026', '2026-10-22', 'from 9am'],
  ] as const)(
    'tells her the day and the arrival window of a %s booking on WhatsApp, once',
    async (slot, minutes, dayWords, day, arrival) => {
      const f = await fixture();
      await f.writes();
      await f.book(day, slot, minutes);
      const sent = await sentByWorker();
      expect(sent).toEqual([
        expect.objectContaining({
          channel: 'whatsapp',
          to: f.phone,
          body: `Hi Priya, you're booked with Dave on ${dayWords}, arriving ${arrival}. We'll message you when he sets off.`,
        }),
      ]);
      expect(sent[0]).not.toHaveProperty('template');
      expect(await sentByWorker()).toEqual([]);
    },
  );

  // Intent: a tenant noted on their landlord's own job, told the day, hears the one the landlord moves it to.
  it('tells a noted tenant the new day when the landlord moves it', async () => {
    const f = await fixture();
    const tenantPhone = `+447700900${serial++}`;
    const landlord = await inside(async (scope) => {
      const tenant = await createParty(scope, { displayName: 'Sam Example', createdFrom: 'staff', by: TEST });
      await addIdentifier(scope, {
        partyId: tenant,
        address: { kind: 'phone_e164', value: tenantPhone },
        source: 'test',
        by: TEST,
      });
      const [job] = await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: tenant })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, f.jobId)))
        .returning({ propertyId: schema.jobs.propertyId, payer: schema.jobs.customerPartyId });
      await appendEvent(scope, {
        type: 'job.tenant_noted',
        actor: TEST,
        subjectId: f.jobId,
        payload: { tenantPartyId: tenant, propertyId: job!.propertyId! },
        idempotencyKey: `job.tenant_noted:${f.jobId}:${tenant}`,
        jobId: f.jobId,
      });
      return job!.payer;
    });
    await f.book('2026-10-20', 'am');
    await f.stage('scheduled');
    await sentByWorker();
    await inside(async (scope) => {
      const by = partyActor(landlord);
      const held = await holdDateChange(scope, { jobId: f.jobId, day: '2026-10-22', slot: 'pm', by }, now);
      await confirmDateChange(
        scope,
        { jobId: f.jobId, changeId: held.changeId, acceptedFeePence: held.feePence, by },
        now,
      );
    });
    expect((await sentByWorker()).filter((message) => message.to === tenantPhone)).toEqual([
      expect.objectContaining({
        body: expect.stringContaining('Thursday 22 October 2026, arriving between 2pm and 6pm'),
      }),
    ]);
  });

  it('uses the approved template once her window has shut', async () => {
    await configure({ booking_confirmation_v1: { id: SID, approved: true } });
    const f = await fixture();
    await f.book('2026-10-20', 'am');
    expect(await sentByWorker()).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        to: f.phone,
        template: {
          id: SID,
          variables: {
            '1': 'Priya',
            '2': 'Dave',
            '3': 'Tuesday 20 October 2026',
            '4': 'between 9am and 1pm',
          },
        },
      }),
    ]);
  });

  it('goes by SMS in the same words while her window is shut and no template is approved', async () => {
    const f = await fixture();
    await f.book('2026-10-20', 'am');
    expect(await sentByWorker()).toEqual([
      expect.objectContaining({
        channel: 'sms',
        to: f.phone,
        body: "Hi Priya, you're booked with Dave on Tuesday 20 October 2026, arriving between 9am and 1pm. We'll message you when he sets off.",
      }),
    ]);
  });

  it('goes by SMS for a business with no WhatsApp number', async () => {
    await inside((scope) => retireSenderIdentity(scope, { channel: 'whatsapp', by: TEST }), other);
    const f = await fixture(other);
    await f.book('2026-10-20', 'am');
    expect(await sentByWorker()).toEqual([expect.objectContaining({ channel: 'sms', to: f.phone })]);
  });

  it('is not sent for a booking imported at the cutover', async () => {
    const f = await fixture();
    await f.writes();
    await inside((scope) =>
      recordImportedBooking(
        scope,
        {
          jobId: f.jobId,
          contractorPartyId: f.handyman,
          days: ['2026-10-20'],
          slot: 'am',
          minutes: 120,
          by: TEST,
        },
        now,
      ),
    );
    expect(await sentByWorker()).toEqual([]);
  });
});

describe('the day-before reminder', () => {
  it('is due at 6pm UK the evening before, in summer and in winter, however many workers start', async () => {
    expect(await scheduleBookingReminders(t.db, business, new Date('2026-10-12T09:00:00Z'))).toEqual({
      day: '2026-10-13',
      enqueued: true,
    });
    expect(await scheduleBookingReminders(t.db, business, new Date('2026-10-12T15:00:00Z'))).toEqual({
      day: '2026-10-13',
      enqueued: false,
    });
    await scheduleBookingReminders(t.db, business, new Date('2026-12-14T09:00:00Z'));
    expect(await runs()).toEqual([
      { day: '2026-10-13', due: '2026-10-12 17:00' },
      { day: '2026-12-15', due: '2026-12-14 18:00' },
    ]);
  });

  it('reminds every customer booked for tomorrow once, and nobody whose visit is cancelled, moved or unpaid', async () => {
    const visit = '2026-11-04';
    const booked = await fixture();
    const imported = await fixture();
    const later = await fixture();
    const unpaid = await fixture();
    const moved = await fixture();
    const moving = await fixture();
    const unassigned = await fixture();
    const cancelled = await fixture();
    const finished = await fixture();
    await booked.book(visit, 'am');
    await inside((scope) =>
      recordImportedBooking(
        scope,
        {
          jobId: imported.jobId,
          contractorPartyId: imported.handyman,
          days: [visit],
          slot: 'pm',
          minutes: 120,
          by: TEST,
        },
        now,
      ),
    );
    await later.book('2026-11-05', 'am');
    // A day held while she pays is not booked yet.
    await inside((scope) =>
      holdSlot(
        scope,
        {
          jobId: unpaid.jobId,
          contractorPartyId: unpaid.handyman,
          day: visit,
          slot: 'am',
          minutes: 120,
          by: TEST,
        },
        now,
      ),
    );
    await moved.book(visit, 'am');
    await moved.stage('scheduled');
    await inside(async (scope) => {
      const held = await holdDateChange(
        scope,
        { jobId: moved.jobId, day: '2026-11-06', slot: 'am', by: TEST },
        now,
      );
      await confirmDateChange(
        scope,
        { jobId: moved.jobId, changeId: held.changeId, acceptedFeePence: held.feePence, by: TEST },
        now,
      );
    });
    for (const [f, kind] of [
      [moving, 'day'],
      [unassigned, 'handyman'],
    ] as const) {
      const id = await f.book(visit, 'am');
      await inside(async (scope) =>
        requestBookingMove(
          scope,
          { booking: await lockedBooking(scope, id), kind, reason: 'desk', by: TEST },
          now,
        ),
      );
    }
    await cancelled.book(visit, 'am');
    await cancelled.stage('cancelled');
    await finished.book(visit, 'am');
    await finished.stage('verifying');
    await sentByWorker(); // their confirmations

    await scheduleBookingReminders(t.db, business, new Date('2026-11-03T09:00:00Z'));
    now = new Date('2026-11-03T12:00:00Z');
    await booked.writes();
    now = new Date('2026-11-03T17:59:00Z');
    expect(await sentByWorker()).toEqual([]);

    now = new Date('2026-11-03T18:00:00Z');
    const sent = await sentByWorker();
    expect(sent).toHaveLength(2);
    expect(sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channel: 'whatsapp',
          to: booked.phone,
          body: "Hi Priya, a reminder that you're booked with Dave tomorrow, Wednesday 4 November 2026, arriving between 9am and 1pm. We'll message you when he sets off.",
        }),
        expect.objectContaining({
          channel: 'sms',
          to: imported.phone,
          body: "Hi Priya, a reminder that you're booked with Dave tomorrow, Wednesday 4 November 2026, arriving between 2pm and 6pm. We'll message you when he sets off.",
        }),
      ]),
    );
    expect(await runs()).toEqual([{ day: '2026-11-05', due: '2026-11-04 18:00' }]);

    // The same evening again, whether from another worker's start or the queue redelivering.
    await scheduleBookingReminders(t.db, business, now);
    await runBookingReminders(t.db, business, visit, now);
    expect(await sentByWorker()).toEqual([]);
  });

  it('uses the approved template once her window has shut', async () => {
    await configure({ booking_reminder_v1: { id: SID, approved: true } });
    const f = await fixture();
    await f.book('2026-11-10', 'full_day', 400);
    await sentByWorker();
    now = new Date('2026-11-09T18:00:00Z');
    await scheduleBookingReminders(t.db, business, new Date('2026-11-09T09:00:00Z'));
    expect(await sentByWorker()).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        to: f.phone,
        template: {
          id: SID,
          variables: { '1': 'Priya', '2': 'Dave', '3': 'Tuesday 10 November 2026', '4': 'from 9am' },
        },
      }),
    ]);
  });

  it('sends none for a booking cancelled between the evening run and its send', async () => {
    const f = await fixture();
    await f.book('2026-11-17', 'am');
    await sentByWorker();
    now = new Date('2026-11-16T18:00:00Z');
    expect(await runBookingReminders(t.db, business, '2026-11-17', now)).toMatchObject({
      outcome: 'queued',
      reminders: 1,
    });
    await f.stage('cancelled');
    expect(await sentByWorker()).toEqual([]);
  });

  it('reminds her before each booked day of a longer job', async () => {
    const f = await fixture();
    // Two working days: Tuesday and Wednesday.
    await f.book('2026-11-24', 'full_day', 900);
    await sentByWorker();
    await scheduleBookingReminders(t.db, business, new Date('2026-11-23T09:00:00Z'));
    now = new Date('2026-11-23T18:00:00Z');
    const first = await sentByWorker();
    now = new Date('2026-11-24T18:00:00Z');
    const second = await sentByWorker();
    expect([...first, ...second].map((wire) => wire.body)).toEqual([
      "Hi Priya, a reminder that you're booked with Dave tomorrow, Tuesday 24 November 2026, arriving from 9am. We'll message you when he sets off.",
      "Hi Priya, a reminder that you're booked with Dave tomorrow, Wednesday 25 November 2026, arriving from 9am. We'll message you when he sets off.",
    ]);
  });

  it('sends nothing for an evening that has passed, and moves on to the next one ahead', async () => {
    const f = await fixture();
    await f.book('2026-12-01', 'am');
    await sentByWorker();
    // The worker was down from the evening before until the morning of the visit.
    now = new Date('2026-12-01T07:00:00Z');
    expect(await runBookingReminders(t.db, business, '2026-12-01', now)).toEqual({
      outcome: 'too_late',
      next: '2026-12-02',
    });
    expect(await sentByWorker()).toEqual([]);
    expect(await runs()).toEqual([{ day: '2026-12-02', due: '2026-12-01 18:00' }]);
  });
});
