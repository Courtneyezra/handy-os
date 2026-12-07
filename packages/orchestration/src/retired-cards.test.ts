/**
 * Intent (the owner's approved change to Ben's cards): open cards of the retired offers to one
 * handyman at a time close, and so do the cards once raised per notice for a number that is not on
 * WhatsApp, which one card per handyman replaces. Every other card stays. Every person is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APPROVED_TEMPLATE_SETTING, exceptionKey, systemActor } from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { deliveryReported, notifyHandyman } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  listOpenExceptions,
  raiseException,
  raiseMessageUnsent,
  raisePaidVersionReplaced,
  raiseUnassigned,
} from '@handy-os/desk';
import { closeRetiredCards } from './retired-cards';

const NOW = new Date('2026-10-08T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const TEST = systemActor('test');
const providers = createFakeProviders();

let t: TestDatabase;
let seeded: SeededBusinesses;
type Business = SeededBusinesses['first'];

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, async (scope) => {
      await writeSetting(scope, { key: 'app.public_origin', value: 'https://app.example.invalid', by: TEST });
      await writeSetting(scope, {
        key: APPROVED_TEMPLATE_SETTING,
        value: { handy_handyman_notice: { approved: true, id: `HX${'a'.repeat(32)}` } },
        by: TEST,
      });
    });
});
afterAll(() => t.close());

async function notice(business: Business, key: string) {
  const sent = await notifyHandyman(
    t.db,
    business,
    {
      jobId: business.jobId,
      contractorPartyId: business.parties.contractor,
      kind: 'offer',
      idempotencyKey: `test:retired:${key}`,
    },
    { providers, now: () => NOW },
  );
  if (sent.outcome !== 'sent') throw new Error(sent.outcome);
  const [turn] = await t.admin<{ conversation_id: string }>(
    'select conversation_id from turns where id = $1',
    [sent.turnId],
  );
  return { ...sent, conversationId: turn!.conversation_id };
}

/** A card as one was raised for each notice before a handyman had one card of their own. */
const noticeCard = (
  business: Business,
  turn: { turnId: string; conversationId: string },
  refusal: string,
  at: Date,
) =>
  withBusiness(t.db, business, (scope) =>
    raiseMessageUnsent(scope, {
      jobId: business.jobId,
      conversationId: turn.conversationId,
      key: turn.turnId,
      refusal,
      by: TEST,
      at,
    }),
  );

const openCards = async (business: Business) =>
  (await withBusiness(t.db, business, listOpenExceptions)).map((card) => ({
    key: card.key,
    raisedAt: card.raisedAt.toISOString(),
  }));

describe('closeRetiredCards', () => {
  it('closes retired offer cards, and replaces a handyman’s notice cards with one', async () => {
    const business = seeded.first;
    const before = await openCards(business);
    const older = await notice(business, 'older');
    const newer = await notice(business, 'newer');
    const fault = await notice(business, 'fault');
    await noticeCard(business, older, 'handyman_notice_not_on_whatsapp', hoursAgo(50));
    await noticeCard(business, newer, 'handyman_notice_not_on_whatsapp', hoursAgo(20));
    await noticeCard(business, fault, 'handyman_notice_delivery_failed', hoursAgo(10));
    await withBusiness(t.db, business, async (scope) => {
      await raiseUnassigned(scope, { jobId: business.jobId, reason: 'offers_ran_out', by: TEST, at: NOW });
      await raisePaidVersionReplaced(scope, { jobId: business.jobId, checkoutId: 'test', by: TEST, at: NOW });
      await raiseException(scope, {
        jobId: business.jobId,
        kind: 'held',
        reason: 'accepted_offer_review',
        context: {},
        key: 'held:test:accepted-offer',
        by: TEST,
        at: NOW,
      });
    });

    expect(await closeRetiredCards(t.db, business, { now: NOW })).toBe(4);
    const added = (await openCards(business)).filter((card) => !before.some((old) => old.key === card.key));
    expect(added).toHaveLength(3);
    expect(added).toEqual(
      expect.arrayContaining([
        { key: 'held:paid_version_replaced:test', raisedAt: NOW.toISOString() },
        {
          key: exceptionKey.handymanNotOnWhatsApp(business.parties.contractor),
          raisedAt: hoursAgo(50).toISOString(),
        },
        { key: exceptionKey.messageUnsent(fault.turnId), raisedAt: hoursAgo(10).toISOString() },
      ]),
    );
    expect(await closeRetiredCards(t.db, business, { now: NOW })).toBe(0);
  });

  it('raises no card for a handyman a notice has reached since', async () => {
    const business = seeded.second;
    const stopped = await notice(business, 'stopped');
    await noticeCard(business, stopped, 'handyman_notice_not_on_whatsapp', hoursAgo(5));
    const reached = await notice(business, 'reached');
    await deliveryReported(
      t.db,
      business,
      { deliveryId: reached.deliveryId!, status: 'delivered' },
      { providers, now: () => NOW },
    );

    await closeRetiredCards(t.db, business, { now: NOW });
    const keys = (await openCards(business)).map((card) => card.key);
    expect(keys).not.toContain(exceptionKey.messageUnsent(stopped.turnId));
    expect(keys).not.toContain(exceptionKey.handymanNotOnWhatsApp(business.parties.contractor));
  });
});
