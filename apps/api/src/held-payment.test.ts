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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  CancelJobResult,
  EARLIER_REFUND_HANDLED,
  EARLIER_REFUND_OUTSTANDING,
  exceptionKey,
  JobSheet,
  partyActor,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  REFUND_REASONS,
  systemActor,
  type RefundReason,
} from '@handy-os/contracts';
import { appendEvent, holdStaleEffects, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  prepareRefundAttempt,
  raiseException,
  raiseRefund,
  receiptsRefundedOnJob,
  refundAttemptKey,
  refundedOnJob,
  refundsOfJobs,
  resolveException,
} from '@handy-os/desk';
import { createStubAuthProvider } from '@handy-os/identity';
import {
  acceptContractorAgreement,
  approvePayout,
  confirmHeldRefund,
  createFakeDocumentStore,
  createFakePaymentProvider,
  invoiceBalance,
  jobMoneyBreaks,
  liveInvoiceId,
  markPayoutPaid,
  refundCustomer,
  refundOnce,
  setContractorTaxProfile,
  setMoneySetting,
  type FakePaymentProvider,
  type PaymentProvider,
  signFakeWebhook,
  type RefundRequest,
} from '@handy-os/money';
import { addCompletionPhoto, addValidatedCompletion, pay } from '@handy-os/money/testing';
import { TEST_CENTRE } from '@handy-os/orchestration/testing';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { createApp } from './app';
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { invoiceRows } from './views/customer-records';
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
/** The provider as the API is given it: the fake, which records each refund asked of it in `asked`. */
let payments: PaymentProvider;
/** Every refund the API asked of the payment provider, in order. */
let asked: RefundRequest[];
/** Every read of whether the provider holds any part of a refund under its key, in order. */
let checked: RefundRequest[];
/** How the provider answers whether it holds any part of a refund under a key: as it holds them, not at all, or without a charge. */
let askedRead: 'answers' | 'does not answer' | 'cannot find a charge';
/** Every refund the API read back from the provider under its key, asking for nothing, in order. */
let looked: RefundRequest[];
/** While set, the provider answers every refund as pending, as one it has not settled yet. */
let refundsPending: boolean;
/** While false, the provider does not answer a read of what it holds under a refund's key. */
let looksRead: boolean;
/** How the provider answers which refunds drew on a payment: as it holds them, not at all, or without its charge. */
let drawsRead: 'answers' | 'does not answer' | 'cannot find the charge';
/**
 * While set, the refund under its key is split across these payments, each part made or refused, and
 * the provider answers a lookup from the parts on the payments it is asked about, as Stripe does: every
 * part refused is a refusal, and a refund made only in part is nothing yet.
 */
let split: Map<string, 'made' | 'refused'> | null;
/**
 * While set, a refund is asked from these payments whatever its request recorded, as a release from
 * before requests kept their payments asks from every payment the job holds.
 */
let askedFrom: string[] | null;
/**
 * While set, the next read of whether the provider holds a refund under a key waits until its gate
 * opens, as a press stopped between its commit and the provider would: `reached` says it is waiting.
 */
let pausing: { reached: () => void; gate: Promise<void> } | null;
/**
 * While set, the next refund asked is split across two payments as Stripe splits one: it refuses the
 * part on `refused`, then stops before the part on `made` until the gate opens (`reached` says it has
 * stopped), makes that part, and answers the refund as pending, since one part was refused.
 */
let splitting: { refused: string; made: string; reached: () => void; gate: Promise<void> } | null;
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
  looked = [];
  refundsPending = false;
  checked = [];
  askedRead = 'answers';
  looksRead = true;
  drawsRead = 'answers';
  split = null;
  askedFrom = null;
  pausing = null;
  splitting = null;
  telling = null;
  const asPending = <T extends { status: string; succeededAt: Date | null }>(refund: T): T =>
    refundsPending ? { ...refund, status: 'pending', succeededAt: null } : refund;
  payments = {
    ...fake,
    refundPayment: async (asking) => {
      const request = askedFrom ? { ...asking, paymentReferences: askedFrom } : asking;
      asked.push(request);
      // As the provider refuses before sending anything a refund for more than the payments it names took.
      let took = 0;
      for (const reference of request.paymentReferences ?? [])
        took += (await fake.getPayment(reference))?.amountPence ?? 0;
      if (took < request.amountPence)
        return {
          reference: '',
          amountPence: request.amountPence,
          status: 'failed',
          failure: 'exceeds_payments',
          succeededAt: null,
        };
      if (splitting) {
        const { refused, made, reached, gate } = splitting;
        splitting = null;
        split = new Map([[refused, 'refused']]);
        reached();
        await gate;
        split.set(made, 'made');
        return {
          reference: 'fake_re_split',
          amountPence: request.amountPence,
          status: 'pending',
          failure: null,
          succeededAt: null,
        };
      }
      return asPending(await fake.refundPayment(request));
    },
    findRefund: async (request) => {
      looked.push(request);
      if (!looksRead) throw new Error('the provider did not answer');
      if (split) {
        const parts = (request.paymentReferences ?? []).flatMap((reference) => split!.get(reference) ?? []);
        if (!parts.length || parts.includes('made')) return null;
        return {
          reference: 'fake_re_refused',
          amountPence: request.amountPence,
          status: 'failed',
          failure: 'insufficient_funds',
          succeededAt: null,
        };
      }
      const refund = await fake.findRefund!(request);
      return refund && asPending(refund);
    },
    refundAsked: async (request) => {
      checked.push(request);
      if (pausing) {
        const { reached, gate } = pausing;
        pausing = null;
        reached();
        await gate;
      }
      if (askedRead === 'does not answer') throw new Error('the provider did not answer');
      if (askedRead === 'cannot find a charge') return null;
      return fake.refundAsked!(request);
    },
    refundDrewOn: async (request) => {
      if (drawsRead === 'does not answer') throw new Error('the provider did not answer');
      if (drawsRead === 'cannot find the charge') return null;
      return fake.refundDrewOn!(request);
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
 * the first, told of after it, is held unallocated on the job, unless `tellFirst` is false, when the
 * test tells of it itself. With `thrice`, she also opened a third checkout between the two and let its
 * window pass, and the provider took that payment too, told of after the booking: it is held as well,
 * unless `tellThird` is false.
 */
async function paidTwice({
  thrice = false,
  tellFirst = true,
  tellThird = true,
}: { thrice?: boolean; tellFirst?: boolean; tellThird?: boolean } = {}) {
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
  clock = new Date(NOW.getTime() + 22 * 60_000);
  const third = thrice ? await start() : null;
  // Past the third checkout's window too, so the one that books is a checkout of its own.
  clock = new Date(NOW.getTime() + (thrice ? 60 : 25) * 60_000);
  const second = await start();
  fake.settlePayment(second, clock);
  expect(await tell(second)).toMatchObject({ outcome: 'booked' });
  if (tellFirst) expect(await tell(first)).toMatchObject({ outcome: 'unallocated' });
  if (third && tellThird) expect(await paidLate(third)).toMatchObject({ outcome: 'unallocated' });
  return { jobId: fixture.jobId, first, second, third, heldPence: firstPaid.amountPence };
}

/** The provider's news of a payment on a checkout that no longer stood, delivered as a provider sends it. */
async function paidLate(reference: string) {
  const [checkout] = await t.admin<{ amount_pence: number }>(
    'select amount_pence from checkouts where provider_reference = $1',
    [reference],
  );
  const rawBody = JSON.stringify({
    id: `evt_${reference}`,
    type: 'payment.succeeded',
    reference,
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
  return late.json();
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
const matched = async (jobId: string, reference: string, subject = 'held') => {
  const [checkout] = await t.admin<{ id: string }>('select id from checkouts where provider_reference = $1', [
    reference,
  ]);
  const paymentKey = checkout!.id;
  const card = (await placing(jobId)).find((item) => item.id.endsWith(paymentKey!))!;
  await inside(async (scope) => {
    await resolveException(scope, { key: card.id, resolution: 'cleared', by: TEST, at: clock });
    await raiseRefund(scope, {
      jobId,
      subjectId: `${subject}:${paymentKey}`,
      amountPence: card.amountPence,
      refundedPence: 0,
      reason: 'duplicate_payment',
      heldPaymentKey: paymentKey,
      by: TEST,
      at: clock,
    });
  });
  return (await refunds(jobId)).find((item) => item.id === `refund:${subject}:${paymentKey}`)!;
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
/** We cancel the job from the desk: the Handy Guarantee gives back everything she paid. */
const cancel = async (jobId: string) => {
  const cancelled = await app.request(`${API}${API_ROUTES.deskCancelJob.path.replace(':jobId', jobId)}`, {
    method: 'POST',
    body: '{}',
    headers: headers(),
  });
  return CancelJobResult.parse(await cancelled.json());
};
/** A card's own id, which its refund attempts and its ledger entry are keyed by. */
const idOf = async (cardKey: string) =>
  (await t.admin<{ id: string }>('select id from exceptions where public_key = $1', [cardKey]))[0]!.id;
/** A refund Ben chooses to give on the job, of the payment that booked it. */
const askedFor = (jobId: string, amountPence: number) =>
  inside((scope) =>
    raiseRefund(scope, { jobId, subjectId: 'asked', amountPence, refundedPence: 0, by: TEST, at: clock }),
  );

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

    const pressed = await resolve(card.id, 'refunded');
    expect(pressed.status).toBe(later ? 502 : 200);
    if (!later) expect(await pressed.json()).toMatchObject({ outcome: 'resolved', heldPayment: 'refunded' });
    const cardId = await idOf(card.id);
    // The card's first attempt, asked for that payment's amount from that payment alone.
    const request: RefundRequest = {
      idempotencyKey: `refund:${cardId}:0`,
      amountPence: heldPence,
      currency: 'GBP',
      jobId,
      businessId: seeded.first.businessId,
      ledgerKey: cardId,
      paymentReferences: [first],
    };
    expect(asked).toEqual([request]);
    if (later) {
      refundsPending = false;
      telling = request;
      expect(await tell(first)).toEqual({ ok: true, outcome: 'refunded' });
      // The provider tells of it again, as providers do: the first delivery reads the refund back under
      // its key, asking for nothing, and the second posts nothing.
      expect(await tell(first)).toEqual({ ok: true, outcome: 'already_refunded' });
      expect(asked).toEqual([request]);
      expect(looked).toEqual([request]);
    }

    const [posted] = await t.admin<{ n: number }>(
      'select count(*)::int as n from events where idempotency_key = $1',
      [`ledger.entry_posted:customer_refund:${cardId}`],
    );
    expect(posted!.n).toBe(1);
    expect(await holds(jobId, 'unallocated_receipts')).toBe(0);
    // What the job sold, and the VAT in it, stays: the money that went back bought nothing.
    expect(await holds(jobId, 'sales')).toBe(sales);
    expect(await holds(jobId, 'vat_control')).toBe(vat);
    expect(await refunds(jobId)).toEqual([]);
    expect(await placing(jobId)).toEqual([]);
  });

  it('brings the money card back to Ben when he keeps it held, and says so', async () => {
    const { jobId, first, heldPence } = await paidTwice();
    const card = await matched(jobId, first);

    const kept = await resolve(card.id, 'declined');

    expect(await kept.json()).toMatchObject({ outcome: 'resolved', heldPayment: 'held' });
    expect(await placing(jobId)).toEqual([expect.objectContaining({ amountPence: heldPence })]);
    expect(await refunds(jobId)).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('asks nothing and brings back no card when the money went back another way first, and says so', async () => {
    const { jobId, first } = await paidTwice();
    const card = await matched(jobId, first);
    // We cancel the job: the Handy Guarantee gives back everything she paid, the held money included.
    expect(await cancel(jobId)).toMatchObject({ refund: 'refunded' });
    expect(asked.at(-1)!.paymentReferences).toContain(first);
    expect(await holds(jobId, 'unallocated_receipts')).toBe(0);
    const before = asked.length;

    const pressed = await resolve(card.id, 'refunded');

    expect(await pressed.json()).toMatchObject({ outcome: 'resolved', heldPayment: 'gone' });
    expect(asked).toHaveLength(before);
    expect(await refunds(jobId)).toEqual([]);
    expect(await placing(jobId)).toEqual([]);
  });

  // The review of HAO-1848: the Handy Guarantee gives back a held payment under its own card, and a
  // payment held after that must not make the one given back look held again.
  it.each([
    ['Refund', 'refunded'],
    ['Keep it held', 'declined'],
  ])(
    'asks nothing and brings back no card for a payment the guarantee gave back, though one is held since: %s',
    async (_, resolution) => {
      const { jobId, first, third } = await paidTwice({ thrice: true, tellThird: false });
      const card = await matched(jobId, first);
      expect(await cancel(jobId)).toMatchObject({ refund: 'refunded' });
      expect(asked.at(-1)!.paymentReferences).toContain(first);
      expect(await paidLate(third!)).toMatchObject({ outcome: 'unallocated' });
      const thirdHeld = await holds(jobId, 'unallocated_receipts');
      expect(thirdHeld).toBeGreaterThan(0);
      const before = asked.length;

      const pressed = await resolve(card.id, resolution);

      expect(await pressed.json()).toMatchObject({ outcome: 'resolved', heldPayment: 'gone' });
      expect(asked).toHaveLength(before);
      expect(await holds(jobId, 'unallocated_receipts')).toBe(thirdHeld);
      const [thirdCheckout] = await t.admin<{ id: string }>(
        'select id from checkouts where provider_reference = $1',
        [third],
      );
      expect((await placing(jobId)).map((item) => item.id)).toEqual([
        `unallocated_payment:${thirdCheckout!.id}`,
      ]);
    },
  );

  // The review of HAO-1848: a refund Ben chooses cannot use a payment a card is giving back, so one the
  // other payments cannot cover is refused by the provider before anything is sent. The first mate's
  // call at HAO-2170's review: that refusal, as any, leaves the refund on the card under its key, with
  // Ben, so it holds up the Handy Guarantee until a later change decides it. Nothing was sent, so the
  // refusal is of the whole refund, and the card says the provider refused it.
  it('keeps a refund the other payments cannot cover with Ben, refused, when the provider refuses it', async () => {
    const { jobId, first, second } = await paidTwice();
    await matched(jobId, first);
    const booked = (await fake.getPayment(second))!.amountPence;
    await askedFor(jobId, booked + 100);

    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);

    expect(asked).toEqual([
      expect.objectContaining({ amountPence: booked + 100, paymentReferences: [second] }),
    ]);
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({
        id: 'refund:asked',
        refundFailed: 'exceeds_payments',
        pendingPence: booked + 100,
      }),
    );
    expect(await cancel(jobId)).toMatchObject({ refund: 'on_your_list' });
  });

  // The review of HAO-1848: the provider must not spend the held payment on another refund first,
  // leaving the card to ask for money its payment no longer has.
  it('keeps a refund Ben chooses off the payment its card is giving back', async () => {
    const { jobId, first, second, heldPence } = await paidTwice();
    const card = await matched(jobId, first);
    await askedFor(jobId, 1500);

    expect((await resolve('refund:asked', 'refunded')).status).toBe(200);
    expect((await resolve(card.id, 'refunded')).status).toBe(200);

    expect(asked).toEqual([
      expect.objectContaining({ amountPence: 1500, paymentReferences: [second] }),
      expect.objectContaining({ amountPence: heldPence, paymentReferences: [first] }),
    ]);
    expect(await holds(jobId, 'unallocated_receipts')).toBe(0);
  });

  // The review of HAO-1848 and rule H14: a refund left pending was asked from the booking payment alone,
  // and the provider says it drew on that payment alone, so the held payment is still held once the card
  // holding it back has closed: Refund gives it back, and Keep it held brings its card back.
  it.each([
    ['Refund', 'refunded', 'refunded'],
    ['Keep it held', 'declined', 'held'],
  ])('leaves held a payment a retried refund was not asked from: %s', async (_, resolution, heldPayment) => {
    const { jobId, first, second, heldPence } = await paidTwice();
    const card = await matched(jobId, first);
    await askedFor(jobId, 1500);
    refundsPending = true;
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    expect(await (await resolve(card.id, 'declined')).json()).toMatchObject({ heldPayment: 'held' });
    refundsPending = false;
    expect((await resolve('refund:asked', 'refunded')).status).toBe(200);
    // Asked from the booking payment alone, and read back under its key on every payment of the job.
    const request = expect.objectContaining({ amountPence: 1500, paymentReferences: [second] });
    expect(asked).toEqual([request]);
    expect(looked).toEqual([{ ...asked[0], paymentReferences: [second, first] }]);
    const later = await matched(jobId, first, 'later');

    const pressed = await resolve(later.id, resolution);

    expect(await pressed.json()).toMatchObject({ outcome: 'resolved', heldPayment });
    expect(asked).toEqual(
      resolution === 'refunded'
        ? [request, expect.objectContaining({ amountPence: heldPence, paymentReferences: [first] })]
        : [request],
    );
    expect(await holds(jobId, 'unallocated_receipts')).toBe(resolution === 'refunded' ? 0 : heldPence);
    expect(await placing(jobId)).toEqual(
      resolution === 'refunded' ? [] : [expect.objectContaining({ amountPence: heldPence })],
    );
    expect(await refunds(jobId)).toEqual([]);
  });

  // The review of HAO-1848, on rolling back: a release from before requests kept their payments, retrying
  // a request this one recorded from the booking payment alone, asks from every payment the job holds
  // once the card holding the held payment back has closed. The provider gives back from the payment it
  // took first, the held one, and what it drew on decides, not the payments the request recorded.
  it.each([
    ['Refund', 'refunded'],
    ['Keep it held', 'declined'],
  ])(
    'asks nothing and brings back no card for a payment an older release’s refund drew on: %s',
    async (_, resolution) => {
      const { jobId, first, second } = await paidTwice();
      const card = await matched(jobId, first);
      await askedFor(jobId, 1500);
      const askedId = await idOf('refund:asked');
      // Recorded while the held payment's card is open, so from the booking payment alone.
      await inside((scope) =>
        prepareRefundAttempt(scope, {
          key: 'refund:asked',
          id: askedId,
          reason: 'customer_request',
          by: TEST,
          at: clock,
          amountPence: 1500,
          paymentReferences: [second],
        }),
      );
      expect(await (await resolve(card.id, 'declined')).json()).toMatchObject({ heldPayment: 'held' });
      askedFrom = [second, first];
      expect((await resolve('refund:asked', 'refunded')).status).toBe(200);
      askedFrom = null;
      expect(asked).toEqual([
        expect.objectContaining({ amountPence: 1500, paymentReferences: [second, first] }),
      ]);
      const later = await matched(jobId, first, 'later');

      const pressed = await resolve(later.id, resolution);

      expect(await pressed.json()).toMatchObject({ outcome: 'resolved', heldPayment: 'gone' });
      expect(asked).toHaveLength(1);
      expect(await refunds(jobId)).toEqual([]);
      expect(await placing(jobId)).toEqual([]);
    },
  );

  // The review of HAO-1848, on rolling back: an older release sent a refund from more payments than its
  // request recorded, and the provider made the part on the held payment but refused the part on the
  // booking payment, so the refund is still in progress. A retry reads it on every paid payment of the
  // job: it is never taken as refused, and no new key asks for the money again.
  it('never takes a split refund still in progress as refused, nor asks for it again', async () => {
    const { jobId, first, second } = await paidTwice();
    const card = await matched(jobId, first);
    await askedFor(jobId, 1500);
    const askedId = await idOf('refund:asked');
    await inside((scope) =>
      prepareRefundAttempt(scope, {
        key: 'refund:asked',
        id: askedId,
        reason: 'customer_request',
        by: TEST,
        at: clock,
        amountPence: 1500,
        paymentReferences: [second],
      }),
    );
    expect(await (await resolve(card.id, 'declined')).json()).toMatchObject({ heldPayment: 'held' });
    askedFrom = [second, first];
    refundsPending = true;
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    askedFrom = null;
    refundsPending = false;
    split = new Map([
      [first, 'made'],
      [second, 'refused'],
    ]);

    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);

    expect(asked).toEqual([
      expect.objectContaining({ amountPence: 1500, paymentReferences: [second, first] }),
    ]);
    expect(looked).toEqual([
      { ...asked[0], paymentReferences: [second, first] },
      { ...asked[0], paymentReferences: [second, first] },
    ]);
    expect(await refunds(jobId)).toEqual([expect.objectContaining({ id: 'refund:asked' })]);
  });

  // The first mate's call at HAO-2170's review: no press moves a card to a new attempt key. Ben's press
  // asks for £15, which the provider splits: it refuses the £5 part on the late payment and stops before
  // the £10 part on the booking payment, and the press's answer does not come. Its claim is held as
  // unknown, and the next press reads every part the provider holds under the key as refused, though the
  // £10 part can still be made. The card stays pending under its key, and no press asks for more.
  it('never asks again while a split refund stopped after its refused part can still be made', async () => {
    const { jobId, first, second } = await paidTwice();
    await askedFor(jobId, 1500);
    const cardId = await idOf('refund:asked');
    let reached!: () => void;
    const stopped = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    splitting = { refused: first, made: second, reached, gate };
    const pressing = resolve('refund:asked', 'refunded');
    await stopped;
    const [request] = asked;
    expect(request).toMatchObject({
      idempotencyKey: `refund:${cardId}:0`,
      amountPence: 1500,
      paymentReferences: [second, first],
    });
    clock = new Date(clock.getTime() + 6 * 60_000);
    await inside((scope) => holdStaleEffects(scope, clock));
    const effect = () =>
      t.admin<{ state: string }>('select state from effect_intents where effect_key = $1', [
        `refund:${request!.idempotencyKey}`,
      ]);
    expect(await effect()).toEqual([{ state: 'submitted_unknown' }]);

    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    expect(looked).toEqual([request]);
    // The refused part it read is not the whole refund, so the card does not say the provider refused it.
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: 'refund:asked', refundFailed: 'refund_pending', pendingPence: 1500 }),
    );
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    release();
    expect((await pressing).status).toBe(502);

    // The provider was asked once, and made £10 of the £15 under the card's key: within the £15.
    expect(asked).toEqual([request]);
    expect(split).toEqual(
      new Map([
        [first, 'refused'],
        [second, 'made'],
      ]),
    );
    expect(await inside((scope) => refundAttemptKey(scope, cardId))).toBe(request!.idempotencyKey);
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: 'refund:asked', refundFailed: 'refund_pending', pendingPence: 1500 }),
    );
  });

  // The first mate's call at HAO-2170's mixed-version stop: the fence is in the database. While Ben's
  // £15 split is paused after its refused part, a release from before this one, still serving, reads
  // that part as the whole refund and writes its refusal, as it does, which would move the card to a new
  // key. The database refuses the write, so that press fails, the card keeps its key and its refund
  // out, and nothing is asked under a new key while the £10 part can still be made. The one move the
  // fence lets through, past a refund settled as made in part (HAO-1848's integration with the rest of
  // a guarantee refund), is refused too while the refund under the key is not settled so.
  it('refuses a move to a new key while a split refund is paused, by that release’s refusal or a part made', async () => {
    const { jobId, first, second } = await paidTwice();
    await askedFor(jobId, 1500);
    const cardId = await idOf('refund:asked');
    let reached!: () => void;
    const stopped = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    splitting = { refused: first, made: second, reached, gate };
    const pressing = resolve('refund:asked', 'refunded');
    await stopped;
    const [request] = asked;
    expect(request).toMatchObject({ idempotencyKey: `refund:${cardId}:0`, amountPence: 1500 });
    const card = await refunds(jobId);

    const refused = await olderReleaseNotesRefusal(cardId, 'insufficient_funds').then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(refused) + String((refused as { cause?: unknown } | null)?.cause)).toMatch(
      /would move it to a new refund attempt key/,
    );
    const partial = await olderReleaseNotesRefusal(cardId, 'refund_partial').then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(partial) + String((partial as { cause?: unknown } | null)?.cause)).toMatch(
      /would move it to a new refund attempt key/,
    );
    expect(await inside((scope) => refundAttemptKey(scope, cardId))).toBe(request!.idempotencyKey);
    expect(await refunds(jobId)).toEqual(card);

    release();
    expect((await pressing).status).toBe(502);
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);

    // The provider was asked once, and made £10 of the £15 under the card's one key: within the £15.
    expect(asked).toEqual([request]);
    expect(split).toEqual(
      new Map([
        [first, 'refused'],
        [second, 'made'],
      ]),
    );
    expect(await inside((scope) => refundAttemptKey(scope, cardId))).toBe(request!.idempotencyKey);
  });

  /** A refund Ben chose on a job paid twice, for more than the booking payment took: refused whole. */
  const refusedWhole = async () => {
    const { jobId, first, second } = await paidTwice();
    await matched(jobId, first);
    const booked = (await fake.getPayment(second))!.amountPence;
    await askedFor(jobId, booked + 100);
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({
        id: 'refund:asked',
        refundFailed: 'exceeds_payments',
        pendingPence: booked + 100,
      }),
    );
    return { jobId, first, second, cardId: await idOf('refund:asked'), request: asked[0]! };
  };
  const postings = async (jobId: string) =>
    (
      await t.admin<{ n: number }>('select count(*)::int as n from ledger_postings where job_id = $1', [
        jobId,
      ])
    )[0]!.n;

  // The first mate's call on the captain's choice to pause refunds during updates: the close as handled
  // another way only closes the card, records no ledger entry or money, and admits only a refund the
  // provider refused. Nothing more of that refund can be made, so the close sends and reads nothing; the
  // job's other refunds wait, since what is left to give back is not known (HAO-2170). A press and the
  // provider's webhook after the close book nothing (HAO-2170, closed-card-rolls-back-late-ledger-posting).
  it('closes a card the provider refused as handled another way, recording no money, and keeps the job’s other refunds held', async () => {
    const { jobId, second, cardId, request } = await refusedWhole();
    const before = { postings: await postings(jobId), looked: looked.length, checked: checked.length };

    expect((await resolve('refund:asked', 'cleared')).status).toBe(200);

    expect(asked).toEqual([request]);
    expect({ postings: await postings(jobId), looked: looked.length, checked: checked.length }).toEqual(
      before,
    );
    expect(await closedAs(cardId)).toEqual({ resolution: 'cleared', reason: null });
    expect(
      await t.admin<{ resolution: string }>(
        `select payload->>'resolution' as resolution from events
          where subject_id = $1 and type = 'exception.resolved'`,
        [cardId],
      ),
    ).toEqual([{ resolution: 'cleared' }]);
    expect((await refunds(jobId)).map((card) => card.id)).not.toContain('refund:asked');

    await inside((scope) =>
      raiseRefund(scope, {
        jobId,
        subjectId: 'again',
        amountPence: 1000,
        refundedPence: 0,
        by: TEST,
        at: clock,
      }),
    );
    expect((await resolve('refund:again', 'refunded')).status).toBe(502);
    expect(asked).toEqual([request]);
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: 'refund:again', refundFailed: EARLIER_REFUND_HANDLED }),
    );

    expect((await resolve('refund:asked', 'refunded')).status).toBe(404);
    telling = request;
    expect(await tell(second)).toMatchObject({ ok: true });
    expect(asked).toEqual([request]);
    expect(await postings(jobId)).toBe(before.postings);
    expect(await inside((scope) => refundedOnJob(scope, jobId))).toBe(0);
    expect(await closedAs(cardId)).toEqual({ resolution: 'cleared', reason: null });
  });

  // The same call: a held payment's refund the provider refused, closed as handled another way, leaves
  // that payment held in the books and brings back no money card to place it, since it went back another
  // way (HAO-2170, handled-payment-is-not-in-the-refund-balance). The job holds two payments, so only a
  // refusal before anything was sent is of the whole refund: the provider's refusal of more than the
  // payment has left to give back.
  it('keeps a held payment held, with no money card, when its refused refund is closed as handled another way', async () => {
    const { jobId, first, heldPence } = await paidTwice();
    const card = await matched(jobId, first);
    fake.failRefunds('exceeds_payments');
    expect((await resolve(card.id, 'refunded')).status).toBe(502);
    fake.failRefunds(null);
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: card.id, refundFailed: 'exceeds_payments', pendingPence: heldPence }),
    );
    const before = await postings(jobId);

    expect((await resolve(card.id, 'cleared')).status).toBe(200);

    expect(asked).toEqual([expect.objectContaining({ amountPence: heldPence, paymentReferences: [first] })]);
    expect(await postings(jobId)).toBe(before);
    expect(await holds(jobId, 'unallocated_receipts')).toBe(heldPence);
    expect(await placing(jobId)).toEqual([]);
    expect(await refunds(jobId)).toEqual([]);
  });

  // The same call: a close while any part of the refund may still be made is refused, and changes
  // nothing. HAO-2170: that includes a close between the press's record of its attempt and its claim.
  it.each([
    ['between its record and its claim', 'stopped'],
    ['while its answer is unknown', 'unknown'],
    ['while one part of a split is refused and another can still be made', 'split'],
  ] as const)('closes no card as handled another way %s', async (_, when) => {
    const { jobId, first, second } = await paidTwice();
    await askedFor(jobId, 1500);
    const cardId = await idOf('refund:asked');
    let pressing: ReturnType<typeof resolve> | null = null;
    let release = () => {};
    if (when === 'stopped') {
      let reached!: () => void;
      const stopped = new Promise<void>((resolve) => (reached = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      pausing = { reached, gate };
      pressing = resolve('refund:asked', 'refunded');
      await stopped;
    } else if (when === 'unknown') {
      refundsPending = true;
      expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
      refundsPending = false;
    } else {
      let reached!: () => void;
      const stopped = new Promise<void>((resolve) => (reached = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      splitting = { refused: first, made: second, reached, gate };
      pressing = resolve('refund:asked', 'refunded');
      await stopped;
      clock = new Date(clock.getTime() + 6 * 60_000);
      await inside((scope) => holdStaleEffects(scope, clock));
      expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    }
    const card = () =>
      t.admin('select resolved_at, context, refund_claim from exceptions where id = $1', [cardId]);
    const left = await card();
    const before = await postings(jobId);

    expect((await resolve('refund:asked', 'cleared')).status).toBe(400);

    expect(await card()).toEqual(left);
    expect(await postings(jobId)).toBe(before);
    release();
    if (pressing) await pressing;
  });

  // The captain's choice for the held payment refund release: refunds pause during an update, from before
  // the new code serves until the older build has gone. A refund already asked still finishes and is
  // recorded, and the older build cannot send meanwhile (the first mate's call on that choice). Migration
  // 0207 holds the pause in the database; a press, and the close of a refused card, read it first and
  // write nothing.
  describe('a refund while refunds are paused for an update', () => {
    const pause = () => t.admin('select handy_pause_refunds()');
    const resume = () => t.admin('select handy_resume_refunds()');
    const effectRows = (cardId: string) =>
      t.admin<{ key: string }>('select effect_key as key from effect_intents where effect_key like $1', [
        `refund:refund:${cardId}:%`,
      ]);
    // The switch alone, past the resume's check, so a test that fails paused leaves the next one running.
    afterEach(() => t.admin('alter table effect_intents disable trigger effect_intents_refund_pause'));

    it('answers a press that refunds are paused, writing nothing and asking nothing, and refunds once they resume', async () => {
      const { jobId } = await paidTwice();
      await askedFor(jobId, 1500);
      const cardId = await idOf('refund:asked');
      const card = () =>
        t.admin('select resolved_at, context, refund_claim from exceptions where id = $1', [cardId]);
      const events = () =>
        t.admin('select idempotency_key from events where subject_id = $1 order by idempotency_key', [
          cardId,
        ]);
      const left = { card: await card(), events: await events() };
      await pause();

      const pressed = await resolve('refund:asked', 'refunded');

      expect([pressed.status, await pressed.json()]).toEqual([503, { error: 'refunds_paused' }]);
      expect({ card: await card(), events: await events() }).toEqual(left);
      expect({ asked, looked, checked }).toEqual({ asked: [], looked: [], checked: [] });
      expect(await effectRows(cardId)).toEqual([]);

      await resume();
      expect((await resolve('refund:asked', 'refunded')).status).toBe(200);
      expect(asked).toEqual([
        expect.objectContaining({ idempotencyKey: `refund:${cardId}:0`, amountPence: 1500 }),
      ]);
      expect(await inside((scope) => refundedOnJob(scope, jobId))).toBe(1500);
    });

    it('refuses the older build’s send and asks nothing, while a refund asked before the pause is made and booked', async () => {
      const { jobId, second } = await paidTwice();
      await askedFor(jobId, 1500);
      refundsPending = true;
      expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
      refundsPending = false;
      const [request] = asked;
      await inside((scope) =>
        raiseRefund(scope, {
          jobId,
          subjectId: 'later',
          amountPence: 1000,
          refundedPence: 0,
          by: TEST,
          at: clock,
        }),
      );
      const older = await olderReleaseRecords(
        'refund:later',
        'customer_request',
        await olderReleaseLooksUp(jobId),
      );
      await pause();

      const sent = await refundOnce(t.db, seeded.first, payments, older, clock, TEST).then(
        () => null,
        (error: unknown) => error,
      );

      expect(String(sent) + String((sent as { cause?: unknown } | null)?.cause)).toMatch(
        `refunds are paused for an update: nothing is asked of the payment provider under refund:${older.idempotencyKey}`,
      );
      expect(asked).toEqual([request]);
      expect(await effectRows(await idOf('refund:later'))).toEqual([]);

      telling = request!;
      expect(await tell(second)).toEqual({ ok: true, outcome: 'refunded' });
      expect(await closedAs(await idOf('refund:asked'))).toMatchObject({ resolution: 'refunded' });
      expect(await inside((scope) => refundedOnJob(scope, jobId))).toBe(1500);
      expect(asked).toEqual([request]);
    });

    it('closes a refused card as handled another way only once refunds resume', async () => {
      const { jobId, cardId } = await refusedWhole();
      const card = () =>
        t.admin('select resolved_at, context, refund_claim from exceptions where id = $1', [cardId]);
      const left = { card: await card(), postings: await postings(jobId) };
      await pause();

      const closing = await resolve('refund:asked', 'cleared');

      expect([closing.status, await closing.json()]).toEqual([503, { error: 'refunds_paused' }]);
      expect({ card: await card(), postings: await postings(jobId) }).toEqual(left);
      await resume();
      expect((await resolve('refund:asked', 'cleared')).status).toBe(200);
      expect(await closedAs(cardId)).toEqual({ resolution: 'cleared', reason: null });
    });
  });

  /**
   * A job paid twice whose held payment's card is open, and a refund Ben chose on it, whose attempt this
   * release recorded from the booking payment alone and a release from before effect keys then asked
   * the provider for itself, from every payment the job held, with no effect key, and its answer never
   * came. The provider makes it at `madeAt`, when given.
   */
  const olderReleaseAsked = async (refusal: string | null, madeAt?: Date) => {
    const { jobId, first, second } = await paidTwice();
    await matched(jobId, first);
    await askedFor(jobId, 1500);
    const askedId = await idOf('refund:asked');
    const attempt = (await inside((scope) =>
      prepareRefundAttempt(scope, {
        key: 'refund:asked',
        id: askedId,
        reason: 'customer_request',
        by: TEST,
        at: clock,
        amountPence: 1500,
        paymentReferences: [second],
      }),
    ))!;
    const older = {
      idempotencyKey: attempt,
      amountPence: 1500,
      currency: 'GBP' as const,
      jobId,
      businessId: seeded.first.businessId,
      ledgerKey: askedId,
      paymentReferences: [second, first],
    };
    if (madeAt) clock = madeAt;
    fake.failRefunds(refusal);
    await fake.refundPayment(older);
    fake.failRefunds(null);
    const effect = async () =>
      t.admin<{ state: string }>('select state from effect_intents where effect_key = $1', [
        `refund:${attempt}`,
      ]);
    return { jobId, first, second, askedId, attempt, older, effect };
  };

  // The review of HAO-1848, on rolling back: a first press reads every paid charge of the job under the
  // older release's key before it claims it. Every part made is that refund confirmed: it is booked as
  // refunded and the card closes, with nothing asked of the provider.
  it('books a refund an older release made itself as refunded on the first press, asking for nothing', async () => {
    const { jobId, first, second, askedId, attempt, effect } = await olderReleaseAsked(null);

    const pressed = await resolve('refund:asked', 'refunded');

    expect(pressed.status).toBe(200);
    expect(await pressed.json()).toMatchObject({ outcome: 'resolved' });
    expect(asked).toEqual([]);
    const read = expect.objectContaining({ idempotencyKey: attempt, paymentReferences: [second, first] });
    expect(checked).toEqual([read]);
    expect(looked).toEqual([read]);
    expect(await effect()).toEqual([{ state: 'confirmed' }]);
    expect(await refunds(jobId)).not.toContainEqual(expect.objectContaining({ id: 'refund:asked' }));
    expect(
      await t.admin('select count(*)::int as n from events where idempotency_key = $1', [
        `ledger.entry_posted:customer_refund:${askedId}`,
      ]),
    ).toEqual([{ n: 1 }]);
  });

  // The review of HAO-1848, on rolling back: the older release's refund is booked, and its tax point
  // taken, when the provider made it, as the provider's webhook would book it, so it falls in the month
  // it was made in: 23:30 on 31 October is still October in the UK. The card closes when Ben pressed.
  it("books an older release's refund in the period the provider made it, and closes its card at the press", async () => {
    const made = new Date('2026-10-31T23:30:00Z');
    const { askedId } = await olderReleaseAsked(null, made);
    clock = new Date('2026-11-02T09:00:00Z');

    expect((await resolve('refund:asked', 'refunded')).status).toBe(200);

    expect(asked).toEqual([]);
    expect(
      await t.admin(
        `select l.occurred_at, l.tax_point::text as tax_point from ledger_entries l
         join events e on e.business_id = l.business_id and e.subject_id = l.id where e.idempotency_key = $1`,
        [`ledger.entry_posted:customer_refund:${askedId}`],
      ),
    ).toEqual([{ occurred_at: made, tax_point: '2026-10-31' }]);
    expect(await t.admin('select resolved_at from exceptions where id = $1', [askedId])).toEqual([
      { resolved_at: new Date('2026-11-02T09:00:00Z') },
    ]);
  });

  // The review of HAO-1848, on rolling back: every part of the older release's refund refused, read on
  // every paid charge of the job, is recorded as refused on the same press, with nothing sent. The first
  // mate's call at HAO-2170's review: the card keeps the refund pending under its key, with Ben, and no
  // later press asks for it again.
  it('keeps a refund an older release had refused pending with Ben, sending nothing', async () => {
    const { jobId, askedId, attempt, effect } = await olderReleaseAsked('insufficient_funds');

    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    expect(await effect()).toEqual([{ state: 'failed' }]);
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);

    expect(asked).toEqual([]);
    expect(attempt).toBe(`refund:${askedId}:0`);
    expect(await inside((scope) => refundAttemptKey(scope, askedId))).toBe(attempt);
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: 'refund:asked', refundFailed: 'refund_pending', pendingPence: 1500 }),
    );
  });

  // The review of HAO-1848, on rolling back: an older release's refund that a complete read does not
  // settle, one part still with the provider, made only in part, or a read that could not be made, is
  // never claimed here: nothing is sent, and the card stays with Ben, saying the refund may have gone back.
  it.each(['not yet settled, and told of by the provider first', 'made only in part', 'not read'] as const)(
    'sends nothing on a first press after an older release asked for the refund itself: its refund %s',
    async (how) => {
      const { jobId, first, second, attempt, older, effect } = await olderReleaseAsked(null);
      if (how === 'not yet settled, and told of by the provider first') {
        refundsPending = true;
        telling = older;
        await tell(second);
      }
      if (how === 'made only in part')
        split = new Map([
          [first, 'made'],
          [second, 'refused'],
        ]);
      if (how === 'not read') looksRead = false;

      expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
      expect((await resolve('refund:asked', 'refunded')).status).toBe(502);

      expect(asked).toEqual([]);
      const read = expect.objectContaining({ idempotencyKey: attempt, paymentReferences: [second, first] });
      expect(checked).toEqual([read, read]);
      expect(await effect()).toEqual([{ state: 'intent' }]);
      expect(await refunds(jobId)).toContainEqual(
        expect.objectContaining({ id: 'refund:asked', refundFailed: 'refund_pending', pendingPence: 1500 }),
      );
    },
  );

  // The review of HAO-1848: a first press claims its key only once every paid charge of the job was read
  // and none holds a part under it. Until then it sends nothing; once it can, it sends.
  it.each(['does not answer', 'cannot find a charge'] as const)(
    'sends nothing on a first press while the provider %s, and sends once it reads every charge',
    async (read) => {
      const { jobId, first, second } = await paidTwice();
      await askedFor(jobId, 1500);
      askedRead = read;

      expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
      expect(asked).toEqual([]);
      askedRead = 'answers';
      expect((await resolve('refund:asked', 'refunded')).status).toBe(200);

      expect(checked).toEqual([
        expect.objectContaining({ paymentReferences: [second, first] }),
        expect.objectContaining({ paymentReferences: [second, first] }),
      ]);
      expect(asked).toEqual([
        expect.objectContaining({ amountPence: 1500, paymentReferences: [second, first] }),
      ]);
    },
  );

  // The review of HAO-1848: a refund Ben chose went back while the held payment's card held it off that
  // payment, and the provider cannot say what that refund drew on, either not answering or not finding the
  // held payment's charge. That is unknown, never unspent: nothing is asked for the held payment, it
  // stays held, and its money card comes back to Ben.
  it.each([
    ['Refund', 'does not answer', 'refunded'],
    ['Keep it held', 'does not answer', 'declined'],
    ['Refund', 'cannot find the charge', 'refunded'],
    ['Keep it held', 'cannot find the charge', 'declined'],
  ] as const)(
    'keeps a payment held and brings its card back when the provider cannot say what a refund drew on: %s, the provider %s',
    async (_, read, resolution) => {
      const { jobId, first, second, heldPence } = await paidTwice();
      const card = await matched(jobId, first);
      await askedFor(jobId, 1500);
      expect((await resolve('refund:asked', 'refunded')).status).toBe(200);
      drawsRead = read;

      const pressed = await resolve(card.id, resolution);

      expect(await pressed.json()).toMatchObject({ outcome: 'resolved', heldPayment: 'held' });
      expect(asked).toEqual([expect.objectContaining({ amountPence: 1500, paymentReferences: [second] })]);
      expect(await holds(jobId, 'unallocated_receipts')).toBe(heldPence);
      expect(await placing(jobId)).toEqual([expect.objectContaining({ amountPence: heldPence })]);
      expect(await refunds(jobId)).toEqual([]);
    },
  );

  it('asks nothing for a payment already given back, though the job holds another', async () => {
    const { jobId, first, third, heldPence } = await paidTwice({ thrice: true });
    const held = await holds(jobId, 'unallocated_receipts');
    const [firstCheckout, thirdCheckout] = await t.admin<{ id: string }>(
      'select id from checkouts where provider_reference = any($1) order by provider_reference = $2 desc',
      [[first, third], first],
    );
    const firstKey = firstCheckout!.id;
    const thirdKey = thirdCheckout!.id;
    expect((await resolve((await matched(jobId, first)).id, 'refunded')).status).toBe(200);
    // A second card for that same payment, as a stale one would be, while the job still holds the third.
    await inside((scope) =>
      raiseRefund(scope, {
        jobId,
        subjectId: `again:${firstKey}`,
        amountPence: heldPence,
        refundedPence: 0,
        reason: 'duplicate_payment',
        heldPaymentKey: firstKey,
        by: TEST,
        at: clock,
      }),
    );

    const pressed = await resolve(`refund:again:${firstKey}`, 'refunded');

    expect(await pressed.json()).toMatchObject({ outcome: 'resolved', heldPayment: 'gone' });
    expect(asked).toHaveLength(1);
    expect(await holds(jobId, 'unallocated_receipts')).toBe(held - heldPence);
    expect(await refunds(jobId)).toEqual([]);
    expect(await placing(jobId)).toEqual([
      expect.objectContaining({ id: `unallocated_payment:${thirdKey}` }),
    ]);
  });

  // The review of HAO-1848: a held payment's refund gave back money the job never sold, so what the
  // job was paid and refunded stays as the sale made it, a refund Ben chose still counts, and the cash
  // that went back counts both.
  it('leaves a held payment’s refund out of what the job was refunded, but not out of the cash', async () => {
    const { jobId, first, heldPence } = await paidTwice();
    // The balance paid, the work done and signed, and the handyman paid, before either refund.
    const paidPence = await inside(async (scope) => {
      const invoiceId = (await liveInvoiceId(scope, jobId))!;
      await pay(scope, invoiceId, (await invoiceBalance(scope, invoiceId)).outstandingPence, clock);
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
      const [lead] = await scope.tx
        .select({ partyId: schema.assignments.contractorPartyId })
        .from(schema.assignments)
        .where(and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.jobId, jobId)));
      // His papers, as Ben holds them before any payout: a verified tax standing and the signed agreement.
      await setContractorTaxProfile(scope, {
        partyId: lead!.partyId,
        legalName: 'Sam Sample',
        address: { line1: '3 Test Street', town: 'Nottingham', postcode: 'NG5 2BB' },
        cisStatus: 'registered_net',
        utr: '1234567890',
        cisVerificationReference: 'V0000000001',
        cisVerifiedAt: clock,
        by: TEST,
      });
      await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
      await acceptContractorAgreement(scope, {
        partyId: lead!.partyId,
        acceptedAt: clock,
        by: partyActor(lead!.partyId),
      });
      const payout = await approvePayout(scope, {
        jobId,
        contractorPartyId: lead!.partyId,
        labourPence: 1000,
        materialsPence: 0,
        signedOffAt: clock,
        by: TEST,
      });
      await markPayoutPaid(scope, {
        payoutId: payout.payoutId,
        provider: 'manual_bank_transfer',
        providerReference: `test-transfer:${payout.payoutId}`,
        paidAt: clock,
        by: TEST,
      });
      return (await invoiceBalance(scope, invoiceId)).paidPence;
    });
    // The held payment's card is open first, so the refund Ben chooses leaves that payment alone.
    const card = await matched(jobId, first);
    await askedFor(jobId, 1500);
    expect((await resolve('refund:asked', 'refunded')).status).toBe(200);
    expect(await (await resolve(card.id, 'refunded')).json()).toMatchObject({ heldPayment: 'refunded' });
    // The customer then says the work is not right: the completion card offers what is left to refund.
    await inside(async (scope) => {
      const [completion] = await scope.tx
        .select({ id: schema.jobCompletions.id })
        .from(schema.jobCompletions)
        .where(
          and(eq(schema.jobCompletions.businessId, scope.businessId), eq(schema.jobCompletions.jobId, jobId)),
        );
      await raiseException(scope, {
        kind: 'held',
        reason: 'completion_validation_failed',
        key: exceptionKey.completionValidation(jobId),
        context: { completionId: completion!.id, failures: ['customer_not_happy'] },
        jobId,
        by: TEST,
        at: clock,
      });
    });

    const sheet = await app.request(`${API}${API_ROUTES.jobSheet.path.replace(':jobId', jobId)}`, {
      headers: headers(),
    });
    expect(JobSheet.parse(await sheet.json()).desk).toMatchObject({ refundedPence: 1500 });
    const [invoice] = await inside((scope) => invoiceRows(scope, { jobIds: [jobId] }));
    expect(invoice).toMatchObject({ refundedPence: 1500 });
    const completionCard = (await queue(jobId)).find((item) => item.kind === 'held');
    expect(completionCard).toMatchObject({ completion: { refundablePence: paidPence - 1500 } });
    expect(await inside((scope) => jobMoneyBreaks(scope, jobId))).toEqual([
      expect.objectContaining({ check: 'refund_after_payout', actualPence: 1500 }),
    ]);
    expect(await inside((scope) => receiptsRefundedOnJob(scope, jobId))).toBe(1500);
    expect(await inside((scope) => refundsOfJobs(scope, [jobId]))).toEqual([
      expect.objectContaining({ jobId, amountPence: 1500 }),
    ]);
    expect(await inside((scope) => refundedOnJob(scope, jobId))).toBe(1500 + heldPence);
  });
});

/** A refund card's context as a release from before the claim reads it: strictly, so a key it does not know fails its read. */
const OLDER_REFUND_CONTEXT = z.strictObject({
  amountPence: z.number().int().min(0),
  refundAttempt: z
    .strictObject({
      key: z.string(),
      reason: z.enum(REFUND_REASONS),
      amountPence: z.number().int().min(0).optional(),
    })
    .optional(),
  refundFailed: z.string().optional(),
  pendingPence: z.number().int().min(0).optional(),
  guarantee: z.literal(true).optional(),
});

/**
 * What a release from before the refund claim records for a refund press before it asks the provider
 * (`prepareRefundAttempt` as that release has it): the attempt in the card's context, unless it finds
 * the card's current attempt there, with its event. Answers the request it then asks under, from every
 * payment the job holds, as that release asks.
 */
const olderReleaseRecords = async (
  cardKey: string,
  reason: RefundReason,
  paymentReferences: string[],
): Promise<RefundRequest> => {
  const card = await inside(async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(schema.exceptions)
      .where(
        and(
          eq(schema.exceptions.businessId, scope.businessId),
          eq(schema.exceptions.publicKey, cardKey),
          isNull(schema.exceptions.resolvedAt),
        ),
      )
      .for('update');
    const context = OLDER_REFUND_CONTEXT.parse(row!.context);
    const attempt = await refundAttemptKey(scope, row!.id);
    if (context.refundAttempt?.key !== attempt) {
      await scope.tx
        .update(schema.exceptions)
        .set({
          context: { ...context, refundAttempt: { key: attempt, reason, amountPence: context.amountPence } },
        })
        .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, row!.id)));
      await appendEvent(scope, {
        type: 'exception.refund_requested',
        actor: TEST,
        subjectId: row!.id,
        payload: { attempt, refundReason: reason },
        idempotencyKey: `exception.refund_requested:${attempt}`,
        occurredAt: clock,
        jobId: row!.jobId!,
      });
    }
    return { id: row!.id, jobId: row!.jobId!, attempt, amountPence: context.amountPence };
  });
  return {
    idempotencyKey: card.attempt,
    amountPence: card.amountPence,
    currency: 'GBP',
    jobId: card.jobId,
    businessId: seeded.first.businessId,
    ledgerKey: card.id,
    paymentReferences,
  };
};

/**
 * The payments a release from before the refund claim asks a refund from, looked up as it looks them up
 * on every press: every payment the job recorded, and every checkout held unallocated on it.
 */
const olderReleaseLooksUp = (jobId: string) =>
  inside(async (scope) => {
    const recorded = await scope.tx
      .select({ reference: schema.payments.providerReference })
      .from(schema.payments)
      .where(
        and(
          eq(schema.payments.businessId, scope.businessId),
          eq(schema.payments.jobId, jobId),
          eq(schema.payments.provider, payments.name),
        ),
      );
    const unallocated = await scope.tx
      .select({ reference: schema.checkouts.providerReference })
      .from(schema.checkouts)
      .where(
        and(
          eq(schema.checkouts.businessId, scope.businessId),
          eq(schema.checkouts.jobId, jobId),
          eq(schema.checkouts.provider, payments.name),
          isNotNull(schema.checkouts.unallocatedEntryId),
        ),
      );
    return [
      ...new Set([...recorded, ...unallocated].flatMap((row) => (row.reference ? [row.reference] : []))),
    ];
  });

/** What that release books of a refund the provider made, under the card's ledger key, as this one does. */
const olderReleaseBooks = (
  request: RefundRequest,
  refund: { amountPence: number; succeededAt: Date | null },
) =>
  inside((scope) =>
    refundCustomer(scope, {
      jobId: request.jobId,
      amountPence: refund.amountPence,
      by: TEST,
      at: refund.succeededAt ?? clock,
      idempotencyKey: request.ledgerKey!,
    }),
  );

/**
 * A refund card as a release from before the claim reads it (`refundOut` and `resolveException` as that
 * release has them): the refund out on it, which keeps that release from closing it any way but
 * refunded, and the reason it closes a refund with.
 */
const olderReleaseReads = async (cardId: string) => {
  const [card] = await t.admin<{ context: unknown }>('select context from exceptions where id = $1', [
    cardId,
  ]);
  const context = OLDER_REFUND_CONTEXT.parse(card!.context);
  const current = await inside((scope) => refundAttemptKey(scope, cardId));
  const out =
    context.pendingPence !== undefined
      ? { amountPence: context.pendingPence }
      : context.refundAttempt?.key === current
        ? { amountPence: context.refundAttempt.amountPence ?? context.amountPence }
        : null;
  return { out, reason: context.refundAttempt?.reason };
};

/**
 * What a release from before the claim records when the provider refused a refund (`noteRefundFailed`
 * as that release has it): the reason on the card, and a refund failure, which moves it to a new key.
 * The database refuses it since this release's migration (`events_refund_key_fence`); `beforeFence`
 * writes it as that release did before the migration ran, the fence off for that one write.
 */
const olderReleaseNotesRefusal = async (
  cardId: string,
  reason: string,
  { beforeFence = false }: { beforeFence?: boolean } = {},
) => {
  if (beforeFence) await t.admin('alter table events disable trigger events_refund_key_fence');
  try {
    await olderReleaseWritesRefusal(cardId, reason);
  } finally {
    if (beforeFence) await t.admin('alter table events enable trigger events_refund_key_fence');
  }
};

const olderReleaseWritesRefusal = (cardId: string, reason: string) =>
  inside(async (scope) => {
    const [row] = await scope.tx
      .select()
      .from(schema.exceptions)
      .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, cardId)))
      .for('update');
    const context: Record<string, unknown> = {
      ...OLDER_REFUND_CONTEXT.parse(row!.context),
      refundFailed: reason,
    };
    delete context.pendingPence;
    const [tries] = await scope.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.subjectId, cardId),
          eq(schema.events.type, 'exception.refund_failed'),
        ),
      );
    await scope.tx
      .update(schema.exceptions)
      .set({ context })
      .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, cardId)));
    await appendEvent(scope, {
      type: 'exception.refund_failed',
      actor: TEST,
      subjectId: cardId,
      payload: { reason },
      idempotencyKey: `exception.refund_failed:${cardId}:${tries!.n}`,
      occurredAt: clock,
      jobId: row!.jobId!,
    });
  });

/** How a card was closed, and the refund reason its close recorded. */
const closedAs = async (cardId: string) => {
  const [closed] = await t.admin<{ resolution: string | null; reason: string | null }>(
    `select x.resolution, e.payload->>'refundReason' as reason from exceptions x
      left join events e on e.subject_id = x.id and e.type = 'exception.resolved' where x.id = $1`,
    [cardId],
  );
  return closed;
};

/** A goodwill refund Ben chooses to give on the job, of the payment that booked it. */
const goodwill = (jobId: string, amountPence: number) =>
  inside((scope) =>
    raiseRefund(scope, {
      jobId,
      subjectId: 'asked',
      amountPence,
      refundedPence: 0,
      reason: 'goodwill',
      by: TEST,
      at: clock,
    }),
  );

// The review of HAO-1848, on the cutover: a release from before the refund claim may still run or drain
// beside this one. It reads and writes a card's refund attempt in the card's context, so this release
// writes the attempt there as well as in its claim, which alone names the payments it asks from.
describe('a refund while a release from before the refund claim still runs', () => {
  // The first mate's call at that review: an attempt that release recorded names no payments, so a press
  // here asks the provider nothing under it, even once the job holds a payment that release never looked
  // up, and that release's own send refunds it once.
  it.each([
    ['before it claims the effect key', false],
    ['at the provider, once it has claimed the effect key', true],
  ])(
    "asks nothing under that release's attempt held past its commit %s, though another payment arrived since",
    async (_, atProvider) => {
      const { jobId, first, second } = await paidTwice({ tellFirst: false });
      await askedFor(jobId, 1500);
      const cardId = await idOf('refund:asked');
      // That release records a goodwill refund on the card, from the payments it looks up, and commits.
      const request = await olderReleaseRecords('refund:asked', 'goodwill', await olderReleaseLooksUp(jobId));
      expect(request.paymentReferences).toEqual([second]);
      let release = () => {};
      let held: ReturnType<typeof refundOnce> | null = null;
      if (atProvider) {
        let reached!: () => void;
        const sending = new Promise<void>((resolve) => (reached = resolve));
        const gate = new Promise<void>((resolve) => (release = resolve));
        held = refundOnce(
          t.db,
          seeded.first,
          {
            ...payments,
            refundPayment: async (asking) => {
              reached();
              await gate;
              return payments.refundPayment(asking);
            },
          },
          request,
          clock,
          TEST,
        );
        await sending;
      }
      // Her first payment, told of late, is held on the job: that release would look up both now.
      expect(await tell(first)).toMatchObject({ outcome: 'unallocated' });
      expect(await olderReleaseLooksUp(jobId)).toEqual([second, first]);

      // Ben presses Refund here meanwhile: the provider is asked nothing, not even a read, and the card
      // stays open as that release left it, its attempt and reason kept.
      const card = () =>
        t.admin('select resolved_at, context, refund_claim from exceptions where id = $1', [cardId]);
      const left = await card();
      expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
      expect({ asked, checked, looked }).toEqual({ asked: [], checked: [], looked: [] });
      expect(await card()).toEqual(left);
      expect(await olderReleaseReads(cardId)).toEqual({ out: { amountPence: 1500 }, reason: 'goodwill' });

      // That release's send goes on, and gives back from the booking payment alone, once.
      release();
      const made = await (held ?? refundOnce(t.db, seeded.first, payments, request, clock, TEST));
      expect(made).toMatchObject({ status: 'succeeded', amountPence: 1500 });
      expect(asked).toEqual([request]);
      const drewOn = (paymentReference: string) =>
        fake.refundDrewOn!({
          businessId: seeded.first.businessId,
          jobId,
          paymentReference,
          idempotencyKeys: [request.idempotencyKey],
        });
      expect({ booking: await drewOn(second), late: await drewOn(first) }).toEqual({
        booking: [request.idempotencyKey],
        late: [],
      });
      expect(await olderReleaseBooks(request, made!)).toMatchObject({ recorded: true });
      // The provider's word reaches this release, which books nothing more and closes the card.
      telling = request;
      expect(await tell(first)).toEqual({ ok: true, outcome: 'already_refunded' });

      expect(asked).toEqual([request]);
      expect(await inside((scope) => refundedOnJob(scope, jobId))).toBe(1500);
      // It closes as refunded for the reason that release's press recorded, not the card's own.
      expect(await closedAs(cardId)).toEqual({ resolution: 'refunded', reason: 'goodwill' });
    },
  );

  // The first mate's call at that review: an attempt this release recorded names its payments, and a
  // retry asks from exactly those, never from the payments the job holds now.
  it("asks a retry of this release's attempt from exactly the payments its claim names, though another payment arrived since", async () => {
    const { jobId, first, second } = await paidTwice({ tellFirst: false });
    await askedFor(jobId, 1500);
    const cardId = await idOf('refund:asked');
    // A press recorded its attempt from the booking payment, the one the job held, and stopped there.
    await inside((scope) =>
      prepareRefundAttempt(scope, {
        key: 'refund:asked',
        id: cardId,
        reason: 'customer_request',
        by: TEST,
        at: clock,
        amountPence: 1500,
        paymentReferences: [second],
      }),
    );
    expect(await tell(first)).toMatchObject({ outcome: 'unallocated' });

    expect((await resolve('refund:asked', 'refunded')).status).toBe(200);

    expect(asked).toEqual([
      expect.objectContaining({
        idempotencyKey: `refund:${cardId}:0`,
        amountPence: 1500,
        paymentReferences: [second],
      }),
    ]);
  });

  // The first mate's call at that review: a press never ends a refund as refused, nor moves its card to a
  // new key, from the payments it read at its commit. Here it stops there, her first payment arrives, and
  // that release claims the attempt and asks from both: the provider makes the part on the late payment
  // and refuses the part on the booking payment. The refused part alone is no refusal of the refund.
  it.each([
    ['still out', false],
    ['recorded as refused by another of its presses, from the booking payment alone', true],
  ])(
    "never ends that release's split refund as refused, nor asks again under a new key, after a press stopped at its commit: its refund %s",
    async (_, refusedFromBooking) => {
      const { jobId, first, second } = await paidTwice({ tellFirst: false });
      await askedFor(jobId, 1500);
      const cardId = await idOf('refund:asked');
      let reached!: () => void;
      const stopped = new Promise<void>((resolve) => (reached = resolve));
      let release!: () => void;
      pausing = { reached, gate: new Promise<void>((resolve) => (release = resolve)) };
      const pressing = resolve('refund:asked', 'refunded');
      await stopped;
      const [card] = await t.admin<{ claim: { paymentReferences: string[] } }>(
        'select refund_claim as claim from exceptions where id = $1',
        [cardId],
      );
      expect(card!.claim.paymentReferences).toEqual([second]);
      expect(await tell(first)).toMatchObject({ outcome: 'unallocated' });
      // That release presses: it finds this press's attempt in the card's context and asks under it,
      // from both payments, claiming the effect key first.
      const request = await olderReleaseRecords(
        'refund:asked',
        'customer_request',
        await olderReleaseLooksUp(jobId),
      );
      expect(request).toMatchObject({
        idempotencyKey: `refund:${cardId}:0`,
        paymentReferences: [second, first],
      });
      refundsPending = true;
      expect(await refundOnce(t.db, seeded.first, payments, request, clock, TEST)).toMatchObject({
        status: 'pending',
      });
      refundsPending = false;
      split = new Map([
        [first, 'made'],
        [second, 'refused'],
      ]);
      // Another of its presses, which looked up the booking payment alone before her payment arrived,
      // reads the refund there as refused, records that, and stops before it notes it on the card.
      if (refusedFromBooking)
        expect(
          await refundOnce(
            t.db,
            seeded.first,
            payments,
            { ...request, paymentReferences: [second] },
            clock,
            TEST,
          ),
        ).toMatchObject({ status: 'failed' });
      const effect = () =>
        t.admin<{ state: string }>('select state from effect_intents where effect_key = $1', [
          `refund:${request.idempotencyKey}`,
        ]);
      const left = await effect();

      release();
      expect((await pressing).status).toBe(502);
      expect((await resolve('refund:asked', 'refunded')).status).toBe(502);

      // Nothing here ends it: the effect is as that release left it, the card keeps its attempt's key,
      // and the provider was asked for the £15 once.
      expect(await effect()).toEqual(left);
      expect(left).toEqual([{ state: refusedFromBooking ? 'failed' : 'submitted_unknown' }]);
      expect(await inside((scope) => refundAttemptKey(scope, cardId))).toBe(request.idempotencyKey);
      expect(await refunds(jobId)).toContainEqual(
        expect.objectContaining({ id: 'refund:asked', refundFailed: 'refund_pending', pendingPence: 1500 }),
      );
      expect(asked).toEqual([request]);
      // Each press read the refund on both payments, as the job held them when it read.
      expect(looked.slice(refusedFromBooking ? 1 : 0).map((read) => read.paymentReferences)).toEqual([
        [second, first],
        [second, first],
      ]);
    },
  );

  // The first mate's call at that review, on the cutover boundary: this release does not trust a move to
  // a new key it did not make. Before this release's migration fenced it, a press of that release that
  // looked up the booking payment alone read the refund there as refused and noted that on the card,
  // which moved it to a new key, though the part on the late payment was made. A press here under the
  // new key reads the keys before it on every payment of the job first, and sends nothing.
  it('sends nothing under a key that release moved the card to before the fence while a part under the key before it was made', async () => {
    const { jobId, first, second } = await paidTwice({ tellFirst: false });
    await askedFor(jobId, 1500);
    const cardId = await idOf('refund:asked');
    // One press of that release records the attempt from the booking payment, the one the job holds.
    const early = await olderReleaseRecords(
      'refund:asked',
      'customer_request',
      await olderReleaseLooksUp(jobId),
    );
    expect(early.paymentReferences).toEqual([second]);
    expect(await tell(first)).toMatchObject({ outcome: 'unallocated' });
    // Another asks under the same attempt from both payments: the provider makes the part on the late
    // payment and refuses the part on the booking payment.
    const request = await olderReleaseRecords(
      'refund:asked',
      'customer_request',
      await olderReleaseLooksUp(jobId),
    );
    expect(request).toMatchObject({
      idempotencyKey: early.idempotencyKey,
      paymentReferences: [second, first],
    });
    refundsPending = true;
    expect(await refundOnce(t.db, seeded.first, payments, request, clock, TEST)).toMatchObject({
      status: 'pending',
    });
    refundsPending = false;
    split = new Map([
      [first, 'made'],
      [second, 'refused'],
    ]);
    // The first press reads the refund on the booking payment alone as refused, and notes that on the card.
    expect(await refundOnce(t.db, seeded.first, payments, early, clock, TEST)).toMatchObject({
      status: 'failed',
      failure: 'insufficient_funds',
    });
    await olderReleaseNotesRefusal(cardId, 'insufficient_funds', { beforeFence: true });
    const moved = await inside((scope) => refundAttemptKey(scope, cardId));
    expect(moved).toBe(`refund:${cardId}:1`);

    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);

    // The provider was asked for the £15 once, nothing is recorded under the new key, and the card stays
    // with Ben under it, the refund pending.
    expect(asked).toEqual([request]);
    expect(
      await t.admin('select count(*)::int as n from effect_intents where effect_key = $1', [
        `refund:${moved}`,
      ]),
    ).toEqual([{ n: 0 }]);
    expect(await inside((scope) => refundAttemptKey(scope, cardId))).toBe(moved);
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: 'refund:asked', refundFailed: 'refund_pending', pendingPence: 1500 }),
    );

    // The first mate's call on pausing refunds during updates, and HAO-2170: that release, still able to
    // act, records its attempt under the new key and sends it, as it does. The database refuses its
    // claim, since a part under the key before was made, and the provider is asked nothing under it.
    const later = await olderReleaseRecords(
      'refund:asked',
      'customer_request',
      await olderReleaseLooksUp(jobId),
    );
    expect(later.idempotencyKey).toBe(moved);
    const sent = await refundOnce(t.db, seeded.first, payments, later, clock, TEST).then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(sent) + String((sent as { cause?: unknown } | null)?.cause)).toMatch(
      `refund refund:${moved} is under a key moved past one already asked of the payment provider`,
    );
    expect(asked).toEqual([request]);
    expect(
      await t.admin('select count(*)::int as n from effect_intents where effect_key = $1', [
        `refund:${moved}`,
      ]),
    ).toEqual([{ n: 0 }]);
  });

  // HAO-2170: a card that release moved to a new key after the provider refused the key before keeps
  // that refusal in its context while a new attempt under the new key is out. The desk reads the refund
  // out as pending, never as refused, so it never asks Ben to refund it another way while the new
  // attempt may still be made; and the close as handled another way is refused.
  it('reads a refund asked anew under a later key as pending, never as the refusal of the key before it', async () => {
    const { jobId } = await paidTwice();
    await askedFor(jobId, 1500);
    const cardId = await idOf('refund:asked');
    const early = await olderReleaseRecords(
      'refund:asked',
      'customer_request',
      await olderReleaseLooksUp(jobId),
    );
    fake.failRefunds('insufficient_funds');
    expect(await refundOnce(t.db, seeded.first, payments, early, clock, TEST)).toMatchObject({
      status: 'failed',
    });
    fake.failRefunds(null);
    await olderReleaseNotesRefusal(cardId, 'insufficient_funds', { beforeFence: true });
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: 'refund:asked', refundFailed: 'insufficient_funds' }),
    );
    // That release records its next attempt under the new key, keeping the refusal in the card's context.
    const later = await olderReleaseRecords(
      'refund:asked',
      'customer_request',
      await olderReleaseLooksUp(jobId),
    );
    expect(later.idempotencyKey).toBe(`refund:${cardId}:1`);
    expect(await olderReleaseReads(cardId)).toEqual({
      out: { amountPence: 1500 },
      reason: 'customer_request',
    });

    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: 'refund:asked', refundFailed: 'refund_pending', pendingPence: 1500 }),
    );
    expect((await resolve('refund:asked', 'cleared')).status).toBe(400);
    expect(await closedAs(cardId)).toMatchObject({ resolution: null });
  });

  // HAO-2170: the fence refused that release's hold while an earlier refund on the job is out, so its
  // press, and its cancel, failed. The hold asks nothing under the key it leaves, so the fence takes it,
  // as that release writes it, and that release answers its press as a hold. Once the earlier refund is
  // made, a press here refunds the held card once, under the key the hold moved it to.
  it('takes that release’s hold while an earlier refund on the job is out, as it wrote it', async () => {
    const { jobId } = await paidTwice();
    await askedFor(jobId, 1500);
    refundsPending = true;
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    const [first] = asked;
    await inside((scope) =>
      raiseRefund(scope, {
        jobId,
        subjectId: 'later',
        amountPence: 1000,
        refundedPence: 0,
        by: TEST,
        at: clock,
      }),
    );
    const laterId = await idOf('refund:later');

    await olderReleaseWritesRefusal(laterId, EARLIER_REFUND_OUTSTANDING);

    expect(await inside((scope) => refundAttemptKey(scope, laterId))).toBe(`refund:${laterId}:1`);
    expect(await refunds(jobId)).toContainEqual(
      expect.objectContaining({ id: 'refund:later', refundFailed: EARLIER_REFUND_OUTSTANDING }),
    );
    expect(asked).toEqual([first]);

    refundsPending = false;
    expect((await resolve('refund:asked', 'refunded')).status).toBe(200);
    expect((await resolve('refund:later', 'refunded')).status).toBe(200);
    expect(asked).toEqual([
      first,
      expect.objectContaining({ idempotencyKey: `refund:${laterId}:1`, amountPence: 1000 }),
    ]);
    expect(await inside((scope) => refundedOnJob(scope, jobId))).toBe(2500);
  });

  it("asks nothing when that release hears of this release's refund from the provider, and books it once", async () => {
    const { jobId, second, first } = await paidTwice();
    await goodwill(jobId, 1500);
    const cardId = await idOf('refund:asked');
    refundsPending = true;
    expect((await resolve('refund:asked', 'refunded')).status).toBe(502);
    refundsPending = false;
    const request: RefundRequest = {
      idempotencyKey: `refund:${cardId}:0`,
      amountPence: 1500,
      currency: 'GBP',
      jobId,
      businessId: seeded.first.businessId,
      ledgerKey: cardId,
      paymentReferences: [second, first],
    };
    expect(asked).toEqual([request]);
    // While it is out, that release sees it, and the reason it would close it with.
    expect(await olderReleaseReads(cardId)).toEqual({ out: { amountPence: 1500 }, reason: 'goodwill' });

    // The provider's webhook reaches that release: it reads the refund under its key and books it.
    const { refund } = await confirmHeldRefund(t.db, seeded.first, payments, request, clock);
    expect(refund).toMatchObject({ status: 'succeeded', amountPence: 1500 });
    expect(await olderReleaseBooks(request, refund!)).toMatchObject({ recorded: true });
    // Its next delivery reaches this release, which books nothing more and closes the card.
    telling = request;
    expect(await tell(first)).toEqual({ ok: true, outcome: 'already_refunded' });

    expect(asked).toEqual([request]);
    expect(await inside((scope) => refundedOnJob(scope, jobId))).toBe(1500);
    expect(await closedAs(cardId)).toEqual({ resolution: 'refunded', reason: 'goodwill' });
  });

  it('keeps a card whose refund answer never came from being closed by that release, with its reason', async () => {
    const { jobId, first, second } = await paidTwice();
    await goodwill(jobId, 1500);
    const cardId = await idOf('refund:asked');
    // This release recorded the attempt as a press does before asking the provider, and stopped there.
    await inside((scope) =>
      prepareRefundAttempt(scope, {
        key: 'refund:asked',
        id: cardId,
        reason: 'goodwill',
        by: TEST,
        at: clock,
        amountPence: 1500,
        paymentReferences: [second, first],
      }),
    );

    expect(await olderReleaseReads(cardId)).toEqual({ out: { amountPence: 1500 }, reason: 'goodwill' });
    // Nor does this release close it any way but refunded: it is not refused, so it is not handled another way.
    expect((await resolve('refund:asked', 'declined')).status).toBe(400);
    expect(await closedAs(cardId)).toEqual({ resolution: null, reason: null });
  });

  it("still reads an attempt kept only as the card's claim as out, and never closes the card as refused", async () => {
    const { jobId, first, second } = await paidTwice();
    await goodwill(jobId, 1500);
    const cardId = await idOf('refund:asked');
    await inside(async (scope) => {
      await prepareRefundAttempt(scope, {
        key: 'refund:asked',
        id: cardId,
        reason: 'goodwill',
        by: TEST,
        at: clock,
        amountPence: 1500,
        paymentReferences: [second, first],
      });
      // The context copy gone, the claim beside it left as it was written.
      await scope.tx
        .update(schema.exceptions)
        .set({ context: { amountPence: 1500 } })
        .where(and(eq(schema.exceptions.businessId, scope.businessId), eq(schema.exceptions.id, cardId)));
      await appendEvent(scope, {
        type: 'exception.context_changed',
        actor: TEST,
        subjectId: cardId,
        payload: {},
        idempotencyKey: `exception.context_changed:${cardId}:0`,
        occurredAt: clock,
        jobId,
      });
    });

    expect((await resolve('refund:asked', 'declined')).status).toBe(400);
    expect(await closedAs(cardId)).toEqual({ resolution: null, reason: null });
  });

  it("writes this release's attempt as the card's claim, with its payments, and in its context, and asks once", async () => {
    const { jobId, first, second } = await paidTwice();
    await askedFor(jobId, 1500);
    const cardId = await idOf('refund:asked');

    const pressed = await resolve('refund:asked', 'refunded');

    expect(pressed.status).toBe(200);
    expect(asked).toEqual([
      expect.objectContaining({
        idempotencyKey: `refund:${cardId}:0`,
        amountPence: 1500,
        paymentReferences: [second, first],
      }),
    ]);
    const attempt = { key: `refund:${cardId}:0`, reason: 'customer_request', amountPence: 1500 };
    const [card] = await t.admin<{ claim: unknown; context: Record<string, unknown> }>(
      'select refund_claim as claim, context from exceptions where id = $1',
      [cardId],
    );
    expect(card).toEqual({
      claim: { ...attempt, paymentReferences: [second, first] },
      context: { amountPence: 1500, refundAttempt: attempt },
    });
  });
});
