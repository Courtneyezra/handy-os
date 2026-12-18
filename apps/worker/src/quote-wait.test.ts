/**
 * The quote wait: what a customer is told while a handyman prices their job, the one update when
 * the price is slow, and Ben's card when it is slower still (packages/orchestration/src/quote-wait.ts).
 *
 * Played as the production worker plays it: the wait message goes through the one gate as the
 * desk's reply, its clocks go on the queue, and the queue runs what has come due. The embedded test
 * Postgres with its two seeded businesses and the fake providers: no key is read and nothing is
 * spent. Everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  conversationOf,
  deliveryReported,
  ProviderSendError,
  reconcilePendingSends,
  receiveMessage,
  sendMessage,
  setApprovedTemplates,
  setConversationControl,
  type Providers,
} from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  agentActor,
  exceptionKey,
  partyActor,
  PROPOSED_TEMPLATES,
  QUOTE_DAY_OPEN_WORDS,
  QUOTE_WAIT_CLOSED_LINE,
  QUOTE_WAIT_LINE,
  QUOTE_NO_DAY_NOTICE_WORDS,
  QUOTE_NO_HANDYMAN_NOTICE_WORDS,
  QUOTE_WAIT_NO_HANDYMAN_LINE,
  QUOTE_WAIT_REVIEW_LINE,
  QUOTE_WAIT_UPDATE_LINE,
  QUOTE_WAIT_UPDATE_TEMPLATE,
  queueMaxAttempts,
  systemActor,
} from '@handy-os/contracts';
import {
  appendEvent,
  enqueueJob,
  schema,
  withBusiness,
  type Database,
  type BusinessScope,
} from '@handy-os/db';
import {
  realPostgres,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  listOpenExceptions,
  openEnquiryJob,
  openException,
  raiseUnassigned,
  transitionJobStage,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { createFakePaymentProvider } from '@handy-os/money';
import {
  quoteWaitFor,
  sendQuoteWaitUpdate,
  raiseQuoteWaitAlert,
  sendAvailabilityNotice,
  QuoteWaitSettingError,
  readQuoteWaitSettings,
  setQuoteWaitSetting,
  startQuoteWait,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman } from '@handy-os/orchestration/testing';
import { approveOrEditQuote, deliverApprovedQuote, draftQuote, loadQuoteVersion } from '@handy-os/quoting';
import { createFakeModel, draftEstimateUnsent, holdAsBefore } from '@handy-os/quoting/testing';
import { setStandingDay } from '@handy-os/scheduling';
import { queueHandlers } from './handlers';
import { createWorker } from './queue';

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
beforeAll(async () => {
  t = await realPostgres();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  // Ben has vetted a door fitter, so a draft for the sticking door has someone to go to.
  const fitter = await addTestHandyman(t.db, business, { skills: ['door_fitting'], now: MORNING });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(scope, { partyId: fitter, approved: true, insuredUntil: '2027-11-01', by }, MORNING),
  );
}, 180_000);
afterAll(() => t.close());

const by = systemActor('test');
const MINUTE = 60_000;
/** A Wednesday in November: UK time is UTC, and 10:00 is well inside the offer clock (08:00 to 20:00). */
const MORNING = new Date('2026-11-04T10:00:00Z');
let clock = MORNING.getTime();
const now = () => new Date(clock);
const pass = (ms: number) => void (clock += ms);
let serial = 400;
const mobile = () => `+447700900${serial++}`;
const within = <T>(fn: (scope: BusinessScope) => Promise<T>) => withBusiness(t.db, business, fn);

/** The queue runs whatever has come due on the clock. */
async function queuePass() {
  return createWorker({
    db: t.db,
    clock: now,
    handlers: queueHandlers({
      db: t.db,
      providers,
      comms: { providers, now },
      payments: createFakePaymentProvider(),
    }),
  }).runDue();
}

const sentTo = (to: string) => providers.messaging.sent.filter((m) => m.to === to).map((m) => m.body);

async function writesIn(from: string, body: string, channel: 'whatsapp' | 'sms' = 'whatsapp') {
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel,
      from: channel === 'sms' ? from : `whatsapp:${from}`,
      to: channel === 'sms' ? business.businessPhone : `whatsapp:${business.businessPhone}`,
      body,
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now },
  );
  if (arrived.outcome !== 'recorded') throw new Error(`the message was ${arrived.outcome}`);
  return arrived;
}

/**
 * A customer whose job is scoped and priced, Handy's price approved and its link not gone, so the
 * customer is still waiting for it. `assigned` gives the job a lead. `minutes` is the time the
 * job's one line is estimated at.
 */
/**
 * `unsent` leaves the draft before AI approval; `heldFromBefore` also holds it for a check, as from
 * when big prices waited for one. `category` is the trade the job needs.
 */
async function scoped(
  options: {
    assigned?: boolean;
    minutes?: number;
    unsent?: boolean;
    heldFromBefore?: boolean;
    category?: 'door_fitting' | 'electrical_minor';
    texts?: boolean;
  } = {},
) {
  const minutes = options.minutes ?? 60;
  const phone = mobile();
  const arrived = await writesIn(
    phone,
    'The back door sticks, can you ease it? NG7 4DU',
    options.texts ? 'sms' : 'whatsapp',
  );
  const jobId = await within(async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: arrived.partyId, by });
    const { file } = openConversation(
      { personId: arrived.partyId, text: 'The back door sticks' },
      { newId: () => randomUUID() },
    );
    await createCaseFile(scope, {
      file,
      conversationId: arrived.conversationId,
      jobId,
      partyId: arrived.partyId,
      by,
    });
    if (options.assigned) {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: by,
        subjectId: id,
        payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
        idempotencyKey: `assigned:${id}`,
        jobId,
      });
    }
    return jobId;
  });
  const quote = await (options.unsent || options.heldFromBefore ? draftEstimateUnsent : draftQuote)(
    t.db,
    business,
    {
      jobId,
      estimate: {
        status: 'complete',
        confidence: 'high',
        model: 'fixture',
        lines: [
          {
            lineId: 'line_1',
            title: 'Ease the sticking back door',
            category: options.category ?? 'door_fitting',
            minutesLow: minutes,
            minutesHigh: minutes,
            minutesPoint: minutes,
            materials: [],
            flags: [],
            confidence: 'high',
            reasoning: 'A door to ease',
            timeSource: 'model',
            unresolved: null,
            procedure: [],
            assumptions: [],
            notIncluded: [],
            modelMinutes: minutes,
            addedFromThread: false,
          },
        ],
        job: { setupMinutes: 0, cleanupMinutes: 0, accessNotes: [] },
      },
    },
    { llm: createFakeModel() },
  );
  if (options.heldFromBefore) await holdAsBefore(t.db, business, quote.versionId);
  // The send queued at approval is taken off: it is dated by the real clock, and a queued send is a
  // next step that holds Ben's card back.
  await t.admin(
    "update queue.jobs set status = 'done' where type = 'quote.send_link' and payload->>'jobId' = $1",
    [jobId],
  );
  return { ...quote, jobId, phone, partyId: arrived.partyId, turnId: arrived.turnId };
}

type Scoped = Awaited<ReturnType<typeof scoped>>;

/** The desk's reply carrying the wait line goes through the gate, and its clocks start from it. */
async function told(job: Scoped, line = QUOTE_WAIT_LINE) {
  const sent = await sendMessage(
    t.db,
    business,
    {
      sender: 'agent.desk',
      approver: agentActor('desk'),
      runId: `run-${randomUUID()}`,
      preparedThrough: job.turnId,
      toPartyId: job.partyId,
      channel: 'whatsapp',
      body: `Lovely, thanks.\n\n${line}`,
      jobId: job.jobId,
      idempotencyKey: `${job.turnId}:lead`,
    },
    { providers, now },
  );
  if (sent.outcome !== 'sent') throw new Error(`the wait message was ${sent.outcome}`);
  await within((scope) =>
    startQuoteWait(
      scope,
      { jobId: job.jobId, versionId: job.versionId, turnId: sent.turnId, sentAt: now() },
      now(),
    ),
  );
  return sent.turnId;
}

const waitCard = (jobId: string) => within((scope) => openException(scope, exceptionKey.quoteWait(jobId)));

// The approved plan for quotes to send themselves (December 2026): when no handyman fits, the desk
// tells the customer, once.
describe('the notice that no handyman fits yet', () => {
  const tell = (job: Scoped, about: 'no_handyman' | 'no_day' | 'day_open') =>
    sendAvailabilityNotice(
      t.db,
      business,
      { jobId: job.jobId, versionId: job.versionId, about },
      { providers, now, publicSiteOrigin: 'https://quotes.invalid' },
    );
  /** Tomorrow at 10:00 UTC: after the draft, which the database dates by its own clock. */
  const tomorrowMorning = () => new Date(Date.now() + 24 * 60 * MINUTE).setUTCHours(10, 0, 0, 0);
  const noticed = async (saidBefore: string) => {
    clock = tomorrowMorning();
    const job = await scoped({ unsent: true, category: 'electrical_minor' });
    await told(job, saidBefore);
    const result = await tell(job, 'no_handyman');
    return {
      result,
      said: sentTo(job.phone).filter(
        (body) => body.includes(QUOTE_WAIT_NO_HANDYMAN_LINE) || body === QUOTE_NO_HANDYMAN_NOTICE_WORDS,
      ).length,
    };
  };

  it('is not repeated where a desk reply already carried the line', async () => {
    const { result, said } = await noticed(QUOTE_WAIT_NO_HANDYMAN_LINE);
    expect(result).toEqual({ outcome: 'skipped', reason: 'already_told' });
    expect(said).toBe(1);
  });

  it('is sent where the desk replies so far did not carry it', async () => {
    const { result, said } = await noticed('We have your photos.');
    expect(result.outcome).toBe('sent');
    expect(said).toBe(1);
  });

  // The approved plan for quotes to send themselves (December 2026): "the desk tells the customer".
  it('goes by text once their WhatsApp window has shut', async () => {
    clock = tomorrowMorning();
    const job = await scoped({ unsent: true, category: 'electrical_minor' });
    pass(48 * 60 * MINUTE);
    expect(await tell(job, 'no_handyman')).toEqual({ outcome: 'sent' });
    expect(providers.messaging.sent.filter((m) => m.to === job.phone)).toMatchObject([
      { channel: 'sms', body: QUOTE_NO_HANDYMAN_NOTICE_WORDS },
    ]);
    expect(await tell(job, 'no_handyman')).toMatchObject({ reason: 'already_told' });
  });

  // The same plan: the customer who texts is told by text, where WhatsApp free text never reached them.
  it('goes by text to a customer who texts', async () => {
    clock = tomorrowMorning();
    const job = await scoped({ unsent: true, category: 'electrical_minor', texts: true });
    expect(await tell(job, 'no_handyman')).toEqual({ outcome: 'sent' });
    expect(providers.messaging.sent.filter((m) => m.to === job.phone)).toMatchObject([
      { channel: 'sms', body: QUOTE_NO_HANDYMAN_NOTICE_WORDS },
    ]);
  });

  const workingWeek = (isActive: boolean) =>
    within(async (scope) => {
      // Each change to a week is its own event, keyed by when it was made.
      pass(MINUTE);
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          {
            partyId: business.parties.contractor,
            dayOfWeek,
            startTime: '09:00',
            endTime: '18:00',
            isActive,
            by,
          },
          now(),
        );
    });
  // The same plan: no day free is told too, and once a day opens the message carries their link.
  it('says there is no day while their handyman has none, then sends the link once one opens', async () => {
    clock = tomorrowMorning();
    const job = await scoped({ assigned: true });
    expect(
      await deliverApprovedQuote(t.db, business, {
        ...job,
        providers,
        publicSiteOrigin: 'https://quotes.invalid',
        now: now(),
      }),
    ).toBe(true);
    expect(await tell(job, 'day_open')).toEqual({ outcome: 'skipped', reason: 'not_waiting' });
    expect(await tell(job, 'no_day')).toEqual({ outcome: 'sent' });
    await workingWeek(true);
    try {
      expect(await tell(job, 'no_day')).toEqual({ outcome: 'skipped', reason: 'not_waiting' });
      expect(await tell(job, 'day_open')).toEqual({ outcome: 'sent' });
      expect(await tell(job, 'day_open')).toEqual({ outcome: 'sent' });
    } finally {
      await workingWeek(false);
    }
    const [opened] = QUOTE_DAY_OPEN_WORDS.split('{{1}}');
    const said = sentTo(job.phone);
    expect(said.filter((body) => body === QUOTE_NO_DAY_NOTICE_WORDS)).toHaveLength(1);
    expect(said.filter((body) => body.startsWith(opened!))).toEqual([
      expect.stringMatching(/https:\/\/quotes\.invalid\/\S+$/),
    ]);
  });

  // The same plan: the day-opened message the worker sends carries their link, from the web address the
  // worker runs with where none is stored; with neither, the job fails instead of finishing unsent.
  it('sends the day-opened link from the worker, and fails the job where no address is known', async () => {
    // An hour on from the test above: a week changed at the same minute is the same event.
    clock = tomorrowMorning() + 60 * MINUTE;
    const job = await scoped({ assigned: true });
    await deliverApprovedQuote(t.db, business, {
      ...job,
      providers,
      publicSiteOrigin: 'https://quotes.invalid',
      now: now(),
    });
    const work = {
      businessId: business.businessId,
      payload: { jobId: job.jobId, versionId: job.versionId, about: 'day_open' },
      attempt: 1,
    };
    const tellFrom = (webBaseUrl?: string) =>
      queueHandlers({
        db: t.db,
        providers,
        comms: { providers, now },
        payments: createFakePaymentProvider(),
        ...(webBaseUrl ? { webBaseUrl } : {}),
      })['quote.tell_availability']!(work as never, now());
    await workingWeek(true);
    try {
      await expect(tellFrom()).rejects.toThrow(/has not gone \(no_site\)/);
      expect(await tellFrom('https://worker.invalid')).toEqual({ outcome: 'sent' });
    } finally {
      await workingWeek(false);
    }
    expect(sentTo(job.phone).at(-1)).toMatch(/https:\/\/worker\.invalid\/\S+$/);
  });

  /**
   * A no-handyman notice, queued as the unsent-quote sweep queues it, run on each try the queue's own
   * backoff brings round while Twilio is suspended for `minutes` from the first: Twilio refuses every
   * send from an account at zero balance with 20005 until it is topped up.
   */
  async function toldThroughSuspension(startsAt: number, minutes: number) {
    clock = startsAt;
    const job = await scoped({ unsent: true, category: 'electrical_minor' });
    const toppedUpAt = clock + minutes * MINUTE;
    const suspended =
      <M>(send: (message: M) => Promise<{ id: string }>) =>
      async (message: M) => {
        if (clock < toppedUpAt) throw new ProviderSendError('Account not active', 20005, 401);
        return send(message);
      };
    const twilio: Providers = {
      ...providers,
      messaging: {
        ...providers.messaging,
        sendWhatsApp: suspended(providers.messaging.sendWhatsApp),
        sendSms: suspended(providers.messaging.sendSms),
      },
    };
    const worker = createWorker({
      db: t.db,
      clock: now,
      handlers: queueHandlers({
        db: t.db,
        providers: twilio,
        comms: { providers: twilio, now },
        payments: createFakePaymentProvider(),
      }),
    });
    const dedupeKey = `quote.tell_availability:no_handyman:${job.versionId}`;
    await within((scope) =>
      enqueueJob(
        scope,
        {
          type: 'quote.tell_availability',
          payload: { jobId: job.jobId, versionId: job.versionId, about: 'no_handyman' },
          dedupeKey,
          runAt: now(),
        },
        now(),
      ),
    );
    const queued = async () =>
      (
        await t.admin<{ status: string; run_at: Date; last_error: string | null }>(
          'select status, run_at, last_error from queue.jobs where dedupe_key = $1',
          [dedupeKey],
        )
      )[0]!;
    for (let tries = 0; tries < queueMaxAttempts('quote.tell_availability'); tries++) {
      const row = await queued();
      if (row.status !== 'pending') break;
      clock = Math.max(clock, row.run_at.getTime());
      await worker.runDue();
    }
    const { status, last_error } = await queued();
    return { status, lastError: last_error, sent: sentTo(job.phone) };
  }

  // Intent (a reported defect: a notice whose first tries fell while Twilio was suspended was never
  // sent once it was topped up, and its job died): the queue's later tries still send it. On
  // 8 Dec 2026 Twilio was topped up about 26 minutes after the notice's first try.
  it('goes once a suspended account is topped up, on a later try of its queued job', async () => {
    expect(await toldThroughSuspension(tomorrowMorning() + 2 * 60 * MINUTE, 26)).toEqual({
      status: 'done',
      lastError: null,
      sent: [QUOTE_NO_HANDYMAN_NOTICE_WORDS],
    });
  });

  // Intent (docs/error-sweep.md: the same error keeps one tag, and a fix never makes an error quieter):
  // a suspension that outlasts every try still kills the job, saying every key is spent.
  it('dies saying every key is spent when the suspension outlasts every try', async () => {
    expect(await toldThroughSuspension(tomorrowMorning() + 4 * 60 * MINUTE, 3 * 60)).toEqual({
      status: 'dead',
      lastError: 'Error: the availability notice has not gone (exhausted)',
      sent: [],
    });
  });
});

describe('the wait line, decided in code', () => {
  it('promises the price within the hour while its link has not gone, in working hours', async () => {
    const job = await scoped({ assigned: true });
    expect((await within((scope) => loadQuoteVersion(scope, job.versionId)))?.status).toBe('approved');
    const wait = await within((scope) =>
      quoteWaitFor(scope, { jobId: job.jobId, versionId: job.versionId, covered: true }, MORNING),
    );
    expect(wait).toEqual({ promise: 'within_the_hour', line: QUOTE_WAIT_LINE });
    expect(QUOTE_WAIT_LINE).toBe("We'll have your price over within the hour.");
  });

  it('promises it within the hour for a job that already has its handyman', async () => {
    const job = await scoped({ assigned: true });
    const wait = await within((scope) =>
      quoteWaitFor(scope, { jobId: job.jobId, versionId: job.versionId, covered: true }, MORNING),
    );
    expect(wait?.promise).toBe('within_the_hour');
  });

  it.each([
    ['in the evening, after close', '2026-11-04T21:00:00Z', 'when_open'],
    ['in the night', '2026-11-05T03:30:00Z', 'when_open'],
    ['before opening', '2026-11-05T07:45:00Z', 'when_open'],
    ['when the hour would run past close', '2026-11-04T19:01:00Z', 'when_open'],
    ['when the hour ends at close', '2026-11-04T19:00:00Z', 'within_the_hour'],
    ['at opening', '2026-11-05T08:00:00Z', 'within_the_hour'],
  ] as const)('never promises the hour outside working hours: %s', async (_when, at, promise) => {
    const job = await scoped({ assigned: true });
    const wait = await within((scope) =>
      quoteWaitFor(scope, { jobId: job.jobId, versionId: job.versionId, covered: true }, new Date(at)),
    );
    expect(wait).toEqual({
      promise,
      line: promise === 'when_open' ? QUOTE_WAIT_CLOSED_LINE : QUOTE_WAIT_LINE,
    });
    expect(QUOTE_WAIT_CLOSED_LINE).not.toMatch(/within the hour/i);
  });

  it('promises no time when nobody can be offered the job', async () => {
    const job = await scoped();
    const uncovered = await within((scope) =>
      quoteWaitFor(scope, { jobId: job.jobId, versionId: job.versionId, covered: false }, MORNING),
    );
    expect(uncovered).toEqual({ promise: 'no_handyman', line: QUOTE_WAIT_NO_HANDYMAN_LINE });
    expect(QUOTE_WAIT_NO_HANDYMAN_LINE).not.toMatch(/within the hour/i);
  });

  it('says only that we will have a look while Ben checks the price, at any hour (ruling 273)', async () => {
    clock = MORNING.getTime();
    // More than a day on site, held from before AI approval sent such prices itself.
    const job = await scoped({ minutes: 600, heldFromBefore: true });
    for (const at of [MORNING, new Date('2026-11-04T21:00:00Z')])
      for (const covered of [true, false])
        expect(
          await within((scope) =>
            quoteWaitFor(scope, { jobId: job.jobId, versionId: job.versionId, covered }, at),
          ),
        ).toEqual({ promise: 'review', line: QUOTE_WAIT_REVIEW_LINE });
    // The line says what is checked, and keeps ruling 273's no-promise rule: no time, no figure.
    expect(QUOTE_WAIT_REVIEW_LINE).toMatch(/checking the job details and the price/);
    expect(QUOTE_WAIT_REVIEW_LINE).not.toMatch(/shortly|soon|minutes|hour|£|\d/i);

    // Even where a wait that promised a time went first, nothing more is promised while it is held.
    await told(job);
    pass(90 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).toEqual([`Lovely, thanks.\n\n${QUOTE_WAIT_LINE}`]);
    expect(await waitCard(job.jobId)).toBeNull();
  });

  it('reads each line and each timing from its setting, over the default', async () => {
    expect(await within(readQuoteWaitSettings)).toMatchObject({
      promiseMinutes: 60,
      updateMinutes: 45,
      alertMinutes: 90,
      line: QUOTE_WAIT_LINE,
      updateLine: QUOTE_WAIT_UPDATE_LINE,
    });
    const ben = partyActor(business.parties.operator);
    await expect(
      within((scope) => setQuoteWaitSetting(scope, 'quote_wait.update_minutes', 90, ben)),
    ).rejects.toBeInstanceOf(QuoteWaitSettingError);
    await expect(
      within((scope) => setQuoteWaitSetting(scope, 'quote_wait.line', 'Two\nlines', ben)),
    ).rejects.toBeInstanceOf(QuoteWaitSettingError);
    await expect(
      within((scope) => setQuoteWaitSetting(scope, 'matching.offer_timeout_minutes', 10, ben)),
    ).rejects.toBeInstanceOf(QuoteWaitSettingError);
    try {
      await within(async (scope) => {
        await setQuoteWaitSetting(scope, 'quote_wait.promise_minutes', 120, ben);
        await setQuoteWaitSetting(scope, 'quote_wait.line', "We'll have your price over in two hours.", ben);
      });
      const job = await scoped({ assigned: true });
      const at = (iso: string) =>
        within((scope) =>
          quoteWaitFor(scope, { jobId: job.jobId, versionId: job.versionId, covered: true }, new Date(iso)),
        );
      expect(await at('2026-11-04T18:00:00Z')).toEqual({
        promise: 'within_the_hour',
        line: "We'll have your price over in two hours.",
      });
      expect((await at('2026-11-04T18:30:00Z'))?.promise).toBe('when_open');
    } finally {
      await within(async (scope) => {
        await setQuoteWaitSetting(scope, 'quote_wait.promise_minutes', 60, ben);
        await setQuoteWaitSetting(scope, 'quote_wait.line', QUOTE_WAIT_LINE, ben);
      });
    }
  });
});

describe('the one update, 45 minutes after the wait message', () => {
  it('goes once when no quote has been sent, and never again', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    await told(job);
    expect(sentTo(job.phone)).toEqual([`Lovely, thanks.\n\n${QUOTE_WAIT_LINE}`]);

    pass(44 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).toHaveLength(1);

    pass(MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).toEqual([`Lovely, thanks.\n\n${QUOTE_WAIT_LINE}`, QUOTE_WAIT_UPDATE_LINE]);
    expect(QUOTE_WAIT_UPDATE_LINE).toBe("We're still working on your price. It's nearly there.");

    pass(6 * 60 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone).filter((body) => body === QUOTE_WAIT_UPDATE_LINE)).toHaveLength(1);
  });

  it('is put on the clock once for a wait message, however often the turn is retried', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    const turnId = await told(job);
    await within((scope) =>
      startQuoteWait(scope, { jobId: job.jobId, versionId: job.versionId, turnId, sentAt: now() }, now()),
    );
    const jobs = await t.admin(
      "select type, run_at, payload from queue.jobs where business_id=$1 and payload->>'turnId'=$2 order by type",
      [business.businessId, turnId],
    );
    expect(jobs).toEqual([
      {
        type: 'quote.wait_alert',
        run_at: new Date(MORNING.getTime() + 90 * MINUTE),
        payload: { jobId: job.jobId, versionId: job.versionId, turnId },
      },
      {
        type: 'quote.wait_update',
        run_at: new Date(MORNING.getTime() + 45 * MINUTE),
        payload: { jobId: job.jobId, versionId: job.versionId, turnId },
      },
    ]);
  });

  it('counts working time, so a wait that starts near close is followed up the next morning', async () => {
    clock = new Date('2026-11-04T19:40:00Z').getTime();
    const job = await scoped();
    await told(job, QUOTE_WAIT_CLOSED_LINE);
    // 20 working minutes that evening, then 25 from 08:00.
    clock = new Date('2026-11-05T03:00:00Z').getTime();
    await queuePass();
    expect(sentTo(job.phone)).toHaveLength(1);
    clock = new Date('2026-11-05T08:25:00Z').getTime();
    await queuePass();
    expect(sentTo(job.phone)).toEqual([
      `Lovely, thanks.\n\n${QUOTE_WAIT_CLOSED_LINE}`,
      QUOTE_WAIT_UPDATE_LINE,
    ]);
  });

  it.each([false, true])(
    'settles after delivery with approval before wait: %s',
    async (approvedBeforeWait) => {
      clock = MORNING.getTime();
      const job = await scoped({ assigned: true });
      if (!approvedBeforeWait) await told(job);
      pass(20 * MINUTE);
      if (approvedBeforeWait) {
        pass(MINUTE);
        await told(job);
        pass(MINUTE);
      }
      expect(
        await deliverApprovedQuote(t.db, business, {
          providers,
          publicSiteOrigin: 'https://handy.example.invalid',
          now: now(),
          jobId: job.jobId,
          quoteId: job.quoteId,
          versionId: job.versionId,
        }),
      ).toBe(true);
      const before = sentTo(job.phone);
      expect(before.at(-1)).toMatch(/👉 See your quote: /);

      pass(4 * 60 * MINUTE);
      await queuePass();
      expect(sentTo(job.phone)).toEqual(before);
      expect(await waitCard(job.jobId)).toBeNull();
    },
  );

  it('settles a quote prepared before the wait and sent afterward with a fixed clock', async () => {
    clock = MORNING.getTime();
    const job = await scoped({ assigned: true });
    pass(MINUTE);
    const turnId = await told(job);
    const preparedAt = new Date(MORNING);
    expect(
      await deliverApprovedQuote(t.db, business, {
        providers,
        publicSiteOrigin: 'https://handy.example.invalid',
        now: preparedAt,
        jobId: job.jobId,
        quoteId: job.quoteId,
        versionId: job.versionId,
      }),
    ).toBe(true);
    const rows = await t.admin<{ occurred_at: Date }>(
      "select occurred_at from turns where job_id=$1 and direction='outbound' and id<>$2 order by occurred_at",
      [job.jobId, turnId],
    );
    expect(new Date(rows[0]!.occurred_at).getTime()).toBeLessThan(clock);
    pass(90 * MINUTE);
    expect(
      await sendQuoteWaitUpdate(
        t.db,
        business,
        { jobId: job.jobId, versionId: job.versionId, turnId },
        { providers, now },
      ),
    ).toEqual({ outcome: 'skipped', reason: 'quote_sent' });
    expect(
      await within((scope) =>
        raiseQuoteWaitAlert(scope, { jobId: job.jobId, versionId: job.versionId, turnId }, now()),
      ),
    ).toEqual({
      outcome: 'skipped',
      reason: 'quote_sent',
    });
  });

  it('settles when an edited later version of the waited quote is delivered', async () => {
    clock = MORNING.getTime();
    const job = await scoped({ assigned: true });
    await told(job);
    const edited = await approveOrEditQuote(
      t.db,
      business,
      {
        versionId: job.versionId,
        byPartyId: business.parties.operator,
        edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
      },
      now(),
    );
    expect(edited.versionId).not.toBe(job.versionId);
    expect(
      await deliverApprovedQuote(t.db, business, {
        providers,
        publicSiteOrigin: 'https://handy.example.invalid',
        now: MORNING,
        jobId: job.jobId,
        quoteId: job.quoteId,
        versionId: edited.versionId,
      }),
    ).toBe(true);
    const before = sentTo(job.phone);
    pass(120 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).toEqual(before);
    expect(await waitCard(job.jobId)).toBeNull();
  });

  it('keeps waiting for a later version when only the earlier version was delivered', async () => {
    clock = MORNING.getTime();
    // Earlier tests' clocks are not this one's: leave none of their queue work to run here.
    await t.admin("update queue.jobs set status = 'done' where status = 'pending'");
    const job = await scoped({ assigned: true });
    expect(
      await deliverApprovedQuote(t.db, business, {
        providers,
        publicSiteOrigin: 'https://handy.example.invalid',
        now: now(),
        jobId: job.jobId,
        quoteId: job.quoteId,
        versionId: job.versionId,
      }),
    ).toBe(true);
    const edited = await approveOrEditQuote(
      t.db,
      business,
      {
        versionId: job.versionId,
        byPartyId: business.parties.operator,
        edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
      },
      now(),
    );
    await told({ ...job, versionId: edited.versionId });
    pass(210 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).toContain(QUOTE_WAIT_UPDATE_LINE);
    expect(await waitCard(job.jobId)).not.toBeNull();
  });

  // The approved plan for quotes to send themselves (December 2026): the wait follows the quote, and
  // ends when the version is replaced.
  it.each(['update', 'alert'] as const)(
    'ends the %s when a later version replaces the waited quote',
    async (kind) => {
      clock = MORNING.getTime();
      const job = await scoped();
      const turnId = await told(job);
      pass(91 * MINUTE);
      const input = { jobId: job.jobId, versionId: job.versionId, turnId };
      await within((scope) => raiseQuoteWaitAlert(scope, input, now()));
      expect(await waitCard(job.jobId)).not.toBeNull();
      await approveOrEditQuote(
        t.db,
        business,
        {
          versionId: job.versionId,
          byPartyId: business.parties.operator,
          edit: { lines: [{ lineKey: 'line_1', minutes: 90 }] },
        },
        now(),
      );
      expect(await waitCard(job.jobId)).toBeNull();
      expect(
        kind === 'update'
          ? await sendQuoteWaitUpdate(t.db, business, input, { providers, now })
          : await within((scope) => raiseQuoteWaitAlert(scope, input, now())),
      ).toEqual({ outcome: 'skipped', reason: 'quote_replaced' });
      expect(sentTo(job.phone)).not.toContain(QUOTE_WAIT_UPDATE_LINE);
      expect(await waitCard(job.jobId)).toBeNull();
    },
  );

  it.each([
    ['update', 'delivered'],
    ['alert', 'delivered'],
    ['update', 'failed'],
    ['alert', 'failed'],
    ['update', 'unknown'],
    ['alert', 'unknown'],
  ] as const)('handles %s with pending then %s', async (kind, status) => {
    clock = MORNING.getTime();
    const job = await scoped();
    const turnId = await told(job);
    // Nobody holds the job, so picks approved its draft at Handy's price as it was drafted.
    expect(await within((scope) => loadQuoteVersion(scope, job.versionId))).toMatchObject({
      status: 'approved',
      approvedBy: 'agent:picks',
    });
    let lost = false;
    const fault = new Proxy(t.db, {
      get(target, key) {
        if (key === 'transaction')
          return (...args: Parameters<Database['transaction']>) => {
            if (!lost && sentTo(job.phone).some((body) => body.includes('👉 See your quote:'))) {
              lost = true;
              throw new Error('synthetic quote settlement unavailable');
            }
            return target.transaction(...args);
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    expect(
      await deliverApprovedQuote(fault, business, {
        providers,
        publicSiteOrigin: 'https://handy.example.invalid',
        now: now(),
        jobId: job.jobId,
        quoteId: job.quoteId,
        versionId: job.versionId,
      }),
    ).toBe(false);
    expect(lost).toBe(true);
    const wire = providers.messaging.sent.find(
      (message) => message.to === job.phone && message.body.includes('👉 See your quote:'),
    )!;
    pass((kind === 'update' ? 46 : 91) * MINUTE);
    if (status === 'unknown') await reconcilePendingSends(t.db, business, now());
    const [quoteTurn] = await t.admin('select status from turns where id=$1', [wire.turnId]);
    expect(quoteTurn).toMatchObject({ status: status === 'unknown' ? 'unknown' : 'pending' });
    const before = sentTo(job.phone);
    const input = { jobId: job.jobId, versionId: job.versionId, turnId };
    const work = () =>
      t.admin<{ status: string; attempts: number; run_at: Date }>(
        "select status, attempts, run_at from queue.jobs where business_id=$1 and type=$2 and payload->>'turnId'=$3 order by run_at",
        [business.businessId, `quote.wait_${kind}`, turnId],
      );
    expect((await queuePass()).retried).toBe(0);
    expect(sentTo(job.phone)).toEqual(before);
    if (status === 'unknown') {
      expect(await work()).toMatchObject([{ status: 'done', attempts: 1 }]);
      expect(await sendQuoteWaitUpdate(t.db, business, input, { providers, now })).toEqual({
        outcome: 'skipped',
        reason: 'quote_unknown',
      });
      if (kind === 'update') {
        expect(await waitCard(job.jobId)).toBeNull();
        pass(46 * MINUTE);
        await queuePass();
      }
      expect(await waitCard(job.jobId)).not.toBeNull();
      expect(sentTo(job.phone)).toEqual(before);
      return;
    }
    expect(await waitCard(job.jobId)).toBeNull();
    for (let check = 0; check < 9; check++) {
      const pending = (await work()).at(-1)!;
      expect(pending).toMatchObject({ status: 'pending', attempts: 0 });
      expect(new Date(pending.run_at).getTime()).toBeGreaterThan(clock);
      pass(3 * MINUTE);
      expect((await queuePass()).retried).toBe(0);
    }
    expect(sentTo(job.phone)).toEqual(before);
    expect(await waitCard(job.jobId)).toBeNull();
    expect(
      await deliveryReported(
        t.db,
        business,
        {
          deliveryId: wire.id,
          status,
          correlation: { turnId: wire.turnId!, channel: 'whatsapp' },
        },
        { providers, now },
      ),
    ).toMatchObject({ outcome: status });
    pass(3 * MINUTE);
    await queuePass();
    expect((await work()).every((row) => row.status === 'done' && row.attempts === 1)).toBe(true);
    pass(30 * MINUTE);
    await queuePass();
    if (status === 'delivered') {
      expect(await sendQuoteWaitUpdate(t.db, business, input, { providers, now })).toEqual({
        outcome: 'skipped',
        reason: 'quote_sent',
      });
      expect(await within((scope) => raiseQuoteWaitAlert(scope, input, now()))).toEqual({
        outcome: 'skipped',
        reason: 'quote_sent',
      });
      expect(sentTo(job.phone)).toEqual(before);
      expect(await waitCard(job.jobId)).toBeNull();
    } else {
      expect(sentTo(job.phone).filter((body) => body === QUOTE_WAIT_UPDATE_LINE)).toHaveLength(1);
      expect(await waitCard(job.jobId)).not.toBeNull();
    }
  });

  it.each(['update', 'alert'] as const)('rechecks %s after a contending quote commits', async (kind) => {
    clock = MORNING.getTime();
    const job = await scoped({ assigned: true });
    const turnId = await told(job);
    pass(90 * MINUTE);
    let entered!: () => void;
    let release!: () => void;
    const sending = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transport = createFakeProviders(`quote-contention-${kind}`, async () => {
      entered();
      await resume;
    });
    const delivery = deliverApprovedQuote(t.db, business, {
      providers: transport,
      publicSiteOrigin: 'https://handy.example.invalid',
      now: now(),
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
    });
    await sending;
    const attempt = () =>
      kind === 'update'
        ? sendQuoteWaitUpdate(
            t.db,
            business,
            { jobId: job.jobId, versionId: job.versionId, turnId },
            { providers, now },
          )
        : within((scope) =>
            raiseQuoteWaitAlert(scope, { jobId: job.jobId, versionId: job.versionId, turnId }, now()),
          );
    const followup = attempt();
    try {
      await expect
        .poll(
          async () => {
            const rows = await t.admin<{ waiting: number }>(
              'select count(*)::integer waiting from pg_stat_activity where datname=current_database() and cardinality(pg_blocking_pids(pid))>0',
            );
            return rows[0]!.waiting;
          },
          { timeout: 10000, interval: 25 },
        )
        .toBeGreaterThan(0);
    } finally {
      release();
    }
    expect(await delivery).toBe(true);
    expect(await followup).toMatchObject({
      outcome: 'skipped',
      reason: expect.stringMatching(/^quote_(sent|pending)$/),
    });
    expect(await attempt()).toEqual({ outcome: 'skipped', reason: 'quote_sent' });
    expect(sentTo(job.phone)).not.toContain(QUOTE_WAIT_UPDATE_LINE);
    expect(await waitCard(job.jobId)).toBeNull();
  });

  it('is not sent while the thread is held for Ben', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    await told(job);
    await within(async (scope) =>
      setConversationControl(scope, {
        conversationId: (await conversationOf(scope, job.partyId))!.conversationId,
        control: 'human',
        by: partyActor(business.parties.operator),
      }),
    );
    pass(46 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).not.toContain(QUOTE_WAIT_UPDATE_LINE);
  });

  it('is not sent to a customer who has opted out', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    await told(job);
    pass(10 * MINUTE);
    const stop = await writesIn(job.phone, 'STOP');
    expect(stop.optOut).toBe('all');
    pass(36 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).not.toContain(QUOTE_WAIT_UPDATE_LINE);
  });

  it('is not sent once the job has closed', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    await told(job);
    await within((scope) =>
      transitionJobStage(scope, {
        jobId: job.jobId,
        to: 'not_serviceable',
        by,
        evidence: 'test:closed',
        at: now(),
        columns: { closedAt: now() },
      }),
    );
    pass(2 * 60 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).not.toContain(QUOTE_WAIT_UPDATE_LINE);
    expect(await waitCard(job.jobId)).toBeNull();
  });
});

describe('the update outside the 24-hour WhatsApp window', () => {
  /** A wait message sent with half an hour of the customer's window left: the update falls outside it. */
  async function toldLate() {
    clock = MORNING.getTime() - (23 * 60 + 30) * MINUTE;
    const job = await scoped();
    clock = MORNING.getTime();
    await told(job);
    return job;
  }
  const TEMPLATE_WORDS =
    "Hi there, we're still working on your price for your job. It's nearly there, and we'll send it over as soon as it's ready.";

  it('never goes as free text: with the template not yet approved, nothing is sent', async () => {
    const job = await toldLate();
    pass(46 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).toHaveLength(1);
    expect(sentTo(job.phone)).not.toContain(QUOTE_WAIT_UPDATE_LINE);
  });

  it('goes as the approved template once it is configured', async () => {
    await within((scope) =>
      setApprovedTemplates(
        scope,
        { [QUOTE_WAIT_UPDATE_TEMPLATE]: { id: `HX${'7'.repeat(32)}`, approved: true } },
        partyActor(business.parties.operator),
      ),
    );
    const job = await toldLate();
    pass(46 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone).at(-1)).toBe(TEMPLATE_WORDS);
    expect(sentTo(job.phone)).not.toContain(QUOTE_WAIT_UPDATE_LINE);
    expect(PROPOSED_TEMPLATES[QUOTE_WAIT_UPDATE_TEMPLATE]).toMatchObject({ category: 'utility' });
  });
  it.each([false, true])(
    'keeps the quote decision outside the transport guard (template: %s)',
    async (template) => {
      clock = MORNING.getTime();
      const job = await scoped({ assigned: true });
      const turnId = await told(job);
      if (template) pass(25 * 60 * MINUTE);
      else pass(46 * MINUTE);
      let checks = 0;
      let delivering: Promise<boolean> | undefined;
      const result = await sendQuoteWaitUpdate(
        t.db,
        business,
        {
          jobId: job.jobId,
          versionId: job.versionId,
          turnId,
        },
        {
          providers,
          now,
          assertCurrent: async () => {
            checks++;
            if (checks === (template ? 4 : 3)) {
              // Not awaited: the send holds the customer's lock, so the quote goes out once it is done.
              delivering = deliverApprovedQuote(t.db, business, {
                providers,
                publicSiteOrigin: 'https://handy.example.invalid',
                now: now(),
                jobId: job.jobId,
                quoteId: job.quoteId,
                versionId: job.versionId,
              });
            }
          },
        },
      );
      expect(result).toMatchObject({ outcome: 'sent' });
      expect(await delivering).toBe(true);
      const updates = sentTo(job.phone).filter(
        (body) => body === QUOTE_WAIT_UPDATE_LINE || body === TEMPLATE_WORDS,
      );
      expect(updates).toHaveLength(1);
      const cards = await within((scope) => listOpenExceptions(scope));
      expect(cards.some((card) => card.jobId === job.jobId && card.reason === 'message_unsent')).toBe(false);
      expect(await waitCard(job.jobId)).toBeNull();
      expect(
        await sendQuoteWaitUpdate(
          t.db,
          business,
          {
            jobId: job.jobId,
            versionId: job.versionId,
            turnId,
          },
          { providers, now },
        ),
      ).toEqual({ outcome: 'skipped', reason: 'quote_sent' });
      expect(
        sentTo(job.phone).filter((body) => body === QUOTE_WAIT_UPDATE_LINE || body === TEMPLATE_WORDS),
      ).toHaveLength(1);
    },
  );
});

/** Notices queued to a handyman about this job. */
const handymanNotices = (jobId: string) =>
  t.admin(
    "select payload->>'kind' as kind from queue.jobs where type = 'handyman.notify' and payload->>'jobId' = $1",
    [jobId],
  );

describe("Ben's alert, 90 minutes after the wait message", () => {
  // The captain, 3 Dec 2026: only Handy's AI or Ben prices, so no handyman is nudged about a quote.
  it('keeps the update and Ben’s card for a job a handyman holds, nudging nobody', async () => {
    clock = MORNING.getTime();
    const job = await scoped({ assigned: true });
    expect(
      await within((scope) =>
        quoteWaitFor(scope, { jobId: job.jobId, versionId: job.versionId, covered: true }, now()),
      ),
    ).toEqual({ promise: 'within_the_hour', line: QUOTE_WAIT_LINE });
    await told(job);

    // 45 working minutes: the customer's one update, nothing for him or for Ben yet.
    pass(45 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone)).toEqual([`Lovely, thanks.\n\n${QUOTE_WAIT_LINE}`, QUOTE_WAIT_UPDATE_LINE]);
    expect(await handymanNotices(job.jobId)).toEqual([]);
    expect(await waitCard(job.jobId)).toBeNull();

    // 90 working minutes, still unsent: Ben's card. The customer heard nothing more.
    pass(45 * MINUTE);
    await queuePass();
    expect(await waitCard(job.jobId)).toMatchObject({ kind: 'held', reason: 'quote_wait', jobId: job.jobId });
    expect(await handymanNotices(job.jobId)).toEqual([]);
    expect(sentTo(job.phone)).toHaveLength(2);

    // The link goes: the card clears and nothing more falls due.
    await deliverApprovedQuote(t.db, business, {
      providers,
      publicSiteOrigin: 'https://handy.example.invalid',
      now: now(),
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
    });
    expect(await waitCard(job.jobId)).toBeNull();
    pass(6 * 60 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone).filter((body) => body === QUOTE_WAIT_UPDATE_LINE)).toHaveLength(1);
    expect(await handymanNotices(job.jobId)).toEqual([]);
    expect(await waitCard(job.jobId)).toBeNull();
  });

  it('names the job and since when the customer has waited, once, when nobody holds the draft', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    const turnId = await told(job);

    pass(89 * MINUTE);
    await queuePass();
    expect(await waitCard(job.jobId)).toBeNull();

    pass(MINUTE);
    await queuePass();
    const card = await waitCard(job.jobId);
    expect(card).toMatchObject({
      kind: 'held',
      reason: 'quote_wait',
      jobId: job.jobId,
      context: { quoteWait: { turnId, waitingSince: MORNING.toISOString() } },
    });

    // The same wait asked about again raises nothing new.
    await within((scope) =>
      startQuoteWait(scope, { jobId: job.jobId, versionId: job.versionId, turnId, sentAt: MORNING }, now()),
    );
    pass(3 * 60 * MINUTE);
    await queuePass();
    const cards = (await within(listOpenExceptions)).filter((row) => row.jobId === job.jobId);
    expect(cards.map((row) => row.reason)).toEqual(['quote_wait']);
  });

  // The approved plan for quotes to send themselves (December 2026): a wait card goes up only when a
  // quote cannot go for a reason nobody owns, and names that reason.
  it('raises no card while a send is queued, and names the reason once nothing will move it', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    const turnId = await told(job);
    const queued = (status: string) =>
      t.admin("update queue.jobs set status = $2 where type = 'quote.send_link' and payload->>'jobId' = $1", [
        job.jobId,
        status,
      ]);
    await queued('pending');
    pass(91 * MINUTE);
    const input = { jobId: job.jobId, versionId: job.versionId, turnId };
    expect(await within((scope) => raiseQuoteWaitAlert(scope, input, now()))).toEqual({
      outcome: 'skipped',
      reason: 'next_step_owned',
    });
    expect(await waitCard(job.jobId)).toBeNull();
    await queued('done');
    await within((scope) => raiseQuoteWaitAlert(scope, input, now()));
    expect(await waitCard(job.jobId)).toMatchObject({ context: { quoteWait: { why: 'not_gone' } } });
  });

  // The same plan: the wait ends, and its card closes, when the job closes.
  it('is cleared when the job closes', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    const turnId = await told(job);
    pass(91 * MINUTE);
    await within((scope) =>
      raiseQuoteWaitAlert(scope, { jobId: job.jobId, versionId: job.versionId, turnId }, now()),
    );
    expect(await waitCard(job.jobId)).not.toBeNull();
    await within((scope) =>
      transitionJobStage(scope, {
        jobId: job.jobId,
        to: 'cancelled',
        by,
        evidence: `job:${job.jobId}`,
        at: now(),
      }),
    );
    expect(await waitCard(job.jobId)).toBeNull();
  });

  it('is cleared when the quote is sent', async () => {
    clock = MORNING.getTime();
    const job = await scoped({ assigned: true });
    await told(job);
    pass(91 * MINUTE);
    await queuePass();
    pass(120 * MINUTE);
    await queuePass();
    expect(await waitCard(job.jobId)).not.toBeNull();
    await deliverApprovedQuote(t.db, business, {
      providers,
      publicSiteOrigin: 'https://handy.example.invalid',
      now: now(),
      jobId: job.jobId,
      quoteId: job.quoteId,
      versionId: job.versionId,
    });
    expect(await waitCard(job.jobId)).toBeNull();
  });

  it('raises no second card when picks has already handed the job to Ben', async () => {
    clock = MORNING.getTime();
    const job = await scoped();
    await told(job);
    // Nobody offered on it in time, and picks puts the job on Ben's list itself.
    await within((scope) => raiseUnassigned(scope, { jobId: job.jobId, reason: 'ben_owns', by, at: now() }));
    const unassigned = await within((scope) => openException(scope, exceptionKey.unassigned(job.jobId)));
    expect(unassigned?.kind).toBe('unassigned');

    // The customer still gets their one update: the price is still being worked on, by Ben now.
    pass(46 * MINUTE);
    await queuePass();
    expect(sentTo(job.phone).at(-1)).toBe(QUOTE_WAIT_UPDATE_LINE);

    pass(45 * MINUTE);
    await queuePass();
    expect(await waitCard(job.jobId)).toBeNull();
    const cards = (await within(listOpenExceptions)).filter((row) => row.jobId === job.jobId);
    expect(cards.map((row) => row.kind)).toEqual(['unassigned']);
  });
});
