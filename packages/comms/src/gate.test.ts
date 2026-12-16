import { customerInputSequence } from './inbound-currentness';
/**
 * The one outbound gate, over two seeded businesses and in-memory providers: who may send what, the
 * opt-out ledger, the WhatsApp window, the channel a message leaves by, and the record of all of it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentActor,
  inboundHoldingBody,
  partyActor,
  PREFERENCE_CONFIRMATIONS,
  STOP_RESUME_QUESTION,
  systemActor,
  type Actor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting, type Database } from '@handy-os/db';
import {
  createTestDatabase,
  failure,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addIdentifier,
  createParty,
  hasMarketingConsent,
  MARKETING_CONSENT_SETTING,
  recordMarketingConsent,
  recordOptOut,
} from '@handy-os/identity';
import { GAP_MAX_MS, GAP_MIN_MS, takeThread, releaseThread, threadHolds } from '@handy-os/desk';
import { eq } from 'drizzle-orm';
import { openEnquiryJob } from '@handy-os/desk';
import { DEFAULT_MISSED_CALL_TEXT } from './call-settings';
import { conversationOf, setConversationControl } from './conversations';
import {
  deliveryReported,
  nextTryKey,
  sendMessage,
  sendResultOf,
  smsBody,
  type OutboundMessage,
  type SendResult,
} from './gate';
import { receiveMessage } from './inbound';
import { createFakeProviders, type FakeProviders } from './providers/fakes';
import { retireSenderIdentity } from './sender-identities';
import { setTestSetting } from './test-settings';
import { SENDER_REGISTRY, senderSwitchKey, type SenderKey } from './sender-registry';

const TEST = systemActor('test');
const NOW = new Date('2026-10-06T12:00:00Z');
const HOURS = 60 * 60 * 1000;

let t: TestDatabase;
let seeded: SeededBusinesses;
let providers: FakeProviders;
let operator: Actor;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  providers = createFakeProviders();
  operator = partyActor(seeded.first.parties.operator);
  await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${seeded.first.customerPhone}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Hello',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
});
afterAll(() => t.close());

let serial = 400;
/** A fresh drama mobile: 07700 900400 upwards. */
const mobile = () => `+447700900${serial++}`;
/** A fresh drama landline: 01632 960400 upwards. */
const landline = () => `+441632960${serial++}`;

/** Someone who has just written in on WhatsApp, so their window is open at NOW. */
async function whatsappCustomer(business: SeededBusiness = seeded.first, at: Date = NOW) {
  const phone = mobile();
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'Hi, can you fix my tap?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => at },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the customer's message was ${arrived.outcome}`);
  return { phone, partyId: arrived.partyId, identifierId: await identifierOf(phone, business) };
}

async function receiveSms(phone: string) {
  return receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'sms',
      from: phone,
      to: seeded.first.businessPhone,
      body: 'Hello by SMS',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
}

async function receiveWhatsApp(phone: string) {
  return receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Hello again',
      providerMessageId: randomUUID(),
    },
    { now: () => NOW },
  );
}

async function identifierOf(value: string, business: SeededBusiness = seeded.first) {
  const [row] = await t.admin<{ id: string }>(
    `select id from party_identifiers where business_id = $1 and value = $2`,
    [business.businessId, value],
  );
  return row!.id;
}

/** Someone on record with addresses nobody has proven: as a member of staff would add them. */
async function typedParty(addresses: Array<{ kind: 'phone_e164' | 'email'; value: string }>) {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const partyId = await createParty(scope, { displayName: 'Test Person', createdFrom: 'staff', by: TEST });
    for (const address of addresses)
      await addIdentifier(scope, { partyId, address, source: 'staff', by: TEST });
    return partyId;
  });
}

function afterPlan(workAfterPlan: () => Promise<void>): Database {
  let intercepted = false;
  return new Proxy(t.db, {
    get(db, key) {
      if (key !== 'transaction') {
        const value: unknown = Reflect.get(db, key);
        return typeof value === 'function' ? value.bind(db) : value;
      }
      return async (work: Parameters<Database['transaction']>[0]) => {
        const result = await db.transaction(work);
        if (!intercepted) {
          intercepted = true;
          await workAfterPlan();
        }
        return result;
      };
    },
  });
}

const reply = async (toPartyId: string, over: Partial<OutboundMessage> = {}): Promise<OutboundMessage> => ({
  sender: 'desk.human_reply',
  preparedThrough: Math.max(
    ...(await Promise.all(
      [seeded.first, seeded.second].map((business) =>
        withBusiness(t.db, business, (scope) => customerInputSequence(scope, toPartyId)),
      ),
    )),
  ),
  approver: operator,
  toPartyId,
  body: 'Thanks for getting in touch. Is it dripping from the spout or the base?',
  idempotencyKey: `test:${randomUUID()}`,
  ...over,
});

const send = (message: OutboundMessage, business: SeededBusiness = seeded.first, now: Date = NOW) =>
  sendMessage(t.db, business, message, { providers, now: () => now });

const wires = (to: string) => providers.messaging.sent.filter((m) => m.to === to).map((m) => m.channel);

const eventsOf = (subjectId: string) =>
  t.admin<{ type: string; actor: string; payload: Record<string, unknown>; business_id: string }>(
    `select type, actor, payload, business_id from events where subject_id = $1 order by seq`,
    [subjectId],
  );

const off = async (sender: SenderKey, business: SeededBusiness = seeded.first) =>
  withBusiness(t.db, business, async (scope) => {
    await writeSetting(scope, { key: senderSwitchKey(sender), value: false, by: TEST });
  });

function expectRefused(result: SendResult, reason: string) {
  expect(result).toMatchObject({ outcome: 'refused', reason });
}

describe('delivery preconditions under the contact lock', () => {
  it.each(['agent.desk', 'system.notification'] as const)(
    'blocks %s when the thread is held after planning',
    async (sender) => {
      const customer = await whatsappCustomer();
      const conversation = await withBusiness(t.db, seeded.first, (scope) =>
        conversationOf(scope, customer.partyId),
      );
      const db = afterPlan(async () => {
        await withBusiness(t.db, seeded.first, (scope) =>
          takeThread(scope, {
            conversationId: conversation!.conversationId,
            by: operator,
            idempotencyKey: `race:${randomUUID()}`,
          }),
        );
      });
      const result = await sendMessage(
        db,
        seeded.first,
        await reply(customer.partyId, {
          sender,
          approver: sender === 'agent.desk' ? agentActor('desk') : systemActor('notification'),
          runId: 'run-hold-race',
        }),
        { providers, now: () => NOW },
      );
      expect(result.outcome).toBe('failed');
      expect(wires(customer.phone)).toEqual([]);
      expect((await send(await reply(customer.partyId))).outcome).toBe('sent');
    },
  );

  it('delivers the fixed STOP acknowledgement when input arrives after planning', async () => {
    const customer = await whatsappCustomer();
    const message = await reply(customer.partyId, {
      sender: 'system.opt_out_confirmation',
      approver: systemActor('opt_out_confirmation'),
      body: "No problem, you won't hear from us again.",
    });
    const db = afterPlan(async () => {
      await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: `whatsapp:${customer.phone}`,
          to: `whatsapp:${seeded.first.businessPhone}`,
          body: 'Thanks',
          providerMessageId: randomUUID(),
        },
        { now: () => NOW },
      );
    });
    expect(await sendMessage(db, seeded.first, message, { providers, now: () => NOW })).toMatchObject({
      outcome: 'sent',
    });
    expect(wires(customer.phone)).toHaveLength(1);
    expect(await send(message)).toMatchObject({ outcome: 'sent' });
    expect(wires(customer.phone)).toHaveLength(1);
  });

  it('blocks an unanswered send when an inbound turn commits after planning at the same timestamp', async () => {
    const customer = await whatsappCustomer();
    const original = await send(await reply(customer.partyId));
    if (original.outcome !== 'sent') throw new Error('no source message');
    const db = afterPlan(async () => {
      await receiveMessage(
        t.db,
        seeded.first,
        {
          channel: 'whatsapp',
          from: `whatsapp:${customer.phone}`,
          to: `whatsapp:${seeded.first.businessPhone}`,
          body: 'Answered',
          providerMessageId: randomUUID(),
        },
        { now: () => NOW },
      );
    });
    const result = await sendMessage(
      db,
      seeded.first,
      await reply(customer.partyId, {
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'run-nudge-race',
        unansweredSince: original.turnId,
      }),
      { providers, now: () => NOW },
    );
    expect(result).toMatchObject({ outcome: 'refused', reason: 'superseded' });
    expect(wires(customer.phone)).toHaveLength(1);
  });
});

describe('outbound punctuation at the one gate', () => {
  it.each(['whatsapp'] as const)(
    'preserves links in automated bodies and fixed lines on %s',
    async (channel) => {
      const customer = await whatsappCustomer(seeded.first);
      const url = 'https://quotes.invalid/quote/ab--cd?token=ef--gh#change-date';
      const text = `Choose a date -- ${url}`;
      const expected = `Choose a date, ${url}`;
      const result = await send(
        await reply(customer.partyId, {
          sender: 'agent.desk',
          approver: agentActor('desk'),
          runId: 'url-tone-test',
          channel,
          body: text,
          lines: [{ kind: 'call_offer', text, kbId: null }],
        }),
        seeded.first,
      );
      expect(result.outcome).toBe('sent');
      expect(providers.messaging.sent.at(-1)?.body).toBe(expected);
      if (result.outcome !== 'sent') return;
      const [row] = await t.admin('select body, lines from turns where id = $1', [result.turnId]);
      expect(row).toMatchObject({ body: expected, lines: [{ text: expected }] });
    },
  );

  const body = 'Got that — thanks. A follow-up - about 9–5, at NG9-2AB. Yes – fine.';
  const expected = 'Got that, thanks. A follow-up, about 9-5, at NG9-2AB. Yes, fine.';

  it.each(['whatsapp'] as const)(
    'normalizes automated desk text on %s and preserves signed lines',
    async (channel) => {
      const customer = await whatsappCustomer(seeded.first);
      const signed = 'Sorry — that needs Ben.';
      const message = await reply(customer.partyId, {
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'tone-test',
        channel,
        body: `${body}\n\n${signed}`,
        lines: [{ kind: 'complaint', text: signed, kbId: 'signed' }],
      });
      const result = await send(message, seeded.first);
      expect(result.outcome).toBe('sent');
      expect(providers.messaging.sent.at(-1)?.body).toBe(`${expected}\n\n${signed}`);
      if (result.outcome !== 'sent') return;
      const [row] = await t.admin('select body, lines from turns where id = $1', [result.turnId]);
      expect(row).toMatchObject({ body: `${expected}\n\n${signed}`, lines: [{ text: signed }] });
      expect(await send(message, seeded.first)).toMatchObject({
        duplicate: true,
        body: `${expected}\n\n${signed}`,
      });
    },
  );

  it('asks for the typing indicator before each later bubble of a desk reply, and for no other reply', async () => {
    const customer = await whatsappCustomer();
    const body = 'Got that.\n---\nWhat is the postcode?\n---\nA photo of the wall would help.';
    const desk = { sender: 'agent.desk', approver: agentActor('desk'), runId: 'typing-test' } as const;
    const typing = providers.messaging.typing.length;
    expect(
      await send(await reply(customer.partyId, { ...desk, body, typingFor: 'SMcustomermessage' })),
    ).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.typing.slice(typing)).toEqual([
      { to: customer.phone, messageId: 'SMcustomermessage' },
      { to: customer.phone, messageId: 'SMcustomermessage' },
    ]);

    // A desk reply that names no message, and a person's own reply that does, show nothing.
    expect(await send(await reply(customer.partyId, { ...desk, body }))).toMatchObject({ outcome: 'sent' });
    expect(await send(await reply(customer.partyId, { body, typingFor: 'SMcustomermessage' }))).toMatchObject(
      { outcome: 'sent' },
    );
    expect(providers.messaging.typing).toHaveLength(typing + 2);
  });

  it('sends each bubble as its own WhatsApp, in order after its typing gap, and keeps the copy as paragraphs on a retry', async () => {
    const customer = await whatsappCustomer();
    const message = await reply(customer.partyId, {
      sender: 'agent.desk',
      approver: agentActor('desk'),
      runId: 'bubble-tone-test',
      body: 'Got that--thanks.\n---\nWhat is the postcode?\n---\nA photo of the wall would help.',
    });
    const paced = providers.messaging.paced.length;
    const first = await send(message);
    expect(first.outcome).toBe('sent');
    const sent = providers.messaging.sent.filter((m) => m.to === customer.phone);
    expect(sent.map((m) => m.body)).toEqual([
      'Got that, thanks.',
      'What is the postcode?',
      'A photo of the wall would help.',
    ]);
    expect(sent.map((m) => m.channel)).toEqual(['whatsapp', 'whatsapp', 'whatsapp']);
    expect(sent.map((m) => m.body).join(' ')).not.toMatch(/--|—|–|\n/);
    if (first.outcome !== 'sent') return;
    expect(sent.map((m) => m.turnId)).toEqual([first.turnId, first.turnId, first.turnId]);
    expect(first.deliveryId).toBe(sent[0]!.id);
    expect(providers.messaging.paced).toHaveLength(paced + 2);
    for (const gap of providers.messaging.paced.slice(paced)) {
      expect(gap).toBeGreaterThanOrEqual(GAP_MIN_MS);
      expect(gap).toBeLessThanOrEqual(GAP_MAX_MS);
    }
    const [row] = await t.admin<{ body: string }>('select body from turns where id = $1', [first.turnId]);
    expect(row!.body).toBe('Got that, thanks.\n\nWhat is the postcode?\n\nA photo of the wall would help.');
    expect(await send({ ...message, body: 'Changed copy' })).toMatchObject({
      duplicate: true,
      body: 'Got that, thanks.\n\nWhat is the postcode?\n\nA photo of the wall would help.',
    });
    expect(wires(customer.phone)).toEqual(['whatsapp', 'whatsapp', 'whatsapp']);
  });

  it.each(['takeover', 'new inbound'] as const)(
    'stops later bubbles after %s during the typing gap',
    async (change) => {
      const customer = await whatsappCustomer();
      const conversation = await withBusiness(t.db, seeded.first, (scope) =>
        conversationOf(scope, customer.partyId),
      );
      const pace = providers.messaging.pace;
      providers.messaging.pace = async () => {
        if (change === 'takeover') {
          await withBusiness(t.db, seeded.first, (scope) =>
            takeThread(scope, {
              conversationId: conversation!.conversationId,
              by: operator,
              idempotencyKey: randomUUID(),
            }),
          );
        } else {
          await receiveMessage(
            t.db,
            seeded.first,
            {
              channel: 'whatsapp',
              from: `whatsapp:${customer.phone}`,
              to: `whatsapp:${seeded.first.businessPhone}`,
              body: 'One more thing',
              providerMessageId: randomUUID(),
            },
            { now: () => NOW },
          );
        }
      };
      const result = await send(
        await reply(customer.partyId, {
          sender: 'agent.desk',
          approver: agentActor('desk'),
          runId: 'bubble-currentness',
          body: 'Lovely.\n---\nWhat is the postcode?',
        }),
      ).finally(() => {
        providers.messaging.pace = pace;
      });
      expect(wires(customer.phone)).toEqual(['whatsapp']);
      expect(result.outcome).toBe('failed');
      if (!('turnId' in result)) throw new Error('missing turn');
      expect(await t.admin('select status from turns where id = $1', [result.turnId])).toEqual([
        { status: 'failed' },
      ]);
      expect(
        await t.admin('select id from exceptions where public_key = $1', [`message_unsent:${result.turnId}`]),
      ).toHaveLength(1);
    },
  );

  it.each(['failed', 'delivered'] as const)(
    'tracks the second bubble when its callback is %s',
    async (status) => {
      const customer = await whatsappCustomer();
      const result = await send(
        await reply(customer.partyId, {
          sender: 'agent.desk',
          approver: agentActor('desk'),
          runId: 'bubble-receipts',
          body: 'Lovely.\n---\nWhat is the postcode?',
        }),
      );
      if (result.outcome !== 'sent') throw new Error('missing send');
      const sent = providers.messaging.sent.filter((m) => m.to === customer.phone);
      await deliveryReported(
        t.db,
        seeded.first,
        { deliveryId: sent[0]!.id, status: 'delivered' },
        { providers, now: () => NOW },
      );
      expect(await t.admin('select status from turns where id = $1', [result.turnId])).toEqual([
        { status: 'sent' },
      ]);
      await deliveryReported(
        t.db,
        seeded.first,
        { deliveryId: sent[1]!.id, status, code: 63024 },
        { providers, now: () => NOW },
      );
      expect(await t.admin('select status from turns where id = $1', [result.turnId])).toEqual([{ status }]);
      expect(
        await t.admin('select id from exceptions where public_key = $1', [`message_unsent:${result.turnId}`]),
      ).toHaveLength(status === 'failed' ? 1 : 0);
      expect(wires(customer.phone)).toEqual(['whatsapp', 'whatsapp']);
    },
  );

  it('answers a repeated sent status for a bubble already reported, and keeps the later receipt', async () => {
    const customer = await whatsappCustomer();
    const result = await send(
      await reply(customer.partyId, {
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'bubble-repeat-sent',
        body: 'Lovely.\n---\nWhat is the postcode?',
      }),
    );
    if (result.outcome !== 'sent') throw new Error('missing send');
    const sent = providers.messaging.sent.filter((m) => m.to === customer.phone);
    const accepted = (deliveryId: string) =>
      deliveryReported(t.db, seeded.first, { deliveryId, status: 'accepted' }, { providers, now: () => NOW });
    // The gate records each part as accepted while it sends the burst. Twilio's own 'sent' status
    // for each part then arrives, often twice at once; it is answered and changes nothing.
    for (const part of sent) {
      expect(await accepted(part.id)).toEqual({ outcome: 'unchanged', turnId: result.turnId });
      expect(await accepted(part.id)).toEqual({ outcome: 'unchanged', turnId: result.turnId });
    }
    await deliveryReported(
      t.db,
      seeded.first,
      { deliveryId: sent[1]!.id, status: 'delivered' },
      { providers, now: () => NOW },
    );
    const [row] = await t.admin<{ delivery_receipts: { deliveryId: string; status: string }[] }>(
      'select delivery_receipts from turns where id = $1',
      [result.turnId],
    );
    expect(row!.delivery_receipts.find((r) => r.deliveryId === sent[1]!.id)?.status).toBe('delivered');
    // One for each part as it went, and the settled send.
    expect((await eventsOf(result.turnId)).filter((e) => e.type === 'turn.sent')).toHaveLength(3);
  });

  it('returns failure when a later bubble fails asynchronously before settlement', async () => {
    const customer = await whatsappCustomer();
    let reported = false;
    const db = new Proxy(t.db, {
      get(database, key) {
        if (key !== 'transaction') {
          const value: unknown = Reflect.get(database, key);
          return typeof value === 'function' ? value.bind(database) : value;
        }
        return async (work: Parameters<Database['transaction']>[0]) => {
          const result = await database.transaction(work);
          const sent = providers.messaging.sent.filter((message) => message.to === customer.phone);
          if (!reported && sent.length === 2) {
            reported = true;
            await deliveryReported(
              t.db,
              seeded.first,
              {
                deliveryId: sent[1]!.id,
                status: 'failed',
                code: 63024,
              },
              { providers, now: () => NOW },
            );
          }
          return result;
        };
      },
    });
    const message = await reply(customer.partyId, {
      sender: 'agent.desk',
      approver: agentActor('desk'),
      runId: 'bubble-early-failure',
      body: 'Lovely.\n---\nWhat is the postcode?',
    });
    const result = await sendMessage(db, seeded.first, message, { providers, now: () => NOW });
    expect(result.outcome).toBe('failed');
    if (result.outcome !== 'failed') throw new Error('expected an incomplete reply');
    expect(result.attempts.map((attempt) => attempt.ok)).toEqual([true, true]);
    expect(await t.admin('select status from turns where id = $1', [result.turnId])).toEqual([
      { status: 'failed' },
    ]);
    expect(await send(message)).toMatchObject({ outcome: 'failed', turnId: result.turnId, duplicate: true });
    expect(
      await t.admin('select id from exceptions where public_key = $1', [`message_unsent:${result.turnId}`]),
    ).toHaveLength(1);
  });

  it('sends one bubble as one WhatsApp with no wait', async () => {
    const customer = await whatsappCustomer();
    const paced = providers.messaging.paced.length;
    const result = await send(
      await reply(customer.partyId, {
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'one-bubble-test',
        body: 'No worries, I can get that priced up.',
      }),
    );
    expect(result.outcome).toBe('sent');
    expect(wires(customer.phone)).toEqual(['whatsapp']);
    expect(providers.messaging.paced).toHaveLength(paced);
  });

  it('a later bubble the provider refuses stops the rest and puts the half-sent reply in front of Ben', async () => {
    const customer = await whatsappCustomer();
    const pace = providers.messaging.pace;
    providers.messaging.pace = async () => providers.messaging.failNext('whatsapp', customer.phone, 63016);
    const result = await send(
      await reply(customer.partyId, {
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'burst-failure-test',
        jobId: seeded.first.jobId,
        body: 'Lovely, thanks.\n---\nWhat is the postcode?\n---\nA photo would help.',
      }),
    ).finally(() => {
      providers.messaging.pace = pace;
    });
    expect(result.outcome).toBe('failed');
    if (result.outcome !== 'failed') throw new Error('expected an incomplete reply');
    expect(providers.messaging.sent.filter((m) => m.to === customer.phone).map((m) => m.body)).toEqual([
      'Lovely, thanks.',
    ]);
    expect(
      await t.admin(`select context->>'refusal' as refusal from exceptions where public_key = $1`, [
        `message_unsent:${result.turnId}`,
      ]),
    ).toEqual([{ refusal: 'delivery_failed' }]);
  });

  it.each(['whatsapp'] as const)('preserves human text on %s', async (channel) => {
    const customer = await whatsappCustomer();
    expect((await send(await reply(customer.partyId, { channel, body }))).outcome).toBe('sent');
    expect(providers.messaging.sent.at(-1)?.body).toBe(body);
  });

  it('preserves a handyman’s own words', async () => {
    expect(
      (
        await send(
          await reply(seeded.first.parties.customer, {
            sender: 'contractor.message',
            approver: partyActor(seeded.first.parties.contractor),
            channel: 'whatsapp',
            body,
          }),
          seeded.first,
        )
      ).outcome,
    ).toBe('sent');
    expect(providers.messaging.sent.at(-1)?.body).toBe(body);
  });

  it('refuses unapproved fixed-line copy on SMS fallback', async () => {
    const customer = await whatsappCustomer(seeded.first);
    providers.messaging.failNext('whatsapp', customer.phone, 63003);
    const result = await send(
      await reply(customer.partyId, {
        sender: 'agent.desk',
        approver: agentActor('desk'),
        runId: 'fallback-tone-test',
        body,
        lines: [{ kind: 'call_offer', text: body, kbId: null }],
      }),
      seeded.first,
    );
    expect(result).toMatchObject({ outcome: 'failed' });
    expect(wires(customer.phone)).toEqual([]);
  });

  it('preserves automated email bodies and subjects', async () => {
    const partyId = await typedParty([{ kind: 'email', value: 'tone-test@example.invalid' }]);
    const subject = 'A tap — and a door';
    expect(
      (
        await send(
          await reply(partyId, {
            sender: 'system.call_bridge',
            approver: systemActor('call_bridge'),
            channel: 'email',
            body,
            subject,
          }),
        )
      ).outcome,
    ).toBe('sent');
    expect(providers.email.sent.at(-1)).toMatchObject({ text: body, subject });
  });

  it('preserves template variables in the template and rendered body', async () => {
    const customer = await whatsappCustomer(seeded.first);
    const variable = 'Tap — kitchen';
    expect(
      (
        await send(
          await reply(customer.partyId, {
            sender: 'agent.desk',
            approver: agentActor('desk'),
            runId: 'template-tone-test',
            body: `Got that — thanks. ${variable}`,
            template: { id: 'post_call_followup_v1', variables: { '1': '', '2': variable } },
          }),
          seeded.first,
        )
      ).outcome,
    ).toBe('sent');
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      body: `Hi there, good to speak just now about ${variable}. Whenever you get a chance, send over the photos we talked about and we will get your price to you. Just reply to this message.`,
      template: { id: 'HX46de2b9c0399f5bd227b0c3b9cd1f7bf', variables: { '1': 'there', '2': variable } },
    });
  });
});

describe('a send that goes', () => {
  it('leaves from the business number, as WhatsApp inside the window, and is on the record before and after the wire', async () => {
    const customer = await whatsappCustomer();
    const result = await send(await reply(customer.partyId, { runId: 'run-1' }));
    expect(result).toMatchObject({ outcome: 'sent', channel: 'whatsapp', fellBack: false });
    if (result.outcome !== 'sent') return;
    expect(result.duplicate).toBeUndefined();
    expect(result.attempts).toMatchObject([{ channel: 'whatsapp', ok: true }]);

    expect(providers.messaging.sent.at(-1)).toMatchObject({
      channel: 'whatsapp',
      from: seeded.first.businessPhone,
      to: customer.phone,
      body: 'Thanks for getting in touch. Is it dripping from the spout or the base?',
    });
    const [turn] = await t.admin(
      `select business_id, direction, channel, status, approver, delivery_id, party_identifier_id, run_id from turns where id = $1`,
      [result.turnId],
    );
    expect(turn).toEqual({
      business_id: seeded.first.businessId,
      direction: 'outbound',
      channel: 'whatsapp',
      status: 'sent',
      approver: operator,
      delivery_id: result.deliveryId,
      party_identifier_id: customer.identifierId,
      run_id: 'run-1',
    });
    const recorded = await eventsOf(result.turnId);
    expect(recorded.map((e) => e.type)).toEqual(['turn.recorded', 'turn.sent']);
    expect(recorded.every((e) => e.business_id === seeded.first.businessId && e.actor === operator)).toBe(
      true,
    );
    expect(recorded[0]!.payload).toMatchObject({ direction: 'outbound', sender: 'desk.human_reply' });
    expect(recorded[1]!.payload).toEqual({ channel: 'whatsapp', providerCodes: [] });
  });

  it('is sent once however often it is retried with the same key', async () => {
    const customer = await whatsappCustomer();
    const message = await reply(customer.partyId);
    const first = await send(message);
    const again = await send(message);
    expect(first.outcome).toBe('sent');
    expect(again).toMatchObject({
      outcome: 'sent',
      duplicate: true,
      turnId: (first as { turnId: string }).turnId,
    });
    expect(wires(customer.phone)).toEqual(['whatsapp']);
    expect(
      await t.admin(`select 1 from turns where party_identifier_id = $1 and direction = 'outbound'`, [
        customer.identifierId,
      ]),
    ).toHaveLength(1);
  });

  it('keeps the words and the fixed lines with the send, and hands back what went when it is retried', async () => {
    const customer = await whatsappCustomer();
    const offer = {
      kind: 'call_offer',
      text: 'Want me to give you a call? I could ring Wednesday 7 October at 10:30am.',
      kbId: null,
      offer: {
        nowOffered: false,
        slots: [
          {
            startsAt: '2026-10-07T09:30:00.000Z',
            endsAt: '2026-10-07T10:00:00.000Z',
            label: 'Wednesday 7 October, 10:30am',
          },
        ],
      },
    };
    const gas = { kind: 'gas', text: 'We do not work on gas.', kbId: 'kb_gas' };
    const message = await reply(customer.partyId, {
      sender: 'agent.desk',
      approver: agentActor('desk'),
      runId: 'run_lines',
      body: `Thanks for that.\n---\n${gas.text}\n---\n${offer.text}`,
      lines: [gas, offer],
    });
    const first = await send(message);
    expect(first).toMatchObject({ outcome: 'sent' });
    expect(first).not.toHaveProperty('body');

    // A retry is written differently, as a caller that died and read the turn again would write it.
    const again = await send({ ...message, body: 'Something else entirely.', lines: [] });
    expect(again).toMatchObject({
      outcome: 'sent',
      duplicate: true,
      turnId: (first as { turnId: string }).turnId,
      body: ['Thanks for that.', gas.text, offer.text].join('\n\n'),
      lines: [gas, offer],
    });
    // One WhatsApp per bubble, the first time only.
    expect(wires(customer.phone)).toEqual(['whatsapp', 'whatsapp', 'whatsapp']);
    // They are in the turn's own row; the event record carries no words.
    const [turn] = await t.admin<{ lines: unknown }>(`select lines from turns where id = $1`, [
      (first as { turnId: string }).turnId,
    ]);
    expect(turn!.lines).toEqual([gas, offer]);
    const events = await eventsOf((first as { turnId: string }).turnId);
    expect(JSON.stringify(events.map((e) => e.payload))).not.toMatch(/quick call|gas/);
  });

  it('refuses lines that are not fixed lines, as a caller’s mistake, before anything is recorded', async () => {
    const customer = await whatsappCustomer();
    const message = await reply(customer.partyId, { lines: [{ kind: '', text: 'x', kbId: null }] });
    expect(await failure(send(message))).toMatch(/a send's lines are fixed lines/);
    expect(wires(customer.phone)).toEqual([]);
  });

  it('writes nothing into the other business', async () => {
    const customer = await whatsappCustomer();
    const before = await t.admin(`select count(*)::int as n from events where business_id = $1`, [
      seeded.second.businessId,
    ]);
    await send(await reply(customer.partyId));
    expect(
      await t.admin(`select count(*)::int as n from events where business_id = $1`, [
        seeded.second.businessId,
      ]),
    ).toEqual(before);
    // The other business cannot send to this party at all: it does not hold them.
    expect(await failure(send(await reply(customer.partyId), seeded.second))).toMatch(
      /no party .* in this business/,
    );
  });

  it('refuses a caller with no idempotency key', async () => {
    const customer = await whatsappCustomer();
    expect(await failure(send(await reply(customer.partyId, { idempotencyKey: ' ' })))).toMatch(
      /idempotency key/,
    );
    expect(wires(customer.phone)).toEqual([]);
  });
});

// HAO-373: a person may try a refused send again, and a message that may have gone is never sent
// twice ("do not change key handling in a way that could send twice").
describe('the key of a person’s next try', () => {
  it('passes over a refused try whose recorded message no provider took', async () => {
    const customer = await whatsappCustomer();
    // Only an automated send is superseded once recorded: it is the one way a refusal follows a
    // recorded message that no provider took.
    const message = await reply(customer.partyId, {
      sender: 'agent.desk',
      approver: agentActor('desk'),
      runId: 'run-next-try',
    });
    const db = afterPlan(async () => {
      await receiveWhatsApp(customer.phone);
    });
    expect(await sendMessage(db, seeded.first, message, { providers, now: () => NOW })).toMatchObject({
      outcome: 'refused',
      reason: 'superseded',
    });
    expect(wires(customer.phone)).toEqual([]);
    expect(
      await t.admin(
        `select t.status, t.delivery_id from events e join turns t
           on t.business_id = e.business_id and t.id = e.subject_id
         where e.idempotency_key = $1`,
        [`turn.recorded:send:${message.idempotencyKey}`],
      ),
    ).toEqual([{ status: 'failed', delivery_id: null }]);
    expect(await withBusiness(t.db, seeded.first, (scope) => nextTryKey(scope, message.idempotencyKey))).toBe(
      `${message.idempotencyKey}:try:2`,
    );
  });

  it('keeps the key of a message that went, even with a refusal recorded after it', async () => {
    const customer = await whatsappCustomer();
    const message = await reply(customer.partyId);
    expect((await send(message)).outcome).toBe('sent');
    // Two sends racing under one key can leave this record: the one that went, then the other's refusal.
    await withBusiness(t.db, seeded.first, (scope) =>
      appendEvent(scope, {
        type: 'send.refused',
        actor: operator,
        subjectId: customer.partyId,
        payload: { sender: 'desk.human_reply', reason: 'window_shut' },
        idempotencyKey: `send.refused:${message.idempotencyKey}`,
        partyId: customer.partyId,
      }),
    );
    await withBusiness(t.db, seeded.first, async (scope) => {
      expect(await sendResultOf(scope, message.idempotencyKey)).toMatchObject({ outcome: 'refused' });
      expect(await nextTryKey(scope, message.idempotencyKey)).toBe(message.idempotencyKey);
    });
  });
});

describe('the sender registry: who may send what', () => {
  it('every row names a real capability or a named actor, and only a person or a transactional sender is unswitchable', () => {
    for (const [key, entry] of Object.entries(SENDER_REGISTRY)) {
      expect(entry.what.length, key).toBeGreaterThan(10);
      expect(entry.kind === 'person', key).toBe(entry.actor.is === 'party');
      if (entry.actor.is !== 'party') expect(key).toBe(`${entry.actor.is}.${entry.actor.name}`);
    }
  });

  it('refuses a sender that is not in the registry, and records the refusal against the party', async () => {
    const customer = await whatsappCustomer();
    const result = await send(
      await reply(customer.partyId, {
        sender: 'system.made_up' as SenderKey,
        approver: systemActor('made_up'),
      }),
    );
    expectRefused(result, 'not_registered');
    expect(wires(customer.phone)).toEqual([]);
    const refusals = (await eventsOf(customer.partyId)).filter((e) => e.type === 'send.refused');
    expect(refusals.map((e) => e.payload)).toEqual([{ sender: 'system.made_up', reason: 'not_registered' }]);
  });

  it('refuses an approver the sender does not allow', async () => {
    const customer = await whatsappCustomer();
    const attempts: Array<[SenderKey, Actor]> = [
      // A customer is a party, but holds no desk.reply.
      ['desk.human_reply', partyActor(seeded.first.parties.customer)],
      // An agent cannot pass as a person, nor one agent as another, nor the system as an agent.
      ['desk.human_reply', agentActor('desk')],
      ['agent.desk', agentActor('other')],
      ['agent.desk', systemActor('desk')],
      ['system.notification', operator],
      // A party of the other business is nobody here.
      ['desk.human_reply', partyActor(seeded.second.parties.operator)],
    ];
    for (const [sender, approver] of attempts)
      expectRefused(await send(await reply(customer.partyId, { sender, approver })), 'not_permitted');
    expect(wires(customer.phone)).toEqual([]);
  });

  it('lets each registered automated sender send as itself', async () => {
    const customer = await whatsappCustomer();
    for (const [sender, approver] of [
      ['agent.desk', agentActor('desk')],
      ['system.notification', systemActor('notification')],
      ['system.lead_followup', systemActor('lead_followup')],
      ['system.call_bridge', systemActor('call_bridge')],
    ] as const)
      expect(
        (await send(await reply(customer.partyId, { sender, approver, runId: 'run-1' }))).outcome,
        sender,
      ).toBe('sent');
  });

  it('refuses an agent that names no run, or a malformed one, and on the record', async () => {
    const customer = await whatsappCustomer();
    for (const runId of [undefined, '', ' run-1', 'run 1', 'x'.repeat(129)])
      expectRefused(
        await send(
          await reply(customer.partyId, { sender: 'agent.desk', approver: agentActor('desk'), runId }),
        ),
        'no_run_id',
      );
    expect(wires(customer.phone)).toEqual([]);
    const refusals = (await eventsOf(customer.partyId)).filter((e) => e.type === 'send.refused');
    expect(refusals.map((e) => e.payload)).toEqual(
      Array(5).fill({ sender: 'agent.desk', reason: 'no_run_id', purpose: 'service_reply' }),
    );
    // A person's own words, and the system's, name no run.
    expect((await send(await reply(customer.partyId))).outcome).toBe('sent');
    expect(
      (
        await send(
          await reply(customer.partyId, {
            sender: 'system.notification',
            approver: systemActor('notification'),
          }),
        )
      ).outcome,
    ).toBe('sent');
  });

  it('a handyman messages the customer of his own job through the business number, and nobody else’s customer', async () => {
    const contractor = partyActor(seeded.first.parties.contractor);
    const message = async (toPartyId: string) =>
      await reply(toPartyId, {
        sender: 'contractor.message',
        approver: contractor,
        channel: 'whatsapp',
        body: 'On my way, about ten minutes.',
      });

    const mine = await send(await message(seeded.first.parties.customer));
    expect(mine).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    const wire = providers.messaging.sent.at(-1)!;
    // The customer sees the business number. The handyman's own number is never on the wire.
    expect(wire.from).toBe(seeded.first.businessPhone);
    expect(JSON.stringify(wire)).not.toContain(seeded.first.contractorPhone);
    const [turn] = await t.admin(`select approver from turns where id = $1`, [
      (mine as { turnId: string }).turnId,
    ]);
    expect(turn).toEqual({ approver: contractor });

    // Someone whose job he is not on.
    const stranger = await whatsappCustomer();
    expectRefused(await send(await message(stranger.partyId)), 'not_permitted');
    // The operator holds no customers.contact_assigned: the capability is asked, not the name of a role.
    expectRefused(
      await send({ ...(await message(seeded.first.parties.customer)), approver: operator }),
      'not_permitted',
    );

    // Once he is released from the job, the customer is no longer his to message.
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.assignments)
        .set({ releasedAt: NOW, releasedReason: 'test' })
        .where(eq(schema.assignments.id, seeded.first.assignmentId));
      await appendEvent(scope, {
        type: 'assignment.released',
        actor: TEST,
        subjectId: seeded.first.assignmentId,
        payload: {},
        idempotencyKey: `test:released:${seeded.first.assignmentId}`,
      });
    });
    expectRefused(await send(await message(seeded.first.parties.customer)), 'not_permitted');
  });

  it('a switchable sender can be switched off; a person and what a job requires cannot', async () => {
    const customer = await whatsappCustomer();
    for (const sender of ['agent.desk', 'system.notification', 'desk.human_reply'] as const)
      await off(sender);

    expectRefused(
      await send(
        await reply(customer.partyId, { sender: 'agent.desk', approver: agentActor('desk'), runId: 'run-1' }),
      ),
      'switched_off',
    );
    expect(
      (
        await send(
          await reply(customer.partyId, {
            sender: 'system.notification',
            approver: systemActor('notification'),
          }),
        )
      ).outcome,
    ).toBe('sent');
    expect((await send(await reply(customer.partyId))).outcome).toBe('sent');
    // The switch is the first business's alone.
    const elsewhere = await whatsappCustomer(seeded.second);
    expect(
      (
        await send(
          await reply(elsewhere.partyId, {
            sender: 'agent.desk',
            approver: agentActor('desk'),
            runId: 'run-1',
          }),
          seeded.second,
        )
      ).outcome,
    ).toBe('sent');
  });

  it('while a person is in control of the customer nothing automated is sent, and the person’s own words are', async () => {
    const customer = await whatsappCustomer(seeded.second);
    const person = partyActor(seeded.second.parties.operator);
    const conversation = await withBusiness(t.db, seeded.second, (scope) =>
      conversationOf(scope, customer.partyId),
    );
    await withBusiness(t.db, seeded.second, (scope) =>
      setConversationControl(scope, {
        conversationId: conversation!.conversationId,
        control: 'human',
        by: person,
      }),
    );
    for (const [sender, approver] of [
      ['agent.desk', agentActor('desk')],
      ['system.notification', systemActor('notification')],
    ] as const)
      expectRefused(
        await send(await reply(customer.partyId, { sender, approver, runId: 'run-1' }), seeded.second),
        'person_in_control',
      );
    expect((await send(await reply(customer.partyId, { approver: person }), seeded.second)).outcome).toBe(
      'sent',
    );
    // A stop hands the conversation to a person; its own one-line confirmation still goes (Q15).
    expect(
      (
        await send(
          await reply(customer.partyId, {
            sender: 'system.opt_out_confirmation',
            approver: systemActor('opt_out_confirmation'),
            body: PREFERENCE_CONFIRMATIONS.all_contact,
            runId: 'run-stop',
          }),
          seeded.second,
        )
      ).outcome,
    ).toBe('sent');

    await withBusiness(t.db, seeded.second, (scope) =>
      setConversationControl(scope, {
        conversationId: conversation!.conversationId,
        control: 'desk',
        by: person,
      }),
    );
    expect(
      (
        await send(
          await reply(customer.partyId, {
            sender: 'agent.desk',
            approver: agentActor('desk'),
            runId: 'run-1',
          }),
          seeded.second,
        )
      ).outcome,
    ).toBe('sent');
  });

  it('while a person holds the thread the agent is muted at the gate, and released it answers again (non-negotiable 7)', async () => {
    const customer = await whatsappCustomer(seeded.second);
    const person = partyActor(seeded.second.parties.operator);
    const conversation = await withBusiness(t.db, seeded.second, (scope) =>
      conversationOf(scope, customer.partyId),
    );
    // As @handy-os/desk `takeThread` writes it: the flag and its event in one transaction.
    const hold = (held: boolean) =>
      withBusiness(t.db, seeded.second, async (scope) => {
        await scope.tx
          .update(schema.conversations)
          .set({ humanHoldsThread: held, threadHeldBy: held ? person : null })
          .where(eq(schema.conversations.id, conversation!.conversationId));
        await appendEvent(scope, {
          type: held ? 'human.took_thread' : 'human.released_thread',
          actor: person,
          subjectId: conversation!.conversationId,
          payload: {},
          idempotencyKey: `thread:${randomUUID()}`,
        });
      });
    await hold(true);
    expect(
      (await withBusiness(t.db, seeded.second, (scope) => conversationOf(scope, customer.partyId)))
        ?.humanHoldsThread,
    ).toBe(true);
    for (const [sender, approver] of [
      ['agent.desk', agentActor('desk')],
      ['system.notification', systemActor('notification')],
      // The stop's confirmation passes a stop's hand-over, never a person holding the thread.
      ['system.opt_out_confirmation', systemActor('opt_out_confirmation')],
    ] as const)
      expectRefused(
        await send(
          await reply(customer.partyId, {
            sender,
            approver,
            runId: 'run-held',
            ...(sender === 'system.opt_out_confirmation'
              ? { body: PREFERENCE_CONFIRMATIONS.all_contact }
              : {}),
          }),
          seeded.second,
        ),
        'person_in_control',
      );
    expect((await send(await reply(customer.partyId, { approver: person }), seeded.second)).outcome).toBe(
      'sent',
    );

    await hold(false);
    expect(
      (
        await send(
          await reply(customer.partyId, {
            sender: 'agent.desk',
            approver: agentActor('desk'),
            runId: 'run-released',
          }),
          seeded.second,
        )
      ).outcome,
    ).toBe('sent');
  });
});

describe('the opt-out ledger at the gate', () => {
  const marketing = async (toPartyId: string, over: Partial<OutboundMessage> = {}) =>
    await reply(toPartyId, {
      sender: 'system.lead_followup',
      approver: systemActor('lead_followup'),
      ...over,
    });
  const optOut = (
    who: { partyId: string; identifierId: string },
    scope: 'marketing' | 'all',
    business = seeded.first,
  ) =>
    withBusiness(t.db, business, (s) =>
      recordOptOut(s, {
        partyId: who.partyId,
        identifierId: who.identifierId,
        scope,
        by: partyActor(who.partyId),
      }),
    );

  it.each(['marketing', 'all'] as const)(
    'opening invoice collection respects %s opt-outs at the gate',
    async (scope) => {
      const customer = await whatsappCustomer();
      await optOut(customer, scope);
      expectRefused(
        await send(
          await reply(customer.partyId, {
            sender: 'system.opening_invoice',
            approver: systemActor('opening_invoice'),
          }),
        ),
        'opted_out',
      );
      expect(wires(customer.phone)).toEqual([]);
    },
  );

  it('a STOP recorded after an opening invoice send also bars its delayed SMS fallback', async () => {
    const customer = await whatsappCustomer();
    const sent = await send(
      await reply(customer.partyId, {
        sender: 'system.opening_invoice',
        approver: systemActor('opening_invoice'),
      }),
    );
    if (sent.outcome !== 'sent') throw new Error('expected initial send');
    await optOut(customer, 'marketing');
    await deliveryReported(
      t.db,
      seeded.first,
      { deliveryId: sent.deliveryId!, status: 'failed', code: 63024 },
      { providers, now: () => NOW },
    );
    expect(wires(customer.phone)).toEqual(['whatsapp']);
  });

  it('a plain STOP bars marketing and lets a reply to their own enquiry through', async () => {
    const customer = await whatsappCustomer();
    await optOut(customer, 'marketing');
    const refused = await send(await marketing(customer.partyId));
    expectRefused(refused, 'opted_out');
    expect((await send(await reply(customer.partyId))).outcome).toBe('sent');
    expect(wires(customer.phone)).toEqual(['whatsapp']);
    const refusal = (await eventsOf(customer.partyId)).find((e) => e.type === 'send.refused');
    expect(refusal?.payload).toEqual({
      sender: 'system.lead_followup',
      reason: 'opted_out',
      channel: 'whatsapp',
      purpose: 'marketing',
    });
  });

  // Rulings 214 and 277: a stop lets through its one line and its one question, as written, and the
  // sender that passes it carries no other words, to a stopped person or anyone else.
  it("a stop's sender carries only its two fixed lines", async () => {
    const customer = await whatsappCustomer();
    await optOut(customer, 'all');
    const stopLine = (body: string, over: Partial<OutboundMessage> = {}) =>
      reply(customer.partyId, {
        sender: 'system.opt_out_confirmation',
        approver: systemActor('opt_out_confirmation'),
        body,
        ...over,
      });
    for (const body of [
      'Thanks for getting in touch. Is it dripping from the spout or the base?',
      `${STOP_RESUME_QUESTION} Your quote is still there.`,
      PREFERENCE_CONFIRMATIONS.call_only,
      '',
    ])
      expectRefused(await send(await stopLine(body)), 'not_permitted');
    expectRefused(
      await send(
        await stopLine(STOP_RESUME_QUESTION, {
          template: { id: 'post_call_followup_v1', variables: { '1': '', '2': '' } },
        }),
      ),
      'not_permitted',
    );
    expect(wires(customer.phone)).toEqual([]);
    expect((await send(await stopLine(PREFERENCE_CONFIRMATIONS.all_contact))).outcome).toBe('sent');
    expect((await send(await stopLine(STOP_RESUME_QUESTION))).outcome).toBe('sent');
    expect(providers.messaging.sent.filter((m) => m.to === customer.phone).map((m) => m.body)).toEqual([
      PREFERENCE_CONFIRMATIONS.all_contact,
      STOP_RESUME_QUESTION,
    ]);
    // Nothing else reaches them.
    expectRefused(await send(await reply(customer.partyId)), 'opted_out');
  });

  it('a do-not-contact bars everything, a person’s reply included', async () => {
    const customer = await whatsappCustomer();
    await optOut(customer, 'all');
    expectRefused(await send(await reply(customer.partyId)), 'opted_out');
    expectRefused(
      await send(
        await reply(customer.partyId, {
          sender: 'system.notification',
          approver: systemActor('notification'),
        }),
      ),
      'opted_out',
    );
    expectRefused(await send(await marketing(customer.partyId)), 'opted_out');
    expect(wires(customer.phone)).toEqual([]);
  });

  it('holds over every address the person is known by: a stop on the email bars a text, and the reverse', async () => {
    const phone = mobile();
    const email = `stop.${serial}@example.invalid`;
    const partyId = await typedParty([
      { kind: 'phone_e164', value: phone },
      { kind: 'email', value: email },
    ]);
    await optOut({ partyId, identifierId: await identifierOf(email) }, 'marketing');
    expectRefused(await send(await marketing(partyId, { channel: 'sms' })), 'opted_out');
    expectRefused(await send(await marketing(partyId, { channel: 'email' })), 'opted_out');

    const other = await typedParty([
      { kind: 'phone_e164', value: mobile() },
      { kind: 'email', value: `stop.${serial}.b@example.invalid` },
    ]);
    const [phoneRow] = await t.admin<{ id: string }>(
      `select id from party_identifiers where party_id = $1 and kind = 'phone_e164'`,
      [other],
    );
    await optOut({ partyId: other, identifierId: phoneRow!.id }, 'all');
    expectRefused(await send(await reply(other, { channel: 'email' })), 'opted_out');
    expect(providers.email.sent.filter((m) => m.to.startsWith('stop.'))).toEqual([]);
  });

  it('an opt-out in one business is not one in the other: the same number, two ledgers', async () => {
    // The seed's handyman works for both businesses under one number.
    const [row] = await t.admin<{ id: string }>(
      `select id from party_identifiers where business_id = $1 and value = $2`,
      [seeded.first.businessId, seeded.first.contractorPhone],
    );
    await optOut({ partyId: seeded.first.parties.contractor, identifierId: row!.id }, 'all');
    expectRefused(await send(await reply(seeded.first.parties.contractor, { channel: 'sms' })), 'opted_out');
    const elsewhere = await send(
      await reply(seeded.second.parties.contractor, {
        channel: 'whatsapp',
        template: { id: '1_contact_generic' },
        approver: partyActor(seeded.second.parties.operator),
      }),
      seeded.second,
    );
    expect(elsewhere).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
  });

  it('marketing waits for consent where the business requires it, and a STOP withdraws the consent', async () => {
    const business = seeded.second;
    const setRequirement = (value: boolean) =>
      withBusiness(t.db, business, async (s) => {
        await writeSetting(s, { key: MARKETING_CONSENT_SETTING, value, by: TEST });
      });
    const customer = await whatsappCustomer(business);
    const benReply = await reply(customer.partyId, { approver: partyActor(business.parties.operator) });
    // Off by default: the follow-up goes on the soft opt-in, as it did before.
    expect((await send(await marketing(customer.partyId), business)).outcome).toBe('sent');

    await setRequirement(true);
    try {
      expectRefused(await send(await marketing(customer.partyId), business), 'no_marketing_consent');
      expect((await send(benReply, business)).outcome).toBe('sent');

      await withBusiness(t.db, business, (s) =>
        recordMarketingConsent(s, {
          partyId: customer.partyId,
          identifierId: customer.identifierId,
          channel: 'whatsapp',
          by: partyActor(customer.partyId),
        }),
      );
      expect(await withBusiness(t.db, business, (s) => hasMarketingConsent(s, customer.partyId))).toBe(true);
      expect((await send(await marketing(customer.partyId), business)).outcome).toBe('sent');

      await optOut(customer, 'marketing', business);
      expect(await withBusiness(t.db, business, (s) => hasMarketingConsent(s, customer.partyId))).toBe(false);
      const [lifted] = await t.admin<{ lifted_at: Date | null }>(
        `select lifted_at from consents where party_identifier_id = $1 and kind = 'consent'`,
        [customer.identifierId],
      );
      expect(lifted?.lifted_at).not.toBeNull();
      expectRefused(await send(await marketing(customer.partyId), business), 'opted_out');
    } finally {
      await setRequirement(false);
    }
  });

  // Desk rulebook O6 and O7: win-back messages and broadcasts need live marketing consent whatever the
  // business-wide setting says; the quiet-enquiry follow-up keeps the soft opt-in.
  describe('win-back messages and broadcasts', () => {
    const outreach = (partyId: string, sender: 'system.win_back' | 'system.broadcast') =>
      reply(partyId, {
        sender,
        approver: systemActor(sender === 'system.win_back' ? 'win_back' : 'broadcast'),
      });
    const consent = (who: { partyId: string; identifierId: string }, business = seeded.first) =>
      withBusiness(t.db, business, (s) =>
        recordMarketingConsent(s, {
          partyId: who.partyId,
          identifierId: who.identifierId,
          channel: 'form',
          by: partyActor(who.partyId),
        }),
      );

    it.each(['system.win_back', 'system.broadcast'] as const)(
      '%s goes only to a person with live consent, while the quiet follow-up still goes without it',
      async (sender) => {
        const customer = await whatsappCustomer();
        // The setting is off, as it is by default: the follow-up goes on the soft opt-in, the others do not.
        expect((await send(await marketing(customer.partyId))).outcome).toBe('sent');
        expectRefused(await send(await outreach(customer.partyId, sender)), 'no_marketing_consent');

        await consent(customer);
        expect((await send(await outreach(customer.partyId, sender))).outcome).toBe('sent');

        await optOut(customer, 'marketing');
        expectRefused(await send(await outreach(customer.partyId, sender)), 'opted_out');
        expect(wires(customer.phone)).toEqual(['whatsapp', 'whatsapp']);
      },
    );

    it('a STOP texted in withdraws the consent the customer wrote in, and a win-back is then refused', async () => {
      const customer = await whatsappCustomer();
      const said = (body: string) =>
        receiveMessage(
          t.db,
          seeded.first,
          {
            channel: 'whatsapp',
            from: `whatsapp:${customer.phone}`,
            to: `whatsapp:${seeded.first.businessPhone}`,
            body,
            providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
          },
          { now: () => NOW },
        );
      await said('Yes please, send me your offers');
      const live = () =>
        t.admin<{ lifted_at: Date | null }>(
          `select lifted_at from consents where party_identifier_id = $1 and kind = 'consent' and scope = 'marketing'`,
          [customer.identifierId],
        );
      expect(await live()).toEqual([{ lifted_at: null }]);
      expect((await send(await outreach(customer.partyId, 'system.win_back'))).outcome).toBe('sent');

      await said('STOP');
      expect((await live())[0]!.lifted_at).not.toBeNull();
      expectRefused(await send(await outreach(customer.partyId, 'system.win_back')), 'opted_out');
      expect(wires(customer.phone)).toEqual(['whatsapp']);
    });

    it('holds the message back when consent is withdrawn between planning and delivery', async () => {
      const customer = await whatsappCustomer();
      await consent(customer);
      let guards = 0;
      const result = await sendMessage(
        t.db,
        seeded.first,
        await outreach(customer.partyId, 'system.broadcast'),
        {
          providers,
          now: () => NOW,
          // The first call is the plan's; the second is the delivery guard's, before the provider is asked.
          assertCurrent: async (scope) => {
            guards += 1;
            if (guards === 2)
              await recordOptOut(scope, {
                partyId: customer.partyId,
                identifierId: customer.identifierId,
                scope: 'marketing',
                by: partyActor(customer.partyId),
              });
          },
        },
      );
      expect(guards).toBe(2);
      expect(result.outcome).not.toBe('sent');
      expect(wires(customer.phone)).toEqual([]);
    });

    it("one business's consent does not reach the same number in the other", async () => {
      const first = await whatsappCustomer();
      await consent(first);
      const arrived = await receiveMessage(
        t.db,
        seeded.second,
        {
          channel: 'whatsapp',
          from: `whatsapp:${first.phone}`,
          to: `whatsapp:${seeded.second.businessPhone}`,
          body: 'Hi, can you fix my tap?',
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now: () => NOW },
      );
      if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
      expect((await send(await outreach(first.partyId, 'system.win_back'))).outcome).toBe('sent');
      expectRefused(
        await send(await outreach(arrived.partyId, 'system.win_back'), seeded.second),
        'no_marketing_consent',
      );
    });
  });
});

describe('the WhatsApp window', () => {
  it('free text outside 24 hours is refused, and is not sent by SMS instead', async () => {
    const customer = await whatsappCustomer();
    const later = new Date(NOW.getTime() + 25 * HOURS);
    const result = await send(await reply(customer.partyId), seeded.first, later);
    expectRefused(result, 'window_shut');
    expect(wires(customer.phone)).toEqual([]);
    // Just inside it, the same words go.
    expect(
      (await send(await reply(customer.partyId), seeded.first, new Date(NOW.getTime() + 23 * HOURS))).outcome,
    ).toBe('sent');
  });

  it('an approved template goes outside the window, by WhatsApp', async () => {
    const customer = await whatsappCustomer();
    const template = { id: 'holding_line_v1', variables: { '1': 'Karen' } };
    const result = await send(
      await reply(customer.partyId, { template, body: 'Hi Karen, your quote is ready.' }),
      seeded.first,
      new Date(NOW.getTime() + 72 * HOURS),
    );
    expect(result).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      channel: 'whatsapp',
      to: customer.phone,
      template: { id: 'HX1c733d68035a5fe3c15b90936f80ec8f', variables: { '1': 'Karen' } },
    });
    const [turn] = await t.admin(`select template_id, body from turns where id = $1`, [
      (result as { turnId: string }).turnId,
    ]);
    expect(turn).toEqual({
      template_id: 'HX1c733d68035a5fe3c15b90936f80ec8f',
      body: "Hi Karen, thanks for your message, we've got it. Just looking at it now, we'll come back to you shortly.",
    });
  });

  it('someone who never wrote on WhatsApp cannot receive free text on either channel', async () => {
    const phone = mobile();
    const partyId = await typedParty([{ kind: 'phone_e164', value: phone }]);
    expectRefused(await send(await reply(partyId)), 'window_shut');
    expectRefused(await send(await reply(partyId, { channel: 'sms' })), 'not_permitted');
    expect(wires(phone)).toEqual([]);
  });

  it('the window is the person’s own: a message from someone else does not open it', async () => {
    await whatsappCustomer();
    const quiet = await typedParty([{ kind: 'phone_e164', value: mobile() }]);
    expectRefused(await send(await reply(quiet)), 'window_shut');
  });
});

describe('which channel a message leaves by', () => {
  it('never sends handyman presets as unmasked SMS, including delayed WhatsApp failures', async () => {
    const customer = await whatsappCustomer();
    const jobId = await withBusiness(t.db, seeded.first, async (scope) => {
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: customer.partyId, by: TEST });
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: seeded.first.parties.contractor,
        role: 'lead',
        assignedAt: NOW,
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        subjectId: id,
        actor: TEST,
        payload: { jobId, contractorPartyId: seeded.first.parties.contractor, role: 'lead' },
        idempotencyKey: `test:${id}`,
      });
      return jobId;
    });
    for (const body of [
      'On my way.',
      'Running late. On my way.',
      "I've arrived.",
      'Which door should I use?',
    ]) {
      // A refused number is not asked again until they write on WhatsApp, so each preset follows one.
      await receiveWhatsApp(customer.phone);
      const message = await reply(customer.partyId, {
        sender: 'contractor.message',
        approver: partyActor(seeded.first.parties.contractor),
        jobId,
        body,
      });
      const before = providers.messaging.sent.length;
      expect(await send({ ...message, channel: 'sms' })).toMatchObject({
        outcome: 'refused',
        reason: 'not_permitted',
      });
      expect(providers.messaging.sent).toHaveLength(before);
      const sent = await send({ ...message, channel: 'whatsapp', idempotencyKey: `test:${randomUUID()}` });
      if (sent.outcome !== 'sent') throw new Error(JSON.stringify(sent));
      const wire = providers.messaging.sent.at(-1)!;
      const reported = await deliveryReported(
        t.db,
        seeded.first,
        { deliveryId: wire.id, status: 'failed', code: 63003 },
        { providers, now: () => NOW },
      );
      expect(reported).toMatchObject({ outcome: 'failed', turnId: sent.turnId });
      expect(providers.messaging.sent.slice(before).map((message) => message.channel)).toEqual(['whatsapp']);
    }
  });

  it('delivers the exact opt-out confirmation by SMS', async () => {
    const customer = await whatsappCustomer();
    await receiveSms(customer.phone);
    const result = await send(
      await reply(customer.partyId, {
        sender: 'system.opt_out_confirmation',
        approver: systemActor('opt_out_confirmation'),
        channel: 'sms',
        body: "No problem, you won't hear from us again.",
      }),
    );
    expect(result).toMatchObject({ outcome: 'sent', channel: 'sms' });
    expect(providers.messaging.sent.at(-1)).toMatchObject({
      channel: 'sms',
      to: customer.phone,
      body: "No problem, you won't hear from us again.",
    });
  });

  it('a landline does not authorize free-text SMS', async () => {
    const phone = landline();
    const partyId = await typedParty([{ kind: 'phone_e164', value: phone }]);
    expectRefused(await send(await reply(partyId)), 'window_shut');
    expect(wires(phone)).toEqual([]);
  });

  it('a recipient with prior inbound SMS who is not on WhatsApp gets the same words by SMS', async () => {
    for (const code of [63003, 63005, 63013, 63024]) {
      const customer = await whatsappCustomer();
      await receiveSms(customer.phone);
      providers.messaging.failNext('whatsapp', customer.phone, code);
      const result = await send(
        await reply(customer.partyId, { body: inboundHoldingBody(seeded.first.businessPhone) }),
      );
      expect(result, String(code)).toMatchObject({
        outcome: 'sent',
        channel: 'sms',
        fellBack: true,
        whatsappFailure: 'not_on_whatsapp',
      });
      if (result.outcome !== 'sent') continue;
      expect(result.attempts.map((a) => [a.channel, a.ok, a.code ?? null])).toEqual([
        ['whatsapp', false, code],
        ['sms', true, null],
      ]);
      expect(providers.messaging.sent.at(-1)).toMatchObject({
        channel: 'sms',
        to: customer.phone,
        body: inboundHoldingBody(seeded.first.businessPhone),
      });
      const [turn] = await t.admin(`select channel, status, delivery_id from turns where id = $1`, [
        result.turnId,
      ]);
      expect(turn).toEqual({ channel: 'sms', status: 'sent', delivery_id: result.deliveryId });
      const sent = (await eventsOf(result.turnId)).find((e) => e.type === 'turn.sent');
      expect(sent?.payload).toEqual({
        channel: 'sms',
        fellBackFrom: 'whatsapp',
        whatsappFailure: 'not_on_whatsapp',
        providerCodes: [code],
      });
    }
  });

  it('our own misconfigured sender is never retried as SMS, and the record says it was ours', async () => {
    for (const code of [63007, 63015, 21910]) {
      const customer = await whatsappCustomer();
      providers.messaging.failNext('whatsapp', customer.phone, code);
      expect(await send(await reply(customer.partyId)), String(code)).toMatchObject({
        outcome: 'failed',
        whatsappFailure: 'sender_misconfigured',
      });
      expect(wires(customer.phone)).toEqual([]);
    }
  });

  it('a window the provider says is shut, and a failure it does not explain, are never retried as SMS', async () => {
    for (const [code, whatsappFailure] of [
      [63016, 'window_shut'],
      [20429, 'provider_error'],
      [null, 'provider_error'],
    ] as const) {
      const customer = await whatsappCustomer();
      providers.messaging.failNext('whatsapp', customer.phone, code);
      const result = await send(await reply(customer.partyId));
      expect(result, String(code)).toMatchObject({ outcome: 'failed', whatsappFailure });
      expect(wires(customer.phone)).toEqual([]);
      if (result.outcome !== 'failed') continue;
      const [turn] = await t.admin(`select channel, status, delivery_id from turns where id = $1`, [
        result.turnId,
      ]);
      expect(turn).toEqual({ channel: 'whatsapp', status: 'failed', delivery_id: null });
      expect((await eventsOf(result.turnId)).map((e) => e.type)).toEqual([
        'turn.recorded',
        'turn.send_failed',
      ]);
    }
  });

  it('when neither channel carries it the turn is failed, with both attempts on the record', async () => {
    const customer = await whatsappCustomer();
    providers.messaging.failNext('whatsapp', customer.phone, 63003);
    await receiveSms(customer.phone);
    providers.messaging.failNext('sms', customer.phone, 30006);
    const result = await send(
      await reply(customer.partyId, { body: inboundHoldingBody(seeded.first.businessPhone) }),
    );
    expect(result).toMatchObject({ outcome: 'failed', whatsappFailure: 'not_on_whatsapp' });
    if (result.outcome !== 'failed') return;
    const failed = (await eventsOf(result.turnId)).find((e) => e.type === 'turn.send_failed');
    expect(failed?.payload).toEqual({
      channel: 'sms',
      whatsappFailure: 'not_on_whatsapp',
      providerCodes: [63003, 30006],
    });
  });

  it('reads the line type before any SMS: a number the lookup does not read as a mobile gets no SMS, sent first or as the fallback (PRD requirement 4)', async () => {
    for (const line of ['landline', 'voip', 'unknown'] as const) {
      const customer = await whatsappCustomer();
      await receiveSms(customer.phone);
      providers.messaging.lineTypes.set(customer.phone, line);
      providers.messaging.failNext('whatsapp', customer.phone, 63003);
      const result = await send(
        await reply(customer.partyId, { body: inboundHoldingBody(seeded.first.businessPhone) }),
      );
      expect(result, line).toMatchObject({ outcome: 'failed', whatsappFailure: 'not_on_whatsapp' });
      expect(wires(customer.phone), line).toEqual([]);
      expect(providers.messaging.lookedUp).toContain(customer.phone);
      if (result.outcome !== 'failed') continue;
      expect(result.attempts.at(-1)).toMatchObject({ channel: 'sms', ok: false, notMobile: line });
      const unsent = await t.admin<{ refusal: string }>(
        `select context->>'refusal' as refusal from exceptions where kind = 'message_unsent' and conversation_id = (select conversation_id from turns where id = $1)`,
        [result.turnId],
      );
      expect(unsent.map((row) => row.refusal)).toContain('sms_not_mobile');
    }

    // Sent as SMS from the start: the same read comes first.
    const landlineCustomer = await whatsappCustomer();
    await receiveSms(landlineCustomer.phone);
    providers.messaging.lineTypes.set(landlineCustomer.phone, 'landline');
    const direct = await send(
      await reply(landlineCustomer.partyId, {
        sender: 'system.call_bridge',
        approver: systemActor('call_bridge'),
        channel: 'sms',
        body: DEFAULT_MISSED_CALL_TEXT,
      }),
    );
    expect(direct).toMatchObject({ outcome: 'failed' });
    expect(wires(landlineCustomer.phone)).toEqual([]);
  });

  it('a failed lookup stays unknown and cannot authorize fallback SMS', async () => {
    const customer = await whatsappCustomer();
    await receiveSms(customer.phone);
    providers.messaging.lineTypes.set(customer.phone, 'error');
    providers.messaging.failNext('whatsapp', customer.phone, 63003);
    const result = await send(
      await reply(customer.partyId, { body: inboundHoldingBody(seeded.first.businessPhone) }),
    );
    expect(result).toMatchObject({ outcome: 'failed' });
    expect(wires(customer.phone)).toEqual([]);
  });

  it('an email goes from the business mailbox, and a person with only an email is emailed', async () => {
    const email = `pat.${serial++}@example.invalid`;
    const partyId = await typedParty([{ kind: 'email', value: email }]);
    const result = await send(await reply(partyId, { subject: 'Your enquiry' }));
    expect(result).toMatchObject({ outcome: 'sent', channel: 'email' });
    expect(providers.email.sent.at(-1)).toMatchObject({
      from: `Handy Services <${seeded.first.businessEmail}>`,
      to: email,
      subject: 'Your enquiry',
    });
    const [turn] = await t.admin(`select channel, subject, status from turns where id = $1`, [
      (result as { turnId: string }).turnId,
    ]);
    expect(turn).toEqual({ channel: 'email', subject: 'Your enquiry', status: 'sent' });
  });

  it('refuses when there is no address to send to, no words, or no business address to send from', async () => {
    const nobody = await typedParty([]);
    expectRefused(await send(await reply(nobody)), 'no_address');
    const emailOnly = await typedParty([{ kind: 'email', value: `only.${serial++}@example.invalid` }]);
    expectRefused(await send(await reply(emailOnly, { channel: 'sms' })), 'no_address');
    const customer = await whatsappCustomer();
    expectRefused(await send(await reply(customer.partyId, { body: '   ' })), 'empty');

    const there = await whatsappCustomer(seeded.second);
    const person = partyActor(seeded.second.parties.operator);
    await withBusiness(t.db, seeded.second, (scope) =>
      retireSenderIdentity(scope, { channel: 'whatsapp', by: TEST }),
    );
    expectRefused(
      await send(await reply(there.partyId, { approver: person }), seeded.second),
      'no_sender_identity',
    );
    expect(wires(there.phone)).toEqual([]);
  });

  it('joins WhatsApp bursts into one SMS', () => {
    expect(smsBody('One\n---\nTwo\n  ---  \nThree')).toBe('One\n\nTwo\n\nThree');
    expect(smsBody('Just one')).toBe('Just one');
  });
});

describe('what the provider reports afterwards', () => {
  const report = (deliveryId: string, status: 'delivered' | 'failed', code?: number) =>
    deliveryReported(t.db, seeded.first, { deliveryId, status, code }, { providers, now: () => NOW });
  const sentTo = async (smsProven = false) => {
    const customer = await whatsappCustomer();
    if (smsProven) await receiveSms(customer.phone);
    const result = await send(
      await reply(customer.partyId, { body: inboundHoldingBody(seeded.first.businessPhone) }),
    );
    if (result.outcome !== 'sent') throw new Error('the send did not go');
    return { ...customer, turnId: result.turnId, deliveryId: result.deliveryId! };
  };

  it('a delivery is recorded once', async () => {
    const sent = await sentTo();
    expect(await report(sent.deliveryId, 'delivered')).toEqual({ outcome: 'delivered', turnId: sent.turnId });
    expect(await report(sent.deliveryId, 'delivered')).toEqual({ outcome: 'unchanged', turnId: sent.turnId });
    expect((await eventsOf(sent.turnId)).map((e) => e.type)).toEqual([
      'turn.recorded',
      'turn.sent',
      'turn.delivered',
    ]);
  });

  it('a WhatsApp that fails after it was accepted, because they are not on WhatsApp, goes again as SMS: once', async () => {
    const sent = await sentTo(true);
    const outcome = await report(sent.deliveryId, 'failed', 63024);
    expect(outcome).toMatchObject({
      outcome: 'fell_back',
      turnId: sent.turnId,
      whatsappFailure: 'not_on_whatsapp',
    });
    expect(wires(sent.phone)).toEqual(['whatsapp', 'sms']);
    // The retained original receipt makes a repeated failure an unchanged historical report.
    expect(await report(sent.deliveryId, 'failed', 63024)).toMatchObject({
      outcome: 'unchanged',
      turnId: sent.turnId,
    });
    expect(wires(sent.phone)).toEqual(['whatsapp', 'sms']);
    const [turn] = await t.admin(`select channel, status from turns where id = $1`, [sent.turnId]);
    expect(turn).toEqual({ channel: 'sms', status: 'sent' });
    expect((await eventsOf(sent.turnId)).map((e) => e.type)).toEqual([
      'turn.recorded',
      'turn.sent',
      'turn.send_failed',
      'turn.sent',
    ]);
  });

  it('the later SMS that would replace it reads the line type first: a landline gets nothing', async () => {
    const sent = await sentTo(true);
    providers.messaging.lineTypes.set(sent.phone, 'landline');
    const outcome = await report(sent.deliveryId, 'failed', 63024);
    expect(outcome).toMatchObject({ outcome: 'failed', turnId: sent.turnId });
    expect(wires(sent.phone)).toEqual(['whatsapp']);
    const [turn] = await t.admin(`select status from turns where id = $1`, [sent.turnId]);
    expect(turn).toEqual({ status: 'failed' });
  });

  it('any other failure is recorded and nothing more is sent', async () => {
    for (const [code, whatsappFailure] of [
      [63016, 'window_shut'],
      [63007, 'sender_misconfigured'],
    ] as const) {
      const sent = await sentTo();
      expect(await report(sent.deliveryId, 'failed', code)).toEqual({
        outcome: 'failed',
        turnId: sent.turnId,
        whatsappFailure,
        idempotencyKey: expect.any(String),
      });
      expect(wires(sent.phone)).toEqual(['whatsapp']);
      const [turn] = await t.admin(`select channel, status from turns where id = $1`, [sent.turnId]);
      expect(turn).toEqual({ channel: 'whatsapp', status: 'failed' });
    }
  });

  it('an opt-out recorded since the send bars the SMS that would have replaced it', async () => {
    const sent = await sentTo(true);
    await withBusiness(t.db, seeded.first, (s) =>
      recordOptOut(s, {
        partyId: sent.partyId,
        identifierId: sent.identifierId,
        scope: 'all',
        by: partyActor(sent.partyId),
      }),
    );
    expect(await report(sent.deliveryId, 'failed', 63003)).toMatchObject({ outcome: 'failed' });
    expect(wires(sent.phone)).toEqual(['whatsapp']);
  });

  it('a person taking the customer over, or the sender switched off, since the send bars the SMS that would have replaced it', async () => {
    const automatedSent = async () => {
      const customer = await whatsappCustomer();
      const result = await send(
        await reply(customer.partyId, {
          sender: 'system.lead_followup',
          approver: systemActor('lead_followup'),
        }),
      );
      if (result.outcome !== 'sent') throw new Error('the send did not go');
      return { ...customer, deliveryId: result.deliveryId! };
    };

    const takenOver = await automatedSent();
    await withBusiness(t.db, seeded.first, async (scope) =>
      setConversationControl(scope, {
        conversationId: (await conversationOf(scope, takenOver.partyId))!.conversationId,
        control: 'human',
        by: operator,
      }),
    );
    expect(await report(takenOver.deliveryId, 'failed', 63024)).toMatchObject({ outcome: 'failed' });
    expect(wires(takenOver.phone)).toEqual(['whatsapp']);

    const switchedOff = await automatedSent();
    await off('system.lead_followup');
    expect(await report(switchedOff.deliveryId, 'failed', 63024)).toMatchObject({ outcome: 'failed' });
    expect(wires(switchedOff.phone)).toEqual(['whatsapp']);
  });

  it('an undelivered customer or handyman message reaches Ben; customer guard refusals do not', async () => {
    const customer = await whatsappCustomer();
    const jobId = seeded.first.jobId;
    providers.messaging.failNext('whatsapp', customer.phone, 63007);
    const failed = await send(await reply(customer.partyId, { jobId }));
    expect(failed.outcome).toBe('failed');
    if (failed.outcome !== 'failed') return;
    const cardFor = (turnId: string) =>
      t.admin<{ refusal: string }>(
        `select context->>'refusal' as refusal from exceptions where public_key = $1`,
        [`message_unsent:${turnId}`],
      );
    expect(await cardFor(failed.turnId)).toEqual([{ refusal: 'sender_misconfigured' }]);

    expect((await send(await reply(customer.partyId, { jobId, body: '   ' }))).outcome).toBe('refused');
    expect(await cardFor(failed.turnId)).toHaveLength(1);

    // A failed handyman notice also reaches Ben, explicitly identified as his notice.
    const notice = await send(
      await reply(customer.partyId, {
        jobId,
        sender: 'system.handyman_notice',
        approver: systemActor('handyman_notice'),
      }),
    );
    expect(notice.outcome).toBe('failed');
    if (notice.outcome !== 'failed') return;
    expect(await cardFor(notice.turnId)).toEqual([{ refusal: 'handyman_notice_sender_misconfigured' }]);

    const next = await whatsappCustomer();
    await receiveSms(next.phone);
    const sent = await send(
      await reply(next.partyId, { jobId, body: inboundHoldingBody(seeded.first.businessPhone) }),
    );
    if (sent.outcome !== 'sent' || !sent.deliveryId) throw new Error(`the send did not go: ${sent.outcome}`);
    expect(await report(sent.deliveryId, 'failed', 63024)).toMatchObject({ outcome: 'fell_back' });
    expect(await cardFor(sent.turnId)).toEqual([]);

    // Someone else: WhatsApp is not asked the number it refused above.
    const other = await whatsappCustomer();
    const stayed = await send(await reply(other.partyId, { jobId }));
    if (stayed.outcome !== 'sent' || !stayed.deliveryId)
      throw new Error(`the send did not go: ${stayed.outcome}`);
    expect(await report(stayed.deliveryId, 'failed', 63016)).toMatchObject({ outcome: 'failed' });
    expect(await cardFor(stayed.turnId)).toEqual([{ refusal: 'window_shut' }]);
  });

  it('a message the provider did not take on an enquiry with no job yet reaches Ben, on its conversation', async () => {
    const customer = await whatsappCustomer();
    providers.messaging.failNext('whatsapp', customer.phone, 63007);
    const failed = await send(await reply(customer.partyId));
    expect(failed.outcome).toBe('failed');
    if (failed.outcome !== 'failed') return;
    const cards = await t.admin<{ job_id: string | null; party_id: string; refusal: string }>(
      `select e.job_id, c.party_id, e.context->>'refusal' as refusal from exceptions e
       join conversations c on c.business_id = e.business_id and c.id = e.conversation_id
       where e.public_key = $1`,
      [`message_unsent:${failed.turnId}`],
    );
    expect(cards).toEqual([{ job_id: null, party_id: customer.partyId, refusal: 'sender_misconfigured' }]);
  });

  it('a report about a message that is not ours, or another business’s, changes nothing', async () => {
    const sent = await sentTo();
    expect(await report('SMnotours', 'failed', 63003)).toEqual({ outcome: 'unknown' });
    const elsewhere = await deliveryReported(
      t.db,
      seeded.second,
      { deliveryId: sent.deliveryId, status: 'failed', code: 63003 },
      { providers },
    );
    expect(elsewhere).toEqual({ outcome: 'unknown' });
    expect(wires(sent.phone)).toEqual(['whatsapp']);
  });
});

it.each(
  (['system.notification', 'system.quote'] as const).flatMap((sender) =>
    (['sms', 'whatsapp'] as const).map((channel) => ({ sender, channel })),
  ),
)(
  'blocks $sender $channel delivery when takeover commits during the SMS lookup',
  async ({ sender, channel }) => {
    const customer = await whatsappCustomer();
    await receiveSms(customer.phone);
    const fake = createFakeProviders();
    if (channel === 'sms' && sender !== 'system.notification') {
      fake.messaging.failNext('whatsapp', customer.phone, 63003);
      fake.messaging.lineTypes.set(customer.phone, 'landline');
      const rejected = await sendMessage(
        t.db,
        seeded.first,
        await reply(customer.partyId, {
          sender,
          channel: 'whatsapp',
          body: inboundHoldingBody(seeded.first.businessPhone),
          runId: 'lookup-evidence',
          approver: systemActor('quote'),
        }),
        { providers: fake, now: () => NOW },
      );
      expect(rejected).toMatchObject({ outcome: 'failed', whatsappFailure: 'not_on_whatsapp' });
      fake.messaging.lineTypes.delete(customer.phone);
    }
    if (channel === 'whatsapp') fake.messaging.failNext('whatsapp', customer.phone, 63003);
    const original = fake.messaging.lineType;
    let lookedUp = false;
    fake.messaging.lineType = async (phone) => {
      await withBusiness(t.db, seeded.first, async (scope) => {
        const conversation = await conversationOf(scope, customer.partyId);
        await takeThread(scope, {
          conversationId: conversation!.conversationId,
          by: operator,
          idempotencyKey: randomUUID(),
        });
      });
      lookedUp = true;
      return original(phone);
    };
    const result = await sendMessage(
      t.db,
      seeded.first,
      await reply(customer.partyId, {
        sender,
        channel,
        body: inboundHoldingBody(seeded.first.businessPhone),
        runId: 'lookup-race',
        approver: systemActor(sender === 'system.quote' ? 'quote' : 'notification'),
      }),
      { providers: fake, now: () => NOW },
    );
    expect(lookedUp).toBe(true);
    expect(result.outcome).toBe('failed');
    expect(fake.messaging.sent).toEqual([]);
  },
);

it('records implicit human-reply takeover in the shared hold and allows release', async () => {
  const customer = await whatsappCustomer();
  const conversationId = await withBusiness(t.db, seeded.first, async (scope) => {
    const conversation = await conversationOf(scope, customer.partyId);
    await setConversationControl(scope, {
      conversationId: conversation!.conversationId,
      control: 'handyman',
      by: operator,
    });
    return conversation!.conversationId;
  });
  expect((await send(await reply(customer.partyId))).outcome).toBe('sent');
  expect(
    await withBusiness(t.db, seeded.first, (scope) => threadHolds.state(scope, conversationId)),
  ).toMatchObject({ held: true, by: operator, control: 'human' });
  expect((await eventsOf(conversationId)).filter((event) => event.type === 'human.took_thread')).toHaveLength(
    1,
  );
  expect(
    await withBusiness(t.db, seeded.first, (scope) =>
      releaseThread(scope, { conversationId, by: operator, idempotencyKey: randomUUID() }),
    ),
  ).toMatchObject({ changed: true });
  expect(
    await withBusiness(t.db, seeded.first, (scope) => threadHolds.state(scope, conversationId)),
  ).toMatchObject({ held: false, control: 'desk' });
});

it('keeps the agent transfer lock through SMS fallback IO while takeover is queued', async () => {
  const customer = await whatsappCustomer();
  await receiveSms(customer.phone);
  await setTestSetting(t.db, seeded.first, senderSwitchKey('agent.desk'), true, NOW);
  const conversation = await withBusiness(t.db, seeded.first, (scope) =>
    conversationOf(scope, customer.partyId),
  );
  const fake = createFakeProviders();
  fake.messaging.failNext('whatsapp', customer.phone, 63003);
  const order: string[] = [];
  let takeover: Promise<unknown> | undefined;
  const sendSms = fake.messaging.sendSms;
  fake.messaging.sendSms = async (input) => {
    takeover = withBusiness(t.db, seeded.first, (scope) =>
      takeThread(scope, {
        conversationId: conversation!.conversationId,
        by: operator,
        idempotencyKey: randomUUID(),
      }),
    ).then(() => {
      order.push('takeover');
    });
    order.push('provider');
    return sendSms(input);
  };
  const result = await sendMessage(
    t.db,
    seeded.first,
    await reply(customer.partyId, {
      sender: 'agent.desk',
      approver: agentActor('desk'),
      channel: 'whatsapp',
      body: inboundHoldingBody(seeded.first.businessPhone),
      runId: 'agent-transfer-io',
    }),
    { providers: fake, now: () => NOW },
  );
  expect(takeover).toBeDefined();
  await takeover;
  expect(result.outcome).toBe('sent');
  expect(fake.messaging.sent.map((message) => message.channel)).toEqual(['sms']);
  expect(order).toEqual(['provider', 'takeover']);
});
