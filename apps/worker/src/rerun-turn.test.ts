/**
 * A customer turn that is run again says and records what its first run would have, end to end on the
 * production path: the desk worked with `PRODUCTION_DESK_FLAGS` (the case router before the desk, the
 * lead agent answering), the queue run by `createWorker` over the real `queueHandlers`, and
 * `scopedCase` wired as `startWorker` wires it.
 *
 * The intent is the ask of 1 Dec 2026 to fix every fault found in re-run turns: a question asked
 * beside the price reaches Ben's desk whether the model-retry rule or the desk queue ran the turn
 * again, a web form customer whose turn the rule ran again is never told an answer is ready when
 * nothing answered them, a run of quick messages is read whole when the rule runs it again, and a
 * customer whose next message was answered while the rule waited has no second reply to the one the
 * model failed, its question going to Ben's desk instead. Its follow-up: the question reaches Ben's
 * desk too when the desk reads the message on a later pass, after it waited behind another pass on its
 * case or was held until the customer named its job.
 *
 * The models are scripted and the providers are fakes: no key is read and nothing is spent. Where a
 * case is quoted, the draft and the quote's delivery are stand-ins. The customers are invented, on
 * Ofcom drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CASE_ROUTER_SYSTEM, COMMUNICATION_SYSTEM, type LeadDeskDeps } from '@handy-os/agents';
import { FakeModelClient, routerReading } from '@handy-os/agents/testing';
import { receiveForm, receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { REMINDER_OPT_OUT_LINE } from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions, loadCaseFile, MODEL_RETRY_DELAYS_MS } from '@handy-os/desk';
import { createFakePaymentProvider } from '@handy-os/money';
import { deskFor, PRODUCTION_DESK_FLAGS, workDeskQueue, type DeskWorkerDeps } from './desk-worker';
import { DESK_PASS_LEASE_MS } from './desk-intake';
import { RETRY_BASE_MS } from './desk-queue';
import { HOLDING_LINE } from './failure-holding';
import { queueHandlers } from './handlers';
import { leadAgentFor, leadScopedTurn } from './lead-agent';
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

const QUESTION = 'Can you fit them in the old frames?';
const DOORS = `I have three internal pine doors to fit in the existing frames, and I have the doors. ${QUESTION}`;
const POSTCODE = 'NG7 4DU';
const QUOTE_WORDS =
  'Hi there, your quote is ready. Everything is on the link, the itemised price and the booking: https://q.example.invalid/q/x. Any questions, just reply here.';
const PROMISE = "Lovely, thanks.\n\nWe'll send the quote over shortly.";
const PREHUNG = 'Are the doors pre-hung, or do they need hanging and trimming?';
const GATEWAY_500 = { error: 'the gateway answered 500: Internal Server Error', status: 500 };

const field = (key: string, value: string | boolean) => ({
  key,
  value,
  confidence: 0.95,
  evidence_message: 1,
});
const scope = (...fields: ReturnType<typeof field>[]) => ({
  name: 'update_brief',
  input: { category: 'odd_jobs', fields },
});
/** Everything the gate needs to price the doors. */
const PRICEABLE = scope(
  field('job_type', 'fit door'),
  field('customer_supplies_materials', true),
  field('door_type__1', 'internal pine'),
  field('existing_frames__1', true),
  field('postcode', POSTCODE),
);
const READY = { name: 'transition', input: { to_stage: 'ready' } };

type LeadReply = NonNullable<ConstructorParameters<typeof FakeModelClient>[0]['lead']>;
/** The lead's turn: its tools in one round, then its closing answer. */
const turnOf =
  (...tools: { name: string; input: Record<string, unknown> }[]): LeadReply =>
  ({ messages }) =>
    messages?.at(-1)?.role === 'tool_results' || !tools.length
      ? { final: { rationale: 'Scoped the doors.', outcome: 'replied', declined: false } }
      : { tools };

/** The case router's reading of a new enquiry asking `QUESTION`, with `over` in place of any part of it. */
const enquiry = (over: Record<string, unknown> = {}) => ({
  intent: 'new_enquiry',
  case_id: null,
  urgency: 'none',
  confidence: 0.9,
  entities: { job: 'fit internal doors', location: POSTCODE, when: null },
  questions: [QUESTION],
  ...over,
});

/**
 * A desk and its queue. The case router reads `QUESTION` in whatever the customer wrote, unless `read`
 * reads the message itself.
 */
function bench(
  lead: LeadReply,
  overrides: (real: LeadDeskDeps) => Partial<LeadDeskDeps> = () => ({}),
  read: (message: string) => Record<string, unknown> = () => enquiry(),
) {
  const client = new FakeModelClient({
    router: (call) =>
      call.system === COMMUNICATION_SYSTEM
        ? { communication: { kind: 'none', confidence: 1 } }
        : call.system === CASE_ROUTER_SYSTEM
          ? read(call.user.split('Message:').at(-1)!)
          : routerReading(),
    specialist: () => ({ error: 'not scripted' }),
    lead,
  });
  const providers = createFakeProviders(`rerun-turn-${randomUUID()}-`);
  const real = leadAgentFor(t.db, business, now);
  const deskDeps: DeskWorkerDeps = {
    providers,
    now,
    desk: { client, lead: { ...real, ...overrides(real) } },
    ...PRODUCTION_DESK_FLAGS,
  };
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
  const work = async () => (await workDeskQueue(t.db, business, deskDeps)).turns.map((turn) => turn.outcome);
  // The offer to refuse quote reminders under the first reply to each number (rulebook A14) is
  // reminder-offer.test.ts's to prove; what the customer heard here leaves it out.
  const sentTo = (phone: string) =>
    providers.messaging.sent.filter(
      (m) => (m.to === phone || m.to === `whatsapp:${phone}`) && m.body !== REMINDER_OPT_OUT_LINE,
    );
  return { worker, work, sentTo };
}

/** The draft, and the quote going as the turn's reply in its fixed words, with nothing of the lead's. */
function quoted() {
  const answers: Array<string | null> = [];
  const overrides = (real: LeadDeskDeps): Partial<LeadDeskDeps> => ({
    onReady: async () => ({ versionId: randomUUID(), openQuestions: [], awaitingAnswers: false }),
    ports: (file, leadCase) => ({
      ...real.ports(file, leadCase),
      coverage: async () => true,
      quoteWait: async () => null,
      deliverQuote: async ({ answer }) => {
        answers.push(answer);
        return {
          outcome: 'sent',
          sent: { turnId: randomUUID(), channel: 'whatsapp', body: QUOTE_WORDS, answered: true },
        };
      },
    }),
  });
  return { answers, overrides };
}

async function whatsApp(phone: string, body: string) {
  const arrived = await receiveMessage(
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
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  later(8_000);
  return arrived.conversationId;
}

async function webForm(phone: string, message: string, postcode: string | null) {
  const arrived = await receiveForm(
    t.db,
    business,
    { submissionId: randomUUID(), name: 'Test Lead', phone, message, postcode },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the form was ${arrived.outcome}`);
  return arrived.conversationId;
}

/** The conversation's case file, or with `jobId` the one of that job, as Ben's desk reads it. */
async function recordOf(conversationId: string, jobId?: string) {
  const [row] = await t.admin<{ id: string }>(
    `select id from case_files where business_id = $1 and conversation_id = $2${jobId ? ' and job_id = $3' : ''}`,
    [business.businessId, conversationId, ...(jobId ? [jobId] : [])],
  );
  const file = (await withBusiness(t.db, business, (s) => loadCaseFile(s, row!.id)))!.file;
  const desk = (await withBusiness(t.db, business, listOpenExceptions))
    .filter((open) => open.conversationId === conversationId)
    .map((open) => open.reason);
  const notes = file.facts.filter((f) => f.key === 'ben_notified:lead_flag').map((f) => f.value);
  const decided = await t.admin<{ action: string }>(
    `select payload->>'action' as action from events
      where business_id = $1 and type = 'agent.decided' and subject_id = $2
        and payload->>'agent' = 'lead' and run_id like 'released\\_%' order by seq`,
    [business.businessId, file.id],
  );
  return { file, desk, notes, rerunDecisions: decided.map((d) => d.action) };
}

/** The model fails the first run; the retry the rule queued then falls due. */
async function runAgainByRule(b: ReturnType<typeof bench>, modelIsBack: () => void) {
  expect(await b.work()).toMatchObject([{ outcome: 'handled', result: { decision: 'hold' } }]);
  modelIsBack();
  later(MODEL_RETRY_DELAYS_MS[0] + 1_000);
  await b.worker.runDue();
}

const failsUntil =
  (reachable: () => boolean, then: LeadReply): LeadReply =>
  (call) =>
    reachable() ? then(call) : GATEWAY_500;

it('quotes a web form the model failed and names its question on Ben’s desk, with no answer-ready message', async () => {
  const phone = '+447700900871';
  let reachable = false;
  const quote = quoted();
  const b = bench(
    failsUntil(() => reachable, turnOf(PRICEABLE, READY)),
    quote.overrides,
  );
  const conversationId = await webForm(phone, DOORS, POSTCODE);
  await runAgainByRule(b, () => void (reachable = true));

  const { file, desk, notes } = await recordOf(conversationId);
  expect(quote.answers).toEqual([null]);
  expect(file.stage).toBe('ready');
  expect(desk).toContain('lead_flag');
  expect(notes).toEqual([expect.stringContaining(`"${QUESTION}"`)]);
  // Nothing went beside the quote, whose delivery is the stand-in: no message said an answer was ready.
  expect(b.sentTo(phone).map((m) => m.body)).toEqual([]);
});

it('acknowledges and scopes a web form the model failed, quoting the whole enquiry back', async () => {
  const phone = '+447700900872';
  // Longer than the 200 characters a held item keeps of what was asked.
  const enquiry = `${DOORS} They are in the hall, the back bedroom and the bathroom, and the old ones have been taken off already. The hinges are still on the frames if that helps at all, and there is parking on the drive.`;
  let reachable = false;
  const b = bench(failsUntil(() => reachable, turnOf(scope(field('job_type', 'fit door')))));
  const conversationId = await webForm(phone, enquiry, null);
  await runAgainByRule(b, () => void (reachable = true));

  const acknowledgements = b.sentTo(phone).filter((m) => m.body !== HOLDING_LINE);
  expect(acknowledgements).toHaveLength(1);
  expect(acknowledgements[0]!.body).toContain('and there is parking on the drive.');
  const { file, rerunDecisions } = await recordOf(conversationId);
  expect(file.turns.filter((turn) => turn.direction === 'outbound')).toHaveLength(1);
  expect(file.facts).toEqual(
    expect.arrayContaining([expect.objectContaining({ key: 'job_type', value: 'fit door' })]),
  );
  // The second run's decisions are on the record beside the first's, which hold the turn's own keys.
  expect(rerunDecisions).toEqual(expect.arrayContaining(['update_brief', 'send_message']));
});

it('sends what a retry says even where the first run’s reply went before the model failed', async () => {
  const phone = '+447700900873';
  let reachable = false;
  const b = bench(
    (call) => {
      const opening = call.messages?.[0]?.role === 'user' ? call.messages[0].text : '';
      const send = (text: string) => ({ name: 'send_message', input: { text, template: null } });
      // The pass asking the quoter's question is the one the model fails.
      if (opening.includes("The quoter's questions reopened the gate"))
        return reachable ? turnOf(send(PREHUNG))(call) : GATEWAY_500;
      return turnOf(PRICEABLE, READY, send(PROMISE))(call);
    },
    () => ({
      onReady: async () => ({
        versionId: randomUUID(),
        openQuestions: [{ question: PREHUNG, impact: 'high', field: 'door_hanging' }],
        awaitingAnswers: false,
      }),
    }),
  );
  await whatsApp(phone, `${DOORS} I am in ${POSTCODE}.`);
  expect(await b.work()).toMatchObject([{ outcome: 'handled', result: { delivered: true } }]);
  expect(b.sentTo(phone).map((m) => m.body)).toEqual(['Lovely, thanks.']);

  reachable = true;
  later(MODEL_RETRY_DELAYS_MS[0] + 1_000);
  await b.worker.runDue();
  expect(b.sentTo(phone).map((m) => m.body)).toEqual(['Lovely, thanks.', PREHUNG]);
});

it('reads every message of a quick run again, so stress in an earlier one reaches Ben’s desk', async () => {
  const phone = '+447700900875';
  let reachable = false;
  const quote = quoted();
  const b = bench(
    failsUntil(() => reachable, turnOf(PRICEABLE, READY)),
    quote.overrides,
  );
  await whatsApp(phone, `I am panicking about these doors. ${DOORS}`);
  const conversationId = await whatsApp(phone, `I am in ${POSTCODE}.`);
  expect(await b.work()).toContainEqual(
    expect.objectContaining({ result: expect.objectContaining({ decision: 'hold' }) }),
  );
  reachable = true;
  later(MODEL_RETRY_DELAYS_MS[0] + 1_000);
  await b.worker.runDue();

  const { desk } = await recordOf(conversationId);
  expect(quote.answers).toEqual([null]);
  expect(desk).toContain('stress');
});

it.each([
  ['WhatsApp', '+447700900878', (phone: string) => whatsApp(phone, DOORS)],
  ['web form', '+447700900879', (phone: string) => webForm(phone, DOORS, null)],
])(
  'sends no second reply to a %s message the model failed once the next message is answered, and names its question on Ben’s desk',
  async (_channel, phone, writesIn) => {
    let reachable = false;
    // As a model would, each turn it answers asks the next thing it needs.
    const asks = [PREHUNG, 'Have you got the hinges and handles for them too?'];
    let answered = 0;
    const b = bench(
      failsUntil(
        () => reachable,
        (call) => {
          const closing = call.messages?.at(-1)?.role === 'tool_results';
          const text = asks[closing ? answered - 1 : answered++]!;
          return turnOf(scope(field('job_type', 'fit door')), {
            name: 'send_message',
            input: { text, template: null },
          })(call);
        },
      ),
      undefined,
      (message) => enquiry(message.includes(QUESTION) ? {} : { questions: [] }),
    );
    const conversationId = await writesIn(phone);
    expect(await b.work()).toMatchObject([{ outcome: 'handled', result: { decision: 'hold' } }]);

    // The model is back before the rule's run falls due, and the customer writes again.
    reachable = true;
    later(30_000);
    await whatsApp(phone, 'There are three of them, all the same size.');
    expect(await b.work()).toMatchObject([{ outcome: 'handled', result: { delivered: true } }]);
    later(MODEL_RETRY_DELAYS_MS[0]);
    await b.worker.runDue();

    const replies = b.sentTo(phone).filter((m) => m.body !== HOLDING_LINE);
    expect(replies.map((m) => m.body)).toEqual([PREHUNG]);
    const { file, desk, notes } = await recordOf(conversationId);
    expect(file.held).toEqual([]);
    expect(desk).toContain('lead_flag');
    expect(desk).not.toContain('communication_model_failure');
    expect(notes).toEqual([expect.stringContaining(`"${QUESTION}"`)]);
  },
);

it('names a question on Ben’s desk when the desk queue replays a pass that threw', async () => {
  let thrown = false;
  const quote = quoted();
  const b = bench(turnOf(PRICEABLE, READY), (real) => ({
    ...quote.overrides(real),
    enrich: async (file, leadCase) => {
      if (!thrown) {
        thrown = true;
        throw new Error('the connection was reset');
      }
      return real.enrich!(file, leadCase);
    },
  }));
  const conversationId = await whatsApp('+447700900874', `${DOORS} I am in ${POSTCODE}.`);
  expect(await b.work()).toEqual([{ outcome: 'failed', gaveUp: false }]);
  later(RETRY_BASE_MS);
  expect(await b.work()).toMatchObject([{ outcome: 'handled' }]);

  const { desk, notes } = await recordOf(conversationId);
  expect(quote.answers).toEqual([null]);
  expect(desk).toContain('lead_flag');
  expect(notes).toEqual([expect.stringContaining(`"${QUESTION}"`)]);
});

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const THE_DOORS = 'I have three internal pine doors to fit in the existing frames, and I have the doors.';
const THE_TAP = 'Separately, my kitchen tap is leaking.';

const latch = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** The lead's opening words: the case as the desk shows it, the customer's messages on it included. */
const openingOf = (call: Parameters<LeadReply>[0]) =>
  call.messages?.[0]?.role === 'user' ? call.messages[0].text : '';

/**
 * Two open cases on one conversation: the doors, then a week on the tap, whose case is the newer and
 * so the one a message lands on unless the case router places it. The router reads the doors' case
 * for any later message that is not about the tap, unless `unplaced` reads it as naming no case.
 */
function twoCases(lead: LeadReply, overrides: (real: LeadDeskDeps) => Partial<LeadDeskDeps>) {
  let doorsJob: string | null = null;
  let unplaced: (message: string) => boolean = () => false;
  const b = bench(lead, overrides, (message) =>
    message.includes('tap') || !doorsJob
      ? enquiry({ questions: [] })
      : unplaced(message)
        ? enquiry({ intent: 'unclear', questions: message.includes(QUESTION) ? [QUESTION] : [] })
        : enquiry({
            case_id: `case:${doorsJob}`,
            questions: message.includes(QUESTION) ? [QUESTION] : [],
          }),
  );
  return {
    ...b,
    unplacedWhen: (read: (message: string) => boolean) => void (unplaced = read),
    async open(phone: string) {
      const conversationId = await whatsApp(phone, THE_DOORS);
      expect(await b.work()).toMatchObject([{ outcome: 'handled' }]);
      const [doors] = await t.admin<{ job_id: string }>(
        `select job_id from case_files where business_id = $1 and conversation_id = $2`,
        [business.businessId, conversationId],
      );
      doorsJob = doors!.job_id;
      later(WEEK_MS);
      await whatsApp(phone, THE_TAP);
      expect(await b.work()).toMatchObject([{ outcome: 'handled' }]);
      return { conversationId, doorsJob };
    },
  };
}

it('names a question on Ben’s desk when its message waited behind another pass on the same case', async () => {
  const phone = '+447700900876';
  const entered = latch();
  const release = latch();
  const quote = quoted();
  const b = twoCases(async (call) => {
    const opening = openingOf(call);
    if (opening.includes('standard size') && !opening.includes(POSTCODE)) {
      entered.resolve();
      await release.promise;
    }
    return opening.includes(POSTCODE) ? turnOf(PRICEABLE, READY)(call) : turnOf()(call);
  }, quote.overrides);
  const { conversationId, doorsJob } = await b.open(phone);

  // A pass on the doors is still running when the question about them comes in.
  await whatsApp(phone, 'They are all standard size.');
  const running = b.work();
  await entered.promise;
  await whatsApp(phone, `I am in ${POSTCODE}. ${QUESTION}`);
  expect(await b.work()).toMatchObject([{ outcome: 'waiting' }]);
  release.resolve();
  expect(await running).toMatchObject([{ outcome: 'handled' }]);
  later(DESK_PASS_LEASE_MS);
  expect(await b.work()).toMatchObject([{ outcome: 'handled' }]);

  const { notes } = await recordOf(conversationId, doorsJob);
  expect(quote.answers).toEqual([null]);
  expect(notes).toEqual([expect.stringContaining(`"${QUESTION}"`)]);
});

it('names a question on Ben’s desk when its message was held until the customer named its job', async () => {
  const phone = '+447700900877';
  const quote = quoted();
  const b = twoCases(
    (call) => (openingOf(call).includes(POSTCODE) ? turnOf(PRICEABLE, READY)(call) : turnOf()(call)),
    quote.overrides,
  );
  const { conversationId, doorsJob } = await b.open(phone);

  // A week on neither case is the recent one, so a message that names no case is asked about.
  later(WEEK_MS);
  b.unplacedWhen((message) => message.includes(QUESTION));
  await whatsApp(phone, QUESTION);
  expect(await b.work()).toMatchObject([{ outcome: 'held_for_job' }]);
  expect(b.sentTo(phone).at(-1)?.body).toBe('Which job is this about?');
  await whatsApp(phone, `The doors. I am in ${POSTCODE}.`);
  expect(await b.work()).toMatchObject([{ outcome: 'handled' }]);

  const { notes } = await recordOf(conversationId, doorsJob);
  expect(quote.answers).toEqual([null]);
  expect(notes).toEqual([expect.stringContaining(`"${QUESTION}"`)]);
});
