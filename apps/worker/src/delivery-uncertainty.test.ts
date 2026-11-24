import { customerInputSequence, deliveryUnknownDue } from '@handy-os/comms';
/** Synthetic D2/D3/W2 probes: real gate, worker, recovery producer and isolated database; no wire. */
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  FakeModelClient,
  boundedScope,
  composerWrites,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import {
  deliveryReported,
  PENDING_SEND_MAX_AGE_MS,
  receiveMessage,
  reconcilePendingSends,
  sendMessage,
  type OutboundMessage,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { withBusiness, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  listOpenExceptions,
  openCaseFileOf,
  readCommunicationRecovery,
  resolveCommunicationRecovery,
} from '@handy-os/desk';
import { addIdentifier } from '@handy-os/identity';
import { workDeskQueue } from './desk-worker';

const T0 = new Date('2026-10-17T10:00:00Z');
let t: TestDatabase;
let businesses: SeededBusinesses;
let serial = 910;
beforeAll(async () => {
  t = await createTestDatabase();
  businesses = await seedTestBusinesses(t.db);
  const blocked = () => {
    throw new Error('SYNTHETIC_PROBE_EXTERNAL_TRANSPORT_BLOCKED');
  };
  vi.stubGlobal('fetch', blocked);
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(blocked);
});
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await t.close();
});

async function customer(business = businesses.first) {
  const phone = `+447700900${serial++}`;
  const inbound = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Can you repair my leaking kitchen tap?',
      providerMessageId: `SMsynthetic-${randomUUID()}`,
    },
    { now: () => T0 },
  );
  if (inbound.outcome !== 'recorded') throw new Error(inbound.outcome);
  const message: OutboundMessage = {
    preparedThrough: await withBusiness(t.db, business, (scope) =>
      customerInputSequence(scope, inbound.partyId),
    ),
    sender: 'system.notification',
    approver: 'system:notification',
    toPartyId: inbound.partyId,
    body: 'Test Handyman is on the way.',
    idempotencyKey: `synthetic-delivery:${randomUUID()}`,
  };
  return { inbound, message, phone };
}

/** Fail one local transaction after fake provider acceptance, not the provider authorization. */
function loseSettlement(accepted: () => boolean) {
  let lost = false;
  const db = new Proxy(t.db, {
    get(target, key) {
      if (key === 'transaction')
        return (...args: Parameters<Database['transaction']>) => {
          if (accepted() && !lost) {
            lost = true;
            throw new Error('synthetic settlement unavailable');
          }
          return target.transaction(...args);
        };
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db, lost: () => lost };
}

/** Pause settlement after transport releases its ownership transaction. */
function beforeSettlement(wait: () => Promise<void>) {
  return new Proxy(t.db, {
    get(target, key) {
      if (key === 'transaction')
        return async (...args: Parameters<Database['transaction']>) => {
          await wait();
          return target.transaction(...args);
        };
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const openCards = (conversationId: string, business = businesses.first) =>
  withBusiness(t.db, business, async (scope) =>
    (await listOpenExceptions(scope)).filter((card) => card.conversationId === conversationId),
  );
/**
 * The cards once every send of unknown outcome has waited out `DELIVERY_UNKNOWN_WAIT_MS` for its
 * receipt (the founder's decision of 18 Nov 2026): the queued waits are run, as the worker would.
 */
const cards = async (conversationId: string, business = businesses.first) => {
  const waits = await t.admin<{ payload: { turnId: string }; run_at: Date }>(
    `select payload, run_at from queue.jobs where business_id = $1 and type = 'desk.delivery_unknown_due'`,
    [business.businessId],
  );
  for (const wait of waits)
    await withBusiness(t.db, business, (scope) =>
      deliveryUnknownDue(scope, wait.payload.turnId, systemActor('outbound_gate'), new Date(wait.run_at)),
    );
  return openCards(conversationId, business);
};
const turn = async (id: string) =>
  (
    await t.admin(
      `select status, channel, delivery_id, delivery_receipts, send_pending_at from turns where id = $1`,
      [id],
    )
  )[0]!;

it('D2: acceptance plus lost settlement becomes one owned unknown, and stable retries never resend', async () => {
  const { message, inbound } = await customer();
  const providers = createFakeProviders('d2');
  const fault = loseSettlement(() => providers.messaging.sent.length > 0);
  await expect(
    sendMessage(fault.db, businesses.first, message, {
      providers,
      now: () => T0,
      assertCurrent: async () => {},
    }),
  ).rejects.toThrow('synthetic settlement unavailable');
  expect(fault.lost()).toBe(true);
  const pending = await sendMessage(t.db, businesses.first, message, {
    providers,
    now: () => T0,
    assertCurrent: async () => {},
  });
  expect(pending).toMatchObject({ outcome: 'pending', duplicate: true });
  if (!('turnId' in pending) || pending.turnId === undefined) throw new Error('missing intent');
  expect(await reconcilePendingSends(t.db, businesses.first, T0)).toBe(0);
  const aged = new Date(T0.getTime() + PENDING_SEND_MAX_AGE_MS);
  expect(await reconcilePendingSends(t.db, businesses.second, aged)).toBe(0);
  expect(await reconcilePendingSends(t.db, businesses.first, aged)).toBe(1);
  for (let n = 0; n < 3; n++)
    expect(await sendMessage(t.db, businesses.first, message, { providers, now: () => aged })).toMatchObject({
      outcome: 'unknown',
      duplicate: true,
      turnId: pending.turnId,
    });
  expect(await reconcilePendingSends(t.db, businesses.first, aged)).toBe(0);
  expect(providers.messaging.sent).toHaveLength(1);
  expect(await turn(pending.turnId)).toMatchObject({ status: 'unknown', delivery_id: null });
  const recovery = await cards(inbound.conversationId);
  expect(recovery).toHaveLength(1);
  expect(recovery[0]).toMatchObject({ assignee: 'desk', conversationId: inbound.conversationId });
  expect(recovery[0]!.context).toMatchObject({
    recovery: {
      sourceId: `delivery:${pending.turnId}`,
      failureKind: 'delivery_unknown',
      nextAction: 'reconcile_delivery',
    },
    reviewDueAt: expect.any(String),
  });
  const card = recovery[0]!;
  if (card.kind !== 'held') throw new Error('expected recovery card');
  const view = await withBusiness(t.db, businesses.first, (scope) => readCommunicationRecovery(scope, card));
  expect(view).toMatchObject({
    customerPartyId: inbound.partyId,
    conversationId: inbound.conversationId,
    originalMessage: 'Can you repair my leaking kitchen tap?',
    outgoingMessage: message.body,
    outgoingStatus: 'unknown',
    notification: 'not_recorded',
    acknowledgement: 'not_recorded',
    nextAction: 'reconcile_delivery',
  });
  expect(
    await withBusiness(t.db, businesses.first, (scope) =>
      resolveCommunicationRecovery(scope, {
        row: card,
        by: partyActor(businesses.first.parties.operator),
        at: aged,
        note: 'Synthetic operator review: delivery remains uncertain; no resend authorized.',
      }),
    ),
  ).toBe(true);
  expect(await cards(inbound.conversationId)).toEqual([]);
  expect(await sendMessage(t.db, businesses.first, message, { providers, now: () => aged })).toMatchObject({
    outcome: 'unknown',
    duplicate: true,
  });
  expect(providers.messaging.sent).toHaveLength(1);
});

it('D3: response loss after fake acceptance is unknown and never triggers invoice SMS fallback', async () => {
  const { message, inbound } = await customer();
  message.sender = 'system.invoice';
  message.approver = 'system:invoice';
  const providers = createFakeProviders('d3');
  const accept = providers.messaging.sendWhatsApp.bind(providers.messaging);
  providers.messaging.sendWhatsApp = async (wire) => {
    await accept(wire);
    throw new Error('synthetic response lost');
  };
  const first = await sendMessage(t.db, businesses.first, message, {
    providers,
    now: () => T0,
    assertCurrent: async () => {},
  });
  expect(first).toMatchObject({ outcome: 'unknown' });
  expect(
    await sendMessage(t.db, businesses.first, message, {
      providers,
      now: () => T0,
      assertCurrent: async () => {},
    }),
  ).toMatchObject({
    outcome: 'unknown',
    duplicate: true,
  });
  expect(providers.messaging.sent.map((sent) => sent.channel)).toEqual(['whatsapp']);
  const recovery = await cards(inbound.conversationId);
  expect(recovery).toHaveLength(1);
  expect(recovery[0]).toMatchObject({
    assignee: 'desk',
    context: { recovery: { failureKind: 'delivery_unknown', nextAction: 'reconcile_delivery' } },
  });
});

it('a signed correlated receipt recovers unknown acceptance; accepted remains distinct from delivered', async () => {
  const { message, inbound } = await customer();
  const providers = createFakeProviders('correlation');
  const accept = providers.messaging.sendWhatsApp.bind(providers.messaging);
  providers.messaging.sendWhatsApp = async (wire) => {
    await accept(wire);
    throw new Error('synthetic response lost');
  };
  const sent = await sendMessage(t.db, businesses.first, message, { providers, now: () => T0 });
  if (sent.outcome !== 'unknown') throw new Error('expected unknown');
  const report = {
    deliveryId: providers.messaging.sent[0]!.id,
    status: 'accepted' as const,
    correlation: { turnId: sent.turnId, channel: 'whatsapp' as const },
  };
  expect(await deliveryReported(t.db, businesses.second, report, { providers })).toEqual({
    outcome: 'unknown',
  });
  expect(
    await deliveryReported(t.db, businesses.first, { ...report, correlation: undefined }, { providers }),
  ).toEqual({ outcome: 'unknown' });
  expect(await deliveryReported(t.db, businesses.first, report, { providers })).toEqual({
    outcome: 'accepted',
    turnId: sent.turnId,
  });
  expect(await turn(sent.turnId)).toMatchObject({ status: 'sent', delivery_id: report.deliveryId });
  expect(
    await deliveryReported(t.db, businesses.first, { ...report, status: 'delivered' }, { providers }),
  ).toEqual({ outcome: 'delivered', turnId: sent.turnId });
  expect(await turn(sent.turnId)).toMatchObject({ status: 'delivered' });
  // The receipt settled it inside the wait, so Ben gets no card (the founder's decision of 18 Nov 2026).
  expect(await cards(inbound.conversationId)).toEqual([]);
  expect(providers.messaging.sent).toHaveLength(1);
});

it('a delivery receipt that arrives after the wait closes the card Ben was given, as the gate', async () => {
  const { message, inbound } = await customer();
  const providers = createFakeProviders('late-receipt');
  const accept = providers.messaging.sendWhatsApp.bind(providers.messaging);
  providers.messaging.sendWhatsApp = async (wire) => {
    await accept(wire);
    throw new Error('synthetic response lost');
  };
  const sent = await sendMessage(t.db, businesses.first, message, { providers, now: () => T0 });
  if (sent.outcome !== 'unknown') throw new Error('expected unknown');
  const [card] = await cards(inbound.conversationId);
  expect(card).toMatchObject({
    key: `held:communication:delivery_unknown:delivery:${sent.turnId}`,
    reason: 'communication_delivery_unknown',
  });
  const report = {
    deliveryId: providers.messaging.sent[0]!.id,
    correlation: { turnId: sent.turnId, channel: 'whatsapp' as const },
  };
  // Acceptance alone is not delivery: the card stands.
  await deliveryReported(t.db, businesses.first, { ...report, status: 'accepted' }, { providers });
  expect(await openCards(inbound.conversationId)).toHaveLength(1);
  const at = new Date(T0.getTime() + 45 * 60_000);
  expect(
    await deliveryReported(
      t.db,
      businesses.first,
      { ...report, status: 'delivered' },
      { providers, now: () => at },
    ),
  ).toEqual({ outcome: 'delivered', turnId: sent.turnId });
  expect(await openCards(inbound.conversationId)).toEqual([]);
  const [closed] = await t.admin<{ resolution: string; resolved_by: string; resolved_at: Date }>(
    `select resolution, resolved_by, resolved_at from exceptions where public_key = $1`,
    [card!.key],
  );
  expect(closed).toMatchObject({ resolution: 'cleared', resolved_by: 'system:outbound_gate' });
  expect(new Date(closed!.resolved_at).toISOString()).toBe(at.toISOString());
  // The card's closing is on the event record with the receipt, and nothing was sent again.
  const events = await t.admin<{ type: string; actor: string }>(
    `select e.type, e.actor from events e join exceptions x on x.id = e.subject_id
      where x.public_key = $1 and e.type = 'exception.resolved'`,
    [card!.key],
  );
  expect(events).toEqual([{ type: 'exception.resolved', actor: 'system:outbound_gate' }]);
  expect(providers.messaging.sent).toHaveLength(1);
  // The same receipt again changes nothing.
  expect(
    await deliveryReported(t.db, businesses.first, { ...report, status: 'delivered' }, { providers }),
  ).toEqual({ outcome: 'unchanged', turnId: sent.turnId });
});

it('a delivered receipt for a message first reported failed closes its unsent card', async () => {
  const { message, inbound } = await customer();
  const providers = createFakeProviders('failed-then-delivered');
  const sent = await sendMessage(t.db, businesses.first, message, { providers, now: () => T0 });
  if (sent.outcome !== 'sent') throw new Error(`expected sent, got ${sent.outcome}`);
  const report = {
    deliveryId: providers.messaging.sent[0]!.id,
    correlation: { turnId: sent.turnId, channel: 'whatsapp' as const },
  };
  await deliveryReported(t.db, businesses.first, { ...report, status: 'failed' }, { providers });
  const unsent = (await openCards(inbound.conversationId)).filter(
    (card) => card.key === `message_unsent:${sent.turnId}`,
  );
  expect(unsent).toHaveLength(1);
  const at = new Date(T0.getTime() + 5 * 60_000);
  await deliveryReported(
    t.db,
    businesses.first,
    { ...report, status: 'delivered' },
    { providers, now: () => at },
  );
  expect(
    (await openCards(inbound.conversationId)).filter((card) => card.key === `message_unsent:${sent.turnId}`),
  ).toEqual([]);
  const [closed] = await t.admin<{ resolution: string; resolved_by: string }>(
    `select resolution, resolved_by from exceptions where public_key = $1`,
    [`message_unsent:${sent.turnId}`],
  );
  expect(closed).toMatchObject({ resolution: 'cleared', resolved_by: 'system:outbound_gate' });
});

it('preserves the original receipt through uncertain SMS fallback; old callbacks cannot settle the SMS', async () => {
  const { message } = await customer();
  const providers = createFakeProviders('fallback');
  const sent = await sendMessage(t.db, businesses.first, message, { providers, now: () => T0 });
  if (sent.outcome !== 'sent') throw new Error('expected accepted');
  const originalId = sent.deliveryId!;
  const accept = providers.messaging.sendSms.bind(providers.messaging);
  providers.messaging.sendSms = async (wire) => {
    await accept(wire);
    throw new Error('synthetic SMS response lost');
  };
  expect(
    await deliveryReported(
      t.db,
      businesses.first,
      { deliveryId: originalId, status: 'failed', code: 63024 },
      { providers },
    ),
  ).toEqual({ outcome: 'uncertain', turnId: sent.turnId });
  expect(await turn(sent.turnId)).toMatchObject({
    status: 'unknown',
    channel: 'sms',
    delivery_id: null,
    delivery_receipts: [{ channel: 'whatsapp', deliveryId: originalId, status: 'failed' }],
  });
  expect(
    await deliveryReported(
      t.db,
      businesses.first,
      { deliveryId: originalId, status: 'delivered' },
      { providers },
    ),
  ).toEqual({ outcome: 'unchanged', turnId: sent.turnId });
  expect(await turn(sent.turnId)).toMatchObject({
    status: 'unknown',
    channel: 'sms',
    delivery_receipts: [{ channel: 'whatsapp', deliveryId: originalId, status: 'delivered' }],
  });
  const smsId = providers.messaging.sent[1]!.id;
  expect(
    await deliveryReported(
      t.db,
      businesses.first,
      { deliveryId: smsId, status: 'delivered', correlation: { turnId: sent.turnId, channel: 'sms' } },
      { providers },
    ),
  ).toEqual({ outcome: 'delivered', turnId: sent.turnId });
  expect(await turn(sent.turnId)).toMatchObject({
    status: 'delivered',
    delivery_receipts: [
      { channel: 'whatsapp', deliveryId: originalId, status: 'delivered' },
      { channel: 'sms', deliveryId: smsId, status: 'delivered' },
    ],
  });
  expect(providers.messaging.sent).toHaveLength(2);
});

it('a delivery callback before local settlement cannot be downgraded to accepted', async () => {
  const { message } = await customer();
  const providers = createFakeProviders('early');
  const accept = providers.messaging.sendWhatsApp.bind(providers.messaging);
  let receipt: { deliveryId: string; turnId: string } | undefined;
  providers.messaging.sendWhatsApp = async (wire) => {
    const accepted = await accept(wire);
    receipt = { deliveryId: accepted.id, turnId: wire.turnId! };
    return accepted;
  };
  const db = beforeSettlement(async () => {
    if (!receipt) return;
    const reported = receipt;
    receipt = undefined;
    await deliveryReported(
      t.db,
      businesses.first,
      {
        deliveryId: reported.deliveryId,
        status: 'delivered',
        correlation: { turnId: reported.turnId, channel: 'whatsapp' },
      },
      { providers },
    );
  });
  const sent = await sendMessage(db, businesses.first, message, { providers, now: () => T0 });
  expect(sent.outcome).toBe('sent');
  if (!('turnId' in sent) || sent.turnId === undefined) throw new Error('missing intent');
  expect(await turn(sent.turnId)).toMatchObject({ status: 'delivered' });
  expect(providers.messaging.sent).toHaveLength(1);
});

it('retains actual delivery evidence that arrives after an earlier confirmed non-delivery report', async () => {
  const { message } = await customer();
  message.channel = 'sms';
  const providers = createFakeProviders('corrected-receipt');
  const sent = await sendMessage(t.db, businesses.first, message, { providers, now: () => T0 });
  if (sent.outcome !== 'sent') throw new Error('expected accepted SMS');
  const receipt = { deliveryId: sent.deliveryId!, status: 'failed' as const };
  expect(await deliveryReported(t.db, businesses.first, receipt, { providers })).toMatchObject({
    outcome: 'failed',
  });
  expect(await turn(sent.turnId)).toMatchObject({ status: 'failed' });
  expect(
    await deliveryReported(t.db, businesses.first, { ...receipt, status: 'delivered' }, { providers }),
  ).toEqual({ outcome: 'delivered', turnId: sent.turnId });
  expect(await deliveryReported(t.db, businesses.first, receipt, { providers })).toEqual({
    outcome: 'unchanged',
    turnId: sent.turnId,
  });
  expect(await turn(sent.turnId)).toMatchObject({ status: 'delivered' });
  expect(providers.messaging.sent).toHaveLength(1);
});

it('ages a pending SMS from its own attempt and accepts a later actual receipt without resending', async () => {
  const { message } = await customer();
  const providers = createFakeProviders('pending-sms');
  const original = await sendMessage(t.db, businesses.first, message, { providers, now: () => T0 });
  if (original.outcome !== 'sent') throw new Error('expected accepted WhatsApp');
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const resumed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let transported = false;
  const db = beforeSettlement(async () => {
    if (!transported) return;
    transported = false;
    entered();
    await resumed;
  });
  const accept = providers.messaging.sendSms.bind(providers.messaging);
  providers.messaging.sendSms = async (wire) => {
    const result = await accept(wire);
    transported = true;
    return result;
  };
  const later = new Date(T0.getTime() + 24 * 60 * 60 * 1000);
  const fallback = deliveryReported(
    db,
    businesses.first,
    {
      deliveryId: original.deliveryId!,
      status: 'failed',
      code: 63024,
    },
    { providers, now: () => later },
  );
  await started;
  try {
    expect(await reconcilePendingSends(t.db, businesses.first, new Date(later.getTime() + 60_000))).toBe(0);
    expect(await turn(original.turnId)).toMatchObject({ status: 'pending', channel: 'sms' });
    expect(
      await reconcilePendingSends(
        t.db,
        businesses.first,
        new Date(later.getTime() + PENDING_SEND_MAX_AGE_MS),
      ),
    ).toBe(1);
  } finally {
    release();
  }
  expect(await fallback).toMatchObject({ outcome: 'fell_back' });
  expect(await turn(original.turnId)).toMatchObject({ status: 'sent', channel: 'sms' });
  expect(providers.messaging.sent.map((wire) => wire.channel)).toEqual(['whatsapp', 'sms']);
});

it.each([
  ['pending', 'returns'],
  ['pending', 'throws'],
  ['unknown', 'returns'],
  ['unknown', 'throws'],
] as const)('preserves %s SMS ownership when the original WhatsApp %s late', async (smsState, response) => {
  const { message, inbound } = await customer();
  const providers = createFakeProviders(`late-original-${smsState}-${response}`);
  let releaseOriginal!: () => void;
  let releaseSms!: () => void;
  let originalEntered!: () => void;
  let smsEntered!: () => void;
  const originalReady = new Promise<void>((resolve) => {
    originalEntered = resolve;
  });
  const smsReady = new Promise<void>((resolve) => {
    smsEntered = resolve;
  });
  const originalBlocked = new Promise<void>((resolve) => {
    releaseOriginal = resolve;
  });
  const smsBlocked = new Promise<void>((resolve) => {
    releaseSms = resolve;
  });
  let transported = false;
  const db = beforeSettlement(async () => {
    if (!transported) return;
    transported = false;
    smsEntered();
    await smsBlocked;
  });
  let turnId!: string;
  let originalId!: string;
  let originalTransported = false;
  const originalDb = beforeSettlement(async () => {
    if (!originalTransported) return;
    originalTransported = false;
    originalEntered();
    await originalBlocked;
  });
  const acceptWhatsApp = providers.messaging.sendWhatsApp.bind(providers.messaging);
  const acceptSms = providers.messaging.sendSms.bind(providers.messaging);
  providers.messaging.sendWhatsApp = async (wire) => {
    const accepted = await acceptWhatsApp(wire);
    turnId = wire.turnId!;
    originalId = accepted.id;
    originalTransported = true;
    if (response === 'throws') throw new Error('synthetic original response lost');
    return accepted;
  };
  providers.messaging.sendSms = async (wire) => {
    const accepted = await acceptSms(wire);
    transported = true;
    if (smsState === 'unknown') throw new Error('synthetic SMS response lost');
    return accepted;
  };
  const original = sendMessage(originalDb, businesses.first, message, { providers, now: () => T0 });
  await originalReady;
  const later = new Date(T0.getTime() + 60_000);
  await deliveryReported(
    t.db,
    businesses.first,
    {
      deliveryId: originalId,
      status: 'accepted',
      correlation: { turnId, channel: 'whatsapp' },
    },
    { providers, now: () => T0 },
  );
  const fallback = deliveryReported(
    db,
    businesses.first,
    {
      deliveryId: originalId,
      status: 'failed',
      code: 63024,
    },
    { providers, now: () => later },
  );
  await smsReady;
  try {
    if (smsState === 'unknown') {
      releaseSms();
      expect(await fallback).toMatchObject({ outcome: 'uncertain' });
    }
    const before = await turn(turnId);
    expect(before).toMatchObject({
      status: smsState,
      channel: 'sms',
      delivery_id: null,
      delivery_receipts: [{ channel: 'whatsapp', deliveryId: originalId, status: 'failed' }],
    });
    releaseOriginal();
    expect(await original).toMatchObject({ outcome: smsState, turnId });
    expect(await turn(turnId)).toEqual(before);
    const aged = new Date(later.getTime() + PENDING_SEND_MAX_AGE_MS);
    if (smsState === 'pending') {
      expect(new Date(before.send_pending_at as string).getTime()).toBe(later.getTime());
      expect(await reconcilePendingSends(t.db, businesses.first, aged)).toBe(1);
    }
    expect(await turn(turnId)).toMatchObject({ status: 'unknown', channel: 'sms' });
    expect(await cards(inbound.conversationId)).toHaveLength(1);
    for (let n = 0; n < 3; n++)
      expect(
        await sendMessage(t.db, businesses.first, message, { providers, now: () => aged }),
      ).toMatchObject({ outcome: 'unknown', duplicate: true });
    expect(providers.messaging.sent.map((wire) => wire.channel)).toEqual(['whatsapp', 'sms']);
  } finally {
    releaseOriginal();
    releaseSms();
    await Promise.all([original, fallback]);
  }
});

it.each(['whatsapp', 'sms', 'email', 'fallback'] as const)(
  'returns persisted acceptance when the %s callback precedes the POST result',
  async (path) => {
    const { message, inbound } = await customer();
    const providers = createFakeProviders(`early-accepted-${path}`);
    if (path === 'email') {
      await withBusiness(t.db, businesses.first, (scope) =>
        addIdentifier(scope, {
          partyId: inbound.partyId,
          address: { kind: 'email', value: `acceptance-${randomUUID()}@example.invalid` },
          source: 'staff',
          by: partyActor(businesses.first.parties.operator),
        }),
      );
    }
    const channel = path === 'fallback' ? 'sms' : path;
    message.channel = path === 'fallback' ? 'whatsapp' : path;
    let callbackTurnId!: string;
    let callbackDeliveryId!: string;
    const reportAcceptance = async (turnId: string, deliveryId: string) => {
      callbackTurnId = turnId;
      callbackDeliveryId = deliveryId;
      expect(
        await deliveryReported(
          t.db,
          businesses.first,
          {
            deliveryId,
            status: 'accepted',
            correlation: { turnId, channel },
          },
          { providers, now: () => T0 },
        ),
      ).toMatchObject({ outcome: 'accepted', turnId });
    };
    let callback: Promise<void> | undefined;
    const db = beforeSettlement(async () => {
      await callback;
    });
    const sms = providers.messaging.sendSms.bind(providers.messaging);
    const whatsapp = providers.messaging.sendWhatsApp.bind(providers.messaging);
    const email = providers.email.sendEmail.bind(providers.email);
    providers.messaging.sendSms = async (wire) => {
      const accepted = await sms(wire);
      callback = reportAcceptance(wire.turnId!, accepted.id);
      return accepted;
    };
    providers.messaging.sendWhatsApp = async (wire) => {
      const accepted = await whatsapp(wire);
      if (path !== 'fallback') callback = reportAcceptance(wire.turnId!, accepted.id);
      return accepted;
    };
    providers.email.sendEmail = async (wire) => {
      const accepted = await email(wire);
      callback = reportAcceptance(wire.turnId!, accepted.id);
      return accepted;
    };
    const sent = await sendMessage(db, businesses.first, message, { providers, now: () => T0 });
    expect(sent.outcome).toBe('sent');
    if (path === 'fallback') {
      if (sent.outcome !== 'sent') throw new Error('missing WhatsApp acceptance');
      expect(
        await deliveryReported(
          db,
          businesses.first,
          {
            deliveryId: sent.deliveryId!,
            status: 'failed',
            code: 63024,
          },
          { providers, now: () => T0 },
        ),
      ).toMatchObject({ outcome: 'fell_back' });
    }
    expect(await turn(callbackTurnId)).toMatchObject({
      status: 'sent',
      channel,
      delivery_id: callbackDeliveryId,
    });
    const events = await t.admin<{ count: number }>(
      `select count(*)::int as count from events where subject_id = $1 and type = 'turn.sent' and idempotency_key = $2`,
      [callbackTurnId, `turn.sent:${callbackTurnId}:${callbackDeliveryId}`],
    );
    expect(events[0]!.count).toBe(1);
    expect(await sendMessage(t.db, businesses.first, message, { providers, now: () => T0 })).toMatchObject({
      outcome: 'sent',
      duplicate: true,
      deliveryId: callbackDeliveryId,
    });
    expect(providers.messaging.sent.length + providers.email.sent.length).toBe(path === 'fallback' ? 2 : 1);
  },
);

it.each(['whatsapp', 'sms', 'email', 'fallback'] as const)(
  'keeps aged uncertainty idempotent when %s settlement waits for a connection',
  async (path) => {
    const { message, inbound } = await customer();
    const providers = createFakeProviders(`aged-settlement-${path}`);
    const channel = path === 'fallback' ? 'sms' : path;
    message.channel = path === 'fallback' ? 'whatsapp' : path;
    if (channel === 'email')
      await withBusiness(t.db, businesses.first, (scope) =>
        addIdentifier(scope, {
          partyId: inbound.partyId,
          address: { kind: 'email', value: `aged-${randomUUID()}@example.invalid` },
          source: 'staff',
          by: partyActor(businesses.first.parties.operator),
        }),
      );
    let transportFinished = false;
    let signalWaiting!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      signalWaiting = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const db = new Proxy(t.db, {
      get(target, key) {
        if (key === 'transaction')
          return async (...args: Parameters<Database['transaction']>) => {
            if (transportFinished) {
              transportFinished = false;
              signalWaiting();
              await resumed;
            }
            return target.transaction(...args);
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    let turnId!: string;
    let deliveryId!: string;
    const lostResponse = async (id: string, turn: string) => {
      turnId = turn;
      deliveryId = id;
      transportFinished = true;
      throw new Error('synthetic response lost before settlement');
    };
    const whatsapp = providers.messaging.sendWhatsApp.bind(providers.messaging);
    const sms = providers.messaging.sendSms.bind(providers.messaging);
    const email = providers.email.sendEmail.bind(providers.email);
    providers.messaging.sendWhatsApp = async (wire) => {
      const accepted = await whatsapp(wire);
      if (path === 'fallback') return accepted;
      return lostResponse(accepted.id, wire.turnId!);
    };
    providers.messaging.sendSms = async (wire) => {
      const accepted = await sms(wire);
      return lostResponse(accepted.id, wire.turnId!);
    };
    providers.email.sendEmail = async (wire) => {
      const accepted = await email(wire);
      return lostResponse(accepted.id, wire.turnId!);
    };
    const initial = await (path === 'fallback'
      ? sendMessage(t.db, businesses.first, message, { providers, now: () => T0 })
      : Promise.resolve(null));
    const settlement =
      initial?.outcome === 'sent'
        ? deliveryReported(
            db,
            businesses.first,
            {
              deliveryId: initial.deliveryId!,
              status: 'failed',
              code: 63024,
            },
            { providers, now: () => T0 },
          )
        : sendMessage(db, businesses.first, message, { providers, now: () => T0 });
    await waiting;
    const aged = new Date(T0.getTime() + PENDING_SEND_MAX_AGE_MS);
    try {
      expect(await reconcilePendingSends(t.db, businesses.first, aged)).toBe(1);
      const before = await turn(turnId);
      release();
      expect(await settlement).toMatchObject({ outcome: path === 'fallback' ? 'uncertain' : 'unknown' });
      expect(await turn(turnId)).toEqual(before);
      expect(await cards(inbound.conversationId)).toHaveLength(1);
      expect(
        await sendMessage(t.db, businesses.first, message, { providers, now: () => aged }),
      ).toMatchObject({ outcome: 'unknown', duplicate: true });
      const report = { deliveryId, correlation: { turnId, channel } };
      expect(
        await deliveryReported(t.db, businesses.first, { ...report, status: 'accepted' }, { providers }),
      ).toMatchObject({ outcome: 'accepted' });
      expect(
        await deliveryReported(t.db, businesses.first, { ...report, status: 'delivered' }, { providers }),
      ).toMatchObject({ outcome: 'delivered' });
      expect(await turn(turnId)).toMatchObject({ status: 'delivered', channel, delivery_id: deliveryId });
      const events = await t.admin<{ count: number }>(
        `select count(*)::int as count from events where subject_id = $1 and type = 'turn.send_unknown'`,
        [turnId],
      );
      expect(events[0]!.count).toBe(1);
      expect(providers.messaging.sent.length + providers.email.sent.length).toBe(path === 'fallback' ? 2 : 1);
    } finally {
      release();
      await settlement;
    }
  },
);

it('W2: the real idle worker pass recovers accepted sends whose failed settlement was held by the desk', async () => {
  const business = businesses.second;
  const { inbound } = await customer(business);
  const providers = createFakeProviders('w2');
  const fault = loseSettlement(() => providers.messaging.sent.length > 0);
  const client = new FakeModelClient({
    router: () => routerReading(),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'leaking kitchen tap' }],
        answeredSubjects: ['job'],
        assessment: {
          ...boundedScope,
          decision: 'ask_one_question',
          unknowns: [{ key: 'postcode', detail: 'full postcode', affects: ['price'] }],
        },
      }),
    composer: () => composerWrites('What is the postcode?'),
  });
  await workDeskQueue(fault.db, business, { providers, now: () => T0, quietMs: 0, desk: { client } });
  expect(fault.lost()).toBe(true);
  expect(providers.messaging.sent).toHaveLength(1);
  const [outbound] = await t.admin<{ id: string; status: string }>(
    `select id, status from turns where conversation_id = $1 and direction = 'outbound'`,
    [inbound.conversationId],
  );
  expect(outbound).toMatchObject({ status: 'pending' });
  const stored = await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, inbound.partyId));
  expect(stored!.file.held.length).toBeGreaterThan(0);
  const aged = new Date(T0.getTime() + PENDING_SEND_MAX_AGE_MS);
  await workDeskQueue(t.db, business, {
    providers,
    now: () => aged,
    quietMs: 0,
    desk: { client },
    draining: () => true,
  });
  await workDeskQueue(t.db, business, {
    providers,
    now: () => aged,
    quietMs: 0,
    desk: { client },
    draining: () => true,
  });
  expect(await turn(outbound!.id)).toMatchObject({ status: 'unknown' });
  const recovery = await cards(inbound.conversationId, business);
  expect(
    recovery.some(
      (card) =>
        (card.context as { recovery?: { failureKind?: string } }).recovery?.failureKind ===
        'delivery_unknown',
    ),
  ).toBe(true);
  expect(providers.messaging.sent).toHaveLength(1);
});

it('a crash after the pending write but before any provider call ages into an owned unknown on the worker pass', async () => {
  const business = businesses.second;
  const { message, inbound } = await customer(business);
  const providers = createFakeProviders('crash-before-provider');
  // The gate commits its intent in one transaction; the process dies as the next one opens.
  let opened = 0;
  const crashed = new Proxy(t.db, {
    get(target, key) {
      if (key === 'transaction')
        return (...args: Parameters<Database['transaction']>) => {
          if (++opened === 2) throw new Error('synthetic worker crash before provider call');
          return target.transaction(...args);
        };
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  await expect(sendMessage(crashed, business, message, { providers, now: () => T0 })).rejects.toThrow(
    'synthetic worker crash before provider call',
  );
  expect(providers.messaging.sent).toHaveLength(0);
  const [outbound] = await t.admin<{ id: string }>(
    `select id from turns where conversation_id = $1 and direction = 'outbound'`,
    [inbound.conversationId],
  );
  expect(await turn(outbound!.id)).toMatchObject({ status: 'pending', delivery_id: null });
  expect(await sendMessage(t.db, business, message, { providers, now: () => T0 })).toMatchObject({
    outcome: 'pending',
    duplicate: true,
    turnId: outbound!.id,
  });
  expect(await cards(inbound.conversationId, business)).toEqual([]);

  const client = new FakeModelClient({
    router: () => routerReading(),
    specialist: () => scopingReading({}),
    composer: () => composerWrites('Unused.'),
  });
  const aged = new Date(T0.getTime() + PENDING_SEND_MAX_AGE_MS);
  for (let pass = 0; pass < 2; pass++)
    await workDeskQueue(t.db, business, {
      providers,
      now: () => aged,
      quietMs: 0,
      desk: { client },
      draining: () => true,
    });
  expect(await turn(outbound!.id)).toMatchObject({ status: 'unknown', send_pending_at: null });
  // The founder's decision of 18 Nov 2026: no card while the receipt may still come.
  expect(await openCards(inbound.conversationId, business)).toEqual([]);
  const recovery = await cards(inbound.conversationId, business);
  expect(recovery).toHaveLength(1);
  expect(recovery[0]).toMatchObject({ assignee: 'desk', conversationId: inbound.conversationId });
  expect(recovery[0]!.context).toMatchObject({
    recovery: {
      sourceId: `delivery:${outbound!.id}`,
      failureKind: 'delivery_unknown',
      nextAction: 'reconcile_delivery',
    },
  });
  const [event] = await t.admin<{ payload: unknown }>(
    `select payload from events where subject_id = $1 and type = 'turn.send_unknown'`,
    [outbound!.id],
  );
  expect(event!.payload).toMatchObject({ reason: 'pending_aged' });
  // Unknown is not failed: the gate cannot tell a crash before the call from one after acceptance.
  expect(await sendMessage(t.db, business, message, { providers, now: () => aged })).toMatchObject({
    outcome: 'unknown',
    duplicate: true,
    turnId: outbound!.id,
  });
  expect(providers.messaging.sent).toHaveLength(0);
});
