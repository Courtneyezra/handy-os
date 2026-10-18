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
  return { phone, send };
}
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
  expect(await c.send(inboundHoldingBody(business.businessPhone))).toMatchObject({
    outcome: 'sent',
    channel: 'sms',
    fellBack: true,
  });
});
it('applies approved copy to delivery-callback fallback too', async () => {
  for (const approved of [false, true]) {
    const c = await customer();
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
