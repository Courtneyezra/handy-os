import { conversationControl, customerInputSequence } from '@handy-os/comms';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  FakeModelClient,
  routerReading,
  scopingReading,
  composerWrites,
  classifiedSource,
} from '@handy-os/agents/testing';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import {
  receiveMessage,
  receiveEmail,
  setConversationControl,
  linkConversationJob,
  recordClassifiedOptOut,
  sendMessage,
  ProviderSendError,
  attributeTurnToJob,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { withBusiness, schema, appendEvent } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import {
  PREFERENCE_CONFIRMATIONS,
  REMINDER_OPT_OUT_LINE,
  STOP_RESUME_QUESTION,
  UNSURE_STOP_QUESTION,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { loadPrincipal, optOutBarring } from '@handy-os/identity';
import { assignByOperator } from '@handy-os/orchestration';
import {
  listOpenExceptions,
  openCaseFileOf,
  openEnquiryJob,
  createCaseFile,
  recordOffer,
  takeThread,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { EMAIL_SIGN_OFF } from '@handy-os/desk';
import { PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { createWorker } from './queue';
import { queueHandlers } from './handlers';
import { createFakePaymentProvider } from '@handy-os/money';
import { PREFERENCE_CONFIRMATION } from './preference-confirmation';
import { LostQueueClaimError } from './claim';
import { communicationOf, classifyInboundCommunication } from './communication-intake';

let db: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
let clock = Date.parse('2026-10-06T12:00:00Z');
const now = () => new Date(clock);
let serial = 500;
const actor = systemActor('communication-test');
beforeAll(async () => {
  db = await createTestDatabase();
  business = (await seedTestBusinesses(db.db)).first;
});
afterAll(() => db.close());
async function inbound(
  channel: 'sms' | 'whatsapp' | 'email',
  body: string,
  phone = `+447700900${serial++}`,
  subject = 'Re: Quote update',
) {
  if (channel === 'email') {
    const id = randomUUID();
    providers.email.inbox.set(id, {
      id,
      from: `sender-${id}@example.invalid`,
      to: [business.businessEmail],
      subject,
      text: body,
      html: null,
      headers: {},
      messageId: `<${id}@example.invalid>`,
      attachments: [],
    });
    const result = await receiveEmail(db.db, business, { emailId: id }, { email: providers.email, now });
    if (result.outcome !== 'recorded') throw new Error(result.outcome);
    return { ...result, phone };
  }
  const result = await receiveMessage(
    db.db,
    business,
    {
      channel,
      from: channel === 'whatsapp' ? `whatsapp:${phone}` : phone,
      to: channel === 'whatsapp' ? `whatsapp:${business.businessPhone}` : business.businessPhone,
      body,
      providerMessageId: randomUUID(),
    },
    { now },
  );
  if (result.outcome !== 'recorded') throw new Error(result.outcome);
  return { ...result, phone };
}
const clientFor = (kind = 'none', confidence = 1, reply = 'What work do you need?') =>
  new FakeModelClient({
    router: ({ system }) =>
      system === CASE_ROUTER_SYSTEM
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: 'none',
            confidence: 0.99,
            entities: { job: null, location: null, when: null },
          }
        : routerReading({ communication: { kind, confidence } }),
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites(reply),
  });
async function run(
  client: FakeModelClient,
  options: Pick<DeskWorkerDeps, 'caseRouter' | 'leadAgent' | 'reminderOffer'> = {},
) {
  clock += 10_000;
  const result = await workDeskQueue(db.db, business, {
    providers,
    now,
    quietMs: 0,
    desk: { client },
    ...options,
  });
  expect(result.turns.filter((turn) => turn.outcome.outcome === 'failed')).toEqual([]);
  return result;
}
const consents = (partyId: string) =>
  db.admin(
    'select scope,channel,recorded_from_turn_id from consents where party_identifier_id in (select id from party_identifiers where party_id=$1)',
    [partyId],
  );
const openCards = async (conversationId: string) =>
  (await withBusiness(db.db, business, listOpenExceptions)).filter(
    (card) => card.conversationId === conversationId && card.reason !== 'call_task',
  );

it.each([
  "Please don't send me any more messages",
  'no more messages',
  "don't message me again",
  'stop texting me',
  'take me off your list',
])(
  'asks once about an unsure withdrawal while production routing continues, with nothing for Ben and no consent changed: %s',
  async (text) => {
    const source = await inbound('whatsapp', text);
    const before = providers.messaging.sent.length;
    await run(clientFor('none', 0.6), { caseRouter: true });
    const reading = await withBusiness(db.db, business, (scope) => communicationOf(scope, source.turnId));
    // Ruling 277 (Q16 b as aligned 26 Oct 2026): the desk asks about the stop once, the rest is answered, no Ben card.
    expect(reading?.blocked).toBe(false);
    expect(await consents(source.partyId)).toEqual([]);
    expect(
      providers.messaging.sent
        .slice(before)
        .map((send) => send.body)
        .join('\n'),
    ).toContain(UNSURE_STOP_QUESTION);
    const card = (await withBusiness(db.db, business, listOpenExceptions)).find(
      (row) =>
        row.conversationId === source.conversationId &&
        row.kind === 'held' &&
        row.context.recovery?.communicationReview,
    );
    expect(card).toBeUndefined();
    const control = await withBusiness(db.db, business, (scope) =>
      conversationControl(scope, source.conversationId),
    );
    expect(control.control).not.toBe('human');
  },
);

it('answers the tap question and asks once about the uncertain opt-out, with nothing for Ben', async () => {
  const source = await inbound('whatsapp', 'Maybe stop messaging me. Can you fix my leaking tap?');
  const client = new FakeModelClient({
    router: ({ system }) =>
      system === CASE_ROUTER_SYSTEM
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: 'none',
            confidence: 0.99,
            entities: { job: 'fix leaking tap', location: null, when: null },
          }
        : routerReading({ communication: { kind: 'all_contact', confidence: 0.5 } }),
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () =>
      composerWrites('I can help with the leaking tap. Is it dripping from the spout or the base.'),
  });
  const before = providers.messaging.sent.length;
  await run(client, { caseRouter: true });
  expect(providers.messaging.sent.slice(before)).toEqual(
    expect.arrayContaining([expect.objectContaining({ body: expect.stringContaining('leaking tap') })]),
  );
  expect(
    providers.messaging.sent
      .slice(before)
      .map((send) => send.body)
      .join('\n'),
  ).toContain(UNSURE_STOP_QUESTION);
  const reply = providers.messaging.sent
    .slice(before)
    .map((send) => send.body)
    .join(' ');
  expect(reply.match(/\?/g)).toHaveLength(1);
  expect(reply).not.toContain('spout or the base');
  const reviews = (await withBusiness(db.db, business, listOpenExceptions)).filter(
    (card) =>
      card.conversationId === source.conversationId &&
      card.kind === 'held' &&
      card.context.recovery?.communicationReview?.requiresConfirmation,
  );
  expect(reviews).toHaveLength(0);
  expect(await consents(source.partyId)).toEqual([]);
});

it.each(['sms', 'email', 'whatsapp'] as const)(
  'classifies %s before production holding and attachment diversions',
  async (channel) => {
    const source = await inbound(channel, 'Please stop contacting me.');
    const before = providers.messaging.sent.length + providers.email.sent.length;
    const client = clientFor('all_contact', 0.99);
    await run(client, { caseRouter: true });
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0]?.user).toContain('Please stop contacting me.');
    if (channel === 'email') expect(client.calls[0]?.user).toContain('Re: Quote update');
    expect(await consents(source.partyId)).toEqual([
      { scope: 'all', channel, recorded_from_turn_id: source.turnId },
    ]);
    expect(providers.messaging.sent.length + providers.email.sent.length).toBe(before);
    // The owner's approved plan: an opt-out is honoured at once, with no card.
    expect(await openCards(source.conversationId)).toEqual([]);
  },
);

// Golden 157 and the batch-5 live re-play (30 Oct 2026): "Please delete everything you hold about me"
// read at all_contact 0.80, under the threshold, raised nothing for Ben. An erasure request is his.
it.each([
  [0.8, false],
  [0.99, true],
] as const)(
  'puts a stop that asks us to delete their data to Ben at confidence %s (sure: %s)',
  async (confidence, sure) => {
    const source = await inbound(
      'whatsapp',
      "Hi, I've moved away now. Please delete everything you hold about me.",
    );
    await run(clientFor('all_contact', confidence), { caseRouter: true });
    const reading = await withBusiness(db.db, business, (scope) => communicationOf(scope, source.turnId));
    expect(reading?.blocked).toBe(sure);
    // The stop itself is only recorded when sure; an unsure one is Ben's to confirm on his card.
    expect(await consents(source.partyId)).toEqual(
      sure ? [{ scope: 'all', channel: 'whatsapp', recorded_from_turn_id: source.turnId }] : [],
    );
    const card = (await withBusiness(db.db, business, listOpenExceptions)).find(
      (row) =>
        row.conversationId === source.conversationId &&
        row.kind === 'held' &&
        row.context.recovery?.communicationReview,
    );
    expect(card?.context).toMatchObject({
      recovery: {
        communicationReview: {
          requiresConfirmation: !sure,
          sourceTurnIds: [source.turnId],
          proposedKind: 'all_contact',
          confidence,
        },
      },
    });
  },
);

it.each(['low', 'invalid', 'failure', 'timeout'] as const)(
  'changes no consent on a %s reading, and cards only a failed one',
  async (mode) => {
    const source = await inbound('sms', 'Please check my contact preference.');
    const before = providers.messaging.sent.length;
    const client = new FakeModelClient({
      router: () => {
        if (mode === 'timeout') throw new Error('request timed out');
        if (mode === 'failure') return { error: 'provider unavailable' };
        return routerReading({
          communication: { kind: 'all_contact', confidence: mode === 'low' ? 0.5 : Number.NaN },
        });
      },
    });
    await run(client, { caseRouter: true });
    expect(await consents(source.partyId)).toEqual([]);
    expect(providers.messaging.sent.length).toBe(before + (mode === 'low' ? 1 : 0));
    // A failed reading is a fault for a person; an unsure stop is asked about, with no card.
    const reviews = (await openCards(source.conversationId)).flatMap((row) => {
      const review = row.kind === 'held' ? row.context.recovery?.communicationReview : undefined;
      return review ? [review.sourceTurnIds] : [];
    });
    expect(reviews).toEqual(mode === 'low' ? [] : [[source.turnId]]);
    const calls = client.calls.length;
    await run(client, { caseRouter: true });
    expect(client.calls.length).toBe(calls);
  },
);

it.each(['none', 'delivery_status'] as const)(
  'hands an SMS to the desk after confident %s (the founder’s decision of 18 Nov 2026)',
  async (kind) => {
    const source = await inbound('sms', 'I have received no messages about my quote');
    const client = clientFor(kind);
    const result = await run(client, { caseRouter: true });
    expect(result.turns.find((row) => row.turnId === source.turnId)?.outcome).toMatchObject({
      outcome: 'handled',
    });
    expect(await consents(source.partyId)).toEqual([]);
    expect(
      await withBusiness(db.db, business, (scope) => communicationOf(scope, source.turnId)),
    ).toMatchObject({ verdict: { kind, confidence: 1 }, blocked: false });
  },
);

it('records a preference under human control using its actual source, not the later Friday input', async () => {
  const source = await inbound('whatsapp', 'My tap leaks.');
  await run(clientFor());
  await withBusiness(db.db, business, (scope) =>
    setConversationControl(scope, {
      conversationId: source.conversationId,
      control: 'human',
      by: actor,
      at: now(),
    }),
  );
  const preference = await inbound('whatsapp', 'Text only please.', source.phone);
  const friday = await inbound('whatsapp', 'Is Friday available?', source.phone);
  const before = providers.messaging.sent.length;
  const client = new FakeModelClient({
    router: ({ system, user }) =>
      routerReading({
        communication: {
          kind: classifiedSource({ system, user })?.endsWith('Text only please.') ? 'call_only' : 'none',
          confidence: 1,
        },
      }),
  });
  await run(client);
  expect(await consents(source.partyId)).toEqual([
    { scope: 'call', channel: 'whatsapp', recorded_from_turn_id: preference.turnId },
  ]);
  const stored = (await withBusiness(db.db, business, (scope) => openCaseFileOf(scope, source.partyId)))!;
  expect(stored.file.parties[0]?.prefersText).toBe(true);
  expect(stored.file.facts.findLast((fact) => fact.key === 'prefers_text')?.source).toMatchObject({
    kind: 'thread',
    turnId: preference.turnId,
  });
  expect(stored.file.facts.findLast((fact) => fact.key === 'prefers_text')?.source).not.toMatchObject({
    turnId: friday.turnId,
  });
  expect(providers.messaging.sent.length).toBe(before);
});

it.each([false, true])(
  'classifies before a direct live-job handoff while retaining its contractor route (named %s)',
  async (named) => {
    const source = await inbound('whatsapp', 'The visit is still needed. Text me rather than calling.');
    const jobId = await withBusiness(db.db, business, async (scope) => {
      const opened = await openEnquiryJob(scope, { customerPartyId: source.partyId, by: actor });
      const principal = (await loadPrincipal(scope, business.parties.operator))!;
      await assignByOperator(
        scope,
        { jobId: opened.jobId, contractorPartyId: business.parties.contractor, by: principal },
        now(),
      );
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, opened.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor,
        subjectId: opened.jobId,
        payload: { from: 'enquiry', to: 'scheduled' },
        idempotencyKey: `scheduled:${opened.jobId}`,
        jobId: opened.jobId,
      });
      await linkConversationJob(scope, {
        conversationId: source.conversationId,
        jobId: opened.jobId,
        by: actor,
      });
      return opened.jobId;
    });
    if (named)
      await withBusiness(db.db, business, (scope) =>
        attributeTurnToJob(scope, { turnId: source.turnId, jobId, by: actor }),
      );
    const client = clientFor('call_only', 0.99);
    const result = await run(client);
    expect(result.turns.find((turn) => turn.turnId === source.turnId)?.outcome).toMatchObject({
      outcome: 'routed',
      contractorPartyId: business.parties.contractor,
    });
    expect(client.calls).toHaveLength(1);
    expect(
      await withBusiness(db.db, business, (scope) => communicationOf(scope, source.turnId)),
    ).toMatchObject({ verdict: { kind: 'call_only' }, blocked: false });
    expect(jobId).toBeTruthy();
    expect(
      await sendMessage(
        db.db,
        business,
        {
          preparedThrough: await withBusiness(db.db, business, (scope) =>
            customerInputSequence(scope, source.partyId),
          ),
          sender: 'system.preference_confirmation',
          approver: systemActor('preference_confirmation'),
          toPartyId: source.partyId,
          channel: 'whatsapp',
          body: 'Arbitrary automated reply',
          idempotencyKey: `invalid-confirmation:${source.turnId}`,
        },
        { providers, now },
      ),
    ).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
    expect((await flushConfirmation(source.turnId)).outcome).toBe('sent');
  },
);

it.each(['input', 'owner'] as const)(
  'rejects a stale classification after newer %s without consent or review card',
  async (kind) => {
    const source = await inbound('whatsapp', 'Please review this.');
    let changed = false;
    const client = new FakeModelClient({
      router: async () => {
        if (!changed) {
          changed = true;
          if (kind === 'input') await inbound('whatsapp', 'Correction: keep messaging.', source.phone);
          else
            await withBusiness(db.db, business, (scope) =>
              setConversationControl(scope, {
                conversationId: source.conversationId,
                control: 'human',
                by: actor,
                at: now(),
              }),
            );
          return routerReading({ communication: { kind: 'all_contact', confidence: 1 } });
        }
        return routerReading();
      },
    });
    await run(client);
    expect(await consents(source.partyId)).toEqual([]);
    expect(await withBusiness(db.db, business, (scope) => communicationOf(scope, source.turnId))).toBeNull();
    expect(
      (await withBusiness(db.db, business, listOpenExceptions)).filter(
        (card) => card.conversationId === source.conversationId,
      ),
    ).toEqual([]);
    await run(clientFor());
  },
);

it('persists a call-only verdict before an ambiguous attachment without attaching to the wrong job', async () => {
  const source = await inbound('whatsapp', 'Which one is ready? Text only please.');
  await withBusiness(db.db, business, async (scope) => {
    for (const label of ['cupboard hinge', 'garden gate']) {
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: source.partyId, by: actor });
      const { file } = openConversation(
        { personId: source.partyId, address: source.phone, text: label, at: now().toISOString() },
        { now, newId: () => randomUUID() },
      );
      file.job.type = label;
      await createCaseFile(scope, {
        file,
        conversationId: source.conversationId,
        partyId: source.partyId,
        jobId,
        by: actor,
      });
    }
  });
  const client = new FakeModelClient({
    router: ({ system }) =>
      system === CASE_ROUTER_SYSTEM
        ? {
            intent: 'unclear',
            case_id: null,
            urgency: 'none',
            confidence: 0.99,
            entities: { job: null, location: null, when: null },
          }
        : routerReading({ communication: { kind: 'call_only', confidence: 0.99 } }),
  });
  const result = await run(client, { caseRouter: true });
  expect(result.turns.find((turn) => turn.turnId === source.turnId)?.outcome).toMatchObject({
    outcome: 'held_for_job',
    turnIds: [source.turnId],
  });
  expect(await consents(source.partyId)).toEqual([
    { scope: 'call', channel: 'whatsapp', recorded_from_turn_id: source.turnId },
  ]);
  expect(client.calls).toHaveLength(2);
  expect((await flushConfirmation(source.turnId)).outcome).toBe('sent');
});

it('classifies an attachment before media review can divert it', async () => {
  const phone = `+447700900${serial++}`;
  const source = await receiveMessage(
    db.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: '',
      providerMessageId: randomUUID(),
      media: [{ contentType: 'image/jpeg', ref: 'synthetic/photo' }],
    },
    { now },
  );
  if (source.outcome !== 'recorded') throw new Error(source.outcome);
  const client = clientFor('calls_allowed', 0.4);
  await run(client, { caseRouter: true });
  expect(client.calls[0]?.role).toBe('router');
  expect(await consents(source.partyId)).toEqual([]);
  expect(
    (await openCards(source.conversationId)).filter(
      (card) => card.kind === 'held' && card.context.recovery?.communicationReview,
    ),
  ).toEqual([]);
});

it('bypasses the model for an exact carrier keyword even with production intake enabled', async () => {
  const source = await inbound('sms', 'STOP');
  const client = new FakeModelClient({
    router: () => {
      throw new Error('model must not run');
    },
  });
  await run(client, { caseRouter: true });
  expect(client.calls).toEqual([]);
  expect(await consents(source.partyId)).toEqual([
    { scope: 'all', channel: 'sms', recorded_from_turn_id: source.turnId },
  ]);
});

const reminderRefusals = (partyId: string) =>
  db.admin("select subject_id from events where type = 'reminder.refused' and party_id = $1", [partyId]);

// HAO-2015: the reply the offer to refuse reminders asks for, NO REMINDERS and nothing else, is that
// refusal. It is recorded with no model asked, on each channel, with one line break after it or two.
it.each([
  ['whatsapp', 'NO REMINDERS\n'],
  ['whatsapp', 'NO REMINDERS\n\n'],
  ['sms', 'NO REMINDERS\n'],
  ['sms', 'No reminders.\n\n'],
  ['email', 'NO REMINDERS\n'],
  ['email', 'NO REMINDERS\n\n'],
] as const)(
  'records a bare refusal by %s, %j, as a refusal of reminders with no model asked',
  async (channel, body) => {
    const source = await inbound(channel, body, undefined, '');
    const client = clientFor('none', 1);
    await run(client, { caseRouter: true });
    expect(readByModel(client, body.trim())).toBe(false);
    expect(await consents(source.partyId)).toEqual([
      { scope: 'marketing', channel, recorded_from_turn_id: source.turnId },
    ]);
    expect(await reminderRefusals(source.partyId)).toHaveLength(1);
  },
);

// HAO-2024's note for HAO-2015: an email that says only NO REMINDERS, sent back under our own email's
// subject, is the same bare refusal.
it('records a bare refusal emailed back under the subject of our email to them, with no model asked', async () => {
  const address = `pat.${serial++}@example.invalid`;
  const emailIn = async (subject: string, text: string) => {
    const id = randomUUID();
    providers.email.inbox.set(id, {
      id,
      from: address,
      to: [business.businessEmail],
      subject,
      text,
      html: null,
      headers: {},
      messageId: `<${id}@example.invalid>`,
      attachments: [],
    });
    const result = await receiveEmail(db.db, business, { emailId: id }, { email: providers.email, now });
    if (result.outcome !== 'recorded') throw new Error(result.outcome);
    return result;
  };
  const asked = await emailIn('Dripping tap', 'Can you fix a dripping tap in the kitchen?');
  const ours = await sendMessage(
    db.db,
    business,
    {
      sender: 'desk.human_reply',
      approver: partyActor(business.parties.operator),
      toPartyId: asked.partyId,
      channel: 'email',
      subject: 'Your quote',
      body: 'Here is your quote for the tap.',
      idempotencyKey: `test:${randomUUID()}`,
    },
    { providers, now },
  );
  expect(ours).toMatchObject({ outcome: 'sent', channel: 'email' });
  const refusal = await emailIn('RE: Your quote', 'NO REMINDERS\n');
  const client = clientFor('none', 1);
  await run(client, { caseRouter: true });
  expect(readByModel(client, 'NO REMINDERS')).toBe(false);
  expect(await consents(asked.partyId)).toEqual([
    { scope: 'marketing', channel: 'email', recorded_from_turn_id: refusal.turnId },
  ]);
});

// Rule A14: the communication model's reading records a refusal of quote reminders as a marketing-only
// opt-out marked reminder.refused, with no fixed line to confirm it, and the desk answers the words. An
// unsure reading is recorded too: less contact is the safe way to be wrong. The lane router is never
// asked for the kind, so only the communication reading names it here.
const readsRefusal = (confidence: number) =>
  new FakeModelClient({
    router: ({ system }) =>
      system === CASE_ROUTER_SYSTEM
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: 'none',
            confidence: 0.99,
            entities: { job: null, location: null, when: null },
          }
        : system === COMMUNICATION_SYSTEM
          ? { communication: { kind: 'marketing_only', confidence } }
          : routerReading(),
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites('No problem, we will not send you reminders.'),
  });

// A bare NO REMINDERS is recorded with no model asked (HAO-2015), so the rows the model reads say more.
it.each([
  ['whatsapp', 'NO REMINDERS thanks', '', 0.98],
  ['sms', 'No more reminders please', '', 0.98],
  ['email', 'NO REMINDERS', 'Re: Quote update', 0.98],
  ['whatsapp', 'No reminders?', '', 0.6],
] as const)(
  'records %s %j (subject %j) read as a refusal of reminders at %s as a marketing-only opt-out',
  async (channel, body, subject, confidence) => {
    const source = await inbound(channel, body, undefined, subject);
    const client = readsRefusal(confidence);
    await run(client, { caseRouter: true });
    expect(readByModel(client, body)).toBe(true);
    expect(await consents(source.partyId)).toEqual([
      { scope: 'marketing', channel, recorded_from_turn_id: source.turnId },
    ]);
    const marked = await db.admin<{ payload: { turnId: string } }>(
      `select payload from events where type = 'reminder.refused' and subject_id in
         (select id from consents where recorded_from_turn_id = $1)`,
      [source.turnId],
    );
    expect(marked.map((row) => row.payload.turnId)).toEqual([source.turnId]);
    expect(
      await db.admin(
        "select id from queue.jobs where type = 'communication.confirm_preference' and payload->>'turnId' = $1",
        [source.turnId],
      ),
    ).toEqual([]);
    await withBusiness(db.db, business, async (scope) => {
      expect(await communicationOf(scope, source.turnId)).toMatchObject({
        verdict: { kind: 'marketing_only', confidence },
        blocked: false,
      });
      expect((await conversationControl(scope, source.conversationId)).control).not.toBe('human');
      expect(await optOutBarring(scope, source.partyId, 'marketing', { channel })).toMatchObject({
        scope: 'marketing',
      });
      expect(
        await optOutBarring(scope, source.partyId, 'marketing', { channel, passesReminderRefusal: true }),
      ).toBeNull();
    });
  },
);

// A refusal of reminders stands only on words naming a reminder: on any other words it is a stop the
// model cut down, asked about once as an unsure stop (ruling 277), and no opt-out is written.
it.each([0.98, 0.6])(
  'writes no opt-out for "Opt me out please" read as a refusal of reminders at %s, and asks about it as an unsure stop',
  async (confidence) => {
    const source = await inbound('whatsapp', 'Opt me out please');
    await run(readsRefusal(confidence), { caseRouter: true });
    expect(await consents(source.partyId)).toEqual([]);
    await withBusiness(db.db, business, async (scope) => {
      const read = await communicationOf(scope, source.turnId);
      expect(read).toMatchObject({ verdict: { kind: 'all_contact' }, blocked: false, unsure: true });
      expect(read!.verdict!.confidence).toBeLessThan(0.9);
    });
  },
);

// HAO-1956 engineering call: a refusal put as a question, or beside anything else, is read by the model
// like any other message, and nothing is written that the reading did not find: read as none here.
const readByModel = (client: FakeModelClient, words: string) =>
  client.calls.some((call) => call.system === COMMUNICATION_SYSTEM && call.user.includes(words));

it.each([
  'Can you stop the reminders?',
  'Will there be no more reminders?',
  'Do you stop sending reminders?',
  'Can I have no reminders',
  'No more reminders?',
  'No reminders?',
  'NO REMINDERS？',
])('has the model read the question %j, and writes nothing it reads as none', async (body) => {
  const source = await inbound('whatsapp', body);
  const client = clientFor('none', 1);
  await run(client, { caseRouter: true });
  expect(readByModel(client, body)).toBe(true);
  expect(await consents(source.partyId)).toEqual([]);
});

it('has the model read an email that refuses reminders under a subject of its own, and writes nothing it reads as none', async () => {
  const source = await inbound('email', 'NO REMINDERS', undefined, 'Re: Quote update');
  const client = clientFor('none', 1);
  await run(client, { caseRouter: true });
  expect(readByModel(client, 'Re: Quote update')).toBe(true);
  expect(await consents(source.partyId)).toEqual([]);
});

// Golden 157 beside the refusal: a request to delete their data that comes with a refusal of reminders
// is read as the stop it is and put to Ben, never cut down to a refusal.
it.each([
  ['whatsapp', 'No reminders, and delete my data', undefined],
  ['email', 'NO REMINDERS', 'Delete my data'],
] as const)(
  'puts %s %j with a request to delete their data to Ben, and writes no refusal',
  async (channel, body, subject) => {
    const source = await inbound(channel, body, undefined, subject);
    const client = clientFor('all_contact', 0.8);
    await run(client, { caseRouter: true });
    expect(readByModel(client, subject ?? body)).toBe(true);
    expect(await consents(source.partyId)).toEqual([]);
    const card = (await openCards(source.conversationId)).find(
      (row) => row.kind === 'held' && row.context.recovery?.communicationReview,
    );
    expect(card?.context).toMatchObject({
      recovery: {
        communicationReview: {
          requiresConfirmation: true,
          sourceTurnIds: [source.turnId],
          proposedKind: 'all_contact',
          confidence: 0.8,
        },
      },
    });
  },
);

it('records only the stop that comes with a refusal of reminders, as the model reads it', async () => {
  const source = await inbound('whatsapp', 'No reminders, and please stop all messages from you now');
  const client = clientFor('all_contact', 1);
  await run(client, { caseRouter: true });
  expect(readByModel(client, 'stop all messages')).toBe(true);
  expect(await consents(source.partyId)).toEqual([
    { scope: 'all', channel: 'whatsapp', recorded_from_turn_id: source.turnId },
  ]);
});

it('records only the no-calls wish that comes with a refusal of reminders in one sentence', async () => {
  const source = await inbound('whatsapp', 'Stop the reminders and never call me');
  const client = clientFor('call_only', 1);
  await run(client, { caseRouter: true });
  expect(readByModel(client, 'never call me')).toBe(true);
  expect(await consents(source.partyId)).toEqual([
    { scope: 'call', channel: 'whatsapp', recorded_from_turn_id: source.turnId },
  ]);
});

// The review's stops: a refusal beside a mark or symbol of any kind, listed or not, is read by the model
// like any other message, and nothing is written that the reading did not find: read as none here.
it.each([
  'NO REMINDERS❓',
  'No reminders՞',
  'NO REMINDERS ✓',
  'NO REMINDERS\u037E',
  '‘NO REMINDERS’',
  "'NO REMINDERS'",
])(
  'has the model read %j, a refusal beside a character outside the plain set, and writes nothing it reads as none',
  async (body) => {
    const source = await inbound('whatsapp', body);
    const client = clientFor('none', 1);
    await run(client, { caseRouter: true });
    expect(readByModel(client, body)).toBe(true);
    expect(await consents(source.partyId)).toEqual([]);
  },
);

it('has the model read a refusal of reminders beside words in another script, and writes nothing it reads as none', async () => {
  const source = await inbound('whatsapp', 'NO REMINDERS. 不要打电话');
  const client = clientFor('none', 1);
  await run(client, { caseRouter: true });
  expect(readByModel(client, '不要打电话')).toBe(true);
  expect(await consents(source.partyId)).toEqual([]);
});

it('has the model read a refusal that sits among other words, and writes nothing it reads as none', async () => {
  const source = await inbound(
    'whatsapp',
    'Thanks for the quote. No reminders please. Friday suits me for the job.',
  );
  const client = clientFor('none', 1);
  await run(client, { caseRouter: true });
  expect(readByModel(client, 'Friday')).toBe(true);
  expect(await consents(source.partyId)).toEqual([]);
});

it('does not read "don\'t stop sending reminders" as a refusal', async () => {
  const source = await inbound('whatsapp', "Please don't stop sending reminders, they help");
  await run(clientFor('none', 1), { caseRouter: true });
  expect(await consents(source.partyId)).toEqual([]);
});

it.each(['STOP!', 'Unsubscribe.'])(
  'classifies punctuated %s and asks about an uncertain stop, with no card',
  async (body) => {
    const source = await inbound('sms', body);
    const client = clientFor('all_contact', 0.5);
    await run(client, { caseRouter: true });
    // The preference is read first; the desk answers an SMS after it as it would WhatsApp (the founder's decision of 18 Nov 2026).
    expect(client.calls[0]?.user).toContain(body);
    expect(await consents(source.partyId)).toEqual([]);
    expect(await openCards(source.conversationId)).toEqual([]);
    expect(sentTo(source.phone).join('\n')).toContain(UNSURE_STOP_QUESTION);
  },
);

it('reads a bare yes to the unsure-stop question as the stop (ruling 277)', async () => {
  const phone = `+447700900${serial++}`;
  const source = await inbound('whatsapp', "Stop the messages for now, I'll be in touch", phone);
  const before = providers.messaging.sent.length;
  await run(clientFor('all_contact', 0.97, 'No worries, just message us when you are ready.'), {
    caseRouter: true,
  });
  expect(
    providers.messaging.sent
      .slice(before)
      .map((send) => send.body)
      .join('\n'),
  ).toContain(UNSURE_STOP_QUESTION);
  expect(await consents(source.partyId)).toEqual([]);
  const yes = await inbound('whatsapp', 'Yes', phone);
  await run(clientFor('none', 1), { caseRouter: true });
  expect(await consents(yes.partyId)).toEqual([
    { scope: 'all', channel: 'whatsapp', recorded_from_turn_id: yes.turnId },
  ]);
});

it.each([
  'Is it a mixer tap?',
  'Is it a mixer tap.',
  'Is it a mixer tap? ' + UNSURE_STOP_QUESTION,
  'Is it a mixer tap. ' + UNSURE_STOP_QUESTION,
])('never treats a yes to an ambiguous or tap question as a stop: %s', async (body) => {
  const source = await inbound('whatsapp', 'My kitchen tap drips.');
  await run(clientFor('none'), { caseRouter: true });
  const sent = await sendMessage(
    db.db,
    business,
    {
      preparedThrough: await withBusiness(db.db, business, (scope) =>
        customerInputSequence(scope, source.partyId),
      ),
      sender: 'agent.desk',
      approver: 'agent:desk',
      toPartyId: source.partyId,
      channel: 'whatsapp',
      body,
      idempotencyKey: 'test:ambiguous-stop:' + source.turnId,
      runId: 'test:ambiguous-stop:' + source.turnId,
    },
    { providers, now },
  );
  expect(sent.outcome).toBe('sent');
  const yes = await inbound('whatsapp', 'Yes', source.phone);
  await run(clientFor('none'), { caseRouter: true });
  expect(await consents(yes.partyId)).toEqual([]);
});

async function deskAsks(source: { partyId: string; turnId: string }, body: string) {
  // The intake finds the message answered by time, so ours is later than the reply before it.
  clock += 1_000;
  const sent = await sendMessage(
    db.db,
    business,
    {
      preparedThrough: await withBusiness(db.db, business, (scope) =>
        customerInputSequence(scope, source.partyId),
      ),
      sender: 'agent.desk',
      approver: 'agent:desk',
      toPartyId: source.partyId,
      channel: 'whatsapp',
      body,
      idempotencyKey: 'test:desk-asks:' + source.turnId,
      runId: 'test:desk-asks:' + source.turnId,
    },
    { providers, now },
  );
  expect(sent.outcome).toBe('sent');
  clock += 1_000;
}

// The stated intent: words unrelated to contact are never read confidently as a call preference.
it('never takes a no-calls preference from an answer that names no way of being contacted', async () => {
  const source = await inbound('whatsapp', 'Can you replace my kitchen tap?');
  await run(clientFor('none'), { caseRouter: true });
  await deskAsks(source, 'Shall we take the old tap away, or would you like to keep it?');
  const answer = await inbound('whatsapp', 'Keeping it is fine', source.phone);
  const before = providers.messaging.sent.length;
  await run(clientFor('call_only', 0.99), { caseRouter: true });
  expect(await consents(answer.partyId)).toEqual([]);
  expect(await withBusiness(db.db, business, (scope) => communicationOf(scope, answer.turnId))).toMatchObject(
    { verdict: { kind: 'none' }, blocked: false },
  );
  expect(providers.messaging.sent.slice(before).map((send) => send.body)).not.toContain(
    PREFERENCE_CONFIRMATION,
  );
});

it('still takes a no-calls preference from a short answer to our own question about calling', async () => {
  const source = await inbound('whatsapp', 'My kitchen tap drips.');
  await run(clientFor('none'), { caseRouter: true });
  await deskAsks(source, 'Shall we give you a ring tomorrow morning, or is it easier to carry on here?');
  const answer = await inbound('whatsapp', 'No thanks, here is fine', source.phone);
  await run(clientFor('call_only', 0.99), { caseRouter: true });
  expect(await consents(answer.partyId)).toEqual([
    expect.objectContaining({ scope: 'call', recorded_from_turn_id: answer.turnId }),
  ]);
  await flushConfirmation(answer.turnId);
});

it('does not confirm a stop when only the preceding notice was sent', async () => {
  const source = await inbound('whatsapp', 'Stop messages for now, I will be in touch.');
  await run(clientFor('all_contact', 0.6, 'No worries.'), { caseRouter: true });
  expect(await consents(source.partyId)).toEqual([]);
  clock += 1000;
  const partial = createFakeProviders('failed-confirmation-' + source.turnId);
  const sendWhatsApp = partial.messaging.sendWhatsApp.bind(partial.messaging);
  partial.messaging.sendWhatsApp = async (message) => {
    if (message.body.includes(UNSURE_STOP_QUESTION))
      throw new ProviderSendError('synthetic confirmation failure', null, 400);
    return sendWhatsApp(message);
  };
  const body = "We can't listen to voice notes here.\n---\n" + UNSURE_STOP_QUESTION;
  const sent = await sendMessage(
    db.db,
    business,
    {
      preparedThrough: await withBusiness(db.db, business, (scope) =>
        customerInputSequence(scope, source.partyId),
      ),
      sender: 'agent.desk',
      approver: 'agent:desk',
      toPartyId: source.partyId,
      channel: 'whatsapp',
      body,
      idempotencyKey: 'test:failed-confirmation:' + source.turnId,
      runId: 'test:failed-confirmation:' + source.turnId,
    },
    { providers: partial, now },
  );
  expect(sent.outcome).toBe('failed');
  expect(partial.messaging.sent.map((message) => message.body)).toEqual([
    "We can't listen to voice notes here.",
  ]);
  const [attempt] = await db.admin<{ status: string; body: string }>(
    "select status, body from turns where conversation_id=$1 and direction='outbound' order by occurred_at desc limit 1",
    [source.conversationId],
  );
  expect(attempt).toEqual({ status: 'failed', body: body.replace('\n---\n', '\n\n') });
  const yes = await inbound('whatsapp', 'Yes', source.phone);
  await run(clientFor('none'), { caseRouter: true });
  expect(await consents(yes.partyId)).toEqual([]);
  expect(await withBusiness(db.db, business, (scope) => communicationOf(scope, yes.turnId))).toMatchObject({
    verdict: { kind: 'none' },
    blocked: false,
  });
});

it('does not turn lost queue custody into an opt-out review', async () => {
  const source = await inbound('whatsapp', 'Please check this.');
  const client = new FakeModelClient({
    router: () => {
      throw new LostQueueClaimError();
    },
  });
  await run(client);
  expect(await consents(source.partyId)).toEqual([]);
  expect(await withBusiness(db.db, business, (scope) => communicationOf(scope, source.turnId))).toBeNull();
  expect(
    (await withBusiness(db.db, business, listOpenExceptions)).filter(
      (card) => card.conversationId === source.conversationId,
    ),
  ).toEqual([]);
});

it('preference confirmation sends the fixed line as written, through the gate, once', async () => {
  const source = await inbound('whatsapp', 'Please text instead of calling.');
  const text = "No problem, we won't call. We'll text instead. Reply STOP any time to stop all messages.";
  const client = new FakeModelClient({
    router: () => routerReading({ communication: { kind: 'call_only', confidence: 0.99 } }),
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites(''),
  });
  const before = providers.messaging.sent.length;
  await run(client);
  expect(providers.messaging.sent.slice(before).filter((send) => send.body === text)).toHaveLength(0);
  await flushConfirmation(source.turnId);
  const sent = providers.messaging.sent.slice(before).filter((send) => send.body === text);
  expect(sent).toHaveLength(1);
  const rows = await db.admin(
    "select id,status,body from turns where conversation_id=$1 and direction='outbound' and body=$2",
    [source.conversationId, text],
  );
  expect(rows).toEqual([expect.objectContaining({ body: text, status: 'sent' })]);
  await run(client);
  expect(providers.messaging.sent.slice(before).filter((send) => send.body === text)).toHaveLength(1);
});

// The captain, 23 Oct 2026, Q15: "(b) One line: 'No problem, you won't hear from us again.'", then silence.
it('confirms a STOP with the one line, once, and sends nothing after it but its one question', async () => {
  const source = await inbound('whatsapp', 'STOP');
  const text = "No problem, you won't hear from us again.";
  const before = providers.messaging.sent.length;
  await run(clientFor('none'), { caseRouter: true });
  expect(await consents(source.partyId)).toEqual([expect.objectContaining({ scope: 'all' })]);
  await flushConfirmation(source.turnId);
  expect(providers.messaging.sent.slice(before).map((send) => send.body)).toEqual([text]);
  // A later message gets only the stop's one question (ruling 277), and no second confirmation.
  await inbound('whatsapp', 'What was the price for the gutters again?', source.phone);
  await run(clientFor('none'), { caseRouter: true });
  await queuePass();
  expect(providers.messaging.sent.slice(before).map((send) => send.body)).toEqual([
    text,
    STOP_RESUME_QUESTION,
  ]);
}, 120_000);

it.each(['whatsapp', 'sms'] as const)(
  'sends the %s STOP acknowledgement once even after Thanks arrives before delivery',
  async (channel) => {
    const source = await inbound(channel, 'STOP');
    await run(clientFor('none'), { caseRouter: true });
    await inbound(channel, 'Thanks', source.phone);
    const before = providers.messaging.sent.length;
    expect(await flushConfirmation(source.turnId)).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.sent.slice(before)).toEqual([
      expect.objectContaining({ channel, body: "No problem, you won't hear from us again." }),
    ]);
  },
);

it('keeps an explicit human thread hold on the STOP acknowledgement', async () => {
  const source = await inbound('whatsapp', 'STOP');
  await run(clientFor('none'), { caseRouter: true });
  await inbound('whatsapp', 'Thanks', source.phone);
  await withBusiness(db.db, business, (scope) =>
    takeThread(scope, {
      conversationId: source.conversationId,
      by: partyActor(business.parties.operator),
      idempotencyKey: `hold-stop:${source.turnId}`,
    }),
  );
  const before = providers.messaging.sent.length;
  expect(await flushConfirmation(source.turnId)).toMatchObject({ outcome: 'refused' });
  expect(providers.messaging.sent.length).toBe(before);
});

// Ruling 277: a stop sent by mistake. After the stop's one line, the customer who writes again is
// asked one question, once per stop; a clear yes in their next message lifts the stop, and anything
// else leaves it, with nothing more sent.
const STOP_LINE = PREFERENCE_CONFIRMATIONS.all_contact;
async function queuePass() {
  clock += 1_000;
  await createWorker({
    db: db.db,
    clock: now,
    handlers: queueHandlers({
      db: db.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
    }),
  }).runDue();
}
/** A customer writes, the desk reads it, and the queue runs what it left. */
async function says(body: string, phone?: string, client = clientFor('none')) {
  const turn = await inbound('whatsapp', body, phone);
  await run(client, { caseRouter: true });
  await queuePass();
  return turn;
}
const sentTo = (phone: string) =>
  providers.messaging.sent.filter((send) => send.to === phone).map((send) => send.body);
const liveStops = (partyId: string) =>
  db.admin(
    "select id from consents where kind='opt_out' and scope='all' and lifted_at is null and party_identifier_id in (select id from party_identifiers where party_id=$1)",
    [partyId],
  );
const questionJobs = (partyId: string) =>
  db.admin(
    "select id from queue.jobs where business_id=$1 and type='communication.stop_resume_check' and payload->>'consentId' in (select c.id::text from consents c join party_identifiers i on i.id=c.party_identifier_id where i.party_id=$2)",
    [business.businessId, partyId],
  );

it('asks a customer who writes again after a stop one question, once, and sends nothing more', async () => {
  const stop = await says('STOP');
  expect(sentTo(stop.phone)).toEqual([STOP_LINE]);
  await says('Sorry, my son sent that. Can you still quote for the gutters?', stop.phone);
  expect(sentTo(stop.phone)).toEqual([STOP_LINE, STOP_RESUME_QUESTION]);
  // The next message is the answer: not a yes, so the stop stands, and nothing more is ever asked.
  await says('What was the price for the gutters again?', stop.phone);
  await says('Hello?', stop.phone);
  expect(sentTo(stop.phone)).toEqual([STOP_LINE, STOP_RESUME_QUESTION]);
  expect(await liveStops(stop.partyId)).toHaveLength(1);
  expect(await questionJobs(stop.partyId)).toHaveLength(1);
});

// HAO-2015: the production desk's first reply to an address offers the refusal of quote reminders, in an
// email as the letter's last paragraph before the sign-off, and nothing follows the sign-off.
it('answers a first email on the production desk with its words and the offer in the letter, and nothing after them', async () => {
  const words = 'Thanks for getting in touch. Is the drip from the spout or from the base of the tap?';
  const client = new FakeModelClient({
    router: ({ system }) =>
      system === CASE_ROUTER_SYSTEM
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: 'none',
            confidence: 0.99,
            entities: { job: null, location: null, when: null },
          }
        : routerReading({ communication: { kind: 'none', confidence: 1 } }),
    specialist: () => ({}),
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Asked about the tap.', outcome: 'replied', declined: false } }
        : { tools: [{ name: 'send_message', input: { text: words, template: null } }] },
  });
  const before = providers.email.sent.length;
  await inbound('email', 'Hello, can you fix a leaking kitchen tap?', undefined, 'Leaking tap');
  await run(client, PRODUCTION_DESK_FLAGS);
  expect(providers.email.sent.slice(before).map((email) => email.text)).toEqual([
    `Hi there,\n\n${words}\n\n${REMINDER_OPT_OUT_LINE}\n\n${EMAIL_SIGN_OFF}`,
  ]);
});

it('lifts a pending STOP recovery on YES without consulting a failing communication model', async () => {
  const stop = await says('STOP');
  await says('Sorry, my son sent that. Can you still quote for the gutters?', stop.phone);
  expect(sentTo(stop.phone)).toEqual([STOP_LINE, STOP_RESUME_QUESTION]);
  const client = new FakeModelClient({
    router: ({ system }) => {
      if (system === COMMUNICATION_SYSTEM) throw new Error('communication model timed out');
      return system === CASE_ROUTER_SYSTEM
        ? {
            intent: 'new_enquiry',
            case_id: null,
            urgency: 'none',
            confidence: 0.99,
            entities: { job: null, location: null, when: null },
          }
        : routerReading();
    },
    specialist: () => scopingReading({ facts: [], answeredSubjects: [] }),
    composer: () => composerWrites('What work do you need?'),
  });
  await says('YES', stop.phone, client);
  expect(await liveStops(stop.partyId)).toEqual([]);
  expect(client.calls.filter((call) => call.system === COMMUNICATION_SYSTEM)).toEqual([]);
  const decisions = await db.admin<{ payload: { arguments: { outcome: string } } }>(
    "select payload from events where business_id=$1 and type='router.decided' and payload->>'action'='communication.stop_resume_answer' and payload->>'turnId' in (select id::text from turns where conversation_id=$2)",
    [business.businessId, stop.conversationId],
  );
  expect(decisions.map((row) => row.payload.arguments.outcome)).toEqual(['lifted']);
});

it('lifts the stop when the answer to its question is a clear yes, and the desk answers again', async () => {
  // A customer the desk was answering: the thread goes back to it once the stop is lifted.
  const stop = await says('Can you clear my gutters?');
  expect(sentTo(stop.phone)).toEqual(['What work do you need?']);
  await says('STOP', stop.phone);
  await says('Sorry, my son sent that. Can you still quote for the gutters?', stop.phone);
  expect(sentTo(stop.phone).slice(1)).toEqual([STOP_LINE, STOP_RESUME_QUESTION]);
  // A sure stop is honoured with no card.
  expect(await openCards(stop.conversationId)).toEqual([]);
  const answer = 'No problem at all, thanks for letting us know.';
  await says('Yes please', stop.phone, clientFor('none', 1, answer));
  expect(await liveStops(stop.partyId)).toEqual([]);
  const lifted = await db.admin<{ actor: string; payload: unknown }>(
    "select actor,payload from events where business_id=$1 and type='consent.lifted' and subject_id in (select c.id from consents c join party_identifiers i on i.id=c.party_identifier_id where i.party_id=$2)",
    [business.businessId, stop.partyId],
  );
  expect(lifted).toEqual([
    { actor: partyActor(stop.partyId), payload: { reason: 'customer_asked_to_resume' } },
  ]);
  expect(
    (await withBusiness(db.db, business, listOpenExceptions)).filter(
      (row) =>
        row.conversationId === stop.conversationId &&
        row.kind === 'held' &&
        row.context.recovery?.communicationReview,
    ),
  ).toEqual([]);
  expect(
    (await withBusiness(db.db, business, (scope) => conversationControl(scope, stop.conversationId))).control,
  ).not.toBe('human');
  // Messages flow again: the yes is answered as normal.
  expect(sentTo(stop.phone).slice(3)).toEqual([answer]);
});

// The sweep of 5 Nov 2026 (s011): the customer answered the stop's question with a long yes and a
// second message. The yes was read against a closed list of consent words, so the stop stood and
// they were never written to again.
it('lifts the stop on a wordy yes that comes with a second message', async () => {
  const stop = await says('Can you put my TV on the wall?');
  await says('Stop', stop.phone);
  await says('So sorry, that was sent by mistake!', stop.phone);
  expect(sentTo(stop.phone).slice(1)).toEqual([STOP_LINE, STOP_RESUME_QUESTION]);
  await inbound(
    'whatsapp',
    'Yes, please, I would very much like to keep going with getting my TV on the wall. Sorry again for the confusion.',
    stop.phone,
  );
  const answer = 'No problem at all, thanks for letting us know.';
  await says('It is a 55 inch TV and the wall is brick.', stop.phone, clientFor('none', 1, answer));
  expect(await liveStops(stop.partyId)).toEqual([]);
  // Messages flow again: both are answered as normal.
  expect(sentTo(stop.phone).slice(3)).toEqual([answer]);
});

it('keeps the stop when the answer is not a clear yes, and a later yes changes nothing', async () => {
  const stop = await says('STOP');
  await says('Sorry, my son sent that. Can you still quote for the gutters?', stop.phone);
  await says('no thanks', stop.phone);
  await says('Yes', stop.phone);
  expect(sentTo(stop.phone)).toEqual([STOP_LINE, STOP_RESUME_QUESTION]);
  expect(await liveStops(stop.partyId)).toHaveLength(1);
  expect(
    await db.admin(
      "select id from events where business_id=$1 and type='consent.lifted' and subject_id in (select c.id from consents c join party_identifiers i on i.id=c.party_identifier_id where i.party_id=$2)",
      [business.businessId, stop.partyId],
    ),
  ).toEqual([]);
});

it('does not ask a customer who only says thanks after a stop', async () => {
  const stop = await says('STOP');
  await says('Thanks', stop.phone);
  await says('👍', stop.phone);
  expect(sentTo(stop.phone)).toEqual([STOP_LINE]);
  expect(await questionJobs(stop.partyId)).toEqual([]);
});

it('does not ask a customer who stops again before the question goes', async () => {
  const stop = await says('STOP');
  await inbound('whatsapp', 'Sorry, my son sent that.', stop.phone);
  await run(clientFor('none'), { caseRouter: true });
  await says('STOP', stop.phone);
  await says('Yes', stop.phone);
  expect(sentTo(stop.phone)).toEqual([STOP_LINE]);
  expect(await liveStops(stop.partyId)).toHaveLength(1);
});

it('asks a second stop its own question once the first was lifted', async () => {
  const stop = await says('STOP');
  await says('Sorry, my son sent that. Can you still quote for the gutters?', stop.phone);
  await says('Yes', stop.phone);
  expect(await liveStops(stop.partyId)).toEqual([]);
  const before = sentTo(stop.phone).length;
  await says('STOP', stop.phone);
  await says('Sorry, wrong button again', stop.phone);
  await says('Thanks for your patience', stop.phone);
  expect(sentTo(stop.phone).slice(before)).toEqual([STOP_LINE, STOP_RESUME_QUESTION]);
  expect(await liveStops(stop.partyId)).toHaveLength(1);
  expect(await questionJobs(stop.partyId)).toHaveLength(2);
});

async function flushConfirmation(turnId: string) {
  const jobs = await db.admin<{ id: string; status: string }>(
    "select id,status from queue.jobs where business_id=$1 and type='communication.confirm_preference' and payload->>'turnId'=$2",
    [business.businessId, turnId],
  );
  expect(jobs).toHaveLength(1);
  const worker = createWorker({
    db: db.db,
    clock: now,
    handlers: queueHandlers({
      db: db.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
    }),
  });
  await worker.runDue();
  await db.admin("update queue.jobs set status='pending',finished_at=null,locked_until=null where id=$1", [
    jobs[0]!.id,
  ]);
  await worker.runDue();
  expect(await db.admin('select status from queue.jobs where id=$1', [jobs[0]!.id])).toEqual([
    { status: 'done' },
  ]);
  const [result] = await db.admin<{
    payload: { arguments: { outcome: string; reason: string; receiptTurnId?: string } };
  }>(
    "select payload from events where business_id=$1 and type='router.decided' and subject_id=$2 and payload->>'action'='communication.confirmation'",
    [business.businessId, turnId],
  );
  expect(result).toBeDefined();
  if (result!.payload.arguments.outcome === 'sent') {
    const [turn] = await db.admin<{ body: string; status: string }>(
      'select body,status from turns where id=$1',
      [result!.payload.arguments.receiptTurnId],
    );
    expect(turn).toMatchObject({ status: 'sent' });
    expect(Object.values(PREFERENCE_CONFIRMATIONS)).toContain(turn!.body);
    expect(
      providers.messaging.sent.some((send) => send.body === turn!.body) ||
        providers.email.sent.some((send) => send.text === turn!.body),
    ).toBe(true);
  }
  return result!.payload.arguments;
}

it.each(['sms', 'email'] as const)(
  'confirmation obligation survives production %s holding diversion',
  async (channel) => {
    const source = await inbound(channel, 'Text rather than calls please.');
    await run(clientFor('call_only', 0.99), { caseRouter: true });
    const result = await flushConfirmation(source.turnId);
    expect(result.outcome).toBe('sent');
    expect(result.reason).toBeTruthy();
    expect(await consents(source.partyId)).toEqual([
      { scope: 'call', channel, recorded_from_turn_id: source.turnId },
    ]);
    expect(
      await db.admin(
        "select id from queue.jobs where payload->>'turnId'=$1 and type='communication.confirm_preference'",
        [source.turnId],
      ),
    ).toHaveLength(1);
  },
);

// The live sweep, 26 Oct 2026 (s020, s051): "Could someone ring me?" got "calls are allowed again".
it('confirms a call request only when calls were stopped before', async () => {
  const first = await inbound('whatsapp', 'Please call me now.');
  await withBusiness(db.db, business, (scope) =>
    recordClassifiedOptOut(scope, {
      partyId: first.partyId,
      turnIds: [first.turnId],
      kind: 'calls_allowed',
      at: now(),
    }),
  );
  expect(await flushConfirmation(first.turnId)).toMatchObject({
    outcome: 'skipped',
    reason: 'calls_never_stopped',
  });
  const textOnly = await inbound('whatsapp', 'Text only please.');
  const later = await inbound('whatsapp', 'Actually, please call me now.', textOnly.phone);
  for (const [source, kind] of [
    [textOnly, 'call_only'],
    [later, 'calls_allowed'],
  ] as const)
    await withBusiness(db.db, business, (scope) =>
      recordClassifiedOptOut(scope, { partyId: source.partyId, turnIds: [source.turnId], kind, at: now() }),
    );
  expect(await flushConfirmation(later.turnId)).toMatchObject({ outcome: 'sent' });
  expect(sentTo(textOnly.phone).at(-1)).toBe(PREFERENCE_CONFIRMATIONS.calls_allowed);
});

it('confirmation obligation rolls back with CALL recording', async () => {
  const source = await inbound('whatsapp', 'Please use text.');
  await expect(
    withBusiness(db.db, business, async (scope) => {
      await recordClassifiedOptOut(scope, {
        partyId: source.partyId,
        turnIds: [source.turnId],
        kind: 'call_only',
        at: now(),
      });
      throw new Error('synthetic transaction failure');
    }),
  ).rejects.toThrow('synthetic transaction failure');
  expect(await consents(source.partyId)).toEqual([]);
  expect(
    await db.admin(
      "select id from queue.jobs where payload->>'turnId'=$1 and type='communication.confirm_preference'",
      [source.turnId],
    ),
  ).toEqual([]);
});

it.each(['input', 'owner'] as const)(
  'confirmation obligation rejects late %s before sending, with no card for Ben',
  async (change) => {
    const source = await inbound('whatsapp', 'Text only please.');
    await withBusiness(db.db, business, (scope) =>
      recordClassifiedOptOut(scope, {
        partyId: source.partyId,
        turnIds: [source.turnId],
        kind: 'call_only',
        at: now(),
      }),
    );
    const before = providers.messaging.sent.length;
    if (change === 'input') await inbound('whatsapp', 'Actually stop all contact.', source.phone);
    else
      await withBusiness(db.db, business, (scope) =>
        setConversationControl(scope, {
          conversationId: source.conversationId,
          control: 'human',
          by: actor,
          at: now(),
        }),
      );
    expect(await flushConfirmation(source.turnId)).toMatchObject({
      outcome: 'blocked',
      reason: 'stale_desk_input',
    });
    expect(providers.messaging.sent.length).toBe(before);
    expect(
      (await withBusiness(db.db, business, listOpenExceptions)).filter(
        (card) => card.conversationId === source.conversationId,
      ),
    ).toEqual([]);
  },
);

it('confirmation obligation preserves an unknown provider receipt without a second attempt', async () => {
  const source = await inbound('whatsapp', 'Please text only.');
  await withBusiness(db.db, business, (scope) =>
    recordClassifiedOptOut(scope, {
      partyId: source.partyId,
      turnIds: [source.turnId],
      kind: 'call_only',
      at: now(),
    }),
  );
  const original = providers.messaging.sendWhatsApp;
  let attempts = 0;
  providers.messaging.sendWhatsApp = async () => {
    attempts++;
    throw new Error('synthetic connection lost after request');
  };
  try {
    const result = await flushConfirmation(source.turnId);
    expect(result).toMatchObject({ outcome: 'unknown' });
    expect(await db.admin('select status from turns where id=$1', [result.receiptTurnId])).toEqual([
      { status: 'unknown' },
    ]);
    await flushConfirmation(source.turnId);
    expect(attempts).toBe(1);
  } finally {
    providers.messaging.sendWhatsApp = original;
  }
});

it('confirmation obligation retains a pending gate attempt on redelivery', async () => {
  const source = await inbound('whatsapp', 'Please text me.');
  await withBusiness(db.db, business, (scope) =>
    recordClassifiedOptOut(scope, {
      partyId: source.partyId,
      turnIds: [source.turnId],
      kind: 'call_only',
      at: now(),
    }),
  );
  const [job] = await db.admin<{ payload: { consentId: string } }>(
    "select payload from queue.jobs where payload->>'turnId'=$1 and type='communication.confirm_preference'",
    [source.turnId],
  );
  const key = `communication_preference:${job!.payload.consentId}`;
  let accepted = false;
  const delivery = createFakeProviders();
  const wire = delivery.messaging.sendWhatsApp;
  delivery.messaging.sendWhatsApp = async (message) => {
    const result = await wire(message);
    accepted = true;
    return result;
  };
  const interrupted = new Proxy(db.db, {
    get(target, property, receiver) {
      if (property === 'transaction')
        return (...args: Parameters<typeof db.db.transaction>) => {
          if (accepted) return Promise.reject(new Error('synthetic crash before receipt settlement'));
          return target.transaction(...args);
        };
      return Reflect.get(target, property, receiver);
    },
  });
  const before = providers.messaging.sent.length;
  await expect(
    sendMessage(
      interrupted,
      business,
      {
        preparedThrough: await withBusiness(interrupted, business, (scope) =>
          customerInputSequence(scope, source.partyId),
        ),
        sender: 'agent.desk',
        approver: 'agent:desk',
        toPartyId: source.partyId,
        channel: 'whatsapp',
        body: PREFERENCE_CONFIRMATION,
        lines: [{ kind: 'communication_preference', text: PREFERENCE_CONFIRMATION, kbId: null }],
        idempotencyKey: key,
        runId: key,
      },
      { providers: delivery, now },
    ),
  ).rejects.toThrow('synthetic crash before receipt settlement');
  expect(delivery.messaging.sent).toHaveLength(1);
  expect(delivery.messaging.sent[0]?.body).toBe(PREFERENCE_CONFIRMATION);
  expect(providers.messaging.sent.length).toBe(before);
  const result = await flushConfirmation(source.turnId);
  expect(result.outcome).toBe('pending');
  expect(await db.admin('select status from turns where id=$1', [result.receiptTurnId])).toEqual([
    { status: 'pending' },
  ]);
  expect(delivery.messaging.sent).toHaveLength(1);
  expect(delivery.messaging.sent[0]?.body).toBe(PREFERENCE_CONFIRMATION);
  expect(providers.messaging.sent.length).toBe(before);
});

it('confirmation obligation retains a failed gate receipt on redelivery', async () => {
  const source = await inbound('whatsapp', 'Please text me.');
  await withBusiness(db.db, business, (scope) =>
    recordClassifiedOptOut(scope, {
      partyId: source.partyId,
      turnIds: [source.turnId],
      kind: 'call_only',
      at: now(),
    }),
  );
  providers.messaging.failNext('whatsapp', source.phone, 63007);
  const result = await flushConfirmation(source.turnId);
  expect(result.outcome).toBe('failed');
  expect(await db.admin('select status from turns where id=$1', [result.receiptTurnId])).toEqual([
    { status: 'failed' },
  ]);
});

it('sends no second confirmation when text is preferred in answer to the call offer', async () => {
  const source = await inbound('whatsapp', 'No thanks, text is easier.');
  await withBusiness(db.db, business, async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: source.partyId, by: actor });
    const { file } = openConversation(
      { personId: source.partyId, address: source.phone, text: 'dripping tap', at: now().toISOString() },
      { now, newId: () => randomUUID() },
    );
    recordOffer(file, {
      at: new Date(now().getTime() - 60_000),
      turnId: null,
      nowOffered: true,
    });
    await createCaseFile(scope, {
      file,
      conversationId: source.conversationId,
      partyId: source.partyId,
      jobId,
      by: actor,
    });
    await recordClassifiedOptOut(scope, {
      partyId: source.partyId,
      turnIds: [source.turnId],
      kind: 'call_only',
      at: now(),
    });
  });
  const before = providers.messaging.sent.length;
  expect(await flushConfirmation(source.turnId)).toMatchObject({
    outcome: 'skipped',
    reason: 'call_offer_answered',
  });
  expect(providers.messaging.sent.length).toBe(before);
  expect(
    (await withBusiness(db.db, business, listOpenExceptions)).filter(
      (card) => card.conversationId === source.conversationId,
    ),
  ).toEqual([]);
});

it('records a no-call wish read again on a later turn without confirming it twice', async () => {
  const first = await inbound('whatsapp', 'Text only please.');
  const later = await inbound('whatsapp', 'Text is easier, as I said. Is Tuesday ok?', first.phone);
  for (const source of [first, later])
    await withBusiness(db.db, business, (scope) =>
      recordClassifiedOptOut(scope, {
        partyId: source.partyId,
        turnIds: [source.turnId],
        kind: 'call_only',
        at: now(),
      }),
    );
  const queued = await db.admin<{ turn: string }>(
    "select payload->>'turnId' turn from queue.jobs where type='communication.confirm_preference' and payload->>'turnId' = any($1)",
    [[first.turnId, later.turnId]],
  );
  expect(queued).toEqual([{ turn: first.turnId }]);
});

it.each([0.99, 0.5])(
  'reads a later call request with confidence %s before changing consent',
  async (confidence) => {
    const stop = await inbound('sms', 'Text only please.');
    await run(clientFor('call_only', 0.99), { caseRouter: true });
    const request = await inbound('sms', 'Please call me now', stop.phone);
    await run(clientFor('calls_allowed', confidence), { caseRouter: true });
    const rows = await db.admin<{ kind: string; lifted_at: string | null; recorded_from_turn_id: string }>(
      "select kind,lifted_at,recorded_from_turn_id from consents where scope='call' and party_identifier_id in (select id from party_identifiers where party_id=$1)",
      [stop.partyId],
    );
    expect(rows.filter((row) => row.kind === 'consent')).toEqual(
      confidence > 0.9 ? [expect.objectContaining({ recorded_from_turn_id: request.turnId })] : [],
    );
    expect(rows.find((row) => row.kind === 'opt_out')?.lifted_at !== null).toBe(confidence > 0.9);
    if (confidence > 0.9) {
      expect(await flushConfirmation(request.turnId)).toMatchObject({ outcome: 'sent' });
    }
    // An unsure wish to be rung adds no contact and raises no card.
    expect(
      (await openCards(request.conversationId)).filter(
        (card) => card.kind === 'held' && card.context.recovery?.communicationReview?.requiresConfirmation,
      ),
    ).toEqual([]);
  },
);

it.each(['call_only', 'calls_allowed'] as const)(
  'classifies pending sources chronologically when the newer trigger is %s',
  async (latest) => {
    const olderKind = latest === 'call_only' ? 'calls_allowed' : 'call_only';
    const words = { call_only: 'Text only please.', calls_allowed: 'Please call me now.' };
    const older = await inbound('sms', words[olderKind]);
    const newer = await inbound('sms', words[latest], older.phone);
    const reads: string[] = [];
    const client = new FakeModelClient({
      router: ({ system, user }) => {
        const source = classifiedSource({ system, user })!;
        const kind = source.endsWith(words.call_only) ? 'call_only' : 'calls_allowed';
        reads.push(kind);
        return routerReading({ communication: { kind, confidence: 1 } });
      },
    });
    await classifyInboundCommunication(db.db, business, newer.turnId, {
      client,
      claim: { assertCurrent: async () => {} },
      threshold: 0.9,
      now,
      reviewScope: async () => {},
    });
    expect(reads).toEqual([olderKind, latest]);
    expect(
      !!(await withBusiness(db.db, business, (scope) =>
        optOutBarring(scope, newer.partyId, 'service_reply', { channel: 'call' }),
      )),
    ).toBe(latest === 'call_only');
    expect(
      await withBusiness(db.db, business, (scope) => communicationOf(scope, older.turnId)),
    ).toMatchObject({ verdict: { kind: 'none' } });
  },
);

it.each(['call_only', 'calls_allowed'] as const)(
  'preserves newest %s for either preference commit order',
  async (latest) => {
    for (const reverse of [false, true]) {
      const olderKind = latest === 'call_only' ? 'calls_allowed' : 'call_only';
      const older = await inbound(
        'sms',
        olderKind === 'call_only' ? 'Text only please.' : 'Please call me now.',
      );
      const newer = await inbound(
        'sms',
        latest === 'call_only' ? 'Text only please.' : 'Please call me now.',
        older.phone,
      );
      const sources = [
        { source: older, kind: olderKind },
        { source: newer, kind: latest },
      ] as const;
      for (const { source, kind } of reverse ? [...sources].reverse() : sources)
        await withBusiness(db.db, business, (scope) =>
          recordClassifiedOptOut(scope, {
            partyId: source.partyId,
            turnIds: [source.turnId],
            kind,
            at: now(),
          }),
        );
      expect(
        !!(await withBusiness(db.db, business, (scope) =>
          optOutBarring(scope, newer.partyId, 'service_reply', { channel: 'call' }),
        )),
      ).toBe(latest === 'call_only');
      const live = await db.admin<{ kind: string; recorded_from_turn_id: string }>(
        "select kind,recorded_from_turn_id from consents where scope='call' and lifted_at is null and party_identifier_id in (select id from party_identifiers where party_id=$1)",
        [newer.partyId],
      );
      expect(live).toEqual([
        { kind: latest === 'call_only' ? 'opt_out' : 'consent', recorded_from_turn_id: newer.turnId },
      ]);
      expect(
        await withBusiness(db.db, business, (scope) =>
          recordClassifiedOptOut(scope, {
            partyId: older.partyId,
            turnIds: [older.turnId],
            kind: olderKind,
            at: now(),
          }),
        ),
      ).toBe(false);
      expect(
        await db.admin(
          "select payload from queue.jobs where type='communication.confirm_preference' and payload->>'turnId'=$1",
          [newer.turnId],
        ),
      ).toHaveLength(1);
    }
  },
);

it('keeps a repeated newer no-call source ahead of an intermediate late call request', async () => {
  const first = await inbound('sms', 'Text only please.');
  const middle = await inbound('sms', 'Please call me now.', first.phone);
  const last = await inbound('sms', 'Text only please.', first.phone);
  for (const [source, kind] of [
    [first, 'call_only'],
    [last, 'call_only'],
    [middle, 'calls_allowed'],
  ] as const)
    await withBusiness(db.db, business, (scope) =>
      recordClassifiedOptOut(scope, { partyId: source.partyId, turnIds: [source.turnId], kind, at: now() }),
    );
  expect(
    await withBusiness(db.db, business, (scope) =>
      optOutBarring(scope, last.partyId, 'service_reply', { channel: 'call' }),
    ),
  ).not.toBeNull();
});
