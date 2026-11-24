import { customerInputSequence } from './inbound-currentness';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  agentActor,
  INBOUND_HOLDING_COPY,
  inboundHoldingBody,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { receiveMessage } from './inbound';
import { sendMessage, deliveryReported } from './gate';
import { withBusiness } from '@handy-os/db';
import { listOpenExceptions, RE_COMES_BACK } from '@handy-os/desk';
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
        preparedThrough: 0,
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

it('words the WhatsApp pointer without a promise to come back (the 18 Sep 2026 ruling)', () => {
  expect(inboundHoldingBody('+447700900123')).toBe(
    "Hi, this is Handy Services. We're on WhatsApp at +447700900123, message us there and we'll get you sorted.",
  );
  expect(RE_COMES_BACK.test(INBOUND_HOLDING_COPY)).toBe(false);
});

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

it.each(['agent.desk', 'system.case_router'] as const)(
  'lets %s answer by SMS, in any words, someone who wrote to us by SMS (the founder’s decision of 18 Nov 2026)',
  async (sender) => {
    const c = await customer('sms');
    const words = "Thanks, what's the postcode for the job?";
    const answer = async (to: string) =>
      sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, to)),
          sender,
          approver: sender === 'agent.desk' ? agentActor('desk') : systemActor('case_router'),
          toPartyId: to,
          channel: 'sms',
          body: words,
          ...(sender === 'agent.desk' ? { runId: randomUUID() } : {}),
          idempotencyKey: randomUUID(),
        },
        { providers, now },
      );
    expect(await answer(c.partyId)).toMatchObject({ outcome: 'sent', channel: 'sms' });
    expect(providers.messaging.sent.filter((m) => m.to === c.phone)).toMatchObject([
      { channel: 'sms', body: words },
    ]);
    // Ben's own words keep the approved-copy rule, and someone who wrote only on WhatsApp gets no SMS.
    expect(await c.send(words, 'sms')).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
    const other = await customer();
    expect(await answer(other.partyId)).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
  },
);

it.each([
  [
    'system.notification',
    "You're booked with Test Handyman on Tuesday 6 October. We'll message you when he sets off.",
  ],
  ['system.notification', 'Test Handyman is on the way.'],
  ['system.notification', 'Test Handyman has arrived.'],
  ['system.notification', 'Test Handyman has finished the work.'],
  [
    'system.notification',
    'Test Handyman has found extra work: tap, £25.00; new job total £125.00. It waits for you to accept it before he starts. Accept or decline it here: https://quotes.example.invalid/test',
  ],
  ['system.notification', 'Test Handyman will do the extra work (tap).'],
  [
    'system.invoice',
    'Your invoice INV-1 is ready. £25.00 has been paid and £100.00 is due by 20 October 2026. The VAT inside the balance is £16.67.',
  ],
  ['system.call_bridge', 'Sorry we missed you, when suits for a call? Or you can send photos here.'],
  [
    'system.call_bridge',
    "Sorry, Test couldn't take your call just now. They've been told you rang and will ring you back.",
  ],
] as const)('retains approved %s SMS copy: %s', async (sender, body) => {
  const c = await customer('sms');
  const send = async (words: string) =>
    sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, c.partyId),
        ),
        sender,
        approver: systemActor(sender.slice('system.'.length)),
        toPartyId: c.partyId,
        channel: 'sms',
        body: words,
        idempotencyKey: randomUUID(),
      },
      { providers, now },
    );
  expect(await send(body)).toMatchObject({ outcome: 'sent', channel: 'sms' });
  expect(providers.messaging.sent.filter((m) => m.to === c.phone)).toMatchObject([{ body }]);
  expect(await send(`${body} Changed copy.`)).toMatchObject({
    outcome: 'refused',
    reason: 'not_permitted',
  });
  expect(await c.send(body, 'sms')).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
});

it.each(['immediate', 'callback'] as const)(
  'delivers the approved missed-call acknowledgement by SMS after %s recipient rejection',
  async (path) => {
    const c = await customer();
    if (path === 'immediate') providers.messaging.failNext('whatsapp', c.phone, 63003);
    const sent = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, c.partyId),
        ),
        sender: 'system.call_bridge',
        approver: systemActor('call_bridge'),
        toPartyId: c.partyId,
        channel: 'whatsapp',
        template: { id: 'missed_call_ack' },
        body: '',
        idempotencyKey: randomUUID(),
      },
      { providers, now },
    );
    if (path === 'callback') {
      if (sent.outcome !== 'sent') throw new Error(sent.outcome);
      expect(
        await deliveryReported(
          t.db,
          business,
          { deliveryId: sent.deliveryId!, status: 'failed', code: 63003 },
          { providers, now },
        ),
      ).toMatchObject({ outcome: 'fell_back' });
    } else expect(sent).toMatchObject({ outcome: 'sent', channel: 'sms', fellBack: true });
    expect(providers.messaging.sent.filter((m) => m.to === c.phone && m.channel === 'sms')).toMatchObject([
      { body: expect.stringContaining('sorry we missed your call') },
    ]);
  },
);
