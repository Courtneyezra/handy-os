/**
 * Ben writes to a customer (the approved card plan's chat change), driven as his desk drives it: whether
 * he can write, the send through the gate, and the words a card's button puts ready. His own words
 * carry no content checks and the channel's rules still apply (rulings 43, 145; ruling 34 for a shut
 * window). An embedded Postgres, the fake payment provider and fake channels: nothing is sent to
 * anybody, and everyone here is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  customerInputSequence,
  receiveMessage,
  sendMessage,
  setApprovedTemplates,
  setConversationControl,
} from '@handy-os/comms';
import { createCaseFile, loadCaseFile, releaseThread, threadHold } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  agentActor,
  API_ROUTES,
  BUSINESS_HEADER,
  partyActor,
  ConversationThreadView,
  DeskReadyWords,
  DeskSendResult,
  DeskWritingView,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  quoteLinkPath,
  systemActor,
  type DeskReadyPurpose,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addIdentifier, createStubAuthProvider, linkLogin, recordOptOut } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
} from '@handy-os/money';
import { deliverQuoteNow, recordTenantDays } from '@handy-os/quoting';
import { createApp } from './app';
import {
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
  type QuoteFixture,
} from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_first_business_test_only';
const WED = '2026-10-07';
const THU = '2026-10-08';
const TEST = systemActor('desk-writing-test');
/** The sign-in of the invented handyman who holds a job. */
const HANDYMAN_LOGIN = 'desk-writing-handyman';
/** The invented customer's number. */
const HER_PHONE = '+447700900641';

let t: TestDatabase;
let seeded: SeededBusinesses;
let payments: FakePaymentProvider;
let providers: FakeProviders;
let app: ReturnType<typeof createApp>;
let reset: () => Promise<void>;
let clock = NOW;
const minutesOn = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
}, 180_000);
afterAll(() => t.close());

beforeEach(async () => {
  await reset();
  clock = NOW;
  payments = createFakePaymentProvider({ now: () => clock });
  providers = createFakeProviders();
  app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        ben: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date(NOW.getTime() + 60 * 24 * 3_600_000),
        },
        sam: {
          provider: 'clerk',
          subject: HANDYMAN_LOGIN,
          expiresAt: new Date(NOW.getTime() + 60 * 24 * 3_600_000),
        },
      }),
      clerkWebhookSigningSecret: null,
      now: () => clock,
    },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    },
    notices: { providers, now: () => clock },
    providers,
  });
});

const asBen = { authorization: 'Bearer ben', 'content-type': 'application/json' };
const desk = (path: string, body?: unknown, headers: Record<string, string> = asBen) =>
  app.request(`${API}${path}`, {
    headers: { ...headers, [BUSINESS_HEADER]: seeded.first.businessId },
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
const pagePath = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  `${API}${QUOTE_PAGE_ROUTES[route].replace(':token', token)}`;
const customerPost = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string, body: unknown) =>
  app.request(pagePath(route, token), {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

async function quoted(handyman?: string): Promise<QuoteFixture & { handyman: string; customer: string }> {
  const sam = handyman ?? (await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW));
  const customer = handyman
    ? seeded.first.parties.customer
    : await seedFixtureCustomer(t.db, seeded.first, 'Cara Customer');
  if (!handyman)
    await withBusiness(t.db, seeded.first, (scope) =>
      addIdentifier(scope, {
        partyId: customer,
        address: { kind: 'phone_e164', value: HER_PHONE },
        source: 'test',
        by: TEST,
      }),
    );
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, customer });
  return { ...fixture, handyman: sam, customer };
}

async function startPaying(token: string): Promise<string> {
  const started = await customerPost('checkout', token, {
    day: WED,
    slot: 'am',
    paymentOption: 'deposit_then_balance',
  });
  expect(started.status).toBe(200);
  return QuoteCheckoutStarted.parse(await started.json())
    .payUrl.split('/')
    .at(-1)!;
}

async function tellOfPayment(reference: string) {
  const delivery = payments.webhookFor(reference, SECRET, clock);
  const response = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(response.status).toBe(200);
}

const readyWords = async (jobId: string, purpose: DeskReadyPurpose) => {
  const response = await desk(API_ROUTES.deskReadyWords.path.replace(':jobId', jobId), { purpose });
  expect(response.status).toBe(200);
  return DeskReadyWords.parse(await response.json());
};

/** She writes, on WhatsApp unless said, which opens her 24-hour window; the conversation it is on. */
async function customerWrites(customer: string, channel: 'whatsapp' | 'sms' = 'whatsapp'): Promise<string> {
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel,
      from: HER_PHONE,
      to: seeded.first.businessPhone,
      body: 'Morning, just checking you still have me down.',
      providerMessageId: `SM${randomUUID()}`,
    },
    { now: () => clock },
  );
  expect(arrived.outcome).toBe('recorded');
  const [row] = await t.admin<{ id: string }>('select id from conversations where party_id = $1', [customer]);
  return row!.id;
}

const writing = async (conversationId: string, jobId: string) => {
  const response = await desk(
    `${API_ROUTES.deskWriting.path.replace(':conversationId', conversationId)}?jobId=${jobId}`,
  );
  expect(response.status).toBe(200);
  return DeskWritingView.parse(await response.json());
};
const sendPath = (conversationId: string) =>
  API_ROUTES.deskSendMessage.path.replace(':conversationId', conversationId);
const send = async (conversationId: string, body: unknown) => {
  const response = await desk(sendPath(conversationId), body);
  expect(response.status).toBe(200);
  return DeskSendResult.parse(await response.json());
};
const toHer = () => providers.messaging.sent.filter((wire) => wire.to === HER_PHONE).map((wire) => wire.body);

/** The desk's record of the job's conversation, whose last message from her it holds is days old. */
async function olderCase(
  job: { jobId: string; customer: string },
  conversationId: string,
  channel: 'whatsapp' | 'sms' = 'whatsapp',
) {
  const { file } = openConversation(
    {
      personId: job.customer,
      address: HER_PHONE,
      channel,
      text: 'Can you fit a shelf?',
      at: minutesOn(-3 * 24 * 60).toISOString(),
    },
    { newId: () => randomUUID() },
  );
  await withBusiness(t.db, seeded.first, (scope) =>
    createCaseFile(scope, { file, conversationId, partyId: job.customer, jobId: job.jobId, by: TEST }),
  );
  return file.id;
}
const caseOf = async (id: string) =>
  (await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, id)))!.file;
const alsoReachedBy = (partyId: string, address: { kind: 'email' | 'phone_e164'; value: string }) =>
  withBusiness(t.db, seeded.first, (scope) =>
    addIdentifier(scope, { partyId, address, source: 'test', by: TEST }),
  );

/**
 * A customer who paid and has no day: her hold ran out, another customer took the morning, and then
 * her payment's news landed. It is 11:25 in the UK, and nothing sent so far is counted.
 */
async function paidWithNoDay() {
  const job = await quoted();
  const reference = await startPaying(job.token);
  clock = minutesOn(21);
  const other = await quoted(job.handyman);
  const quick = await startPaying(other.token);
  payments.settlePayment(quick, minutesOn(22));
  clock = minutesOn(23);
  await tellOfPayment(quick);
  payments.settlePayment(reference, minutesOn(19.5));
  clock = minutesOn(25);
  await tellOfPayment(reference);
  providers.messaging.sent.length = 0;
  return job;
}

describe('Ben’s own words', () => {
  it('go once by WhatsApp inside her window, as typed and unchecked', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    expect(await writing(conversationId, job.jobId)).toEqual({ channel: 'whatsapp', blocked: null });

    // A promise, a day and a claim no reply of the desk's own could make: his to make (ruling 43).
    const words = 'I’ll come round on Friday and sort it, we’re fully insured.';
    const press = { words, requestId: randomUUID(), jobId: job.jobId };
    const first = await send(conversationId, press);
    expect(first).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    expect(await send(conversationId, press)).toEqual(first);
    expect(toHer().filter((body) => body === words)).toHaveLength(1);

    const read = await desk(API_ROUTES.deskThread.path.replace(':conversationId', conversationId));
    const thread = ConversationThreadView.parse(await read.json());
    expect(thread.messages.filter((m) => m.body === words)).toEqual([
      expect.objectContaining({ direction: 'outbound', writer: expect.objectContaining({ kind: 'human' }) }),
    ]);
  });

  // The chat showed a message that never went as one that did.
  it('and the desk’s are marked in the chat until they have gone, and when they did not', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    const marks = async () => {
      const read = await desk(API_ROUTES.deskThread.path.replace(':conversationId', conversationId));
      return ConversationThreadView.parse(await read.json())
        .messages.filter((m) => m.direction === 'outbound')
        .map((m) => [m.body, m.undelivered ?? 'went']);
    };
    const press = (words: string) =>
      send(conversationId, { words, requestId: randomUUID(), jobId: job.jobId });
    const deskReplies = async (body: string) =>
      sendMessage(
        t.db,
        seeded.first,
        {
          sender: 'agent.desk',
          approver: agentActor('desk'),
          runId: randomUUID(),
          preparedThrough: await withBusiness(t.db, seeded.first, (scope) =>
            customerInputSequence(scope, job.customer),
          ),
          toPartyId: job.customer,
          channel: 'whatsapp',
          body,
          idempotencyKey: randomUUID(),
          jobId: job.jobId,
        },
        { providers, now: () => clock },
      );

    // His message takes the chat, and the gate refuses the desk's sends to a held thread: the desk
    // speaks again only once he hands it back.
    const handBack = () =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const by = partyActor(seeded.first.parties.operator);
        await releaseThread(scope, { conversationId, by, idempotencyKey: randomUUID() });
        // The job has a handyman, so a release leaves the chat with him; this one is about the desk's send.
        await setConversationControl(scope, { conversationId, control: 'desk', by, jobId: job.jobId });
      });
    await press('I have your key.');
    clock = minutesOn(1);
    const wire = providers.messaging.sendWhatsApp;
    let onTheWay: string[][] = [];
    providers.messaging.sendWhatsApp = async (message) => {
      providers.messaging.sendWhatsApp = wire;
      await wire(message);
      onTheWay = await marks();
      throw new Error('socket hang up');
    };
    await press('See you at nine.');
    clock = minutesOn(2);
    providers.messaging.pace = async () => providers.messaging.failNext('whatsapp', HER_PHONE, 30008);
    await handBack();
    await deskReplies('Lovely, thanks.\n---\nWhat is the postcode?');
    clock = minutesOn(3);
    await deskReplies('Morning.\n---\nAny photos?');
    clock = minutesOn(4);
    await press('The tap is fitted.');

    expect(onTheWay).toEqual([
      ['I have your key.', 'went'],
      ['See you at nine.', 'sending'],
    ]);
    expect(await marks()).toEqual([
      ['I have your key.', 'went'],
      ['See you at nine.', 'unconfirmed'],
      ['Lovely, thanks.\n\nWhat is the postcode?', 'part'],
      ['Morning.\n\nAny photos?', 'failed'],
      ['The tap is fitted.', 'failed'],
    ]);
  });

  it('leave the chat with the desk when the send failed for good, as the box told him nothing went (HAO-1431)', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    const held = () =>
      withBusiness(t.db, seeded.first, async (scope) => (await threadHold(scope, conversationId)).held);
    providers.messaging.failNext('whatsapp', HER_PHONE, 30008);
    await send(conversationId, { words: 'I have your key.', requestId: randomUUID(), jobId: job.jobId });
    expect(await held()).toBe(false);
  });

  it('are not sent once her WhatsApp window has shut, and he is told why', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    clock = minutesOn(25 * 60);
    const why = 'WhatsApp is closed until Cara writes again. Your words cannot go by text instead.';

    expect(await writing(conversationId, job.jobId)).toEqual({ channel: null, blocked: why });
    expect(await send(conversationId, { words: 'Are you still about?', requestId: randomUUID() })).toEqual({
      outcome: 'blocked',
      explanation: why,
    });
    expect(toHer()).not.toContain('Are you still about?');
  });

  // The desk's record of one job holds only its own messages.
  it('go by WhatsApp when she wrote today, though the job’s desk record is days old, and are kept on it', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    const caseId = await olderCase(job, conversationId);
    expect(await writing(conversationId, job.jobId)).toEqual({ channel: 'whatsapp', blocked: null });

    const press = { words: 'See you Friday.', requestId: randomUUID(), jobId: job.jobId };
    expect(await send(conversationId, press)).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    const kept = async () => (await caseOf(caseId)).turns.filter((turn) => turn.body === press.words);
    expect(await kept()).toEqual([expect.objectContaining({ direction: 'outbound' })]);
    expect(await send(conversationId, press)).toMatchObject({ outcome: 'sent' });
    expect(await kept()).toHaveLength(1);
  });

  it('go by WhatsApp to someone whose desk record began with a text and who has since written there', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    await olderCase(job, conversationId, 'sms');
    expect(await writing(conversationId, job.jobId)).toEqual({ channel: 'whatsapp', blocked: null });
    expect(
      await send(conversationId, { words: 'On my way.', requestId: randomUUID(), jobId: job.jobId }),
    ).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
  });

  it('reach the desk record when a send that went without being recorded is pressed again', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    const caseId = await olderCase(job, conversationId);
    const press = { words: 'I have your key.', requestId: randomUUID(), jobId: job.jobId };
    const operator = partyActor(seeded.first.parties.operator);
    const gone = await sendMessage(
      t.db,
      seeded.first,
      {
        sender: 'desk.human_reply',
        approver: operator,
        toPartyId: job.customer,
        channel: 'whatsapp',
        body: press.words,
        idempotencyKey: `desk.human_reply:desk:${conversationId}:${press.requestId}`,
        jobId: job.jobId,
      },
      { providers, now: () => clock },
    );
    expect(gone.outcome).toBe('sent');

    expect(await send(conversationId, press)).toMatchObject({ outcome: 'sent' });
    expect((await caseOf(caseId)).turns.filter((turn) => turn.body === press.words)).toHaveLength(1);
    expect(toHer().filter((body) => body === press.words)).toHaveLength(1);
  });

  it('go by email once her WhatsApp window has shut, where there is an address', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    await olderCase(job, conversationId);
    await alsoReachedBy(job.customer, { kind: 'email', value: 'cara@example.invalid' });
    clock = minutesOn(25 * 60);

    expect(await writing(conversationId, job.jobId)).toEqual({ channel: 'email', blocked: null });
    expect(
      await send(conversationId, {
        words: 'Still on for Friday?',
        requestId: randomUUID(),
        jobId: job.jobId,
      }),
    ).toMatchObject({ outcome: 'sent', channel: 'email' });
  });

  it('never go as a text to someone who has only texted', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer, 'sms');
    const why = 'A text cannot carry your own words. Cara has not written on WhatsApp.';
    expect(await writing(conversationId, job.jobId)).toEqual({ channel: null, blocked: why });
    expect(await send(conversationId, { words: 'Hello', requestId: randomUUID() })).toEqual({
      outcome: 'blocked',
      explanation: why,
    });
    expect(toHer()).not.toContain('Hello');
  });

  // HAO-952 part 4: a staff message takes the chat, and the quote's follow-ups wait for the AI's return.
  it.each([
    ['from the job', true],
    ['from the chat alone', false],
  ])('take the chat and time no follow-up from his answer, sent %s', async (_, fromJob) => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    await olderCase(job, conversationId);
    const link = await deliverQuoteNow(t.db, seeded.first, {
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
      providers,
      publicSiteOrigin: WEB,
      now: clock,
    });
    expect(link.outcome).toBe('sent');
    clock = minutesOn(30);
    await customerWrites(job.customer);
    clock = minutesOn(35);
    const answer = await send(conversationId, {
      words: 'Yes, the parts are included.',
      requestId: randomUUID(),
      ...(fromJob ? { jobId: job.jobId } : {}),
    });
    if (answer.outcome !== 'sent') throw new Error(answer.outcome);
    const [held] = await t.admin<{ human_holds_thread: boolean; thread_held_by: string | null }>(
      'select human_holds_thread, thread_held_by from conversations where business_id = $1 and id = $2',
      [seeded.first.businessId, conversationId],
    );
    expect(held).toEqual({
      human_holds_thread: true,
      thread_held_by: `party:${seeded.first.parties.operator}`,
    });
    const took = await t.admin<{ payload: unknown }>(
      `select payload from events where business_id = $1 and subject_id = $2 and type = 'human.took_thread'`,
      [seeded.first.businessId, conversationId],
    );
    expect(took.map((row) => row.payload)).toEqual([{ via: 'staff_message' }]);
    const queued = await t.admin<{ step: string }>(
      `select payload->>'step' as step from queue.jobs
        where business_id = $1 and type = 'quote.follow_up' and payload->>'anchorTurnId' = $2`,
      [seeded.first.businessId, answer.turnId],
    );
    expect(queued).toEqual([]);

    // He hands the chat back with nobody waiting: the follow-ups are timed from his last answer about the
    // job, once; an answer that named no job is no anchor.
    const back = await desk(API_ROUTES.deskReleaseThread.path.replace(':conversationId', conversationId), {});
    expect(back.status).toBe(200);
    const restarted = await t.admin<{ step: string }>(
      `select payload->>'step' as step from queue.jobs
        where business_id = $1 and type = 'quote.follow_up' and payload->>'anchorTurnId' = $2 order by run_at`,
      [seeded.first.businessId, answer.turnId],
    );
    expect(restarted.map((row) => row.step)).toEqual(fromJob ? ['first', 'second', 'day_three'] : []);
  });

  // Engineering call on HAO-1413: a reply about job B never times job A's quote reminders.
  it('times no reminder of a quoted job from a reply about another live job of the same customer', async () => {
    const jobA = await quoted();
    const jobB = await seedQuoteFixture(t.db, seeded.first, {
      handyman: jobA.handyman,
      customer: jobA.customer,
    });
    const conversationId = await customerWrites(jobA.customer);
    await olderCase(jobA, conversationId);
    const link = await deliverQuoteNow(t.db, seeded.first, {
      jobId: jobA.jobId,
      quoteId: jobA.quoteId,
      versionId: jobA.versionId,
      providers,
      publicSiteOrigin: WEB,
      now: clock,
    });
    expect(link.outcome).toBe('sent');
    clock = minutesOn(30);
    await customerWrites(jobA.customer);
    clock = minutesOn(35);
    const answer = await send(conversationId, {
      words: 'Yes, the parts for the other job are included.',
      requestId: randomUUID(),
      jobId: jobB.jobId,
    });
    if (answer.outcome !== 'sent') throw new Error(answer.outcome);
    const back = await desk(API_ROUTES.deskReleaseThread.path.replace(':conversationId', conversationId), {});
    expect(back.status).toBe(200);
    const aOnTheReply = await t.admin<{ step: string }>(
      `select payload->>'step' as step from queue.jobs
        where business_id = $1 and type = 'quote.follow_up' and payload->>'anchorTurnId' = $2
          and payload->>'versionId' = $3`,
      [seeded.first.businessId, answer.turnId, jobA.versionId],
    );
    expect(aOnTheReply).toEqual([]);
  });

  // Engineering call on HAO-1413: a Release restarts reminders only for jobs with a case on the chat, so a
  // landlord's repair quote with none is never booked from it.
  it('queues no auto-booking when a chat with no case for a landlord’s tenant repair is released', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    const link = await deliverQuoteNow(t.db, seeded.first, {
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
      providers,
      publicSiteOrigin: WEB,
      now: clock,
    });
    expect(link.outcome).toBe('sent');
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: seeded.first.parties.operator })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
      await appendEvent(scope, {
        type: 'job.handed_to_landlord',
        actor: TEST,
        subjectId: job.jobId,
        payload: {
          landlordPartyId: job.customer,
          tenantPartyId: seeded.first.parties.operator,
          propertyId: randomUUID(),
        },
        idempotencyKey: `test:landlord:${job.jobId}`,
        jobId: job.jobId,
      });
    });
    clock = minutesOn(35);
    const answer = await send(conversationId, {
      words: 'Yes, the parts are included.',
      requestId: randomUUID(),
      jobId: job.jobId,
    });
    if (answer.outcome !== 'sent') throw new Error(answer.outcome);
    const back = await desk(API_ROUTES.deskReleaseThread.path.replace(':conversationId', conversationId), {});
    expect(back.status).toBe(200);
    const booked = await t.admin<{ dedupe_key: string }>(
      `select dedupe_key from queue.jobs
        where business_id = $1 and type = 'landlord_plan.auto_book' and dedupe_key like $2`,
      [seeded.first.businessId, `%:${answer.turnId}`],
    );
    expect(booked).toEqual([]);
  });

  // Engineering call on HAO-1413: a landlord's tenant repair is never timed, even with an open case, so a
  // Release never books from its reminders.
  it('queues no auto-booking and times no reminder for a landlord’s tenant repair held by an open case when the chat is released', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    await olderCase(job, conversationId);
    const link = await deliverQuoteNow(t.db, seeded.first, {
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
      providers,
      publicSiteOrigin: WEB,
      now: clock,
    });
    expect(link.outcome).toBe('sent');
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: seeded.first.parties.operator })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
      await appendEvent(scope, {
        type: 'job.handed_to_landlord',
        actor: TEST,
        subjectId: job.jobId,
        payload: {
          landlordPartyId: job.customer,
          tenantPartyId: seeded.first.parties.operator,
          propertyId: randomUUID(),
        },
        idempotencyKey: `test:landlord:${job.jobId}`,
        jobId: job.jobId,
      });
    });
    clock = minutesOn(35);
    const answer = await send(conversationId, {
      words: 'Yes, the parts are included.',
      requestId: randomUUID(),
      jobId: job.jobId,
    });
    if (answer.outcome !== 'sent') throw new Error(answer.outcome);
    const back = await desk(API_ROUTES.deskReleaseThread.path.replace(':conversationId', conversationId), {});
    expect(back.status).toBe(200);
    const booked = await t.admin<{ dedupe_key: string }>(
      `select dedupe_key from queue.jobs
        where business_id = $1 and type = 'landlord_plan.auto_book' and dedupe_key like $2`,
      [seeded.first.businessId, `%:${answer.turnId}`],
    );
    expect(booked).toEqual([]);
    const timed = await t.admin<{ step: string }>(
      `select payload->>'step' as step from queue.jobs
        where business_id = $1 and type = 'quote.follow_up' and payload->>'anchorTurnId' = $2`,
      [seeded.first.businessId, answer.turnId],
    );
    expect(timed).toEqual([]);
  });

  // Engineering call on HAO-1413: a chat with no open case restarts no reminder on Release.
  it('times no reminder of a quoted job when the chat has no open case', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    const link = await deliverQuoteNow(t.db, seeded.first, {
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
      providers,
      publicSiteOrigin: WEB,
      now: clock,
    });
    expect(link.outcome).toBe('sent');
    clock = minutesOn(35);
    const answer = await send(conversationId, {
      words: 'Yes, the parts are included.',
      requestId: randomUUID(),
      jobId: job.jobId,
    });
    if (answer.outcome !== 'sent') throw new Error(answer.outcome);
    const back = await desk(API_ROUTES.deskReleaseThread.path.replace(':conversationId', conversationId), {});
    expect(back.status).toBe(200);
    const timed = await t.admin<{ step: string }>(
      `select payload->>'step' as step from queue.jobs
        where business_id = $1 and type = 'quote.follow_up' and payload->>'anchorTurnId' = $2`,
      [seeded.first.businessId, answer.turnId],
    );
    expect(timed).toEqual([]);
  });

  // Engineering call on HAO-1413: a message waiting for another job leaves this job's reminders to its answer.
  it('keeps a quoted job’s reminders timed from Ben’s answer while a message for another job waits unplaced', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    await olderCase(job, conversationId);
    const link = await deliverQuoteNow(t.db, seeded.first, {
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
      providers,
      publicSiteOrigin: WEB,
      now: clock,
    });
    expect(link.outcome).toBe('sent');
    clock = minutesOn(35);
    const answer = await send(conversationId, {
      words: 'Yes, the parts are included.',
      requestId: randomUUID(),
      jobId: job.jobId,
    });
    if (answer.outcome !== 'sent') throw new Error(answer.outcome);
    clock = minutesOn(40);
    await customerWrites(job.customer);
    const back = await desk(API_ROUTES.deskReleaseThread.path.replace(':conversationId', conversationId), {});
    expect(back.status).toBe(200);
    const restarted = await t.admin<{ step: string }>(
      `select payload->>'step' as step from queue.jobs
        where business_id = $1 and type = 'quote.follow_up' and payload->>'anchorTurnId' = $2 order by run_at`,
      [seeded.first.businessId, answer.turnId],
    );
    expect(restarted.map((row) => row.step)).toEqual(['first', 'second', 'day_three']);
  });

  // Engineering call on HAO-1413: the signed-in Release route queues the return of a quoted customer's
  // waiting message once.
  it('queues the return of a quoted customer’s waiting message when the chat is released', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    await olderCase(job, conversationId);
    const link = await deliverQuoteNow(t.db, seeded.first, {
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
      providers,
      publicSiteOrigin: WEB,
      now: clock,
    });
    expect(link.outcome).toBe('sent');
    clock = minutesOn(35);
    const answer = await send(conversationId, {
      words: 'I will fit it in two visits.',
      requestId: randomUUID(),
      jobId: job.jobId,
    });
    if (answer.outcome !== 'sent') throw new Error(answer.outcome);
    clock = minutesOn(40);
    await customerWrites(job.customer);
    const [waiting] = await t.admin<{ id: string }>(
      `select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound'
        order by occurred_at desc limit 1`,
      [seeded.first.businessId, conversationId],
    );
    const back = await desk(API_ROUTES.deskReleaseThread.path.replace(':conversationId', conversationId), {});
    expect(back.status).toBe(200);
    const queued = await t.admin<{ payload: { turnIds: string[]; released: boolean } }>(
      `select payload from queue.jobs where business_id = $1 and type = 'case.staff_return'
          and payload->>'conversationId' = $2 and payload->>'released' = 'true'`,
      [seeded.first.businessId, conversationId],
    );
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload.turnIds).toContain(waiting!.id);
  });

  it('say why in words that read without a name', async () => {
    const arrived = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'sms',
        from: '+447700900643',
        to: seeded.first.businessPhone,
        body: 'Do you fit shelves?',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => clock },
    );
    expect(arrived.outcome).toBe('recorded');
    const [row] = await t.admin<{ id: string }>(
      `select c.id from conversations c join party_identifiers i on i.party_id = c.party_id
        where i.value = '+447700900643'`,
    );
    const unnamed = await desk(API_ROUTES.deskWriting.path.replace(':conversationId', row!.id));
    expect(DeskWritingView.parse(await unnamed.json()).blocked).toBe(
      'A text cannot carry your own words. The customer has not written on WhatsApp.',
    );
  });

  it('are not sent to someone who asked for no contact at all', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    const identifierId = await alsoReachedBy(job.customer, { kind: 'email', value: 'cara@example.invalid' });
    await withBusiness(t.db, seeded.first, (scope) =>
      recordOptOut(scope, { identifierId, partyId: job.customer, scope: 'all', by: TEST }),
    );
    expect((await writing(conversationId, job.jobId)).blocked).toBe(
      'Cara asked not to be contacted, so nothing can be sent.',
    );
  });

  it('say that the words carry someone else’s number when that is why they are held', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    await alsoReachedBy(job.handyman, { kind: 'phone_e164', value: '+447700900642' });
    expect(
      await send(conversationId, { words: 'Ring Sam on 07700 900642.', requestId: randomUUID() }),
    ).toEqual({
      outcome: 'blocked',
      explanation: 'Your words carry someone else’s phone number or email address, so nothing was sent.',
    });
  });

  it('are refused to someone who may not reply from the desk', async () => {
    const job = await quoted();
    const conversationId = await customerWrites(job.customer);
    await withBusiness(t.db, seeded.first, (scope) =>
      linkLogin(scope, { partyId: job.handyman, provider: 'clerk', subject: HANDYMAN_LOGIN, by: TEST }),
    );
    const refused = await desk(
      sendPath(conversationId),
      { words: 'Hello', requestId: randomUUID() },
      { authorization: 'Bearer sam', 'content-type': 'application/json' },
    );
    expect(refused.status).toBe(403);
    expect(toHer()).not.toContain('Hello');
  });
});

describe('the words a card’s button puts ready', () => {
  it('give a paid customer with no day the link that books one, and nothing once she has', async () => {
    const job = await paidWithNoDay();

    expect(await readyWords(job.jobId, 'pick_day')).toEqual({
      words: `Hi Cara, your payment is in but your job has no day yet, sorry. Pick one here: ${API}${quoteLinkPath(job.token)}#pick-day`,
      why: null,
    });
    expect(toHer()).toEqual([]);

    expect((await customerPost('pickDay', job.token, { day: THU, slot: 'pm' })).status).toBe(200);
    expect(await readyWords(job.jobId, 'pick_day')).toEqual({
      words: null,
      why: 'Their page offers no day to pick for this job now.',
    });
  });

  it('name the deposit that failed and where to pay it again', async () => {
    const job = await quoted();
    const reference = await startPaying(job.token);
    payments.failPayment(reference);
    clock = minutesOn(2);
    await tellOfPayment(reference);

    expect(await readyWords(job.jobId, 'pay_again')).toEqual({
      words: `Hi Cara, your £67 deposit did not go through. You can pay it here: ${API}${quoteLinkPath(job.token)}`,
      why: null,
    });
  });

  it('say the plain thing where there is nothing to link to, and link the job page to confirm', async () => {
    const job = await quoted();
    expect((await readyWords(job.jobId, 'cannot_do')).words).toBe(
      'Hi Cara, sorry, none of our handymen can take this job on.',
    );
    expect((await readyWords(job.jobId, 'price_late')).words).toBe(
      "Hi Cara, sorry for the wait. Your price is still being worked out and we'll send it as soon as it's ready.",
    );
    expect((await readyWords(job.jobId, 'confirm_work')).words).toBe(
      `Hi Cara, are you happy with the work now? You can confirm on your job page: ${API}${quoteLinkPath(job.token)}`,
    );
  });
});

// HAO-371: a paid customer with no day, whose WhatsApp window is shut and who has no email, can be
// sent the pick-a-day link as an approved utility template.
describe('the approved pick-a-day message', () => {
  const SID = 'HX00000000000000000000000000000371';
  const approve = () =>
    withBusiness(t.db, seeded.first, (scope) =>
      setApprovedTemplates(scope, { pick_day_ask_v1: { id: SID, approved: true } }, TEST),
    );
  const sendPickDay = async (conversationId: string, jobId: string, requestId: string = randomUUID()) => {
    const response = await desk(API_ROUTES.deskSendPickDay.path.replace(':conversationId', conversationId), {
      jobId,
      requestId,
    });
    expect(response.status).toBe(200);
    return DeskSendResult.parse(await response.json());
  };
  const templates = () =>
    providers.messaging.sent.flatMap((wire) =>
      wire.channel === 'whatsapp' && wire.to === HER_PHONE && wire.template?.id === SID
        ? [wire.template]
        : [],
    );
  /** Paid, no day, and her last WhatsApp message a day and more old. */
  async function shutWindow(channel: 'whatsapp' | 'sms' = 'whatsapp') {
    const job = await paidWithNoDay();
    const conversationId = await customerWrites(job.customer, channel);
    clock = minutesOn(26 * 60);
    providers.messaging.sent.length = 0;
    return { ...job, conversationId };
  }
  const words =
    'Hi Cara, we have your payment for fix the tap and put up shelves, but it has no day booked yet, sorry. Pick the day that suits you on your job page. Any questions, just reply here.';

  it('goes once, in Ben’s name, with a link that books her day', async () => {
    await approve();
    const job = await shutWindow();
    const caseId = await olderCase(job, job.conversationId);
    expect(await writing(job.conversationId, job.jobId)).toEqual({
      channel: null,
      blocked: 'WhatsApp is closed until Cara writes again. Your words cannot go by text instead.',
      pickDay: { words, button: 'Pick your day' },
    });
    expect(templates()).toEqual([]);

    const requestId = randomUUID();
    const first = await sendPickDay(job.conversationId, job.jobId, requestId);
    expect(first).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    expect(await sendPickDay(job.conversationId, job.jobId, requestId)).toEqual(first);
    expect(templates()).toHaveLength(1);
    const { variables } = templates()[0]!;
    expect(variables).toMatchObject({ '1': 'Cara', '2': 'fix the tap and put up shelves' });

    const read = await desk(API_ROUTES.deskThread.path.replace(':conversationId', job.conversationId));
    const thread = ConversationThreadView.parse(await read.json());
    expect(thread.messages.filter((m) => m.body === words)).toEqual([
      expect.objectContaining({ direction: 'outbound', writer: expect.objectContaining({ kind: 'human' }) }),
    ]);
    expect((await caseOf(caseId)).turns.filter((turn) => turn.body === words)).toHaveLength(1);

    // The button's address ends in the token sent: that page books the day.
    const token = variables!['3']!;
    expect((await customerPost('pickDay', token, { day: THU, slot: 'pm' })).status).toBe(200);
    expect((await writing(job.conversationId, job.jobId)).pickDay).toBeUndefined();
    expect(await sendPickDay(job.conversationId, job.jobId)).toMatchObject({ outcome: 'blocked' });
    expect(templates()).toHaveLength(1);
  });

  // The tenant-repair rule: a tenant is never sent the price or the link, which go to whoever pays.
  it('is offered on a tenant’s repair in the paying landlord’s chat, never the tenant’s', async () => {
    await approve();
    const job = await shutWindow();
    const tenant = await seedFixtureCustomer(t.db, seeded.first, 'Maya Example');
    const tenantPhone = '+447700900642';
    await withBusiness(t.db, seeded.first, async (scope) => {
      await addIdentifier(scope, {
        partyId: tenant,
        address: { kind: 'phone_e164', value: tenantPhone },
        source: 'test',
        by: TEST,
      });
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: tenant })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: TEST,
        subjectId: job.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `desk-writing-test:tenant:${job.jobId}`,
        jobId: job.jobId,
      });
      // A tenant's repair offers only days the tenant gave.
      await recordTenantDays(scope, { jobId: job.jobId, days: [{ day: THU, slot: 'pm' }], by: TEST });
    });
    await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: tenantPhone,
        to: seeded.first.businessPhone,
        body: 'The tap is still dripping.',
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => minutesOn(25) },
    );
    const [theirs] = await t.admin<{ id: string }>('select id from conversations where party_id = $1', [
      tenant,
    ]);
    providers.messaging.sent.length = 0;

    expect(await writing(theirs!.id, job.jobId)).toEqual({
      channel: null,
      blocked: 'WhatsApp is closed until Maya writes again. Your words cannot go by text instead.',
    });
    expect(await sendPickDay(theirs!.id, job.jobId)).toMatchObject({ outcome: 'blocked' });
    expect(providers.messaging.sent).toEqual([]);
    expect((await writing(job.conversationId, job.jobId)).pickDay).toEqual({
      words,
      button: 'Pick your day',
    });
  });

  it('is offered to a customer who has only texted', async () => {
    await approve();
    const job = await shutWindow('sms');
    expect((await writing(job.conversationId, job.jobId)).pickDay).toEqual({
      words,
      button: 'Pick your day',
    });
    expect(await sendPickDay(job.conversationId, job.jobId)).toMatchObject({
      outcome: 'sent',
      channel: 'whatsapp',
    });
    expect(templates()).toHaveLength(1);
  });

  it('is neither offered nor sent until Meta’s approval of it is configured', async () => {
    const job = await shutWindow();
    expect((await writing(job.conversationId, job.jobId)).pickDay).toBeUndefined();
    expect(await sendPickDay(job.conversationId, job.jobId)).toEqual({
      outcome: 'blocked',
      explanation: 'The pick-a-day message cannot be sent now. Check the chat to see what can go.',
    });
    expect(toHer()).toEqual([]);
  });

  it('gives way to Ben’s own words wherever they can go', async () => {
    await approve();
    const job = await paidWithNoDay();
    const conversationId = await customerWrites(job.customer);
    expect(await writing(conversationId, job.jobId)).toEqual({ channel: 'whatsapp', blocked: null });
    clock = minutesOn(26 * 60);
    await alsoReachedBy(job.customer, { kind: 'email', value: 'cara@example.invalid' });
    expect(await writing(conversationId, job.jobId)).toEqual({ channel: 'email', blocked: null });
    providers.messaging.sent.length = 0;
    expect(await sendPickDay(conversationId, job.jobId)).toMatchObject({ outcome: 'blocked' });
    expect(templates()).toEqual([]);
  });

  it('is not for a job that is not waiting for a day, or a customer who asked for no contact', async () => {
    await approve();
    const unpaid = await quoted();
    const unpaidChat = await customerWrites(unpaid.customer);
    clock = minutesOn(26 * 60);
    expect((await writing(unpaidChat, unpaid.jobId)).pickDay).toBeUndefined();
    expect(await sendPickDay(unpaidChat, unpaid.jobId)).toMatchObject({ outcome: 'blocked' });

    await reset();
    clock = NOW;
    await approve();
    const job = await shutWindow();
    const identifierId = await alsoReachedBy(job.customer, { kind: 'email', value: 'cara@example.invalid' });
    await withBusiness(t.db, seeded.first, (scope) =>
      recordOptOut(scope, { identifierId, partyId: job.customer, scope: 'all', by: TEST }),
    );
    expect((await writing(job.conversationId, job.jobId)).pickDay).toBeUndefined();
    expect(await sendPickDay(job.conversationId, job.jobId)).toMatchObject({ outcome: 'blocked' });
    expect(templates()).toEqual([]);
  });
});
