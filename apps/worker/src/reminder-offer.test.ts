/**
 * When the desk offers the refusal of quote reminders (HAO-1956, the captain's route "offer the
 * opt-out when we take the number"): on the first reply to a customer, once, and never to a chat begun
 * before the offer existed, nor to a customer holding a stop (the gate would refuse the whole reply).
 * The embedded test Postgres and the fake providers; everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { customerInputSequence, deliveryReported, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { REMINDER_OPT_OUT_LINE, partyActor, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { recordOptOut, reminderOptOutOffered } from '@handy-os/identity';
import { REMINDER_OFFER_LINE, reminderOfferPort } from './reminder-offer';

let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
const now = () => new Date('2027-01-12T10:00:00Z');
let serial = 700;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

async function newCustomer() {
  const phone = `+447700900${serial++}`;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Can you fix a dripping tap?',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  return { partyId: arrived.partyId, phone };
}

const port = () => reminderOfferPort(t.db, business);

it('is due for a customer the desk has not written to or offered the refusal', async () => {
  const { partyId } = await newCustomer();
  expect(await port().due(partyId, 'whatsapp')).toBe(true);
});

// HAO-1956 engineering call: a text has a segment cap the line would break, so it is never offered there.
it('is never due on a text, whoever the customer is', async () => {
  const { partyId } = await newCustomer();
  expect(await port().due(partyId, 'sms')).toBe(false);
  expect(await port().due(partyId, 'whatsapp')).toBe(true);
  expect(await port().due(partyId, 'email')).toBe(true);
});

const sendOffer = async (partyId: string) => {
  const sent = await sendMessage(
    t.db,
    business,
    {
      sender: 'system.greeting_followup',
      approver: systemActor('greeting_followup'),
      toPartyId: partyId,
      channel: 'whatsapp',
      body: `Hi, what can we help you with?\n\n${REMINDER_OPT_OUT_LINE}`,
      lines: [REMINDER_OFFER_LINE],
      preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, partyId)),
      idempotencyKey: `test:offer:${randomUUID()}`,
    },
    { providers, now },
  );
  if (sent.outcome !== 'sent') throw new Error(sent.outcome);
  return sent;
};
const offered = (partyId: string) =>
  withBusiness(t.db, business, (scope) => reminderOptOutOffered(scope, partyId));
const report = (deliveryId: string, status: 'delivered' | 'failed') =>
  deliveryReported(
    t.db,
    business,
    { deliveryId, status, ...(status === 'failed' ? { code: 63016 } : {}) },
    { providers, now },
  );

it('counts as offered only once the message carrying the line is reported delivered', async () => {
  const { partyId } = await newCustomer();
  expect(await offered(partyId)).toBe(false);
  const sent = await sendOffer(partyId);
  // The provider has taken it; nothing says the customer has it, so no reminder rests on it yet.
  expect(await offered(partyId)).toBe(false);
  expect(await port().due(partyId, 'whatsapp')).toBe(false);
  await report(sent.deliveryId!, 'delivered');
  expect(await offered(partyId)).toBe(true);
});

it('never counts a message the provider reports failed', async () => {
  const { partyId } = await newCustomer();
  const sent = await sendOffer(partyId);
  await report(sent.deliveryId!, 'failed');
  expect(await offered(partyId)).toBe(false);
});

it('does not count words that quote the line but went without its fixed-line record', async () => {
  const { partyId } = await newCustomer();
  const sent = await sendMessage(
    t.db,
    business,
    {
      sender: 'system.greeting_followup',
      approver: systemActor('greeting_followup'),
      toPartyId: partyId,
      channel: 'whatsapp',
      body: REMINDER_OPT_OUT_LINE,
      preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, partyId)),
      idempotencyKey: `test:unrecorded:${randomUUID()}`,
    },
    { providers, now },
  );
  expect(sent.outcome).toBe('sent');
  expect(await offered(partyId)).toBe(false);
});

it('is not due for a chat the desk had already written in before the offer existed', async () => {
  const { partyId } = await newCustomer();
  const sent = await sendMessage(
    t.db,
    business,
    {
      sender: 'system.greeting_followup',
      approver: systemActor('greeting_followup'),
      toPartyId: partyId,
      channel: 'whatsapp',
      body: 'Hi, just checking in. What can we help you with?',
      preparedThrough: await withBusiness(t.db, business, (scope) => customerInputSequence(scope, partyId)),
      idempotencyKey: `test:said:${randomUUID()}`,
    },
    { providers, now },
  );
  expect(sent.outcome).toBe('sent');
  expect(await port().due(partyId, 'whatsapp')).toBe(false);
});

it('is not due for a customer holding a stop of any scope', async () => {
  const { partyId } = await newCustomer();
  await withBusiness(t.db, business, async (scope) => {
    const [identifier] = await scope.tx
      .select({ id: schema.partyIdentifiers.id })
      .from(schema.partyIdentifiers)
      .where(
        and(
          eq(schema.partyIdentifiers.businessId, scope.businessId),
          eq(schema.partyIdentifiers.partyId, partyId),
        ),
      );
    await recordOptOut(scope, {
      partyId,
      identifierId: identifier!.id,
      scope: 'marketing',
      by: partyActor(partyId),
    });
  });
  expect(await port().due(partyId, 'whatsapp')).toBe(false);
});
