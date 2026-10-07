/** Call-first with the production worker dependencies, fake models and fake voice only. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import {
  beginInboundCall,
  onAssigneeAnswered,
  onAssigneeStatus,
  onCustomerAnswered,
  onCustomerDialEnded,
  onInboundDialEnded,
  receiveMessage,
} from '@handy-os/comms';
import { createFakeProviders, createFakeVoiceProvider } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { listOpenExceptions, openCaseFileOf, resolveException } from '@handy-os/desk';
import { bookCallback, nextCallbackSlots, remindCallback } from '@handy-os/scheduling';
import { callFirst } from './call-first';
import { workDeskQueue } from './desk-worker';

let t: TestDatabase;
let seeded: SeededBusinesses;
const actor = systemActor('test');
const providers = createFakeProviders();
const voice = createFakeVoiceProvider();
let at = new Date('2026-10-06T10:00:00Z');
const now = () => at;
const bridge = { providers, voice, now, publicBaseUrl: 'https://api.handy.example.invalid' };
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.settings).values({
      id,
      businessId: scope.businessId,
      key: 'call.ben_e164',
      kind: 'value',
      value: '+441632960811',
      changedBy: actor,
    });
    await appendEvent(scope, {
      type: 'setting.changed',
      subjectId: id,
      actor,
      payload: { key: 'call.ben_e164' },
      idempotencyKey: `test:${id}`,
    });
  });
});
afterAll(() => t.close());
let n = 940;
async function write(phone: string, text: string) {
  const result = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'sms',
      from: phone,
      to: seeded.first.businessPhone,
      body: text,
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (result.outcome !== 'recorded') throw new Error(result.outcome);
  return result;
}
const models = () =>
  new FakeModelClient({
    router: ({ n }) => routerReading(n === 1 ? {} : { turnKind: 'answer' }),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
        answeredSubjects: ['job'],
      }),
    composer: ({ n }) =>
      composerWrites(n === 1 ? 'Thanks. Is it a mixer tap or two separate taps?' : 'Thanks for that.'),
  });
async function work(client: FakeModelClient) {
  at = new Date(at.getTime() + 10_000);
  const result = await workDeskQueue(t.db, seeded.first, { providers, bridge, now, desk: { client } });
  expect(result.turns.some((turn) => turn.outcome.outcome === 'failed')).toBe(false);
}

describe('production call-first', () => {
  it('offers after the job description and rings Ben before connecting the customer; a miss texts once and raises call back now', async () => {
    const phone = `+447700900${n++}`;
    const client = models();
    const arrived = await write(phone, 'My kitchen tap is leaking.');
    await work(client);
    expect(
      providers.messaging.sent
        .filter((message) => message.to === phone)
        .map((message) => message.body)
        .join(' '),
    ).not.toContain('Would a quick call help?');
    await write(phone, 'It drips when closed, the mixer tap.');
    await work(client);
    expect(
      providers.messaging.sent
        .filter((message) => message.to === phone)
        .map((message) => message.body)
        .join(' '),
    ).toContain('Would a quick call help?');
    await write(phone, 'Now please');
    await work(client);
    expect(voice.placed.at(-1)).toMatchObject({
      to: '+441632960811',
      from: seeded.first.businessPhone,
      timeoutSeconds: 25,
    });
    const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    const bridgeId = stored?.file.callOffer?.bridgeId;
    expect(bridgeId).toBeTruthy();
    const miss = { callStatus: 'no-answer', callSid: null, durationSeconds: null };
    await onAssigneeStatus(t.db, seeded.first, bridgeId!, miss, bridge);
    await onAssigneeStatus(t.db, seeded.first, bridgeId!, miss, bridge);
    const texts = providers.messaging.sent.filter(
      (message) => message.to === phone && message.body.includes('Sorry we missed your call'),
    );
    expect(texts).toHaveLength(1);
    const rows = await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope));
    expect(
      rows.some((row) => row.reason === 'call_back_now' && row.conversationId === arrived.conversationId),
    ).toBe(true);
    expect(await withBusiness(t.db, seeded.second, (scope) => listOpenExceptions(scope))).toEqual([]);
  });

  it('uses the existing recording and customer dial when Ben answers, and the same retry rings once', async () => {
    const phone = `+447700900${n++}`;
    const arrived = await write(phone, 'My tap is leaking.');
    await work(models());
    const stored = await withBusiness(t.db, seeded.first, (scope) => openCaseFileOf(scope, arrived.partyId));
    const deps = callFirst(t.db, seeded.first, bridge, now);
    const count = voice.placed.length;
    const call = await deps.acts!.ringNow(stored!.file, 'test-human');
    expect(call.ok).toBe(true);
    if (!call.ok) throw new Error(call.detail);
    expect(await deps.acts!.ringNow(stored!.file, 'test-human')).toEqual(call);
    expect(voice.placed.length).toBe(count + 1);
    const twiml = await onAssigneeAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { answeredBy: 'human', callSid: null },
      bridge,
    );
    expect(twiml).toContain(phone);
    expect(twiml).toContain(seeded.first.businessPhone);
    expect(twiml).toContain('record=');
    await onCustomerAnswered(
      t.db,
      seeded.first,
      call.bridgeId,
      { callStatus: 'in-progress', callSid: 'CAcustomer-test', durationSeconds: null },
      bridge,
    );
    await onCustomerDialEnded(
      t.db,
      seeded.first,
      call.bridgeId,
      { dialStatus: 'completed', dialCallSid: 'CAcustomer-test', durationSeconds: 30 },
      bridge,
    );
  });

  it('reserves a chosen callback once, rejects a competing lead and raises a due reminder for Ben', async () => {
    const a = await write(`+447700900${n++}`, 'Need a tap fixed.');
    const b = await write(`+447700900${n++}`, 'Need a door fixed.');
    const slots = await withBusiness(t.db, seeded.first, (scope) => nextCallbackSlots(scope, now()));
    expect(slots).toHaveLength(3);
    const slot = slots[0]!;
    expect(
      await withBusiness(t.db, seeded.first, (scope) => bookCallback(scope, a.conversationId, slot, now())),
    ).toEqual({ ok: true });
    expect(
      await withBusiness(t.db, seeded.first, (scope) => bookCallback(scope, a.conversationId, slot, now())),
    ).toEqual({ ok: true });
    expect(
      await withBusiness(t.db, seeded.first, (scope) => bookCallback(scope, b.conversationId, slot, now())),
    ).toMatchObject({ ok: false, reason: 'taken' });
    const booked = (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).find(
      (row) => row.reason === 'callback_booked',
    )!;
    expect(booked.context).toEqual({ callback: { startsAt: slot.startsAt, endsAt: slot.endsAt } });
    const queued = await t.admin<{ count: number }>(
      'select count(*)::int as count from queue.jobs where business_id = $1 and type = $2',
      [seeded.first.businessId, 'call.remind'],
    );
    expect(queued[0]?.count).toBe(1);
    await withBusiness(t.db, seeded.first, (scope) =>
      remindCallback(scope, booked.id, new Date(slot.startsAt)),
    );
    await withBusiness(t.db, seeded.first, (scope) =>
      remindCallback(scope, booked.id, new Date(slot.startsAt)),
    );
    const reminders = (await withBusiness(t.db, seeded.first, (scope) => listOpenExceptions(scope))).filter(
      (row) => row.key === `call.remind:${booked.id}`,
    );
    expect(reminders).toHaveLength(1);
    await withBusiness(t.db, seeded.first, (scope) =>
      resolveException(scope, { key: booked.key, resolution: 'cleared', by: actor }),
    );
  });

  it('rings Ben first for a new inbound caller and sends the missed-call text after his window', async () => {
    const phone = `+447700900${n++}`;
    const sid = 'CAnew-lead';
    const twiml = await beginInboundCall(
      t.db,
      seeded.first,
      { callSid: sid, from: phone, to: seeded.first.businessPhone },
      bridge,
    );
    expect(twiml).toContain('+441632960811');
    expect(twiml).not.toContain(seeded.first.contractorPhone);
    const [row] = await t.admin<{ id: string }>(
      'select id from bridge_calls where business_id = $1 and parent_call_sid = $2',
      [seeded.first.businessId, sid],
    );
    await onInboundDialEnded(
      t.db,
      seeded.first,
      row!.id,
      'business',
      { dialStatus: 'no-answer', dialCallSid: null, durationSeconds: 0 },
      bridge,
    );
    expect(
      providers.messaging.sent.filter(
        (message) => message.to === phone && message.body.includes('Sorry we missed your call'),
      ),
    ).toHaveLength(1);
  });
});
