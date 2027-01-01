/**
 * The money skill matches money that paid for nothing to the refund Ben signs. Intent: HAO-1848, "land
 * the money skill's resolution of unallocated_payment ... A refund ... stay[s] never-agentic. Each needs
 * its own acceptance list, test and approve-level tool."
 *
 * A customer pays twice: her first payment is told of after her second booked the job, so it is held
 * unallocated on the job. The worker's pass (`matchHeldPayments`) runs as the worker runs it, and Ben
 * answers the refund card through `POST /v1/desk/exceptions/:exceptionId/resolve`. An embedded
 * Postgres, the fake payment provider and fake channels: nothing is sent to anybody, and everyone here
 * is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  CancelJobResult,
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
import { createCaseFile, demoteAction, raiseRefund } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { addIdentifier, createStubAuthProvider } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  signFakeWebhook,
  type FakePaymentProvider,
  type PaymentProvider,
  type RefundRequest,
} from '@handy-os/money';
import { matchHeldPayments } from '@handy-os/orchestration';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { and, eq, sql } from 'drizzle-orm';
import { createApp } from './app';
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { exceptionsQueue } from './views/desk';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_held_payment_test_only';
const WED = '2026-10-07';
const TEST = systemActor('held-payment-test');
const HER_PHONE = '+447700900661';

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
let app: ReturnType<typeof createApp>;
let reset: () => Promise<void>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // The customer's home is on the map, so the booking has somewhere to measure from.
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
  telling = null;
  const payments: PaymentProvider = {
    ...fake,
    refundPayment: async (request) => {
      asked.push(request);
      const refund = await fake.refundPayment(request);
      return refundsPending ? { ...refund, status: 'pending', succeededAt: null } : refund;
    },
    readWebhook: (delivery) => {
      const event = fake.readWebhook(delivery);
      if (!telling || !event || event === 'ignored') return event;
      return { ...event, type: 'payment.refunded', refundRequest: telling };
    },
  };
  const providers = createFakeProviders();
  app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        ben: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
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
/** Ben, signed in to the desk. */
const headers = () => ({
  authorization: 'Bearer ben',
  [BUSINESS_HEADER]: seeded.first.businessId,
  'content-type': 'application/json',
});

const tell = async (reference: string) => {
  const delivery = fake.webhookFor(reference, SECRET, clock);
  const response = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(response.status).toBe(200);
  return response.json();
};

/**
 * A job she paid for twice: she pays with half a minute of the page's window to spare, the provider's
 * news of it is slow, and once the window has passed she pays again. The second payment books the job;
 * the first, told of after it, is held unallocated on the job. With `olderScope`, the job's scope
 * changed before the first was told of, so it is held for a scope check as well. With `once`, she pays
 * only once, after the window, and the provider takes it all the same: held, and nothing else paid the
 * job. The desk's conversation with her is on
 * record.
 */
async function paidTwice(options: { olderScope?: boolean; once?: boolean } = {}) {
  const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const customer = await seedFixtureCustomer(t.db, seeded.first, 'Cara Customer');
  await inside((scope) =>
    addIdentifier(scope, {
      partyId: customer,
      address: { kind: 'phone_e164', value: HER_PHONE },
      source: 'test',
      by: TEST,
    }),
  );
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, customer });
  await conversationOnRecord(customer, fixture.jobId);
  const start = async () => {
    const started = await app.request(
      `${API}${QUOTE_PAGE_ROUTES.checkout.replace(':token', fixture.token)}`,
      {
        method: 'POST',
        body: JSON.stringify({ day: WED, slot: 'am', paymentOption: 'deposit_then_balance' }),
        headers: { 'content-type': 'application/json' },
      },
    );
    expect(started.status).toBe(200);
    return QuoteCheckoutStarted.parse(await started.json())
      .payUrl.split('/')
      .at(-1)!;
  };
  const first = await start();
  if (options.once) {
    // The fake refuses a payment after the window, so the provider's news of it is delivered as sent.
    clock = new Date(NOW.getTime() + 25 * 60_000);
    const [checkout] = await t.admin<{ amount_pence: number }>(
      'select amount_pence from checkouts where provider_reference = $1',
      [first],
    );
    const rawBody = JSON.stringify({
      id: `evt_${first}`,
      type: 'payment.succeeded',
      reference: first,
      amountPence: checkout!.amount_pence,
      occurredAt: clock.toISOString(),
    });
    const late = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
      method: 'POST',
      body: rawBody,
      headers: {
        'content-type': 'application/json',
        [PAYMENT_SIGNATURE_HEADER]: signFakeWebhook(SECRET, rawBody, clock),
      },
    });
    expect(await late.json()).toMatchObject({ outcome: 'unallocated' });
    return { jobId: fixture.jobId, first, second: null, heldPence: checkout!.amount_pence };
  }
  const firstPaid = fake.settlePayment(first, new Date(NOW.getTime() + 19.5 * 60_000));
  clock = new Date(NOW.getTime() + 25 * 60_000);
  const second = await start();
  fake.settlePayment(second, clock);
  expect(await tell(second)).toMatchObject({ outcome: 'booked' });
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
        idempotencyKey: `held-payment-test:scope:${fixture.jobId}`,
        jobId: fixture.jobId,
      });
    });
  expect(await tell(first)).toMatchObject({ outcome: 'unallocated' });
  return { jobId: fixture.jobId, first, second, heldPence: firstPaid.amountPence };
}

/** The desk's conversation with her about the job, as the desk opens one when she first writes. */
async function conversationOnRecord(customer: string, jobId: string) {
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: `whatsapp:${HER_PHONE}`,
      to: `whatsapp:${seeded.first.businessPhone}`,
      body: 'Can you fix my tap and put up two shelves?',
      providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
    },
    { now: () => clock },
  );
  expect(arrived.outcome).toBe('recorded');
  const [row] = await t.admin<{ id: string }>('select id from conversations where party_id = $1', [customer]);
  const { file } = openConversation(
    { personId: customer, address: HER_PHONE, text: 'Can you fix my tap and put up two shelves?' },
    { newId: () => randomUUID(), now: () => clock },
  );
  await inside((scope) =>
    createCaseFile(scope, { file, conversationId: row!.id, partyId: customer, jobId, by: TEST }),
  );
}

const pass = () => matchHeldPayments(t.db, seeded.first, { now: clock });
const queue = async (jobId: string) =>
  (await inside((scope) => exceptionsQueue(scope, clock))).items.filter((item) => item.job?.jobId === jobId);
/** The cards asking Ben to place money held on the job. */
const placing = async (jobId: string) =>
  (await queue(jobId)).filter((item) => item.kind === 'unallocated_payment');
const refunds = async (jobId: string) => (await queue(jobId)).filter((item) => item.kind === 'refund');
const resolve = (cardId: string, resolution: string) =>
  app.request(`${API}${API_ROUTES.resolveException.path.replace(':exceptionId', cardId)}`, {
    method: 'POST',
    body: JSON.stringify({ resolution }),
    headers: headers(),
  });
/** The money skill's decisions on the job. */
const decisions = (jobId: string) =>
  t.admin<{ payload: Record<string, unknown> }>(
    `select payload from events where business_id = $1 and job_id = $2 and type = 'agent.decided'
      and payload->>'tool' = 'match_payment'`,
    [seeded.first.businessId, jobId],
  );
/** What an account holds on the job: credits less debits. */
const holds = async (jobId: string, account: 'unallocated_receipts' | 'sales' | 'vat_control') => {
  const rows = await t.admin<{ direction: string; total: string }>(
    `select direction, sum(amount_pence)::text as total from ledger_postings
      where business_id = $1 and job_id = $2 and account = $3 group by direction`,
    [seeded.first.businessId, jobId, account],
  );
  const of = (direction: string) => Number(rows.find((row) => row.direction === direction)?.total ?? 0);
  return of('credit') - of('debit');
};

describe('the money skill, matching money that paid for nothing', () => {
  it('turns the held payment into one refund card for Ben, with its decision, and asks the provider nothing', async () => {
    const { jobId, heldPence } = await paidTwice();
    expect(await placing(jobId)).toHaveLength(1);

    expect(await pass()).toMatchObject({ matched: 1, failed: 0, complete: true });

    expect(await placing(jobId)).toEqual([]);
    expect(await refunds(jobId)).toEqual([
      expect.objectContaining({
        amountPence: heldPence,
        reason: 'duplicate_payment',
        held: true,
        assignee: 'desk',
      }),
    ]);
    expect((await decisions(jobId)).map((row) => row.payload)).toEqual([
      expect.objectContaining({ skill: 'money', action: 'match_payment', autonomy: 'approve' }),
    ]);
    expect(asked).toEqual([]);
    expect(await holds(jobId, 'unallocated_receipts')).toBe(heldPence);
  });

  it('adds nothing when it passes again', async () => {
    const { jobId } = await paidTwice();
    await pass();

    expect(await pass()).toMatchObject({ matched: 0, failed: 0 });

    expect(await refunds(jobId)).toHaveLength(1);
    expect(await decisions(jobId)).toHaveLength(1);
  });

  it.each([
    ['at once', false],
    ['when the provider confirms it later', true],
  ])('gives back that payment alone from the held money when Ben presses Refund, %s', async (_, later) => {
    const { jobId, first, heldPence } = await paidTwice();
    const sales = await holds(jobId, 'sales');
    const vat = await holds(jobId, 'vat_control');
    await pass();
    const [card] = await refunds(jobId);
    refundsPending = later;

    expect((await resolve(card!.id, 'refunded')).status).toBe(later ? 502 : 200);
    if (later) {
      refundsPending = false;
      telling = asked[0]!;
      expect(await tell(first)).toEqual({ ok: true, outcome: 'refunded' });
    }

    expect(asked[0]).toMatchObject({ amountPence: heldPence, paymentReferences: [first] });
    expect(await holds(jobId, 'unallocated_receipts')).toBe(0);
    // What the job sold, and the VAT in it, stays: the money that went back bought nothing.
    expect(await holds(jobId, 'sales')).toBe(sales);
    expect(await holds(jobId, 'vat_control')).toBe(vat);
    expect(await refunds(jobId)).toEqual([]);
    expect(await placing(jobId)).toEqual([]);
  });

  it('brings the money card back to Ben when he keeps it held, and leaves it with him after', async () => {
    const { jobId, heldPence } = await paidTwice();
    await pass();
    const [card] = await refunds(jobId);

    expect((await resolve(card!.id, 'declined')).status).toBe(200);

    expect(await placing(jobId)).toEqual([expect.objectContaining({ amountPence: heldPence })]);
    expect(await pass()).toMatchObject({ matched: 0, failed: 0 });
    expect(await placing(jobId)).toHaveLength(1);
    expect(await refunds(jobId)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('asks nothing and brings back no card when the money went back another way first', async () => {
    const { jobId } = await paidTwice();
    await pass();
    const [card] = await refunds(jobId);
    // We cancel the job: the Handy Guarantee gives back everything she paid, the held money included.
    const cancelled = await app.request(`${API}${API_ROUTES.deskCancelJob.path.replace(':jobId', jobId)}`, {
      method: 'POST',
      body: '{}',
      headers: headers(),
    });
    expect(CancelJobResult.parse(await cancelled.json())).toMatchObject({ refund: 'refunded' });
    expect(await holds(jobId, 'unallocated_receipts')).toBe(0);
    const before = asked.length;

    expect((await resolve(card!.id, 'refunded')).status).toBe(200);

    expect(asked).toHaveLength(before);
    expect(await refunds(jobId)).toEqual([]);
    expect(await placing(jobId)).toEqual([]);
  });

  it('does nothing while the founder has set its tool to never', async () => {
    const { jobId } = await paidTwice();
    await inside((scope) =>
      demoteAction(scope, { action: 'match_payment', segment: null, by: TEST, at: clock }),
    );

    expect(await pass()).toMatchObject({ matched: 0, failed: 0 });

    expect(await placing(jobId)).toHaveLength(1);
    expect(await refunds(jobId)).toEqual([]);
    expect(await decisions(jobId)).toEqual([]);
  });

  it.each([
    ['paid for a quote whose scope has changed', { olderScope: true }],
    ['on a job nothing else paid', { once: true }],
  ])('leaves money %s with Ben', async (_, options) => {
    const { jobId } = await paidTwice(options);

    expect(await pass()).toMatchObject({ matched: 0, failed: 0 });

    expect(await placing(jobId)).toHaveLength(1);
    expect(await refunds(jobId)).toEqual([]);
  });

  it('leaves money on a job with a refund open with Ben, who is already deciding money there', async () => {
    const { jobId } = await paidTwice();
    await inside((scope) =>
      raiseRefund(scope, {
        jobId,
        subjectId: jobId,
        amountPence: 1500,
        refundedPence: 0,
        by: TEST,
        at: clock,
      }),
    );

    expect(await pass()).toMatchObject({ matched: 0, failed: 0 });

    expect(await placing(jobId)).toHaveLength(1);
    expect(await refunds(jobId)).toEqual([
      expect.objectContaining({ amountPence: 1500, reason: 'customer_request' }),
    ]);
  });

  it('leaves money on a cancelled job with Ben while the Handy Guarantee refund is pending', async () => {
    const { jobId } = await paidTwice();
    refundsPending = true;
    const cancelled = await app.request(`${API}${API_ROUTES.deskCancelJob.path.replace(':jobId', jobId)}`, {
      method: 'POST',
      body: '{}',
      headers: headers(),
    });
    expect(CancelJobResult.parse(await cancelled.json())).toMatchObject({ refund: 'on_your_list' });

    expect(await pass()).toMatchObject({ matched: 0, failed: 0 });

    expect(await placing(jobId)).toHaveLength(1);
    expect(await refunds(jobId)).toEqual([expect.objectContaining({ guarantee: true })]);
  });
});
