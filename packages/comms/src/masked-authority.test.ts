import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type Database, type Transaction } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { openEnquiryJob } from '@handy-os/desk';
import { createParty, addIdentifier } from '@handy-os/identity';
import { beginInboundCall } from './call-bridge';
import { ensureConversation, setConversationControl } from './conversations';
import { sendMessage, deliveryReported } from './gate';
import { receiveMessage } from './inbound';
import {
  openJobMaskedSession,
  relayMaskedTurn,
  USE_THE_APP_CALL_LINE,
  USE_THE_APP_LINE,
} from './masked-relay';
import { setMaskedNumber } from './masked-numbers';
import { closeMaskedSession, endMaskedSession, openMaskedSession } from './masked-sessions';
import { createFakeProviders } from './providers/fakes';
import { setTestSetting } from './test-settings';

const BY = systemActor('test');
const NOW = new Date('2026-10-09T12:00:00Z');
const POOL = ['+447700900881', '+447700900882'];
let t: TestDatabase;
let business: SeededBusiness;
let serial = 500;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await setTestSetting(t.db, business, 'call.pool_numbers', POOL, NOW);
  await withBusiness(t.db, business, (scope) =>
    setMaskedNumber(scope, { partyId: business.parties.contractor, maskedNumber: POOL[0]!, by: BY }, NOW),
  );
  await withBusiness(t.db, business, (scope) =>
    closeMaskedSession(scope, { jobId: business.jobId, reason: 'released', by: BY }, NOW),
  );
});
afterAll(() => t.close());

async function fixture() {
  const phone = `+447700900${serial++}`;
  const f = await withBusiness(t.db, business, async (scope) => {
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
      assignedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: BY,
      subjectId: id,
      payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: randomUUID(),
      jobId,
    });
    const conversation = await ensureConversation(scope, customer, BY);
    const session = await openJobMaskedSession(
      scope,
      { jobId, contractorPartyId: business.parties.contractor, by: BY },
      NOW,
    );
    return { phone, customer, jobId, conversationId: conversation.conversationId, session: session! };
  });
  onTestFinished(() =>
    withBusiness(t.db, business, async (scope) => {
      await closeMaskedSession(scope, { jobId: f.jobId, reason: 'released', by: BY }, NOW);
    }),
  );
  return f;
}
const take = (f: Awaited<ReturnType<typeof fixture>>) =>
  withBusiness(t.db, business, async (scope) => {
    await setConversationControl(scope, {
      conversationId: f.conversationId,
      control: 'human',
      by: partyActor(business.parties.operator),
      at: NOW,
      jobId: f.jobId,
    });
  });
const afterTransaction = (number: number, change: () => Promise<void>): Database => {
  let count = 0;
  return new Proxy(t.db, {
    get(db, key) {
      if (key !== 'transaction') {
        const value: unknown = Reflect.get(db, key);
        return typeof value === 'function' ? value.bind(db) : value;
      }
      return async (work: (tx: Transaction) => Promise<unknown>) => {
        const current = ++count;
        const result = await db.transaction(work);
        if (current === number) await change();
        return result;
      };
    },
  });
};

it('rings Ben, not the handyman, when the customer calls his number while Ben holds her', async () => {
  const f = await fixture();
  await take(f);
  const callSid = randomUUID();
  const twiml = await beginInboundCall(
    t.db,
    business,
    { callSid, from: f.phone, to: f.session.poolNumber },
    { publicBaseUrl: 'https://api.example.invalid', now: () => NOW },
  );
  expect(twiml).not.toContain(business.contractorPhone);
  expect(
    await t.admin('select job_id, contractor_party_id from bridge_calls where parent_call_sid=$1', [callSid]),
  ).toEqual([{ job_id: f.jobId, contractor_party_id: null }]);
});

it('tells the handyman to ring from the app when he calls his own number, and rings nobody', async () => {
  const f = await fixture();
  const twiml = await beginInboundCall(
    t.db,
    business,
    { callSid: randomUUID(), from: business.contractorPhone, to: f.session.poolNumber },
    { publicBaseUrl: 'https://api.example.invalid', now: () => NOW },
  );
  expect(twiml).toContain(USE_THE_APP_CALL_LINE);
  expect(twiml).not.toContain('<Dial');
});

it.each(['customer', 'handyman'] as const)(
  'keeps a %s text on the job while Ben holds the customer, and never passes it to her',
  async (side) => {
    const f = await fixture();
    await take(f);
    const incoming = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: side === 'customer' ? f.phone : business.contractorPhone,
        to: f.session.poolNumber,
        body: 'Use the side entrance.',
        providerMessageId: randomUUID(),
      },
      { now: () => NOW },
    );
    if (incoming.outcome !== 'recorded') throw new Error('expected inbound SMS');
    const providers = createFakeProviders(randomUUID());
    const result = await relayMaskedTurn(t.db, business, incoming.turnId, { providers, now: () => NOW });
    expect(providers.messaging.sent.filter((wire) => wire.to === f.phone)).toEqual([]);
    if (side === 'customer') {
      // Ben has her: the handyman is not told of her words.
      expect(result).toEqual({ outcome: 'skipped', reason: 'contact_held' });
      expect(providers.messaging.sent).toEqual([]);
    } else {
      // His own text reaches nobody; he is told, from his number, to use the app.
      expect(result).toMatchObject({ outcome: 'redirected', send: { outcome: 'sent' } });
      expect(providers.messaging.sent).toEqual([
        expect.objectContaining({ to: business.contractorPhone, from: POOL[0], channel: 'sms' }),
      ]);
      expect(providers.messaging.sent[0]!.body).toContain(USE_THE_APP_LINE);
    }
    expect(await t.admin('select job_id, body from turns where id=$1', [incoming.turnId])).toEqual([
      { job_id: f.jobId, body: 'Use the side entrance.' },
    ]);
  },
);

it.each([
  ['sms', 'expired'],
  ['immediate', 'expired'],
  ['report', 'expired'],
  ['sms', 'reallocated'],
  ['immediate', 'reallocated'],
  ['report', 'reallocated'],
] as const)('rechecks the live session before %s SMS when it is %s', async (mode, state) => {
  const f = await fixture();
  const providers = createFakeProviders(randomUUID());
  let clock = NOW;
  const deps = { providers, now: () => clock };
  await withBusiness(t.db, business, (scope) =>
    endMaskedSession(scope, { jobId: f.jobId, graceDays: 1, by: BY }, NOW),
  );
  if (mode !== 'sms')
    await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${f.phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Hello',
        providerMessageId: randomUUID(),
      },
      { now: () => NOW },
    );
  let lookups = 0;
  providers.messaging.lineType = async () => {
    lookups++;
    await Promise.resolve();
    if (state === 'expired') clock = new Date(NOW.getTime() + 2 * 86400000);
    return 'mobile';
  };
  const replace = async () => {
    await withBusiness(t.db, business, async (scope) => {
      await closeMaskedSession(scope, { jobId: f.jobId, reason: 'replaced', by: BY }, NOW);
      await openMaskedSession(
        scope,
        {
          jobId: f.jobId,
          customerPartyId: f.customer,
          contractorPartyId: business.parties.contractor,
          number: POOL.find((number) => number !== f.session.poolNumber)!,
          by: BY,
        },
        NOW,
      );
    });
  };
  const db = state === 'reallocated' ? afterTransaction(1, replace) : t.db;
  if (mode === 'immediate') providers.messaging.failNext('whatsapp', f.phone, 63003);
  const message = {
    sender: 'contractor.message' as const,
    approver: partyActor(business.parties.contractor),
    toPartyId: f.customer,
    jobId: f.jobId,
    body: 'Running ten minutes late.',
    channel: mode === 'sms' ? ('sms' as const) : ('whatsapp' as const),
    idempotencyKey: randomUUID(),
  };
  if (mode === 'report') {
    const sent = await sendMessage(t.db, business, message, deps);
    if (sent.outcome !== 'sent') throw new Error('expected WhatsApp');
    expect(
      await deliveryReported(
        db,
        business,
        { deliveryId: sent.deliveryId!, status: 'failed', code: 63003 },
        deps,
      ),
    ).toMatchObject({ outcome: 'failed' });
  } else expect(await sendMessage(db, business, message, deps)).toMatchObject({ outcome: 'failed' });
  expect(lookups).toBe(1);
  expect(providers.messaging.sent.map((wire) => wire.channel)).toEqual(mode === 'report' ? ['whatsapp'] : []);
});
