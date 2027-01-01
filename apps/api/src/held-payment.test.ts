/**
 * A refund of one held payment, which Ben signs (rule H14). Intent: HAO-1848, "land the money skill's
 * resolution of unallocated_payment ... A refund ... stay[s] never-agentic", and its review: the refund
 * path that settles such a card ships before anything raises one.
 *
 * A customer pays twice: her first payment is told of after her second booked the job, so it is held
 * unallocated on the job. Its money card is closed and a refund card for that payment alone is raised,
 * as the money skill will raise it, and Ben answers it through
 * `POST /v1/desk/exceptions/:exceptionId/resolve`. An embedded Postgres, the fake payment provider and
 * fake channels: nothing is sent to anybody, and everyone here is invented.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { raiseRefund, resolveException } from '@handy-os/desk';
import { createStubAuthProvider } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
  type PaymentProvider,
  type RefundRequest,
} from '@handy-os/money';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { and, eq } from 'drizzle-orm';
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
 * the first, told of after it, is held unallocated on the job.
 */
async function paidTwice() {
  const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const customer = await seedFixtureCustomer(t.db, seeded.first, 'Cara Customer');
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, customer });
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
  const firstPaid = fake.settlePayment(first, new Date(NOW.getTime() + 19.5 * 60_000));
  clock = new Date(NOW.getTime() + 25 * 60_000);
  const second = await start();
  fake.settlePayment(second, clock);
  expect(await tell(second)).toMatchObject({ outcome: 'booked' });
  expect(await tell(first)).toMatchObject({ outcome: 'unallocated' });
  return { jobId: fixture.jobId, first, second, heldPence: firstPaid.amountPence };
}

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
/**
 * The held payment's money card closed and its refund card raised, as the money skill will do it: for
 * that payment's amount, with its key, under the refund key only that payment has.
 */
const matched = async (jobId: string, reference: string) => {
  const [card] = await placing(jobId);
  const [{ id: paymentKey }] = await t.admin<{ id: string }>(
    'select id from checkouts where provider_reference = $1',
    [reference],
  );
  await inside(async (scope) => {
    await resolveException(scope, { key: card!.id, resolution: 'cleared', by: TEST, at: clock });
    await raiseRefund(scope, {
      jobId,
      subjectId: `held:${paymentKey}`,
      amountPence: card!.amountPence,
      refundedPence: 0,
      reason: 'duplicate_payment',
      heldPaymentKey: paymentKey,
      by: TEST,
      at: clock,
    });
  });
  const [refund] = await refunds(jobId);
  return refund!;
};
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

describe('a refund of one held payment, which Ben signs', () => {
  it.each([
    ['at once', false],
    ['when the provider confirms it later', true],
  ])('gives back that payment alone from the held money when Ben presses Refund, %s', async (_, later) => {
    const { jobId, first, heldPence } = await paidTwice();
    const sales = await holds(jobId, 'sales');
    const vat = await holds(jobId, 'vat_control');
    const card = await matched(jobId, first);
    refundsPending = later;

    expect((await resolve(card.id, 'refunded')).status).toBe(later ? 502 : 200);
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

  it('brings the money card back to Ben when he keeps it held', async () => {
    const { jobId, first, heldPence } = await paidTwice();
    const card = await matched(jobId, first);

    expect((await resolve(card.id, 'declined')).status).toBe(200);

    expect(await placing(jobId)).toEqual([expect.objectContaining({ amountPence: heldPence })]);
    expect(await refunds(jobId)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('asks nothing and brings back no card when the money went back another way first', async () => {
    const { jobId, first } = await paidTwice();
    const card = await matched(jobId, first);
    // We cancel the job: the Handy Guarantee gives back everything she paid, the held money included.
    const cancelled = await app.request(`${API}${API_ROUTES.deskCancelJob.path.replace(':jobId', jobId)}`, {
      method: 'POST',
      body: '{}',
      headers: headers(),
    });
    expect(CancelJobResult.parse(await cancelled.json())).toMatchObject({ refund: 'refunded' });
    expect(await holds(jobId, 'unallocated_receipts')).toBe(0);
    const before = asked.length;

    expect((await resolve(card.id, 'refunded')).status).toBe(200);

    expect(asked).toHaveLength(before);
    expect(await refunds(jobId)).toEqual([]);
    expect(await placing(jobId)).toEqual([]);
  });
});
