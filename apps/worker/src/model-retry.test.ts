/**
 * A customer turn the model could not answer is run again by itself, end to end on the production
 * path: the desk worked with `PRODUCTION_DESK_FLAGS` (the case router before the desk, the lead agent
 * answering), the queue run by `createWorker` over the real `queueHandlers`, and `scopedCase` wired
 * exactly as `startWorker` wires it (`leadScopedTurn` over `deskFor`). The lead agent's model call
 * fails as a gateway 500 would; the customer is sent nothing, Ben has a model failure card, and a
 * `case.model_retry` job waits two minutes out. When it falls due and the model answers, the customer
 * has the reply and the card is gone. Only the item the failed turn loop held is run again: an item
 * held on the same turn for Ben (a low-confidence reading, PRD requirement 2) stays his.
 *
 * A ready case whose price draft the model could not write is run again the same way, the draft
 * alone, 2, 10 and 30 minutes on, and either kind of run reaches a card if the queue gives it up.
 * Both fix faults that left a customer waiting with nothing under way and nobody told.
 *
 * The models are scripted and the providers are fakes: no key is read and nothing is spent. The
 * customers are invented, on Ofcom drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM, QUOTING_INTAKE_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { DEFAULT_QUEUE_MAX_ATTEMPTS, QUOTE_WAIT_LINE, REMINDER_OPT_OUT_LINE } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  listOpenExceptions,
  loadCaseFile,
  MODEL_RETRY_DELAYS_MS,
  readCommunicationRecovery,
  type OpenException,
} from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { deskFor, PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { deadQueueHandlers, queueHandlers } from './handlers';
import { leadScopedTurn } from './lead-agent';
import { HOLDING_LINE } from './failure-holding';
import { createWorker } from './queue';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

let clock = new Date('2026-11-17T10:00:00Z').getTime();
const now = () => new Date(clock);
const later = (ms: number) => void (clock += ms);

const REPLY = 'Thanks. Is the drip from the spout or from the base of the tap?';

/** How the gateway refuses the lead agent's call: its words, and the HTTP status the layer carries beside them. */
interface Failure {
  error: string;
  status: number;
}
const GATEWAY_500: Failure = { error: 'the gateway answered 500: Internal Server Error', status: 500 };
const GATEWAY_402: Failure = {
  error: 'the gateway answered 402: This request requires more credits, or fewer max_tokens.',
  status: 402,
};

/**
 * The models: a gateway 500 on every lead round until `reachable()` is true. With `confidentRouter`
 * the case router reads a new enquiry, so nothing but the model holds the turn; without it, the
 * reading does not parse and the turn is also held for Ben as a low-confidence reading.
 */
function models(reachable: () => boolean, confidentRouter: boolean, failure: Failure = GATEWAY_500) {
  return new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : call.system === CASE_ROUTER_SYSTEM && confidentRouter
          ? {
              intent: 'new_enquiry',
              case_id: null,
              urgency: 'none',
              confidence: 0.9,
              entities: { job: null, location: null, when: null },
            }
          : routerReading(),
    specialist: () => ({}),
    lead: ({ messages }) => {
      if (!reachable()) return failure;
      return messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Asked the one open question.', outcome: 'replied', declined: false } }
        : {
            tools: [
              {
                name: 'update_brief',
                input: {
                  category: 'tap_replacement',
                  fields: [
                    { key: 'job_type', value: 'repair kitchen tap', confidence: 0.9, evidence_message: 1 },
                  ],
                },
              },
              { name: 'send_message', input: { text: REPLY, template: null } },
            ],
          };
    },
  });
}

/** A customer writes in on WhatsApp and the desk is worked while the model cannot be reached. */
async function failedTurn(phone: string, confidentRouter: boolean, failure: Failure = GATEWAY_500) {
  let reachable = false;
  const client = models(() => reachable, confidentRouter, failure);
  const desk = deskFixture(client, phone);
  const arrived = await desk.writes('My kitchen tap drips all the time. NG9 2AB');
  const failedAt = now().getTime();
  expect(client.calls.some((call) => call.role === 'lead')).toBe(true);

  const retryJobs = async () => desk.jobs<{ caseFileId: string; itemId: string }>('case.model_retry');
  const held = async (caseFileId: string) => (await desk.file(caseFileId)).held;
  const alerts = async () =>
    (await withBusiness(t.db, business, listOpenExceptions)).filter(
      (row): row is OpenException<'held'> => row.kind === 'held' && row.reason === 'desk_model_unavailable',
    );
  return {
    ...desk,
    arrived,
    alerts,
    retryJobs,
    held,
    failedAt,
    leadCalls: () => client.calls.filter((call) => call.role === 'lead').length,
    modelIsBack: () => void (reachable = true),
  };
}

/** One customer on the production path: the desk, the queue's worker, and what each of them did. */
function deskFixture(client: FakeModelClient, phone: string) {
  let broken = false;
  const providers = createFakeProviders(`model-retry-${phone}-`);
  const deskDeps: DeskWorkerDeps = { providers, now, desk: { client }, ...PRODUCTION_DESK_FLAGS };
  // As `startWorker` wires it: the released turn runs through the lead agent's own desk.
  const worker = createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
      providers,
      scopedCase: () => async (context, caseFileId, releasedItemId) => {
        if (broken) throw new Error('Connection terminated unexpectedly');
        return leadScopedTurn(
          t.db,
          context,
          (assertCurrent) => deskFor(t.db, context, { ...deskDeps, assertCurrent }),
          now,
        )(caseFileId, releasedItemId);
      },
    }),
    deadHandlers: deadQueueHandlers({ db: t.db }),
  });
  let conversationId = '';
  /** The customer writes on WhatsApp and the desk's queue is worked. */
  const writes = async (body: string) => {
    const message = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${phone}`,
        to: `whatsapp:${business.businessPhone}`,
        body,
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now },
    );
    if (message.outcome !== 'recorded') throw new Error(`the message was ${message.outcome}`);
    conversationId = message.conversationId;
    later(8_000);
    await workDeskQueue(t.db, business, deskDeps);
    return message;
  };
  // The offer to refuse quote reminders under the first reply to each number (rulebook A14) is
  // reminder-offer.test.ts's to prove; what the customer heard here leaves it out.
  const toCustomer = () =>
    providers.messaging.sent
      .filter((m) => (m.to === `whatsapp:${phone}` || m.to === phone) && m.body !== REMINDER_OPT_OUT_LINE)
      .map((m) => m.body);
  const cards = async () =>
    (await withBusiness(t.db, business, listOpenExceptions)).filter(
      // The communication recovery cards; the routine call-first task every new lead gets is not one.
      (row): row is OpenException<'held'> =>
        row.kind === 'held' && row.conversationId === conversationId && !!row.context.recovery,
    );
  const jobs = <P>(type: string) =>
    t.admin<{ payload: P; run_at: Date; status: string }>(
      `select j.payload, j.run_at, j.status from queue.jobs j
         join case_files cf on cf.business_id = j.business_id and cf.id = (j.payload->>'caseFileId')::uuid
        where j.business_id = $1 and j.type = $2 and cf.conversation_id = $3
        order by j.run_at`,
      [business.businessId, type, conversationId],
    );
  const file = async (caseFileId: string) =>
    (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId)))!.file;
  /** Every released run from here on fails before it reaches the desk. */
  const runsBreak = () => void (broken = true);
  /** What the queue gave up on is Ben's: the cards that say so. */
  const gaveUp = async () =>
    withBusiness(t.db, business, async (scope) => {
      const rows = (await listOpenExceptions(scope)).filter(
        (row): row is OpenException<'held'> =>
          row.kind === 'held' &&
          row.conversationId === conversationId &&
          !!row.context.recovery?.sourceId.startsWith('case.'),
      );
      return Promise.all(rows.map((row) => readCommunicationRecovery(scope, row)));
    });
  return { toCustomer, cards, jobs, file, worker, writes, runsBreak, gaveUp };
}

const failedModelRun = (phone: string) => failedTurn(phone, true);

it('runs a turn the model failed again by itself, and the customer has the reply', async () => {
  const { toCustomer, cards, retryJobs, failedAt, worker, modelIsBack } = await failedTurn(
    '+447700900314',
    true,
  );

  // The model cannot be reached: the turn is held with a retry queued and no card for Ben while
  // retries remain (the founder's decision of 18 Nov 2026, revisiting ruling 170).
  expect(toCustomer()).toEqual([]);
  expect(await cards()).toEqual([]);
  const [job, ...others] = await retryJobs();
  expect(others).toEqual([]);
  expect(new Date(job!.run_at).getTime() - failedAt).toBe(MODEL_RETRY_DELAYS_MS[0]);

  // Not yet due: the queue leaves the retry alone, and the customer has had the signed holding line.
  later(MODEL_RETRY_DELAYS_MS[0] - 60_000);
  await worker.runDue();
  expect((await retryJobs())[0]!.status).toBe('pending');
  expect(toCustomer()).toEqual([HOLDING_LINE]);
  expect(await cards()).toEqual([]);

  // The model is back and the retry falls due: the turn runs again and the customer has the reply.
  modelIsBack();
  later(61_000);
  await worker.runDue();
  expect((await retryJobs()).map((j) => j.status)).toEqual(['done']);
  expect(toCustomer()).toEqual([HOLDING_LINE, REPLY]);
  expect(await cards()).toEqual([]);
});

// The founder's decision of 18 Nov 2026: a low-confidence reading on the same turn is a marker on the case, never a card or
// a held item, so the retry runs the failed item alone and leaves Ben nothing once it succeeds.
it('runs again only the item the failed turn held, with a low-confidence reading as a marker, not a card', async () => {
  const { toCustomer, cards, retryJobs, held, worker, modelIsBack } = await failedTurn(
    '+447700900315',
    false,
  );
  expect(toCustomer()).toEqual([]);
  const [job, ...others] = await retryJobs();
  expect(others).toEqual([]);
  const items = await held(job!.payload.caseFileId);
  expect(items.map((item) => item.id)).toEqual([job!.payload.itemId]);
  expect(items[0]!.reason).toMatch(/^the lead agent's turn failed \(/);

  modelIsBack();
  later(MODEL_RETRY_DELAYS_MS[0] + 1_000);
  await worker.runDue();
  expect((await retryJobs()).map((j) => j.status)).toEqual(['done']);
  expect(await held(job!.payload.caseFileId)).toEqual([]);
  expect(await cards()).toEqual([]);
});

// 24 Nov 2026: every run of the turn failed and held a new item under a new id, the limit was counted
// an item, and eight conversations were run again some 3,150 times in 17 hours.
it('runs a turn the gateway keeps failing three times more and no further, then cards Ben once', async () => {
  const { toCustomer, cards, alerts, retryJobs, held, worker, leadCalls } = await failedTurn(
    '+447700900316',
    true,
  );
  const first = leadCalls();
  const perRun: number[] = [];
  for (const wait of MODEL_RETRY_DELAYS_MS) {
    expect(await cards()).toEqual([]);
    const before = leadCalls();
    later(wait + 1_000);
    await worker.runDue();
    perRun.push(leadCalls() - before);
  }
  // Three runs by the rule, each of which called the model and failed.
  expect(perRun.every((calls) => calls > 0 && calls <= first)).toBe(true);
  const jobs = await retryJobs();
  expect(jobs.map((job) => job.status)).toEqual(['done', 'done', 'done']);
  expect(new Set(jobs.map((job) => job.payload.itemId)).size).toBe(3);
  const spent = leadCalls();

  // However long the gateway stays down, nothing runs again: no job, no model call.
  for (let n = 0; n < 6; n++) {
    later(31 * 60_000);
    await worker.runDue();
  }
  expect(await retryJobs()).toHaveLength(3);
  expect(leadCalls()).toBe(spent);
  // The customer had the holding line once, and Ben has the one card, for the item still held.
  expect(toCustomer()).toEqual([HOLDING_LINE]);
  const open = await cards();
  expect(open).toHaveLength(1);
  const items = await held(jobs[0]!.payload.caseFileId);
  expect(items).toHaveLength(1);
  expect(open[0]!.context.recovery).toMatchObject({ failureKind: 'model_failure', itemId: items[0]!.id });
  // A 500 is an outage that may pass, not a refusal: no alert that the desk is down.
  expect(await alerts()).toEqual([]);
});

it('does not run a turn again that the gateway refused for want of credit, and tells the business once', async () => {
  const { toCustomer, cards, alerts, retryJobs, worker, writes, leadCalls, modelIsBack } = await failedTurn(
    '+447700900317',
    true,
    GATEWAY_402,
  );
  // Refused with a 402: retrying cannot cure it, so nothing is queued to run the turn again.
  expect(await retryJobs()).toEqual([]);
  const refused = leadCalls();
  later(31 * 60_000);
  await worker.runDue();
  expect(await retryJobs()).toEqual([]);
  expect(leadCalls()).toBe(refused);
  // The customer has the holding line, Ben has the conversation's card, and the business its alert.
  expect(toCustomer()).toEqual([HOLDING_LINE]);
  expect((await cards()).map((card) => card.context.recovery?.failureKind)).toEqual(['model_failure']);
  const [alert, ...more] = await alerts();
  expect(more).toEqual([]);
  expect(alert).toMatchObject({ key: 'desk_model_unavailable', urgency: 100, assignee: 'founder' });
  // A status and a count, never her words: this conversation, and the one above that Ben was carded
  // for when its retries ran out, each have a customer the desk could not answer.
  expect(alert!.context).toEqual({ deskModel: { status: 402, conversations: 2 } });

  // She writes again while it is still refused: no retry, no second card, still the one alert.
  await writes('Hello? Is anyone there?');
  later(31 * 60_000);
  await worker.runDue();
  expect(await retryJobs()).toEqual([]);
  expect(await cards()).toHaveLength(1);
  expect(await alerts()).toHaveLength(1);

  // The account is topped up and she writes once more: the desk answers and the alert clears itself.
  modelIsBack();
  await writes('The tap is still dripping.');
  await worker.runDue();
  expect(toCustomer().at(-1)).toBe(REPLY);
  expect(await alerts()).toEqual([]);
});

// ---------------------------------------------------------------- the price draft

const ANSWER = "Cheers, that's everything.";
/** The lead's promise of a price, which may not go while the draft has not started. */
const PROMISE = "We'll get your price over shortly.";
const DRAFT_503: Failure = { error: 'the gateway answered 503: Service Unavailable', status: 503 };

/** The lead agent readies the case; the quoting specialist's draft fails with a 503 until `modelIsBack`. */
async function failedDraft(phone: string, reply = `${ANSWER} ${PROMISE}`, failure: Failure = DRAFT_503) {
  let reachable = false;
  const client = new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : call.system === CASE_ROUTER_SYSTEM
          ? {
              intent: 'new_enquiry',
              case_id: null,
              urgency: 'none',
              confidence: 0.9,
              entities: { job: null, location: null, when: null },
            }
          : routerReading(),
    specialist: (call) => {
      if (call.system !== QUOTING_INTAKE_SYSTEM) return {};
      if (!reachable) return failure;
      return {
        lines: [
          {
            title: 'Replace kitchen mixer tap',
            category: 'plumbing_minor',
            qty: 1,
            detail: null,
            assumptions: [],
            notIncluded: [],
          },
        ],
        missing: [],
      };
    },
    lead: ({ messages }) =>
      messages?.at(-1)?.role === 'tool_results'
        ? { final: { rationale: 'Everything is in.', outcome: 'replied', declined: false } }
        : {
            tools: [
              {
                name: 'update_brief',
                input: {
                  category: 'tap_replacement',
                  fields: [
                    ['job_type', 'replace kitchen tap'],
                    ['postcode', 'NG9 2AB'],
                    ['tap_type', 'mixer'],
                    ['under_sink_access', 'yes'],
                  ].map(([key, value]) => ({ key, value, confidence: 0.95, evidence_message: 1 })),
                },
              },
              { name: 'transition', input: { to_stage: 'ready' } },
              { name: 'send_message', input: { text: reply, template: null } },
            ],
          },
  });
  const desk = deskFixture(client, phone);
  const arrived = await desk.writes(
    'Please swap my kitchen mixer tap, NG9 2AB. Plenty of room under the sink.',
  );
  const draftJobs = () => desk.jobs<{ caseFileId: string; itemId: string }>('case.draft_retry');
  return {
    ...desk,
    arrived,
    draftJobs,
    drafts: () => client.calls.filter((call) => call.system === QUOTING_INTAKE_SYSTEM).length,
    leadCalls: () => client.calls.filter((call) => call.role === 'lead').length,
    modelIsBack: () => void (reachable = true),
  };
}

it('runs a failed price draft again 2 and 10 minutes on, and drafts it when the model is back', async () => {
  const f = await failedDraft('+447700900318');
  const failedAt = now().getTime();
  const lead = f.leadCalls();
  expect(f.drafts()).toBe(1);
  expect(await f.cards()).toEqual([]);
  // The rest of the lead's reply went, so no holding line goes beside it.
  expect(f.toCustomer()).toEqual([ANSWER]);
  const [first, ...others] = await f.draftJobs();
  expect(others).toEqual([]);
  expect(new Date(first!.run_at).getTime() - failedAt).toBe(2 * 60_000);

  later(2 * 60_000);
  await f.worker.runDue();
  expect(f.drafts()).toBe(2);
  // The customer's turn was read once; only the draft runs again.
  expect(f.leadCalls()).toBe(lead);
  expect(f.toCustomer()).toEqual([ANSWER]);
  expect(await f.cards()).toEqual([]);
  const second = (await f.draftJobs()).find((job) => job.status === 'pending')!;
  expect(new Date(second.run_at).getTime() - now().getTime()).toBe(10 * 60_000);

  f.modelIsBack();
  later(10 * 60_000);
  await f.worker.runDue();
  expect(f.drafts()).toBe(3);
  expect(f.leadCalls()).toBe(lead);
  const file = await f.file(first!.payload.caseFileId);
  expect(file.job.quoteRef).toEqual(expect.any(String));
  expect(file.held).toEqual([]);
  expect(await f.cards()).toEqual([]);
  expect(f.toCustomer()).toEqual([ANSWER, QUOTE_WAIT_LINE]);
  expect((await f.draftJobs()).map((job) => job.status)).toEqual(['done', 'done']);
});

it('cards Ben once when the draft fails again 30 minutes on, and runs it no further', async () => {
  const f = await failedDraft('+447700900319', PROMISE);
  for (const wait of [2, 10, 30]) {
    expect(await f.cards()).toEqual([]);
    later(wait * 60_000);
    await f.worker.runDue();
  }
  expect(f.drafts()).toBe(4);
  for (let n = 0; n < 4; n++) {
    later(31 * 60_000);
    await f.worker.runDue();
  }
  expect(f.drafts()).toBe(4);
  const jobs = await f.draftJobs();
  expect(jobs.map((job) => job.status)).toEqual(['done', 'done', 'done']);
  const [card, ...more] = await f.cards();
  expect(more).toEqual([]);
  const [item] = (await f.file(jobs[0]!.payload.caseFileId)).held;
  expect(card!.context.recovery).toMatchObject({
    failureKind: 'model_failure',
    itemId: item!.id,
    turnId: f.arrived.turnId,
  });
  expect(f.toCustomer()).toEqual([HOLDING_LINE]);
});

it('cards a draft refused for want of credit at once, with the holding line and no run queued', async () => {
  const f = await failedDraft('+447700900322', PROMISE, GATEWAY_402);
  await f.worker.runDue();
  expect(await f.draftJobs()).toEqual([]);
  expect((await f.cards()).map((card) => card.context.recovery?.failureKind)).toEqual(['model_failure']);
  expect(f.toCustomer()).toEqual([HOLDING_LINE]);
});

// ---------------------------------------------------------------- work the queue gives up on

it.each([
  ['case.model_retry', '+447700900320', failedModelRun],
  ['case.draft_retry', '+447700900321', failedDraft],
] as const)('gives Ben a card when the queue gives up on a %s run', async (type, phone, fail) => {
  const f = await fail(phone);
  const [job] = await f.jobs<{ caseFileId: string; itemId: string }>(type);
  f.runsBreak();
  for (let attempt = 1; attempt <= DEFAULT_QUEUE_MAX_ATTEMPTS; attempt++) {
    expect(await f.gaveUp()).toEqual([]);
    // Past the queue's longest wait between tries.
    later(61 * 60_000);
    await f.worker.runDue();
  }
  expect((await f.jobs(type)).map((row) => row.status)).toEqual(['dead']);
  expect(await f.gaveUp()).toEqual([
    expect.objectContaining({
      sourceId: `${type}:${job!.payload.itemId}`,
      caseFileId: job!.payload.caseFileId,
      turnId: f.arrived.turnId,
      attempts: DEFAULT_QUEUE_MAX_ATTEMPTS,
      reason: 'The desk tried to run this again by itself and every try failed.',
    }),
  ]);
});

// Intent (a reported defect: an older worker discards the newer retry kinds with nobody told): a draft
// retry that a worker from before commit e66e9f32 marked dead, running no dead handler, reaches Ben.
it('gives Ben one card for a draft run an older worker discarded', async () => {
  const f = await failedDraft('+447700900323', PROMISE);
  const [job] = await f.draftJobs();
  expect(await f.cards()).toEqual([]);
  await t.admin(
    `update queue.jobs set status = 'dead', attempts = 1, finished_at = $2, locked_until = null,
            last_error = 'Error: case.draft_retry is not in the queue vocabulary'
      where type = 'case.draft_retry' and payload->>'itemId' = $1`,
    [job!.payload.itemId, now()],
  );

  expect(await f.worker.recoverDiscarded()).toBe(1);
  expect(await f.worker.recoverDiscarded()).toBe(0);

  const [card, ...more] = await f.cards();
  expect(more).toEqual([]);
  expect(card!.context.recovery).toMatchObject({
    sourceId: job!.payload.itemId,
    failureKind: 'model_failure',
    caseFileId: job!.payload.caseFileId,
    itemId: job!.payload.itemId,
    turnId: f.arrived.turnId,
    attempts: 1,
  });
  expect(f.drafts()).toBe(1);
});
