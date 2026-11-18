import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import {
  closeMaskedSession,
  endMaskedSession,
  openJobMaskedSession,
  receiveMessage,
  relayMaskedTurn,
  setMaskedNumber,
  USE_THE_APP_LINE,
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
import { BurstFailedError, handleInboundTurn } from './desk-intake';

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
  await withBusiness(t.db, business, (scope) =>
    setMaskedNumber(scope, { partyId: business.parties.contractor, maskedNumber: POOL[0]!, by: BY }, NOW),
  );
  // Number assignment recovers the seeded job too; this fixture needs one live job.
  await withBusiness(t.db, business, (scope) =>
    closeMaskedSession(scope, { jobId: business.jobId, reason: 'released', by: BY }, NOW),
  );
  // His WhatsApp is open, so the notice of a customer's text reaches him there.
  await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${business.contractorPhone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Ready for job updates.',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
});
afterAll(() => t.close());

it.each([
  ['customer', false, false],
  ['customer', true, false],
  ['handyman', false, false],
  ['handyman', true, false],
  ['customer', false, true],
  ['handyman', false, true],
] as const)(
  'keeps masked %s SMS out of desk intake, follow-up first: %s',
  async (side, relayFirst, expires) => {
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
    onTestFinished(() =>
      withBusiness(t.db, business, (scope) =>
        closeMaskedSession(scope, { jobId: fixture.jobId, reason: 'released', by: BY }, NOW),
      ).then(() => undefined),
    );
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
      const clock = new Date(NOW.getTime() + 2 * 86400000);
      const advancing = createFakeProviders(randomUUID());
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
      // Her text after the grace tells him nothing; his own text to his number is still answered.
      expect(advancing.messaging.sent).toEqual(
        side === 'customer' ? [] : [expect.objectContaining({ to: business.contractorPhone, from: POOL[0] })],
      );
      expect(await t.admin('select job_id from turns where id = $1', [inbound.turnId])).toEqual([
        { job_id: fixture.jobId },
      ]);
      return;
    }
    const intake = () =>
      handleInboundTurn(t.db, business, inbound.turnId, {
        desk: noDesk,
        now: () => NOW,
        quietMs: 0,
      });
    const before = providers.messaging.sent.length;
    const relay = () => relayMaskedTurn(t.db, business, inbound.turnId, { providers, now: () => NOW });
    const followed = { outcome: side === 'customer' ? 'notified' : 'redirected', send: { outcome: 'sent' } };
    if (relayFirst) expect(await relay()).toMatchObject(followed);
    expect(await intake()).toEqual({ outcome: 'skipped', reason: 'masked_relay' });
    if (!relayFirst) expect(await relay()).toMatchObject(followed);
    // Nothing reaches the customer: her text tells him in his app, and his own text is answered to him.
    expect(providers.messaging.sent.slice(before)).toEqual([
      side === 'customer'
        ? expect.objectContaining({ channel: 'whatsapp', to: business.contractorPhone })
        : expect.objectContaining({
            channel: 'sms',
            from: fixture.session.poolNumber,
            to: business.contractorPhone,
            body: expect.stringContaining(USE_THE_APP_LINE),
          }),
    ]);
    expect(await t.admin('select job_id, body from turns where id = $1', [inbound.turnId])).toEqual([
      { job_id: fixture.jobId, body: 'Please use the side entrance.' },
    ]);
    expect(
      await t.admin('select id from exceptions where conversation_id = $1', [inbound.conversationId]),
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
      // Her SMS to the business's own number is no masked text: it goes to the desk, which answers it
      // (the founder's decision of 18 Nov 2026), and no card is raised for it.
      const reached = await handleInboundTurn(t.db, business, ordinary.turnId, {
        desk: noDesk,
        now: () => NOW,
        quietMs: 0,
      }).catch((error: unknown) => error);
      expect(reached).toBeInstanceOf(BurstFailedError);
      expect((reached as BurstFailedError).cause).toEqual(new Error('masked SMS must not reach the desk'));
      expect(
        await t.admin(
          "select reason from exceptions where conversation_id = $1 and reason = 'inbound_sms_email'",
          [ordinary.conversationId],
        ),
      ).toEqual([]);
    }
  },
);
