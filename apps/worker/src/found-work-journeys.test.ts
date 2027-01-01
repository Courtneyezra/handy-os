/**
 * The signed journey `found-work-on-site`, played as written: work a handyman finds on a booked job,
 * from I'm here to the end balance, with the models scripted. The worker's own queue runs the pricing,
 * the chase and the balance; the commands are the orchestration functions the API's routes call (an
 * app cannot import another, so the routes themselves are proved in apps/api/src/v1-journeys.test.ts,
 * `handyman_extra`). Embedded Postgres, the fake gate and the fake payment provider; everyone invented.
 *
 * Intent: the captain's plan for HandyCam (HAO-2059, part 1): found work is proved end to end on main
 * before HandyCam changes it, including the decline, gas and no-price paths (HAO-277, HAO-278).
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { FakeModelClient, type DescribeCall, type QuoteAgentOutput } from '@handy-os/agents';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { APPROVED_TEMPLATE_SETTING, EXTRA_WORK_ASK_TEMPLATE, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  loadJourneys,
  playJourney,
  type Beat,
  type BeatObservation,
  type Journey,
  type JourneyDoor,
} from '@handy-os/evals';
import {
  completeJob,
  confirmCustomerCompletion,
  acceptExtraWork,
  assignLead,
  confirmJobFile,
  declineExtraWork,
  extraWorkForHandyman,
  foundWorkForOperator,
  memoryObjectStore,
  prepareJobFile,
  reportFoundWork,
  reportProgress,
  sendFoundWork,
} from '@handy-os/orchestration';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  invoiceBalance,
  liveAgreedPayOf,
  openCheckout,
  pricedLinesOfQuote,
  recordPaymentRequested,
  settleCheckout,
} from '@handy-os/money';
import { draftQuoteFromIntake, loadQuoteForJob, type QuoteVersionView } from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { confirmBooking, holdSlot, setStandingDay } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

const FIRST_MONDAY = Date.parse('2026-10-12T07:30:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Far enough apart that extra work given a later visit (up to 28 days on) never lands on another stage's Monday. */
const WEEK = 42 * DAY;
const BY = systemActor('found-work-journey');
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

/** What the scripted video reading says for each thing the journey has him film. */
const READINGS = {
  'curtain-rails': {
    video: 'Said: both these rails need refixing. Shown: two rails hanging loose.',
    photo: 'A curtain rail hanging from one bracket above a window.',
  },
  // The real model's reading of invented footage (apps/worker/src/found-work.test.ts, gas work).
  'gas-boiler': {
    video:
      "Said: \"So while I'm in the kitchen, the boiler here keeps cutting out, and there's a bit of a smell of gas round the pipe underneath it. They've asked if I can replace the gas valve while I'm here.\"\nShown: A kitchen wall with an open cabinet containing a wall-mounted boiler with visible pipework and valves.",
    photo: 'A wall-mounted boiler with pipework underneath.',
  },
  'nothing-priced': {
    video: 'Said: the back door needs planing. Shown: a door catching on its frame.',
    photo: 'A door catching on its frame.',
  },
} as const;

const CURTAIN_RAILS: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Refix two curtain rails',
      hours: 2,
      materials: [],
      confidence: 0.85,
      category: 'general_fixing',
      not_included: [],
      assumptions: ['The existing brackets can be reused'],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will refix both curtain rails.',
};

const pounds = (pence: number) => `£${(Math.abs(pence) / 100).toFixed(2)}`;

function foundWorkDoor(t: TestDatabase, business: SeededBusiness): JourneyDoor {
  const store = memoryObjectStore();
  const providers = createFakeProviders();
  const payments = createFakePaymentProvider();
  const documents = createFakeDocumentStore();
  const handyman = business.parties.contractor;
  const customer = business.parties.customer;
  const journeyClock = { ms: FIRST_MONDAY };
  const now = () => new Date(journeyClock.ms);
  const advanceTo = (ms: number) => {
    journeyClock.ms = ms;
    vi.setSystemTime(ms);
  };
  let showing: keyof typeof READINGS = 'curtain-rails';
  const asked: DescribeCall[] = [];
  const client = new FakeModelClient({
    specialist: () => {
      if (showing === 'nothing-priced') throw new Error('the model did not answer');
      return CURTAIN_RAILS;
    },
  });
  const worker = createWorker({
    db: t.db,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers },
      payments,
      invoicePdf: { documents, publicBaseUrl: 'https://api.handy.example.invalid' },
      completionEvidence: store,
      quoteAgent: { client, vroom: null, now },
      describeMedia: async (input: DescribeCall) => {
        asked.push(input);
        return {
          ok: true as const,
          description: input.kind === 'video' ? READINGS[showing].video : READINGS[showing].photo,
          confidence: 'high' as const,
          model: 'vision-test',
          usage: null,
          durationMs: 1,
        };
      },
      clock: now,
    }),
    clock: now,
  });
  const notices = () => ({
    providers,
    now,
    quoteLinkUrl: (token: string) => `https://handy.example.invalid/q/${token}`,
  });

  let stageOf: Journey['stages'][number] | null = null;
  let jobId = '';
  let extraWorkId = '';
  let sentAt = 0;
  let began = { lines: [] as string[], payPence: 0, invoicePence: 0, paidPence: 0 };
  let extraPence = 0;
  let lastSeen: BeatObservation['received'] = [];

  const standing = async (): Promise<QuoteVersionView> => {
    const quote = await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, jobId));
    return quote!.current!;
  };
  const lineShapes = (version: QuoteVersionView) =>
    version.lines.map((line) => `${line.lineKey}|${line.description}|${line.minutes}`).sort();
  const payNow = async () =>
    (await withBusiness(t.db, business, (scope) => liveAgreedPayOf(scope, jobId, handyman)))?.totalPence ?? 0;
  const invoice = async () => {
    const [row] = await t.admin<{ id: string }>(
      "select id from invoices where business_id = $1 and job_id = $2 and status <> 'void'",
      [business.businessId, jobId],
    );
    return withBusiness(t.db, business, (scope) => invoiceBalance(scope, row!.id));
  };

  /** A quoted job booked for this stage's Monday, its deposit paid, its handyman on his way. */
  async function newVisit(index: number): Promise<void> {
    const day = new Date(FIRST_MONDAY + index * WEEK).toISOString().slice(0, 10);
    // An hour apart: the seeded customer wrote at the start, so her WhatsApp window is open for every stage.
    advanceTo(FIRST_MONDAY + index * HOUR);
    jobId = randomUUID();
    await withBusiness(t.db, business, async (scope) => {
      const objectiveId = randomUUID();
      await scope.tx.insert(schema.objectives).values({
        id: objectiveId,
        businessId: scope.businessId,
        title: 'Kitchen tap',
        propertyId: business.propertyId,
        requestedByPartyId: customer,
      });
      await appendEvent(scope, {
        type: 'objective.created',
        actor: BY,
        subjectId: objectiveId,
        payload: {},
        idempotencyKey: `found-work-journey:objective:${objectiveId}`,
      });
      await scope.tx.insert(schema.jobs).values({
        id: jobId,
        businessId: scope.businessId,
        objectiveId,
        propertyId: business.propertyId,
        customerPartyId: customer,
        stage: 'scoping',
      });
      await appendEvent(scope, {
        type: 'job.created',
        actor: BY,
        subjectId: jobId,
        payload: { objectiveId, stage: 'scoping' },
        idempotencyKey: `found-work-journey:job:${jobId}`,
        jobId,
      });
    });
    // Assigned before the quote is drafted, so the draft is approved in his name.
    await withBusiness(t.db, business, (scope) =>
      assignLead(scope, { jobId, contractorPartyId: handyman, by: BY }, now()),
    );
    await draftQuoteFromIntake(
      t.db,
      business,
      {
        jobId,
        intakeLines: [
          { lineId: 'line_1', title: 'Fix the dripping kitchen tap', category: 'plumbing_minor' },
        ],
      },
      {
        llm: createFakeModel({ priceFor: () => 9_000 }),
        runner: createFakeRunner(async (call) => {
          await call('submit_build', {
            lines: [{ lineIndex: 0, time: { minutes: 60, confidence: 'high' } }],
          });
        }),
        retryDelayMs: 0,
      },
    );
    await withBusiness(t.db, business, async (scope) => {
      await setStandingDay(
        scope,
        { partyId: handyman, dayOfWeek: 1, startTime: '09:00', endTime: '18:00', isActive: true, by: BY },
        now(),
      );
      const view = (await loadQuoteForJob(scope, jobId))!.current!;
      const held = await holdSlot(
        scope,
        { jobId, contractorPartyId: handyman, day, slot: 'am', minutes: 60, by: BY },
        now(),
      );
      const { checkout } = await openCheckout(
        scope,
        {
          jobId,
          quoteVersionId: view.id,
          lines: pricedLinesOfQuote(view.lines),
          bookingId: held.bookingId,
          paymentOption: 'deposit_then_balance',
          expiresAt: held.holdExpiresAt,
          by: BY,
        },
        now(),
      );
      const providerReference = randomUUID();
      await recordPaymentRequested(
        scope,
        {
          checkoutId: checkout.id,
          provider: 'fake',
          providerReference,
          payUrl: `https://pay.example.invalid/${providerReference}`,
          by: BY,
        },
        now(),
      );
      await settleCheckout(scope, {
        provider: 'fake',
        providerReference,
        amountPence: checkout.amountPence,
        // Paid more than 14 days before the visit, so the handyman needs no early-start yes at the door.
        receivedAt: new Date(journeyClock.ms - 20 * DAY),
        by: BY,
      });
      await confirmBooking(scope, { bookingId: held.bookingId, by: BY }, now());
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: BY,
        subjectId: jobId,
        payload: { from: 'scoping', to: 'scheduled' },
        idempotencyKey: `found-work-journey:stage:${jobId}`,
        jobId,
      });
    });
    advanceTo(FIRST_MONDAY + index * HOUR + 30 * 60_000);
    await reportProgress(t.db, business, { jobId, byPartyId: handyman, step: 'on_my_way' }, notices());
    const invoiceNow = await invoice();
    began = {
      lines: lineShapes(await standing()),
      payPence: await payNow(),
      invoicePence: invoiceNow.totalGrossPence,
      paidPence: invoiceNow.paidPence,
    };
    extraWorkId = '';
    extraPence = 0;
    // The booking's own notices and the visit's are not the journey's: count from here.
    await runQueue(false);
    lastSeen = sentToCustomer().map(textOfAsk);
  }

  async function file(kind: 'extra_work_photo' | 'extra_work_video', contentType: string): Promise<string> {
    // The store holds any bytes under the declared type: nothing here decodes them.
    const bytes = Uint8Array.from([...PNG, ...Buffer.from(`${jobId}:${kind}`)]);
    const prepared = await prepareJobFile(
      t.db,
      business,
      {
        jobId,
        byPartyId: handyman,
        kind,
        taskId: null,
        contentType,
        byteLength: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      },
      store,
    );
    if ('durability' in prepared) throw new Error('the file was already stored');
    await store.receive(prepared.url.slice('/object-uploads/'.length), bytes, contentType);
    await confirmJobFile(
      t.db,
      business,
      { jobId, byPartyId: handyman, documentId: prepared.documentId },
      store,
    );
    return prepared.documentId;
  }

  async function photographTasks(): Promise<void> {
    const taskRows = await t.admin<{ id: string }>(
      "select id from tasks where business_id = $1 and job_id = $2 and status <> 'cancelled'",
      [business.businessId, jobId],
    );
    for (const task of taskRows)
      for (const phase of ['before', 'after'] as const) {
        const bytes = Uint8Array.from([...PNG, ...Buffer.from(`${task.id}:${phase}`)]);
        const prepared = await prepareJobFile(
          t.db,
          business,
          {
            jobId,
            byPartyId: handyman,
            kind: phase,
            taskId: task.id,
            contentType: 'image/png',
            byteLength: bytes.byteLength,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          },
          store,
        );
        if ('durability' in prepared) continue;
        await store.receive(prepared.url.slice('/object-uploads/'.length), bytes, 'image/png');
        await confirmJobFile(
          t.db,
          business,
          { jobId, byPartyId: handyman, documentId: prepared.documentId },
          store,
        );
      }
  }

  /** Every job the worker has due, on the door's clock. The no-price beat leaves one failing, as the model did. */
  const runQueue = async (allowDead: boolean) => {
    const ran = await worker.runDue();
    if (!allowDead) expect(ran.dead).toBe(0);
  };

  const sentToCustomer = () =>
    providers.messaging.sent.filter((message) => message.to === business.customerPhone);

  /** The ask as the customer has it: a template's link variable is the quote link's token. */
  const textOfAsk = (message: (typeof providers.messaging.sent)[number]): string => {
    if ('template' in message && message.template) {
      const template = message.template as { id: string; variables: Record<string, string> };
      return `${template.id} ${notices().quoteLinkUrl(template.variables['3']!)}`;
    }
    return String((message as { body?: string }).body ?? '');
  };

  async function look(): Promise<BeatObservation> {
    const observed: BeatObservation = {
      received: [],
      channel: null,
      template: null,
      elapsedMs: 0,
      quote: 'none',
      booked: true,
      forBen: false,
      notices: [],
      quoteLines: [],
      quoteAmounts: [],
      hasQuoteLink: false,
      recordedOnJob: false,
    };
    const sent = sentToCustomer().slice(lastSeen.length);
    lastSeen = [...lastSeen, ...sent.map(textOfAsk)];
    observed.received = sent.map(textOfAsk);
    if (sent.length) {
      const last = sent.at(-1)! as unknown as {
        channel: 'whatsapp' | 'sms' | 'email';
        template?: { id: string };
      };
      observed.channel = last.channel;
      observed.template = last.template ? EXTRA_WORK_ASK_TEMPLATE : null;
    }
    if (!jobId) return observed;
    const reading = await withBusiness(t.db, business, (scope) =>
      extraWorkForHandyman(scope, jobId, handyman),
    );
    const [row] = await t.admin<{ status: string }>(
      'select status from extra_work where business_id = $1 and job_id = $2 order by created_at desc limit 1',
      [business.businessId, jobId],
    );
    observed.foundWork = reading
      ? reading.status
      : row?.status === 'accepted' || row?.status === 'declined'
        ? row.status
        : 'none';
    // The words the handyman's screen draws from his reading (apps/web FoundWork.tsx): never the customer's price.
    const shown: string[] = [];
    if (reading) {
      if (reading.description) shown.push(reading.description);
      if (reading.priced) {
        shown.push(`Handy read it as: ${reading.priced.title}`);
        shown.push(`Time on site: ${reading.priced.minutesChange} minutes more`);
        shown.push(
          `Your pay: ${reading.priced.payChangePence >= 0 ? '+' : '-'}${pounds(reading.priced.payChangePence)}`,
        );
      }
      if (reading.withBen) shown.push('Ben is looking at this');
      if (reading.gas) shown.push('This needs a Gas Safe registered engineer');
      if (reading.asbestos) shown.push('Do not disturb it: this may be asbestos');
    }
    observed.handymanShown = shown.join('\n');
    const [card] = await t.admin<{ reason: string; context: { extraWorkId: string } }>(
      "select reason, context from exceptions where business_id = $1 and job_id = $2 and kind = 'found_work' and resolved_at is null",
      [business.businessId, jobId],
    );
    if (card) {
      const work = await withBusiness(t.db, business, (scope) =>
        foundWorkForOperator(scope, card.context.extraWorkId),
      );
      observed.benCardShown = [
        `found_work card, reason ${card.reason}`,
        work?.description ?? '',
        work?.videoWords ?? '',
        work?.estimate.length
          ? `Handy's price: ${work.estimate.map((line) => `${line.title} ${pounds(line.pricePence)}`).join(', ')}`
          : 'Handy has no price',
      ].join('\n');
    } else observed.benCardShown = null;
    const openCards = await t.admin<{ kind: string }>(
      'select kind from exceptions where business_id = $1 and job_id = $2 and resolved_at is null',
      [business.businessId, jobId],
    );
    observed.openCards = openCards.length
      ? [...new Set(openCards.map((c) => c.kind))].sort().join(',')
      : 'none';
    const kept = lineShapes(await standing());
    observed.agreedWorkStands = began.lines.every((line) => kept.includes(line));
    observed.agreedPayRevised = (await payNow()) > began.payPence;
    const invoiceNow = await invoice();
    observed.invoiceGrew = invoiceNow.totalGrossPence > began.invoicePence;
    if (extraPence) {
      // The balance asked is what the invoice comes to less what was paid: the agreed work and the extra.
      observed.balanceIncludesExtra =
        invoiceNow.outstandingPence === invoiceNow.totalGrossPence - began.paidPence &&
        invoiceNow.totalGrossPence >= began.invoicePence + extraPence;
      observed.balance = invoiceNow.outstandingPence > 0 ? 'due' : 'paid';
    }
    return observed;
  }

  return {
    async prepare(journey) {
      expect(journey.fixture).toBe('found-work');
      // His WhatsApp window is open: the notices he is sent are free words, as no template is approved for them.
      await receiveMessage(
        t.db,
        business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${business.contractorPhone}`,
          to: `whatsapp:${business.businessPhone}`,
          body: 'Ready for job updates.',
          providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
        },
        { now },
      );
      await withBusiness(t.db, business, (scope) =>
        writeSetting(scope, {
          key: APPROVED_TEMPLATE_SETTING,
          value: { [EXTRA_WORK_ASK_TEMPLATE]: { approved: true, id: `HX${'9'.repeat(32)}` } },
          by: BY,
          at: now(),
        }),
      );
      await withBusiness(t.db, business, (scope) =>
        writeSetting(scope, { key: 'call.ben_e164', value: '+447700900871', by: BY, at: now() }),
      );
    },
    async play(beat: Beat, journey: Journey): Promise<BeatObservation> {
      const stage = journey.stages.find((s) => s.beats.includes(beat))!;
      if (stage !== stageOf) {
        stageOf = stage;
        await newVisit(journey.stages.indexOf(stage));
      }
      switch (beat.do) {
        case 'handyman_here':
          await reportProgress(t.db, business, { jobId, byPartyId: handyman, step: 'arrived' }, notices());
          break;
        case 'handyman_finds': {
          showing = beat.show;
          const videoId = await file('extra_work_video', 'video/mp4');
          const photoId = await file('extra_work_photo', 'image/png');
          extraWorkId = (
            await reportFoundWork(
              t.db,
              business,
              { jobId, byPartyId: handyman, videoId, description: beat.words, photoIds: [photoId] },
              now(),
            )
          ).extraWorkId;
          break;
        }
        case 'run':
          await runQueue(showing === 'nothing-priced');
          break;
        case 'clock':
          advanceTo(
            journeyClock.ms +
              ((beat.days ?? 0) * 1440 + (beat.hours ?? 0) * 60 + (beat.minutes ?? 0)) * 60_000,
          );
          break;
        case 'handyman_sends_find': {
          await sendFoundWork(t.db, business, { jobId, byPartyId: handyman, extraWorkId }, notices());
          sentAt = journeyClock.ms;
          const [offered] = await t.admin<{ total: number }>(
            `select o.total_pence - s.total_pence as total
               from extra_work e join quote_versions o on o.id = e.quote_version_id
               join quote_versions s on s.id = o.supersedes_version_id where e.id = $1`,
            [extraWorkId],
          );
          extraPence = offered?.total ?? 0;
          break;
        }
        case 'customer_answers_find': {
          // The quote link the ask carried is the customer's way in: its token is on their job's quote.
          const [link] = await t.admin<{ token: string }>(
            'select l.token from quote_links l join quotes q on q.id = l.quote_id where q.business_id = $1 and q.job_id = $2',
            [business.businessId, jobId],
          );
          expect(link?.token, 'the customer has no quote link').toBeTruthy();
          expect(sentAt).toBeGreaterThan(0);
          const answer = beat.answer === 'accept' ? acceptExtraWork : declineExtraWork;
          await answer(t.db, business, { jobId, byPartyId: customer, extraWorkId }, notices());
          if (beat.answer === 'decline') extraPence = 0;
          break;
        }
        case 'handyman_finishes': {
          await photographTasks();
          await completeJob(
            t.db,
            business,
            {
              jobId,
              byPartyId: handyman,
              verdict: 'happy',
              reason: null,
              signature: null,
              nothingToReport: true,
              snags: null,
              extras: null,
              accessNotes: null,
            },
            store,
            notices(),
          );
          await confirmCustomerCompletion(
            t.db,
            business,
            { jobId, byPartyId: customer, verdict: 'happy' },
            store,
            now(),
          );
          await runQueue(false);
          break;
        }
        default:
          throw new Error(`the found-work door does not play ${beat.do}`);
      }
      return look();
    },
  };
}

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FIRST_MONDAY);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(async () => {
  try {
    await t?.close();
  } finally {
    vi.useRealTimers();
  }
});

it('plays found-work-on-site as signed: found, priced, sent, answered, paid for, and the three ways it stops', async () => {
  const { journeys, problems } = loadJourneys();
  expect(problems).toEqual([]);
  const journey = journeys.find((j) => j.id === 'found-work-on-site');
  expect(journey).toBeDefined();
  const report = await playJourney(foundWorkDoor(t, business), journey!);
  expect(report.failures).toEqual([]);
}, 240_000);
