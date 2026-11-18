import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { schema, appendEvent, withBusiness } from '@handy-os/db';
import { and, eq } from 'drizzle-orm';
import { agentActor, systemActor, inboundHoldingBody, PREFERENCE_CONFIRMATIONS } from '@handy-os/contracts';
import { DEFAULT_FIXED_LINES } from '@handy-os/desk';
import { receiveMessage } from './inbound';
import { sendMessage, sendResultOf, type OutboundMessage } from './gate';
import { createFakeProviders } from './providers/fakes';

let db: TestDatabase;
let business: SeededBusiness;
const now = () => new Date('2026-10-06T12:00:00Z');
beforeAll(async () => {
  db = await createTestDatabase();
  business = (await seedTestBusinesses(db.db)).first;
});
afterAll(() => db.close());
async function input(body: string, channel: 'sms' | 'whatsapp' = 'whatsapp') {
  const source = await receiveMessage(
    db.db,
    business,
    {
      channel,
      from: business.customerPhone,
      to: business.businessPhone,
      body,
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (source.outcome !== 'recorded') throw Error(source.outcome);
  return source;
}

it('supersedes a prepared which-job question after the customer clarifies', async () => {
  const source = await input('Can you change the blinds?');
  const question: OutboundMessage = {
    sender: 'system.case_router',
    approver: systemActor('case_router'),
    toPartyId: source.partyId,
    channel: 'whatsapp',
    body: DEFAULT_FIXED_LINES.which_job,
    preparedThrough: source.turnId,
    idempotencyKey: `case_question:${source.turnId}`,
  };
  await input('The kitchen job, please.');
  const providers = createFakeProviders(randomUUID());
  expect(await sendMessage(db.db, business, question, { providers, now })).toMatchObject({
    outcome: 'refused',
    reason: 'superseded',
  });
  expect(providers.messaging.sent).toHaveLength(0);
  expect(await sendMessage(db.db, business, question, { providers, now })).toMatchObject({
    outcome: 'refused',
    reason: 'superseded',
    duplicate: true,
  });
  expect(providers.messaging.sent).toHaveLength(0);
});

it("supersedes the desk's SMS reply after an unclassified withdrawal", async () => {
  const source = await input('Please quote for fixing my tap.', 'sms');
  const reply: OutboundMessage = {
    sender: 'agent.desk',
    approver: agentActor('desk'),
    toPartyId: source.partyId,
    channel: 'sms',
    body: "Thanks, what's the postcode for the job?",
    preparedThrough: source.turnId,
    idempotencyKey: randomUUID(),
  };
  await input('Please do not contact me again.', 'sms');
  const providers = createFakeProviders(randomUUID());
  expect(await sendMessage(db.db, business, reply, { providers, now })).toMatchObject({
    outcome: 'refused',
    reason: 'superseded',
  });
  expect(providers.messaging.sent).toHaveLength(0);
  expect(await db.admin('select id from consents where recorded_from_turn_id=$1', [source.turnId])).toEqual(
    [],
  );
});

it('replays an accepted operational receipt before checking newer input', async () => {
  const source = await input('Which job is this about?');
  const message: OutboundMessage = {
    sender: 'system.case_router',
    approver: systemActor('case_router'),
    toPartyId: source.partyId,
    channel: 'whatsapp',
    body: DEFAULT_FIXED_LINES.which_job,
    preparedThrough: source.turnId,
    idempotencyKey: randomUUID(),
  };
  const providers = createFakeProviders(randomUUID());
  const first = await sendMessage(db.db, business, message, { providers, now });
  expect(first.outcome).toBe('sent');
  await input('The kitchen job.');
  const replay = await sendMessage(db.db, business, message, {
    providers,
    now,
    assertCurrent: async () => {
      throw Error('the old claim expired');
    },
  });
  expect(replay).toMatchObject({ outcome: 'sent', duplicate: true });
  if (first.outcome === 'sent') expect(replay).toMatchObject({ turnId: first.turnId });
  expect(providers.messaging.sent).toHaveLength(1);
});

it('exempts only the exact fixed safety copy from the inbound-sequence check', async () => {
  const source = await input('There is a gas smell.');
  await input('Please review this correction.');
  const providers = createFakeProviders(randomUUID());
  const message: OutboundMessage = {
    sender: 'system.case_router',
    approver: systemActor('case_router'),
    toPartyId: source.partyId,
    channel: 'whatsapp',
    body: DEFAULT_FIXED_LINES.gas,
    lines: [{ kind: 'gas', text: DEFAULT_FIXED_LINES.gas, kbId: null }],
    preparedThrough: source.turnId,
    idempotencyKey: randomUUID(),
  };
  expect(await sendMessage(db.db, business, message, { providers, now })).toMatchObject({ outcome: 'sent' });
  expect(
    await sendMessage(
      db.db,
      business,
      { ...message, body: inboundHoldingBody(business.businessPhone), idempotencyKey: randomUUID() },
      { providers, now },
    ),
  ).toMatchObject({ outcome: 'refused', reason: 'superseded' });
  expect(providers.messaging.sent).toHaveLength(1);
});

it('settles a prepared operational send as superseded if input changes before transport', async () => {
  const source = await input('Can you review the kitchen job?');
  const providers = createFakeProviders(randomUUID());
  const message: OutboundMessage = {
    sender: 'system.case_router',
    approver: systemActor('case_router'),
    toPartyId: source.partyId,
    channel: 'whatsapp',
    body: DEFAULT_FIXED_LINES.which_job,
    preparedThrough: source.turnId,
    idempotencyKey: randomUUID(),
  };
  let checks = 0;
  const result = await sendMessage(db.db, business, message, {
    providers,
    now,
    assertCurrent: async (scope) => {
      if (++checks !== 2) return;
      const [original] = await scope.tx
        .select()
        .from(schema.turns)
        .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.id, source.turnId)));
      const id = randomUUID();
      await scope.tx.insert(schema.turns).values({
        id,
        businessId: scope.businessId,
        conversationId: source.conversationId,
        partyIdentifierId: original!.partyIdentifierId,
        direction: 'inbound',
        channel: 'whatsapp',
        status: 'received',
        retentionClass: 'conversation',
        body: 'The kitchen job, please.',
        occurredAt: now(),
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: systemActor('inbound'),
        subjectId: id,
        payload: { conversationId: source.conversationId, direction: 'inbound', channel: 'whatsapp' },
        idempotencyKey: `test-input:${id}`,
      });
    },
  });
  expect(checks).toBe(2);
  expect(result).toMatchObject({ outcome: 'refused', reason: 'superseded' });
  expect(providers.messaging.sent).toHaveLength(0);
  expect(await sendMessage(db.db, business, message, { providers, now })).toMatchObject({
    outcome: 'refused',
    reason: 'superseded',
    duplicate: true,
  });
  expect(providers.messaging.sent).toHaveLength(0);
});

it('uses the newest observed source sequence regardless of source array order', async () => {
  const older = await input('Please review this job.');
  const newer = await input('The kitchen job.');
  const providers = createFakeProviders(randomUUID());
  expect(
    await sendMessage(
      db.db,
      business,
      {
        sender: 'system.case_router',
        approver: systemActor('case_router'),
        toPartyId: newer.partyId,
        channel: 'whatsapp',
        body: DEFAULT_FIXED_LINES.escalation_ack,
        preparedThrough: [newer.turnId, older.turnId],
        idempotencyKey: randomUUID(),
      },
      { providers, now },
    ),
  ).toMatchObject({ outcome: 'sent' });
  expect(providers.messaging.sent).toHaveLength(1);
});

it('refuses an automated send with no runtime preparation boundary', async () => {
  const source = await input('Please quote for my tap.');
  const providers = createFakeProviders(randomUUID());
  const message = {
    sender: 'system.case_router',
    approver: systemActor('case_router'),
    toPartyId: source.partyId,
    channel: 'whatsapp',
    body: DEFAULT_FIXED_LINES.which_job,
    idempotencyKey: randomUUID(),
  } as OutboundMessage;
  expect(await sendMessage(db.db, business, message, { providers, now })).toMatchObject({
    outcome: 'refused',
    reason: 'superseded',
  });
  expect(providers.messaging.sent).toHaveLength(0);
});

it('does not supersede a contractor notice after contractor input', async () => {
  const source = await receiveMessage(
    db.db,
    business,
    {
      channel: 'whatsapp',
      from: business.contractorPhone,
      to: business.businessPhone,
      body: 'Ready for updates.',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (source.outcome !== 'recorded') throw Error(source.outcome);
  const message: OutboundMessage = {
    sender: 'system.handyman_notice',
    approver: systemActor('handyman_notice'),
    toPartyId: source.partyId,
    channel: 'whatsapp',
    body: 'A job has been offered to you.',
    preparedThrough: source.turnId,
    idempotencyKey: randomUUID(),
  };
  await receiveMessage(
    db.db,
    business,
    {
      channel: 'whatsapp',
      from: business.contractorPhone,
      to: business.businessPhone,
      body: 'I can take another job.',
      providerMessageId: randomUUID(),
    },
    { now },
  );
  const providers = createFakeProviders(randomUUID());
  expect(await sendMessage(db.db, business, message, { providers, now })).toMatchObject({ outcome: 'sent' });
  expect(providers.messaging.sent).toHaveLength(1);
});

it.each([false, true])(
  'retains the WhatsApp rejection when fallback is superseded (throwing guard: %s)',
  async (throwing) => {
    const source = await input('Please call me instead.');
    const providers = createFakeProviders(randomUUID());
    providers.messaging.failNext('whatsapp', business.customerPhone, 63024);
    let corrected = false;
    providers.messaging.lineType = async () => {
      await input('Actually, text me instead.', 'sms');
      corrected = true;
      return 'mobile';
    };
    const message: OutboundMessage = {
      sender: 'system.preference_confirmation',
      approver: systemActor('preference_confirmation'),
      toPartyId: source.partyId,
      channel: 'whatsapp',
      body: PREFERENCE_CONFIRMATIONS.call_only,
      lines: [{ kind: 'preference_confirmation', text: PREFERENCE_CONFIRMATIONS.call_only, kbId: null }],
      preparedThrough: source.turnId,
      idempotencyKey: randomUUID(),
    };
    const result = await sendMessage(db.db, business, message, {
      providers,
      now,
      ...(throwing
        ? {
            assertCurrent: async () => {
              if (corrected) throw Object.assign(new Error('Newer input'), { code: 'stale_desk_input' });
            },
          }
        : {}),
    });
    expect(corrected).toBe(true);
    expect(result).toMatchObject({
      outcome: 'refused',
      reason: 'superseded',
      whatsappFailure: 'not_on_whatsapp',
      attempts: [{ channel: 'whatsapp', ok: false, code: 63024 }],
    });
    if (result.outcome !== 'refused' || !result.turnId) throw Error('Missing superseded turn receipt');
    expect(result.attempts).toHaveLength(1);
    expect(providers.messaging.sent).toHaveLength(0);
    expect(
      await db.admin("select payload from events where subject_id=$1 and type='turn.send_failed'", [
        result.turnId,
      ]),
    ).toEqual([
      {
        payload: expect.objectContaining({
          channel: 'whatsapp',
          providerCodes: [63024],
          whatsappFailure: 'not_on_whatsapp',
        }),
      },
    ]);
    expect(
      await withBusiness(db.db, business, (scope) => sendResultOf(scope, message.idempotencyKey)),
    ).toEqual({
      ...result,
      duplicate: true,
    });
    expect(
      await sendMessage(db.db, business, message, {
        providers,
        now,
        assertCurrent: async () => {
          throw Error('Expired worker claim');
        },
      }),
    ).toEqual({
      ...result,
      duplicate: true,
    });
    expect(providers.messaging.sent).toHaveLength(0);
  },
);
