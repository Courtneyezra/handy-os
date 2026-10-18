import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { inboundHoldingBody, partyActor } from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { receiveMessage } from './inbound';
import { sendMessage, deliveryReported } from './gate';
import { withBusiness } from '@handy-os/db';
import { listOpenExceptions } from '@handy-os/desk';
import { setConversationControl } from './conversations';
import { sendHoldingReply } from './inbound-holding';
import { createFakeProviders } from './providers/fakes';

let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
const now = () => new Date('2026-10-06T12:00:00Z');
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());
let serial = 850;
async function customer(channel: 'whatsapp' | 'sms' = 'whatsapp') {
  const phone = `+447700900${serial++}`;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel,
      from: channel === 'whatsapp' ? `whatsapp:${phone}` : phone,
      to: channel === 'whatsapp' ? `whatsapp:${business.businessPhone}` : business.businessPhone,
      body: 'Hello',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  const send = (body: string, channel: 'sms' | 'whatsapp' = 'whatsapp') =>
    sendMessage(
      t.db,
      business,
      {
        sender: 'desk.human_reply',
        approver: partyActor(business.parties.operator),
        toPartyId: arrived.partyId,
        body,
        channel,
        idempotencyKey: randomUUID(),
      },
      { providers, now },
    );
  return { phone, send, partyId: arrived.partyId, conversationId: arrived.conversationId };
}
async function receiveSms(phone: string) {
  return receiveMessage(
    t.db,
    business,
    {
      channel: 'sms',
      from: phone,
      to: business.businessPhone,
      body: 'Hello by SMS',
      providerMessageId: randomUUID(),
    },
    { now },
  );
}

it.each(['immediate', 'callback'] as const)(
  'an unproven SMS number reaches Ben after %s WhatsApp rejection',
  async (path) => {
    const c = await customer();
    await customer('sms');
    if (path === 'immediate') providers.messaging.failNext('whatsapp', c.phone, 63003);
    const sent = await c.send(inboundHoldingBody(business.businessPhone));
    if (path === 'callback') {
      if (sent.outcome !== 'sent') throw new Error(sent.outcome);
      expect(
        await deliveryReported(
          t.db,
          business,
          { deliveryId: sent.deliveryId!, status: 'failed', code: 63003 },
          { providers, now },
        ),
      ).toMatchObject({ outcome: 'failed' });
    } else expect(sent.outcome).toBe('failed');
    expect(providers.messaging.sent.filter((m) => m.to === c.phone && m.channel === 'sms')).toEqual([]);
    const open = await withBusiness(t.db, business, listOpenExceptions);
    expect(open.some((e) => e.conversationId === c.conversationId && e.reason === 'message_unsent')).toBe(
      true,
    );
  },
);

it('refuses free text and approved SMS when WhatsApp availability is present or unknown', async () => {
  const c = await customer();
  expect(await c.send('arbitrary free text', 'sms')).toMatchObject({
    outcome: 'refused',
    reason: 'not_permitted',
  });
  expect(await c.send(inboundHoldingBody(business.businessPhone), 'sms')).toMatchObject({
    outcome: 'refused',
    reason: 'not_permitted',
  });
  expect(providers.messaging.sent.filter((m) => m.to === c.phone)).toEqual([]);
  const unknown = await customer('sms');
  expect(await unknown.send(inboundHoldingBody(business.businessPhone), 'sms')).toMatchObject({
    outcome: 'refused',
  });
});
it('permits only approved copy after a synchronous recipient rejection', async () => {
  const c = await customer();
  providers.messaging.failNext('whatsapp', c.phone, 63003);
  expect(await c.send('arbitrary free text')).toMatchObject({ outcome: 'failed' });
  expect(providers.messaging.sent.filter((m) => m.to === c.phone)).toEqual([]);
  expect(await c.send('arbitrary free text', 'sms')).toMatchObject({ outcome: 'refused' });
  expect(await c.send(inboundHoldingBody(business.businessPhone), 'sms')).toMatchObject({
    outcome: 'sent',
    channel: 'sms',
  });
  await receiveSms(c.phone);
  expect(await c.send(inboundHoldingBody(business.businessPhone))).toMatchObject({
    outcome: 'sent',
    channel: 'sms',
    fellBack: true,
  });
});
it('applies approved copy to delivery-callback fallback too', async () => {
  for (const approved of [false, true]) {
    const c = await customer();
    await receiveSms(c.phone);
    const sent = await c.send(approved ? inboundHoldingBody(business.businessPhone) : 'free text');
    if (sent.outcome !== 'sent') throw new Error(sent.outcome);
    const report = await deliveryReported(
      t.db,
      business,
      {
        deliveryId: sent.deliveryId!,
        status: 'failed',
        code: 63003,
        correlation: { turnId: sent.turnId, channel: 'whatsapp' },
      },
      { providers, now },
    );
    expect(report.outcome).toBe(approved ? 'fell_back' : 'failed');
    expect(providers.messaging.sent.filter((m) => m.to === c.phone && m.channel === 'sms')).toHaveLength(
      approved ? 1 : 0,
    );
  }
});

it.each([false, true])(
  'answers an inbound SMS once without a WhatsApp precondition; known WhatsApp=%s',
  async (known) => {
    const c = await customer('sms');
    if (known)
      await receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${c.phone}`,
          to: `whatsapp:${business.businessPhone}`,
          body: 'Hello',
          providerMessageId: randomUUID(),
        },
        { now },
      );
    const reply = { partyId: c.partyId, conversationId: c.conversationId, channel: 'sms' as const };
    expect(await sendHoldingReply(t.db, business, reply, { providers, now })).toMatchObject({
      outcome: 'sent',
      channel: 'sms',
    });
    expect(await sendHoldingReply(t.db, business, reply, { providers, now })).toMatchObject({
      outcome: 'sent',
      duplicate: true,
    });
    expect(providers.messaging.sent.filter((m) => m.to === c.phone && m.channel === 'sms')).toHaveLength(1);
  },
);

it('records an unsuccessful holding reply on Ben’s queue', async () => {
  const c = await customer('sms');
  providers.messaging.failNext('sms', c.phone, 30006);
  const reply = { partyId: c.partyId, conversationId: c.conversationId, channel: 'sms' as const };
  expect(await sendHoldingReply(t.db, business, reply, { providers, now })).toMatchObject({
    outcome: 'failed',
  });
  const open = await withBusiness(t.db, business, listOpenExceptions);
  expect(
    open.some((e) => e.reason === 'inbound_holding_failed' && e.conversationId === c.conversationId),
  ).toBe(true);
});

it('records a refused holding reply instead of silently discarding it', async () => {
  const c = await customer('sms');
  await withBusiness(t.db, business, (scope) =>
    setConversationControl(scope, {
      conversationId: c.conversationId,
      control: 'human',
      by: partyActor(business.parties.operator),
      at: now(),
    }),
  );
  const reply = { partyId: c.partyId, conversationId: c.conversationId, channel: 'sms' as const };
  expect(await sendHoldingReply(t.db, business, reply, { providers, now })).toMatchObject({
    outcome: 'refused',
    reason: 'person_in_control',
  });
  const open = await withBusiness(t.db, business, listOpenExceptions);
  expect(
    open.find((e) => e.reason === 'inbound_holding_failed' && e.conversationId === c.conversationId)?.context,
  ).toEqual({ failures: ['refused', 'person_in_control'] });
});
