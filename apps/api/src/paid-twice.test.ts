/**
 * A second payment on a job already paid, matched to that job on Ben's money card (rule H14). Intent:
 * HAO-1848, on the captain's refund choice with its fallback to matching only: "Ben gets a card to match
 * an extra payment to its job, but no new refund or close controls. Customers get refunds the way they
 * do today."
 *
 * A customer pays twice: their first payment is told of after their second booked the job, so the checkout
 * lane holds it unallocated on the job and raises its money card. An embedded Postgres, the fake payment
 * provider and fake channels: nothing is sent to anybody, and everyone here is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  systemActor,
  type UnallocatedPaymentException,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider } from '@handy-os/identity';
import {
  closeCheckoutsOfVersion,
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
} from '@handy-os/money';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import {
  approveOrEditQuote,
  draftQuoteFromIntake,
  loadQuoteVersion,
  reviewQuoteScope,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { exceptionsQueue } from './views/desk';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_paid_twice_test_only';
const WED = '2026-10-07';
const TEST = systemActor('paid-twice-test');

let clock = NOW;
let t: TestDatabase;
let seeded: SeededBusinesses;
let fake: FakePaymentProvider;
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
    payments: fake,
    quotePage: {
      payments: fake,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    },
    notices: { providers, now: () => clock },
    providers,
  });
});

/** Ben, signed in to the desk. */
const headers = () => ({
  authorization: 'Bearer ben',
  [BUSINESS_HEADER]: seeded.first.businessId,
  'content-type': 'application/json',
});
const post = (path: string, body: unknown) =>
  app.request(`${API}${path}`, { method: 'POST', body: JSON.stringify(body), headers: headers() });

/** The provider's news of a payment, delivered as it sends it. */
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

/** A quote link for an invented customer, and a way to start its checkout: each gives the pay page's payment. */
async function quoted() {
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
  return { jobId: fixture.jobId, start };
}

/**
 * The customer changes the work: the job's scope moves on, and the revised quote (the tap alone) is
 * drafted by the engine from a scripted estimate and approved, on the same link.
 */
async function revised(jobId: string) {
  await withBusiness(t.db, seeded.first, (scope) =>
    reviewQuoteScope(scope, { jobId, turnId: randomUUID(), by: TEST }),
  );
  const drafted = await draftQuoteFromIntake(
    t.db,
    seeded.first,
    {
      jobId,
      intakeLines: [{ lineId: 'line_1', title: 'Fix the dripping kitchen tap', category: 'plumbing_minor' }],
    },
    {
      llm: createFakeModel({ priceFor: () => 9_000 }),
      runner: createFakeRunner(async (call) => {
        await call('submit_build', {
          lines: [
            {
              lineIndex: 0,
              time: { minutes: 60, confidence: 'high' },
              materials: [{ skuCode: 'MAT-TAP-CART-35', quantity: 1 }],
            },
          ],
        });
      }),
      retryDelayMs: 0,
    },
  );
  const landed = await withBusiness(t.db, seeded.first, (scope) =>
    loadQuoteVersion(scope, drafted.versionId),
  );
  if (landed!.status === 'draft')
    await approveOrEditQuote(t.db, seeded.first, {
      versionId: drafted.versionId,
      byPartyId: seeded.first.parties.operator,
    });
}

/**
 * Money held on a job nothing else paid: the price being paid is replaced while the customer pays, and
 * the price writer closes its checkout (closed here as it does), so the money arriving after is held.
 */
async function heldAlone(jobId: string, payment: string) {
  clock = new Date(NOW.getTime() + 5 * 60_000);
  const [paying] = await t.admin<{ quote_version_id: string }>(
    'select quote_version_id from checkouts where job_id = $1',
    [jobId],
  );
  await withBusiness(t.db, seeded.first, (scope) =>
    closeCheckoutsOfVersion(scope, { quoteVersionId: paying!.quote_version_id, by: TEST }, clock),
  );
  fake.settlePayment(payment, new Date(NOW.getTime() + 6 * 60_000));
  clock = new Date(NOW.getTime() + 7 * 60_000);
  expect(await tell(payment)).toMatchObject({ outcome: 'unallocated' });
}

/**
 * A job the customer paid for twice: they pay with half a minute of the page's window to spare, the provider's
 * news of it is slow, and once the window has passed they pay again. The second payment books the job;
 * the first, told of after it, is held unallocated on the job.
 */
async function paidTwice() {
  const { jobId, start } = await quoted();
  const first = await start();
  const held = fake.settlePayment(first, new Date(NOW.getTime() + 19.5 * 60_000));
  clock = new Date(NOW.getTime() + 25 * 60_000);
  const second = await start();
  fake.settlePayment(second, clock);
  expect(await tell(second)).toMatchObject({ outcome: 'booked' });
  expect(await tell(first)).toMatchObject({ outcome: 'unallocated' });
  return { jobId, heldPence: held.amountPence };
}

/** The cards asking Ben to place money held on the job. */
const placing = async (jobId: string) =>
  (await withBusiness(t.db, seeded.first, (scope) => exceptionsQueue(scope, clock))).items.filter(
    (item): item is UnallocatedPaymentException =>
      item.kind === 'unallocated_payment' && item.job?.jobId === jobId,
  );

describe('a second payment on a job already paid', () => {
  it('is matched to its job on Ben’s money card, asking the provider nothing and raising no refund', async () => {
    const { jobId, heldPence } = await paidTwice();

    const [card] = await placing(jobId);
    expect(card).toMatchObject({ kind: 'unallocated_payment', amountPence: heldPence, paidTwice: true });
    const cards = await t.admin<{ kind: string }>(
      'select kind from exceptions where job_id = $1 and resolved_at is null',
      [jobId],
    );
    expect(cards).toEqual([{ kind: 'unallocated_payment' }]);
    expect(fake.createCalls()).toEqual([]);
  });

  // Today's refund: Ben asks for it on the job and presses Refund. While that refund is open, and once it
  // is made, the card no longer says paid twice, so it never sends him to refund the same money again.
  it('is refunded from the job the way any refund goes, and stops saying paid twice once a refund is asked', async () => {
    const { jobId, heldPence } = await paidTwice();
    expect(await placing(jobId)).toEqual([expect.objectContaining({ paidTwice: true })]);

    const raised = await post(API_ROUTES.raiseJobRefund.path.replace(':jobId', jobId), {
      amountPence: heldPence,
      reason: 'duplicate_payment',
    });
    expect(raised.status).toBe(200);
    const { id } = API_ROUTES.raiseJobRefund.response.parse(await raised.json());
    const [asked] = await placing(jobId);
    expect(asked).toBeDefined();
    expect(asked).not.toHaveProperty('paidTwice');

    const refunded = await post(API_ROUTES.resolveException.path.replace(':exceptionId', id), {
      resolution: 'refunded',
    });
    expect(refunded.status).toBe(200);
    expect(fake.createCalls()).toEqual([expect.objectContaining({ kind: 'refund' })]);
    const [made] = await placing(jobId);
    expect(made).toBeDefined();
    expect(made).not.toHaveProperty('paidTwice');

    const closed = await post(API_ROUTES.resolveException.path.replace(':exceptionId', made!.id), {
      resolution: 'cleared',
    });
    expect(closed.status).toBe(200);
    expect(await placing(jobId)).toEqual([]);
  });

  it('is not said of money held on a job nothing else paid, which the customer may still want booked', async () => {
    const { jobId, start } = await quoted();
    await heldAlone(jobId, await start());

    const [card] = await placing(jobId);
    expect(card).toBeDefined();
    expect(card).not.toHaveProperty('paidTwice');
  });

  // Review of the matching-only head: money held from the old scope paid for other work, so paying the
  // revised quote does not make it a second payment; the scope needs a person.
  it('is not said of money held from an old scope once the revised quote is paid', async () => {
    const { jobId, start } = await quoted();
    await heldAlone(jobId, await start());
    await revised(jobId);

    clock = new Date(NOW.getTime() + 10 * 60_000);
    const paid = await start();
    fake.settlePayment(paid, clock);
    expect(await tell(paid)).toMatchObject({ outcome: 'booked' });

    const [card] = await placing(jobId);
    expect(card).toBeDefined();
    expect(card).not.toHaveProperty('paidTwice');
  });
});
