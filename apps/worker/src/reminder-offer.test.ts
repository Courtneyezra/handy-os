/**
 * When the desk offers the refusal of quote reminders (HAO-1956, the captain's route "offer the
 * opt-out when we take the number"): on the first reply to a customer, once, and never to a chat begun
 * before the offer existed, nor to a customer holding a stop (the gate would refuse the whole reply).
 * The embedded test Postgres and the fake providers; everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { customerInputSequence, receiveMessage, sendMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { recordOptOut } from '@handy-os/identity';
import { reminderOfferPort } from './reminder-offer';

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
  expect(await port().due(partyId)).toBe(true);
});

it('is no longer due once the offer is recorded', async () => {
  const { partyId } = await newCustomer();
  await port().record(partyId, 'whatsapp', now());
  expect(await port().due(partyId)).toBe(false);
  expect(
    await t.admin(`select 1 from events where subject_id = $1 and type = 'reminder.opt_out_offered'`, [
      partyId,
    ]),
  ).toHaveLength(1);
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
  expect(await port().due(partyId)).toBe(false);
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
  expect(await port().due(partyId)).toBe(false);
});
