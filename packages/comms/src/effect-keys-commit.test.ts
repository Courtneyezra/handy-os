/**
 * Intent: HAO-1783, the effect key. A send's claim is committed in its own transaction before the provider
 * is asked, even when the send runs inside a transaction (a burst's bubbles); and a delivery receipt settles
 * exactly the send it names by the provider's message id, including one the rollback build already handled.
 * A real PostgreSQL: a second connection sees only what is committed.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { agentActor } from '@handy-os/contracts';
import { readEffect, withBusiness } from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type RealPostgres,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { customerInputSequence } from './inbound-currentness';
import { deliveryReported, sendMessage } from './gate';
import { receiveMessage } from './inbound';
import { messageEffectKey } from './message-effect';
import { createFakeProviders } from './providers/fakes';

const NOW = new Date('2026-10-06T12:00:00Z');
let pg: RealPostgres;
let business: SeededBusiness;
const providers = createFakeProviders();
const accepting = providers.messaging.sendWhatsApp;
afterEach(() => {
  providers.messaging.sendWhatsApp = accepting;
});
beforeAll(async () => {
  pg = await realPostgres('effect_keys_commit');
  business = (await seedTestBusinesses(pg.db)).first;
}, 120_000);
afterAll(async () => {
  if (pg) await pg.close();
});

async function burst() {
  const arrived = await receiveMessage(
    pg.db,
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
  const key = `test:${randomUUID()}`;
  return {
    key,
    message: {
      sender: 'agent.desk' as const,
      approver: agentActor('desk'),
      runId: `run-${key}`,
      preparedThrough: await withBusiness(pg.db, business, (scope) =>
        customerInputSequence(scope, arrived.partyId),
      ),
      toPartyId: arrived.partyId,
      body: 'Is it the spout?\n---\nOr the base of the tap?',
      idempotencyKey: key,
    },
  };
}

const stateOf = async (turnId: string, slot: number) =>
  (
    await pg.admin<{ state: string; submissions: number }>(
      `select state, submissions from effect_intents where effect_key = $1`,
      [messageEffectKey(turnId, 'whatsapp', slot)],
    )
  )[0];

it('has each bubble’s claim committed, seen from another connection, before its transport is called', async () => {
  const { message } = await burst();
  const seen: Array<{ state: string; submissions: number } | undefined> = [];
  const taken = providers.messaging.sendWhatsApp.bind(providers.messaging);
  providers.messaging.sendWhatsApp = async (m) => {
    const [pending] = await pg.admin<{ id: string }>(
      `select id from turns where status = 'pending' and direction = 'outbound' order by occurred_at desc limit 1`,
    );
    seen.push(await stateOf(pending!.id, seen.length));
    return taken(m);
  };
  const sent = await sendMessage(pg.db, business, message, { providers, now: () => NOW });
  expect(sent.outcome).toBe('sent');
  expect(seen).toEqual([
    { state: 'submitting', submissions: 1 },
    { state: 'submitting', submissions: 1 },
  ]);
});

it('settles exactly the bubble a late receipt names, by the provider’s message id', async () => {
  const { message } = await burst();
  const taken = providers.messaging.sendWhatsApp.bind(providers.messaging);
  const before = providers.messaging.sent.length;
  let bubble = 0;
  providers.messaging.sendWhatsApp = async (m) => {
    bubble += 1;
    const sent = await taken(m);
    if (bubble === 2) throw new Error('connection reset after the provider took it');
    return sent;
  };
  const result = await sendMessage(pg.db, business, message, { providers, now: () => NOW });
  const turnId = 'turnId' in result ? result.turnId : '';
  expect([await stateOf(turnId, 0), await stateOf(turnId, 1)]).toEqual([
    { state: 'confirmed', submissions: 1 },
    { state: 'submitted_unknown', submissions: 1 },
  ]);

  const second = providers.messaging.sent[before + 1]!.id;
  await deliveryReported(
    pg.db,
    business,
    { deliveryId: second, status: 'delivered', correlation: { turnId, channel: 'whatsapp' } },
    { providers, now: () => NOW },
  );
  const settled = await withBusiness(pg.db, business, (scope) =>
    readEffect(scope, messageEffectKey(turnId, 'whatsapp', 1)),
  );
  const first = await withBusiness(pg.db, business, (scope) =>
    readEffect(scope, messageEffectKey(turnId, 'whatsapp', 0)),
  );
  expect([settled?.state, settled?.providerReference, first?.providerReference]).toEqual([
    'confirmed',
    second,
    providers.messaging.sent[before]!.id,
  ]);
});

// Intent: overlap and rollback. A receipt the older build recorded on the turn, without moving any key, settles
// the same key when the turn is next read.
it('settles a held send from a receipt the rollback build already recorded on the turn', async () => {
  const { message } = await burst();
  const taken = providers.messaging.sendWhatsApp.bind(providers.messaging);
  const before = providers.messaging.sent.length;
  let bubble = 0;
  providers.messaging.sendWhatsApp = async (m) => {
    bubble += 1;
    const sent = await taken(m);
    if (bubble === 2) throw new Error('connection reset after the provider took it');
    return sent;
  };
  const result = await sendMessage(pg.db, business, message, { providers, now: () => NOW });
  const turnId = 'turnId' in result ? result.turnId : '';
  const second = providers.messaging.sent[before + 1]!.id;
  // The older build marks the receipt delivered on the turn and knows no key.
  await pg.admin(
    `begin; set local session_replication_role = replica;
     update turns set delivery_receipts = (
       select jsonb_agg(case when r->>'bubble' = '1' then jsonb_set(r, '{deliveryId}', to_jsonb('${second}'::text)) || '{"status":"delivered"}'::jsonb else r end)
       from jsonb_array_elements(delivery_receipts) r) where id = '${turnId}'; commit`,
  );
  expect((await stateOf(turnId, 1))?.state).toBe('submitted_unknown');
  await deliveryReported(
    pg.db,
    business,
    { deliveryId: second, status: 'delivered', correlation: { turnId, channel: 'whatsapp' } },
    { providers, now: () => NOW },
  );
  expect((await stateOf(turnId, 1))?.state).toBe('confirmed');
});
