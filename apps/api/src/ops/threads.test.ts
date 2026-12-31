/**
 * Ben's one-tap takeover and release (WP9, PRD.md requirement 11, non-negotiable 7): he takes a
 * customer's thread and a person holds it until he releases it, when it goes back to the assigned
 * handyman or, with no live job led, to the desk. A handyman cannot take a thread, and another
 * business's conversation is not there to take.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  partyActor,
  QUOTE_READY_TEMPLATE,
  systemActor,
  type Actor,
  type ApiRouteKey,
} from '@handy-os/contracts';
import {
  storeCustomerTurnMedia,
  ensureConversation,
  receiveMessage,
  receiveEmail,
  holdForWhichJob,
} from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addIdentifier,
  createParty,
  createStubAuthProvider,
  linkLogin,
  recordOptOut,
  type AuthIdentity,
} from '@handy-os/identity';
import {
  createCaseFile,
  holdItem,
  openEnquiryJob,
  loadCaseFile,
  saveCaseFile,
  listOpenExceptions,
  raiseException,
  recordPresentation,
  takeThread,
  releaseThread,
  threadHold,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { memoryObjectStore } from '@handy-os/money';
import { tagJobWithOffer } from '@handy-os/quoting';
import { randomUUID } from 'node:crypto';
import { createApp } from '../app';
import type { Auth } from '../auth';
import { exceptionsQueue } from '../views/desk';

const NOW = new Date('2026-10-06T10:00:00Z');
const ORIGIN = 'https://api.handy-os.example.invalid';
const by = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
let auth: Auth;
/** A customer with no job: a released thread of theirs goes back to the desk. */
let enquiryConversation: string;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: seeded.first.parties.operator,
      provider: 'clerk',
      subject: 'user_ben',
      by,
    });
    await linkLogin(scope, {
      partyId: seeded.first.parties.contractor,
      provider: 'clerk',
      subject: 'user_handy',
      by,
    });
    const partyId = await createParty(scope, { displayName: 'Imogen Testwell', createdFrom: 'staff', by });
    enquiryConversation = (await ensureConversation(scope, partyId, by)).conversationId;
  });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({ operator: identity('user_ben'), handyman: identity('user_handy') }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
}, 180_000);
afterAll(() => t.close());

const ask = (key: ApiRouteKey, params: Record<string, string>, as = 'operator') => {
  const route = API_ROUTES[key];
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) => params[name]!);
  const post = 'method' in route && route.method === 'POST';
  return createApp({ auth }).request(`${ORIGIN}${path}`, {
    method: post ? 'POST' : 'GET',
    headers: {
      authorization: `Bearer ${as}`,
      [BUSINESS_HEADER]: seeded.first.businessId,
      ...(post ? { 'content-type': 'application/json' } : {}),
    },
    ...(post ? { body: '{}' } : {}),
  });
};

describe('the offer label on a thread', () => {
  // Intent: HAO-723, Ben's thread shows a label with the offer's name for a contact who came from it.
  it('names the offer a contact came from, and shows no label for one who did not', async () => {
    const read = async (conversationId: string) =>
      API_ROUTES.deskThread.response.parse(await (await ask('deskThread', { conversationId })).json());
    const person = await withBusiness(t.db, seeded.first, (scope) =>
      createParty(scope, { displayName: 'Rosa Testwell', createdFrom: 'staff', by }),
    );
    const conversationId = await withBusiness(
      t.db,
      seeded.first,
      async (scope) => (await ensureConversation(scope, person, by)).conversationId,
    );
    const job = await withBusiness(t.db, seeded.first, async (scope) => {
      const { jobId } = await openEnquiryJob(scope, { customerPartyId: person, by });
      const { file } = openConversation(
        { personId: person, text: 'Hello', at: NOW.toISOString() },
        { newId: () => randomUUID() },
      );
      await createCaseFile(scope, { file, conversationId, partyId: person, jobId, by });
      return jobId;
    });
    expect((await read(conversationId)).offer).toBeUndefined();
    await withBusiness(t.db, seeded.first, (scope) =>
      tagJobWithOffer(scope, {
        jobId: job,
        offerKey: 'christmas-2026',
        source: 'form',
        by,
        at: NOW,
        whileLive: false,
      }),
    );
    expect((await read(conversationId)).offer).toEqual({ key: 'christmas-2026', name: 'Christmas offer' });
    expect((await read(enquiryConversation)).offer).toBeUndefined();
  });
});

describe('taking and releasing a thread', () => {
  it('includes held channel messages not yet in a case, once and in order', async () => {
    const arrivals: Extract<Awaited<ReturnType<typeof receiveMessage>>, { outcome: 'recorded' }>[] = [];
    for (const [index, channel] of (['whatsapp', 'sms'] as const).entries()) {
      const result = await receiveMessage(
        t.db,
        seeded.first,
        {
          channel,
          from: '+447700900949',
          to: seeded.first.businessPhone,
          providerMessageId: `held-thread-${randomUUID()}`,
          body: index === 0 ? 'The first job has a problem.' : 'I want to complain about the other job.',
        },
        { now: () => new Date(NOW.getTime() + index * 1000) },
      );
      if (result.outcome !== 'recorded') throw new Error('turn not recorded');
      arrivals.push(result);
    }
    const first = arrivals[0]!;
    const second = arrivals[1]!;
    expect(second.conversationId).toBe(first.conversationId);
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const arrival of arrivals)
        await holdForWhichJob(scope, {
          turnIds: [arrival.turnId],
          jobIds: [seeded.first.jobId, randomUUID()],
          by,
        });
    });
    const read = async () =>
      API_ROUTES.deskThread.response.parse(
        await (await ask('deskThread', { conversationId: first.conversationId })).json(),
      );
    const before = await read();
    expect(before.messages.map((turn) => turn.body)).toEqual([
      'The first job has a problem.',
      'I want to complain about the other job.',
    ]);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const { file } = openConversation(
        { personId: first.partyId, text: before.messages[0]!.body, at: NOW.toISOString() },
        {
          newId: (prefix) => (prefix === 'turn' ? first.turnId : randomUUID()),
        },
      );
      await createCaseFile(scope, {
        file,
        conversationId: first.conversationId,
        partyId: first.partyId,
        jobId: null,
        by,
      });
    });
    expect((await read()).messages).toEqual(before.messages);
    expect((await ask('deskThread', { conversationId: first.conversationId }, 'handyman')).status).toBe(403);
    expect((await ask('deskThread', { conversationId: seeded.second.conversationId })).status).toBe(404);
  });

  it('releasing the thread resolves its escalation and releases the case hold', async () => {
    const { file } = openConversation(
      { personId: seeded.first.parties.tenant, text: 'Please call urgently' },
      { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
    );
    const held = holdItem(file, {
      approver: { kind: 'human', id: 'ben' },
      asked: 'Please call urgently',
      reason: 'router_escalation: urgent',
      missing: { kind: 'rule', name: 'urgent' },
      exception: null,
    });
    if (!held.ok) throw new Error(held.reason);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const stored = await createCaseFile(scope, {
        file,
        conversationId: enquiryConversation,
        partyId: seeded.first.parties.tenant,
        jobId: null,
        by,
      });
      await saveCaseFile(scope, stored, { by });
    });
    const thread = API_ROUTES.deskThread.response.parse(
      await (await ask('deskThread', { conversationId: enquiryConversation })).json(),
    );
    expect(thread.messages).toContainEqual(
      expect.objectContaining({
        direction: 'inbound',
        body: 'Please call urgently',
      }),
    );
    await ask('deskTakeThread', { conversationId: enquiryConversation });
    const released = await ask('deskReleaseThread', { conversationId: enquiryConversation });
    expect(released.status).toBe(200);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const stored = await loadCaseFile(scope, file.id);
      expect(stored!.file.held).toEqual([]);
      expect(stored!.file.releases).toContainEqual(expect.objectContaining({ itemId: held.value.id }));
      expect(
        (await listOpenExceptions(scope)).some(
          (row) => row.kind === 'escalation' && row.context.itemId === held.value.id,
        ),
      ).toBe(false);
    });
  });

  it('holds the thread for Ben, then hands it to the assigned handyman', async () => {
    const conversationId = seeded.first.conversationId;
    const before = API_ROUTES.deskThread.response.parse(
      await (await ask('deskThread', { conversationId })).json(),
    );
    expect(before).toMatchObject({ conversationId, held: false });

    const taken = await ask('deskTakeThread', { conversationId });
    expect(taken.status).toBe(200);
    expect(API_ROUTES.deskTakeThread.response.parse(await taken.json())).toMatchObject({
      held: true,
      control: 'human',
      changed: true,
      since: NOW.toISOString(),
    });
    // One tap is enough; a second changes nothing.
    expect(await (await ask('deskTakeThread', { conversationId })).json()).toMatchObject({
      held: true,
      changed: false,
    });
    // The card knows the job: the same thread is found from it.
    expect(await (await ask('deskJobThread', { jobId: seeded.first.jobId })).json()).toMatchObject({
      conversationId,
      held: true,
    });

    const released = await ask('deskReleaseThread', { conversationId });
    expect(API_ROUTES.deskReleaseThread.response.parse(await released.json())).toMatchObject({
      held: false,
      // The seeded job is live and has a lead.
      control: 'handyman',
      changed: true,
    });
    expect(await (await ask('deskReleaseThread', { conversationId })).json()).toMatchObject({
      changed: false,
    });
  });

  // HAO-952 part 4: the label says when the AI returns, for a chat a staff message took and for none else.
  it('says how long the customer waits before the AI returns, only on a chat a staff message took', async () => {
    const conversationId = enquiryConversation;
    const view = async () =>
      API_ROUTES.deskThread.response.parse(await (await ask('deskThread', { conversationId })).json());
    await ask('deskTakeThread', { conversationId });
    expect((await view()).returnsAfterMinutes ?? null).toBeNull();
    await ask('deskReleaseThread', { conversationId });
    await withBusiness(t.db, seeded.first, (scope) =>
      takeThread(scope, {
        conversationId,
        by: partyActor(seeded.first.parties.operator),
        via: 'staff_message',
        at: NOW,
        idempotencyKey: 'staff-message-label',
      }),
    );
    expect(await view()).toMatchObject({ held: true, returnsAfterMinutes: 10 });
    await ask('deskReleaseThread', { conversationId });
    expect((await view()).returnsAfterMinutes ?? null).toBeNull();
  });

  it('hands a released enquiry back to the desk', async () => {
    await ask('deskTakeThread', { conversationId: enquiryConversation });
    const released = await (await ask('deskReleaseThread', { conversationId: enquiryConversation })).json();
    expect(released).toMatchObject({ held: false, control: 'desk', changed: true });
  });

  it("is Ben's to do, and only in his own business", async () => {
    const conversationId = seeded.first.conversationId;
    expect((await ask('deskTakeThread', { conversationId }, 'handyman')).status).toBe(403);
    expect((await ask('deskThread', { conversationId }, 'handyman')).status).toBe(403);
    const elsewhere = seeded.second.conversationId;
    expect((await ask('deskThread', { conversationId: elsewhere })).status).toBe(404);
    expect((await ask('deskTakeThread', { conversationId: elsewhere })).status).toBe(404);
    expect((await ask('deskTakeThread', { conversationId: 'not-a-uuid' })).status).toBe(404);
  });
});

it.each(['sms', 'email'] as const)(
  'reads a no-job %s enquiry from its exception card and allows takeover',
  async (channel) => {
    const body = `Please repair the invented ${channel} cupboard hinge.`;
    const providers = createFakeProviders();
    const emailId = `email-${randomUUID()}`;
    providers.email.inbox.set(emailId, {
      id: emailId,
      from: 'New Enquiry <new-enquiry@example.invalid>',
      to: [seeded.first.businessEmail],
      subject: 'Cupboard hinge',
      text: body,
      html: null,
      headers: {},
      messageId: `<${emailId}@example.invalid>`,
      attachments: [],
    });
    const received =
      channel === 'sms'
        ? await receiveMessage(
            t.db,
            seeded.first,
            {
              channel,
              from: '+447700900918',
              to: seeded.first.businessPhone,
              providerMessageId: `no-case-${randomUUID()}`,
              body,
            },
            { now: () => NOW },
          )
        : await receiveEmail(t.db, seeded.first, { emailId }, { email: providers.email, now: () => NOW });
    if (received.outcome !== 'recorded') throw new Error('turn not recorded');
    const card = await withBusiness(t.db, seeded.first, async (scope) => {
      await raiseException(scope, {
        kind: 'held',
        key: `held:email_attachment_inbox:${received.conversationId}`,
        reason: 'email_attachment_inbox',
        conversationId: received.conversationId,
        jobId: null,
        context: {},
        by,
      });
      return API_ROUTES.deskExceptions.response
        .parse(await exceptionsQueue(scope, NOW))
        .items.find((item) => item.id === `held:email_attachment_inbox:${received.conversationId}`);
    });
    expect(card).toMatchObject({ kind: 'held', job: null, conversationId: received.conversationId });
    const thread = API_ROUTES.deskThread.response.parse(
      await (await ask('deskThread', { conversationId: card!.conversationId! })).json(),
    );
    expect(thread.jobId).toBeNull();
    expect(thread.messages.filter((turn) => turn.id === received.turnId)).toEqual([
      {
        id: received.turnId,
        at: NOW.toISOString(),
        direction: 'inbound',
        body,
        // The email carries its sender's name; the text is from a number nobody has named.
        writer: { kind: 'customer', name: channel === 'email' ? 'New' : null },
      },
    ]);
    expect((await ask('deskTakeThread', { conversationId: received.conversationId })).status).toBe(200);
  },
);

it("shows the quote link's button on the turn that sent it as a template", async () => {
  const sent = async (templateId: string | null, body: string) => {
    const id = randomUUID();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.insert(schema.turns).values({
        id,
        businessId: scope.businessId,
        conversationId: seeded.first.conversationId,
        direction: 'outbound',
        channel: 'whatsapp',
        status: 'sent',
        body,
        approver: 'system:quote',
        templateId,
        retentionClass: 'conversation',
        occurredAt: new Date(NOW.getTime() + 5000),
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: by,
        subjectId: id,
        payload: {
          conversationId: seeded.first.conversationId,
          direction: 'outbound',
          channel: 'whatsapp',
          sender: 'system.quote',
        },
        idempotencyKey: `turn.recorded:${id}`,
        occurredAt: NOW,
        channel: 'whatsapp',
      });
    });
    return id;
  };
  const withButton = await sent(
    QUOTE_READY_TEMPLATE,
    'Hi Imogen, your quote for the shed is ready. Everything is on the link, the itemised price and the booking. Any questions, just reply here.',
  );
  const plain = await sent(null, 'Your quote is ready.');
  const thread = API_ROUTES.deskThread.response.parse(
    await (await ask('deskThread', { conversationId: seeded.first.conversationId })).json(),
  );
  expect(thread.messages.find((m) => m.id === withButton)?.button).toBe('See your quote');
  expect(thread.messages.find((m) => m.id === plain)?.button).toBeUndefined();
});

it('preserves the shared conversation reference on no-job complaints', async () => {
  const card = await withBusiness(t.db, seeded.first, async (scope) => {
    const key = `complaint:${enquiryConversation}`;
    await raiseException(scope, {
      kind: 'complaint',
      key,
      reason: 'customer_complaint',
      conversationId: enquiryConversation,
      jobId: null,
      context: {},
      by,
    });
    return API_ROUTES.deskExceptions.response
      .parse(await exceptionsQueue(scope, NOW))
      .items.find((item) => item.id === key);
  });
  expect(card).toMatchObject({ kind: 'complaint', job: null, conversationId: enquiryConversation });
});

it('shares holds between console actions and direct thread commands in both directions', async () => {
  const conversationId = enquiryConversation;
  const person = partyActor(seeded.first.parties.operator);
  await ask('deskReleaseThread', { conversationId });
  await withBusiness(t.db, seeded.first, (scope) =>
    takeThread(scope, {
      conversationId,
      by: person,
      at: NOW,
      idempotencyKey: 'cross-path-take',
    }),
  );
  expect(await (await ask('deskThread', { conversationId })).json()).toMatchObject({
    held: true,
    control: 'human',
  });
  expect(await (await ask('deskReleaseThread', { conversationId })).json()).toMatchObject({
    changed: true,
    held: false,
    control: 'desk',
  });
  expect(await withBusiness(t.db, seeded.first, (scope) => threadHold(scope, conversationId))).toEqual({
    held: false,
    by: null,
  });
  expect(await (await ask('deskTakeThread', { conversationId })).json()).toMatchObject({
    changed: true,
    held: true,
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    releaseThread(scope, {
      conversationId,
      by: person,
      at: NOW,
      idempotencyKey: 'cross-path-release',
    }),
  );
  expect(await (await ask('deskThread', { conversationId })).json()).toMatchObject({
    held: false,
    control: 'desk',
  });
});

it("shows a customer's all-contact stop on the thread, and Ben lifts it only fully named and confirmed", async () => {
  const stopped = await withBusiness(t.db, seeded.first, async (scope) => {
    const partyId = await createParty(scope, { displayName: 'Opal Testwell', createdFrom: 'staff', by });
    const identifierId = await addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: '+447700900948' },
      source: 'staff',
      by,
    });
    await recordOptOut(scope, { identifierId, partyId, scope: 'all', by });
    return {
      partyId,
      identifierId,
      conversationId: (await ensureConversation(scope, partyId, by)).conversationId,
    };
  });
  const lift = (body: unknown, as = 'operator') =>
    createApp({ auth }).request(
      `${ORIGIN}${API_ROUTES.deskLiftStop.path.replace(':partyId', stopped.partyId)}`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${as}`,
          [BUSINESS_HEADER]: seeded.first.businessId,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
  const view = async () =>
    API_ROUTES.deskThread.response.parse(
      await (await ask('deskThread', { conversationId: stopped.conversationId })).json(),
    );
  expect(await view()).toMatchObject({
    partyId: stopped.partyId,
    stop: { addresses: [{ identifierId: stopped.identifierId, kind: 'phone_e164', value: '+447700900948' }] },
  });
  const named = { identifierIds: [stopped.identifierId], reason: 'sent_in_error' };
  expect((await lift(named)).status).toBe(400);
  expect((await lift({ ...named, confirmed: true }, 'handyman')).status).toBe(403);
  expect((await view()).stop).not.toBeNull();
  const lifted = await lift({ ...named, confirmed: true });
  expect(lifted.status).toBe(200);
  expect(await lifted.json()).toEqual({ outcome: 'lifted', lifted: 1 });
  expect((await view()).stop).toBeNull();
  expect(await (await lift({ ...named, confirmed: true })).json()).toEqual({ outcome: 'no_stop' });
});

// Regression: the desk thread returned 500 once a reply recorded the customer's comparison group.
it.each(['standard', 'tailored'] as const)(
  'shows the %s thread and its presentation history without the internal comparison flags',
  async (version) => {
    const text = 'Could you fit two shelves in the kitchen?';
    const { conversationId, caseId, turnId } = await withBusiness(t.db, seeded.first, async (scope) => {
      const partyId = await createParty(scope, { displayName: 'Nina Testwell', createdFrom: 'staff', by });
      const { conversationId } = await ensureConversation(scope, partyId, by);
      const deps = { now: () => NOW, newId: () => randomUUID() };
      const { file, turn } = openConversation({ personId: partyId, text }, deps);
      file.tailoring = { version, at: file.openedAt };
      const held = await createCaseFile(scope, { file, conversationId, partyId, jobId: null, by });
      recordPresentation(file, { purpose: 'reply', sourceTurnId: turn.id, key: 'shelves' }, deps);
      await saveCaseFile(scope, held, { by, now: NOW });
      return { conversationId, caseId: file.id, turnId: turn.id };
    });

    const response = await ask('deskThread', { conversationId });
    expect(response.status).toBe(200);
    const thread = API_ROUTES.deskThread.response.parse(await response.json());
    expect(thread.messages).toMatchObject([{ id: turnId, body: text }]);
    const history = thread.why?.cases[0]?.context.presentationHistory;
    expect(history).toMatchObject([{ purpose: 'reply', sourceTurnId: turnId }]);
    expect(history![0]).not.toHaveProperty('tailoring');
    expect(history![0]).not.toHaveProperty('saidCue');
    const stored = await withBusiness(t.db, seeded.first, (scope) => loadCaseFile(scope, caseId));
    expect(stored?.file.context?.presentations).toMatchObject([{ tailoring: version, saidCue: false }]);
  },
);

it('projects stored decision reasons into the why view behind the existing thread permission', async () => {
  const { recordAgentDecision } = await import('@handy-os/desk');
  const result = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: '+447700900948',
      to: seeded.first.businessPhone,
      providerMessageId: `why-${randomUUID()}`,
      body: 'Two shelves to fit, please.',
    },
    { now: () => NOW },
  );
  if (result.outcome !== 'recorded') throw new Error('turn not recorded');
  const caseFileId = randomUUID();
  await withBusiness(t.db, seeded.first, async (scope) => {
    const { file } = openConversation(
      { personId: result.partyId, text: 'Two shelves to fit, please.', at: NOW.toISOString() },
      { newId: (prefix) => (prefix === 'turn' ? result.turnId : randomUUID()) },
    );
    file.id = caseFileId;
    await createCaseFile(scope, {
      file,
      conversationId: result.conversationId,
      partyId: result.partyId,
      jobId: null,
      by,
    });
    await recordAgentDecision(scope, {
      caseFileId,
      turnId: result.turnId,
      agent: 'lead',
      action: 'send_message',
      rationale: 'The shelf count is confirmed; ask about the wall.',
      autonomy: 'auto',
      idempotencyKey: `why-${caseFileId}`,
      at: NOW,
    });
  });
  const response = await ask('deskThread', { conversationId: result.conversationId });
  expect(response.status).toBe(200);
  const view = API_ROUTES.deskThread.response.parse(await response.json());
  expect(view.why?.cases).toEqual([
    expect.objectContaining({
      caseFileId,
      context: expect.objectContaining({ reading: null }),
      decisions: [
        expect.objectContaining({
          action: 'send_message',
          reason: 'The shelf count is confirmed; ask about the wall.',
        }),
      ],
    }),
  ]);
  expect(view.why?.quotes).toEqual([]);
  expect((await ask('deskThread', { conversationId: result.conversationId }, 'handyman')).status).toBe(403);
  expect((await ask('deskThread', { conversationId: seeded.second.conversationId })).status).toBe(404);
});

/** A turn as the channel layer stores it, for what no inbound door records: replies and a finished call. */
async function storedTurn(
  conversationId: string,
  turn: { at: Date; body: string; callSummary?: string } & (
    { channel: 'whatsapp'; approver: Actor } | { channel: 'call' }
  ),
) {
  const id = randomUUID();
  const direction = turn.channel === 'call' ? 'inbound' : 'outbound';
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx.insert(schema.turns).values({
      id,
      businessId: scope.businessId,
      conversationId,
      direction,
      channel: turn.channel,
      status: direction === 'inbound' ? 'received' : 'sent',
      body: turn.body,
      callSummary: turn.callSummary ?? null,
      approver: turn.channel === 'whatsapp' ? turn.approver : null,
      retentionClass: 'conversation',
      occurredAt: turn.at,
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: by,
      subjectId: id,
      payload: { conversationId, direction, channel: turn.channel },
      idempotencyKey: `turn.recorded:${id}`,
    });
  });
  return id;
}

// Intent (HAO-269 change 6): every message shows its writer, an automatic one as the agent, and a
// call is one element with its summary and named lines.
describe('who wrote each message', () => {
  const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
  const transcript = '[Ben]: When would suit you?\n[Customer]: This week, if you can.';
  const read = async (conversationId: string) =>
    API_ROUTES.deskThread.response.parse(await (await ask('deskThread', { conversationId })).json());

  it('names the customer, the agent and the person who replied, and lays a call out', async () => {
    const first = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: '+447700900951',
        to: seeded.first.businessPhone,
        providerMessageId: `writers-${randomUUID()}`,
        body: 'My kitchen tap is dripping.',
      },
      { now: () => NOW },
    );
    if (first.outcome !== 'recorded') throw new Error('turn not recorded');
    const { conversationId } = first;
    const ben = await withBusiness(t.db, seeded.first, (scope) =>
      createParty(scope, { displayName: 'Ben Testwell', createdFrom: 'staff', by }),
    );
    const reply = (at: Date, body: string, approver: Actor) =>
      storedTurn(conversationId, { channel: 'whatsapp', at, body, approver });
    await reply(minutes(1), 'Is the drip from the spout?', 'agent:desk');
    await reply(minutes(2), 'I will ring you now.', partyActor(ben));
    const call = await storedTurn(conversationId, {
      channel: 'call',
      at: minutes(3),
      body: transcript,
      callSummary: 'A time this week was discussed.',
    });
    await reply(minutes(9), 'A reminder about your visit.', systemActor('reminders'));

    const { messages } = await read(conversationId);
    const customer = messages[0]!.writer.name;
    expect(messages.map((message) => message.writer)).toEqual([
      { kind: 'customer', name: customer },
      { kind: 'agent', name: 'Handy' },
      { kind: 'human', name: 'Ben' },
      { kind: 'customer', name: customer },
      { kind: 'agent', name: 'Handy' },
    ]);
    expect(messages.filter((message) => message.call).map((message) => message.id)).toEqual([call]);
    expect(messages[3]!.call).toEqual({
      state: 'ended',
      customer,
      durationSeconds: null,
      summary: 'A time this week was discussed.',
      lines: [
        { speaker: 'Ben', said: 'When would suit you?' },
        { speaker: customer ?? 'Customer', said: 'This week, if you can.' },
      ],
    });
  });

  it('asks for a missing summary once, for the desk only and only for a call of that thread', async () => {
    const conversationId = enquiryConversation;
    const turnId = await storedTurn(conversationId, { channel: 'call', at: NOW, body: transcript });
    const params = { conversationId, turnId };
    expect((await ask('deskSummariseCall', params, 'handyman')).status).toBe(403);
    expect(
      (await ask('deskSummariseCall', { ...params, conversationId: seeded.first.conversationId })).status,
    ).toBe(404);
    expect(await (await ask('deskSummariseCall', params)).json()).toEqual({ queued: true });
    expect(await (await ask('deskSummariseCall', params)).json()).toEqual({ queued: false });
    expect(
      await t.admin(`select payload from queue.jobs where payload->>'turnId' = $1`, [turnId]),
    ).toHaveLength(1);
  });
});

describe('photos and videos in the desk thread', () => {
  // Intent: the captain's report that the desk conversation shows no customer images or videos.
  // HAO-847: a stored photo on a turn with no job was left out of the thread.
  it('gives a read link for each stored file on a turn that has no job', async () => {
    const store = memoryObjectStore({ durability: 'stored' });
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const received = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: '+447700900321',
        to: seeded.first.businessPhone,
        body: '',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        media: [{ contentType: 'image/jpeg', ref: 'photo' }],
      },
      { now: () => NOW },
    );
    if (received.outcome !== 'recorded') throw new Error('missing test turn');
    await storeCustomerTurnMedia(t.db, seeded.first, received.turnId, {
      store,
      provider: { read: async () => ({ bytes, contentType: 'image/jpeg' }) },
    });
    const response = await createApp({ auth, photos: store }).request(
      `${ORIGIN}/v1/desk/threads/${received.conversationId}`,
      { headers: { authorization: 'Bearer operator', [BUSINESS_HEADER]: seeded.first.businessId } },
    );
    const view = API_ROUTES.deskThread.response.parse(await response.json());
    expect(view.messages.find((m) => m.id === received.turnId)?.media).toEqual([
      { url: expect.stringMatching(/object-reads\//), kind: 'photo' },
    ]);
  });
});
