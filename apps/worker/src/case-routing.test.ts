/**
 * The case router at the worker's intake (WP1), wired as the production worker wires it: the
 * pre-filter, SMS and email as non-conversational channels, the decision recorded with its
 * confidence, and an escalation that gets an acknowledgement alone with Ben's card behind it.
 *
 * The embedded test Postgres with its two seeded businesses, the fake providers and scripted models:
 * no key is read and nothing is spent. Everyone here is invented, on Ofcom's drama numbers and
 * `.invalid` addresses.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import { KNOWN_SUPPLIERS_SETTING, receiveEmail, receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { ROUTER_LOW_CONFIDENCE_SETTING, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, openCaseFileOf } from '@handy-os/desk';
import { workDeskQueue, type DeskWorkerDeps } from './desk-worker';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
});
afterAll(() => t.close());

const clock = new Date('2026-10-06T12:00:00Z').getTime();
const now = () => new Date(clock);
let serial = 700;
const mobile = () => `+447700900${serial++}`;

const reading = (over: Record<string, unknown> = {}) => ({
  intent: 'new_enquiry',
  case_id: null,
  urgency: 'none',
  confidence: 0.9,
  entities: { job: null, location: null, when: null },
  ...over,
});

/** Scripted models: the case router's reading by its prompt, the lane router's otherwise. */
const models = (caseReading: () => unknown = () => reading()) =>
  new FakeModelClient({
    router: (call) => (call.system === CASE_ROUTER_SYSTEM ? caseReading() : routerReading()),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'kitchen cupboard hinge' }],
        answeredSubjects: ['job'],
      }),
    composer: () => composerWrites("Thanks, I can help with that. What's the postcode for the job?"),
  });

const worker = (client: FakeModelClient): DeskWorkerDeps => ({
  providers,
  now,
  quietMs: 0,
  desk: { client },
  caseRouter: true,
  holdingReply: true,
});

async function writesIn(from: string, body: string, channel: 'whatsapp' | 'sms' = 'whatsapp') {
  const prefix = channel === 'whatsapp' ? 'whatsapp:' : '';
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel,
      from: `${prefix}${from}`,
      to: `${prefix}${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

async function setting(key: string, value: unknown) {
  await withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.settings).values({
      id,
      businessId: scope.businessId,
      key,
      kind: 'value',
      value,
      changedBy: systemActor('test'),
    });
    await appendEvent(scope, {
      type: 'setting.changed',
      subjectId: id,
      actor: systemActor('test'),
      payload: { key },
      idempotencyKey: `test:${id}`,
    });
  });
}

const sentTo = (to: string) => providers.messaging.sent.filter((m) => m.to === to);
const decisionsOn = (caseFileId: string) =>
  t.admin<{
    payload: { agent: string; action: string; arguments: Record<string, unknown>; rationale: string };
  }>(`select payload from events where subject_id = $1 and type = 'agent.decided' order by seq`, [
    caseFileId,
  ]);

describe('the pre-filter at the intake', () => {
  it('a system SMS reaches no model, no desk and no reply', async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, 'Your verification code is 482913. Do not share it.', 'sms');
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns).toEqual([
      { turnId: arrived.turnId, outcome: { outcome: 'skipped', reason: 'prefiltered' } },
    ]);
    expect(client.calls).toEqual([]);
    expect(sentTo(phone)).toEqual([]);
    expect(await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId))).toBeNull();
  });

  it('a number on the known-suppliers list reaches nothing, whatever it says', async () => {
    const phone = mobile();
    await setting(KNOWN_SUPPLIERS_SETTING, [phone]);
    const client = models();
    const arrived = await writesIn(phone, 'Morning, new autumn catalogue is out, want one dropping off?');
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns).toEqual([
      { turnId: arrived.turnId, outcome: { outcome: 'skipped', reason: 'prefiltered' } },
    ]);
    expect(client.calls).toEqual([]);
    expect(sentTo(phone)).toEqual([]);
  });
});

describe('SMS and email are not conversational', () => {
  it('an SMS gets the one holding reply pointing to WhatsApp, lands on Ben’s queue, and a second gets nothing more', async () => {
    const phone = mobile();
    const client = models();
    const first = await writesIn(phone, 'Hi, can you fix a cupboard hinge?', 'sms');
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns).toEqual([
      { turnId: first.turnId, outcome: { outcome: 'skipped', reason: 'not_conversational' } },
    ]);
    expect(client.calls).toEqual([]);
    const [reply, ...more] = sentTo(phone);
    expect(more).toEqual([]);
    expect(reply).toMatchObject({ channel: 'sms' });
    expect(reply!.body).toBe(
      `Thanks, we handle enquiries on WhatsApp at ${business.businessPhone}; a member of the team will be in touch`,
    );
    const open = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    const card = open.find((item) => item.conversationId === first.conversationId);
    expect(card).toMatchObject({ kind: 'held', reason: 'inbound_sms_email' });

    await writesIn(phone, 'Are you there?', 'sms');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone)).toHaveLength(1);
    const still = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(still.filter((item) => item.conversationId === first.conversationId)).toHaveLength(1);
  });

  it('an email gets the holding reply on its thread and lands on Ben’s queue', async () => {
    const address = `lead-${randomUUID().slice(0, 8)}@example.invalid`;
    const emailId = `em_${randomUUID()}`;
    providers.email.inbox.set(emailId, {
      id: emailId,
      from: `Test Lead <${address}>`,
      to: [business.businessEmail],
      subject: 'Cupboard hinge',
      text: 'Hello, can you fix a cupboard hinge?',
      html: null,
      headers: {},
      messageId: `<${emailId}@mail.example.invalid>`,
      attachments: [],
    });
    const arrived = await receiveEmail(t.db, business, { emailId }, { email: providers.email, now });
    if (arrived.outcome !== 'recorded') throw new Error(`the email was ${arrived.outcome}`);
    const client = models();
    await workDeskQueue(t.db, business, worker(client));
    expect(client.calls).toEqual([]);
    const sent = providers.email.sent.filter((m) => m.to === address);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toMatch(/we handle enquiries on WhatsApp at/);
    expect(sent[0]!.inReplyTo).toBe(`<${emailId}@mail.example.invalid>`);
    const open = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(open.some((item) => item.conversationId === arrived.conversationId)).toBe(true);
  });
});

describe('routing a message to a case', () => {
  it("records where the message belongs, with its confidence, before the desk answers; ids and words of the business's only", async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, 'The hinge on my kitchen cupboard has snapped, can you fix it?');
    await workDeskQueue(t.db, business, worker(client));
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    const [decision, ...more] = await decisionsOn(stored.file.id);
    expect(more).toEqual([]);
    expect(decision!.payload).toMatchObject({
      agent: 'router',
      action: 'route.new_enquiry',
      arguments: {
        intent: 'new_enquiry',
        urgency: 'none',
        confidence: 0.9,
        attachment: 'new',
        toHuman: false,
        escalated: false,
      },
    });
    expect(decision!.payload.rationale).not.toMatch(/hinge|cupboard/);
    // The case router read first, the lane router after it.
    expect(
      client.calls.filter((c) => c.role === 'router').map((c) => c.system === CASE_ROUTER_SYSTEM),
    ).toEqual([true, false]);
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
  });

  it("an escalated message gets the acknowledgement alone, and Ben's card, before any other reply", async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, "I'm locked out, the front door latch has jammed and I'm outside");
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).map((m) => m.body)).toEqual([
      "Thanks, I've got your message and I'm looking at it now.",
    ]);
    expect(client.calls.some((c) => c.role === 'composer')).toBe(false);
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    expect(stored.file.held.map((item) => item.reason)).toEqual(['router_escalation: urgent']);
    const [decision] = await decisionsOn(stored.file.id);
    expect(decision!.payload.arguments).toMatchObject({
      urgency: 'urgent',
      escalated: true,
      escalations: 'urgent',
    });
  });

  it("a reading below the business's confidence floor goes to Ben; the floor is the business's setting", async () => {
    const client = models(() => reading({ confidence: 0.75 }));
    const unsure = await writesIn(mobile(), 'need a man for a thing');
    await workDeskQueue(t.db, business, worker(client));
    const held = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, unsure.partyId)))!;
    expect(held.file.held.map((item) => item.reason)).toEqual([]);
    await setting(ROUTER_LOW_CONFIDENCE_SETTING, 0.8);
    const below = await writesIn(mobile(), 'need a man for a thing');
    await workDeskQueue(t.db, business, worker(client));
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, below.partyId)))!;
    expect(stored.file.held.map((item) => item.reason)).toEqual(['router_escalation: low_confidence']);
  });

  it('a failed reading is no confidence: the message goes to Ben with the acknowledgement alone', async () => {
    const client = models(() => ({ error: 'overloaded' }));
    const phone = mobile();
    const arrived = await writesIn(phone, 'Can you fix a gate?');
    await workDeskQueue(t.db, business, worker(client));
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    expect(stored.file.held.map((item) => item.reason)).toEqual(['router_escalation: low_confidence']);
    expect(sentTo(phone).map((m) => m.body)).toEqual([
      "Thanks, I've got your message and I'm looking at it now.",
    ]);
  });
});
