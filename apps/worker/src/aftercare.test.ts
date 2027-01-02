/**
 * Intent: HAO-1113's aftercare skill (piece 3). After a job is done the one agent checks once that it
 * went well, asks once for a review of a customer who answered kindly, and keeps a complaint passed to
 * a handyman from going quiet: a reminder at one working hour and a card for the complaints seat at two. Each is a
 * recorded decision at approve with the skill's name. The adverse cases are the ones that would annoy
 * a customer or hide work from Ben: a closed WhatsApp window (nothing ever goes outside it), a person
 * on the job, a complaint already passed, no review link, a handyman who did answer, one whose reply failed, and a founder who
 * set a tool to never. Every time and line is typed here, not read from the code.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, callRepliesRead, routerReading } from '@handy-os/agents/testing';
import { deliveryReported, receiveMessage, sendHandymanMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { CLAIM_QUESTION, partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  caseFileOfJob,
  demoteAction,
  listOpenExceptions,
  raiseComplaintWithHandyman,
  raiseException,
  resolveException,
  saveCaseFile,
  takeThread,
} from '@handy-os/desk';
import { liftOptOut, recordOptOut } from '@handy-os/identity';
import { setReviewUrl } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { awaitingCheckAnswer, awaitingClaimAnswer, runAftercare } from './aftercare';
import { claimQuestionUnsent } from './desk-intake';
import { sendClaimQuestion, workDeskQueue } from './desk-worker';

const HOUR = 60 * 60_000;
const BY = systemActor('test');
const DONE_AT = new Date('2027-01-11T10:00:00Z');
const URL = 'https://reviews.example.invalid/handy';
const PROFILE_URL = 'https://search.google.com/local/writereview?placeid=ChIJQa8rVwLBeUgRpMFt67kxqHE';
const afterDone = (hours: number) => new Date(DONE_AT.getTime() + hours * HOUR);

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let phone: string;

beforeEach(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  const [row] = await t.admin<{ phone: string }>(
    `select value as phone from party_identifiers where id = $1`,
    [business.customerPhoneIdentifierId],
  );
  phone = row!.phone;
  // The seeded job has a paid deposit and a booking; it is done at DONE_AT, and the customer last wrote
  // before it, so her window is shut until a test has her write. The seeded customer has stopped
  // marketing; the tests start with it lifted, and the one about a stop puts it back.
  await withBusiness(t.db, business, async (scope) => {
    await liftOptOut(scope, { consentId: business.consentId, by: BY, at: DONE_AT });
    await scope.tx.update(schema.jobs).set({ stage: 'done' }).where(eq(schema.jobs.id, business.jobId));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: BY,
      subjectId: business.jobId,
      jobId: business.jobId,
      payload: { from: 'scheduled', to: 'done' },
      idempotencyKey: `test:aftercare:done:${business.jobId}`,
      occurredAt: DONE_AT,
    });
  });
});
afterEach(() => t.close());

const run = (now: Date) =>
  runAftercare(t.db, business, { gate: { providers } }, { now }).then(
    ({ checkedIn, reviewsAsked, chased, failed }) => ({
      checkedIn,
      reviewsAsked,
      chased,
      failed,
    }),
  );
const nothing = { checkedIn: 0, reviewsAsked: 0, chased: 0, failed: 0 };
const decisions = () =>
  t.admin<{ payload: { skill: string; tool: string; autonomy: string; action: string } }>(
    `select payload from events where business_id = $1 and type = 'agent.decided' and payload->>'skill' = 'aftercare' order by seq`,
    [business.businessId],
  );
const sent = () => providers.messaging.sent.map((message) => message.body);

/** She writes on WhatsApp at `at`, which opens her 24 hours. */
async function writesIn(body: string, at: Date) {
  await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body,
      profileName: null,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => at },
  );
}

/**
 * The desk's reply to her newest message: a sent turn, and on the case file the record that it
 * answers that message (`Turn.answers`), as the desk writes it.
 */
async function deskReplies(
  body: string,
  at: Date,
  status: 'sent' | 'failed' = 'sent',
  /** The turn it answers, where that is not her newest message. */
  answering?: string,
) {
  const [newest] = await t.admin<{ id: string }>(
    `select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound' and occurred_at <= $3
     order by occurred_at desc, created_at desc limit 1`,
    [business.businessId, business.conversationId, at],
  );
  const id = await outbound(body, systemActor('desk'), at, status);
  await withBusiness(t.db, business, async (scope) => {
    const held = (await caseFileOfJob(scope, business.jobId))!;
    held.file.turns.push({
      id,
      at: at.toISOString(),
      channel: 'whatsapp',
      direction: 'outbound',
      partyId: business.parties.customer,
      kind: 'text',
      body,
      media: [],
      runId: null,
      approver: systemActor('desk'),
      answers: [answering ?? newest!.id],
    });
    await saveCaseFile(scope, held, { by: BY, now: at });
  });
}

/** A turn on the job's case file, in order, as the desk and the handyman's thread record them. */
async function onFile(turn: {
  id: string;
  at: Date;
  direction: 'inbound' | 'outbound';
  body: string;
  approver: string | null;
  sentAs?: 'handyman';
}) {
  await withBusiness(t.db, business, async (scope) => {
    const held = (await caseFileOfJob(scope, business.jobId))!;
    held.file.turns.push({
      id: turn.id,
      at: turn.at.toISOString(),
      channel: 'whatsapp',
      direction: turn.direction,
      partyId: business.parties.customer,
      kind: 'text',
      body: turn.body,
      media: [],
      runId: null,
      approver: turn.approver,
      ...(turn.sentAs ? { sentAs: turn.sentAs } : {}),
    });
    await saveCaseFile(scope, held, { by: BY, now: turn.at });
  });
}

/** The handyman writes to her from his app: a sent turn, and his own message on the case file. */
async function handymanWrites(body: string, at: Date, status: 'sent' | 'failed' = 'sent'): Promise<string> {
  const approver = partyActor(business.parties.contractor);
  const id = await outbound(body, approver, at, status);
  await onFile({ id, at, direction: 'outbound', body, approver, sentAs: 'handyman' });
  return id;
}

/**
 * His reply as the job thread sends it, through its own sender so that the sender decides whether the complaint it
 * names is answerable. A failed one is what the provider reports after it went.
 */
async function handymanAnswers(
  body: string,
  at: Date,
  status: 'sent' | 'failed' = 'sent',
  /** Whether the send names the complaint it answers; the job thread's ordinary send does not. */
  linked = true,
) {
  // Free text goes only inside her 24 hours: she has just written.
  await writesIn('Thanks', new Date(at.getTime() - 60_000));
  const result = await sendHandymanMessage(
    t.db,
    business,
    {
      jobId: business.jobId,
      contractorPartyId: business.parties.contractor,
      text: body,
      idempotencyKey: randomUUID(),
      ...(linked ? { answersComplaint: business.inboundTurnId } : {}),
    },
    { providers, now: () => at },
  );
  if (result.outcome !== 'sent') throw new Error(`the reply did not go: ${JSON.stringify(result)}`);
  if (status === 'failed') {
    const wire = providers.messaging.sent.at(-1)!;
    await deliveryReported(
      t.db,
      business,
      { deliveryId: wire.id, status: 'failed', code: 131049 },
      { providers, now: () => at },
    );
  }
}

async function outbound(
  body: string,
  approver: string,
  at: Date,
  status: 'sent' | 'failed' = 'sent',
  recorded: { claimQuestionFor?: string; jobId?: string; inboundSequence?: number } = {},
) {
  const id = randomUUID();
  await withBusiness(t.db, business, async (scope) => {
    await scope.tx.insert(schema.turns).values({
      id,
      businessId: scope.businessId,
      conversationId: business.conversationId,
      direction: 'outbound',
      channel: 'whatsapp',
      status,
      body,
      approver,
      retentionClass: 'conversation',
      jobId: business.jobId,
      occurredAt: at,
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: BY,
      subjectId: id,
      payload: {
        conversationId: business.conversationId,
        direction: 'outbound',
        channel: 'whatsapp',
        jobId: business.jobId,
        ...(recorded.claimQuestionFor ? { claimQuestionFor: recorded.claimQuestionFor } : {}),
        ...(recorded.inboundSequence !== undefined ? { inboundSequence: recorded.inboundSequence } : {}),
      },
      idempotencyKey: `test:aftercare:turn:${id}`,
      partyId: business.parties.customer,
      jobId: business.jobId,
      occurredAt: at,
    });
  });
  return id;
}

describe('the check after a job is done', () => {
  it('goes once, a day or more after the job, inside her open window, and is recorded at approve', async () => {
    await writesIn('Thanks, all done here', afterDone(25));
    // 23 hours after the job is done is too soon, even with her window open.
    expect(await run(afterDone(23))).toEqual(nothing);
    expect(sent()).toEqual([]);

    expect(await run(afterDone(26))).toEqual({ ...nothing, checkedIn: 1 });
    expect(sent()).toEqual([
      "Hi Test, it's Handy Services. We're checking that everything went well with your job. If anything isn't right, reply here and we'll look into it.",
    ]);
    expect(await decisions()).toEqual([
      {
        payload: expect.objectContaining({
          skill: 'aftercare',
          tool: 'check_in_after_job',
          action: 'check_in_after_job',
          autonomy: 'approve',
        }),
      },
    ]);

    // Asked once: a later pass finds it done.
    expect(await run(afterDone(30))).toEqual(nothing);
    expect(sent()).toHaveLength(1);
  });

  it('never goes while her window is shut, and lapses after five days', async () => {
    await writesIn('Thanks', afterDone(-48));
    expect(await run(afterDone(26))).toEqual(nothing);
    await writesIn('Hello again', afterDone(6 * 24));
    expect(await run(afterDone(6 * 24 + 1))).toEqual(nothing);
    expect(sent()).toEqual([]);
    expect(await decisions()).toEqual([]);
  });

  it.each([
    [
      'a card is open on the job',
      () =>
        withBusiness(t.db, business, (scope) =>
          raiseException(scope, {
            jobId: business.jobId,
            kind: 'held',
            reason: 'address_missing',
            context: {},
            key: `test:aftercare:card:${business.jobId}`,
            by: BY,
          }),
        ),
    ],
    [
      'a complaint was passed to the handyman',
      () =>
        withBusiness(t.db, business, (scope) =>
          appendEvent(scope, {
            type: 'turn.complaint_passed',
            actor: BY,
            subjectId: business.inboundTurnId,
            payload: { jobId: business.jobId, contractorPartyId: business.parties.contractor },
            idempotencyKey: `test:aftercare:passed:${business.inboundTurnId}`,
            jobId: business.jobId,
          }),
        ),
    ],
    [
      'Ben holds the thread',
      () =>
        withBusiness(t.db, business, (scope) =>
          takeThread(scope, {
            conversationId: business.conversationId,
            by: partyActor(business.parties.operator),
            idempotencyKey: 'test:aftercare:ben-holds',
          }),
        ),
    ],
  ])('is not sent when %s', async (_why, setUp) => {
    await writesIn('All good thanks', afterDone(25));
    await setUp();
    expect(await run(afterDone(26))).toEqual(nothing);
    expect(sent()).toEqual([]);
    expect(await decisions()).toEqual([]);
  });

  it('is not sent to a customer who has stopped our messages', async () => {
    await writesIn('Thanks', afterDone(25));
    await withBusiness(t.db, business, (scope) =>
      recordOptOut(scope, {
        identifierId: business.customerPhoneIdentifierId,
        partyId: business.parties.customer,
        scope: 'marketing',
        by: BY,
      }),
    );
    expect(await run(afterDone(26))).toEqual(nothing);
    expect(sent()).toEqual([]);
  });

  describe('the guarantee question as the worker sends it', () => {
    const since = (hours: number) => new Date(new Date('2027-01-12T09:00:00Z').getTime() + hours * HOUR);
    /** The message of hers the question answers: the newest she has sent. */
    const hers = async () =>
      (
        await t.admin<{ id: string }>(
          `select id from turns where business_id = $1 and conversation_id = $2 and direction = 'inbound'
            order by occurred_at desc limit 1`,
          [business.businessId, business.conversationId],
        )
      )[0]!.id;
    const ask = async (at: Date) =>
      sendClaimQuestion(
        t.db,
        business,
        {
          partyId: business.parties.customer,
          turnId: await hers(),
          jobId: business.jobId,
          channel: 'whatsapp',
        },
        { providers, now: () => at },
      );
    const waiting = (at: Date) =>
      withBusiness(t.db, business, (scope) =>
        awaitingClaimAnswer(scope, business.jobId, business.conversationId, at),
      );
    const questionWires = () => providers.messaging.sent.filter((wire) => wire.body === CLAIM_QUESTION);

    it('sends one question whose own record names the finished job and her message, and waits for her answer from it', async () => {
      await writesIn('Could you open a claim for the bath seal?', since(0));
      expect(await ask(since(0.1))).toBe('sent');
      const [recorded] = await t.admin<{ payload: { claimQuestionFor: string; jobId: string } }>(
        `select e.payload from events e join turns q on q.id = e.subject_id and q.business_id = e.business_id
          where e.business_id = $1 and e.type = 'turn.recorded' and q.body = $2`,
        [business.businessId, CLAIM_QUESTION],
      );
      expect(recorded!.payload).toMatchObject({
        claimQuestionFor: await hers(),
        jobId: business.jobId,
      });
      expect(await waiting(since(1))).toBe(true);
      // The worker coming back to the same message sends nothing more and finds the wait where it was.
      expect(await ask(since(0.2))).toBe('sent');
      expect(questionWires()).toHaveLength(1);
      expect(await waiting(since(1))).toBe(true);
    });

    it('tries a failed question once more under its own key, and waits only for the one that went', async () => {
      await writesIn('Could you open a claim for the bath seal?', since(0));
      providers.messaging.failNext('whatsapp', phone, 131049);
      expect(await ask(since(0.1))).toBe('failed');
      expect(await waiting(since(1))).toBe(false);
      // The queue's retry finds the saved failure for the first key and recovers under the second.
      providers.messaging.stopFailing('whatsapp', phone);
      expect(await ask(since(0.2))).toBe('sent');
      expect(await waiting(since(1))).toBe(true);
      expect(await ask(since(0.3))).toBe('sent');
      // The refused attempt never reached the wire: she has the question once.
      expect(questionWires()).toHaveLength(1);
    });

    const unsentCards = () =>
      t.admin<{ resolution: string | null }>(
        `select resolution from exceptions where business_id = $1 and public_key like 'message_unsent:%'`,
        [business.businessId],
      );

    it('closes the unsent card of the first try once the second goes, so no stale recovery card outlives it', async () => {
      await writesIn('Could you open a claim for the bath seal?', since(0));
      providers.messaging.failNext('whatsapp', phone, 131049);
      expect(await ask(since(0.1))).toBe('failed');
      expect((await unsentCards()).map((c) => c.resolution)).toEqual([null]);
      providers.messaging.stopFailing('whatsapp', phone);
      expect(await ask(since(0.2))).toBe('sent');
      expect((await unsentCards()).map((c) => c.resolution)).toEqual(['cleared']);
    });

    describe('when the gate settles a WhatsApp failure by an approved email', () => {
      let email: string;
      beforeEach(async () => {
        email = (
          await t.admin<{ value: string }>(
            `select value from party_identifiers where business_id = $1 and party_id = $2 and kind = 'email'`,
            [business.businessId, business.parties.customer],
          )
        )[0]!.value;
        await writesIn('Could you open a claim for the bath seal?', since(0));
      });
      const report = (deliveryId: string, status: 'delivered' | 'failed', code: number) =>
        deliveryReported(t.db, business, { deliveryId, status, code }, { providers, now: () => since(0.15) });

      it('never sends again a question whose approved email was accepted and then failed, and waits for no answer', async () => {
        expect(await ask(since(0.1))).toBe('sent');
        const whatsapp = questionWires().at(-1)!;
        expect(await report(whatsapp.id, 'failed', 63024)).toMatchObject({ outcome: 'fell_back' });
        const letter = providers.email.sent.at(-1)!;
        expect(letter.to).toBe(email);
        expect(await report(letter.id, 'failed', 30006)).toMatchObject({ outcome: 'failed' });
        const before = providers.messaging.sent.length + providers.email.sent.length;
        expect(await ask(since(0.2))).toBe('undelivered');
        expect(providers.messaging.sent.length + providers.email.sent.length).toBe(before);
        expect(await waiting(since(1))).toBe(false);
      });

      it('never sends again a question whose approved email failed before any provider accepted it', async () => {
        expect(await ask(since(0.1))).toBe('sent');
        const whatsapp = questionWires().at(-1)!;
        providers.email.failNext(email);
        await report(whatsapp.id, 'failed', 63024);
        expect(providers.email.sent).toEqual([]);
        const before = providers.messaging.sent.length;
        expect(await ask(since(0.2))).toBe('undelivered');
        expect(providers.messaging.sent.length).toBe(before);
        expect(await waiting(since(1))).toBe(false);
      });
    });

    it("leaves one recovery card when the replacement fails too, and none of the first try's", async () => {
      await writesIn('Could you open a claim for the bath seal?', since(0));
      providers.messaging.failNext('whatsapp', phone, 131049);
      expect(await ask(since(0.1))).toBe('failed');
      // Both keys are spent: this is terminal, not another try for the queue to throw at until it gives up.
      expect(await ask(since(0.2))).toBe('undelivered');
      expect(claimQuestionUnsent({ claimQuestion: 'undelivered' })).toEqual({
        outcome: 'skipped',
        reason: 'claim_unsent',
      });
      // The provider recovers before the replay, so a fresh attempt would go out and show here: a replay finds
      // both keys failed and sends nothing.
      providers.messaging.stopFailing('whatsapp', phone);
      expect(await ask(since(0.3))).toBe('undelivered');
      expect(questionWires()).toHaveLength(0);
      expect((await unsentCards()).map((c) => c.resolution ?? 'open').sort()).toEqual(['cleared', 'open']);
      expect(await waiting(since(1))).toBe(false);
    });

    it("closes the first try's unsent card while the replacement's outcome is still unknown", async () => {
      await writesIn('Could you open a claim for the bath seal?', since(0));
      providers.messaging.failNext('whatsapp', phone, 131049);
      expect(await ask(since(0.1))).toBe('failed');
      providers.messaging.stopFailing('whatsapp', phone);
      // The replacement's request is lost with no answer from the provider: it may yet have reached her.
      const messaging = providers.messaging as { sendWhatsApp: (message: unknown) => Promise<unknown> };
      const real = messaging.sendWhatsApp.bind(messaging);
      messaging.sendWhatsApp = async () => {
        messaging.sendWhatsApp = real;
        throw new Error('socket hang up');
      };
      expect(await ask(since(0.2))).toBe('in_flight');
      expect((await unsentCards()).map((c) => c.resolution)).toEqual(['cleared']);
      expect(questionWires()).toHaveLength(0);
      expect(await waiting(since(1))).toBe(false);
    });

    it('never sends again a question the provider took and then reported failed, and leaves no answer waiting', async () => {
      await writesIn('Could you open a claim for the bath seal?', since(0));
      expect(await ask(since(0.1))).toBe('sent');
      const wire = questionWires().at(-1)!;
      await deliveryReported(
        t.db,
        business,
        { deliveryId: wire.id, status: 'failed', code: 131049 },
        { providers, now: () => since(0.15) },
      );
      expect(await waiting(since(1))).toBe(false);
      // Her message is replayed: the gate answers from its record, that answer is the failure the provider reported,
      // and no second question goes out beside the card the gate raised for it.
      expect(await ask(since(0.2))).toBe('undelivered');
      expect(questionWires()).toHaveLength(1);
      expect((await unsentCards()).map((c) => c.resolution)).toEqual([null]);
      expect(claimQuestionUnsent({ claimQuestion: 'undelivered' })).toEqual({
        outcome: 'skipped',
        reason: 'claim_unsent',
      });
    });

    it('leaves no answer waiting when she has opted out, and settles that as unsent', async () => {
      await writesIn('Could you open a claim for the bath seal?', since(0));
      await withBusiness(t.db, business, (scope) =>
        recordOptOut(scope, {
          identifierId: business.customerPhoneIdentifierId,
          partyId: business.parties.customer,
          scope: 'all',
          by: BY,
        }),
      );
      const went = await ask(since(0.1));
      expect(went).toBe('held');
      expect(questionWires()).toHaveLength(0);
      expect(await waiting(since(1))).toBe(false);
      expect(claimQuestionUnsent({ claimQuestion: went })).toEqual({
        outcome: 'skipped',
        reason: 'claim_unsent',
      });
    });

    it('is left to settle when the provider has not yet said, and retried only when it failed', () => {
      expect(claimQuestionUnsent({ claimQuestion: 'sent' })).toBeNull();
      expect(claimQuestionUnsent({ claimQuestion: 'in_flight' })).toEqual({
        outcome: 'skipped',
        reason: 'claim_unsettled',
      });
      expect(() => claimQuestionUnsent({ claimQuestion: 'failed' })).toThrow('did not send');
    });
  });

  it('stands down when the founder has set the tool to never', async () => {
    await writesIn('Thanks', afterDone(25));
    await withBusiness(t.db, business, (scope) =>
      demoteAction(scope, { action: 'check_in_after_job', segment: null, by: BY, at: afterDone(25) }),
    );
    expect(await run(afterDone(26))).toEqual(nothing);
    expect(sent()).toEqual([]);
  });
});

describe('the ask for a review', () => {
  async function checkedAndAnswered() {
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    await writesIn('Yes, all lovely, thank you', afterDone(27));
    await deskReplies('Lovely to hear that.', afterDone(27.1));
  }

  it('follows her kind answer once, after the desk has replied, while her answer holds the window open', async () => {
    await withBusiness(t.db, business, (scope) => setReviewUrl(scope, URL, BY));
    await checkedAndAnswered();
    const asked = sent().length;
    // Ten minutes after her answer is too soon: the desk's own reply comes first.
    expect(await run(afterDone(27.15))).toEqual(nothing);
    expect(await run(afterDone(27.6))).toEqual({ ...nothing, reviewsAsked: 1 });
    expect(sent().slice(asked)).toEqual([
      `Thanks for letting us know, Test. If you have a minute, a short review helps other people find us: ${URL}`,
    ]);
    expect((await decisions()).map((d) => d.payload.tool)).toEqual(['check_in_after_job', 'ask_for_review']);
    expect(await run(afterDone(28))).toEqual(nothing);
  });

  // HAO-725 part review-ask: the ask must carry exactly the Google profile's write-a-review address.
  it('carries exactly the saved profile address to her WhatsApp, once, and never after her window shuts', async () => {
    await withBusiness(t.db, business, (scope) => setReviewUrl(scope, PROFILE_URL, BY));
    await checkedAndAnswered();
    const before = providers.messaging.sent.length;
    expect(await run(afterDone(27.6))).toEqual({ ...nothing, reviewsAsked: 1 });
    const asks = providers.messaging.sent.slice(before);
    expect(asks).toHaveLength(1);
    expect(asks[0]!.body).toBe(
      `Thanks for letting us know, Test. If you have a minute, a short review helps other people find us: https://search.google.com/local/writereview?placeid=ChIJQa8rVwLBeUgRpMFt67kxqHE`,
    );
    expect(asks[0]!.to).toContain(phone);
    // Once per job.
    expect(await run(afterDone(28))).toEqual(nothing);
    expect(providers.messaging.sent.slice(before)).toHaveLength(1);
  });

  it('is never sent outside her WhatsApp window, even to a job not yet asked and answered recently by email', async () => {
    await withBusiness(t.db, business, (scope) => setReviewUrl(scope, PROFILE_URL, BY));
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    // Her answer comes by email at 48.4 hours, 23.4 hours after her last WhatsApp message, and the desk
    // replies; the ask is then due at 49.1, within 20 hours of her answer but 24.1 after her last WhatsApp.
    await withBusiness(t.db, business, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.turns).values({
        id,
        businessId: scope.businessId,
        conversationId: business.conversationId,
        direction: 'inbound',
        channel: 'email',
        status: 'received',
        body: 'Yes, all lovely, thank you',
        retentionClass: 'conversation',
        jobId: business.jobId,
        occurredAt: afterDone(48.4),
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: BY,
        subjectId: id,
        payload: {
          conversationId: business.conversationId,
          direction: 'inbound',
          channel: 'email',
          jobId: business.jobId,
        },
        idempotencyKey: `test:aftercare:turn:${id}`,
        partyId: business.parties.customer,
        jobId: business.jobId,
        occurredAt: afterDone(48.4),
      });
    });
    await deskReplies('Lovely to hear that.', afterDone(48.5));
    const before = sent().length;
    expect(await run(afterDone(49.1))).toEqual(nothing);
    expect(sent().slice(before)).toEqual([]);
    expect((await decisions()).map((d) => d.payload.tool)).toEqual(['check_in_after_job']);
  });

  it('is not asked with no review link, or once her answer is more than 20 hours old', async () => {
    await checkedAndAnswered();
    expect(await run(afterDone(28))).toEqual(nothing);
    await withBusiness(t.db, business, (scope) => setReviewUrl(scope, URL, BY));
    expect(await run(afterDone(27 + 21))).toEqual(nothing);
    expect((await decisions()).map((d) => d.payload.tool)).toEqual(['check_in_after_job']);
  });

  it('is not asked of a customer who never answered the check', async () => {
    await withBusiness(t.db, business, (scope) => setReviewUrl(scope, URL, BY));
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    expect(await run(afterDone(27))).toEqual(nothing);
  });
});

describe('the ask for a review, tied to her answer to the check', () => {
  beforeEach(() => withBusiness(t.db, business, (scope) => setReviewUrl(scope, URL, BY)));

  it('is not asked when the desk reply to her answer never went', async () => {
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    await writesIn('Yes, all lovely, thank you', afterDone(27));
    await deskReplies('Lovely to hear that.', afterDone(27.1), 'failed');
    expect(await run(afterDone(28))).toEqual(nothing);
  });

  it('is not asked when the only reply after her answer is a notice or a handyman, not the desk answering her', async () => {
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    await writesIn('Yes, all lovely, thank you', afterDone(27));
    await outbound('Your quote is attached', systemActor('desk'), afterDone(27.1));
    await outbound('See you Thursday', partyActor(business.parties.contractor), afterDone(27.2));
    expect(await run(afterDone(28))).toEqual(nothing);
  });

  it('is not asked when the desk answered an earlier message of hers and not her last', async () => {
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    await writesIn('Yes, all lovely, thank you', afterDone(27));
    await deskReplies('Lovely to hear that.', afterDone(27.1));
    await writesIn('One more thing about the invoice', afterDone(27.2));
    expect(await run(afterDone(28))).toEqual(nothing);
  });

  it('is not asked when a later message of hers was answered on its own and her answer to the check was not', async () => {
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    await writesIn('Yes, all lovely, thank you', afterDone(27));
    await writesIn('Actually the tap is leaking now', afterDone(27.2));
    await deskReplies('I am sorry about the tap, we are looking at it.', afterDone(27.3));
    expect(await run(afterDone(28))).toEqual(nothing);
  });

  it('is not asked when she has written about something else since her answer', async () => {
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    await writesIn('Yes, all lovely, thank you', afterDone(27));
    await deskReplies('Lovely to hear that.', afterDone(27.1));
    await writesIn('Actually the tap is leaking now', afterDone(27.3));
    expect(await run(afterDone(28))).toEqual(nothing);
  });
});

describe('whether the check is still awaiting her answer', () => {
  const awaiting = (before: Date) =>
    withBusiness(t.db, business, (scope) =>
      awaitingCheckAnswer(scope, business.jobId, business.conversationId, before),
    );
  const checkAt = async () => {
    await writesIn('Thanks', afterDone(25));
    await run(afterDone(26));
    const [check] = await t.admin<{ at: Date }>(
      `select occurred_at as at from turns where business_id = $1 and direction = 'outbound' and approver like '%aftercare_check_in%'`,
      [business.businessId],
    );
    return check!.at;
  };

  it('holds while the check is the last thing said before her message', async () => {
    const at = await checkAt();
    expect(await awaiting(new Date(at.getTime() + HOUR))).toBe(true);
  });

  it('does not hold for a message that came before the check was sent', async () => {
    const at = await checkAt();
    expect(await awaiting(new Date(at.getTime() - 1000))).toBe(false);
  });

  it('does not hold once anything else, from either side, was said after the check', async () => {
    const at = await checkAt();
    await writesIn('Can you also fit a shelf?', new Date(at.getTime() + 0.2 * HOUR));
    expect(await awaiting(new Date(at.getTime() + HOUR))).toBe(false);
  });

  it('still holds when the only thing after the check is an outbound that failed and never reached her', async () => {
    const at = await checkAt();
    await outbound(
      'Your quote is attached',
      systemActor('desk'),
      new Date(at.getTime() + 0.2 * HOUR),
      'failed',
    );
    expect(await awaiting(new Date(at.getTime() + HOUR))).toBe(true);
  });

  it('does not hold once a desk reply went after the check', async () => {
    const at = await checkAt();
    await outbound('Your quote is attached', systemActor('desk'), new Date(at.getTime() + 0.2 * HOUR));
    expect(await awaiting(new Date(at.getTime() + HOUR))).toBe(false);
  });
});

describe('a complaint passed to the handyman', () => {
  const RAISED = new Date('2027-01-12T09:00:00Z');
  const since = (hours: number) => new Date(RAISED.getTime() + hours * HOUR);

  async function complaintPassed() {
    // Her complaint stands after anything already said on the file, as a new inbound turn does.
    await withBusiness(t.db, business, async (scope) => {
      const held = (await caseFileOfJob(scope, business.jobId))!;
      held.file.turns = held.file.turns.filter((turn) => turn.id !== business.inboundTurnId);
      await saveCaseFile(scope, held, { by: BY, now: RAISED });
    });
    await onFile({
      id: business.inboundTurnId,
      at: RAISED,
      direction: 'inbound',
      body: 'The shelf you fitted has come loose again',
      approver: null,
    });
    await withBusiness(t.db, business, async (scope) => {
      await appendEvent(scope, {
        type: 'turn.complaint_passed',
        actor: BY,
        subjectId: business.inboundTurnId,
        payload: { jobId: business.jobId, contractorPartyId: business.parties.contractor },
        idempotencyKey: `test:aftercare:passed:${business.inboundTurnId}`,
        jobId: business.jobId,
        occurredAt: RAISED,
      });
      await raiseComplaintWithHandyman(scope, {
        turnId: business.inboundTurnId,
        conversationId: business.conversationId,
        jobId: business.jobId,
        by: BY,
        at: RAISED,
      });
    });
  }
  const notices = () =>
    t.admin<{ payload: { kind: string; subjectId: string } }>(
      `select payload from queue.jobs where business_id = $1 and type = 'handyman.notify' and dedupe_key like 'handyman.complaint_chase:%'`,
      [business.businessId],
    );
  const kinds = () =>
    withBusiness(t.db, business, async (scope) =>
      (await listOpenExceptions(scope)).map((card) => `${card.kind}:${card.reason}`),
    );

  it('is chased once at one working hour of silence, and goes to the complaints seat at two', async () => {
    await complaintPassed();
    expect(await run(since(0.9))).toEqual(nothing);

    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
    expect(await notices()).toEqual([
      {
        payload: expect.objectContaining({
          kind: 'complaint',
          subjectId: business.inboundTurnId,
          round: 1,
        }),
      },
    ]);
    expect(await kinds()).toEqual(['held:complaint_with_handyman']);
    // Chased once, not on every pass.
    expect(await run(since(1.5))).toEqual(nothing);

    expect(await run(since(2.1))).toEqual({ ...nothing, chased: 1 });
    expect((await kinds()).sort()).toEqual(['complaint:handyman_silent', 'held:complaint_with_handyman']);
    expect((await decisions()).map((d) => [d.payload.tool, d.payload.action, d.payload.autonomy])).toEqual([
      ['chase_complaint', 'chase_handyman', 'approve'],
      ['chase_complaint', 'hand_complaint_to_seat', 'approve'],
    ]);
    expect(await run(since(5))).toEqual(nothing);
  });

  it('counts only working hours: a complaint passed at 19:00 is chased after the next 08:00', async () => {
    const evening = new Date('2027-01-12T19:00:00Z');
    await withBusiness(t.db, business, async (scope) => {
      await appendEvent(scope, {
        type: 'turn.complaint_passed',
        actor: BY,
        subjectId: business.inboundTurnId,
        payload: { jobId: business.jobId, contractorPartyId: business.parties.contractor },
        idempotencyKey: `test:aftercare:passed-evening:${business.inboundTurnId}`,
        jobId: business.jobId,
        occurredAt: evening,
      });
      await raiseComplaintWithHandyman(scope, {
        turnId: business.inboundTurnId,
        conversationId: business.conversationId,
        jobId: business.jobId,
        by: BY,
        at: evening,
      });
    });
    expect(await run(new Date('2027-01-12T20:30:00Z'))).toEqual(nothing);
    expect(await run(new Date('2027-01-13T08:30:00Z'))).toEqual({ ...nothing, chased: 1 });
    expect(await run(new Date('2027-01-13T09:30:00Z'))).toEqual({ ...nothing, chased: 1 });
    expect((await kinds()).sort()).toEqual(['complaint:handyman_silent', 'held:complaint_with_handyman']);
  });

  it('is still chased when Ben has dismissed the informational note on the complaint', async () => {
    await complaintPassed();
    await withBusiness(t.db, business, async (scope) => {
      const [note] = (await listOpenExceptions(scope)).filter(
        (card) => card.reason === 'complaint_with_handyman',
      );
      await resolveException(scope, { key: note!.key, resolution: 'cleared', by: BY, at: since(0.5) });
    });
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
    expect(await run(since(2.1))).toEqual({ ...nothing, chased: 1 });
    expect(await kinds()).toEqual(['complaint:handyman_silent']);
  });

  it('is left with the handyman once he has answered the customer', async () => {
    await complaintPassed();
    await handymanAnswers('Seen your message about the shelf', since(0.5));
    expect(await run(since(5))).toEqual(nothing);
    expect(await kinds()).toEqual(['held:complaint_with_handyman']);
  });

  it('is not answered by a delivered message of his on the job that names no complaint', async () => {
    await complaintPassed();
    await handymanWrites('Invoice attached, thanks for having me', since(0.5));
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
    expect(await run(since(2.1))).toEqual({ ...nothing, chased: 1 });
    expect((await kinds()).sort()).toEqual(['complaint:handyman_silent', 'held:complaint_with_handyman']);
  });

  it('is not answered by a linked reply the gate failed to send', async () => {
    await complaintPassed();
    await handymanAnswers('Seen your message about the shelf', since(0.5), 'failed');
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
  });

  it('is not answered by something the handyman wrote to her before the complaint', async () => {
    await handymanWrites('Invoice attached, thanks for having me', new Date(RAISED.getTime() - HOUR));
    await complaintPassed();
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
  });

  it('is not answered by an unrelated message, a failed one or one from the desk on the job', async () => {
    await complaintPassed();
    await outbound('Your quote is attached', systemActor('desk'), since(0.2));
    await handymanWrites('On my way', since(0.3), 'failed');
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
  });

  it('is one complaint however many messages carried it: one reminder and one card', async () => {
    await complaintPassed();
    const [second, third] = [randomUUID(), randomUUID()];
    await withBusiness(t.db, business, async (scope) => {
      for (const id of [second, third])
        await appendEvent(scope, {
          type: 'turn.complaint_passed',
          actor: BY,
          subjectId: id,
          payload: { jobId: business.jobId, contractorPartyId: business.parties.contractor },
          idempotencyKey: `test:aftercare:passed:${id}`,
          jobId: business.jobId,
          occurredAt: RAISED,
        });
    });
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
    expect(await notices()).toHaveLength(1);
    expect(await run(since(2.1))).toEqual({ ...nothing, chased: 1 });
    expect((await kinds()).sort()).toEqual(['complaint:handyman_silent', 'held:complaint_with_handyman']);
    expect(await run(since(3))).toEqual(nothing);
  });

  it('still reminds the handyman and reaches the seat on a job with no desk file', async () => {
    await complaintPassed();
    await withBusiness(t.db, business, async (scope) => {
      const held = (await caseFileOfJob(scope, business.jobId))!;
      await scope.tx
        .update(schema.caseFiles)
        .set({ jobId: null })
        .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, held.file.id)));
      await appendEvent(scope, {
        type: 'casefile.recorded',
        actor: BY,
        subjectId: held.file.id,
        payload: { revision: held.revision + 1, stage: held.file.stage, open: false },
        idempotencyKey: `test:aftercare:detached:${held.file.id}`,
      });
    });
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
    expect(await notices()).toHaveLength(1);
    expect(await run(since(2.1))).toEqual({ ...nothing, chased: 1 });
    expect((await kinds()).sort()).toEqual(['complaint:handyman_silent', 'held:complaint_with_handyman']);
  });

  async function detachFromFile(tag: string) {
    await withBusiness(t.db, business, async (scope) => {
      const held = (await caseFileOfJob(scope, business.jobId))!;
      await scope.tx
        .update(schema.caseFiles)
        .set({ jobId: null })
        .where(and(eq(schema.caseFiles.businessId, scope.businessId), eq(schema.caseFiles.id, held.file.id)));
      await appendEvent(scope, {
        type: 'casefile.recorded',
        actor: BY,
        subjectId: held.file.id,
        payload: { revision: held.revision + 1, stage: held.file.stage, open: false },
        idempotencyKey: `test:aftercare:${tag}:${held.file.id}`,
      });
    });
  }

  it('is answered by neither an unlinked message nor a linked reply that failed on a job with no desk file', async () => {
    await complaintPassed();
    await detachFromFile('detached-failed');
    // His ordinary message, sent as the job thread sends it, leaves the clock running: the reminder goes at one hour.
    await handymanAnswers('Invoice attached', since(0.2), 'sent', false);
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
    // His linked reply fails at the provider after it went: the clock is still due at the two working hours.
    await handymanAnswers('Seen your message about the shelf', since(1.5), 'failed');
    expect(await run(since(2.1))).toEqual({ ...nothing, chased: 1 });
    expect((await kinds()).sort()).toEqual([
      'complaint:handyman_silent',
      'held:complaint_with_handyman',
      'message_unsent:message_unsent',
    ]);
  });

  it('is answered by a replacement that kept its link, sent before the two hours, where one that lost it would reach Ben', async () => {
    await complaintPassed();
    await detachFromFile('detached-replaced');
    await handymanAnswers('Seen your message about the shelf', since(0.5), 'failed');
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
    await handymanAnswers('Seen your message about the shelf', since(1.6));
    expect(await run(since(2.1))).toEqual(nothing);
    expect((await kinds()).sort()).toEqual(['held:complaint_with_handyman', 'message_unsent:message_unsent']);
  });

  it('reaches the complaints seat at two hours when the replacement lost its link', async () => {
    await complaintPassed();
    await detachFromFile('detached-unlinked');
    await handymanAnswers('Seen your message about the shelf', since(0.5), 'failed');
    expect(await run(since(1.1))).toEqual({ ...nothing, chased: 1 });
    await handymanAnswers('Seen your message about the shelf', since(1.6), 'sent', false);
    expect(await run(since(2.1))).toEqual({ ...nothing, chased: 1 });
    expect((await kinds()).sort()).toContain('complaint:handyman_silent');
  });

  describe('whether a question about a claim is still awaiting her answer', () => {
    const asked = (before: Date) =>
      withBusiness(t.db, business, (scope) =>
        awaitingClaimAnswer(scope, business.jobId, business.conversationId, before),
      );
    /** Her messages, newest recorded first: the event record's order, which two messages of one second share. */
    const newestOfHers = async () =>
      (
        await t.admin<{ id: string; seq: number }>(
          `select t.id, e.seq::int as seq from turns t
             join events e on e.business_id = t.business_id and e.subject_id = t.id and e.type = 'turn.recorded'
            where t.business_id = $1 and t.conversation_id = $2 and t.direction = 'inbound'
            order by e.seq desc limit 1`,
          [business.businessId, business.conversationId],
        )
      )[0]!;
    const seqOf = async (turnId: string) =>
      (
        await t.admin<{ seq: number }>(
          `select seq::int as seq from events where business_id = $1 and subject_id = $2 and type = 'turn.recorded'`,
          [business.businessId, turnId],
        )
      )[0]?.seq;
    /** The one question as the gate's record has it: its own turn names her message and that message's place on the record. */
    const questionSent = async (
      at: Date,
      status: 'sent' | 'failed' = 'sent',
      source?: string,
      inboundSequence?: number,
    ) => {
      const named = source ?? (await newestOfHers()).id;
      return outbound(CLAIM_QUESTION, systemActor('case_router'), at, status, {
        claimQuestionFor: named,
        inboundSequence: inboundSequence ?? (await seqOf(named)) ?? 0,
      });
    };

    it('holds once the question went and she has not answered', async () => {
      await questionSent(since(0.1));
      expect(await asked(since(1))).toBe(true);
    });

    it('does not hold for the same words sent by the desk with no receipt, or after other talk of ours that went', async () => {
      await deskReplies(CLAIM_QUESTION, since(0.1));
      expect(await asked(since(1))).toBe(false);
      await questionSent(since(0.2));
      expect(await asked(since(1))).toBe(true);
      // A reply of ours that failed was never seen by her, so the question is still the last thing she read.
      await outbound('Your quote is attached', systemActor('desk'), since(0.25), 'failed');
      expect(await asked(since(1))).toBe(true);
      await outbound('Your quote is attached', systemActor('desk'), since(0.3));
      expect(await asked(since(1))).toBe(false);
    });

    it('does not hold when the record names a message that is not the one the question answers', async () => {
      await writesIn('The bath seal has started peeling', since(0.05));
      const first = (await newestOfHers()).id;
      await writesIn('Also, are you free on Friday?', since(0.08));
      // It names her older message although a newer one of hers came before the question went.
      await questionSent(since(0.1), 'sent', first);
      expect(await asked(since(1))).toBe(false);
      // It names a turn of ours, not hers.
      const ours = await outbound('Thanks', systemActor('desk'), since(0.09));
      await questionSent(since(0.2), 'sent', ours);
      expect(await asked(since(1))).toBe(false);
      // It names no turn at all.
      await questionSent(since(0.3), 'sent', randomUUID());
      expect(await asked(since(1))).toBe(false);
      // Named for her newest message, it stands.
      await questionSent(since(0.4));
      expect(await asked(since(1))).toBe(true);
    });

    it('does not hold when the record names a message of hers that came after the question', async () => {
      const later = await (async () => {
        await writesIn('Yes it has', since(0.5));
        return (await newestOfHers()).id;
      })();
      await questionSent(since(0.1), 'sent', later);
      expect(await asked(since(1))).toBe(false);
    });

    it('tells two messages of hers sent in the same instant by their place on the record, never by their time', async () => {
      await writesIn('Could you open a claim for the bath seal?', since(0));
      const first = await newestOfHers();
      await writesIn('Does the guarantee cover parts too?', since(0));
      const second = await newestOfHers();
      expect(second.seq).toBeGreaterThan(first.seq);
      // It names the first of the two and records the first's place: the second came after it and before the question.
      await questionSent(since(0.1), 'sent', first.id, first.seq);
      expect(await asked(since(1))).toBe(false);
      // It names the second but records the first's place, or the place of nothing she wrote.
      await questionSent(since(0.2), 'sent', second.id, first.seq);
      expect(await asked(since(1))).toBe(false);
      await questionSent(since(0.3), 'sent', second.id, second.seq + 1000);
      expect(await asked(since(1))).toBe(false);
      // It names the second and records the second's place.
      await questionSent(since(0.4), 'sent', second.id, second.seq);
      expect(await asked(since(1))).toBe(true);
    });

    describe('her short yes through the desk', () => {
      /** How many of her messages the router read as a complaint: her yes is one only as the answer to the question. */
      const readAsComplaint = async () =>
        (
          await t.admin<{ n: number }>(
            `select count(*)::int as n from events
              where business_id = $1 and type = 'router.decided' and payload->>'action' = 'route.complaint'`,
            [business.businessId],
          )
        )[0]!.n;
      const work = async (at: Date) => {
        const client = new FakeModelClient({
          router: callRepliesRead({}, (call) =>
            call.system === CASE_ROUTER_SYSTEM
              ? {
                  intent: 'post_job',
                  case_id: `case:${business.jobId}`,
                  urgency: 'none',
                  confidence: 0.9,
                  entities: { job: null, location: null, when: null },
                }
              : routerReading(),
          ),
        });
        await workDeskQueue(t.db, business, {
          providers,
          now: () => at,
          quietMs: 0,
          desk: { client },
          caseRouter: true,
        });
      };
      /** Two harmless messages of hers in one instant, read and answered before the question goes. */
      const twoInOneInstant = async () => {
        await writesIn('Thanks for sorting the bath', since(0));
        const first = await newestOfHers();
        await writesIn('Hello again', since(0));
        await work(since(0.05));
        return first;
      };
      const yesAt = async (at: Date) => {
        await writesIn('Yes, it has.', at);
        await work(at);
      };

      it('settles a question whose replacement failed too as undelivered through the queue: no retries to exhaustion, no holding line, one recovery card, no second question', async () => {
        await writesIn(
          'Could you open a workmanship claim if the tap is covered for parts and leaks heavily again this year?',
          since(0),
        );
        providers.messaging.failNext('whatsapp', phone, 131049);
        // Each pass is one more try for the queue; five is more than its attempts to exhaustion.
        for (let pass = 1; pass <= 5; pass++) await work(since(pass));
        // The provider recovers: a fresh send, or a holding line, would now reach her and show here.
        providers.messaging.stopFailing('whatsapp', phone);
        await work(since(8));
        expect(providers.messaging.sent.filter((wire) => wire.body === CLAIM_QUESTION)).toHaveLength(0);
        const jobs = await t.admin<{ type: string }>(
          `select type from queue.jobs where business_id = $1 and type in ('desk.holding_line', 'desk.inbound_recovery_due')`,
          [business.businessId],
        );
        expect(jobs).toEqual([]);
        const cards = await t.admin<{ resolution: string | null }>(
          `select resolution from exceptions where business_id = $1 and public_key like 'message_unsent:%'`,
          [business.businessId],
        );
        expect(cards.map((c) => c.resolution ?? 'open').sort()).toEqual(['cleared', 'open']);
        expect(await readAsComplaint()).toBe(0);
      });

      it('is a claim only when the question named her newest message by its place on the record, sent in the same instant as another', async () => {
        const first = await twoInOneInstant();
        // The record names the first of her two same-instant messages: the second came between it and the question.
        await questionSent(since(0.1), 'sent', first.id, first.seq);
        await yesAt(since(0.5));
        expect(await readAsComplaint()).toBe(0);
      });

      it('is a claim when the question named her newest message and its place', async () => {
        await twoInOneInstant();
        await questionSent(since(0.1));
        await yesAt(since(0.5));
        expect(await readAsComplaint()).toBe(1);
      });
    });

    it('does not hold when the question never went, or after she answered, or after three days', async () => {
      await questionSent(since(0.1), 'failed');
      expect(await asked(since(1))).toBe(false);
      await questionSent(since(0.2));
      expect(await asked(since(1))).toBe(true);
      // Three days on, the question has lapsed.
      expect(await asked(since(24 * 3 + 1))).toBe(false);
      await writesIn('Yes it has', since(0.5));
      expect(await asked(since(1))).toBe(false);
    });
  });

  it('stands down when the founder has set the tool to never', async () => {
    await complaintPassed();
    await withBusiness(t.db, business, (scope) =>
      demoteAction(scope, { action: 'chase_complaint', segment: null, by: BY, at: since(1) }),
    );
    expect(await run(since(60))).toEqual(nothing);
  });
});
