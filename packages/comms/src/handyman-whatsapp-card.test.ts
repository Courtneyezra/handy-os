/**
 * Intent (the owner's approved change to Ben's cards): a handyman whose number is not on WhatsApp has
 * one card naming him, not one per notice, and it closes when a notice reaches him. Any other fault
 * keeps a card of its own. Every person here is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { APPROVED_TEMPLATE_SETTING, exceptionKey, systemActor } from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import { deliveryReported } from './gate';
import { notifyHandyman } from './handyman-notice';
import { receiveMessage } from './inbound';
import { createFakeProviders, type FakeProviders } from './providers/fakes';

const now = () => new Date('2026-10-08T12:00:00Z');
const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;

type Business = SeededBusinesses['first'];

const set = (
  business: Business,
  key: 'app.public_origin' | typeof APPROVED_TEMPLATE_SETTING,
  value: unknown,
) => withBusiness(t.db, business, (scope) => writeSetting(scope, { key, value, by: TEST }));

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // The origin and the approved template take a notice to the provider with no window open.
  for (const business of [seeded.first, seeded.second]) {
    await set(business, 'app.public_origin', 'https://app.example.invalid');
    await set(business, APPROVED_TEMPLATE_SETTING, {
      handy_handyman_notice: { approved: true, id: `HX${'a'.repeat(32)}` },
    });
  }
});
afterAll(() => t.close());
// A refusal set on a fake provider stays set, and the two businesses share the handyman's number.
let run = 0;
beforeEach(() => {
  providers = createFakeProviders(`-${++run}`);
});

const notify = (business: Business, key: string) =>
  notifyHandyman(
    t.db,
    business,
    {
      jobId: business.jobId,
      contractorPartyId: business.parties.contractor,
      kind: 'offer',
      idempotencyKey: `test:card:${key}`,
    },
    { providers, now },
  );

const unsentCards = async (business: Business) =>
  (await withBusiness(t.db, business, listOpenExceptions))
    .filter((card) => card.kind === 'message_unsent')
    .map((card) => ({ key: card.key, jobId: card.jobId, context: card.context }));

const oneCard = (business: Business) => [
  {
    key: exceptionKey.handymanNotOnWhatsApp(business.parties.contractor),
    jobId: null,
    context: { refusal: 'handyman_notice_not_on_whatsapp', handymanPartyId: business.parties.contractor },
  },
];

const delivered = (deliveryId: string, business: Business) =>
  deliveryReported(t.db, business, { deliveryId, status: 'delivered' }, { providers, now });

describe('a handyman whose number is not on WhatsApp', () => {
  it('has one card for three refused notices, closed when the next one is delivered', async () => {
    const business = seeded.first;
    providers.messaging.failNext('whatsapp', business.contractorPhone, 63003);
    for (const key of ['first', 'second', 'third'])
      expect(await notify(business, key)).toMatchObject({ outcome: 'failed' });
    expect(await unsentCards(business)).toEqual(oneCard(business));

    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${business.contractorPhone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'I have WhatsApp now.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    providers = createFakeProviders('-reached');
    const next = await notify(business, 'fourth');
    if (next.outcome !== 'sent') throw new Error(next.outcome);
    // Accepted by the provider is not yet with him.
    expect(await unsentCards(business)).toEqual(oneCard(business));
    await delivered(next.deliveryId!, business);
    expect(await unsentCards(business)).toEqual([]);
  });

  it('keeps one card when the refusal comes as a delivery report and a later notice is stopped', async () => {
    const business = seeded.second;
    const first = await notify(business, 'report');
    if (first.outcome !== 'sent') throw new Error(first.outcome);
    await deliveryReported(
      t.db,
      business,
      { deliveryId: first.deliveryId!, status: 'failed', code: 63003 },
      { providers, now },
    );
    expect(await unsentCards(business)).toEqual(oneCard(business));
    expect(await notify(business, 'later')).toMatchObject({ outcome: 'failed' });
    expect(await unsentCards(business)).toEqual(oneCard(business));
  });
});

describe('a handyman on WhatsApp', () => {
  it('has a card for the notice that did not arrive', async () => {
    const business = seeded.first;
    providers.messaging.failNext('whatsapp', business.contractorPhone, 30008);
    const result = await notify(business, 'fault');
    if (result.outcome !== 'failed') throw new Error(result.outcome);
    expect(await unsentCards(business)).toEqual([
      {
        key: exceptionKey.messageUnsent(result.turnId),
        jobId: business.jobId,
        context: { refusal: 'handyman_notice_provider_error' },
      },
    ]);
  });
});
