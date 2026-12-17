/**
 * The stall watch (./customer-waiting.ts): a customer's turn on an open case, or a first message the
 * router read as not from a customer, that has had no reply and no card within the bound gets one
 * card on Ben's desk, once, naming the turn and why; a turn the product rules let go unanswered, or
 * one already answered or carded, gets nothing.
 *
 * The embedded test Postgres with its two seeded businesses, the fake providers and scripted models:
 * no key is read and nothing is spent. Everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, composerWrites, routerReading, scopingReading } from '@handy-os/agents/testing';
import {
  KNOWN_SUPPLIERS_SETTING,
  receiveMessage,
  sendMessage,
  setConversationControl,
  setSpamTagFloor,
} from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { DEFAULT_SPAM_TAG_FLOOR, systemActor, type QueueJobPayload } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  CUSTOMER_WAITING_MS,
  GUARD_NAMES,
  listOpenExceptions,
  raiseCustomerWaiting,
  readCommunicationRecovery,
  openCaseFileOf,
  saveCaseFile,
  type DeskResult,
  type OpenException,
} from '@handy-os/desk';
import { HANDYMAN_WAITING_MS, watchCustomerWaiting } from './customer-waiting';
import { handleInboundTurn } from './desk-intake';
import { INBOUND_RECOVERY_DUE_MS, MAX_ATTEMPTS, RETRY_BASE_MS, runDeskQueue } from './desk-queue';
import { inboundRecoveryDue } from './failure-holding';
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
/** A day on between tests. */
const nextDay = () => void (clock += 24 * 60 * 60 * 1000 + 60_000);
let serial = 400;
const mobile = () => `+447700900${serial++}`;

const reading = (over: Record<string, unknown> = {}) => ({
  intent: 'new_enquiry',
  case_id: null,
  urgency: 'none',
  confidence: 0.9,
  entities: { job: null, location: null, when: null },
  ...over,
});

const models = (caseReading: (user: string) => unknown = () => reading()) =>
  new FakeModelClient({
    router: (call) => (call.system === CASE_ROUTER_SYSTEM ? caseReading(call.user) : routerReading()),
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
});

async function writesIn(from: string, body: string) {
  // Each new message follows the previous reply, even with the frozen test clock.
  clock += 1_000;
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${from}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

/** A customer whose enquiry is open and has had the desk's first reply. */
async function openCase() {
  const phone = mobile();
  const first = await writesIn(phone, 'Please fix my kitchen cupboard hinge');
  await workDeskQueue(t.db, business, worker(models()));
  expect(providers.messaging.sent.some((m) => m.to.endsWith(phone))).toBe(true);
  return { phone, ...first };
}

/** Two live jobs for her, each accepted and held by a handyman. */
async function liveJobs(customerPartyId: string, count = 2): Promise<string[]> {
  return withBusiness(t.db, business, async (scope) => {
    const ids: string[] = [];
    for (const contractorPartyId of [business.parties.contractor, business.parties.vatContractor].slice(
      0,
      count,
    )) {
      const jobId = randomUUID();
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId: business.objectiveId,
        customerPartyId,
        stage: 'accepted',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: systemActor('test'),
        subjectId: jobId,
        payload: { objectiveId: business.objectiveId, stage: 'accepted' },
        idempotencyKey: `test:job.created:${jobId}`,
        jobId,
        partyId: customerPartyId,
      });
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: assignmentId,
        payload: { jobId, contractorPartyId, role: 'lead' },
        idempotencyKey: `test:assignment.made:${assignmentId}`,
        jobId,
      });
      ids.push(jobId);
    }
    return ids;
  });
}

const noDesk = {
  handleTurn: () => Promise.reject(new Error('the desk is not called here')),
  clockPass: () => Promise.reject(new Error('the desk is not called here')),
};

const watch = (afterMs: number) => watchCustomerWaiting(t.db, business, { now: new Date(clock + afterMs) });
const PAST_BOUND = CUSTOMER_WAITING_MS + 1_000;

const stallCards = async (conversationId: string) =>
  (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
    (row): row is OpenException<'held'> =>
      row.conversationId === conversationId &&
      row.kind === 'held' &&
      row.context.recovery?.failureKind === 'customer_waiting',
  );

/** The handyman-first nudges queued about a turn he has not answered. */
const nudgesFor = async (turnId: string) =>
  (
    await t.admin<{ payload: { contractorPartyId: string; kind: string; subjectId: string } }>(
      `select payload from queue.jobs where type = 'handyman.notify' and payload->>'kind' = 'message_waiting' and payload->>'subjectId' = $1`,
      [turnId],
    )
  ).map(({ payload: { contractorPartyId, kind, subjectId } }) => ({ contractorPartyId, kind, subjectId }));

const settlementOf = (turnId: string) =>
  t.admin<{ payload: { outcome: string; reason?: string } }>(
    `select payload from events where subject_id = $1 and type = 'turn.intake_settled' order by seq`,
    [turnId],
  );

/** Historical dropped intake: current routing may now correctly answer the same words. */
async function skippedIntake(
  turnId: string,
  reason: 'router_unattached' | 'acknowledgement' = 'router_unattached',
) {
  await withBusiness(t.db, business, async (scope) => {
    const [event] = await scope.tx
      .select({ id: schema.events.id })
      .from(schema.events)
      .where(and(eq(schema.events.subjectId, turnId), eq(schema.events.type, 'turn.recorded')));
    await scope.tx
      .update(schema.eventOutbox)
      .set({ status: 'delivered', deliveredAt: now() })
      .where(eq(schema.eventOutbox.eventId, event!.id));
    await appendEvent(scope, {
      type: 'turn.intake_settled',
      actor: systemActor('desk-intake'),
      subjectId: turnId,
      payload: { outcome: 'skipped', reason },
      idempotencyKey: `test:skipped-intake:${turnId}`,
      occurredAt: now(),
    });
  });
}

describe('the stall watch', () => {
  afterEach(() =>
    withBusiness(t.db, business, (scope) =>
      setSpamTagFloor(scope, DEFAULT_SPAM_TAG_FLOOR, systemActor('test')),
    ),
  );

  it('cards an answer the router read as nobody’s case, once the bound has passed, and only once', async () => {
    nextDay();
    const customer = await openCase();
    const answer = await writesIn(customer.phone, 'SW1A 1AA');
    await skippedIntake(answer.turnId);
    expect(await settlementOf(answer.turnId)).toEqual([
      { payload: { outcome: 'skipped', reason: 'router_unattached' } },
    ]);

    expect((await watch(CUSTOMER_WAITING_MS - 1_000)).raised).toEqual([]);
    expect((await watch(PAST_BOUND)).raised).toEqual([answer.turnId]);
    const [card, ...more] = await stallCards(customer.conversationId);
    expect(more).toEqual([]);
    expect(card).toMatchObject({
      key: `held:communication:customer_waiting:${answer.turnId}`,
      reason: 'communication_customer_waiting',
      context: {
        recovery: {
          failureKind: 'customer_waiting',
          turnId: answer.turnId,
          failureCode: 'router_unattached',
          nextAction: 'inspect_and_answer',
        },
      },
    });

    // The same turn again, and a second unanswered one on the same conversation: still the one card.
    expect((await watch(PAST_BOUND + 30_000)).raised).toEqual([]);
    const again = await writesIn(customer.phone, 'Did you get my postcode?');
    await skippedIntake(again.turnId);
    expect(again.turnId).toBeTruthy();
    expect((await watch(PAST_BOUND * 2)).raised).toEqual([]);
    expect(await stallCards(customer.conversationId)).toHaveLength(1);
  });

  // The ask: a held card never shows the stall's raw code; its reason already says it in words.
  it('says why on the card in words and never lists the code as evidence', async () => {
    nextDay();
    const arrived = await writesIn(mobile(), 'The shower is still dripping');
    await withBusiness(t.db, business, (scope) =>
      raiseCustomerWaiting(scope, {
        jobId: null,
        conversationId: arrived.conversationId,
        turnId: arrived.turnId,
        lastReason: 'no_reply_drafted',
        by: systemActor('stall-watch'),
        at: now(),
      }),
    );
    const [card] = await stallCards(arrived.conversationId);
    const recovery = await withBusiness(t.db, business, (scope) => readCommunicationRecovery(scope, card!));
    expect(recovery?.reason).toBe(
      'No reply was sent and no card raised within 2 minutes. Last known reason: no reply drafted.',
    );
    expect(recovery?.evidence).toEqual([]);
  });

  it('clears its card once a reply goes after all', async () => {
    nextDay();
    const customer = await openCase();
    const answer = await writesIn(customer.phone, 'SW1A 1AA');
    await skippedIntake(answer.turnId);
    expect((await watch(PAST_BOUND)).raised).toEqual([answer.turnId]);
    clock += PAST_BOUND;
    await sendMessage(
      t.db,
      business,
      {
        sender: 'system.case_router',
        preparedThrough: answer.turnId,
        approver: systemActor('case_router'),
        toPartyId: customer.partyId,
        channel: 'whatsapp',
        body: 'Thanks, we have your postcode.',
        idempotencyKey: `test-reply:${answer.turnId}`,
      },
      { providers, now },
    );
    const cleared = await watch(1_000);
    expect(cleared).toEqual({ raised: [], cleared: [answer.turnId] });
    expect(await stallCards(customer.conversationId)).toEqual([]);
  });

  it('keeps a pending send covered until the provider accepts it', async () => {
    nextDay();
    const customer = await openCase();
    const answer = await writesIn(customer.phone, 'Can you confirm?');
    const message = {
      sender: 'system.case_router' as const,
      preparedThrough: answer.turnId,
      approver: systemActor('case_router'),
      toPartyId: customer.partyId,
      channel: 'whatsapp' as const,
      body: 'Thanks, we will confirm.',
      idempotencyKey: `test-pending:${answer.turnId}`,
    };
    await withBusiness(t.db, business, async (scope) => {
      const turnId = randomUUID();
      await scope.tx.insert(schema.turns).values({
        id: turnId,
        businessId: scope.businessId,
        conversationId: customer.conversationId,
        direction: 'outbound',
        channel: 'whatsapp',
        status: 'pending',
        sendPendingAt: now(),
        body: message.body,
        approver: message.approver,
        retentionClass: 'conversation',
        occurredAt: now(),
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: message.approver,
        subjectId: turnId,
        payload: {
          conversationId: customer.conversationId,
          direction: 'outbound',
          channel: 'whatsapp',
          sender: message.sender,
        },
        idempotencyKey: message.idempotencyKey,
      });
    });
    expect((await watch(PAST_BOUND)).raised).toEqual([answer.turnId]);
    expect(await stallCards(customer.conversationId)).toHaveLength(1);
    expect((await watch(PAST_BOUND + 1_000)).cleared).toEqual([]);
    expect(await stallCards(customer.conversationId)).toHaveLength(1);
    await sendMessage(
      t.db,
      business,
      {
        ...message,
        idempotencyKey: `test-recovered:${answer.turnId}`,
      },
      { providers, now },
    );
    expect((await watch(PAST_BOUND + 2_000)).cleared).toEqual([answer.turnId]);
  });

  it('nudges the handyman at 30 working minutes and cards Ben only two working hours after he was told, once', async () => {
    nextDay();
    clock = new Date('2026-11-15T19:50:00Z').getTime();
    const customer = await openCase();
    await liveJobs(customer.partyId, 1);
    const question = await writesIn(customer.phone, 'What time will you arrive?');
    const pass = await runDeskQueue(t.db, business, { desk: noDesk, now, quietMs: 0 });
    expect(pass.turns).toContainEqual(
      expect.objectContaining({
        turnId: question.turnId,
        outcome: expect.objectContaining({ outcome: 'routed' }),
      }),
    );
    expect((await watch(HANDYMAN_WAITING_MS - 1_000)).raised).toEqual([]);
    expect((await watch(12 * 60 * 60_000)).raised).toEqual([]);
    expect((await watch(12 * 60 * 60_000 + 29 * 60_000)).raised).toEqual([]);
    expect(await nudgesFor(question.turnId)).toEqual([]);
    // 30 working minutes: he is nudged again, and Ben has nothing yet (the founder’s decision of 18 Nov 2026).
    expect((await watch(12 * 60 * 60_000 + 30 * 60_000)).raised).toEqual([]);
    expect(await nudgesFor(question.turnId)).toEqual([
      { contractorPartyId: business.parties.contractor, kind: 'message_waiting', subjectId: question.turnId },
    ]);
    expect((await watch(13 * 60 * 60_000 + 59 * 60_000)).raised).toEqual([]);
    expect(await nudgesFor(question.turnId)).toHaveLength(1);
    expect(await stallCards(customer.conversationId)).toEqual([]);
    // Two working hours after he was told: Ben has the card.
    expect((await watch(14 * 60 * 60_000)).raised).toEqual([question.turnId]);
    expect((await stallCards(customer.conversationId))[0]?.context.recovery).toMatchObject({
      turnId: question.turnId,
      failureCode: 'with_the_handyman',
    });
    const [card] = await stallCards(customer.conversationId);
    const recovery = await withBusiness(t.db, business, (scope) => readCommunicationRecovery(scope, card!));
    expect(recovery?.reason).toBe(
      'The handyman did not reply within two working hours of being told, nor after a reminder, within offer hours (08:00 to 20:00 UK time).',
    );
    expect((await watch(14 * 60 * 60_000 + 60_000)).raised).toEqual([]);
    expect(await stallCards(customer.conversationId)).toHaveLength(1);
  });

  it.each([false, true])(
    'preserves the interrupted handoff allowance with queue retried: %s',
    async (retried) => {
      nextDay();
      clock = new Date('2026-11-18T19:50:00Z').getTime();
      const customer = await openCase();
      const thanks = await writesIn(customer.phone, 'Thanks');
      await skippedIntake(thanks.turnId, 'acknowledgement');
      const [jobId] = await liveJobs(customer.partyId, 1);
      await withBusiness(t.db, business, async (scope) => {
        const stored = (await openCaseFileOf(scope, customer.partyId))!;
        await scope.tx.update(schema.caseFiles).set({ jobId }).where(eq(schema.caseFiles.id, stored.file.id));
        await saveCaseFile(scope, stored, { by: systemActor('test'), now: now() });
      });
      const question = await writesIn(customer.phone, 'What time will you arrive?');
      expect(
        await handleInboundTurn(t.db, business, question.turnId, { desk: noDesk, now, quietMs: 0 }),
      ).toMatchObject({ outcome: 'routed' });
      expect(await settlementOf(question.turnId)).toEqual([]);

      if (retried) {
        const retry = await runDeskQueue(t.db, business, { desk: noDesk, now, quietMs: 0 });
        expect(retry.turns).toContainEqual({
          turnId: question.turnId,
          outcome: { outcome: 'skipped', reason: 'already_handled' },
        });
      }
      expect((await watch(PAST_BOUND)).raised).toEqual([]);
      expect((await watch(HANDYMAN_WAITING_MS - 1_000)).raised).toEqual([]);
      expect((await watch(12 * 60 * 60_000)).raised).toEqual([]);
      expect((await watch(12 * 60 * 60_000 + 29 * 60_000)).raised).toEqual([]);
      expect((await watch(12 * 60 * 60_000 + 30 * 60_000)).raised).toEqual([]);
      expect(await nudgesFor(question.turnId)).toHaveLength(1);
      expect((await watch(13 * 60 * 60_000 + 59 * 60_000)).raised).toEqual([]);
      expect((await watch(14 * 60 * 60_000)).raised).toEqual([question.turnId]);
      expect((await stallCards(customer.conversationId))[0]?.context.recovery).toMatchObject({
        turnId: question.turnId,
        failureCode: 'with_the_handyman',
      });
      expect((await watch(14 * 60 * 60_000 + 60_000)).raised).toEqual([]);
      expect(await stallCards(customer.conversationId)).toHaveLength(1);
    },
  );

  it('leaves a turn that was answered alone', async () => {
    nextDay();
    const customer = await openCase();
    expect((await watch(PAST_BOUND)).raised).toEqual([]);
    expect(await stallCards(customer.conversationId)).toEqual([]);
  });

  it('leaves a plain thanks between two cases alone: the product lets it go unanswered', async () => {
    nextDay();
    const customer = await openCase();
    await withBusiness(t.db, business, async (scope) => {
      const stored = (await openCaseFileOf(scope, customer.partyId))!;
      stored.file.stage = 'ready';
      await saveCaseFile(scope, stored, { by: systemActor('test'), now: now() });
    });
    await writesIn(customer.phone, 'A separate fence enquiry please');
    await workDeskQueue(t.db, business, worker(models()));
    const thanks = await writesIn(customer.phone, 'Thanks');
    const pass = await workDeskQueue(
      t.db,
      business,
      worker(models(() => reading({ intent: 'unclear', confidence: 0.3 }))),
    );
    expect(pass.turns).toContainEqual({
      turnId: thanks.turnId,
      outcome: { outcome: 'skipped', reason: 'acknowledgement' },
    });
    expect((await watch(PAST_BOUND)).raised).toEqual([]);
    expect(await stallCards(customer.conversationId)).toEqual([]);
  });

  /** The desk read the turn and decided it needed no reply: settled as `none`, with its decision on the log. */
  async function acknowledgedByTheDesk(turnId: string, partyId: string, decided = true) {
    await withBusiness(t.db, business, async (scope) => {
      const [event] = await scope.tx
        .select({ id: schema.events.id })
        .from(schema.events)
        .where(and(eq(schema.events.subjectId, turnId), eq(schema.events.type, 'turn.recorded')));
      await scope.tx
        .update(schema.eventOutbox)
        .set({ status: 'delivered', deliveredAt: now() })
        .where(eq(schema.eventOutbox.eventId, event!.id));
      await appendEvent(scope, {
        type: 'turn.intake_settled',
        actor: systemActor('desk-intake'),
        subjectId: turnId,
        payload: { outcome: 'handled', reason: 'none' },
        idempotencyKey: `test:none-intake:${turnId}`,
        occurredAt: now(),
      });
      if (!decided) return;
      const stored = (await openCaseFileOf(scope, partyId))!;
      await appendEvent(scope, {
        type: 'agent.decided',
        actor: 'agent:lead',
        subjectId: stored.file.id,
        payload: {
          decisionId: randomUUID(),
          agent: 'lead',
          action: 'turn.acknowledgement',
          tool: null,
          arguments: {},
          autonomy: 'auto',
          turnId,
        },
        idempotencyKey: `test:acknowledged:${turnId}`,
        occurredAt: now(),
      });
    });
  }

  it('leaves a thumbs-up the desk chose not to answer alone: the decision is on its log', async () => {
    nextDay();
    const customer = await openCase();
    const ok = await writesIn(customer.phone, 'ok');
    await acknowledgedByTheDesk(ok.turnId, customer.partyId);
    expect((await watch(PAST_BOUND)).raised).toEqual([]);
    expect(await stallCards(customer.conversationId)).toEqual([]);
  });

  it('still cards a turn the desk said nothing to without deciding it was a thanks', async () => {
    nextDay();
    const customer = await openCase();
    const question = await writesIn(customer.phone, 'Any news?');
    await acknowledgedByTheDesk(question.turnId, customer.partyId, false);
    expect((await watch(PAST_BOUND)).raised).toEqual([question.turnId]);
    const [card] = await stallCards(customer.conversationId);
    expect(card?.context.recovery).toMatchObject({ turnId: question.turnId, failureCode: 'none' });
  });

  it('clears a card already open for a thanks the desk chose not to answer, and cards what still waits', async () => {
    nextDay();
    const customer = await openCase();
    const question = await writesIn(customer.phone, 'Did you get my postcode?');
    await skippedIntake(question.turnId);
    const thanks = await writesIn(customer.phone, 'Thanks');
    await acknowledgedByTheDesk(thanks.turnId, customer.partyId, false);
    // Carded as it was before the watch read the decision: the thanks is the latest stalled turn.
    expect((await watch(PAST_BOUND)).raised).toEqual([thanks.turnId]);
    await withBusiness(t.db, business, async (scope) => {
      const stored = (await openCaseFileOf(scope, customer.partyId))!;
      await appendEvent(scope, {
        type: 'agent.decided',
        actor: 'agent:lead',
        subjectId: stored.file.id,
        payload: {
          decisionId: randomUUID(),
          agent: 'lead',
          action: 'turn.acknowledgement',
          tool: null,
          arguments: {},
          autonomy: 'auto',
          turnId: thanks.turnId,
        },
        idempotencyKey: `test:acknowledged:${thanks.turnId}`,
        occurredAt: now(),
      });
    });
    // The thanks's card goes; the question before it is still unanswered, so it has the card now.
    expect(await watch(PAST_BOUND + 30_000)).toEqual({ raised: [question.turnId], cleared: [thanks.turnId] });
    const cards = await stallCards(customer.conversationId);
    expect(cards.map((card) => card.context.recovery?.turnId)).toEqual([question.turnId]);
    const [closed] = await t.admin<{ resolution: string; actor: string }>(
      `select e.payload->>'resolution' as resolution, e.actor from events e
        join exceptions x on x.id = e.subject_id
       where e.type = 'exception.resolved' and x.public_key = $1`,
      [`held:communication:customer_waiting:${thanks.turnId}`],
    );
    expect(closed).toEqual({ resolution: 'cleared', actor: 'system:stall_watch' });
  });

  it('leaves a known supplier’s number alone, whatever is open', async () => {
    nextDay();
    const customer = await openCase();
    await withBusiness(t.db, business, (scope) =>
      writeSetting(scope, { key: KNOWN_SUPPLIERS_SETTING, value: [customer.phone], by: systemActor('test') }),
    );
    try {
      const catalogue = await writesIn(customer.phone, 'New autumn catalogue is out');
      const pass = await workDeskQueue(t.db, business, worker(models()));
      expect(pass.turns).toContainEqual({
        turnId: catalogue.turnId,
        outcome: { outcome: 'skipped', reason: 'prefiltered' },
      });
      expect((await watch(PAST_BOUND)).raised).toEqual([]);
    } finally {
      await withBusiness(t.db, business, (scope) =>
        writeSetting(scope, { key: KNOWN_SUPPLIERS_SETTING, value: [], by: systemActor('test') }),
      );
    }
  });

  // The fix asked for on 30 Nov 2026: a first message read as not from a customer is never left in
  // silence, because the reading may be wrong about a real customer. Spam tagging would take a
  // supplier_or_spam sender off this path, so it is switched off here by a floor no reading reaches
  // (a tagged sender is covered in tools/v1/spam-sender.test.ts).
  it.each(['supplier_or_spam', 'handyman_ops', 'recruitment'] as const)(
    'cards a first message the router read as %s, from someone with no open case, once',
    async (intent) => {
      nextDay();
      await withBusiness(t.db, business, (scope) => setSpamTagFloor(scope, 1, systemActor('test')));
      const phone = mobile();
      const first = await writesIn(phone, 'Saw your van on our road, are you about this week');
      await workDeskQueue(t.db, business, worker(models(() => reading({ intent }))));
      expect(await settlementOf(first.turnId)).toEqual([
        { payload: { outcome: 'skipped', reason: 'router_unattached' } },
      ]);
      expect(providers.messaging.sent.filter((m) => m.to.endsWith(phone))).toEqual([]);

      expect((await watch(CUSTOMER_WAITING_MS - 1_000)).raised).toEqual([]);
      expect((await watch(PAST_BOUND)).raised).toEqual([first.turnId]);
      expect(await stallCards(first.conversationId)).toEqual([
        expect.objectContaining({
          jobId: null,
          context: expect.objectContaining({
            recovery: expect.objectContaining({
              failureKind: 'customer_waiting',
              turnId: first.turnId,
              failureCode: 'router_unattached',
            }),
          }),
        }),
      ]);
      expect((await watch(PAST_BOUND + 30_000)).raised).toEqual([]);
      expect(await stallCards(first.conversationId)).toHaveLength(1);
    },
  );

  it('leaves a system SMS from someone with no open case alone: the pre-filter stopped it', async () => {
    nextDay();
    const phone = mobile();
    const code = await receiveMessage(
      t.db,
      business,
      {
        channel: 'sms',
        from: phone,
        to: business.businessPhone,
        body: 'Your verification code is 482913. Do not share it.',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (code.outcome !== 'recorded') throw new Error(`the message was ${code.outcome}`);
    const pass = await workDeskQueue(t.db, business, worker(models()));
    expect(pass.turns).toContainEqual({
      turnId: code.turnId,
      outcome: { outcome: 'skipped', reason: 'prefiltered' },
    });
    expect((await watch(PAST_BOUND)).raised).toEqual([]);
  });

  // The owner's approved plan: a stop is honoured at once, with no card for anybody.
  it('leaves a STOP alone: it is honoured with no card, and its silence is allowed', async () => {
    nextDay();
    const customer = await openCase();
    const stop = await writesIn(customer.phone, 'STOP');
    await workDeskQueue(t.db, business, worker(models()));
    expect(await t.admin('select scope from consents where recorded_from_turn_id=$1', [stop.turnId])).toEqual(
      [{ scope: 'all' }],
    );
    expect((await watch(PAST_BOUND)).raised).toEqual([]);
    expect(
      (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
        (row) => row.conversationId === customer.conversationId,
      ),
    ).toEqual([]);
  });

  it('cards a turn the desk read and said nothing to, while a person holds the conversation', async () => {
    nextDay();
    const customer = await openCase();
    await withBusiness(t.db, business, (scope) =>
      setConversationControl(scope, {
        conversationId: customer.conversationId,
        control: 'human',
        by: systemActor('test'),
        at: now(),
      }),
    );
    const sent = providers.messaging.sent.length;
    const question = await writesIn(customer.phone, 'When can you come?');
    await workDeskQueue(t.db, business, worker(models()));
    expect(providers.messaging.sent.length).toBe(sent);
    expect((await watch(PAST_BOUND)).raised).toEqual([question.turnId]);
    const [card] = await stallCards(customer.conversationId);
    expect(card?.context.recovery).toMatchObject({ turnId: question.turnId, failureCode: 'with_a_person' });
  });

  it('cards a turn the queue keeps failing on before it gives up, with the failure', async () => {
    nextDay();
    const customer = await openCase();
    const failing = await writesIn(customer.phone, 'Is Thursday all right?');
    class DeskDown extends Error {
      override name = 'DeskDown';
    }
    const pass = await runDeskQueue(t.db, business, {
      desk: {
        handleTurn: () => Promise.reject(new DeskDown('the desk is down')),
        clockPass: () => Promise.reject(new DeskDown('the desk is down')),
      },
      now,
      quietMs: 0,
    });
    expect(pass.turns).toContainEqual({
      turnId: failing.turnId,
      outcome: { outcome: 'failed', gaveUp: false },
    });
    expect((await watch(PAST_BOUND)).raised).toEqual([failing.turnId]);
    const [card] = await stallCards(customer.conversationId);
    expect(card?.context.recovery).toMatchObject({
      turnId: failing.turnId,
      failureCode: 'retrying_DeskDown',
    });
  });

  it('cards a turn the queue has not settled at all', async () => {
    nextDay();
    const customer = await openCase();
    const unread = await writesIn(customer.phone, 'Hello? Anyone there?');
    expect((await watch(PAST_BOUND)).raised).toEqual([unread.turnId]);
    const [card] = await stallCards(customer.conversationId);
    expect(card?.context.recovery).toMatchObject({ turnId: unread.turnId, failureCode: 'not_settled' });
  });

  it.each(['hold', 'none'] as const)(
    'cards a turn the desk decided %s on with no card of its own',
    async (decision) => {
      nextDay();
      const customer = await openCase();
      const turn = await writesIn(customer.phone, 'Can you do it this week?');
      const result = (partyId: string): DeskResult => ({
        runId: `run-${randomUUID()}`,
        decision,
        partyId,
        channel: 'whatsapp',
        windowState: 'open',
        templateId: null,
        bubbles: [],
        factIds: [],
        kbIds: [],
        guards: Object.fromEntries(
          GUARD_NAMES.map((name) => [name, { result: 'pass', note: null }]),
        ) as DeskResult['guards'],
        approver: null,
        held: [],
        delivered: false,
        stageAfter: 'first_contact',
        calls: [],
        note: null,
        summary: null,
        error: null,
        landedTurnId: null,
        composerCalls: 0,
      });
      const pass = await runDeskQueue(t.db, business, {
        desk: {
          handleTurn: (_file, at) => Promise.resolve(result(at.partyId)),
          clockPass: () => Promise.reject(new Error('no clock pass here')),
        },
        now,
        quietMs: 0,
      });
      expect(pass.turns).toContainEqual(
        expect.objectContaining({
          turnId: turn.turnId,
          outcome: expect.objectContaining({ outcome: 'handled' }),
        }),
      );
      expect(await settlementOf(turn.turnId)).toEqual([
        { payload: { outcome: 'handled', reason: decision } },
      ]);
      expect((await watch(PAST_BOUND)).raised).toEqual([turn.turnId]);
      const [card] = await stallCards(customer.conversationId);
      expect(card?.context.recovery).toMatchObject({ turnId: turn.turnId, failureCode: decision });
    },
  );

  it('gives way to the queue’s own card once it gives up on the turn', async () => {
    nextDay();
    const customer = await openCase();
    const failing = await writesIn(customer.phone, 'Is Friday all right?');
    const start = clock;
    const down = {
      handleTurn: () => Promise.reject(new Error('the desk is down')),
      clockPass: () => Promise.reject(new Error('the desk is down')),
    };
    await runDeskQueue(t.db, business, { desk: down, now, quietMs: 0 });
    expect((await watch(PAST_BOUND)).raised).toEqual([failing.turnId]);
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      clock += RETRY_BASE_MS * 2 ** (attempt - 1) + 1_000;
      await runDeskQueue(t.db, business, { desk: down, now, quietMs: 0 });
    }
    expect(await settlementOf(failing.turnId)).toEqual([
      { payload: { outcome: 'failed', reason: 'exhausted' } },
    ]);
    // The founder's decision of 18 Nov 2026: the holding line and the page go now; the queue's card
    // comes two hours on, if the customer is still unanswered, and the stall card gives way to it.
    const [due] = await t.admin<{ payload: QueueJobPayload<'desk.inbound_recovery_due'>; run_at: Date }>(
      `select payload, run_at from queue.jobs where business_id = $1 and type = 'desk.inbound_recovery_due'`,
      [business.businessId],
    );
    expect(due!.payload.turnId).toBe(failing.turnId);
    expect(new Date(due!.run_at).getTime() - clock).toBe(INBOUND_RECOVERY_DUE_MS);
    expect(
      await t.admin(`select id from queue.jobs where business_id = $1 and dedupe_key = $2`, [
        business.businessId,
        `desk.holding_line:${failing.turnId}`,
      ]),
    ).toHaveLength(1);
    expect(await inboundRecoveryDue(t.db, business, due!.payload, new Date(due!.run_at))).toBe('raised');
    expect((await watch(1_000)).cleared).toEqual([failing.turnId]);
    expect(await stallCards(customer.conversationId)).toEqual([]);
    const cards = (await withBusiness(t.db, business, (scope) => listOpenExceptions(scope))).filter(
      (row) => row.conversationId === customer.conversationId,
    );
    expect(cards).toContainEqual(
      expect.objectContaining({ key: `held:communication:inbound_exhausted:${failing.turnId}` }),
    );
    expect((await watch(PAST_BOUND)).raised).toEqual([]);
    expect(clock).toBeGreaterThan(start);
  });

  it('leaves a message held for Ben to put on one of two live jobs alone: it is on his desk', async () => {
    nextDay();
    const customer = await openCase();
    await liveJobs(customer.partyId);
    const which = await writesIn(customer.phone, 'What time tomorrow?');
    const pass = await runDeskQueue(t.db, business, { desk: noDesk, now, quietMs: 0 });
    expect(pass.turns).toContainEqual(
      expect.objectContaining({
        turnId: which.turnId,
        outcome: expect.objectContaining({ outcome: 'held_for_job' }),
      }),
    );
    expect((await watch(PAST_BOUND)).raised).toEqual([]);
    expect(await stallCards(customer.conversationId)).toEqual([]);
  });
  it('cards the latest stalled turn after a 25-hour outage, once per conversation', async () => {
    nextDay();
    const customer = await openCase();
    const older = await writesIn(customer.phone, 'Can you confirm the date?');
    clock += 60_000;
    const latest = await writesIn(customer.phone, 'Please confirm the time too.');
    expect(older.turnId).not.toBe(latest.turnId);
    clock += 25 * 60 * 60_000;
    const pass = await watch(0);
    expect(pass.raised).toContain(latest.turnId);
    expect(pass.raised).not.toContain(older.turnId);
    const cards = await stallCards(customer.conversationId);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.context.recovery?.turnId).toBe(latest.turnId);
    expect((await watch(20_000)).raised).toEqual([]);
    expect(await stallCards(customer.conversationId)).toHaveLength(1);
  });
});
