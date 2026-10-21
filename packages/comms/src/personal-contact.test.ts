/**
 * Personal numbers never cross (PRD non-negotiable 6), in the one gate: a message carrying another
 * known person's own number or email is refused, whoever wrote it, and nothing leaves. The business's
 * own number, and the recipient's own, pass. Drama numbers only.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partyActor } from '@handy-os/contracts';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { sendMessage, type OutboundMessage } from './gate';
import { receiveMessage } from './inbound';
import { createFakeProviders, type FakeProviders } from './providers/fakes';

const NOW = new Date('2026-10-06T12:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  // She has written in on WhatsApp, so a reply may go.
  await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${seeded.first.customerPhone}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Hello',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
});
afterAll(() => t.close());

/** 07700 900123 as a person would write +447700900123. */
const spoken = (e164: string) => `0${e164.slice(3, 7)} ${e164.slice(7)}`;

const reply = (body: string): OutboundMessage => ({
  sender: 'desk.human_reply',
  approver: partyActor(seeded.first.parties.operator),
  toPartyId: seeded.first.parties.customer,
  body,
  idempotencyKey: `test:${randomUUID()}`,
});
const send = (message: OutboundMessage) =>
  sendMessage(t.db, seeded.first, message, { providers, now: () => NOW });

describe('personal numbers never cross (PRD non-negotiable 6)', () => {
  it('refuses a reply to the customer that carries the handyman’s own number, however it is written, and sends nothing', async () => {
    const before = providers.messaging.sent.length;
    const national = `0${seeded.first.contractorPhone.slice(3)}`;
    for (const number of [
      seeded.first.contractorPhone,
      spoken(seeded.first.contractorPhone),
      `00${seeded.first.contractorPhone.slice(1)}`,
      `0044 ${national.slice(1, 5)} ${national.slice(5)}`,
      `(${national.slice(0, 5)}) ${national.slice(5)}`,
      `${national.slice(0, 5)}.${national.slice(5, 8)}.${national.slice(8)}`,
    ]) {
      const result = await send(reply(`You can text him direct on ${number}.`));
      expect(result).toMatchObject({ outcome: 'refused', reason: 'personal_contact' });
    }
    expect(providers.messaging.sent.length).toBe(before);
  });

  it('refuses personal numbers followed by numeric arrival instructions', async () => {
    const before = providers.messaging.sent.length;
    const national = `0${seeded.first.contractorPhone.slice(3)}`;
    for (const number of [
      seeded.first.contractorPhone,
      spoken(seeded.first.contractorPhone),
      `00${seeded.first.contractorPhone.slice(1)}`,
      `0044 ${national.slice(1, 5)} ${national.slice(5)}`,
      national,
      `${national.slice(0, 5)} ${national.slice(5)}`,
    ]) {
      expect(await send(reply(`Call ${number} 10 minutes before arrival`))).toMatchObject({
        outcome: 'refused',
        reason: 'personal_contact',
      });
    }
    expect(providers.messaging.sent.length).toBe(before);
  });

  it('lets the business’s own number and her own number through', async () => {
    expect(await send(reply(`Call us on ${spoken(seeded.first.businessPhone)} any time.`))).toMatchObject({
      outcome: 'sent',
    });
    expect(
      await send(reply(`We have your number as ${spoken(seeded.first.customerPhone)}, is that right?`)),
    ).toMatchObject({ outcome: 'sent' });
  });
});
