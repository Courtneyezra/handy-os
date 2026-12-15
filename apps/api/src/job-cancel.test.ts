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
import { notifyHandyman, receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  CancelJobResult,
  JobSheet,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { setRefundLimit, transitionJobStage } from '@handy-os/desk';
import { addIdentifier, createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
  type PaymentProvider,
  type RefundRequest,
} from '@handy-os/money';
import { assignLead, reportProgress } from '@handy-os/orchestration';
import { addTestJob, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { setQuotingSetting } from '@handy-os/quoting';
import { recordImportedBooking } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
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
let providers: FakeProviders;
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
  const payments: PaymentProvider = {
    ...fake,
    refundPayment: (request) => {
      asked.push(request);
      return fake.refundPayment(request);
    },
  };
  providers = createFakeProviders();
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
    notices: { providers, now: () => clock },
    providers,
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

interface Booked {
  jobId: string;
  /** Sam, who holds the job and its Wednesday morning, and signs in as `sam`. */
  sam: string;
  /** What the payment provider took from the customer. */
  paidPence: number;
}

/**
 * A job the customer booked for Wednesday morning with Sam, paying the deposit on the quote page;
 * with `gift`, taking a welcome gift on the way, which the business gives and nobody pays for.
 */
async function booked(options: { gift?: boolean } = {}): Promise<Booked> {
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
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, customer });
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
    slot: 'am',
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
  return { jobId: fixture.jobId, sam, paidPence: paid.amountPence };
}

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
const refundCards = async (jobId: string) =>
  (await inside((scope) => exceptionsQueue(scope, clock))).items.filter(
    (item) => item.kind === 'refund' && item.job?.jobId === jobId,
  );
const toHer = () => providers.messaging.sent.filter((message) => message.to.endsWith(HER_PHONE));
const toHim = () => providers.messaging.sent.filter((message) => message.to.endsWith(HIS_PHONE));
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

describe('Ben cancels a booked job before its work starts', () => {
  it('frees his day, refunds everything paid at once, and tells the customer and the handyman, once', async () => {
    const job = await booked();
    expect(job.paidPence).toBeGreaterThan(0);
    expect((await sheetOf(job.jobId)).cancel).toEqual({ refundPence: job.paidPence });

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

    // The customer: one text, with what is coming back to her card.
    expect(toHer().map((message) => [message.channel, message.body])).toEqual([
      [
        'sms',
        `We're sorry: we have had to cancel your booking for ${TITLE} on Wednesday 7 October. As the Handy Guarantee promises, we are refunding everything you paid, ${pounds(job.paidPence)}, to the card you paid with. It can take 5 to 10 working days to reach you.`,
      ],
    ]);

    // The handyman: one notice queued, sent as the worker sends it although he no longer holds the job.
    // He has written on WhatsApp today, so the notice goes in his open window.
    await receiveMessage(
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

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });

    expect(asked.map((request) => request.amountPence)).toEqual([job.paidPence]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
  });

  it('refunds past the business’s refund limit at once, with nothing for the founder', async () => {
    await inside((scope) => setRefundLimit(scope, { pence: 0, by: TEST }));
    const job = await booked();

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'refunded', refundPence: job.paidPence });

    expect(asked.map((request) => request.amountPence)).toEqual([job.paidPence]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
  });

  it('keeps the cancel when the provider refuses the refund, and Ben refunds it once from his list', async () => {
    // Past the limit too: the card stays Ben's, as the cancel's refund always is.
    await inside((scope) => setRefundLimit(scope, { pence: 0, by: TEST }));
    const job = await booked();
    fake.failRefunds('insufficient_funds');

    expect(await cancelled(job.jobId)).toMatchObject({ refund: 'on_your_list', refundPence: job.paidPence });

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
    });

    fake.failRefunds(null);
    const retried = await app.request(
      `${API}${API_ROUTES.resolveException.path.replace(':exceptionId', card!.id)}`,
      { method: 'POST', body: JSON.stringify({ resolution: 'refunded' }), headers: as('ben') },
    );
    expect(retried.status).toBe(200);
    expect(asked.map((request) => request.amountPence)).toEqual([job.paidPence, job.paidPence]);
    expect(await clearing(job.jobId)).toEqual({ taken: job.paidPence, givenBack: job.paidPence });
    expect(await refundCards(job.jobId)).toEqual([]);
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
    expect((await sheetOf(jobId)).cancel).toEqual({ refundPence: 0 });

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
});
