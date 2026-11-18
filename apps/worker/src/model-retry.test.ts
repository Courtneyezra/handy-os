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
import { listOpenExceptions, loadCaseFile, MODEL_RETRY_DELAYS_MS } from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { createFakeNotifier } from '@handy-os/orchestration/testing';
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

/**
 * The models: a gateway 500 on every lead round until `reachable()` is true. With `confidentRouter`
 * the case router reads a new enquiry, so nothing but the model holds the turn; without it, the
 * reading does not parse and the turn is also held for Ben as a low-confidence reading.
 */
function models(reachable: () => boolean, confidentRouter: boolean) {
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
      if (!reachable()) return { error: 'the gateway answered 500: Internal Server Error' };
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
async function failedTurn(phone: string, confidentRouter: boolean) {
  let reachable = false;
  const client = models(() => reachable, confidentRouter);
  const providers = createFakeProviders(`model-retry-${phone}-`);
  const deskDeps: DeskWorkerDeps = { providers, now, desk: { client }, ...PRODUCTION_DESK_FLAGS };
  // As `startWorker` wires it: the released turn runs through the lead agent's own desk.
  const worker = createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      notifier: createFakeNotifier(),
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
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${business.businessPhone}`,
      body: 'My kitchen tap drips all the time. NG9 2AB',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  later(8_000);
  await workDeskQueue(t.db, business, deskDeps);
  const failedAt = now().getTime();
  expect(client.calls.some((call) => call.role === 'lead')).toBe(true);

  const toCustomer = () =>
    providers.messaging.sent.filter((m) => m.to === `whatsapp:${phone}` || m.to === phone).map((m) => m.body);
  const cards = async () =>
    (await withBusiness(t.db, business, listOpenExceptions)).filter(
      // The communication recovery cards; the routine call-first task every new lead gets is not one.
      (row) => row.kind === 'held' && row.conversationId === arrived.conversationId && !!row.context.recovery,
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
  return {
    toCustomer,
    cards,
    retryJobs,
    held,
    failedAt,
    worker,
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

it('runs again only the item the failed turn held, never one held on the same turn for Ben', async () => {
  const { toCustomer, cards, retryJobs, held, worker, modelIsBack } = await failedTurn(
    '+447700900315',
    false,
  );
  expect(toCustomer()).toEqual([]);
  const [job, ...others] = await retryJobs();
  expect(others).toEqual([]);
  const items = await held(job!.payload.caseFileId);
  const forBen = items.find((item) => item.reason.startsWith('router_notice: low_confidence'));
  expect(forBen).toBeDefined();
  expect(items.find((item) => item.id === job!.payload.itemId)?.reason).toMatch(
    /^the lead agent's turn failed \(/,
  );

  modelIsBack();
  later(MODEL_RETRY_DELAYS_MS[0] + 1_000);
  await worker.runDue();
  // The low-confidence reading is still Ben's: still held, its card still open, nothing queued for it.
  expect((await held(job!.payload.caseFileId)).some((item) => item.id === forBen!.id)).toBe(true);
  expect(
    (await cards()).some((card) => card.kind === 'held' && card.context.recovery?.itemId === forBen!.id),
  ).toBe(true);
  expect((await retryJobs()).some((j) => j.payload.itemId === forBen!.id)).toBe(false);
});
