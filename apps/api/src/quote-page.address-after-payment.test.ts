/**
 * A job paid with only a full postcode, driven as the customer, the payment provider, the handyman,
 * the finished-job command and the worker's two clocks drive it. Intent: piece 1 of the approved
 * checkout plan. Payment and the deposit invoice need only a full postcode; the booked page asks for
 * the address; one message goes after two hours; Ben gets a card a day before the visit, Priority
 * with a day picked included, or when the address given is outside the quoted area; setting off and
 * the final invoice still need the full address. Invented people, an embedded Postgres, the fake
 * providers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFakeProviders, triedThroughSuspension } from '@handy-os/comms/testing';
import {
  QUOTE_PAGE_ROUTES,
  queueMaxAttempts,
  quoteLinkPath,
  QuoteCheckoutStarted,
  QuotePageView,
  type QuoteCheckoutRequest,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { listOpenExceptions } from '@handy-os/desk';
import {
  completeJob,
  createFakeDocumentStore,
  createFakePaymentProvider,
  ServiceAddressRequiredError,
  type FakePaymentProvider,
} from '@handy-os/money';
import { addCompletionPhoto, addValidatedCompletion, TEST } from '@handy-os/money/testing';
import { reportProgress, runAddressAsk, runAddressCheck } from '@handy-os/orchestration';
import { givePostcodeOnly, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_address_after_payment_test_only';
/** The day after tomorrow, so the day before the visit is still ahead at payment. */
const THU = '2026-10-08';
const DEPOSIT: QuoteCheckoutRequest = {
  day: THU,
  slot: 'am',
  paymentOption: 'deposit_then_balance',
  startWithinCancellationPeriod: true,
};
const ADDRESS = { line1: '7 Fiction Row', town: 'Nottingham', postcode: 'NG1 1AA' };

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let payments: FakePaymentProvider;
let providers: ReturnType<typeof createFakeProviders>;
let routes: (request: Request) => Promise<Response>;
let now: Date;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
}, 120_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  now = NOW;
  payments = createFakePaymentProvider({ now: () => now });
  providers = createFakeProviders();
  routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: WEB,
    now: () => now,
    onError: (error) => console.error(error),
  });
});

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (to: string, body: unknown) =>
  routes(
    new Request(`${API}${to}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
const page = async (token: string) =>
  QuotePageView.parse(await (await routes(new Request(`${API}${path('view', token)}`))).json());

/** A quoted job whose enquiry gave only the postcode, with its handyman's clear diary. */
async function postcodeOnlyQuote() {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman });
  await givePostcodeOnly(t.db, seeded.first, fixture.jobId, 'NG1 1AA');
  return { ...fixture, handyman };
}

async function pay(token: string, choice: object = DEPOSIT) {
  const response = await post(path('checkout', token), choice);
  expect(response.status).toBe(200);
  const reference = QuoteCheckoutStarted.parse(await response.json())
    .payUrl.split('/')
    .at(-1)!;
  payments.settlePayment(reference, now);
  const delivery = payments.webhookFor(reference, SECRET, now);
  const paid = await routes(
    new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
  expect(await paid.json()).toEqual({ ok: true, outcome: 'booked' });
}

/** The two clocks a payment queued for a job, as the queue holds them. */
async function clocks(jobId: string) {
  const rows = await t.admin<{ type: string; payload: unknown; run_at: string | Date }>(
    `select type, payload, run_at from queue.jobs
     where payload->>'jobId' = $1 and type like 'booking.address%' order by type, run_at`,
    [jobId],
  );
  return rows.map((row) => ({
    type: row.type,
    payload: row.payload as { jobId: string; checkoutId: string; raised?: true },
    runAt: new Date(row.run_at).toISOString(),
  }));
}
async function clock(jobId: string, type: 'booking.address_ask' | 'booking.address_check') {
  return (await clocks(jobId)).find((row) => row.type === type)!.payload;
}

const ask = async (jobId: string, at: Date) =>
  runAddressAsk(t.db, seeded.first, await clock(jobId, 'booking.address_ask'), {
    gate: { providers, now: () => at },
    webBaseUrl: WEB,
    now: at,
  });
const check = async (jobId: string, at: Date) =>
  runAddressCheck(t.db, seeded.first, await clock(jobId, 'booking.address_check'), at);
/** The same watch, as its successor carries it once the card has been raised. */
const checkAfterCard = async (jobId: string, at: Date) =>
  runAddressCheck(t.db, seeded.first, { ...(await clock(jobId, 'booking.address_check')), raised: true }, at);

const cards = async (jobId: string) =>
  (await withBusiness(t.db, seeded.first, listOpenExceptions))
    .filter((card) => card.jobId === jobId)
    .map((card) => ({ kind: card.kind, reason: card.reason }));
const asksSent = () =>
  providers.messaging.sent.filter((m) => m.body.includes('We still need the full address'));

describe('paying with only a full postcode', () => {
  it('takes the payment, issues the deposit invoice, then asks for the address on the booked page', async () => {
    const { token, jobId } = await postcodeOnlyQuote();
    expect((await page(token)).serviceAddress).toEqual({ needed: false, postcode: 'NG1 1AA' });
    await pay(token);

    expect(
      await t.admin('select 1 from invoices where business_id = $1 and job_id = $2', [
        seeded.first.businessId,
        jobId,
      ]),
    ).toHaveLength(1);
    const booked = await page(token);
    expect(booked.state).toBe('accepted');
    expect(booked.serviceAddress).toEqual({ needed: true, postcode: 'NG1 1AA' });
    expect(await clocks(jobId)).toMatchObject([
      { type: 'booking.address_ask', runAt: '2026-10-06T12:00:00.000Z' },
      { type: 'booking.address_check', runAt: '2026-10-06T10:00:00.000Z' },
    ]);

    const saved = await post(path('serviceAddress', token), ADDRESS);
    expect(saved.status).toBe(200);
    const after = QuotePageView.parse(await saved.json());
    expect(after.state).toBe('accepted');
    expect(after.serviceAddress).toBeUndefined();
    expect(JSON.stringify(after)).not.toContain('Fiction Row');
    expect(
      await t.admin(
        `select payload from events where business_id = $1 and job_id = $2 and type = 'property.address_recorded'
         and actor like 'party:%'`,
        [seeded.first.businessId, jobId],
      ),
    ).toEqual([{ payload: {} }]);
  });

  it('asks nothing and queues no clock when the job already has its full address', async () => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const { token, jobId } = await seedQuoteFixture(t.db, seeded.first, { handyman });
    await pay(token);
    expect((await page(token)).serviceAddress).toBeUndefined();
    expect(await clocks(jobId)).toEqual([]);
  });

  it('refuses setting off and the final invoice until the full address is given', async () => {
    const { token, jobId, handyman } = await postcodeOnlyQuote();
    await pay(token);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await addCompletionPhoto(scope, jobId);
      await addValidatedCompletion(scope, jobId);
    });
    const setOff = () =>
      reportProgress(
        t.db,
        seeded.first,
        { jobId, byPartyId: handyman, step: 'on_my_way' },
        { providers, now: () => now },
      );
    const finish = () =>
      completeJob(
        t.db,
        seeded.first,
        { jobId, by: TEST },
        {
          provider: payments,
          pdf: { documents: createFakeDocumentStore(), publicBaseUrl: API },
          deliver: async () => {},
          at: now,
        },
      );
    await expect(setOff()).rejects.toMatchObject({
      code: 'not_ready',
      failures: ['A full service address is needed before the visit.'],
    });
    await expect(finish()).rejects.toBeInstanceOf(ServiceAddressRequiredError);

    expect((await post(path('serviceAddress', token), ADDRESS)).status).toBe(200);
    await expect(setOff()).resolves.toBeDefined();
    await expect(finish()).resolves.toBeDefined();
    const late = await post(path('serviceAddress', token), ADDRESS);
    expect([late.status, await late.json()]).toEqual([409, { error: 'already_accepted' }]);
  });
});

describe('the one message two hours after paying', () => {
  it('sends the booking link once', async () => {
    const { token, jobId } = await postcodeOnlyQuote();
    await pay(token);
    const due = new Date('2026-10-06T12:00:00Z');
    expect(await ask(jobId, due)).toBe('sent');
    await ask(jobId, due);
    expect(asksSent()).toHaveLength(1);
    expect(asksSent()[0]!.body).toContain(`${WEB}${quoteLinkPath(token)}`);
  });

  it('waits for contact hours', async () => {
    const { token, jobId } = await postcodeOnlyQuote();
    await pay(token);
    // 22:00 in the UK.
    expect(await ask(jobId, new Date('2026-10-06T21:00:00Z'))).toBe('deferred');
    expect(asksSent()).toEqual([]);
    expect(
      (await clocks(jobId)).filter((row) => row.type === 'booking.address_ask').map((row) => row.runAt),
    ).toEqual(['2026-10-06T12:00:00.000Z', '2026-10-07T07:00:00.000Z']);
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  describe('while Twilio refuses every send until the last try', () => {
    const tries = queueMaxAttempts('booking.address_ask');
    /** Each try of one job from `first`, spaced as the queue's backoff spaces them: 30 seconds, doubling. */
    const triesFrom = (first: string) =>
      Array.from({ length: tries }, (_, n) => new Date(Date.parse(first) + 30_000 * (2 ** n - 1)));
    /** The job's try at each of `times` in turn. */
    const askAt = (jobId: string, times: Date[]) => async (suspended: typeof providers) => {
      const at = times.shift()!;
      return runAddressAsk(t.db, seeded.first, await clock(jobId, 'booking.address_ask'), {
        gate: { providers: suspended, now: () => at },
        webBaseUrl: WEB,
        now: at,
      });
    };

    it('goes on the last try of its job', async () => {
      const { token, jobId } = await postcodeOnlyQuote();
      await pay(token);
      const asked = await triedThroughSuspension(tries, askAt(jobId, triesFrom('2026-10-06T12:00:00Z')));
      expect(asked.outcomes).toEqual([...Array<string>(tries - 1).fill('retry'), 'sent']);
      expect(asked.sent).toEqual([
        expect.objectContaining({ body: expect.stringContaining(`${WEB}${quoteLinkPath(token)}`) }),
      ]);
    });

    // The job's eighth try, from 7pm in the UK, comes after 8pm and hands the message to a job the
    // next morning, which goes on from the keys the evening used.
    it('goes on the last try of the next morning’s job after the evening’s tries ran past contact hours', async () => {
      const { token, jobId } = await postcodeOnlyQuote();
      await pay(token);
      const times = [...triesFrom('2026-10-06T18:00:00Z'), ...triesFrom('2026-10-07T07:00:00Z')];
      expect(times[tries - 1]).toEqual(new Date('2026-10-06T19:03:30Z'));
      const asked = await triedThroughSuspension(2 * tries, askAt(jobId, times));
      expect(asked.outcomes).toEqual([
        ...Array<string>(tries - 1).fill('retry'),
        'deferred',
        ...Array<string>(tries - 1).fill('retry'),
        'sent',
      ]);
      expect(asked.sent).toEqual([
        expect.objectContaining({ body: expect.stringContaining(`${WEB}${quoteLinkPath(token)}`) }),
      ]);
    });
  });

  it('sends nothing once the address is saved', async () => {
    const { token, jobId } = await postcodeOnlyQuote();
    await pay(token);
    await post(path('serviceAddress', token), ADDRESS);
    expect(await ask(jobId, new Date('2026-10-06T12:00:00Z'))).toBe('not_needed');
    expect(asksSent()).toEqual([]);
  });
});

describe("Ben's card for a missing address", () => {
  it('comes at 8am the day before the visit, and goes once the address is saved', async () => {
    const { token, jobId } = await postcodeOnlyQuote();
    await pay(token);
    expect(await check(jobId, NOW)).toBe('waiting');
    // 7:59 on Wednesday in the UK, the day before the visit.
    expect(await check(jobId, new Date('2026-10-07T06:59:00Z'))).toBe('waiting');
    expect(await cards(jobId)).toEqual([]);
    expect(await check(jobId, new Date('2026-10-07T07:00:00Z'))).toBe('raised');
    expect(await cards(jobId)).toEqual([{ kind: 'held', reason: 'address_missing' }]);

    now = new Date('2026-10-07T09:00:00Z');
    expect((await post(path('serviceAddress', token), ADDRESS)).status).toBe(200);
    expect(await cards(jobId)).toEqual([]);
    expect(await checkAfterCard(jobId, now)).toBe('saved_or_ended');
  });

  it('comes at 8am the day before on Priority with a day picked, as on any booked day', async () => {
    // 7am in the UK, booking Priority for tomorrow.
    now = new Date('2026-10-06T06:00:00Z');
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, seeded.first, {
      handyman,
      threeLines: true,
      choice: { explanation: 'A dripping tap, three shelves and a sticking door, in one visit.', now: NOW },
    });
    await givePostcodeOnly(t.db, seeded.first, fixture.jobId, 'NG1 1AA');
    const priority = (await page(fixture.token)).quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    expect(priority.days[0]!.day).toBe('2026-10-07');
    await pay(fixture.token, {
      tier: 'priority',
      day: priority.days[0]!.day,
      slot: priority.days[0]!.slots[0],
      paymentOption: 'deposit_then_balance',
      startWithinCancellationPeriod: true,
    });
    expect(await check(fixture.jobId, now)).toBe('waiting');
    expect(await cards(fixture.jobId)).toEqual([]);
    expect(await check(fixture.jobId, new Date('2026-10-06T07:00:00Z'))).toBe('raised');
    expect(await cards(fixture.jobId)).toEqual([{ kind: 'held', reason: 'address_missing' }]);
  });

  it('is not raised again once he has closed it', async () => {
    const { token, jobId } = await postcodeOnlyQuote();
    await pay(token);
    expect(await checkAfterCard(jobId, new Date('2026-10-07T09:00:00Z'))).toBe('closed');
    expect(await cards(jobId)).toEqual([]);
  });

  it('comes when the address given is outside the quoted area, which changes no price', async () => {
    const { token, jobId } = await postcodeOnlyQuote();
    await pay(token);
    const before = (await page(token)).quote;
    const outside = await post(path('serviceAddress', token), { ...ADDRESS, postcode: 'NG7 2RD' });
    expect([outside.status, await outside.json()]).toEqual([409, { error: 'address_outside_quote' }]);
    expect(await cards(jobId)).toEqual([{ kind: 'held', reason: 'address_outside_quote' }]);
    expect((await page(token)).quote).toEqual(before);
    expect((await page(token)).serviceAddress).toEqual({ needed: true, postcode: 'NG1 1AA' });

    expect((await post(path('serviceAddress', token), ADDRESS)).status).toBe(200);
    expect(await cards(jobId)).toEqual([]);
  });
});
