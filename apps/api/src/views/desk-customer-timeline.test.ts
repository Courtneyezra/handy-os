/**
 * What the desk's Customer card says the desk did with each message. Intent, the captain's report:
 * "we dont underertant information on display for timeline jobs in the card", of a number that had
 * sent a sales message, and the clearer card he picked for it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor, systemActor, type IntakeReason } from '@handy-os/contracts';
import { receiveMessage, sendMessage, customerInputSequence } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { appendEvent, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseCustomerWaiting, recordAgentDecision, resolveException } from '@handy-os/desk';
import { deskCustomer } from './customer';

const AT = new Date('2026-10-07T10:00:00Z');
const later = (minutes: number) => new Date(AT.getTime() + minutes * 60_000);
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 180_000);
afterAll(() => t.close());

async function wrote(phone: string, body: string, at = AT) {
  const got = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: randomUUID(),
    },
    { now: () => at },
  );
  if (got.outcome !== 'recorded') throw new Error(got.outcome);
  return got;
}

const settle = (turnId: string, reason: IntakeReason, outcome: 'skipped' | 'handled', at = AT) =>
  withBusiness(t.db, business, (scope) =>
    appendEvent(scope, {
      type: 'turn.intake_settled',
      actor: systemActor('desk_intake'),
      subjectId: turnId,
      payload: { outcome, reason },
      idempotencyKey: `test.settled:${turnId}`,
      occurredAt: at,
    }),
  );

const card = (partyId: string) =>
  withBusiness(t.db, business, (scope) => deskCustomer(scope, partyId, new Date()));
const lines = (view: Awaited<ReturnType<typeof card>>) =>
  view!.timeline.map(({ type, outcome, by }) => [type, outcome, by]);

it('says a sales message was read as spam and needed Ben, with none of the record’s bookkeeping', async () => {
  const sales = await wrote('+447700900931', 'We offer a free tax review. Shall we book a call?');
  await withBusiness(t.db, business, async (scope) => {
    await recordAgentDecision(scope, {
      turnId: sales.turnId,
      agent: 'router',
      action: 'route.supplier_or_spam',
      arguments: { intent: 'supplier_or_spam', confidence: 0.97 },
      rationale: 'read as supplier_or_spam',
      autonomy: 'auto',
      at: AT,
      idempotencyKey: `router:${sales.turnId}`,
    });
  });
  await settle(sales.turnId, 'router_unattached', 'skipped');
  const raised = await withBusiness(t.db, business, (scope) =>
    raiseCustomerWaiting(scope, {
      jobId: null,
      conversationId: sales.conversationId,
      turnId: sales.turnId,
      lastReason: 'router_unattached',
      by: systemActor('stall_watch'),
      at: later(2),
    }),
  );

  const view = await card(sales.partyId);
  expect(view).toMatchObject({ notCustomer: 'spam', jobs: [], total: 3 });
  expect(lines(view)).toEqual([
    ['exception.raised', null, 'system'],
    ['turn.intake_settled', 'read_as_not_a_customer', 'system'],
    ['turn.recorded', 'wrote', 'them'],
  ]);

  // Ben closes the card and writes back after all: they are an enquiry again.
  const operator = partyActor(business.parties.operator);
  await withBusiness(t.db, business, (scope) =>
    resolveException(scope, { key: raised.key, resolution: 'cleared', by: operator, at: later(3) }),
  );
  const sent = await sendMessage(
    t.db,
    business,
    {
      sender: 'desk.human_reply',
      preparedThrough: await withBusiness(t.db, business, (scope) =>
        customerInputSequence(scope, sales.partyId),
      ),
      approver: operator,
      toPartyId: sales.partyId,
      body: 'No thank you.',
      idempotencyKey: randomUUID(),
    },
    { providers: createFakeProviders(), now: () => later(4) },
  );
  expect(sent.outcome).toBe('sent');
  const answered = await card(sales.partyId);
  expect(answered!.notCustomer).toBeNull();
  expect(lines(answered).slice(0, 2)).toEqual([
    ['turn.recorded', 'we_replied', 'staff'],
    ['exception.resolved', null, 'staff'],
  ]);
});

it('says a thanks needed no reply, and does not call its sender no customer', async () => {
  const thanks = await wrote('+447700900932', 'Thanks, all good');
  await settle(thanks.turnId, 'acknowledgement', 'skipped');
  const view = await card(thanks.partyId);
  expect(view!.notCustomer).toBeNull();
  expect(lines(view)[0]).toEqual(['turn.intake_settled', 'no_reply_needed', 'system']);
});

it('keeps the newest 300 events and says how many there are', async () => {
  const busy = await wrote('+447700900933', 'Hello', later(-60));
  await withBusiness(t.db, business, async (scope) => {
    for (let n = 0; n < 300; n += 1)
      await appendEvent(scope, {
        type: 'send.refused',
        actor: systemActor('gate'),
        subjectId: busy.partyId,
        partyId: busy.partyId,
        payload: { sender: 'agent.desk', reason: 'switched_off' },
        idempotencyKey: `test.refused:${n}`,
        occurredAt: later(n),
      });
  });
  const view = await card(busy.partyId);
  expect(view!.total).toBe(301);
  expect(view!.timeline).toHaveLength(300);
  // The one left out is the oldest, their message.
  expect(view!.timeline.every((event) => event.type === 'send.refused')).toBe(true);
});
