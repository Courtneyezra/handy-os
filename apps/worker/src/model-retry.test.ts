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
 * The models are scripted and the providers are fakes: no key is read and nothing is spent. The
 * customers are invented, on Ofcom drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, loadCaseFile, MODEL_RETRY_DELAYS_MS, type OpenException } from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { deskFor, PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { queueHandlers } from './handlers';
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
      scopedCase: () => (context, caseFileId, releasedItemId) =>
        leadScopedTurn(
          t.db,
          context,
          (assertCurrent) => deskFor(t.db, context, { ...deskDeps, assertCurrent }),
          now,
        )(caseFileId, releasedItemId),
    }),
  });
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
    later(8_000);
    await workDeskQueue(t.db, business, deskDeps);
    return message;
  };
  const arrived = await writes('My kitchen tap drips all the time. NG9 2AB');
  const failedAt = now().getTime();
  expect(client.calls.some((call) => call.role === 'lead')).toBe(true);

  const toCustomer = () =>
    providers.messaging.sent.filter((m) => m.to === `whatsapp:${phone}` || m.to === phone).map((m) => m.body);
  const cards = async () =>
    (await withBusiness(t.db, business, listOpenExceptions)).filter(
      // The communication recovery cards; the routine call-first task every new lead gets is not one.
      (row): row is OpenException<'held'> =>
        row.kind === 'held' && row.conversationId === arrived.conversationId && !!row.context.recovery,
    );
  const retryJobs = () =>
    t.admin<{ payload: { caseFileId: string; itemId: string }; run_at: Date; status: string }>(
      `select j.payload, j.run_at, j.status from queue.jobs j
         join case_files cf on cf.business_id = j.business_id and cf.id = (j.payload->>'caseFileId')::uuid
        where j.business_id = $1 and j.type = 'case.model_retry' and cf.conversation_id = $2`,
      [business.businessId, arrived.conversationId],
    );
  const held = async (caseFileId: string) =>
    (await withBusiness(t.db, business, (scope) => loadCaseFile(scope, caseFileId)))!.file.held;
  const alerts = async () =>
    (await withBusiness(t.db, business, listOpenExceptions)).filter(
      (row): row is OpenException<'held'> => row.kind === 'held' && row.reason === 'desk_model_unavailable',
    );
  return {
    toCustomer,
    cards,
    alerts,
    retryJobs,
    held,
    failedAt,
    worker,
    writes,
    leadCalls: () => client.calls.filter((call) => call.role === 'lead').length,
    modelIsBack: () => void (reachable = true),
  };
}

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
