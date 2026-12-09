import { customerInputSequence } from '@handy-os/comms';
/**
 * The case router at the worker's intake (WP1), wired as the production worker wires it: the
 * pre-filter, SMS and email answered as WhatsApp is (the founder's decision of 18 Nov 2026), the decision recorded with its
 * confidence, and an escalation that gets an acknowledgement alone with Ben's card behind it.
 *
 * The embedded test Postgres with its two seeded businesses, the fake providers and scripted models:
 * no key is read and nothing is spent. Everyone here is invented, on Ofcom's drama numbers and
 * `.invalid` addresses.
 */
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM, emergencyIn } from '@handy-os/agents';
import {
  FakeModelClient,
  callRepliesRead,
  composerWrites,
  routerReading,
  scopingReading,
} from '@handy-os/agents/testing';
import {
  KNOWN_SUPPLIERS_SETTING,
  receiveEmail,
  receiveForm,
  receiveMessage,
  unresolvedJobHolds,
  sendMessage,
} from '@handy-os/comms';
import { createFakeProviders, createFakeVoiceProvider, type FakeProviders } from '@handy-os/comms/testing';
import { ROUTER_LOW_CONFIDENCE_SETTING, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  listOpenExceptions,
  openCaseFileOf,
  raiseEscalation,
  openCaseFilesOf,
  readDecisionLog,
  recordAgentDecision,
  recordJobCustomerTimeframe,
  recordFact,
  loadCaseFile,
  saveCaseFile,
  DEFAULT_FIXED_LINES,
  SAFETY_LINES,
  ringUsLineText,
  CALL_IN_CHAT_LINE,
} from '@handy-os/desk';
import { addHome, addIdentifier, addLandlord, partyForTypedPhone } from '@handy-os/identity';
import { setHomePlace } from '@handy-os/orchestration';
import { handleInboundTurn, type RouterReplyKind } from './desk-intake';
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

let clock = new Date('2026-10-06T12:00:00Z').getTime();
const now = () => new Date(clock);
/**
 * A week on, at the same weekday and hour: the cases before it are quiet. More work while a case is
 * still being scoped joins it (jobs are not split by trade), so a second case is opened after a gap.
 */
const aWeekLater = () => void (clock += 7 * 24 * 60 * 60 * 1000);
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

/** How the model reads a customer's words about a call (`readCallReply`). */
const CALL_REPLIES = {
  'Water is pouring through the ceiling. Can you ring me tomorrow afternoon?': {
    answer: 'at_time' as const,
    time: 'tomorrow afternoon',
  },
};

/** Scripted models: the case router's reading by its prompt, the call reply's by its words, the lane router's otherwise. */
const models = (
  caseReading: (user: string) => unknown = () => reading(),
  compose = () => composerWrites("Thanks, I can help with that. What's the postcode for the job?"),
) =>
  new FakeModelClient({
    router: callRepliesRead(CALL_REPLIES, (call) =>
      call.system === CASE_ROUTER_SYSTEM ? caseReading(call.user) : routerReading(),
    ),
    specialist: () =>
      scopingReading({
        facts: [{ key: 'job_type', value: 'kitchen cupboard hinge' }],
        answeredSubjects: ['job'],
      }),
    composer: compose,
  });

const worker = (client: FakeModelClient): DeskWorkerDeps => ({
  providers,
  now,
  quietMs: 0,
  desk: { client },
  caseRouter: true,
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
    await writeSetting(scope, { key, value, by: systemActor('test') });
  });
}

const sentTo = (to: string) => providers.messaging.sent.filter((m) => m.to === to);
/** The words of several WhatsApp messages read as one reply. */
const words = (sent: { body: string }[]) =>
  sent
    .map((m) => m.body)
    .join(' ')
    .replace(/\s+/g, ' ');
/** A fixed line's bubbles: each paragraph goes as its own WhatsApp. */
const bubblesOf = (line: string) => line.split(/\n\s*\n/);
/** Every model call but the intake's opt-out and channel-preference reading, which reads every inbound turn. */
const routedCalls = (client: FakeModelClient) =>
  client.calls.filter((c) => c.system !== COMMUNICATION_SYSTEM);
const decisionsOn = async (caseFileId: string) =>
  (await withBusiness(t.db, business, (scope) => readDecisionLog(scope, caseFileId)))
    .filter((entry) => entry.agent === 'router' && entry.action !== 'communication.classified')
    .map((entry) => ({ payload: { agent: entry.agent, action: entry.action, arguments: entry.args } }));

const routingOf = (turnId: string) =>
  t.admin<{ payload: { arguments: Record<string, unknown> }; rationale: string }>(
    `select e.payload, r.rationale from events e join decision_rationales r on r.business_id = e.business_id and r.id = (e.payload->>'decisionId')::uuid
   where e.subject_id = $1 and e.type = 'router.decided' and e.payload->>'action' <> 'communication.classified'`,
    [turnId],
  );

describe('the pre-filter at the intake', () => {
  it('a system SMS reaches no model, no desk and no reply', async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, 'Your verification code is 482913. Do not share it.', 'sms');
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns).toEqual([
      { turnId: arrived.turnId, outcome: { outcome: 'skipped', reason: 'prefiltered' } },
    ]);
    expect(routedCalls(client)).toEqual([]);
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
    expect(routedCalls(client)).toEqual([]);
    expect(sentTo(phone)).toEqual([]);
  });
});

// The fix asked for on 30 Nov 2026: a first message that is only a photo is answered, though the
// router's model reads it as not from a customer.
it('answers a first message that is only a photo, though the model reads it as a supplier’s', async () => {
  const phone = mobile();
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: '',
      media: [{ contentType: 'image/jpeg', ref: 'scripted/first-photo.jpg' }],
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
  await workDeskQueue(
    t.db,
    business,
    worker(models(() => reading({ intent: 'supplier_or_spam', confidence: 0.95 }))),
  );
  expect(sentTo(phone).length).toBeGreaterThan(0);
  expect(
    await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)),
  ).not.toBeNull();
});

// Mateo, 4 Dec 2026: a letting agent's repairs contact was read as spam and left unanswered. The
// standing direction is to answer through AI quoting, not to hand them to Ben.
it('answers a stranger asking for repairs, though the model reads it as spam, with no card for Ben', async () => {
  const phone = mobile();
  const arrived = await writesIn(
    phone,
    'Hi, I run repairs for a lettings agent. Can you fix a leaking tap at one of our flats?',
  );
  await workDeskQueue(
    t.db,
    business,
    worker(models(() => reading({ intent: 'supplier_or_spam', confidence: 0.95 }))),
  );
  expect(sentTo(phone).length).toBeGreaterThan(0);
  expect(
    await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)),
  ).not.toBeNull();
  expect(await cardsOn(arrived.conversationId)).toEqual([]);
});

/** Ben's cards on a conversation, but for the call card a new lead gets (the founder's call decision of 18 Nov 2026 removes it). */
const cardsOn = async (conversationId: string) =>
  (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope)))
    .filter((e) => e.conversationId === conversationId && e.reason !== 'call_task')
    .map((e) => ({ kind: e.kind, reason: e.reason }));

// The founder's decision of 18 Nov 2026: a customer's SMS or email is answered by the desk, or by
// the handyman on a live job, not held for Ben.
describe('SMS and email are answered by the desk', () => {
  it('an SMS is routed and answered by SMS in the desk’s own words, with no card for Ben', async () => {
    const phone = mobile();
    const client = models();
    const first = await writesIn(phone, 'Hi, can you fix a cupboard hinge?', 'sms');
    const pass = await workDeskQueue(t.db, business, worker(client));
    expect(pass.turns).toEqual([
      { turnId: first.turnId, outcome: expect.objectContaining({ outcome: 'handled' }) },
    ]);
    expect(await routingOf(first.turnId)).toHaveLength(1);
    const [reply, ...more] = sentTo(phone);
    expect(more).toEqual([]);
    expect(reply).toMatchObject({ channel: 'sms', body: expect.stringMatching(/postcode/) });
    expect(reply!.body).not.toMatch(/WhatsApp/);
    expect(await cardsOn(first.conversationId)).toEqual([]);

    // The next SMS is answered too, on SMS.
    await writesIn(phone, 'NG9 2AB', 'sms');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone)).toHaveLength(2);
    expect(sentTo(phone).at(-1)).toMatchObject({ channel: 'sms' });
    expect(await cardsOn(first.conversationId)).toEqual([]);
  });

  // The sweep, 26 Oct 2026 (s026, s057): two messages at once are one burst, answered once.
  it('an SMS sent as two messages at once gets one reply', async () => {
    const phone = mobile();
    const client = models();
    await writesIn(phone, 'Hello, is this the right place for hanging things on walls?', 'sms');
    await writesIn(phone, "I've a large mirror and some pictures I'd like put up.", 'sms');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone)).toEqual([expect.objectContaining({ channel: 'sms' })]);
  });

  it('an email is answered by email on its thread, with no card for Ben', async () => {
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
    expect(await routingOf(arrived.turnId)).toHaveLength(1);
    const sent = providers.email.sent.filter((m) => m.to === address);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toMatch(/postcode/);
    expect(sent[0]!.text).not.toMatch(/We're on WhatsApp at/);
    expect(sent[0]!.inReplyTo).toBe(`<${emailId}@mail.example.invalid>`);
    expect(await cardsOn(arrived.conversationId)).toEqual([]);
  });

  it('a complaint by SMS is acknowledged by SMS and still cards Ben, as on WhatsApp', async () => {
    const phone = mobile();
    const client = models(() => reading({ intent: 'complaint' }));
    const arrived = await writesIn(
      phone,
      'I want to complain about how I have been treated. Nobody turned up and nobody rang.',
      'sms',
    );
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone)).toEqual([
      expect.objectContaining({
        channel: 'sms',
        body: expect.stringContaining(bubblesOf(DEFAULT_FIXED_LINES.complaint)[0]!),
      }),
    ]);
    expect(client.calls.filter((c) => c.role === 'composer')).toEqual([]);
    expect(await cardsOn(arrived.conversationId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'complaint' })]),
    );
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
    expect(JSON.stringify(decision!.payload)).not.toMatch(/hinge|cupboard/);
    // The case router read first, the lane router after it.
    expect(
      routedCalls(client)
        .filter((c) => c.role === 'router')
        .map((c) => c.system === CASE_ROUTER_SYSTEM),
    ).toEqual([true, false]);
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
  });

  // Ruling 283 (the captain, 28 Oct 2026): only danger now stops scoping, and a lock-out is urgent work.
  it('a lock-out is answered and scoped, with no push to ring us and no card (rulings 283, 284)', async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, "I'm locked out, the front door latch has jammed and I'm outside");
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).map((m) => m.body)).not.toContain(ringUsLineText(business.businessPhone));
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    expect(stored.file.held).toEqual([]);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(
      cards.filter((e) => e.conversationId === arrived.conversationId && e.reason !== 'call_task'),
    ).toEqual([]);
    const [decision] = await decisionsOn(stored.file.id);
    expect(decision!.payload.arguments).toMatchObject({ urgency: 'urgent', escalated: false });
  });

  // Ruling 284 (the captain, 28 Oct 2026): an urgent job is answered as any other, and its job carries
  // the Priority marker on Ben's jobs list in place of ruling 278's card (the sweep's s008, s035, s065).
  it('an urgent job that is no emergency is answered, and its job carries the Priority marker with no card', async () => {
    const phone = mobile();
    const client = models(() => reading({ urgency: 'urgent' }));
    const arrived = await writesIn(phone, 'Our only toilet keeps running, can you fix it?');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).map((m) => m.body)).not.toContain(DEFAULT_FIXED_LINES.escalation_ack);
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    expect(stored.file.held).toEqual([]);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    // Beside the call task call-first raises on every new enquiry.
    expect(
      cards.filter((e) => e.conversationId === arrived.conversationId && e.reason !== 'call_task'),
    ).toEqual([]);
    expect(
      await t.admin<{ urgency: string | null }>(
        "select customer_timeframe->>'urgency' as urgency from jobs where customer_party_id = $1",
        [arrived.partyId],
      ),
    ).toEqual([{ urgency: 'urgent' }]);
  });

  it('promotes a next-month job to Priority when the door will no longer lock, retaining its date and label', async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, 'Can you repair my door next month?');
    await workDeskQueue(t.db, business, worker(client));
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    const original = { urgency: 'by_date', byDate: '2026-11-30', label: 'Next month please' };
    const fact = recordFact(stored.file, {
      key: 'customer_timeframe',
      value: JSON.stringify(original),
      source: { kind: 'thread', turnId: stored.file.turns[0]!.id },
      by: 'scoping',
    });
    if (!fact.ok) throw new Error(fact.reason);
    await withBusiness(t.db, business, (scope) => saveCaseFile(scope, stored, { by: systemActor('test') }));
    await writesIn(phone, 'The door will no longer lock');
    await workDeskQueue(t.db, business, worker(client));
    await withBusiness(t.db, business, (scope) =>
      recordJobCustomerTimeframe(scope, {
        jobId: stored.jobId!,
        fact: fact.value,
        by: systemActor('test'),
      }),
    );
    const [job] = await t.admin<{ customer_timeframe: unknown; scope: unknown }>(
      'select customer_timeframe, scope from jobs where id = $1',
      [stored.jobId],
    );
    expect(job!.customer_timeframe).toEqual({ urgency: 'urgent', byDate: null, label: original.label });
    expect(job!.scope).toMatchObject({ originalCustomerTimeframe: original });
  });

  // The hold audit (28 Oct 2026): an emergency the model alone read, in no words of danger, held the
  // turn with the generic acknowledgement every time (the bench's storm damage and pipe leak). Ruling
  // 283: it is answered and scoped; under the owner's approved plan an urgent job is no card.
  it('an emergency read in no words of danger is answered, with no card for Ben', async () => {
    const phone = mobile();
    const client = models(() => reading({ urgency: 'emergency' }));
    const arrived = await writesIn(
      phone,
      '2 jobs due to the storm, reattach the drain pipe and stick 2 plastic roof panels back on the conservatory',
    );
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).map((m) => m.body)).not.toContain(DEFAULT_FIXED_LINES.escalation_ack);
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    expect(stored.file.held).toEqual([]);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(
      cards
        .filter((e) => e.conversationId === arrived.conversationId && e.reason !== 'call_task')
        .map((e) => ({ kind: e.kind, reason: e.reason })),
    ).toEqual([]);
  });

  it.each([
    'The radiator valve is dripping slowly, got a towel under it',
    'The fence panels are broken. The panels are laid flat',
  ])('scopes positively contained work without an urgent card: %s', async (text) => {
    const phone = mobile();
    const arrived = await writesIn(phone, text);
    await workDeskQueue(t.db, business, worker(models(() => reading({ urgency: 'urgent' }))));
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    const [decision] = await decisionsOn(stored.file.id);
    expect(decision!.payload.arguments).toMatchObject({ urgency: 'none' });
    expect(stored.file.held).toEqual([]);
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(cards.filter((e) => e.conversationId === arrived.conversationId && e.reason === 'urgent')).toEqual(
      [],
    );
  });

  it.each([
    ["The tap is leaking heavily and I can't turn it off", 'urgent'],
    ['The radiator drips nonstop and we are unable to turn it off', 'urgent'],
    ['Two fence panels came down in the wind last night', 'emergency'],
  ] as const)(
    'preserves urgency and scopes ordinary damage, with no card for it: %s',
    async (text, urgency) => {
      const phone = mobile();
      const arrived = await writesIn(phone, text);
      await workDeskQueue(t.db, business, worker(models(() => reading({ urgency }))));
      const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
      const [decision] = await decisionsOn(stored.file.id);
      expect(decision!.payload.arguments).toMatchObject({ urgency });
      expect(stored.file.held).toEqual([]);
      expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
      const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
      expect(
        cards.filter((e) => e.conversationId === arrived.conversationId && e.reason === 'urgent'),
      ).toEqual([]);
    },
  );

  it('a safety emergency gets the fixed safety line, with the gas emergency number, the push to ring us, and a note for Ben', async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, "I can smell gas in the kitchen, it's quite strong");
    await workDeskQueue(t.db, business, worker(client));
    // The safety advice stays verbatim and goes first, then the push to ring us on the business's own number (ruling 279).
    expect(words(sentTo(phone))).toBe(`${SAFETY_LINES.gas} ${ringUsLineText(business.businessPhone)}`);
    expect(words(sentTo(phone))).toContain('0800 111 999');
    expect(client.calls.some((c) => c.role === 'composer')).toBe(false);
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    expect(stored.file.held).toEqual([]);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(cards.filter((e) => e.conversationId === arrived.conversationId).map((e) => e.reason)).toEqual([
      'lead_flag',
    ]);
  });

  it('a leak over WhatsApp is pushed to ring us, noted for Ben, and the next message is answered (ruling 279)', async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, 'Water is pouring through my kitchen ceiling');
    await workDeskQueue(t.db, business, worker(client));
    expect(words(sentTo(phone))).toBe(`${SAFETY_LINES.water} ${ringUsLineText(business.businessPhone)}`);
    const cardsOf = async () =>
      (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope)))
        .filter((e) => e.conversationId === arrived.conversationId)
        .map((e) => ({ kind: e.kind, reason: e.reason }));
    expect(await cardsOf()).toEqual([{ kind: 'held', reason: 'lead_flag' }]);
    const heldOn = async () =>
      (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!.file.held;
    expect(await heldOn()).toEqual([]);

    await writesIn(phone, "The stopcock's off now, it came through by the kitchen light");
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
    expect(await heldOn()).toEqual([]);
    expect(await cardsOf()).toEqual([{ kind: 'held', reason: 'lead_flag' }]);
  });

  it('scopes a contained electrical damage update without a new note', async () => {
    const phone = mobile();
    const client = models(() => reading({ urgency: 'emergency' }));
    const arrived = await writesIn(phone, 'There is a burning smell from the socket in the kitchen');
    await workDeskQueue(t.db, business, worker(client));
    expect(words(sentTo(phone))).toBe(`${SAFETY_LINES.electrical} ${ringUsLineText(business.businessPhone)}`);
    const cardsOf = async () =>
      (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope)))
        .filter((e) => e.conversationId === arrived.conversationId)
        .map((e) => ({ kind: e.kind, reason: e.reason }));
    expect(await cardsOf()).toEqual([{ kind: 'held', reason: 'lead_flag' }]);
    const heldOn = async () =>
      (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!.file.held;
    expect(await heldOn()).toEqual([]);

    await writesIn(
      phone,
      "Power's off at the fuse box. The plaster round the socket is scorched and cracked too",
    );
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
    expect(await heldOn()).toEqual([]);
    expect(await cardsOf()).toEqual([{ kind: 'held', reason: 'lead_flag' }]);
  });

  it('an emergency by SMS gets the safety line and the push to ring us by SMS, with a note for Ben, and the next SMS is answered (ruling 279; the founder’s decision of 18 Nov 2026)', async () => {
    const phone = mobile();
    const client = models();
    const arrived = await writesIn(phone, 'Water is pouring through my kitchen ceiling', 'sms');
    await workDeskQueue(t.db, business, worker(client));
    const [reply, ...more] = sentTo(phone);
    expect(more).toEqual([]);
    expect(reply).toMatchObject({ channel: 'sms' });
    expect(reply!.body.split(/\n+/)).toEqual([SAFETY_LINES.water, ringUsLineText(business.businessPhone)]);
    expect(await cardsOn(arrived.conversationId)).toEqual([{ kind: 'held', reason: 'lead_flag' }]);
    // An ordinary SMS after it is answered by the desk on SMS.
    await writesIn(phone, "The stopcock's off now, it came through by the kitchen light", 'sms');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).at(-1)).toMatchObject({ channel: 'sms', body: expect.stringMatching(/postcode/) });
    expect(await cardsOn(arrived.conversationId)).toEqual([{ kind: 'held', reason: 'lead_flag' }]);
  });

  it.each([false, true])(
    'sends a form gas emergency by SMS after earlier WhatsApp, with a shut window=%s',
    async (shut) => {
      const phone = mobile();
      await writesIn(phone, 'Please fix my tap');
      await workDeskQueue(t.db, business, worker(models()));
      if (shut) clock += 2 * 24 * 60 * 60_000;
      const count = sentTo(phone).length;
      const arrived = await receiveForm(
        t.db,
        business,
        { submissionId: randomUUID(), name: 'Test Lead', phone, message: 'I can smell gas in the kitchen' },
        { now },
      );
      expect(arrived.outcome).toBe('recorded');
      await workDeskQueue(t.db, business, worker(models()));
      const replies = sentTo(phone).slice(count);
      expect(replies.length).toBeGreaterThan(0);
      expect(replies.every((message) => message.channel === 'sms')).toBe(true);
      expect(words(replies)).toBe(`${SAFETY_LINES.gas} ${ringUsLineText(business.businessPhone)}`);
    },
  );

  it('delivers form emergency advice and the answer to a later call as separate SMS, booking nothing', async () => {
    const previousClock = clock;
    clock = Date.parse('2028-10-03T11:00:00Z');
    const phone = mobile();
    const count = sentTo(phone).length;
    const arrived = await receiveForm(
      t.db,
      business,
      {
        submissionId: randomUUID(),
        name: 'Test Lead',
        phone,
        message: 'Water is pouring through the ceiling. Can you ring me tomorrow afternoon?',
      },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    await workDeskQueue(t.db, business, {
      ...worker(models()),
      desk: {
        client: models(),
        callOffer: {
          enabled: async () => null,
          times: { nowCanRing: async () => false },
          acts: {
            ringNow: async () => {
              throw new Error('must not ring');
            },
          },
        },
      },
    });
    const replies = sentTo(phone).slice(count);
    expect(replies.map((message) => message.channel)).toEqual(['sms', 'sms']);
    expect(words([replies[0]!])).toBe(`${SAFETY_LINES.water} ${ringUsLineText(business.businessPhone)}`);
    // No time is booked for a call (the approved call-card rules, 5 Dec 2026): the chat carries on.
    expect(replies[1]!.body).toBe(CALL_IN_CHAT_LINE);
    expect(replies[1]!.body).not.toContain('stopcock');
    expect(
      (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope)))
        .filter((card) => card.conversationId === arrived.conversationId)
        .map((card) => card.reason),
    ).not.toContain('callback_booked');
    clock = previousClock;
  });

  it('an emergency on the web form gets the safety line and the push to ring us by SMS, with a note for Ben (ruling 279)', async () => {
    const phone = mobile();
    const arrived = await receiveForm(
      t.db,
      business,
      {
        submissionId: randomUUID(),
        name: 'Test Lead',
        phone,
        message: "There's water pouring through my kitchen ceiling",
      },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(`the form was ${arrived.outcome}`);
    await workDeskQueue(t.db, business, worker(models()));
    const sent = sentTo(phone);
    expect(sent.map((m) => m.channel)).toEqual(sent.map(() => 'sms'));
    expect(words(sent)).toBe(`${SAFETY_LINES.water} ${ringUsLineText(business.businessPhone)}`);
    const cards = (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
      (e) => e.conversationId === arrived.conversationId,
    );
    expect(cards.map((e) => ({ kind: e.kind, reason: e.reason }))).toEqual([
      { kind: 'held', reason: 'lead_flag' },
    ]);
  });

  // The founder, 13 and 14 Nov 2026: a form lead the desk can reach itself is not Ben's.
  it.each([
    ['a mobile', () => mobile(), false],
    ['a landline', () => `+44163296${String(1000 + Math.floor(Math.random() * 9000))}`, true],
  ] as const)(
    'a routine web form lead who left %s puts a call task on Ben’s queue: %s',
    async (_what, number, callTask) => {
      const arrived = await receiveForm(
        t.db,
        business,
        {
          submissionId: randomUUID(),
          name: 'Test Lead',
          phone: number(),
          message: 'Kitchen tap dripping, please quote.',
        },
        { now },
      );
      if (arrived.outcome !== 'recorded') throw new Error(`the form was ${arrived.outcome}`);
      await workDeskQueue(t.db, business, worker(models()));
      const cards = (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
        (e) => e.conversationId === arrived.conversationId,
      );
      expect(cards.some((e) => e.reason === 'call_task')).toBe(callTask);
    },
  );

  // Ruling 238: a low reading is not one of the four things held for Ben. A customer's WhatsApp
  // message below the floor goes to the desk all the same, the reading noted on the routing record.
  it("a reading below the business's confidence floor is answered and noted for Ben, never held; the floor is the business's setting", async () => {
    const client = models(() => reading({ confidence: 0.75 }));
    const unsure = await writesIn(mobile(), 'need a man for a thing');
    await workDeskQueue(t.db, business, worker(client));
    const held = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, unsure.partyId)))!;
    expect(held.file.held.map((item) => item.reason)).toEqual([]);
    expect((await routingOf(unsure.turnId))[0]!.payload.arguments).not.toHaveProperty('unsure');
    await setting(ROUTER_LOW_CONFIDENCE_SETTING, 0.8);
    const phone = mobile();
    const below = await writesIn(phone, 'need a man for a thing');
    await workDeskQueue(t.db, business, worker(client));
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, below.partyId)))!;
    expect(stored.file.held.map((item) => item.reason)).toEqual([]);
    expect(sentTo(phone).map((m) => m.body)).not.toContain(DEFAULT_FIXED_LINES.escalation_ack);
    const [decided] = await routingOf(below.turnId);
    expect(decided!.payload.arguments).toMatchObject({ toHuman: false, escalated: false, unsure: true });
    expect(decided!.rationale).toMatch(/below the confidence floor, answered all the same \(ruling 238\)/);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(cards.filter((e) => e.conversationId === below.conversationId && e.kind === 'escalation')).toEqual(
      [],
    );
  });

  // The live reading the local messaging bench recorded (22 Oct 2026): a bare "Hi" read as unclear
  // at 0.3 went to Ben, opened a job and a case of its own, and the enquiry then opened a second.
  it('a greeting alone gets the greeting line and opens nothing; the enquiry after it opens the one case', async () => {
    const client = models((user) =>
      user.endsWith('\nHi') ? reading({ intent: 'unclear', confidence: 0.3 }) : reading(),
    );
    const phone = mobile();
    const hi = await writesIn(phone, 'Hi');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).map((m) => m.body)).toEqual([DEFAULT_FIXED_LINES.greeting]);
    expect(client.calls.some((c) => c.role === 'composer')).toBe(false);
    const casesOf = () =>
      t.admin<{ id: string; job_id: string | null }>(
        'select id, job_id from case_files where party_id = $1',
        [hi.partyId],
      );
    const jobsOf = () => t.admin('select id from jobs where customer_party_id = $1', [hi.partyId]);
    expect(await casesOf()).toEqual([]);
    expect(await jobsOf()).toEqual([]);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(cards.filter((e) => e.conversationId === hi.conversationId)).toEqual([]);
    const [greeting] = await routingOf(hi.turnId);
    expect(greeting!.payload.arguments).toMatchObject({
      intent: 'unclear',
      confidence: 0.3,
      attachment: 'new',
      toHuman: false,
      escalated: false,
      greeting: true,
    });

    await writesIn(phone, 'The hinge on my kitchen cupboard has snapped, can you fix it?');
    await workDeskQueue(t.db, business, worker(client));
    const [only, ...more] = await casesOf();
    expect(more).toEqual([]);
    expect(await jobsOf()).toEqual([{ id: only!.job_id }]);
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
    expect(sentTo(phone)).toHaveLength(2);
  });

  it('a failed reading gets a marker, not a card, and continued scoping (the founder’s decision of 18 Nov 2026)', async () => {
    const client = models(() => ({ error: 'overloaded' }));
    const phone = mobile();
    const arrived = await writesIn(phone, 'Can you fix a gate?');
    await workDeskQueue(t.db, business, worker(client));
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    expect(stored.file.held.map((item) => item.reason)).toEqual([]);
    expect(
      stored.file.facts.filter((f) => f.key === 'ben_notified:router_notice').map((f) => f.value),
    ).toEqual(['low_confidence']);
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode.*\?/);
    expect(sentTo(phone).map((m) => m.body)).not.toContain(DEFAULT_FIXED_LINES.escalation_ack);
  });

  // The local messaging bench (22 Oct 2026): each later message on an escalated case sent "looking at
  // it now" again while Ben's card for the first was still open. A message the router only could not
  // read joins the card quietly; a safety line still goes.
  it('a low-confidence notice leaves scoping open and a new danger still gets the safety step', async () => {
    let composed = 0;
    const client = models(
      () => ({ error: 'overloaded' }),
      () =>
        composerWrites(
          ++composed === 1
            ? "Thanks, I can help with that. What's the postcode for the job?"
            : 'Thanks, that helps.',
        ),
    );
    const phone = mobile();
    const arrived = await writesIn(phone, 'Can you fix a gate?');
    await workDeskQueue(t.db, business, worker(client));
    await writesIn(phone, 'It is the side gate');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).map((m) => m.body)).not.toContain(DEFAULT_FIXED_LINES.escalation_ack);
    expect(sentTo(phone).at(-1)?.body).toBe('Thanks, that helps.');
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, arrived.partyId)))!;
    expect(stored.file.held.map((item) => item.reason)).toEqual([]);
    await writesIn(phone, 'Also I can smell gas in the kitchen');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone)[0]!.body).toMatch(/postcode.*\?/);
    expect(words(sentTo(phone).slice(2))).toBe(
      `${SAFETY_LINES.gas} ${ringUsLineText(business.businessPhone)}`,
    );
  });

  // The sweep (26 Oct 2026): a later message on a held case met silence until the customer wrote
  // "Hello?". One the router holds for something it read is acknowledged again.
  it('while the case has an escalation open, a later message held for what it says is answered again', async () => {
    const client = models(() => ({ error: 'overloaded' }));
    const phone = mobile();
    await writesIn(phone, 'Can you fix a gate?');
    await workDeskQueue(t.db, business, worker(client));
    await writesIn(phone, 'If it is not sorted I will take this to the small claims court');
    await workDeskQueue(t.db, business, worker(client));
    const sent = sentTo(phone).map((m) => m.body);
    expect(sent[0]).toMatch(/postcode.*\?/);
    expect(sent.at(-1)).not.toMatch(/\?/);
    expect(sent.length).toBeGreaterThan(1);
  });

  // The local messaging bench (22 Oct 2026): every follow-up to the case still being scoped was read
  // at 0.4 to 0.6 and went to Ben with the acknowledgement; the desk never saw it.
  it('a follow-up to the only case still being scoped, read below the floor, is answered on that case', async () => {
    let replies = 0;
    const client = new FakeModelClient({
      router: (call) =>
        call.system !== CASE_ROUTER_SYSTEM
          ? routerReading()
          : call.user.includes("They're oak")
            ? reading({ intent: 'unclear', confidence: 0.4 })
            : reading(),
      specialist: () =>
        scopingReading({
          facts: [{ key: 'job_type', value: 'fit floating shelves' }],
          answeredSubjects: ['job'],
        }),
      composer: () =>
        composerWrites(
          replies++
            ? 'Thanks, oak it is. Is that wall plasterboard, brick or block?'
            : "Thanks, I can help with that. What's the postcode for the job?",
        ),
    });
    const phone = mobile();
    const enquiry = await writesIn(phone, 'Can you put up three floating shelves in my living room?');
    await workDeskQueue(t.db, business, worker(client));
    const followUp = await writesIn(phone, "They're oak");
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).map((m) => m.body)).not.toContain(DEFAULT_FIXED_LINES.escalation_ack);
    expect(sentTo(phone).at(-1)?.body).toMatch(/plasterboard, brick or block/);
    const [decided] = await routingOf(followUp.turnId);
    expect(decided!.payload.arguments).toMatchObject({
      intent: 'new_enquiry',
      confidence: 0.4,
      attachment: 'only_open',
      toHuman: false,
      escalated: false,
      continuation: true,
    });
    const stored = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, enquiry.partyId)))!;
    expect(stored.file.held).toEqual([]);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(
      cards.filter((e) => e.conversationId === enquiry.conversationId && e.kind === 'escalation'),
    ).toEqual([]);
  });

  // The captain's bench (26 Oct 2026, +447700900290): the answer to the lead's question was read as
  // a supplier's or spam at 0.8 and dropped, with no reply and nothing on Ben's desk.
  it('an answer to our question read as spam is shown that question and answered on the case being scoped', async () => {
    let replies = 0;
    const client = new FakeModelClient({
      router: (call) =>
        call.system !== CASE_ROUTER_SYSTEM
          ? routerReading()
          : call.user.includes('Triton T80Z')
            ? reading({ intent: 'supplier_or_spam', confidence: 0.8 })
            : reading(),
      specialist: () =>
        scopingReading({
          facts: [{ key: 'job_type', value: 'replace electric shower' }],
          answeredSubjects: ['job'],
        }),
      composer: () =>
        composerWrites(
          replies++
            ? 'Lovely, the Amore it is. Is the shower over the bath or in a cubicle?'
            : "Thanks, I can help with that. What's the postcode for the job?",
        ),
    });
    const phone = mobile();
    const enquiry = await writesIn(phone, 'Can you swap my electric shower for a new one?');
    await workDeskQueue(t.db, business, worker(client));
    const answer = await writesIn(phone, 'Triton T80Z fitted now, want the Triton Amore 9.5kw');
    await workDeskQueue(t.db, business, worker(client));
    const read = routedCalls(client).filter(
      (c) => c.system === CASE_ROUTER_SYSTEM && c.user.includes('Triton T80Z'),
    );
    expect(read).toHaveLength(1);
    expect(read[0]!.user).toContain(`- us: "Thanks, I can help with that. What's the postcode for the job?"`);
    expect(read[0]!.user).toContain('- customer: "Can you swap my electric shower for a new one?"');
    expect(sentTo(phone).at(-1)?.body).toMatch(/over the bath or in a cubicle/);
    const [decided] = await routingOf(answer.turnId);
    expect(decided!.payload.arguments).toMatchObject({
      intent: 'new_enquiry',
      confidence: 0.8,
      attachment: 'only_open',
      toHuman: false,
      escalated: false,
      continuation: true,
    });
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(
      cards.filter((e) => e.conversationId === enquiry.conversationId && e.kind === 'escalation'),
    ).toEqual([]);
  });
});

describe('case attachment controls intake', () => {
  it('opens a fence enquiry beside a quiet tap enquiry without landing the fence on the tap', async () => {
    const phone = mobile();
    const tap = await writesIn(phone, 'Please fix my leaking tap');
    await workDeskQueue(t.db, business, worker(models()));
    const before = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, tap.partyId)))!;
    aWeekLater();
    const fence = await writesIn(phone, 'I also need a separate new fence job');
    await workDeskQueue(t.db, business, worker(models()));
    const files = await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, tap.partyId));
    expect(files).toHaveLength(2);
    expect(
      files.find((f) => f.file.id === before.file.id)!.file.turns.some((t) => t.id === fence.turnId),
    ).toBe(false);
    const selected = files.find((f) => f.file.turns.some((t) => t.id === fence.turnId))!;
    expect(selected.jobId).not.toBe(before.jobId);
    const [turn] = await t.admin<{ job_id: string }>('select job_id from turns where id = $1', [
      fence.turnId,
    ]);
    expect(turn!.job_id).toBe(selected.jobId);
  });

  // The captain's bench (22 Oct 2026): jobs are not split by trade. More work while the only case is
  // still being scoped joins it, read as a sure new enquiry or not.
  it('keeps a fence job on the tap enquiry still being scoped', async () => {
    const phone = mobile();
    const tap = await writesIn(phone, 'Please fix my leaking tap');
    await workDeskQueue(t.db, business, worker(models()));
    const fence = await writesIn(phone, 'I also need a fence repaired');
    await workDeskQueue(t.db, business, worker(models()));
    const files = await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, tap.partyId));
    expect(files).toHaveLength(1);
    expect(files[0]!.file.turns.some((t) => t.id === fence.turnId)).toBe(true);
    const [decided] = await routingOf(fence.turnId);
    expect(decided!.payload.arguments).toMatchObject({ intent: 'new_enquiry', attachment: 'only_open' });
  });

  it('stays silent without a hold or card for thanks beside two recently active cases', async () => {
    const phone = mobile();
    const first = await writesIn(phone, 'Please fix my tap');
    await workDeskQueue(t.db, business, worker(models()));
    await withBusiness(t.db, business, async (scope) => {
      const stored = (await openCaseFileOf(scope, first.partyId))!;
      stored.file.stage = 'ready';
      await saveCaseFile(scope, stored, { by: systemActor('test'), now: now() });
    });
    await writesIn(phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    const files = await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, first.partyId));
    expect(files).toHaveLength(2);
    const cards = (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
      (e) => e.conversationId === first.conversationId,
    );
    const sent = sentTo(phone).length;
    const thanks = await writesIn(phone, 'Thanks');
    const pass = await workDeskQueue(
      t.db,
      business,
      worker(models(() => reading({ intent: 'unclear', confidence: 0.3 }))),
    );
    expect(pass.turns).toContainEqual({
      turnId: thanks.turnId,
      outcome: { outcome: 'skipped', reason: 'acknowledgement' },
    });
    const [decided] = await routingOf(thanks.turnId);
    expect(decided!.payload.arguments).toMatchObject({ attachment: 'ambiguous' });
    expect(sentTo(phone).slice(sent)).toEqual([]);
    expect(
      await withBusiness(t.db, business, (scope) =>
        unresolvedJobHolds(scope, first.conversationId, 'whatsapp'),
      ),
    ).toEqual([]);
    expect(
      (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
        (e) => e.conversationId === first.conversationId,
      ),
    ).toEqual(cards);
  });

  it('asks which job for an ambiguous message and lands it on neither case', async () => {
    const phone = mobile();
    const first = await writesIn(phone, 'Please fix my tap');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    await writesIn(phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    const question = await writesIn(phone, 'Can you update me please?');
    const client = models(() => reading({ intent: 'unclear' }));
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).at(-1)?.body).toBe('Which job is this about?');
    expect(client.calls.filter((c) => c.role !== 'router')).toEqual([]);
    const files = await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, first.partyId));
    expect(files).toHaveLength(2);
    expect(files.some((f) => f.file.turns.some((t) => t.id === question.turnId))).toBe(false);
  });

  // The captain's messaging test (22 Oct 2026): between two open cases, each message the router could
  // not place sent the acknowledgement again and put another card on Ben's list.
  // The founder's decision of 18 Nov 2026: a reading the router was unsure of is no card; the customer is asked which job once.
  it('low-confidence messages between two cases ask which job once, join one hold and raise no card', async () => {
    const phone = mobile();
    const tap = await writesIn(phone, 'Please fix my tap');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    await writesIn(phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    const count = sentTo(phone).length;
    const unsure = worker(models(() => reading({ intent: 'unclear', confidence: 0.3 })));
    const said = [];
    for (const body of [
      'I want them doing together please',
      'Both of them please',
      'Same visit if you can',
    ]) {
      clock += 60_000;
      said.push(await writesIn(phone, body));
      await workDeskQueue(t.db, business, unsure);
    }
    expect(
      sentTo(phone)
        .slice(count)
        .map((m) => m.body),
    ).toEqual(['Which job is this about?']);
    expect(
      (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
        (e) => e.kind === 'escalation' && e.conversationId === tap.conversationId,
      ),
    ).toEqual([]);
    const holds = await withBusiness(t.db, business, (scope) =>
      unresolvedJobHolds(scope, tap.conversationId, 'whatsapp'),
    );
    expect(holds.map((hold) => hold.turnIds)).toEqual([said.map((turn) => turn.turnId)]);
    expect(holds[0]!.messages.map((m) => m.body)).toEqual([
      'I want them doing together please',
      'Both of them please',
      'Same visit if you can',
    ]);
    // A joined turn handled again is answered as the hold was raised: the first question, sent once.
    const replies: [string, RouterReplyKind][] = [];
    await handleInboundTurn(t.db, business, said[1]!.turnId, {
      desk: {
        handleTurn: async () => {
          throw new Error('a held burst must not reach the desk');
        },
        clockPass: async () => {
          throw new Error('a held burst must not reach the desk');
        },
      },
      now,
      quietMs: 0,
      caseRouter: { client: models() },
      routerReply: async (partyId: string, turnId: string, kind: RouterReplyKind) => {
        replies.push([turnId, kind]);
        await sendMessage(
          t.db,
          business,
          {
            preparedThrough: turnId,
            sender: 'system.case_router',
            approver: systemActor('case_router'),
            toPartyId: partyId,
            channel: 'whatsapp',
            body: DEFAULT_FIXED_LINES.escalation_ack,
            idempotencyKey: `case_${kind}:${turnId}`,
          },
          { providers, now },
        );
      },
    });
    expect(replies).toEqual([[said[0]!.turnId, 'question']]);
    expect(sentTo(phone).length).toBe(count + 1);
  });

  it('a safety emergency between two cases still gets its line after a low-confidence message', async () => {
    const phone = mobile();
    const tap = await writesIn(phone, 'Please fix my tap');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    await writesIn(phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    const count = sentTo(phone).length;
    const unsure = worker(models(() => reading({ intent: 'unclear', confidence: 0.3 })));
    await writesIn(phone, 'I want them doing together please');
    await workDeskQueue(t.db, business, unsure);
    await writesIn(phone, 'Also I can smell gas in the kitchen');
    await workDeskQueue(t.db, business, unsure);
    const [ack, emergency, question, ...more] = sentTo(phone)
      .slice(count)
      .map((m) => m.body);
    expect(more).toEqual([]);
    expect(ack).toBe('Which job is this about?');
    // The safety line first, the push to ring us, and which job it is about (ruling 279).
    expect(emergency!.split('\n\n').slice(0, 2)).toEqual([
      SAFETY_LINES.gas,
      ringUsLineText(business.businessPhone),
    ]);
    expect(emergency).not.toContain('Which job is this about');
    expect(question).toContain('Which job is this about');
    const cards = (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
      (e) => e.conversationId === tap.conversationId && e.reason !== 'call_task',
    );
    // The emergency is a note; the unsure reading before it is no card (the founder’s decision of 18 Nov 2026).
    expect(cards.map((e) => e.reason)).toEqual(['lead_flag']);
  });

  it('a complaint between two cases after a low-confidence message gets its acknowledgement and its own card', async () => {
    const phone = mobile();
    const tap = await writesIn(phone, 'Please fix my tap');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    await writesIn(phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    const count = sentTo(phone).length;
    await writesIn(phone, 'I want them doing together please');
    await workDeskQueue(
      t.db,
      business,
      worker(models(() => reading({ intent: 'unclear', confidence: 0.3 }))),
    );
    const cardsOf = async () =>
      (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
        (e) => e.kind === 'escalation' && e.conversationId === tap.conversationId,
      );
    expect(
      sentTo(phone)
        .slice(count)
        .map((m) => m.body),
    ).toEqual(['Which job is this about?']);
    expect(await cardsOf()).toEqual([]);

    const complaint = await writesIn(phone, 'I want to complain about your last visit');
    await workDeskQueue(t.db, business, worker(models(() => reading({ intent: 'complaint' }))));
    expect(
      sentTo(phone)
        .slice(count)
        .map((m) => m.body),
    ).toEqual(['Which job is this about?', ...bubblesOf(DEFAULT_FIXED_LINES.complaint)]);
    expect(await cardsOf()).toEqual([
      expect.objectContaining({
        key: `escalation:${complaint.turnId}`,
        context: expect.objectContaining({ turnId: complaint.turnId, escalations: ['complaint'] }),
      }),
    ]);
  });

  it('acknowledges a complaint beside new work without scoping or composing', async () => {
    const phone = mobile();
    const client = models(() => reading({ intent: 'complaint' }));
    await writesIn(phone, 'I want to complain about your last visit. Also please fit a new shelf.');
    await workDeskQueue(t.db, business, worker(client));
    // No sign-off on a fixed line (the captain, 26 Oct 2026).
    expect(sentTo(phone).map((m) => m.body)).toEqual(["We're sorry to hear that. We're looking at it."]);
    expect(client.calls.filter((c) => c.role !== 'router')).toEqual([]);
  });
});

async function scheduledCustomer(phone: string) {
  const first = await writesIn(phone, 'Please fix my tap');
  await workDeskQueue(t.db, business, worker(models()));
  const held = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, first.partyId)))!;
  await withBusiness(t.db, business, async (scope) => {
    const [job] = await scope.tx
      .select({ stage: schema.jobs.stage })
      .from(schema.jobs)
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, held.jobId!)));
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, held.jobId!)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      subjectId: held.jobId!,
      actor: systemActor('test'),
      payload: { from: job!.stage, to: 'scheduled' },
      idempotencyKey: randomUUID(),
    });
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId: held.jobId!,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      subjectId: id,
      actor: systemActor('test'),
      payload: { jobId: held.jobId!, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: randomUUID(),
    });
  });
  return held;
}

it.each([
  'I want to complain about the visit. This is urgent.',
  'Can we change the date of my booking? I want to complain and this is urgent.',
])('escalates before live-job or picker routing: %s', async (body) => {
  const phone = mobile();
  const held = await scheduledCustomer(phone);
  const count = sentTo(phone).length;
  const client = models(() => reading({ intent: 'booked_job', case_id: `case:${held.jobId}` }));
  const arrived = await writesIn(phone, body);
  const pass = await workDeskQueue(t.db, business, worker(client));
  expect(pass.turns.find((t) => t.turnId === arrived.turnId)?.outcome.outcome).toBe('handled');
  expect(
    sentTo(phone)
      .slice(count)
      .map((m) => m.body),
  ).toEqual(bubblesOf(DEFAULT_FIXED_LINES.complaint));
  expect(client.calls.filter((c) => c.role !== 'router')).toEqual([]);
  expect(
    (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).some(
      (e) => e.kind === 'complaint' && e.reason === 'complaint' && e.jobId === held.jobId,
    ),
  ).toBe(true);
});

// The founder's decision of 18 Nov 2026: on a live job a customer's SMS is her handyman's, as her WhatsApp is (rulings 274, 275).
it('routes an SMS on a live job to its handyman, not to Ben, and sends the customer nothing', async () => {
  const phone = mobile();
  const held = await scheduledCustomer(phone);
  const count = sentTo(phone).length;
  const client = models(() => reading({ intent: 'booked_job', case_id: `case:${held.jobId}` }));
  const arrived = await writesIn(phone, 'Please tell the handyman I am at home', 'sms');
  const pass = await workDeskQueue(t.db, business, worker(client));
  expect(pass.turns.find((t) => t.turnId === arrived.turnId)?.outcome).toMatchObject({
    outcome: 'routed',
    contractorPartyId: business.parties.contractor,
    jobId: held.jobId,
  });
  expect(sentTo(phone).slice(count)).toEqual([]);
  expect(client.calls.filter((c) => c.role === 'composer')).toEqual([]);
  expect(await cardsOn(held.conversationId)).toEqual([]);
});

it('acknowledges an ambiguous complaint without asking which job', async () => {
  const phone = mobile();
  await writesIn(phone, 'Please fix my tap');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  await writesIn(phone, 'A separate fence enquiry please');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  const count = sentTo(phone).length;
  const turn = await writesIn(phone, 'I want to complain about the visit');
  const client = models(() => reading({ intent: 'complaint' }));
  await workDeskQueue(t.db, business, worker(client));
  expect(
    sentTo(phone)
      .slice(count)
      .map((m) => m.body),
  ).toEqual(bubblesOf(DEFAULT_FIXED_LINES.complaint));
  const [decision] = await routingOf(turn.turnId);
  expect(decision!.payload.arguments).toMatchObject({
    attachment: 'ambiguous',
    intent: 'complaint',
    confidence: 0.9,
    ask: false,
  });
  expect(decision!.rationale).toContain('to Ben first');
  expect(
    (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).some(
      (e) =>
        e.kind === 'escalation' &&
        e.reason === 'complaint' &&
        e.context.escalations.includes('complaint') &&
        e.conversationId === turn.conversationId,
    ),
  ).toBe(true);
  expect(client.calls.filter((c) => c.role !== 'router')).toEqual([]);
});

it('records a none decision and its rationale even when no case is selected', async () => {
  const turn = await writesIn(mobile(), 'We supply trade stock, would you like our catalogue?');
  await workDeskQueue(t.db, business, worker(models(() => reading({ intent: 'supplier_or_spam' }))));
  const decisions = await routingOf(turn.turnId);
  expect(decisions).toHaveLength(1);
  expect(decisions[0]!.payload.arguments).toMatchObject({
    attachment: 'none',
    confidence: 0.9,
    intent: 'supplier_or_spam',
  });
  expect(decisions[0]!.rationale).toContain('none case');
});

// HAO-525 part 3: a turn the router drops as spam gets neither a reply nor read ticks.
it('shows no typing indicator for a message the router drops as spam', async () => {
  const phone = mobile();
  await writesIn(phone, 'We supply trade stock, would you like our catalogue?');
  await workDeskQueue(t.db, business, {
    ...worker(models(() => reading({ intent: 'supplier_or_spam' }))),
    leadAgent: true,
  });
  expect(sentTo(phone)).toEqual([]);
  expect(providers.messaging.typing.filter((shown) => shown.to === phone)).toEqual([]);
});

it('reuses the recorded classification and rationale when a prepared burst is retried', async () => {
  const phone = mobile();
  const turn = await writesIn(phone, 'I want to complain about the visit');
  const client = models(() => reading({ intent: 'complaint' }));
  await expect(
    handleInboundTurn(t.db, business, turn.turnId, {
      desk: {
        handleTurn: async () => {
          throw new Error('desk unavailable');
        },
        clockPass: async () => {
          throw new Error('desk unavailable');
        },
      },
      now,
      quietMs: 0,
      caseRouter: { client },
    }),
  ).rejects.toThrow('the desk could not handle the burst');
  await workDeskQueue(t.db, business, worker(client));
  expect(client.calls.filter((c) => c.system === CASE_ROUTER_SYSTEM)).toHaveLength(1);
  expect(await routingOf(turn.turnId)).toHaveLength(1);
  expect(sentTo(phone).map((m) => m.body)).toEqual(bubblesOf(DEFAULT_FIXED_LINES.complaint));
});

it('lands the original held message and photo on the case selected by the clarification', async () => {
  const phone = mobile();
  const tap = await writesIn(phone, 'Please fix my tap');
  await workDeskQueue(t.db, business, worker(models()));
  const target = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, tap.partyId)))!;
  aWeekLater();
  await writesIn(phone, 'A separate fence enquiry please');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  const original = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'The replacement has broken',
      media: [{ contentType: 'image/jpeg', ref: 'scripted/replacement.jpg' }],
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (original.outcome !== 'recorded') throw new Error(original.outcome);
  await workDeskQueue(t.db, business, worker(models(() => reading({ intent: 'unclear' }))));
  expect(sentTo(phone).at(-1)?.body).toBe('Which job is this about?');
  const answer = await writesIn(phone, 'The tap job');
  await workDeskQueue(
    t.db,
    business,
    worker(models(() => reading({ intent: 'quote_followup', case_id: `case:${target.jobId}` }))),
  );
  const after = (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, target.file.id)))!;
  expect(
    after.file.turns.filter((t) => t.id === original.turnId || t.id === answer.turnId).map((t) => t.id),
  ).toEqual([original.turnId, answer.turnId]);
  expect(after.file.turns.find((t) => t.id === original.turnId)!.media).toHaveLength(1);
  const rows = await t.admin<{ job_id: string }>('select job_id from turns where id = any($1)', [
    [original.turnId, answer.turnId],
  ]);
  expect(rows.map((r) => r.job_id)).toEqual([target.jobId, target.jobId]);
  const [photo] = await t.admin<{ job_id: string }>('select job_id from documents where party_id = $1', [
    tap.partyId,
  ]);
  expect(photo!.job_id).toBe(target.jobId);
  expect(
    await withBusiness(t.db, business, (scope) =>
      unresolvedJobHolds(scope, original.conversationId, 'whatsapp'),
    ),
  ).toEqual([]);
});

it('reuses a prior case-linked router decision without writing the idempotency key again', async () => {
  const phone = mobile();
  const first = await writesIn(phone, 'Please fix my tap');
  await workDeskQueue(t.db, business, worker(models()));
  const held = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, first.partyId)))!;
  const answer = await writesIn(phone, 'The tap job');
  await withBusiness(t.db, business, (scope) =>
    recordAgentDecision(scope, {
      caseFileId: held.file.id,
      turnId: answer.turnId,
      agent: 'router',
      action: 'route.quote_followup',
      arguments: {
        intent: 'quote_followup',
        confidence: 0.9,
        urgency: 'none',
        attachment: 'only_open',
        toHuman: false,
        escalated: false,
      },
      rationale: 'The only open case takes this follow-up.',
      autonomy: 'auto',
      idempotencyKey: `router:${answer.turnId}`,
    }),
  );
  const client = models();
  const pass = await workDeskQueue(t.db, business, worker(client));
  expect(pass.turns.find((t) => t.turnId === answer.turnId)?.outcome).toMatchObject({
    outcome: 'handled',
    caseFileId: held.file.id,
  });
  expect(client.calls.filter((c) => c.system === CASE_ROUTER_SYSTEM)).toEqual([]);
  expect(
    await t.admin('select id from events where idempotency_key = $1', [
      `agent.decided:router:${answer.turnId}`,
    ]),
  ).toHaveLength(1);
  expect(await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, first.partyId))).toHaveLength(
    1,
  );
});

// Ruling 283: only danger now is an emergency; a lock-out, a door that will not lock and a leak are not.
it.each([
  ["The socket's sparking in the hall", false],
  ["The socket's sparking in the hall", true],
  ['The floor is flooding by the back door', false],
  ['The floor is flooding by the back door', true],
  ["Water's pouring out in the hallway", false],
  ["Water's pouring out in the hallway", true],
] as const)('answers an ambiguous emergency %s with an existing escalation=%s', async (text, prior) => {
  const phone = mobile();
  await writesIn(phone, 'Please fix my tap');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  await writesIn(phone, 'A separate fence enquiry please');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  const unsure = worker(models(() => reading({ intent: 'unclear', confidence: 0.3 })));
  if (prior) {
    await writesIn(phone, 'I want them doing together please');
    await workDeskQueue(t.db, business, unsure);
  }
  const count = sentTo(phone).length;
  const incoming = await writesIn(phone, text);
  if (text.includes('hallway') && prior)
    await withBusiness(t.db, business, (scope) =>
      raiseEscalation(scope, {
        subjectId: incoming.turnId,
        turnId: incoming.turnId,
        conversationId: incoming.conversationId,
        jobId: null,
        escalations: ['low_confidence'],
        by: systemActor('case_router'),
        at: now(),
      }),
    );
  const pass = await workDeskQueue(t.db, business, unsure);
  expect(pass.turns.at(-1)?.outcome).toMatchObject({ outcome: 'held_for_job' });
  const replies = sentTo(phone)
    .slice(count)
    .map((message) => message.body);
  expect(replies).toHaveLength(2);
  expect(replies[0]).toContain(ringUsLineText(business.businessPhone));
  if (text.includes('socket')) expect(replies[0]).toContain(emergencyIn(text)!.advice);
  expect(replies[0]).not.toContain('Which job is this about');
  expect(replies[1]).toContain('Which job is this about');
  const cards = () =>
    withBusiness(t.db, business, async (scope) =>
      (await listOpenExceptions(scope))
        .filter((card) =>
          [`lead_flag:${incoming.turnId}`, `escalation:${incoming.turnId}`].includes(card.key),
        )
        .map((card) => card.reason)
        .sort(),
    );
  // The emergency is a note; a card already on the turn is left as it was.
  const noted = await withBusiness(t.db, business, async (scope) =>
    (await openCaseFilesOf(scope, incoming.partyId, true)).flatMap((held) =>
      held.file.facts
        .filter((fact) => fact.source.kind === 'thread' && fact.source.turnId === incoming.turnId)
        .map((fact) => fact.value),
    ),
  );
  expect(noted).toContainEqual(expect.stringMatching(/^emergency \(\w+\): the safety advice/));
  const initialCards = await cards();
  expect(initialCards).toEqual(
    text.includes('hallway') && prior ? ['lead_flag', 'low_confidence'] : ['lead_flag'],
  );
  const replayed: unknown[] = [];
  await handleInboundTurn(t.db, business, incoming.turnId, {
    now,
    quietMs: 0,
    caseRouter: { client: models() },
    desk: {
      handleTurn: async () => {
        throw new Error('must remain ambiguous');
      },
      clockPass: async () => {
        throw new Error('must remain ambiguous');
      },
    },
    routerReply: async (_party, _turn, _kind, emergency) => {
      replayed.push(emergency);
    },
  });
  expect(replayed).toEqual([emergencyIn(text)]);
  expect(await cards()).toEqual(initialCards);
});

it('an escalated burst that names no one case gets the safety line when it is a safety emergency', async () => {
  const phone = mobile();
  await writesIn(phone, 'Please fix my tap');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  await writesIn(phone, 'A separate fence enquiry please');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  const count = sentTo(phone).length;
  await writesIn(phone, 'Water is pouring through the kitchen ceiling, can you update me?');
  const pass = await workDeskQueue(t.db, business, worker(models(() => reading({ intent: 'unclear' }))));
  expect(pass.turns.at(-1)?.outcome).toMatchObject({ outcome: 'held_for_job' });
  const [emergency, question, ...more] = sentTo(phone)
    .slice(count)
    .map((m) => m.body);
  expect(more).toEqual([]);
  // The safety line first, the push to ring us, and which job it is about, so the conversation goes
  // on while Ben has the card (ruling 279).
  expect(emergency!.split('\n\n').slice(0, 2)).toEqual([
    SAFETY_LINES.water,
    ringUsLineText(business.businessPhone),
  ]);
  expect(emergency).not.toContain('Which job is this about');
  expect(question).toContain('Which job is this about');
});

it.each([
  ['question', 'before_send'],
  ['question', 'after_send'],
  ['complaint', 'before_send'],
  ['complaint', 'after_send'],
] as const)('replays a held burst’s %s after a crash %s with one idempotent send', async (kind, crash) => {
  const phone = mobile();
  await writesIn(phone, 'Please fix my tap');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  await writesIn(phone, 'A separate fence enquiry please');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  const count = sentTo(phone).length;
  const first = await writesIn(
    phone,
    kind === 'question' ? 'The replacement has broken' : 'I want to complain about the visit',
  );
  const last = await writesIn(phone, 'Can you update me?');
  const client = models(() => reading({ intent: kind === 'question' ? 'unclear' : 'complaint' }));
  let failed = false;
  const deps = {
    desk: {
      handleTurn: async () => {
        throw new Error('an ambiguous burst must not reach the desk');
      },
      clockPass: async () => {
        throw new Error('an ambiguous burst must not reach the desk');
      },
    },
    now,
    quietMs: 0,
    caseRouter: { client },
    routerReply: async (partyId: string, turnId: string, replyKind: RouterReplyKind) => {
      expect(turnId).toBe(last.turnId);
      expect(replyKind).toBe(kind);
      if (!failed && crash === 'before_send') {
        failed = true;
        throw new Error('worker stopped');
      }
      await sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, partyId),
          ),
          sender: 'system.case_router',
          approver: systemActor('case_router'),
          toPartyId: partyId,
          channel: 'whatsapp',
          body: replyKind === 'question' ? 'Which job is this about?' : DEFAULT_FIXED_LINES.escalation_ack,
          idempotencyKey: `case_${replyKind}:${turnId}`,
        },
        { providers, now },
      );
      if (!failed && crash === 'after_send') {
        failed = true;
        throw new Error('worker stopped');
      }
    },
  };
  await expect(handleInboundTurn(t.db, business, first.turnId, deps)).rejects.toThrow('worker stopped');
  const replay = await handleInboundTurn(t.db, business, last.turnId, deps);
  expect(replay).toMatchObject({ outcome: 'held_for_job', turnIds: [first.turnId, last.turnId] });
  expect(await handleInboundTurn(t.db, business, first.turnId, deps)).toEqual(replay);
  expect(
    sentTo(phone)
      .slice(count)
      .map((m) => m.body),
  ).toEqual([kind === 'question' ? 'Which job is this about?' : DEFAULT_FIXED_LINES.escalation_ack]);
  expect(client.calls.filter((call) => call.system === CASE_ROUTER_SYSTEM)).toHaveLength(1);
  expect(await routingOf(last.turnId)).toHaveLength(1);
  expect(
    await t.admin('select id from events where type = $1 and subject_id = $2', [
      'turn.held_for_job',
      first.turnId,
    ]),
  ).toHaveLength(1);
  await workDeskQueue(t.db, business, worker(client));
  expect(sentTo(phone)).toHaveLength(count + 1);
});

it.each(['whatsapp', 'sms'] as const)(
  'answers a later call asked in an emergency on %s despite a later address, booking nothing',
  async (channel) => {
    const phone = mobile();
    await writesIn(phone, 'Please fix my tap');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    await writesIn(phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    const incoming = await writesIn(
      phone,
      'Water is pouring through the ceiling. Can you ring me tomorrow afternoon?',
      channel,
    );
    clock += 1000;
    await writesIn(phone, 'The address is 10 Example Street', channel);
    const voice = createFakeVoiceProvider();
    await workDeskQueue(t.db, business, {
      ...worker(models(() => reading({ intent: 'unclear', confidence: 0.3 }))),
      bridge: { voice, providers, now, publicBaseUrl: 'https://api.handy.example.invalid' },
    });
    expect(voice.placed).toEqual([]);
    const cards = await withBusiness(t.db, business, (scope) => listOpenExceptions(scope));
    expect(
      cards.filter((card) => card.conversationId === incoming.conversationId).map((card) => card.reason),
    ).not.toContain('callback_booked');
    // The emergency's own turn is answered, once, and the chat carries on.
    expect(sentTo(phone).filter((message) => message.body === CALL_IN_CHAT_LINE)).toHaveLength(1);
  },
);

it.each([false, true])(
  'delivers an ambiguous form gas emergency by SMS with a shut WhatsApp window=%s',
  async (shut) => {
    const phone = mobile();
    await writesIn(phone, 'Please fix my tap');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    await writesIn(phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    aWeekLater();
    if (!shut) await writesIn(phone, 'We supply trade stock, would you like our catalogue?');
    if (!shut)
      await workDeskQueue(
        t.db,
        business,
        worker(models(() => reading({ intent: 'supplier_or_spam', confidence: 1 }))),
      );
    const count = sentTo(phone).length;
    const arrived = await receiveForm(
      t.db,
      business,
      { submissionId: randomUUID(), name: 'Test Lead', phone, message: 'I smell gas' },
      { now },
    );
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    const client = models(() => reading({ intent: 'unclear', confidence: 0.3 }));
    await workDeskQueue(t.db, business, worker(client));
    const replies = sentTo(phone).slice(count);
    expect(replies.map((message) => message.channel)).toEqual(['sms', 'sms']);
    expect(words([replies[0]!])).toBe(`${SAFETY_LINES.gas} ${ringUsLineText(business.businessPhone)}`);
    expect(replies[1]!.body).toContain('Which job is this about');
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).slice(count)).toEqual(replies);
  },
);

it('bridges an ambiguous emergency callback beside its safety reply and preserves the callback on replay', async () => {
  const phone = mobile();
  await writesIn(phone, 'Please fix my tap');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  await writesIn(phone, 'A separate fence enquiry please');
  await workDeskQueue(t.db, business, worker(models()));
  aWeekLater();
  await withBusiness(t.db, business, async (scope) => {
    await writeSetting(scope, { key: 'call.ben_e164', value: '+441632960811', by: systemActor('test') });
    await writeSetting(scope, {
      key: 'call.pool_numbers',
      value: ['+447700900996'],
      by: systemActor('test'),
    });
  });
  const voice = createFakeVoiceProvider();
  const count = sentTo(phone).length;
  const incoming = await writesIn(phone, 'Water is pouring through the ceiling. Can you ring me?');
  const client = models(() => reading({ intent: 'unclear', confidence: 0.3 }));
  await workDeskQueue(t.db, business, {
    ...worker(client),
    bridge: { voice, providers, now, publicBaseUrl: 'https://api.handy.example.invalid' },
  });
  expect(
    sentTo(phone)
      .slice(count)
      .map((message) => message.body)
      .join(' '),
  ).toContain(SAFETY_LINES.water);
  expect(
    sentTo(phone)
      .slice(count)
      .map((message) => message.body)
      .join(' '),
  ).toContain(ringUsLineText(business.businessPhone));
  expect(voice.placed).toHaveLength(1);
  expect(voice.placed[0]).toMatchObject({ to: '+441632960811' });
  const requests: boolean[] = [];
  await handleInboundTurn(t.db, business, incoming.turnId, {
    now,
    quietMs: 0,
    caseRouter: { client },
    desk: {
      handleTurn: async () => {
        throw new Error('must remain ambiguous');
      },
      clockPass: async () => {
        throw new Error('must remain ambiguous');
      },
    },
    routerReply: async (_party, _turn, _kind, _emergency, _claim, _jobs, callRequested) => {
      requests.push(!!callRequested);
    },
  });
  expect(requests).toEqual([true]);
});

// Batch 5 (the captain, 29 Oct 2026): the danger now a message reports and anger aimed at us are the
// model's judgements, with the word lists beside them adding only.
describe("the router's model judgements at the desk", () => {
  const cardsOn = async (conversationId: string) =>
    (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope)))
      .filter((e) => e.conversationId === conversationId && e.reason !== 'call_task')
      .map((e) => ({ kind: e.kind, reason: e.reason }));
  const heldFor = async (partyId: string) =>
    (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, partyId)))!.file.held;

  async function twoRecentCases(phone: string) {
    const tap = await writesIn(phone, 'Please fix my tap');
    await workDeskQueue(t.db, business, worker(models()));
    const first = (await withBusiness(t.db, business, (scope) => openCaseFileOf(scope, tap.partyId)))!;
    aWeekLater();
    await writesIn(phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    await writesIn(phone, 'More details for the first enquiry');
    await workDeskQueue(
      t.db,
      business,
      worker(models(() => reading({ intent: 'quote_followup', case_id: `case:${first.jobId}` }))),
    );
    expect(await withBusiness(t.db, business, (scope) => openCaseFilesOf(scope, tap.partyId))).toHaveLength(
      2,
    );
  }

  it.each([false, true])(
    'ambiguous model-read danger gets advice and a note for Ben, with an existing card=%s',
    async (prior) => {
      const phone = mobile();
      await twoRecentCases(phone);
      if (prior) {
        await writesIn(phone, 'I will take legal action');
        await workDeskQueue(t.db, business, worker(models(() => reading({ intent: 'unclear' }))));
      }
      const before = sentTo(phone).length;
      const arrived = await writesIn(
        phone,
        'The plug socket behind the telly has gone all black and smells hot',
      );
      const client = models(() => reading({ intent: 'unclear', danger: 'electrical' }));
      await workDeskQueue(t.db, business, worker(client));
      expect(words(sentTo(phone).slice(before))).toContain(
        `${SAFETY_LINES.electrical} ${ringUsLineText(business.businessPhone)}`,
      );
      expect((await routingOf(arrived.turnId))[0]!.payload.arguments.attachment).toBe('ambiguous');
      expect(await cardsOn(arrived.conversationId)).toContainEqual({ kind: 'held', reason: 'lead_flag' });
      const replayed: string[] = [];
      await handleInboundTurn(t.db, business, arrived.turnId, {
        now,
        quietMs: 0,
        caseRouter: { client },
        desk: {
          handleTurn: async () => {
            throw new Error('must remain ambiguous');
          },
          clockPass: async () => {
            throw new Error('must remain ambiguous');
          },
        },
        routerReply: async (_party, _turn, _kind, emergency) => {
          replayed.push(emergency?.kind ?? 'none');
        },
      });
      expect(replayed).toEqual(['electrical']);
    },
  );

  // The captain's choice on review (round 2): a flood's unchanged water line is followed by the
  // tenant's own home's stopcock, on each path that sends it.
  describe("the home's stopcock after a flood's water line", () => {
    const STOPCOCK = (where: string) => `Our file for your home has the stopcock at: "${where}".`;
    const FLOOD = 'The back bedroom ceiling is dripping fast onto the bed';
    const floodRead = (over: Record<string, unknown> = {}) =>
      models((user) => (/dripping fast/.test(user) ? reading({ danger: 'water', ...over }) : reading()));

    /** A tenant at a home whose file holds a stopcock, known to the desk from one earlier message. */
    async function aTenant(where: string, spoken = true) {
      const phone = mobile();
      const by = systemActor('test');
      await withBusiness(t.db, business, async (scope) => {
        const landlord = await addLandlord(scope, {
          by,
          createdFrom: 'staff',
          name: 'Robin Example',
          phone: mobile(),
          kind: 'landlord',
        });
        const { propertyId } = await addHome(scope, {
          by,
          createdFrom: 'staff',
          landlordId: landlord.landlordId,
          address: `${serial} Stopcock Road, Beeston, NG9 2AB`,
          tenants: [{ name: 'Sam Example', phone }],
        });
        await setHomePlace(
          scope,
          { landlordId: landlord.landlordId, propertyId, kind: 'stopcock', where, note: '', by },
          now(),
        );
      });
      if (spoken) {
        await writesIn(phone, 'Please fix my tap');
        await workDeskQueue(t.db, business, worker(models()));
      }
      return phone;
    }

    it('goes after the safety line when the model alone reads a flood in a one-case conversation', async () => {
      const phone = await aTenant('Behind the washing machine');
      const before = sentTo(phone).length;
      await writesIn(phone, FLOOD);
      await workDeskQueue(t.db, business, worker(floodRead()));
      expect(words(sentTo(phone).slice(before))).toContain(
        `${SAFETY_LINES.water} ${STOPCOCK('Behind the washing machine')}`,
      );
    });

    // The desk's emergency turn answers WhatsApp, SMS and the web form, so a flood by email is the one the
    // model's reading alone sends to the desk's safety return (the safety line, noted for Ben), or to the
    // router's escalation when a complaint is read beside it.
    it.each([
      ['the safety return for a flood the model read', {}, 'Behind the washing machine'],
      ['the escalation beside a complaint', { anger_at_us: true }, 'Behind the washing machine'],
      // The commitment guard reads the sentence's words, so the line goes alone.
      ['the safety return, with words the guards refuse', {}, 'Under the stairs, by the boiler warranty'],
    ])('goes after the safety line in the reply to a flood by email: %s', async (_name, over, where) => {
      const phone = await aTenant(where, false);
      const address = `tenant-${randomUUID().slice(0, 8)}@example.invalid`;
      await withBusiness(t.db, business, async (scope) => {
        const { partyId } = await partyForTypedPhone(scope, {
          by: systemActor('test'),
          createdFrom: 'staff',
          name: 'Sam Example',
          phone,
        });
        await addIdentifier(scope, {
          partyId,
          address: { kind: 'email', value: address },
          source: 'staff',
          by: systemActor('test'),
        });
      });
      const emailId = `em_${randomUUID()}`;
      providers.email.inbox.set(emailId, {
        id: emailId,
        from: `Sam Example <${address}>`,
        to: [business.businessEmail],
        subject: 'Ceiling',
        text: FLOOD,
        html: null,
        headers: {},
        messageId: `<${emailId}@mail.example.invalid>`,
        attachments: [],
      });
      const arrived = await receiveEmail(t.db, business, { emailId }, { email: providers.email, now });
      if (arrived.outcome !== 'recorded') throw new Error(`the email was ${arrived.outcome}`);
      await workDeskQueue(t.db, business, worker(floodRead(over)));
      const sent = providers.email.sent.filter((m) => m.to === address);
      expect(sent).toHaveLength(1);
      const said = sent[0]!.text.replace(/\s+/g, ' ');
      if (where.includes('warranty')) {
        expect(said).toContain(SAFETY_LINES.water);
        expect(said).not.toContain('Our file for your home');
      } else expect(said).toContain(`${SAFETY_LINES.water} ${STOPCOCK(where)}`);
    });

    it("reaches the router's own reply when the flood is read against several recent cases", async () => {
      const phone = await aTenant('In the airing cupboard', false);
      await twoRecentCases(phone);
      const before = sentTo(phone).length;
      const arrived = await writesIn(phone, FLOOD);
      await workDeskQueue(t.db, business, worker(floodRead({ intent: 'unclear' })));
      expect((await routingOf(arrived.turnId))[0]!.payload.arguments.attachment).toBe('ambiguous');
      expect(words(sentTo(phone).slice(before))).toContain(
        `${SAFETY_LINES.water} ${STOPCOCK('In the airing cupboard')} ${ringUsLineText(business.businessPhone)}`,
      );
    });
  });

  it.each([true, false])('ambiguous model-read anger at us=%s gets the appropriate reply', async (anger) => {
    const phone = mobile();
    await twoRecentCases(phone);
    const before = sentTo(phone).length;
    const arrived = await writesIn(
      phone,
      anger
        ? 'Third time I have asked for that quote now. Honestly.'
        : 'My landlord is taking forever to answer about the quote',
    );
    const client = models(() => reading({ intent: 'quote_followup', anger_at_us: anger }));
    await workDeskQueue(t.db, business, worker(client));
    expect((await routingOf(arrived.turnId))[0]!.payload.arguments.attachment).toBe('ambiguous');
    const replies = sentTo(phone).slice(before);
    if (anger) {
      expect(replies.map((m) => m.body)).toEqual(bubblesOf(DEFAULT_FIXED_LINES.complaint));
      expect(await cardsOn(arrived.conversationId)).toContainEqual({
        kind: 'escalation',
        reason: 'complaint',
      });
    } else {
      expect(words(replies)).toContain('Which job is this about');
      expect(await cardsOn(arrived.conversationId)).not.toContainEqual({
        kind: 'escalation',
        reason: 'complaint',
      });
    }
    const kinds: RouterReplyKind[] = [];
    await handleInboundTurn(t.db, business, arrived.turnId, {
      now,
      quietMs: 0,
      caseRouter: { client },
      desk: {
        handleTurn: async () => {
          throw new Error('must remain ambiguous');
        },
        clockPass: async () => {
          throw new Error('must remain ambiguous');
        },
      },
      routerReply: async (_party, _turn, kind) => {
        kinds.push(kind);
      },
    });
    expect(kinds).toEqual([anger ? 'complaint' : 'question']);
  });

  it('a danger now only the model reads gets its safety line, the push to ring us and a note for Ben, and the next message is answered', async () => {
    const phone = mobile();
    const client = models((user) =>
      /all black/.test(user.split('Message:').at(-1)!)
        ? reading({ urgency: 'emergency', danger: 'electrical' })
        : reading({ danger: 'none' }),
    );
    const arrived = await writesIn(
      phone,
      'The plug socket behind the telly has gone all black and smells hot',
    );
    await workDeskQueue(t.db, business, worker(client));
    expect(words(sentTo(phone))).toBe(`${SAFETY_LINES.electrical} ${ringUsLineText(business.businessPhone)}`);
    expect(await cardsOn(arrived.conversationId)).toEqual([{ kind: 'held', reason: 'lead_flag' }]);
    expect(await heldFor(arrived.partyId)).toEqual([]);

    await writesIn(phone, "It's off at the fuse box now, the socket's the one by the window");
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).at(-1)?.body).toMatch(/postcode/);
    expect(await heldFor(arrived.partyId)).toEqual([]);
  });

  it('a follow-up the model reads as the danger already answered is answered, not given the safety line again', async () => {
    const phone = mobile();
    const client = models((user) => (/around the base/.test(user) ? reading({ danger: 'none' }) : reading()));
    const arrived = await writesIn(phone, 'Water is pouring through my kitchen ceiling');
    await workDeskQueue(t.db, business, worker(client));
    expect(words(sentTo(phone))).toBe(`${SAFETY_LINES.water} ${ringUsLineText(business.businessPhone)}`);
    const before = sentTo(phone).length;

    await writesIn(phone, "The stopcock's off. The leak is around the base of the pipe under the bath");
    await workDeskQueue(t.db, business, worker(client));
    const after = sentTo(phone).slice(before);
    expect(words(after)).not.toContain(SAFETY_LINES.water);
    expect(after.at(-1)?.body).toMatch(/postcode/);
    expect(await heldFor(arrived.partyId)).toEqual([]);
  });

  it('anger at us the model reads gets Ben’s complaint line and his card, though no word list sees it', async () => {
    const phone = mobile();
    const client = models(() => reading({ intent: 'quote_followup', anger_at_us: true }));
    const arrived = await writesIn(phone, "Third time I've asked for that quote now. Honestly.");
    await workDeskQueue(t.db, business, worker(client));
    expect(sentTo(phone).map((m) => m.body)).toEqual(bubblesOf(DEFAULT_FIXED_LINES.complaint));
    expect(await cardsOn(arrived.conversationId)).toEqual([{ kind: 'complaint', reason: 'complaint' }]);
  });
});

describe('a first contact that came from a seasonal offer (HAO-723)', () => {
  const jobOf = async (conversationId: string) =>
    t.admin<{ offer_key: string | null; events: string }>(
      `select j.offer_key, (select count(*) from events e where e.subject_id = j.id and e.type = 'job.offer_tagged')::text as events
         from jobs j join conversations c on c.business_id = j.business_id and c.job_id = j.id
        where c.id = $1`,
      [conversationId],
    );

  it('tags the job the desk opens for it, once, with its event, and leaves a contact with none untagged', async () => {
    const offerOf = async () => 'christmas-2026';
    const tagged = await receiveForm(
      t.db,
      business,
      {
        submissionId: randomUUID(),
        name: 'Offer Lead',
        phone: mobile(),
        message: 'Can you hang three shelves?',
        offer: 'christmas-2026',
      },
      { now, offerOf },
    );
    const plain = await receiveForm(
      t.db,
      business,
      {
        submissionId: randomUUID(),
        name: 'Plain Lead',
        phone: mobile(),
        message: 'Can you fix a squeaky door?',
      },
      { now },
    );
    if (tagged.outcome !== 'recorded' || plain.outcome !== 'recorded') throw new Error('not recorded');
    await workDeskQueue(t.db, business, worker(models()));
    expect(await jobOf(tagged.conversationId)).toEqual([{ offer_key: 'christmas-2026', events: '1' }]);
    expect(await jobOf(plain.conversationId)).toEqual([{ offer_key: null, events: '0' }]);
  });
});
