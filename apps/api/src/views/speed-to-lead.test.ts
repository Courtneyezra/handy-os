import { customerInputSequence } from '@handy-os/comms';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { beginInboundCall, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { agentActor, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import { speedToLead } from './speed-to-lead';
let t: TestDatabase;
let seeded: SeededBusinesses;
const providers = createFakeProviders();
const start = new Date('2026-10-06T10:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());
describe('speed to lead', () => {
  it('starts at the first inbound, ignores automated replies and stops at the first human reply', async () => {
    const received = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: 'whatsapp:+447700900980',
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Please fix my tap.',
        providerMessageId: randomUUID(),
      },
      { now: () => start },
    );
    if (received.outcome !== 'recorded') throw new Error(received.outcome);
    await sendMessage(
      t.db,
      seeded.first,
      {
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, received.partyId),
        ),
        sender: 'agent.desk',
        approver: agentActor('desk'),
        toPartyId: received.partyId,
        channel: 'whatsapp',
        body: 'Thanks for your enquiry.',
        idempotencyKey: 'speed-ai',
        runId: randomUUID(),
      },
      { providers, now: () => new Date('2026-10-06T10:01:00Z') },
    );
    const read = (at: string) =>
      withBusiness(t.db, seeded.first, (scope) => speedToLead(scope, new Date(at)));
    expect(
      (await read('2026-10-06T10:05:00Z')).find((lead) => lead.conversationId === received.conversationId),
    ).toMatchObject({ workingMinutes: 5, overdue: false, firstHumanContactAt: null });
    expect(
      (await read('2026-10-06T10:06:00Z')).find((lead) => lead.conversationId === received.conversationId),
    ).toMatchObject({ workingMinutes: 6, overdue: true });
    const contact = new Date('2026-10-06T10:07:00Z');
    const human = await sendMessage(
      t.db,
      seeded.first,
      {
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, received.partyId),
        ),
        sender: 'desk.human_reply',
        approver: partyActor(seeded.first.parties.operator),
        toPartyId: received.partyId,
        channel: 'whatsapp',
        body: 'I can help with that tap.',
        idempotencyKey: 'speed-human',
      },
      { providers, now: () => contact },
    );
    expect(human.outcome).toBe('sent');
    expect(
      (await read('2026-10-06T11:00:00Z')).find((lead) => lead.conversationId === received.conversationId),
    ).toMatchObject({
      elapsedMinutes: 7,
      workingMinutes: 7,
      overdue: false,
      firstHumanContactAt: contact.toISOString(),
    });
    expect(
      (await withBusiness(t.db, seeded.second, (scope) => speedToLead(scope, contact))).some(
        (lead) => lead.conversationId === received.conversationId,
      ),
    ).toBe(false);
  });
  it('excludes closed hours and reads the business threshold', async () => {
    const received = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'sms',
        from: '+447700900981',
        to: seeded.first.businessPhone,
        body: 'Please fix my door.',
        providerMessageId: randomUUID(),
      },
      { now: () => new Date('2026-10-09T17:30:00Z') },
    );
    if (received.outcome !== 'recorded') throw new Error(received.outcome);
    const monday = new Date('2026-10-12T07:04:00Z');
    const read = () => withBusiness(t.db, seeded.first, (scope) => speedToLead(scope, monday));
    expect((await read()).find((lead) => lead.conversationId === received.conversationId)).toMatchObject({
      workingMinutes: 4,
      overdue: false,
    });
    await withBusiness(t.db, seeded.first, async (scope) => {
      const id = randomUUID();
      const key = 'call.speed_to_lead_minutes';
      await scope.tx.insert(schema.settings).values({
        id,
        businessId: scope.businessId,
        key,
        value: 3,
        kind: 'value',
        changedBy: systemActor('test'),
      });
      await appendEvent(scope, {
        type: 'setting.changed',
        subjectId: id,
        actor: systemActor('test'),
        payload: { key },
        idempotencyKey: `speed:${id}`,
      });
    });
    expect((await read()).find((lead) => lead.conversationId === received.conversationId)).toMatchObject({
      overdue: true,
    });
  });
  it('starts a new phone lead at the inbound call and counts contact only when its bridge connects', async () => {
    const deps = { publicBaseUrl: 'https://api.handy.example.invalid', providers, now: () => start };
    await beginInboundCall(
      t.db,
      seeded.second,
      { callSid: 'CAspeed-lead', from: '+447700900982', to: seeded.second.businessPhone },
      deps,
    );
    const [row] = await t.admin<{ id: string; conversation_id: string }>(
      'select id, conversation_id from bridge_calls where business_id = $1 and parent_call_sid = $2',
      [seeded.second.businessId, 'CAspeed-lead'],
    );
    const leads = await withBusiness(t.db, seeded.second, (scope) =>
      speedToLead(scope, new Date('2026-10-06T10:06:00Z')),
    );
    expect(leads.find((lead) => lead.conversationId === row?.conversation_id)).toMatchObject({
      overdue: true,
      firstInboundAt: start.toISOString(),
    });
  });
  it('lists a lead for a week from its latest new enquiry, never from an old one', async () => {
    const write = (body: string, at: string) =>
      receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'sms',
          from: '+447700900983',
          to: seeded.first.businessPhone,
          body,
          providerMessageId: randomUUID(),
        },
        { now: () => new Date(at) },
      );
    const old = await write('Please fix my fence.', '2026-09-01T10:00:00Z');
    if (old.outcome !== 'recorded') throw new Error(old.outcome);
    await sendMessage(
      t.db,
      seeded.first,
      {
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
          customerInputSequence(scope, old.partyId),
        ),
        sender: 'desk.human_reply',
        approver: partyActor(seeded.first.parties.operator),
        toPartyId: old.partyId,
        channel: 'sms',
        body: 'Happy to help with the fence.',
        idempotencyKey: 'speed-old-human',
      },
      { providers, now: () => new Date('2026-09-01T10:02:00Z') },
    );
    const read = (at: string) =>
      withBusiness(t.db, seeded.first, async (scope) =>
        (await speedToLead(scope, new Date(at))).find((lead) => lead.conversationId === old.conversationId),
      );
    expect(await read('2026-09-01T10:03:00Z')).toMatchObject({ overdue: false });
    expect(await read('2026-09-08T10:00:00Z')).toBeUndefined();
    await write('Can you also look at my shed door?', '2026-10-07T10:00:00Z');
    expect(await read('2026-10-07T10:10:00Z')).toMatchObject({
      firstInboundAt: '2026-10-07T10:00:00.000Z',
      firstHumanContactAt: null,
      overdue: true,
    });
  });
});
