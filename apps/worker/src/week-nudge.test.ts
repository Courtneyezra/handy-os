/**
 * The weekly question that keeps a standing week sellable, through the production queue handlers and
 * desk intake.
 *
 * Intent: prices go to customers with nobody checking them, so the founder asked for live handyman
 * availability. Each vetted handyman is asked on Sunday at 6pm UK whether his usual days still
 * stand, and his one-tap Yes keeps them on sale for another 14 days.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders, triedThroughSuspension } from '@handy-os/comms/testing';
import { queueMaxAttempts, systemActor } from '@handy-os/contracts';
import { withBusiness, writeSetting, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import type { DeskLike } from '@handy-os/desk';
import { addIdentifier } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import {
  dayCapacity,
  scheduleWeekNudges,
  sendWeekConfirmed,
  sendWeekNudge,
  setStandingDay,
  standingWeek,
} from '@handy-os/scheduling';
import { handleInboundTurn } from './desk-intake';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const TEST = systemActor('week-nudge-test');
const SID = `HX${'5'.repeat(32)}`;
const ORIGIN = 'https://app.example.invalid';
const noDesk: DeskLike = {
  handleTurn: async () => {
    throw new Error('a Yes to the weekly question must not reach the desk');
  },
  clockPass: async () => {
    throw new Error('a Yes to the weekly question must not run a desk clock');
  },
};

let t: TestDatabase;
let business: SeededBusiness;
let now: Date;
let serial = 760;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

const inside = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
const set = (key: string, value: unknown) => inside((scope) => writeSetting(scope, { key, value, by: TEST }));

beforeEach(async () => {
  // Each test starts with an empty clock and no template configured: the tests share their Sundays.
  await t.admin(`delete from queue.jobs`);
  await set('comms.approved_templates', {});
  await set('app.public_origin', ORIGIN);
});

/** A vetted handyman with a phone, whose Monday to Friday week was last confirmed when given. */
async function handyman(confirmed: Date) {
  const phone = `+447700900${serial++}`;
  const partyId = await addTestHandyman(t.db, business, {
    skills: ['joinery'],
    now: confirmed,
    displayName: 'Dave Example',
  });
  await inside(async (scope) => {
    await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'test',
      by: TEST,
    });
    await vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: TEST }, confirmed);
  });
  return { partyId, phone };
}

/** What the production handlers send, to this handyman, when the worker takes everything due. */
async function sentByWorker(phone: string) {
  const providers = createFakeProviders(randomUUID());
  await createWorker({
    db: t.db,
    handlers: queueHandlers({ db: t.db, payments: createFakePaymentProvider(), providers }),
    clock: () => now,
  }).runDue();
  return providers.messaging.sent.filter((message) => message.to === phone);
}

/** He writes to the business on WhatsApp, and desk intake reads it. */
async function writes(phone: string, body: string) {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID()}`,
    },
    { now: () => now },
  );
  if (arrived.outcome !== 'recorded') throw new Error('fixture needs a recorded turn');
  const read = () =>
    handleInboundTurn(t.db, business, arrived.turnId, { desk: noDesk, now: () => now, quietMs: 0 });
  return { read };
}

const week = (partyId: string) => inside((scope) => standingWeek(scope, partyId, now));
const runs = () =>
  t.admin<{ day: string; due: string }>(
    `select payload->>'day' as day, to_char(run_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as due
       from queue.jobs where business_id = $1 and type = 'availability.nudge_run' and status = 'pending'
      order by run_at`,
    [business.businessId],
  );

describe('the Sunday question', () => {
  it.each([
    ['summer time', '2026-10-14T09:00:00Z', '2026-10-18', '2026-10-18 17:00', '2026-10-25 18:00'],
    ['winter time', '2026-11-11T09:00:00Z', '2026-11-15', '2026-11-15 18:00', '2026-11-22 18:00'],
  ])('goes at 6pm UK in %s and puts the next week on the clock', async (_, from, day, due, next) => {
    now = new Date(from);
    await set('comms.approved_templates', { week_confirm_v1: { id: SID, approved: true } });
    const his = await handyman(now);
    await scheduleWeekNudges(t.db, business, now);
    expect(await runs()).toEqual([{ day, due }]);

    now = new Date(`${due.replace(' ', 'T')}:00Z`);
    expect(await sentByWorker(his.phone)).toEqual([
      expect.objectContaining({
        channel: 'whatsapp',
        template: {
          id: SID,
          variables: { '1': 'Dave', '2': 'Mon to Fri 09:00 to 18:00', '3': `${ORIGIN}/days` },
        },
      }),
    ]);
    expect((await runs()).map((run) => run.due)).toEqual([next]);
    expect(await sentByWorker(his.phone)).toEqual([]);
  });

  it('goes in the same words as free text inside his window while no template is approved', async () => {
    now = new Date('2026-10-18T10:00:00Z');
    const his = await handyman(now);
    await writes(his.phone, 'Morning.');
    await t.admin(`delete from queue.jobs`);
    await scheduleWeekNudges(t.db, business, now);
    now = new Date('2026-10-18T17:00:00Z');
    const [message] = await sentByWorker(his.phone);
    expect(message).toMatchObject({
      channel: 'whatsapp',
      body: `Hi Dave, are these still your usual working days? Mon to Fri 09:00 to 18:00. Reply YES and customers can keep booking them. If any date is different, mark it at ${ORIGIN}/days first, then reply YES.`,
    });
    expect(message).not.toHaveProperty('template');
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('goes on the last try of its job while Twilio refuses every send before it', async () => {
    await set('comms.approved_templates', { week_confirm_v1: { id: SID, approved: true } });
    const his = await handyman(new Date('2026-10-06T09:00:00Z'));
    now = new Date('2026-10-18T17:00:00Z');
    const tries = queueMaxAttempts('availability.nudge');
    const asked = await triedThroughSuspension(tries, (providers) =>
      sendWeekNudge(
        t.db,
        business,
        { partyId: his.partyId, day: '2026-10-18' },
        { providers, now: () => now },
      ),
    );
    expect(asked.outcomes).toEqual([...Array<string>(tries - 1).fill('retry'), 'sent']);
    expect(asked.sent).toEqual([
      expect.objectContaining({
        to: his.phone,
        template: {
          id: SID,
          variables: { '1': 'Dave', '2': 'Mon to Fri 09:00 to 18:00', '3': `${ORIGIN}/days` },
        },
      }),
    ]);
  });
});

describe('his Yes', () => {
  /** Confirmed 12 days before a Sunday, asked that evening. */
  async function asked() {
    now = new Date('2026-10-06T09:00:00Z');
    await set('comms.approved_templates', { week_confirm_v1: { id: SID, approved: true } });
    const his = await handyman(now);
    now = new Date('2026-10-18T10:00:00Z');
    await scheduleWeekNudges(t.db, business, now);
    now = new Date('2026-10-18T17:00:00Z');
    expect(await sentByWorker(his.phone)).toHaveLength(1);
    return his;
  }
  const THURSDAY_AFTER_NEXT = '2026-10-29';
  const offered = (partyId: string) =>
    inside((scope) => dayCapacity(scope, { contractorPartyId: partyId, day: THURSDAY_AFTER_NEXT }, now));

  it('keeps his usual days on sale for another 14 days, and tells him once', async () => {
    const his = await asked();
    now = new Date('2026-10-18T17:05:00Z');
    const reply = await writes(his.phone, 'Yes');
    expect(await reply.read()).toEqual({ outcome: 'skipped', reason: 'week_confirmed' });
    expect(await sentByWorker(his.phone)).toEqual([
      expect.objectContaining({ body: 'Thanks, your usual days are confirmed for the next 14 days.' }),
    ]);
    // The same message read again writes and sends nothing new.
    expect(await reply.read()).toEqual({ outcome: 'skipped', reason: 'week_confirmed' });
    expect(await sentByWorker(his.phone)).toEqual([]);

    // 22 days after he first confirmed it, and 10 after his Yes.
    now = new Date('2026-10-28T09:00:00Z');
    expect(await offered(his.partyId)).toMatchObject({ offered: true, basis: 'standing_pattern' });
    expect(await week(his.partyId)).toMatchObject({
      lastConfirmedBy: `party:${his.partyId}`,
      lapsedDays: [],
    });
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('thanks him on the last try of its job while Twilio refuses every send before it', async () => {
    const his = await asked();
    now = new Date('2026-10-18T17:05:00Z');
    await (await writes(his.phone, 'Yes')).read();
    const [job] = await t.admin<{ payload: { partyId: string; turnId: string } }>(
      `select payload from queue.jobs where business_id = $1 and type = 'availability.week_confirmed'`,
      [business.businessId],
    );
    const tries = queueMaxAttempts('availability.week_confirmed');
    const thanked = await triedThroughSuspension(tries, (providers) =>
      sendWeekConfirmed(t.db, business, job!.payload, { providers, now: () => now }),
    );
    expect(thanked.outcomes).toEqual([...Array<string>(tries - 1).fill('retry'), 'sent']);
    expect(thanked.sent).toEqual([
      expect.objectContaining({
        to: his.phone,
        body: 'Thanks, your usual days are confirmed for the next 14 days.',
      }),
    ]);
  });

  it.each(['No', 'Yes but not Friday', 'yesterday was fine'])('is not read from "%s"', async (body) => {
    const his = await asked();
    now = new Date('2026-10-18T17:05:00Z');
    const reply = await writes(his.phone, body);
    expect(await reply.read().catch(() => 'reached the desk')).not.toEqual({
      outcome: 'skipped',
      reason: 'week_confirmed',
    });
    now = new Date('2026-10-28T09:00:00Z');
    expect(await offered(his.partyId)).toMatchObject({ offered: false });
    expect(await week(his.partyId)).toMatchObject({ state: 'lapsed' });
  });

  // Approved plan for evening work: an evening is confirmed with the week it belongs to, and a Yes
  // switches on nothing that was off.
  it('names his evenings in the question, and keeps a weekday of evenings only as it was', async () => {
    now = new Date('2026-10-06T09:00:00Z');
    const his = await handyman(now);
    await inside((scope) =>
      setStandingDay(
        scope,
        {
          partyId: his.partyId,
          dayOfWeek: 4,
          startTime: '09:00',
          endTime: '18:00',
          isActive: false,
          evening: true,
          by: TEST,
        },
        new Date(now.getTime() + 1),
      ),
    );
    now = new Date('2026-10-18T10:00:00Z');
    await writes(his.phone, 'Morning.');
    await t.admin(`delete from queue.jobs`);
    await scheduleWeekNudges(t.db, business, now);
    now = new Date('2026-10-18T17:00:00Z');
    const [question] = await sentByWorker(his.phone);
    expect(question!.body).toContain(
      'Mon to Wed 09:00 to 18:00; Fri 09:00 to 18:00; evenings Thu 18:00 to 21:00.',
    );

    now = new Date('2026-10-18T17:05:00Z');
    expect(await (await writes(his.phone, 'Yes')).read()).toEqual({
      outcome: 'skipped',
      reason: 'week_confirmed',
    });
    now = new Date('2026-10-28T09:00:00Z');
    expect(await offered(his.partyId)).toMatchObject({ offered: false, eveningMinutes: 180 });
  });

  it('vouches for nothing from a handyman who was not asked in the last week', async () => {
    now = new Date('2026-10-06T09:00:00Z');
    const his = await handyman(now);
    now = new Date('2026-10-28T09:00:00Z');
    const reply = await writes(his.phone, 'Yes');
    expect(await reply.read().catch(() => 'reached the desk')).not.toEqual({
      outcome: 'skipped',
      reason: 'week_confirmed',
    });
    expect(await week(his.partyId)).toMatchObject({ state: 'lapsed' });
  });
});
