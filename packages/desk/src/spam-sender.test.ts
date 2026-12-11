/**
 * Intent: the desk tags only a stranger as spam (the spam tagging asked for on 10 Dec 2026, floor
 * 70%): ignoring anyone who works with us, or whose home we look after, would leave them unheard.
 * That a customer with a job is never tagged is tools/v1/spam-sender.test.ts's.
 *
 * Real inbound recording on the embedded test Postgres. Everyone is invented, on Ofcom's drama
 * numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { receiveMessage } from '@handy-os/comms';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addLandlord, assignRole } from '@handy-os/identity';
import { tagReadAsSpam } from './spam-sender';

const by = systemActor('test');
const now = () => new Date('2026-10-06T12:00:00Z');
let t: TestDatabase;
let business: SeededBusiness;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

/** A message from this number, and whether the desk would tag it once read as selling. */
async function tagged(phone: string, known?: (partyId: string) => Promise<unknown>): Promise<boolean> {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'We can bring your business more leads every week',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  if (known) {
    const [from] = await t.admin<{ party_id: string }>(
      'select party_id from party_identifiers where business_id = $1 and value = $2',
      [business.businessId, phone],
    );
    await known(from!.party_id);
  }
  return withBusiness(t.db, business, (scope) =>
    tagReadAsSpam(scope, { turnId: arrived.turnId, confidence: 0.97, at: now() }),
  );
}

const role = (name: 'operator' | 'contractor') => (partyId: string) =>
  withBusiness(t.db, business, (scope) => assignRole(scope, { partyId, role: name, by }));

it('tags a number nobody here knows', async () => {
  expect(await tagged('+447700900831')).toBe(true);
});

it('never tags the office’s own people or a handyman', async () => {
  expect(await tagged('+447700900832', role('operator'))).toBe(false);
  expect(await tagged('+447700900833', role('contractor'))).toBe(false);
});

it('never tags a landlord', async () => {
  const phone = '+447700900834';
  await withBusiness(t.db, business, (scope) =>
    addLandlord(scope, {
      name: 'Pat Example',
      phone,
      kind: 'manager',
      createdFrom: 'staff',
      by: partyActor(business.parties.operator),
    }),
  );
  expect(await tagged(phone)).toBe(false);
});

it('never tags a tenant living in a home we look after', async () => {
  const [tenant] = await t.admin<{ value: string }>(
    "select value from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'",
    [business.businessId, business.parties.tenant],
  );
  expect(await tagged(tenant!.value)).toBe(false);
});
