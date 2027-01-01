/**
 * Intent: HAO-1783, the effect key. A message carries one effect key, recorded when its turn is reserved
 * and before the wire is touched. A retry with the same key, or a send whose answer was lost, never asks
 * the provider again: the effect is held as unknown, and the provider's later receipt confirms it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { agentActor, partyActor } from '@handy-os/contracts';
import { readEffect, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { customerInputSequence } from './inbound-currentness';
import { deliveryReported, reconcilePendingSends, sendMessage, PENDING_SEND_MAX_AGE_MS } from './gate';
import { receiveMessage } from './inbound';
import { messageEffectKey } from './message-effect';
import { createFakeProviders } from './providers/fakes';
import { ProviderSendError } from './providers/types';

const NOW = new Date('2026-10-06T12:00:00Z');
let t: TestDatabase;
let seeded: SeededBusinesses;
/** One set of providers for the file: the delivery id a fake hands out is unique across turns. */
const providers = createFakeProviders();
const accepting = providers.messaging.sendWhatsApp;
// A test that swaps the transport never leaves it swapped for the next.
afterEach(() => {
  providers.messaging.sendWhatsApp = accepting;
});
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function customer() {
  const business = seeded.first;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${business.customerPhone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Hi, can you fix my tap?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => NOW },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived.partyId;
}

const message = (toPartyId: string, key: string) => ({
  sender: 'desk.human_reply' as const,
  approver: partyActor(seeded.first.parties.operator),
  toPartyId,
  body: 'Is it dripping from the spout or the base?',
  idempotencyKey: key,
});

const effectOf = (turnId: string) =>
  withBusiness(t.db, seeded.first, (scope) => readEffect(scope, messageEffectKey(turnId, 'whatsapp', 0)));

describe('a message under the one effect key', () => {
  it('is confirmed once the provider takes it, and a retry with the same key asks the provider no more', async () => {
    const to = await customer();
    const key = `test:${randomUUID()}`;
    const first = await sendMessage(t.db, seeded.first, message(to, key), { providers, now: () => NOW });
    const retry = await sendMessage(t.db, seeded.first, message(to, key), { providers, now: () => NOW });
    if (first.outcome !== 'sent' || retry.outcome !== 'sent') throw new Error('both reads are sent');
    expect(providers.messaging.sent).toHaveLength(1); // first test of the file
    const effect = await effectOf(first.turnId);
    expect([effect?.kind, effect?.state, effect?.submissions, effect?.providerReference]).toEqual([
      'message',
      'confirmed',
      1,
      first.deliveryId,
    ]);
    expect(retry.turnId).toBe(first.turnId);
  });

  it('holds a send whose answer was lost as unknown, never resends it, and a delivery receipt confirms it', async () => {
    const taken = providers.messaging.sendWhatsApp.bind(providers.messaging);
    const before = providers.messaging.sent.length;
    providers.messaging.sendWhatsApp = async (m) => {
      await taken(m);
      throw new ProviderSendError('timeout after the provider took it', null);
    };
    const to = await customer();
    const key = `test:${randomUUID()}`;
    const first = await sendMessage(t.db, seeded.first, message(to, key), { providers, now: () => NOW });
    if (first.outcome !== 'unknown') throw new Error(`the send read ${first.outcome}`);
    expect((await effectOf(first.turnId))?.state).toBe('submitted_unknown');
    const retry = await sendMessage(t.db, seeded.first, message(to, key), { providers, now: () => NOW });
    providers.messaging.sendWhatsApp = taken;
    expect([retry.outcome, providers.messaging.sent.length - before]).toEqual(['unknown', 1]);

    const sid = providers.messaging.sent[before]!.id;
    const reported = await deliveryReported(
      t.db,
      seeded.first,
      {
        deliveryId: sid,
        status: 'delivered',
        correlation: { turnId: first.turnId, channel: 'whatsapp' },
      },
      { providers, now: () => NOW },
    );
    expect(reported.outcome).toBe('delivered');
    const settled = await effectOf(first.turnId);
    expect([settled?.state, settled?.providerReference, providers.messaging.sent.length - before]).toEqual([
      'confirmed',
      sid,
      1,
    ]);
  });

  it('holds a turn a restart finds still pending as unknown, without a send', async () => {
    providers.messaging.sendWhatsApp = () => new Promise(() => undefined);
    const to = await customer();
    const key = `test:${randomUUID()}`;
    void sendMessage(t.db, seeded.first, message(to, key), { providers, now: () => NOW });
    await expect
      .poll(async () => {
        const [row] = await t.admin<{ id: string }>(
          `select id from turns where status = 'pending' and direction = 'outbound' and party_identifier_id is not null order by occurred_at desc limit 1`,
        );
        return row?.id;
      })
      .toBeTruthy();
    const [pending] = await t.admin<{ id: string }>(
      `select id from turns where status = 'pending' and direction = 'outbound' order by occurred_at desc limit 1`,
    );
    expect((await effectOf(pending!.id))?.state).toBe('submitting');
    const later = new Date(NOW.getTime() + PENDING_SEND_MAX_AGE_MS + 1000);
    await reconcilePendingSends(t.db, seeded.first, later);
    const held = await effectOf(pending!.id);
    expect([held?.state, held?.submissions]).toEqual(['submitted_unknown', 1]);
  });

  // Intent: the approved slice, every provider send under its own key: a WhatsApp burst's bubbles are
  // separate sends, and a lost answer on a later bubble is held on that bubble alone.
  it('keys each WhatsApp bubble on its own, and holds only the bubble whose answer was lost', async () => {
    const to = await customer();
    const taken = providers.messaging.sendWhatsApp.bind(providers.messaging);
    const before = providers.messaging.sent.length;
    let bubble = 0;
    providers.messaging.sendWhatsApp = async (m) => {
      bubble += 1;
      const sent = await taken(m);
      if (bubble === 2) throw new Error('connection reset after the provider took it');
      return sent;
    };
    const key = `test:${randomUUID()}`;
    const result = await sendMessage(
      t.db,
      seeded.first,
      {
        ...message(to, key),
        sender: 'agent.desk' as const,
        approver: agentActor('desk'),
        runId: `bubbles-${key}`,
        preparedThrough: await withBusiness(t.db, seeded.first, (scope) => customerInputSequence(scope, to)),
        body: 'Is it the spout?\n---\nOr the base of the tap?',
      },
      { providers, now: () => NOW },
    );
    providers.messaging.sendWhatsApp = taken;
    expect(providers.messaging.sent.length - before).toBe(2);
    const turnId = ('turnId' in result ? result.turnId : undefined) ?? '';
    const effects = await withBusiness(t.db, seeded.first, async (scope) => [
      await readEffect(scope, messageEffectKey(turnId, 'whatsapp', 0)),
      await readEffect(scope, messageEffectKey(turnId, 'whatsapp', 1)),
    ]);
    expect(effects.map((effect) => [effect?.state, effect?.submissions])).toEqual([
      ['confirmed', 1],
      ['submitted_unknown', 1],
    ]);
  });

  // Intent: the sender handover between deployments (docs/deploy.md, "Effect keys, overlap and rollback"):
  // a turn a build without the key already sent reads as sent to the build that keeps one, which asks the
  // provider nothing and keeps no key for it.
  it('sends nothing for a turn an older build already sent, and keeps no key for it', async () => {
    const to = await customer();
    const key = `test:${randomUUID()}`;
    const first = await sendMessage(t.db, seeded.first, message(to, key), { providers, now: () => NOW });
    if (first.outcome !== 'sent') throw new Error(`the send read ${first.outcome}`);
    // The older build never wrote the row: removing it takes the database's own guards out of the way.
    await t.admin(`set session_replication_role = replica`);
    try {
      await t.admin(`delete from effect_intents where subject_ref = $1`, [`turn:${first.turnId}`]);
    } finally {
      await t.admin(`set session_replication_role = origin`);
    }
    const before = providers.messaging.sent.length;
    const retry = await sendMessage(t.db, seeded.first, message(to, key), { providers, now: () => NOW });
    expect([retry.outcome, providers.messaging.sent.length - before, await effectOf(first.turnId)]).toEqual([
      'sent',
      0,
      null,
    ]);
  });
});
