import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  endMaskedSession,
  openJobMaskedSession,
  receiveMessage,
  relayMaskedTurn,
  type HoldingReply,
} from '@handy-os/comms';
import { createFakeProviders, setTestSetting } from '@handy-os/comms/testing';
import { systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { openEnquiryJob, type DeskLike } from '@handy-os/desk';
import { addIdentifier, createParty } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import { queueHandlers } from './handlers';
import { handleInboundTurn } from './desk-intake';

let t: TestDatabase;
let business: SeededBusiness;
const BY = systemActor('test');
const NOW = new Date('2026-10-06T12:00:00Z');
const POOL = Array.from({ length: 8 }, (_, i) => `+44770090088${i}`);
const providers = createFakeProviders();
const noDesk: DeskLike = {
  handleTurn: async () => {
    throw new Error('masked SMS must not reach the desk');
  },
  clockPass: async () => {
    throw new Error('masked SMS must not run a desk clock');
  },
};
let serial = 730;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await setTestSetting(t.db, business, 'call.pool_numbers', POOL, NOW);
});
afterAll(() => t.close());

it.each([
  ['customer', false, false],
  ['customer', true, false],
  ['handyman', false, false],
  ['handyman', true, false],
  ['customer', false, true],
  ['handyman', false, true],
] as const)('keeps masked %s SMS out of desk intake, relay first: %s', async (side, relayFirst, expires) => {
  const phone = `+447700900${serial++}`;
  const fixture = await withBusiness(t.db, business, async (scope) => {
    const customer = await createParty(scope, {
      displayName: 'Invented Customer',
      createdFrom: 'staff',
      by: BY,
    });
    await addIdentifier(scope, {
      partyId: customer,
      address: { kind: 'phone_e164', value: phone },
      source: 'staff',
      by: BY,
    });
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: customer, by: BY });
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: id,
      payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: randomUUID(),
      jobId,
    });
    const session = await openJobMaskedSession(
      scope,
      { jobId, contractorPartyId: business.parties.contractor, by: BY },
      NOW,
    );
    return { jobId, customer, session: session! };
  });
  const inbound = await receiveMessage(
    t.db,
    business,
    {
      channel: 'sms',
      from: side === 'customer' ? phone : business.contractorPhone,
      to: fixture.session.poolNumber,
      body: 'Please use the side entrance.',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
  if (inbound.outcome !== 'recorded') throw new Error('expected recorded SMS');
  if (expires) {
    await withBusiness(t.db, business, (scope) =>
      endMaskedSession(scope, { jobId: fixture.jobId, graceDays: 1, by: BY }, NOW),
    );
    let clock = NOW;
    const advancing = createFakeProviders(randomUUID());
    let lookups = 0;
    advancing.messaging.lineType = async () => {
      lookups++;
      clock = new Date(NOW.getTime() + 2 * 86400000);
      return 'mobile';
    };
    const handlers = queueHandlers({
      db: t.db,
      notifier: { offerMade: async () => {}, jobUnassigned: async () => {} },
      payments: createFakePaymentProvider(),
      comms: { providers: advancing, now: () => clock },
    });
    await handlers['masked.relay'](
      {
        id: randomUUID(),
        businessId: business.businessId,
        type: 'masked.relay',
        payload: { turnId: inbound.turnId },
        attempt: 1,
      },
      NOW,
    );
    expect(lookups).toBeGreaterThan(0);
    expect(advancing.messaging.sent).toEqual([]);
    expect(await t.admin('select job_id from turns where id = $1', [inbound.turnId])).toEqual([
      { job_id: fixture.jobId },
    ]);
    return;
  }
  const holding: HoldingReply[] = [];
  const intake = () =>
    handleInboundTurn(t.db, business, inbound.turnId, {
      desk: noDesk,
      holdingReply: async (reply) => {
        holding.push(reply);
      },
      now: () => NOW,
      quietMs: 0,
    });
  const before = providers.messaging.sent.length;
  const relay = () => relayMaskedTurn(t.db, business, inbound.turnId, { providers, now: () => NOW });
  if (relayFirst) expect(await relay()).toMatchObject({ outcome: 'relayed', send: { outcome: 'sent' } });
  expect(await intake()).toEqual({ outcome: 'skipped', reason: 'masked_relay' });
  if (!relayFirst) expect(await relay()).toMatchObject({ outcome: 'relayed', send: { outcome: 'sent' } });
  expect(holding).toEqual([]);
  expect(providers.messaging.sent.slice(before)).toEqual([
    expect.objectContaining({
      channel: 'sms',
      from: fixture.session.poolNumber,
      to: side === 'customer' ? business.contractorPhone : phone,
    }),
  ]);
  expect(await t.admin('select job_id, body from turns where id = $1', [inbound.turnId])).toEqual([
    { job_id: fixture.jobId, body: 'Please use the side entrance.' },
  ]);
  expect(
    await t.admin("select id from exceptions where conversation_id = $1 and reason = 'inbound_sms_email'", [
      inbound.conversationId,
    ]),
  ).toEqual([]);
  expect(await intake()).toEqual({ outcome: 'skipped', reason: 'masked_relay' });
  if (side === 'customer') {
    const ordinary = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: phone,
        to: business.businessPhone,
        body: 'A separate enquiry.',
        providerMessageId: randomUUID(),
      },
      { now: () => NOW },
    );
    if (ordinary.outcome !== 'recorded') throw new Error('expected ordinary SMS');
    expect(
      await handleInboundTurn(t.db, business, ordinary.turnId, {
        desk: noDesk,
        holdingReply: async (reply) => {
          holding.push(reply);
        },
        now: () => NOW,
      }),
    ).toEqual({ outcome: 'skipped', reason: 'not_conversational' });
    expect(holding).toHaveLength(1);
  }
});
