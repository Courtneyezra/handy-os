/**
 * Ben cancels a job we cannot do, before its work starts. The intent is the captain's choice of a
 * "Cancel this job" step that refunds, frees the day and tells both, keeping the quote page's Handy
 * Guarantee ("If we ever have to cancel, you get a full refund of your deposit"), with the refund
 * going back at once at any amount, since it returns only what the record says was paid.
 *
 * Driven as Ben drives it, through `POST /v1/desk/jobs/:jobId/cancel`, on a job a customer really
 * booked and paid a deposit for on the quote page. The handyman's notice is run as the worker runs
 * it. An embedded Postgres, the fake payment provider and fake channels: nothing is sent to anybody,
 * and everyone here is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { customerInputSequence, notifyHandyman, receiveMessage, slotKey } from '@handy-os/comms';
import { createFakeProviders, withTwilioSuspended, type FakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  CancelJobResult,
  DeskCustomerView,
  exceptionKey,
  JobSheet,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import { duplicatedEffect } from '@handy-os/evals';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  raiseAddressMissing,
  raiseAddressOutsideQuote,
  raiseBookingChange,
  raiseDateClash,
  raiseLateNoDay,
  raiseComplaint,
  openException,
  raiseNoBookableDates,
  refundAttemptKey,
  setRefundLimit,
  transitionJobStage,
} from '@handy-os/desk';
import {
  addIdentifier,
  createStubAuthProvider,
  linkLogin,
  loadPrincipal,
  recordOptOut,
} from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
  type PaymentProvider,
  type RefundRequest,
} from '@handy-os/money';
import {
  assignLead,
  cancelJob,
  cancelWords,
  JOB_CANCELLED_RETRY_DELAY_MS,
  reportProgress,
  retellCustomerOfCancel,
  runDayMove,
  type CancelFacts,
} from '@handy-os/orchestration';
import { addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { setQuotingSetting } from '@handy-os/quoting';
import { holdDateChange, recordImportedBooking, sendJobNotice } from '@handy-os/scheduling';
import { and, eq, sql } from 'drizzle-orm';
import { createApp } from './app';
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { exceptionsQueue } from './views/desk';
import { deskTeamJobs } from './views/team';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK: the Wednesday morning visit is 22 hours away. */
const NOW = new Date('2026-10-06T10:00:00Z');
/** Wednesday at nine, when the handyman sets off. */
const WED_NINE = new Date('2026-10-07T08:00:00Z');
const SECRET = 'whsec_job_cancel_test_only';
const WED = '2026-10-07';
const TEST = systemActor('job-cancel-test');
/** The quote fixture's job, as the customer and the handyman read it. */
const TITLE = 'Fix the tap and put up shelves';
/** The invented customer's and handyman's numbers. */
const HER_PHONE = '+447700900651';
const HIS_PHONE = '+447700900652';

let clock = NOW;
let t: TestDatabase;
let seeded: SeededBusinesses;
let fake: FakePaymentProvider;
/** Every refund the API asked of the payment provider, in order. */
let asked: RefundRequest[];
/** While set, the provider answers every refund as pending, as one it has not settled yet. */
let refundsPending: boolean;
/** The refund the provider's next webhook delivery tells of, as settled. */
let telling: RefundRequest | null;
/** While set, the provider makes the next refund asked and its answer is lost on the way back. */
let replyLost: boolean;
/** While set, the provider makes the next refund asked, and its answer waits for `answer`. */
let paused: { reached: () => void; answer: Promise<void> } | null;
let providers: FakeProviders;
/** While set, every WhatsApp and text is refused, as a suspended account's are. */
let suspended: boolean;
let app: ReturnType<typeof createApp>;
let reset: () => Promise<void>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // The customer's home is on the map, so the matcher has somewhere to measure from.
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.properties)
      .set(TEST_CENTRE)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, seeded.first.propertyId),
        ),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: TEST,
      subjectId: seeded.first.propertyId,
      payload: {},
      idempotencyKey: `test:placed:${seeded.first.propertyId}`,
    });
  });
  reset = await snapshotTestDatabase(t);
}, 180_000);
afterAll(() => t.close());

beforeEach(async () => {
  await reset();
  clock = NOW;
  fake = createFakePaymentProvider({ now: () => clock });
  asked = [];
  refundsPending = false;
  replyLost = false;
  telling = null;
  paused = null;
  const asPending = <T extends { status: string; succeededAt: Date | null }>(refund: T): T =>
    refundsPending ? { ...refund, status: 'pending', succeededAt: null } : refund;
  const payments: PaymentProvider = {
    ...fake,
    refundPayment: async (request) => {
      asked.push(request);
      const pause = paused;
      paused = null;
      const refund = await fake.refundPayment(request);
      // The provider has made the refund; its answer to the press is what is still on the way.
      if (pause) {
        pause.reached();
        await pause.answer;
      }
      if (replyLost) {
        replyLost = false;
        throw new Error('connection reset after the provider made the refund');
      }
      return asPending(refund);
    },
    findRefund: async (request) => {
      const refund = await fake.findRefund!(request);
      return refund && asPending(refund);
    },
    readWebhook: (delivery) => {
      const event = fake.readWebhook(delivery);
      if (!telling || !event || event === 'ignored') return event;
      return { ...event, type: 'payment.refunded', refundRequest: telling };
    },
  };
  providers = createFakeProviders();
  suspended = false;
  const wire = withTwilioSuspended(providers, () => suspended);
  app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        ben: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date(NOW.getTime() + 60 * 24 * 3_600_000),
        },
        sam: {
          provider: 'clerk',
          subject: 'user_sam_example',
          expiresAt: new Date(NOW.getTime() + 60 * 24 * 3_600_000),
        },
      }),
      clerkWebhookSigningSecret: null,
      now: () => clock,
    },
    payments,
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    },
    notices: { providers: wire, now: () => clock },
    providers: wire,
  });
});

const inside = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);
const as = (who: 'ben' | 'sam') => ({
  authorization: `Bearer ${who}`,
  [BUSINESS_HEADER]: seeded.first.businessId,
  'content-type': 'application/json',
});
const customerPost = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string, body: unknown) =>
  app.request(`${API}${QUOTE_PAGE_ROUTES[route].replace(':token', token)}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });

interface People {
  /** Sam, who holds the job and its Wednesday, and signs in as `sam`. */
  sam: string;
  customer: string;
}

interface Booked extends People {
  jobId: string;
  /** What the payment provider took from the customer. */
  paidPence: number;
  /** The provider's reference for her payment. */
  reference: string;
  /** Her quote link's token. */
  token: string;
}

async function people(): Promise<People> {
  const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const customer = await seedFixtureCustomer(t.db, seeded.first, 'Cara Customer');
  await inside(async (scope) => {
    await addIdentifier(scope, {
      partyId: customer,
      address: { kind: 'phone_e164', value: HER_PHONE },
      source: 'test',
      by: TEST,
    });
    await addIdentifier(scope, {
      partyId: sam,
      address: { kind: 'phone_e164', value: HIS_PHONE },
      source: 'test',
      by: TEST,
    });
    await linkLogin(scope, { partyId: sam, provider: 'clerk', subject: 'user_sam_example', by: TEST });
  });
  return { sam, customer };
}

/**
 * A job the customer booked for Wednesday morning with Sam, paying the deposit on the quote page;
 * with `gift`, taking a welcome gift on the way, which the business gives and nobody pays for. With
 * `alongside`, another job of the same customer's with Sam, on Wednesday afternoon; with `title`, the
 * job called that.
 */
async function booked(options: { gift?: boolean; alongside?: People; title?: string } = {}): Promise<Booked> {
  const { sam, customer } = options.alongside ?? (await people());
  const fixture = await seedQuoteFixture(t.db, seeded.first, {
    handyman: sam,
    customer,
    ...(options.title ? { title: options.title } : {}),
  });
  if (options.gift)
    await inside((scope) =>
      setQuotingSetting(
        scope,
        'quoting.welcome_gift',
        { enabled: true, firstTimeOnly: true, minQuotePence: 0, maxMinutes: 45, handymanPayBps: 10_000 },
        TEST,
      ),
    );
  const [gift] = options.gift
    ? await t.admin<{ id: string }>(`select id from skus where business_id = $1 and code = 'SEAL-BATH-01'`, [
        seeded.first.businessId,
      ])
    : [];
  const started = await customerPost('checkout', fixture.token, {
    day: WED,
    slot: options.alongside ? 'pm' : 'am',
    paymentOption: 'deposit_then_balance',
    ...(gift ? { gift: gift.id } : {}),
  });
  expect(started.status).toBe(200);
  const reference = QuoteCheckoutStarted.parse(await started.json())
    .payUrl.split('/')
    .at(-1)!;
  const paid = fake.settlePayment(reference, NOW);
  const delivery = fake.webhookFor(reference, SECRET, NOW);
  const settled = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(settled.status).toBe(200);
  // The booking's own confirmation is not what these tests are about.
  providers.messaging.sent.length = 0;
  return {
    jobId: fixture.jobId,
    sam,
    customer,
    paidPence: paid.amountPence,
    reference,
    token: fixture.token,
  };
}

/**
 * A job she paid for twice: she pays with half a minute of the page's window to spare, the provider's
 * news of it is slow, and once the window has passed she pays again. The second payment books the job;
 * the first, told of after it, is held unallocated on the job for Ben to place. With `olderScope`, the
 * job's scope changed before the first was told of, so it is held for a scope check as well.
 */
async function paidTwice(options: { olderScope?: boolean } = {}) {
  const { sam, customer } = await people();
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, customer });
  const start = async () => {
    const started = await customerPost('checkout', fixture.token, {
      day: WED,
      slot: 'am',
      paymentOption: 'deposit_then_balance',
    });
    expect(started.status).toBe(200);
    return QuoteCheckoutStarted.parse(await started.json())
      .payUrl.split('/')
      .at(-1)!;
  };
  const told = async (reference: string) => {
    const delivery = fake.webhookFor(reference, SECRET, clock);
    const response = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const first = await start();
  const firstPaid = fake.settlePayment(first, new Date(NOW.getTime() + 19.5 * 60_000));
  clock = new Date(NOW.getTime() + 25 * 60_000);
  const second = await start();
  const secondPaid = fake.settlePayment(second, clock);
  expect(await told(second)).toMatchObject({ outcome: 'booked' });
  if (options.olderScope)
    await inside(async (scope) => {
      const [job] = await scope.tx
        .update(schema.jobs)
        .set({ scopeVersion: sql`${schema.jobs.scopeVersion} + 1` })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, fixture.jobId)))
        .returning({ scopeVersion: schema.jobs.scopeVersion });
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: TEST,
        subjectId: fixture.jobId,
        payload: { scopeVersion: job!.scopeVersion },
        idempotencyKey: `job-cancel-test:scope:${fixture.jobId}`,
        jobId: fixture.jobId,
      });
    });
  expect(await told(first)).toMatchObject({ outcome: 'unallocated' });
  const job: Booked = {
    jobId: fixture.jobId,
    sam,
    customer,
    paidPence: firstPaid.amountPence + secondPaid.amountPence,
    reference: second,
    token: fixture.token,
  };
  return { job, first, second, heldPence: firstPaid.amountPence };
}
/** The cards asking Ben to place money held on the job, as his queue shows them. */
const placing = async (jobId: string) =>
  (await inside((scope) => exceptionsQueue(scope, clock))).items.filter(
    (item) => item.kind === 'unallocated_payment' && item.job?.jobId === jobId,
  );

const cancel = (jobId: string, who: 'ben' | 'sam' = 'ben') =>
  app.request(`${API}${API_ROUTES.deskCancelJob.path.replace(':jobId', jobId)}`, {
    method: 'POST',
    body: '{}',
    headers: as(who),
  });
const cancelled = async (jobId: string) => {
  const response = await cancel(jobId);
  expect(response.status).toBe(200);
  return CancelJobResult.parse(await response.json());
};
const sheetOf = async (jobId: string) => {
  const response = await app.request(`${API}${API_ROUTES.jobSheet.path.replace(':jobId', jobId)}`, {
    headers: as('ben'),
  });
  expect(response.status).toBe(200);
  return JobSheet.parse(await response.json());
};
const pounds = (pence: number) => `£${(pence / 100).toFixed(2)}`;

/** What the ledger holds as taken from the customer through the provider, and given back through it. */
const clearing = async (jobId: string) => {
  const rows = await t.admin<{ direction: string; total: string }>(
    `select direction, sum(amount_pence)::text as total from ledger_postings
      where business_id = $1 and job_id = $2 and account = 'provider_clearing' group by direction`,
    [seeded.first.businessId, jobId],
  );
  const of = (direction: string) => Number(rows.find((row) => row.direction === direction)?.total ?? 0);
  return { taken: of('debit'), givenBack: of('credit') };
};
/** The VAT the ledger holds as owed on the job's sales. */
const vatOwed = async (jobId: string) => {
  const rows = await t.admin<{ direction: string; total: string }>(
    `select direction, sum(amount_pence)::text as total from ledger_postings
      where business_id = $1 and job_id = $2 and account = 'vat_control' group by direction`,
    [seeded.first.businessId, jobId],
  );
  const of = (direction: string) => Number(rows.find((row) => row.direction === direction)?.total ?? 0);
  return of('credit') - of('debit');
};
const refundCards = async (jobId: string) =>
  (await inside((scope) => exceptionsQueue(scope, clock))).items.filter(
    (item) => item.kind === 'refund' && item.job?.jobId === jobId,
  );
const toHer = () => providers.messaging.sent.filter((message) => message.to.endsWith(HER_PHONE));
const toHim = () => providers.messaging.sent.filter((message) => message.to.endsWith(HIS_PHONE));
/** He has written on WhatsApp today, so a notice to him goes in his open window. */
const hisWindowOpen = () =>
  receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${HIS_PHONE}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Ready for job updates.',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => clock },
  );
const stageOf = async (jobId: string) =>
  (
    await t.admin<{ stage: string; closed: boolean }>(
      `select stage, closed_at is not null as closed from jobs where business_id = $1 and id = $2`,
      [seeded.first.businessId, jobId],
    )
  )[0];
const queuedNotices = (jobId: string) =>
  t.admin<{ payload: { jobId: string; contractorPartyId: string; subjectId: string } }>(
    `select payload from queue.jobs
      where business_id = $1 and type = 'handyman.notify' and payload->>'jobId' = $2 and payload->>'kind' = 'job_cancelled'`,
    [seeded.first.businessId, jobId],
  );

const resolve = (cardId: string, resolution: string, note?: string) =>
  app.request(`${API}${API_ROUTES.resolveException.path.replace(':exceptionId', cardId)}`, {
    method: 'POST',
    body: JSON.stringify({ resolution, ...(note ? { note } : {}) }),
    headers: as('ben'),
  });

/** A refund Ben chooses to give from the job's page: the card it raises. */
async function refundCard(jobId: string, amountPence: number) {
  const raised = await app.request(`${API}${API_ROUTES.raiseJobRefund.path.replace(':jobId', jobId)}`, {
    method: 'POST',
    body: JSON.stringify({ amountPence, reason: 'goodwill' }),
    headers: as('ben'),
  });
  expect(raised.status).toBe(200);
  return ((await raised.json()) as { id: string }).id;
}

/** A refund Ben chooses to give from the job's page, refunded from the card it raises. */
async function refundOnHisSay(jobId: string, amountPence: number) {
  const id = await refundCard(jobId, amountPence);
  return { id, refunded: await resolve(id, 'refunded') };
}

/** The provider's webhook saying a refund it answered as pending has gone through. */
async function refundGoesThrough(request: RefundRequest, job: Booked) {
  refundsPending = false;
  telling = request;
  const before = asked.length;
  const created = fake.createCalls().length;
  const delivery = fake.webhookFor(job.reference, SECRET, clock);
  const response = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  telling = null;
  // The provider's telling is read back under the refund's key: nothing is asked that could give money back.
  expect(asked.slice(before)).toEqual([]);
  expect(fake.createCalls()).toHaveLength(created);
  return response.json();
}

/** The provider tells of her payment again, as a provider retrying its webhook does. */
async function paymentToldAgain(job: Booked) {
  const delivery = fake.webhookFor(job.reference, SECRET, clock);
  const response = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(response.status).toBe(200);
  return response.json();
}

const openCards = (jobId: string) =>
  t.admin<{ kind: string; reason: string }>(
    `select kind, reason from exceptions where business_id = $1 and job_id = $2 and resolved_at is null
      order by kind, reason`,
    [seeded.first.businessId, jobId],
  );
const bookingsOf = (jobId: string) =>
  t.admin<{ id: string; status: string; released_reason: string | null }>(
    `select id, status, released_reason from bookings where business_id = $1 and job_id = $2 order by held_at`,
    [seeded.first.businessId, jobId],
  );
/** The customer's message the cancel queued, as the worker reads it. */
const queuedMessage = async (jobId: string) =>
  (
    await t.admin<{ payload: CancelFacts }>(
      `select payload from queue.jobs where business_id = $1 and type = 'job.cancelled_notice' and payload->>'jobId' = $2`,
      [seeded.first.businessId, jobId],
    )
  ).map((row) => row.payload);
/** The queued message's send, as the worker's `job.cancelled_notice` handler runs it. */
const retell = (facts: CancelFacts) =>
  retellCustomerOfCancel(t.db, seeded.first, facts, { providers, now: () => clock });

describe('Ben cancels a booked job before its work starts', () => {
  it('frees his day, refunds everything paid at once, and tells the customer and the handyman, once', async () => {
    const job = await booked();
    expect(job.paidPence).toBeGreaterThan(0);
    expect((await sheetOf(job.jobId)).cancel).toEqual({ refundPence: job.paidPence, refundedPence: 0 });

    expect(await cancelled(job.jobId)).toEqual({
      jobId: job.jobId,
      refund: 'refunded',
      refundPence: job.paidPence,
    });

    // The money: one refund of all of it asked of the provider, posted once, and no card left.
    expect(asked.map((request) => request.amountPence)).toEqual([job.paidPence]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
    // The day and the job: released, his no longer, and the job over.
    expect(
      await t.admin(`select status, released_reason from bookings where business_id = $1 and job_id = $2`, [
        seeded.first.businessId,
        job.jobId,
      ]),
    ).toEqual([{ status: 'released', released_reason: 'job_cancelled' }]);
    expect(
      await t.admin(
        `select released_reason from assignments where business_id = $1 and job_id = $2 and role = 'lead'`,
        [seeded.first.businessId, job.jobId],
      ),
    ).toEqual([{ released_reason: 'job_cancelled' }]);
    expect(await stageOf(job.jobId)).toEqual({ stage: 'cancelled', closed: true });
    const after = await sheetOf(job.jobId);
    expect([after.job.stage, after.cancel, after.booking]).toEqual(['cancelled', null, null]);
    // His record on the Team tab says the job was cancelled, not moved off him.
    const history = await inside((scope) => deskTeamJobs(scope, job.sam, null));
    expect(history!.rows.filter((row) => row.jobId === job.jobId).map((row) => row.outcome)).toEqual([
      'cancelled',
    ]);

    // The customer: one text, with what is coming back to her card. The message queued with the
    // cancel, run as the worker runs it, finds it gone and sends nothing more.
    const queued = await queuedMessage(job.jobId);
    expect(queued).toHaveLength(1);
    expect(await retell(queued[0]!)).toBe('sent');
    expect(toHer().map((message) => [message.channel, message.body])).toEqual([
      [
        'sms',
        `We're sorry: we have had to cancel your booking for ${TITLE} on Wednesday 7 October. As the Handy Guarantee promises, we are refunding everything you paid, ${pounds(job.paidPence)}, to the card you paid with. It can take 5 to 10 working days to reach you.`,
      ],
    ]);

    // The handyman: one notice queued, sent as the worker sends it although he no longer holds the job.
    await hisWindowOpen();
    const notices = await queuedNotices(job.jobId);
    expect(notices.map((row) => row.payload.contractorPartyId)).toEqual([job.sam]);
    const { payload } = notices[0]!;
    const result = await notifyHandyman(
      t.db,
      seeded.first,
      {
        jobId: payload.jobId,
        contractorPartyId: payload.contractorPartyId,
        kind: 'job_cancelled',
        idempotencyKey: `handyman.job_cancelled:${payload.subjectId}`,
      },
      { providers, now: () => clock },
    );
    expect(result).toMatchObject({ outcome: 'sent' });
    const [his, ...more] = toHim();
    expect(more).toEqual([]);
    expect(his!.body).toMatch(
      /^A job of yours has been cancelled\. You do not need to go on Wednesday 7 October, morning\. Fix the tap and put up shelves in .+\. \S*\/days$/,
    );
    expect(his!.body).not.toContain('£');

    // A second press changes nothing and gives nothing back twice.
    const again = await cancel(job.jobId);
    expect([again.status, await again.json()]).toEqual([409, { error: 'not_cancellable' }]);
    expect(asked).toHaveLength(1);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(toHer()).toHaveLength(1);
    expect(await queuedNotices(job.jobId)).toHaveLength(1);
  });

  it('gives back what the customer paid and not a welcome gift the business gave', async () => {
    const job = await booked({ gift: true });
    // The gift is sold on the ledger beside what she paid, and nobody paid for it.
    const [sold] = await t.admin<{ total: string }>(
      `select sum(amount_pence)::text as total from ledger_postings
        where business_id = $1 and job_id = $2 and account = 'welcome_gifts' and direction = 'debit'`,
      [seeded.first.businessId, job.jobId],
    );
    expect(Number(sold!.total)).toBeGreaterThan(0);

    expect(await vatOwed(job.jobId)).toBeGreaterThan(0);

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });

    expect(asked.map((request) => request.amountPence)).toEqual([job.paidPence]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    // All the VAT in what she paid goes back with it: none is left owed on money returned.
    expect(await vatOwed(job.jobId)).toBe(0);
  });

  // Intent: HAO-453 review, a cancel after a refund Ben gave leaves no VAT owed on a job with a gift.
  it('leaves no VAT owed beside a welcome gift once a refund Ben gave and the cancel return it all', async () => {
    const job = await booked({ gift: true });
    const part = 1_000;
    expect((await refundOnHisSay(job.jobId, part)).refunded.status).toBe(200);
    expect(await vatOwed(job.jobId)).toBeGreaterThan(0);

    expect(await cancelled(job.jobId)).toMatchObject({
      refund: 'refunded',
      refundPence: job.paidPence - part,
    });

    expect(asked.map((request) => request.amountPence)).toEqual([part, job.paidPence - part]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await vatOwed(job.jobId)).toBe(0);
  });

  it('refunds past the business’s refund limit at once, with nothing for the founder', async () => {
    await inside((scope) => setRefundLimit(scope, { pence: 0, by: TEST }));
    const job = await booked();

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });

    expect(asked.map((request) => request.amountPence)).toEqual([job.paidPence]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
  });

  // Intent: HAO-453, the cancel's refund stays on Ben's list until the provider confirms it, at any
  // amount; review: it cannot be moved to the founder, from whose list he could not try it again. The
  // first mate's call at HAO-2170's review: a refused refund stays out under its key, and his press asks
  // for it no more, until a later change makes a new try safe.
  it('keeps the cancel when the provider refuses the refund, and the refused refund on Ben’s list, never the founder’s', async () => {
    // Past the limit too: the card stays Ben's, as the cancel's refund always is.
    await inside((scope) => setRefundLimit(scope, { pence: 0, by: TEST }));
    const job = await booked();
    fake.failRefunds('insufficient_funds');

    // Nothing went back, so the cancel says it gave nothing back yet.
    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'on_your_list', refundPence: 0 });

    expect(await stageOf(job.jobId)).toEqual({ stage: 'cancelled', closed: true });
    expect(await queuedNotices(job.jobId)).toHaveLength(1);
    expect(toHer()).toHaveLength(1);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: 0 });
    const [card, ...others] = await refundCards(job.jobId);
    expect(others).toEqual([]);
    expect(card).toMatchObject({
      assignee: 'desk',
      amountPence: job.paidPence,
      reason: 'cancelled',
      refundFailed: 'insufficient_funds',
      pendingPence: job.paidPence,
      guarantee: true,
    });
    // The Handy Guarantee owes it, so it is never refused: it closes as refunded, or once Ben has
    // refunded it another way (`held-payment.test.ts` owns that close).
    expect((await resolve(card!.id, 'declined', 'Not refunding this one.')).status).toBe(400);
    const moved = await app.request(
      `${API}${API_ROUTES.reassignException.path.replace(':exceptionId', card!.id)}`,
      { method: 'POST', body: JSON.stringify({ to: 'founder' }), headers: as('ben') },
    );
    expect(moved.status).toBe(400);
    expect(await refundCards(job.jobId)).toEqual([
      expect.objectContaining({ id: card!.id, assignee: 'desk' }),
    ]);

    fake.failRefunds(null);
    const retried = await resolve(card!.id, 'refunded');
    expect(retried.status).toBe(502);
    expect(asked.map((request) => request.amountPence)).toEqual([job.paidPence]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: 0 });
    expect(await refundCards(job.jobId)).toEqual([card]);
  });

  it('cancels a booked job with nothing paid, asking no refund and saying nothing of money', async () => {
    const jobId = await addTestJob(t.db, seeded.first, {
      customerPartyId: seeded.first.parties.customer,
      postcode: 'NG1 1AA',
      skills: [],
      title: 'Hang a synthetic mirror',
    });
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    await inside(async (scope) => {
      await recordImportedBooking(
        scope,
        { jobId, contractorPartyId: sam, days: [WED], slot: 'am', minutes: 120, by: TEST },
        NOW,
      );
      await assignLead(scope, { jobId, contractorPartyId: sam, by: TEST }, NOW);
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: jobId,
        payload: { from: 'scoping', to: 'scheduled' },
        idempotencyKey: `test:scheduled:${jobId}`,
        jobId,
      });
    });
    expect((await sheetOf(jobId)).cancel).toEqual({ refundPence: 0, refundedPence: 0 });

    expect(await cancelled(jobId)).toEqual({ jobId, refund: 'nothing_paid', refundPence: 0 });

    expect(asked).toEqual([]);
    expect(await refundCards(jobId)).toEqual([]);
    expect(await stageOf(jobId)).toEqual({ stage: 'cancelled', closed: true });
    expect(
      providers.messaging.sent
        .filter((message) => message.to.endsWith(seeded.first.customerPhone))
        .map((message) => message.body),
    ).toEqual([
      "We're sorry: we have had to cancel your booking for Hang a synthetic mirror on Wednesday 7 October.",
    ]);
  });

  it('is refused once the handyman has set off, once the work is done, and to a handyman, changing nothing', async () => {
    const job = await booked();
    expect((await cancel(job.jobId, 'sam')).status).toBe(403);

    clock = WED_NINE;
    await reportProgress(
      t.db,
      seeded.first,
      { jobId: job.jobId, byPartyId: job.sam, step: 'on_my_way' },
      { providers, now: () => clock },
    );
    const sentBefore = providers.messaging.sent.length;
    expect((await sheetOf(job.jobId)).cancel).toBeNull();

    const refused = await cancel(job.jobId);
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'not_cancellable' }]);
    expect(asked).toEqual([]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: 0 });
    expect(await stageOf(job.jobId)).toEqual({ stage: 'in_progress', closed: false });
    expect(providers.messaging.sent).toHaveLength(sentBefore);
    expect(await queuedNotices(job.jobId)).toEqual([]);

    await inside((scope) =>
      transitionJobStage(scope, {
        jobId: job.jobId,
        to: 'done',
        by: TEST,
        evidence: `test_done:${job.jobId}`,
        at: clock,
      }),
    );
    expect((await sheetOf(job.jobId)).cancel).toBeNull();
    const over = await cancel(job.jobId);
    expect([over.status, await over.json()]).toEqual([409, { error: 'not_cancellable' }]);
    expect(asked).toEqual([]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: 0 });
    expect(await stageOf(job.jobId)).toEqual({ stage: 'done', closed: false });
    expect(providers.messaging.sent).toHaveLength(sentBefore);
    expect(await queuedNotices(job.jobId)).toEqual([]);
  });

  // Intent: HAO-453 review, the refund is taken back from this job's own payment, for this business.
  it('takes the refund back from this job’s own payment, beside another the same customer paid for', async () => {
    const first = await booked();
    const job = await booked({ alongside: first });

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });

    expect(asked).toEqual([
      expect.objectContaining({
        businessId: seeded.first.businessId,
        jobId: job.jobId,
        amountPence: job.paidPence,
        paymentReferences: [job.reference],
      }),
    ]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await clearing(first.jobId)).toEqual({ taken: first.paidPence, givenBack: 0 });
  });

  // Intent: HAO-453 review, a job we cancelled is not shown as owing the rest of its price, while what
  // she paid and was given back on it stays, and her other job still owes its balance.
  it('shows nothing left to pay on the job we cancelled, and her other job’s balance still owed', async () => {
    const first = await booked();
    const job = await booked({ alongside: first });
    await cancelled(job.jobId);

    const response = await app.request(
      `${API}${API_ROUTES.deskCustomer.path.replace(':partyId', job.customer)}`,
      { headers: as('ben') },
    );
    expect(response.status).toBe(200);
    const view = DeskCustomerView.parse(await response.json());
    const invoiceOf = (jobId: string) => view.invoices.find((row) => row.jobId === jobId)!;
    const balance = invoiceOf(first.jobId).totalPence - first.paidPence;
    expect(balance).toBeGreaterThan(0);
    expect(invoiceOf(first.jobId)).toMatchObject({
      status: 'open',
      paidPence: first.paidPence,
      leftPence: balance,
    });
    expect(invoiceOf(job.jobId)).toMatchObject({
      status: 'open',
      paidPence: job.paidPence,
      refundedPence: job.paidPence,
      leftPence: 0,
    });
    expect(view.money).toEqual({ owedPence: balance, paidPence: first.paidPence + job.paidPence });
    const paidVersion = (jobId: string) => view.quotes.find((row) => row.jobId === jobId && row.paid)!;
    expect(paidVersion(first.jobId).invoice).toMatchObject({
      paidPence: first.paidPence,
      leftPence: balance,
    });
    expect(paidVersion(job.jobId).invoice).toMatchObject({ paidPence: job.paidPence, leftPence: 0 });
    expect((await sheetOf(first.jobId)).desk).toMatchObject({ leftPence: balance });
    expect((await sheetOf(job.jobId)).desk).toMatchObject({
      paidPence: job.paidPence,
      refundedPence: job.paidPence,
      leftPence: 0,
    });
  });

  // Intent: HAO-453 review, a refund given before the cancel is not given back twice, and the
  // customer is told only the rest is coming.
  it('gives back only the rest of what she paid after a refund Ben gave before, and tells her so', async () => {
    const job = await booked();
    const part = 1_000;
    expect((await refundOnHisSay(job.jobId, part)).refunded.status).toBe(200);
    expect((await sheetOf(job.jobId)).cancel).toEqual({
      refundPence: job.paidPence - part,
      refundedPence: part,
    });

    expect(await cancelled(job.jobId)).toEqual({
      jobId: job.jobId,
      refund: 'refunded',
      refundPence: job.paidPence - part,
    });

    expect(asked.map((each) => each.amountPence)).toEqual([part, job.paidPence - part]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(toHer().map((message) => message.body)).toEqual([
      `We're sorry: we have had to cancel your booking for ${TITLE} on Wednesday 7 October. As the Handy Guarantee promises, we are refunding the rest of what you paid, ${pounds(job.paidPence - part)}, to the card you paid with. It can take 5 to 10 working days to reach you.`,
    ]);
  });

  it('gives back nothing more, and says nothing of money, once everything she paid went back before', async () => {
    const job = await booked();
    expect((await refundOnHisSay(job.jobId, job.paidPence)).refunded.status).toBe(200);
    expect((await sheetOf(job.jobId)).cancel).toEqual({ refundPence: 0, refundedPence: job.paidPence });

    expect(await cancelled(job.jobId)).toEqual({
      jobId: job.jobId,
      refund: 'already_refunded',
      refundPence: 0,
    });

    expect(asked.map((each) => each.amountPence)).toEqual([job.paidPence]);
    expect(await refundCards(job.jobId)).toEqual([]);
    expect(toHer().map((message) => message.body)).toEqual([
      `We're sorry: we have had to cancel your booking for ${TITLE} on Wednesday 7 October.`,
    ]);
  });

  // Intent: HAO-453 review, a refund still out with the provider when the job is cancelled is not
  // given back a second time: the cancel's refund waits for it, then gives back what is left.
  it('waits while a refund Ben gave is still out with the provider, then gives back only what is left', async () => {
    const job = await booked();
    const part = 1_000;
    refundsPending = true;
    const goodwill = await refundOnHisSay(job.jobId, part);
    expect([goodwill.refunded.status, await goodwill.refunded.json()]).toEqual([
      502,
      { error: 'refund_failed' },
    ]);

    expect(await cancelled(job.jobId)).toEqual({
      jobId: job.jobId,
      refund: 'on_your_list',
      refundPence: 0,
    });
    // Nothing more is asked of the provider while it may still give back the first.
    expect(asked.map((each) => each.amountPence)).toEqual([part]);
    const owed = (await refundCards(job.jobId)).find((card) => card.id !== goodwill.id);
    expect(owed).toMatchObject({
      guarantee: true,
      amountPence: job.paidPence,
      refundFailed: 'earlier_refund_outstanding',
    });
    const early = await resolve(owed!.id, 'refunded');
    expect([early.status, await early.json()]).toEqual([502, { error: 'refund_failed' }]);
    expect(asked).toHaveLength(1);

    expect(await refundGoesThrough(asked[0]!, job)).toEqual({ ok: true, outcome: 'refunded' });
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: part });
    // Its card now shows what is left to give back, not what was owed when it was raised.
    expect(await refundCards(job.jobId)).toEqual([
      expect.objectContaining({ id: owed!.id, amountPence: job.paidPence - part }),
    ]);

    expect((await resolve(owed!.id, 'refunded')).status).toBe(200);
    expect(asked.map((each) => each.amountPence)).toEqual([part, job.paidPence - part]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
  });

  // Intent: HAO-1774 part effect-keys. A refund is one effect under one key: an answer lost after the
  // provider made the refund is held on Ben's list, and his press asks the provider what it holds under
  // that key, never for the money again, so the refund goes back once.
  it('holds a refund whose answer was lost on Ben’s list, and his press finds that same refund, given back once', async () => {
    const job = await booked();
    replyLost = true;
    const effects = () =>
      t.admin<{
        effect_key: string;
        kind: 'refund';
        state: string;
        submissions: number;
        provider_reference: string | null;
      }>(
        `select effect_key, kind, state, submissions, provider_reference from effect_intents
          where business_id = $1 and kind = 'refund' and subject_ref = $2`,
        [seeded.first.businessId, `job:${job.jobId}`],
      );

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'on_your_list', refundPence: 0 });
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: 0 });
    const [card] = await refundCards(job.jobId);
    expect(card).toMatchObject({
      amountPence: job.paidPence,
      guarantee: true,
      refundFailed: 'refund_pending',
    });
    expect(await effects()).toEqual([
      expect.objectContaining({ state: 'submitted_unknown', submissions: 1, provider_reference: null }),
    ]);

    expect((await resolve(card!.id, 'refunded')).status).toBe(200);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
    const [done] = await effects();
    expect(done).toMatchObject({ state: 'confirmed', submissions: 1 });
    expect(done!.provider_reference).toMatch(/^fake_re_/);
    // The cancel asked the provider for the refund once; Ben's press only read it back.
    expect(fake.createCalls()).toEqual([{ kind: 'refund', effectKey: done!.effect_key }]);
    expect(
      duplicatedEffect(
        (await effects()).map((row) => ({
          effectKey: row.effect_key,
          kind: row.kind,
          submissions: row.submissions,
        })),
        fake.createCalls(),
      ),
    ).toEqual([]);
  });

  // HAO-1774 part effect-keys: the Handy Guarantee gives the whole payment back. A cancel's refund the
  // provider made only in part, and will make no more of, has what went back posted, and Ben's press
  // sends the rest once, as a new refund of what is left.
  it('sends the rest once when the provider gave back only part of the cancel’s refund, and closes the card refunded', async () => {
    const job = await booked();
    fake.refundInPart(2_500);
    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'on_your_list', refundPence: 0 });
    const [card] = await refundCards(job.jobId);
    expect(card).toMatchObject({
      amountPence: job.paidPence,
      guarantee: true,
      refundFailed: 'refund_pending',
    });

    // Five minutes on, the part is final: nothing more will be made under that refund's key.
    fake.refundInPart(null);
    clock = new Date(clock.getTime() + 5 * 60_000);
    expect((await resolve(card!.id, 'refunded')).status).toBe(200);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
    expect(asked.map((request) => request.amountPence)).toEqual([job.paidPence, job.paidPence - 2_500]);
    // Each refund was asked of the provider once, under its own key.
    const created = fake.createCalls();
    expect(created).toHaveLength(2);
    expect(new Set(created.map((call) => call.effectKey)).size).toBe(2);
  });

  // Intent: HAO-453 review, a refund Ben asked the provider for, whose answer has not come, may still
  // go through: its card is not put away meanwhile, and the cancel's refund waits for it, then gives
  // back only what is left instead of asking again for all of it.
  it('keeps a refund the provider has not answered on the list, and the cancel’s refund waits for it', async () => {
    const job = await booked();
    const part = 1_000;
    const id = await refundCard(job.jobId, part);
    let answer!: () => void;
    const reached = new Promise<void>((reach) => {
      paused = { reached: reach, answer: new Promise<void>((go) => (answer = go)) };
    });
    const goodwill = resolve(id, 'refunded');
    await reached;

    const declined = await resolve(id, 'declined', 'Not refunding this one.');
    expect([declined.status, await declined.json()]).toEqual([400, { error: 'bad_request' }]);
    expect(await cancelled(job.jobId)).toEqual({ jobId: job.jobId, refund: 'on_your_list', refundPence: 0 });
    expect(asked.map((each) => each.amountPence)).toEqual([part]);

    answer();
    expect((await goodwill).status).toBe(200);
    const [owed, ...others] = await refundCards(job.jobId);
    expect(others).toEqual([]);
    expect(owed).toMatchObject({
      guarantee: true,
      amountPence: job.paidPence - part,
      refundFailed: 'earlier_refund_outstanding',
    });
    expect((await resolve(owed!.id, 'refunded')).status).toBe(200);
    expect(asked.map((each) => each.amountPence)).toEqual([part, job.paidPence - part]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
  });

  // Intent: HAO-453 review, a complaint's refund the provider has not answered keeps the amount it
  // asked, which Ben's queue shows: a press from another session for another amount, which would hand
  // the complaint to the founder, is refused, and the cancel's refund gives back only what that first
  // refund left.
  it('holds a complaint’s unanswered refund to its amount, and the cancel gives back only the rest', async () => {
    const job = await booked();
    const part = 1_000;
    const most = job.paidPence - part;
    expect(most).toBeGreaterThan(part);
    await inside((scope) => setRefundLimit(scope, { pence: part, by: TEST }));
    const subjectId = randomUUID();
    await inside((scope) => raiseComplaint(scope, { jobId: job.jobId, subjectId, by: TEST }));
    const refundIt = (amountPence: number, note: string) =>
      app.request(
        `${API}${API_ROUTES.resolveException.path.replace(':exceptionId', exceptionKey.complaint(subjectId))}`,
        {
          method: 'POST',
          body: JSON.stringify({ resolution: 'refunded', amountPence, note }),
          headers: as('ben'),
        },
      );
    let answer!: () => void;
    const reached = new Promise<void>((reach) => {
      paused = { reached: reach, answer: new Promise<void>((go) => (answer = go)) };
    });
    const first = refundIt(part, 'Refunding the part the customer was not happy with.');
    await reached;
    // His queue shows the refund out as one that may still go back, for its amount.
    const complaints = (await inside((scope) => exceptionsQueue(scope, clock))).items.filter(
      (item) => item.kind === 'complaint' && item.job?.jobId === job.jobId,
    );
    expect(complaints).toEqual([expect.objectContaining({ pendingPence: part })]);

    const other = await refundIt(most, 'Refunding most of it instead.');
    expect([other.status, await other.json()]).toEqual([400, { error: 'bad_request' }]);
    expect(await refundCards(job.jobId)).toEqual([]);
    expect(await cancelled(job.jobId)).toEqual({ jobId: job.jobId, refund: 'on_your_list', refundPence: 0 });
    expect(asked.map((each) => each.amountPence)).toEqual([part]);

    answer();
    expect((await first).status).toBe(200);
    const [owed, ...others] = await refundCards(job.jobId);
    expect(others).toEqual([]);
    expect(owed).toMatchObject({ guarantee: true, amountPence: most, assignee: 'desk' });
    expect((await resolve(owed!.id, 'refunded')).status).toBe(200);
    expect(asked.map((each) => each.amountPence)).toEqual([part, most]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
  });

  // Intent: HAO-453 review, a complaint's refund asked before attempts kept their amount, whose answer
  // never came, names no amount to check a press against: a press past Ben's limit is refused rather
  // than sent under it or handed to the founder. HAO-1848's review: such an attempt names no payments
  // either, so a press within the limit asks nothing under it, and the card keeps it and its reason.
  it('holds a complaint’s unanswered refund that kept no amount: past his limit it is refused, within it nothing is asked', async () => {
    const job = await booked();
    const part = 1_000;
    await inside((scope) => setRefundLimit(scope, { pence: part, by: TEST }));
    const subjectId = randomUUID();
    const key = exceptionKey.complaint(subjectId);
    await inside((scope) => raiseComplaint(scope, { jobId: job.jobId, subjectId, by: TEST }));
    // The attempt as the desk recorded one before it kept the amount: its key and reason alone, in the
    // card's context, with its event.
    const attempt = await inside(async (scope) => {
      const card = (await openException(scope, key))!;
      const recorded = await refundAttemptKey(scope, card.id);
      await scope.tx
        .update(schema.exceptions)
        .set({ context: { ...card.context, refundAttempt: { key: recorded, reason: 'complaint' } } })
        .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, card.id)));
      await appendEvent(scope, {
        type: 'exception.refund_requested',
        actor: TEST,
        subjectId: card.id,
        payload: { attempt: recorded, refundReason: 'complaint' },
        idempotencyKey: `exception.refund_requested:${recorded}`,
        occurredAt: clock,
        jobId: job.jobId,
      });
      return recorded;
    });
    const refundIt = (amountPence: number) =>
      app.request(`${API}${API_ROUTES.resolveException.path.replace(':exceptionId', key)}`, {
        method: 'POST',
        body: JSON.stringify({ resolution: 'refunded', amountPence, note: 'Refunding the customer.' }),
        headers: as('ben'),
      });

    const past = await refundIt(job.paidPence);
    expect([past.status, await past.json()]).toEqual([400, { error: 'bad_request' }]);
    expect(asked).toEqual([]);
    expect(await refundCards(job.jobId)).toEqual([]);
    expect(await openCards(job.jobId)).toEqual([{ kind: 'complaint', reason: 'complaint' }]);

    const within = await refundIt(part);
    expect([within.status, await within.json()]).toEqual([502, { error: 'refund_failed' }]);
    expect(asked).toEqual([]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: 0 });
    expect(await openCards(job.jobId)).toEqual([{ kind: 'complaint', reason: 'complaint' }]);
    expect(
      await t.admin(`select context->'refundAttempt' as attempt from exceptions where public_key = $1`, [
        key,
      ]),
    ).toEqual([{ attempt: { key: attempt, reason: 'complaint' } }]);
  });

  // Intent: HAO-1774 part effect-keys, only the caller that claims a refund's key asks the provider. It
  // replaces HAO-453's check at this door that a late refusal of an older try does not wipe a newer one,
  // which a second press can no longer make while the first holds the key; the desk's own guard against
  // that stale answer is read in packages/desk's refund-attempts test.
  it('asks the provider once when a second press comes while the first is out, and the cancel’s refund waits for it', async () => {
    const job = await booked();
    const part = 1_000;
    const card = await refundCard(job.jobId, part);
    let answer!: () => void;
    const reached = new Promise<void>((reach) => {
      paused = { reached: reach, answer: new Promise<void>((go) => (answer = go)) };
    });
    const first = resolve(card, 'refunded');
    await reached;
    // Another session presses while the first holds the key: it asks the provider nothing, and the card says why.
    expect((await resolve(card, 'refunded')).status).toBe(502);
    expect(asked.map((each) => each.amountPence)).toEqual([part]);
    expect(await refundCards(job.jobId)).toEqual([
      expect.objectContaining({ id: card, pendingPence: part, refundFailed: 'refund_pending' }),
    ]);
    expect(await cancelled(job.jobId)).toEqual({ jobId: job.jobId, refund: 'on_your_list', refundPence: 0 });

    answer();
    expect((await first).status).toBe(200);
    expect(asked.map((each) => each.amountPence)).toEqual([part]);
    expect(fake.createCalls()).toHaveLength(1);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: part });
  });

  // Intent: HAO-453 review, a refund settles on its own card: once that card has closed, a new card
  // raised under the same name, for another refund, is closed neither by the press that asked for the
  // first nor by the provider telling of it again.
  it('closes only the card a refund was asked on, never a newer card raised under its name', async () => {
    const job = await booked();
    const part = 1_000;
    const card = await refundCard(job.jobId, part);
    let answer!: () => void;
    const reached = new Promise<void>((reach) => {
      paused = { reached: reach, answer: new Promise<void>((go) => (answer = go)) };
    });
    const first = resolve(card, 'refunded');
    await reached;
    // The provider tells of it before the press hears back, which closes its card.
    expect(await refundGoesThrough(asked[0]!, job)).toEqual({ ok: true, outcome: 'refunded' });
    expect(await refundCards(job.jobId)).toEqual([]);
    // Ben asks for the same amount again, which raises a new card under the same name.
    expect(await refundCard(job.jobId, part)).toBe(card);

    answer();
    expect((await first).status).toBe(200);
    expect(await refundCards(job.jobId)).toEqual([expect.objectContaining({ id: card, amountPence: part })]);
    expect(await refundGoesThrough(asked[0]!, job)).toEqual({ ok: true, outcome: 'already_refunded' });
    expect(await refundCards(job.jobId)).toEqual([expect.objectContaining({ id: card, amountPence: part })]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: part });
  });

  // Intent: HAO-453 review, a job named at more length than a text's slot allows, or over two lines,
  // is cancelled with both the paying customer and the tenant told, the job then going unnamed.
  it.each([
    [
      'too long for a text',
      'Fix the dripping kitchen tap, put up three shelves in the back bedroom, ease the sticking back door and look at the loft hatch',
    ],
    ['over two lines', 'Fix the tap\nand put up shelves'],
  ])('tells the customer and her tenant of a cancel when the job’s name is %s', async (_, title) => {
    const job = await booked({ title });
    const tenantPhone = '+447700900653';
    const tenant = await seedFixtureCustomer(t.db, seeded.first, 'Tia Tenant');
    await inside(async (scope) => {
      await addIdentifier(scope, {
        partyId: tenant,
        address: { kind: 'phone_e164', value: tenantPhone },
        source: 'test',
        by: TEST,
      });
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: tenant })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: TEST,
        subjectId: job.jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `job-cancel-test:tenant:${job.jobId}`,
        jobId: job.jobId,
      });
    });

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });

    expect(toHer().map((message) => [message.channel, message.body])).toEqual([
      [
        'sms',
        `We're sorry: we have had to cancel your booking on Wednesday 7 October. As the Handy Guarantee promises, we are refunding everything you paid, ${pounds(job.paidPence)}, to the card you paid with. It can take 5 to 10 working days to reach you.`,
      ],
    ]);
    expect(
      providers.messaging.sent
        .filter((message) => message.to.endsWith(tenantPhone))
        .map((message) => [message.channel, message.body]),
    ).toEqual([['sms', "We're sorry: we have had to cancel the visit on Wednesday 7 October."]]);
    expect((await openCards(job.jobId)).filter((card) => card.kind === 'message_unsent')).toEqual([]);
  });

  // Intent: HAO-453 review, a refusal of her message reaches Ben's list even when the try that met it
  // stopped before the list got it, and one Ben has dealt with is not put back on it.
  it('puts a refused message on his list once, though the try that met the refusal stopped short', async () => {
    const job = await booked();
    const unsent = async () =>
      (await inside((scope) => exceptionsQueue(scope, clock))).items.filter(
        (item) => item.kind === 'message_unsent' && item.job?.jobId === job.jobId,
      );
    // She has asked not to be messaged.
    await inside(async (scope) => {
      const [phone] = await scope.tx
        .select({ id: schema.partyIdentifiers.id })
        .from(schema.partyIdentifiers)
        .where(
          and(
            eq(schema.partyIdentifiers.businessId, scope.businessId),
            eq(schema.partyIdentifiers.partyId, job.customer),
          ),
        );
      await recordOptOut(scope, { identifierId: phone!.id, partyId: job.customer, scope: 'all', by: TEST });
    });
    // The cancel commits, and the desk's first try at her message is refused at the gate; that try
    // stops there, before the refusal reaches his list.
    const ben = (await inside((scope) => loadPrincipal(scope, seeded.first.parties.operator)))!;
    const { notice } = await inside((scope) => cancelJob(scope, { jobId: job.jobId, by: ben }, clock));
    const first = await sendJobNotice(
      t.db,
      seeded.first,
      {
        toPartyId: job.customer,
        jobId: job.jobId,
        preparedThrough: await inside((scope) => customerInputSequence(scope, job.customer)),
        body: cancelWords(notice, 'payer'),
        idempotencyKey: slotKey(`job.cancelled:${job.jobId}:payer`, 0),
      },
      { providers, now: () => clock },
    );
    expect(first).toMatchObject({ outcome: 'refused', reason: 'opted_out' });
    expect(await unsent()).toEqual([]);

    // The queued message meets the same refusal, and puts it on his list.
    const [queued] = await queuedMessage(job.jobId);
    expect(await retell(queued!)).toBe('refused');
    const [card, ...more] = await unsent();
    expect(more).toEqual([]);
    expect(card).toMatchObject({ reason: 'job_cancelled_opted_out' });

    // Ben tells her himself; the queued message, run again, does not put it back.
    expect((await resolve(card!.id, 'sent')).status).toBe(200);
    expect(await retell(queued!)).toBe('refused');
    expect(await unsent()).toEqual([]);
    expect(toHer()).toEqual([]);
  });

  // Intent: HAO-453 review, the customer's message goes even when the first try at sending it fails.
  it('sends her message from the queue when it cannot go at once, once', async () => {
    const job = await booked();
    suspended = true;

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });
    expect(toHer()).toEqual([]);
    const [queued, ...more] = await queuedMessage(job.jobId);
    expect(more).toEqual([]);
    expect(queued).toEqual({
      jobId: job.jobId,
      refundPence: job.paidPence,
      refundedBefore: false,
      booked: { days: [WED], slot: 'am' },
    });

    suspended = false;
    clock = new Date(NOW.getTime() + JOB_CANCELLED_RETRY_DELAY_MS);
    expect(await retell(queued!)).toBe('sent');
    expect(await retell(queued!)).toBe('sent');
    expect(toHer().map((message) => message.body)).toEqual([
      `We're sorry: we have had to cancel your booking for ${TITLE} on Wednesday 7 October. As the Handy Guarantee promises, we are refunding everything you paid, ${pounds(job.paidPence)}, to the card you paid with. It can take 5 to 10 working days to reach you.`,
    ]);
  });

  // Intent: HAO-453 review, a cancelled job's quote page says it is off and offers no day.
  it('shows her quote page as cancelled, with nothing to pay, pick or book', async () => {
    const job = await booked();
    await cancelled(job.jobId);

    const response = await app.request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', job.token)}`);
    expect(response.status).toBe(200);
    const view = QuotePageView.parse(await response.json());
    expect(view).toMatchObject({
      state: 'unavailable',
      quote: null,
      dates: [],
      checkout: null,
      booking: null,
      cancelled: { paid: true },
    });
    expect(view.pickDay).toBeUndefined();
  });

  // Intent: HAO-453 review, nobody is asked to place or move the day of a job that is not going ahead.
  it('clears the cards about placing or moving its day, or its address, and a move asked before it asks nobody', async () => {
    const job = await booked();
    const [standing] = await bookingsOf(job.jobId);
    const [version] = await t.admin<{ id: string }>(
      `select v.id from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
        where v.business_id = $1 and q.job_id = $2`,
      [seeded.first.businessId, job.jobId],
    );
    await inside(async (scope) => {
      await raiseDateClash(scope, { jobId: job.jobId, bookingId: standing!.id, by: TEST, at: clock });
      await raiseLateNoDay(scope, {
        jobId: job.jobId,
        bookingId: standing!.id,
        day: WED,
        by: TEST,
        at: clock,
      });
      await raiseNoBookableDates(scope, { jobId: job.jobId, versionId: version!.id, by: TEST, at: clock });
      await raiseBookingChange(scope, {
        conversationId: seeded.first.conversationId,
        jobId: job.jobId,
        by: TEST,
        at: clock,
      });
      await raiseAddressMissing(scope, { jobId: job.jobId, by: TEST, at: clock });
      await raiseAddressOutsideQuote(scope, { jobId: job.jobId, by: TEST, at: clock });
    });
    expect(await openCards(job.jobId)).toEqual([
      { kind: 'held', reason: 'address_missing' },
      { kind: 'held', reason: 'address_outside_quote' },
      { kind: 'held', reason: 'booking_change' },
      { kind: 'held', reason: 'date_clash' },
      { kind: 'held', reason: 'late_no_day' },
      { kind: 'held', reason: 'no_bookable_dates' },
    ]);

    await cancelled(job.jobId);
    expect(await openCards(job.jobId)).toEqual([]);

    // Her ask to move the day, queued before the cancel, run as the worker runs it.
    const moved = await runDayMove(
      t.db,
      seeded.first,
      { jobId: job.jobId, reason: 'booking_change', subjectId: seeded.first.inboundTurnId },
      { gate: { providers }, now: clock },
    );
    expect(moved).toEqual({ outcome: 'skipped', reason: 'job_over' });
    expect(await openCards(job.jobId)).toEqual([]);
    expect(toHer()).toHaveLength(1);
  });

  // Intent: HAO-453 review, money held unallocated on the job goes back with the cancel's refund, and
  // nobody is then asked to place it; while the provider has not confirmed that refund, it is asked.
  it.each([
    ['at once', false],
    ['when the provider confirms it later', true],
  ])(
    'closes the card to place money she paid twice once the cancel’s refund gave it back, %s',
    async (_, later) => {
      const { job, first, second } = await paidTwice();
      expect(await placing(job.jobId)).toEqual([expect.not.objectContaining({ returned: true })]);
      refundsPending = later;

      const result = await cancelled(job.jobId);

      expect(asked).toEqual([
        expect.objectContaining({
          amountPence: job.paidPence,
          paymentReferences: expect.arrayContaining([first, second]),
        }),
      ]);
      if (later) {
        expect(result).toMatchObject({ refund: 'on_your_list', refundPence: 0 });
        // Not given back yet: the card to place it stays.
        expect(await placing(job.jobId)).toHaveLength(1);
        expect(await refundGoesThrough(asked[0]!, job)).toEqual({ ok: true, outcome: 'refunded' });
      } else expect(result).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });
      expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
      expect(await placing(job.jobId)).toEqual([]);
      expect(await refundCards(job.jobId)).toEqual([]);
    },
  );

  // Intent: HAO-453 review, once a refund Ben gave returned everything she paid, money held unallocated
  // included, nobody is asked to place that money: whether it settled before the cancel, which then
  // owes nothing, or while the cancel's refund waited for it, which then has nothing left to give.
  it.each([
    ['before the cancel', false],
    ['while the cancel’s refund waits for it', true],
  ])(
    'closes the card to place money she paid twice once a refund Ben gave returned it all, %s',
    async (_, waiting) => {
      const { job } = await paidTwice();
      refundsPending = waiting;
      const goodwill = await refundOnHisSay(job.jobId, job.paidPence);
      expect(goodwill.refunded.status).toBe(waiting ? 502 : 200);

      expect(await cancelled(job.jobId)).toEqual({
        jobId: job.jobId,
        refund: waiting ? 'on_your_list' : 'already_refunded',
        refundPence: 0,
      });
      if (waiting) {
        expect(await refundGoesThrough(asked[0]!, job)).toEqual({ ok: true, outcome: 'refunded' });
        const [owed, ...others] = await refundCards(job.jobId);
        expect(others).toEqual([]);
        expect(owed).toMatchObject({ guarantee: true, amountPence: 0 });
        expect((await resolve(owed!.id, 'refunded')).status).toBe(200);
      }

      expect(asked.map((each) => each.amountPence)).toEqual([job.paidPence]);
      expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
      expect(await placing(job.jobId)).toEqual([]);
      expect(await refundCards(job.jobId)).toEqual([]);
    },
  );

  // Intent: HAO-453 review, money paid for a version of the quote whose scope has changed since is held
  // for a scope check as well as placing: once the cancel's refund gave it back, its card stays for
  // that check and asks only for it, and while the money is held it is not shown as given back.
  it('keeps a card for money paid on an older scope once the cancel’s refund gave it back, for the scope check alone', async () => {
    const { job, first, heldPence } = await paidTwice({ olderScope: true });
    const [held] = await placing(job.jobId);
    expect(held).toMatchObject({ amountPence: heldPence, needsScopeReview: true });
    expect(held).not.toHaveProperty('returned');

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });

    expect(asked).toEqual([
      expect.objectContaining({
        amountPence: job.paidPence,
        paymentReferences: expect.arrayContaining([first]),
      }),
    ]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await placing(job.jobId)).toEqual([
      expect.objectContaining({ amountPence: heldPence, needsScopeReview: true, returned: true }),
    ]);
  });

  // Intent: HAO-453 review, the provider telling of her payment again after the cancel books nothing.
  it('books nothing when the provider tells of her payment again after the cancel', async () => {
    const job = await booked();
    await cancelled(job.jobId);

    expect(await paymentToldAgain(job)).toEqual({ ok: true, outcome: 'already_settled' });

    expect(await stageOf(job.jobId)).toEqual({ stage: 'cancelled', closed: true });
    expect((await bookingsOf(job.jobId)).map((booking) => booking.status)).toEqual(['released']);
    expect(await openCards(job.jobId)).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(toHer()).toHaveLength(1);
  });

  // Intent: HAO-453 review, the handyman is told the day he was booked for, not a move still asked.
  it('tells the handyman the day he was booked for while a move to another was still being asked', async () => {
    const job = await booked();
    await inside((scope) =>
      holdDateChange(scope, { jobId: job.jobId, day: '2026-10-08', slot: 'pm', by: TEST }, clock),
    );
    expect((await bookingsOf(job.jobId)).map((booking) => booking.status)).toEqual(['confirmed', 'held']);

    await cancelled(job.jobId);
    expect((await bookingsOf(job.jobId)).map((booking) => booking.released_reason)).toEqual([
      'job_cancelled',
      'job_cancelled',
    ]);

    const [notice] = await queuedNotices(job.jobId);
    await hisWindowOpen();
    expect(
      await notifyHandyman(
        t.db,
        seeded.first,
        {
          jobId: job.jobId,
          contractorPartyId: notice!.payload.contractorPartyId,
          kind: 'job_cancelled',
          idempotencyKey: `handyman.job_cancelled:${notice!.payload.subjectId}`,
        },
        { providers, now: () => clock },
      ),
    ).toMatchObject({ outcome: 'sent' });
    expect(toHim().map((message) => message.body)).toEqual([
      expect.stringMatching(
        /^A job of yours has been cancelled\. You do not need to go on Wednesday 7 October, morning\. /,
      ),
    ]);
  });
});
