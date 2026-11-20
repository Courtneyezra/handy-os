import { customerInputSequence } from '@handy-os/comms';
/** V1 step 8 scripted journeys: real services and queue handlers, invented people, no model or wire. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import {
  openJobMaskedSession,
  conversationControl,
  conversationOf,
  deliveryReported,
  notifyHandyman,
  receiveMessage,
  sendHandymanMessage,
  placeAssignedCall,
  sendMessage,
  setConversationControl,
  beginInboundCall,
  onAssigneeAnswered,
  onCustomerAnswered,
  onBridgeWhisper,
  onBridgeAccepted,
  onInboundDialEnded,
  setMaskedNumber,
} from '@handy-os/comms';
import { createFakeProviders, createFakeVoiceProvider, setTestSetting } from '@handy-os/comms/testing';
import { agentActor, partyActor, systemActor } from '@handy-os/contracts';
import {
  appendEvent,
  schema,
  withBusiness,
  writeSetting,
  type BusinessScope,
  type Database,
  type Transaction,
} from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, type DeskLike } from '@handy-os/desk';
import { addIdentifier, createParty, loadPrincipal } from '@handy-os/identity';
import { createFakePaymentProvider } from '@handy-os/money';
import {
  respondToOffer,
  startOfferChain,
  reassignAcceptedJob,
  reviewAcceptedAssignment,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, createFakeNotifier } from '@handy-os/orchestration/testing';
import { approveOrEditQuote, loadCurrentQuoteVersions } from '@handy-os/quoting';
import { OFFICE_HOURS, addWorkingMinutes } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { createHandymanNotifier } from './handyman-notifier';
import { queueHandlers } from './handlers';
import { handleInboundTurn } from './desk-intake';

const TEST = systemActor('step8-test');
const NOW = new Date('2026-10-09T16:30:00Z'); // Friday 17:30 UK: two office hours end Monday 09:30.
/** The business's one masked number here, given to each test's handyman: a drama-range mobile, never a person's. */
const POOL = '+447700900997';
const SID = `HX${'8'.repeat(32)}`;
const step8Voice = createFakeVoiceProvider();
let t: TestDatabase;
let business: SeededBusiness;
let serial = 840;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());
const inside = <T>(work: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, work);
async function setting(key: string, value: unknown) {
  await inside(async (scope) => {
    await writeSetting(scope, { key, value, by: TEST });
  });
}
/** Give this test's handyman the one masked number, taking it from whoever held it before. */
async function giveNumber(handyman: string) {
  await setTestSetting(t.db, business, 'call.pool_numbers', [POOL]);
  await withBusiness(t.db, business, async (scope) => {
    const holders = await scope.tx
      .select({ partyId: schema.contractorProfiles.partyId })
      .from(schema.contractorProfiles)
      .where(eq(schema.contractorProfiles.maskedNumber, POOL));
    for (const holder of holders)
      if (holder.partyId !== handyman)
        await setMaskedNumber(scope, { partyId: holder.partyId, maskedNumber: null, by: TEST }, NOW);
    await setMaskedNumber(scope, { partyId: handyman, maskedNumber: POOL, by: TEST }, NOW);
  });
}

async function fixture() {
  const phone = `+447700900${serial++}`;
  const customer = await inside(async (scope) => {
    const id = await createParty(scope, { displayName: 'Invented Customer', createdFrom: 'staff', by: TEST });
    await addIdentifier(scope, {
      partyId: id,
      address: { kind: 'phone_e164', value: phone },
      source: 'test',
      by: TEST,
    });
    return id;
  });
  const skill = `test_${randomUUID()}`;
  const handyman = await addTestHandyman(t.db, business, { skills: [skill], now: NOW });
  const next = await addTestHandyman(t.db, business, { skills: [skill], now: NOW });
  const handymanPhone = `+447700900${serial++}`;
  await inside((scope) =>
    addIdentifier(scope, {
      partyId: handyman,
      address: { kind: 'phone_e164', value: handymanPhone },
      source: 'test',
      by: TEST,
    }),
  );
  const jobId = await addTestJob(t.db, business, {
    customerPartyId: customer,
    skills: [skill],
    priced: true,
  });
  const candidates = [handyman, next].map((contractorPartyId) => ({
    contractorPartyId,
    skills: [skill],
    distanceMiles: 1,
    firstFreeDay: '2026-10-12',
    freeDays: 2,
  }));
  const match = async (_scope: BusinessScope, query: { exclude?: readonly string[] }) =>
    candidates.filter((c) => !query.exclude?.includes(c.contractorPartyId));
  const step = await inside((scope) => startOfferChain(scope, { jobId, by: TEST }, NOW, { match }));
  if (step.outcome !== 'offered') throw new Error('fixture needs an offer');
  const principal = (id: string) => inside((scope) => loadPrincipal(scope, id));
  const answer = async (response: 'accepted' | 'declined') =>
    inside(async (scope) =>
      respondToOffer(
        scope,
        { offerId: step.offerId, response, by: (await loadPrincipal(scope, handyman))! },
        NOW,
        { match },
      ),
    );
  const writes = async (words: string) => {
    const arrived = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: phone,
        to: business.businessPhone,
        body: words,
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => NOW },
    );
    if (arrived.outcome !== 'recorded') throw new Error('fixture needs a recorded turn');
    return arrived;
  };
  const notice = {
    jobId,
    contractorPartyId: handyman,
    kind: 'offer' as const,
    idempotencyKey: `offer.notify:${step.offerId}`,
  };
  return {
    customer,
    phone,
    handyman,
    handymanPhone,
    next,
    jobId,
    step,
    answer,
    writes,
    principal,
    notice,
    match,
  };
}
const refusesDesk: DeskLike = {
  handleTurn: async () => {
    throw new Error('no AI after acceptance');
  },
  clockPass: async () => {
    throw new Error('no clock');
  },
};
const cards = () => inside((scope) => listOpenExceptions(scope));

describe('V1: cold-window notices are delivered or visibly held for Ben', () => {
  it.each([undefined, SID, { id: SID, approved: false }, { id: 'bad', approved: true }])(
    'holds unapproved or invalid configuration %j without SMS',
    async (configured) => {
      await setting('app.public_origin', 'https://app.example.invalid');
      await setting('comms.approved_templates', configured ? { handy_handyman_notice: configured } : {});
      const f = await fixture();
      const providers = createFakeProviders(randomUUID());
      const notifier = createHandymanNotifier(t.db, providers);
      const notice = {
        businessId: business.businessId,
        offerId: f.step.offerId,
        expiresAt: f.step.expiresAt,
        answerWithinMinutes: 30,
        ...f.notice,
      };
      expect(await notifier.offerMade(notice)).toBe('held');
      expect(await notifier.offerMade(notice)).toBe('held');
      expect(providers.messaging.sent).toEqual([]);
      expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(1);
      expect((await cards()).find((card) => card.jobId === f.jobId)?.reason).toBe('message_unsent');
    },
  );

  it('uses approved operational copy and configured SID once, then exposes a failed delivery to Ben', async () => {
    await setting('app.public_origin', 'https://app.example.invalid');
    await setting('comms.approved_templates', { handy_handyman_notice: { id: SID, approved: true } });
    const f = await fixture();
    const providers = createFakeProviders('step8');
    const result = await notifyHandyman(t.db, business, f.notice, { providers, now: () => NOW });
    expect(result.outcome).toBe('sent');
    const wire = providers.messaging.sent[0]!;
    expect(wire).toMatchObject({
      channel: 'whatsapp',
      template: {
        id: SID,
        variables: {
          '1': 'A job has been offered to you. Please answer within 30 minutes.',
          '2': 'Test job',
          '3': 'Nottingham',
          '4': `https://app.example.invalid/jobs/${f.jobId}`,
        },
      },
    });
    expect(wire.body).not.toMatch(/£|2 Test Street/);
    await notifyHandyman(t.db, business, f.notice, { providers, now: () => NOW });
    expect(providers.messaging.sent).toHaveLength(1);
    await deliveryReported(
      t.db,
      business,
      { deliveryId: wire.id, status: 'failed', code: 63016 },
      { providers, now: () => NOW },
    );
    expect(providers.messaging.sent).toHaveLength(1);
    expect((await cards()).find((card) => card.jobId === f.jobId)).toMatchObject({
      kind: 'message_unsent',
      context: { refusal: 'handyman_notice_window_shut' },
    });
  });

  it('holds missing providers and immediate failure, including quote notices', async () => {
    const f = await fixture();
    await f.answer('accepted');
    const handlers = queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
      payments: createFakePaymentProvider(),
      providers: null,
    });
    await handlers['handyman.notify'](
      {
        id: randomUUID(),
        businessId: business.businessId,
        type: 'handyman.notify',
        attempt: 1,
        payload: {
          jobId: f.jobId,
          contractorPartyId: f.handyman,
          kind: 'quote_to_approve',
          subjectId: randomUUID(),
        },
      },
      NOW,
    );
    expect((await cards()).find((card) => card.jobId === f.jobId)).toMatchObject({
      context: { refusal: 'handyman_notice_providers_unconfigured' },
    });
    const providers = createFakeProviders(randomUUID());
    providers.messaging.failNext('whatsapp', f.handymanPhone, 63007);
    expect(await notifyHandyman(t.db, business, f.notice, { providers, now: () => NOW })).toMatchObject({
      outcome: 'failed',
    });
    expect(providers.messaging.sent).toEqual([]);
    expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(2);
  });
});

function transferBeforeContactLock(transfer: (scope: BusinessScope) => Promise<unknown>): Database {
  let transferred = false;
  return new Proxy(t.db, {
    get(db, key) {
      if (key !== 'transaction') {
        const value: unknown = Reflect.get(db, key);
        return typeof value === 'function' ? value.bind(db) : value;
      }
      return (work: (tx: Transaction) => Promise<unknown>) =>
        db.transaction(async (tx) => {
          const queryProxy = (query: object, conversation = false): object =>
            new Proxy(query, {
              get(target, method) {
                const value: unknown = Reflect.get(target, method);
                if (typeof value !== 'function') return value;
                if (method === 'then') return value.bind(target);
                return (...args: unknown[]) => {
                  if (method === 'for' && conversation && !transferred) {
                    transferred = true;
                    return transfer({ businessId: business.businessId, tx }).then(() =>
                      Reflect.apply(value, target, args),
                    );
                  }
                  const next: unknown = Reflect.apply(value, target, args);
                  return next && typeof next === 'object'
                    ? queryProxy(
                        next,
                        conversation || (method === 'from' && args[0] === schema.conversations),
                      )
                    : next;
                };
              },
            });
          return work(
            new Proxy(tx, {
              get(target, method) {
                const value: unknown = Reflect.get(target, method);
                if (typeof value !== 'function') return value;
                if (method === 'select')
                  return (...args: unknown[]) => queryProxy(Reflect.apply(value, target, args));
                return value.bind(target);
              },
            }),
          );
        });
    },
  });
}

describe('V1: accepted contact has one voice and Ben can step in', () => {
  it('does not carry a pre-acceptance AI reply by SMS after transfer', async () => {
    const f = await fixture();
    await f.writes('Here are the details.');
    const providers = createFakeProviders(randomUUID());
    const sent = await sendMessage(
      t.db,
      business,
      {
        preparedThrough: await withBusiness(t.db, business, (scope) =>
          customerInputSequence(scope, f.customer),
        ),
        sender: 'agent.desk',
        approver: agentActor('desk'),
        toPartyId: f.customer,
        jobId: f.jobId,
        body: 'An old reply.',
        runId: 'step8-before-acceptance',
        idempotencyKey: randomUUID(),
      },
      { providers, now: () => NOW },
    );
    expect(sent.outcome).toBe('sent');
    if (sent.outcome !== 'sent') throw new Error('expected initial WhatsApp send');
    await f.answer('accepted');
    expect(
      await deliveryReported(
        t.db,
        business,
        {
          deliveryId: sent.deliveryId!,
          status: 'failed',
          code: 63024,
        },
        { providers, now: () => NOW },
      ),
    ).toMatchObject({ outcome: 'failed' });
    expect(providers.messaging.sent.map((message) => message.channel)).toEqual(['whatsapp']);
  });

  it('permits the deterministic picker on assigned booked work while refusing general replies', async () => {
    const f = await fixture();
    await f.writes('Can we move the booked date?');
    await f.answer('accepted');
    await inside(async (scope) => {
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, f.jobId)));
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, f.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: f.jobId,
        payload: { from: job!.stage, to: 'scheduled' },
        idempotencyKey: randomUUID(),
      });
    });
    const providers = createFakeProviders(randomUUID());
    const message = {
      preparedThrough: await withBusiness(t.db, business, (scope) =>
        customerInputSequence(scope, f.customer),
      ),
      sender: 'agent.desk' as const,
      approver: agentActor('desk'),
      toPartyId: f.customer,
      jobId: f.jobId,
      body: "Choose a new date from your handyman's diary: https://app.example.invalid/quote/test#change-date\n\nYour booking stays until you confirm.",
      runId: 'step8-picker',
      idempotencyKey: randomUUID(),
    };
    expect(await sendMessage(t.db, business, message, { providers, now: () => NOW })).toMatchObject({
      outcome: 'refused',
      reason: 'person_in_control',
    });
    expect(
      await sendMessage(
        t.db,
        business,
        { ...message, datePicker: true, idempotencyKey: randomUUID() },
        { providers, now: () => NOW },
      ),
    ).toMatchObject({ outcome: 'sent' });
    expect(providers.messaging.sent).toHaveLength(1);
  });

  it.each(['retained', 'reassigned', 'declined'] as const)(
    'checks the current lead before delayed SMS fallback after the assignment is %s',
    async (transition) => {
      const f = await fixture();
      await f.writes('Here are the details.');
      await f.answer('accepted');
      // His own words fall back to SMS only from his masked number (PRD requirement 18).
      await giveNumber(f.handyman);
      await withBusiness(t.db, business, (scope) =>
        openJobMaskedSession(
          scope,
          {
            jobId: f.jobId,
            contractorPartyId: f.handyman,
            by: systemActor('test'),
          },
          NOW,
        ),
      );
      onTestFinished(() => setTestSetting(t.db, business, 'call.pool_numbers', []));
      const providers = createFakeProviders(randomUUID());
      const sent = await sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, f.customer),
          ),
          sender: 'contractor.message',
          approver: partyActor(f.handyman),
          toPartyId: f.customer,
          jobId: f.jobId,
          body: 'Happy to help with the tap.',
          idempotencyKey: randomUUID(),
        },
        { providers, now: () => NOW },
      );
      expect(sent.outcome).toBe('sent');
      if (sent.outcome !== 'sent') throw new Error('expected initial WhatsApp send');
      if (transition === 'declined') await f.answer('declined');
      if (transition === 'reassigned') {
        const operator = (await f.principal(business.parties.operator))!;
        await inside((scope) =>
          reassignAcceptedJob(
            scope,
            {
              jobId: f.jobId,
              contractorPartyId: f.next,
              by: operator,
            },
            NOW,
          ),
        );
      }
      const report = await deliveryReported(
        t.db,
        business,
        {
          deliveryId: sent.deliveryId!,
          status: 'failed',
          code: 63024,
        },
        { providers, now: () => NOW },
      );
      expect(report.outcome).toBe(transition === 'retained' ? 'fell_back' : 'failed');
      expect(providers.messaging.sent.map((message) => message.channel)).toEqual(
        transition === 'retained' ? ['whatsapp', 'sms'] : ['whatsapp'],
      );
      if (transition === 'retained') expect(providers.messaging.sent.at(-1)?.from).toBe(POOL);
    },
  );

  it.each(['acceptance', 'reassignment', 'decline', 'Ben takeover'] as const)(
    'keeps a %s completed just before intake acquires the contact lock',
    async (transition) => {
      const f = await fixture();
      await f.writes('Details of the old job.');
      await f.answer('accepted');
      await inside(async (scope) => {
        await scope.tx
          .update(schema.jobs)
          .set({ stage: 'done' })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, f.jobId)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: TEST,
          subjectId: f.jobId,
          payload: { from: 'quoted', to: 'done' },
          idempotencyKey: randomUUID(),
        });
      });
      const reply = await f.writes('I have another job.');
      const nextJob = await addTestJob(t.db, business, {
        customerPartyId: f.customer,
        skills: ['test'],
        priced: true,
      });
      const offer = await inside((scope) =>
        startOfferChain(scope, { jobId: nextJob, by: TEST }, NOW, { match: f.match }),
      );
      if (offer.outcome !== 'offered') throw new Error('expected next offer');
      if (transition === 'reassignment' || transition === 'decline')
        await inside(async (scope) =>
          respondToOffer(
            scope,
            {
              offerId: offer.offerId,
              response: 'accepted',
              by: (await loadPrincipal(scope, offer.contractorPartyId))!,
            },
            NOW,
            { match: f.match },
          ),
        );
      const db = transferBeforeContactLock(async (scope) => {
        if (transition === 'Ben takeover')
          return setConversationControl(scope, {
            conversationId: reply.conversationId,
            control: 'human',
            by: partyActor(business.parties.operator),
            at: NOW,
          });
        if (transition === 'reassignment')
          return reassignAcceptedJob(
            scope,
            {
              jobId: nextJob,
              contractorPartyId: f.next,
              by: (await loadPrincipal(scope, business.parties.operator))!,
            },
            NOW,
          );
        if (transition === 'decline')
          return respondToOffer(
            scope,
            {
              offerId: offer.offerId,
              response: 'declined',
              by: (await loadPrincipal(scope, offer.contractorPartyId))!,
            },
            NOW,
            { match: f.match },
          );
        return respondToOffer(
          scope,
          {
            offerId: offer.offerId,
            response: 'accepted',
            by: (await loadPrincipal(scope, offer.contractorPartyId))!,
          },
          NOW,
          { match: f.match },
        );
      });
      const handled = handleInboundTurn(db, business, reply.turnId, {
        desk: refusesDesk,
        now: () => NOW,
        quietMs: 0,
      });
      if (transition === 'acceptance' || transition === 'reassignment')
        expect(await handled).toMatchObject({
          outcome: 'routed',
          contractorPartyId: transition === 'acceptance' ? offer.contractorPartyId : f.next,
        });
      else await expect(handled).rejects.toThrow('the desk could not handle');
      expect(await inside((scope) => conversationOf(scope, f.customer))).toMatchObject({
        control: transition === 'Ben takeover' ? 'human' : transition === 'decline' ? 'desk' : 'handyman',
      });
    },
  );

  it('returns ended handyman contact to the desk when no live jobs remain', async () => {
    const f = await fixture();
    await f.writes('Details.');
    await f.answer('accepted');
    await inside(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, f.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: f.jobId,
        payload: { from: 'quoted', to: 'done' },
        idempotencyKey: randomUUID(),
      });
    });
    const reply = await f.writes('I have another job.');
    await expect(
      handleInboundTurn(t.db, business, reply.turnId, { desk: refusesDesk, now: () => NOW, quietMs: 0 }),
    ).rejects.toThrow('the desk could not handle');
    expect(await inside((scope) => conversationOf(scope, f.customer))).toMatchObject({ control: 'desk' });
  });

  it('transfers both directions once before booking; stale AI cannot send', async () => {
    const f = await fixture();
    const first = await f.writes('Here are the details.');
    const oldRevision = await inside((scope) => conversationControl(scope, first.conversationId));
    const accepted = await f.answer('accepted');
    expect(accepted).toMatchObject({ changed: true });
    expect(await f.answer('accepted')).toMatchObject({ changed: false });
    expect(await inside((scope) => conversationOf(scope, f.customer))).toMatchObject({ control: 'handyman' });
    const reply = await f.writes('Can we talk about the tap?');
    expect(
      await handleInboundTurn(t.db, business, reply.turnId, {
        desk: refusesDesk,
        now: () => NOW,
        quietMs: 0,
      }),
    ).toMatchObject({ outcome: 'routed', contractorPartyId: f.handyman });
    const providers = createFakeProviders(randomUUID());
    const stale = {
      preparedThrough: await withBusiness(t.db, business, (scope) =>
        customerInputSequence(scope, f.customer),
      ),
      sender: 'agent.desk' as const,
      approver: agentActor('desk'),
      toPartyId: f.customer,
      body: 'An old draft.',
      runId: 'step8-stale',
      idempotencyKey: 'step8-stale',
      contactRevision: oldRevision.revision,
    };
    expect(await sendMessage(t.db, business, stale, { providers, now: () => NOW })).toMatchObject({
      outcome: 'refused',
      reason: 'person_in_control',
    });
    expect(
      await sendHandymanMessage(
        t.db,
        business,
        {
          jobId: f.jobId,
          contractorPartyId: f.handyman,
          text: 'Happy to help with the tap.',
          idempotencyKey: 'step8-human',
        },
        { providers, now: () => NOW },
      ),
    ).toMatchObject({ outcome: 'sent' });
    // The approved quote link remains deliverable under assigned contact.
    expect(
      await sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, f.customer),
          ),
          sender: 'system.quote',
          approver: systemActor('quote'),
          toPartyId: f.customer,
          body: 'Your approved quote link.',
          jobId: f.jobId,
          idempotencyKey: 'step8-quote',
        },
        { providers, now: () => NOW },
      ),
    ).toMatchObject({ outcome: 'sent' });
    await f.answer('declined');
    expect(await inside((scope) => conversationOf(scope, f.customer))).toMatchObject({ control: 'desk' });
    expect(
      await sendMessage(
        t.db,
        business,
        { ...stale, idempotencyKey: 'step8-stale-after-return' },
        { providers, now: () => NOW },
      ),
    ).toMatchObject({ outcome: 'refused', reason: 'person_in_control' });
    expect(
      await sendHandymanMessage(
        t.db,
        business,
        { jobId: f.jobId, contractorPartyId: f.handyman, text: 'Old handyman.', idempotencyKey: 'step8-old' },
        { providers, now: () => NOW },
      ),
    ).toMatchObject({ outcome: 'absent' });
  });

  it('reassigns atomically and preserves Ben’s explicit takeover', async () => {
    const f = await fixture();
    await f.writes('Details.');
    await f.answer('accepted');
    const operator = (await f.principal(business.parties.operator))!;
    await inside((scope) =>
      reassignAcceptedJob(scope, { jobId: f.jobId, contractorPartyId: f.next, by: operator }, NOW),
    );
    const reply = await f.writes('Which day works?');
    expect(
      await handleInboundTurn(t.db, business, reply.turnId, {
        desk: refusesDesk,
        now: () => NOW,
        quietMs: 0,
      }),
    ).toMatchObject({ outcome: 'routed', contractorPartyId: f.next });
    const providers = createFakeProviders(randomUUID());
    expect(
      await sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, f.customer),
          ),
          sender: 'desk.human_reply',
          approver: partyActor(operator.partyId),
          toPartyId: f.customer,
          jobId: f.jobId,
          body: 'Ben here, I can help.',
          idempotencyKey: 'step8-ben-reply',
        },
        { providers, now: () => NOW },
      ),
    ).toMatchObject({ outcome: 'sent' });
    await inside((scope) =>
      reassignAcceptedJob(scope, { jobId: f.jobId, contractorPartyId: f.handyman, by: operator }, NOW),
    );
    expect(await inside((scope) => conversationOf(scope, f.customer))).toMatchObject({ control: 'human' });
    expect(
      await sendMessage(
        t.db,
        business,
        {
          preparedThrough: await withBusiness(t.db, business, (scope) =>
            customerInputSequence(scope, f.customer),
          ),
          sender: 'contractor.message',
          approver: partyActor(f.handyman),
          toPartyId: f.customer,
          body: 'I cannot interrupt Ben.',
          jobId: f.jobId,
          idempotencyKey: 'step8-ben-owner',
        },
        { providers, now: () => NOW },
      ),
    ).toMatchObject({ outcome: 'refused', reason: 'person_in_control' });
    expect(providers.messaging.sent).toHaveLength(1);
    expect(
      await placeAssignedCall(
        t.db,
        (await f.principal(f.handyman))!,
        { jobId: f.jobId },
        {
          voice: step8Voice,
          providers,
          publicBaseUrl: 'https://api.example.invalid',
          now: () => NOW,
        },
      ),
    ).toMatchObject({ ok: false, reason: 'forbidden' });
  });
});

describe('V1: pending voice bridges retain current contact authorization', () => {
  const transitions = ['retained', 'reassigned', 'declined', 'Ben takeover'] as const;
  async function change(
    f: Awaited<ReturnType<typeof fixture>>,
    transition: (typeof transitions)[number],
    conversationId: string,
  ) {
    if (transition === 'declined') await f.answer('declined');
    if (transition === 'reassigned') {
      const operator = (await f.principal(business.parties.operator))!;
      await inside((scope) =>
        reassignAcceptedJob(
          scope,
          {
            jobId: f.jobId,
            contractorPartyId: f.next,
            by: operator,
          },
          NOW,
        ),
      );
    }
    if (transition === 'Ben takeover')
      await inside((scope) =>
        setConversationControl(scope, {
          conversationId,
          control: 'human',
          by: partyActor(business.parties.operator),
          at: NOW,
        }),
      );
  }

  it.each(transitions)('checks first outbound dial and callback retry after %s', async (transition) => {
    for (const retry of [false, true]) {
      const f = await fixture();
      const turn = await f.writes('Please call about the job.');
      await giveNumber(f.handyman);
      onTestFinished(() => setTestSetting(t.db, business, 'call.pool_numbers', []));
      await f.answer('accepted');
      const deps = {
        publicBaseUrl: 'https://api.example.invalid',
        voice: step8Voice,
        now: () => NOW,
      };
      const call = await placeAssignedCall(t.db, (await f.principal(f.handyman))!, { jobId: f.jobId }, deps);
      expect(call.ok).toBe(true);
      if (!call.ok) throw new Error('expected pending bridge');
      const answer = { answeredBy: 'human', callSid: null };
      if (retry)
        expect(await onAssigneeAnswered(t.db, business, call.bridgeId, answer, deps)).toContain('<Dial');
      await change(f, transition, turn.conversationId);
      const twiml = await onAssigneeAnswered(t.db, business, call.bridgeId, answer, deps);
      if (transition === 'retained') expect(twiml).toContain(f.phone);
      else expect(twiml).toContain('<Hangup/>');
      await onCustomerAnswered(
        t.db,
        business,
        call.bridgeId,
        {
          callStatus: 'answered',
          callSid: null,
          durationSeconds: null,
        },
        deps,
      );
      const [bridge] = await t.admin<{ status: string }>('select status from bridge_calls where id = $1', [
        call.bridgeId,
      ]);
      expect(bridge?.status).toBe(
        transition === 'retained' ? 'connected' : retry ? 'connecting' : 'ringing_assignee',
      );
    }
  });

  it.each(transitions)(
    'checks inbound redial, whisper and connection after %s, retaining Ben assistance',
    async (transition) => {
      const f = await fixture();
      const turn = await f.writes('Please call about the job.');
      await f.answer('accepted');
      await setting('call.ben_e164', '+447700900999');
      const deps = {
        publicBaseUrl: 'https://api.example.invalid',
        voice: step8Voice,
        now: () => NOW,
      };
      const inbound = { callSid: `CA${randomUUID()}`, from: f.phone, to: business.businessPhone };
      expect(await beginInboundCall(t.db, business, inbound, deps)).toContain(f.handymanPhone);
      const [bridge] = await t.admin<{ id: string }>(
        'select id from bridge_calls where parent_call_sid = $1',
        [inbound.callSid],
      );
      if (!bridge) throw new Error('expected inbound bridge');
      await change(f, transition, turn.conversationId);
      const redial = await beginInboundCall(t.db, business, inbound, deps);
      const whisper = await onBridgeWhisper(t.db, business, bridge.id, deps);
      const connected = await onBridgeAccepted(t.db, business, bridge.id, '1', deps);
      if (transition === 'retained') {
        expect(redial).toContain(f.handymanPhone);
        expect(whisper).toContain('<Gather');
        expect(connected).not.toContain('<Hangup');
      } else {
        expect(redial).toContain('<Hangup/>');
        expect(whisper).toContain('<Hangup/>');
        expect(connected).toContain('<Hangup/>');
        const [pending] = await t.admin<{ status: string }>('select status from bridge_calls where id = $1', [
          bridge.id,
        ]);
        expect(pending?.status).toBe('ringing_assignee');
        expect(
          await onInboundDialEnded(
            t.db,
            business,
            bridge.id,
            'assignee',
            {
              dialStatus: 'no-answer',
              dialCallSid: null,
              durationSeconds: null,
            },
            deps,
          ),
        ).toContain('+447700900999');
        expect(await beginInboundCall(t.db, business, inbound, deps)).toContain('+447700900999');
      }
    },
  );
});

describe('V1: accepted review deadline assists Ben within working hours', () => {
  const orderedReview = (
    assignmentId: string,
    at: Date,
    beforeJobLock?: (scope: BusinessScope) => Promise<unknown>,
  ) =>
    inside(async (scope) => {
      let jobLocked = false;
      const wrap = (query: object, table?: unknown, locking = false): object =>
        new Proxy(query, {
          get(target, method) {
            const value: unknown = Reflect.get(target, method);
            if (typeof value !== 'function') return value;
            if (method === 'then')
              return (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
                (async () => {
                  if (locking && table === schema.assignments && !jobLocked)
                    throw new Error('assignment lock precedes the job lock held by transfers');
                  if (locking && table === schema.jobs && !jobLocked) await beforeJobLock?.(scope);
                  const result: unknown = await target;
                  if (locking && table === schema.jobs) jobLocked = true;
                  return result;
                })().then(resolve, reject);
            return (...args: unknown[]) => {
              const next: unknown = Reflect.apply(value, target, args);
              return next && typeof next === 'object'
                ? wrap(next, method === 'from' ? args[0] : table, locking || method === 'for')
                : next;
            };
          },
        });
      const tx = new Proxy(scope.tx, {
        get(target, method) {
          const value: unknown = Reflect.get(target, method);
          if (typeof value !== 'function') return value;
          return method === 'select'
            ? (...args: unknown[]) => wrap(Reflect.apply(value, target, args))
            : value.bind(target);
        },
      });
      return reviewAcceptedAssignment({ ...scope, tx }, assignmentId, at);
    });

  it('locks the job first for deferred, held, repeated and missing reviews', async () => {
    const f = await fixture();
    const accepted = await f.answer('accepted');
    if (accepted.response !== 'accepted') throw new Error('expected acceptance');
    const due = addWorkingMinutes(NOW, 120, OFFICE_HOURS);
    const backstop = addWorkingMinutes(due, 120, OFFICE_HOURS);
    expect(await orderedReview(accepted.assignmentId, NOW)).toBe('deferred');
    expect(await orderedReview(accepted.assignmentId, due)).toBe('nudged');
    expect(await orderedReview(accepted.assignmentId, backstop)).toBe('held');
    expect(await orderedReview(accepted.assignmentId, backstop)).toBe('held');
    expect(await orderedReview(randomUUID(), backstop)).toBe('skipped');
    expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(1);
  });

  it.each(['decline', 'reassign'] as const)(
    'rereads eligibility when %s wins after the assignment lookup',
    async (change) => {
      const f = await fixture();
      const accepted = await f.answer('accepted');
      if (accepted.response !== 'accepted') throw new Error('expected acceptance');
      const due = addWorkingMinutes(NOW, 120, OFFICE_HOURS);
      expect(
        await orderedReview(accepted.assignmentId, due, async (scope) => {
          if (change === 'decline')
            return respondToOffer(
              scope,
              {
                offerId: f.step.offerId,
                response: 'declined',
                by: (await loadPrincipal(scope, f.handyman))!,
              },
              due,
              { match: f.match },
            );
          return reassignAcceptedJob(
            scope,
            {
              jobId: f.jobId,
              contractorPartyId: f.next,
              by: (await loadPrincipal(scope, business.parties.operator))!,
            },
            due,
            { match: f.match },
          );
        }),
      ).toBe('skipped');
      expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(0);
    },
  );

  it('nudges him after two office hours, reaches Ben once two office hours later, and quote review clears the card', async () => {
    const f = await fixture();
    const accepted = await f.answer('accepted');
    if (accepted.response !== 'accepted') throw new Error('expected acceptance');
    const due = addWorkingMinutes(NOW, 120, OFFICE_HOURS);
    expect(due.toISOString()).toBe('2026-10-12T08:30:00.000Z');
    const [queued] = await t.admin<{ run_at: Date }>(
      "select run_at from queue.jobs where type = $1 and payload->>'assignmentId' = $2",
      ['assignment.review', accepted.assignmentId],
    );
    expect(queued?.run_at).toEqual(due);
    expect(await inside((scope) => reviewAcceptedAssignment(scope, accepted.assignmentId, NOW))).toBe(
      'deferred',
    );
    expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(0);
    const handlers = queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
      payments: createFakePaymentProvider(),
    });
    const work = {
      id: randomUUID(),
      businessId: business.businessId,
      type: 'assignment.review' as const,
      attempt: 1,
      payload: { assignmentId: accepted.assignmentId },
    };
    // His first (the founder’s decision of 18 Nov 2026): at two office hours he is nudged, and Ben has nothing yet.
    await handlers['assignment.review'](work, due);
    await handlers['assignment.review'](work, due);
    expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(0);
    const nudges = await t.admin<{ kind: string; contractor: string }>(
      "select payload->>'kind' as kind, payload->>'contractorPartyId' as contractor from queue.jobs where type = 'handyman.notify' and payload->>'jobId' = $1 and payload->>'kind' = 'review_waiting'",
      [f.jobId],
    );
    expect(nudges).toEqual([{ kind: 'review_waiting', contractor: f.handyman }]);
    const backstop = addWorkingMinutes(due, 120, OFFICE_HOURS);
    const later = await t.admin<{ run_at: Date }>(
      "select run_at from queue.jobs where type = $1 and payload->>'assignmentId' = $2 order by run_at",
      ['assignment.review', accepted.assignmentId],
    );
    expect(later.map((row) => row.run_at)).toContainEqual(backstop);
    expect(
      await inside((scope) =>
        reviewAcceptedAssignment(scope, accepted.assignmentId, new Date(backstop.getTime() - 60_000)),
      ),
    ).toBe('nudged');
    expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(0);
    // Two office hours after the nudge, still unreviewed: Ben has the card, once.
    await handlers['assignment.review'](work, backstop);
    await handlers['assignment.review'](work, backstop);
    expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(1);
    expect((await cards()).find((card) => card.jobId === f.jobId)).toMatchObject({
      reason: 'accepted_offer_review',
      assignee: 'desk',
    });
    const version = (await inside((scope) => loadCurrentQuoteVersions(scope, [f.jobId]))).get(f.jobId)!;
    await approveOrEditQuote(
      t.db,
      business,
      { versionId: version.id, byPartyId: f.handyman, edit: { lines: [] } },
      due,
    );
    expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(0);
    expect(await inside((scope) => reviewAcceptedAssignment(scope, accepted.assignmentId, due))).toBe(
      'skipped',
    );
  });

  it.each(['handyman', 'operator'] as const)(
    'counts a %s quote edit as review before the deadline',
    async (editor) => {
      const f = await fixture();
      const accepted = await f.answer('accepted');
      if (accepted.response !== 'accepted') throw new Error('expected acceptance');
      const version = (await inside((scope) => loadCurrentQuoteVersions(scope, [f.jobId]))).get(f.jobId)!;
      const [line] = await inside((scope) =>
        scope.tx
          .select({ key: schema.quoteLines.lineKey })
          .from(schema.quoteLines)
          .where(
            and(
              eq(schema.quoteLines.businessId, scope.businessId),
              eq(schema.quoteLines.quoteVersionId, version.id),
            ),
          ),
      );
      await approveOrEditQuote(
        t.db,
        business,
        {
          versionId: version.id,
          byPartyId: editor === 'handyman' ? f.handyman : business.parties.operator,
          edit: { lines: [{ lineKey: line!.key, minutes: 75 }] },
        },
        new Date(NOW.getTime() + 10 * 60_000),
      );
      expect(
        await inside((scope) =>
          reviewAcceptedAssignment(scope, accepted.assignmentId, addWorkingMinutes(NOW, 120, OFFICE_HOURS)),
        ),
      ).toBe('skipped');
      expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(0);
    },
  );

  it('skips released work and defers a delayed weekend run to office opening', async () => {
    const f = await fixture();
    const accepted = await f.answer('accepted');
    if (accepted.response !== 'accepted') throw new Error('expected acceptance');
    expect(
      await inside((scope) =>
        reviewAcceptedAssignment(scope, accepted.assignmentId, new Date('2026-10-17T12:00:00Z')),
      ),
    ).toBe('deferred');
    expect((await cards()).filter((card) => card.jobId === f.jobId)).toHaveLength(0);
    await f.answer('declined');
    expect(
      await inside((scope) =>
        reviewAcceptedAssignment(scope, accepted.assignmentId, new Date('2026-10-19T09:00:00Z')),
      ),
    ).toBe('skipped');
  });
});
