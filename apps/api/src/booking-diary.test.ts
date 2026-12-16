/**
 * The customer's quote page against the handyman's diary as it changes (captain, 25 Oct 2026): a
 * booking tells him, a day he took off while she paid still books and goes to Ben, a quote with no
 * day to book raises no card, and stale Flex and Relax days are suggested afresh. The quote page's own
 * routes, the fake payment provider and an embedded Postgres; every person here is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_PAGE_ROUTES,
  QuotePageView,
  systemActor,
  type QuoteCheckoutRequest,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
} from '@handy-os/money';
import { renewQuoteFlexDays, loadQuoteVersion } from '@handy-os/quoting';
import { setStandingDay, setTypedDay } from '@handy-os/scheduling';
import { offerFlexDays, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const SECRET = 'whsec_booking_diary_test_only';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const THU = '2026-10-08';
const BEN = systemActor('booking-diary-test');

let t: TestDatabase;
let seeded: SeededBusinesses;
let payments: FakePaymentProvider;
let now = NOW;
let routes: (request: Request) => Promise<Response>;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  payments = createFakePaymentProvider({ now: () => now });
  routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: `${API}/`,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => now,
  });
}, 120_000);
afterAll(() => t.close());

const minutesOn = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const page = async (token: string, how: 'view' | 'open' = 'view') => {
  const response = await (how === 'view'
    ? routes(new Request(`${API}${path('view', token)}`))
    : routes(new Request(`${API}${path('open', token)}`, { method: 'POST' })));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
};
const post = (address: string, body: unknown) =>
  routes(
    new Request(`${API}${address}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  );
const quoted = async (
  name: string,
  options: Omit<Parameters<typeof seedQuoteFixture>[2], 'handyman'> = {},
) => {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, name, NOW);
  return { handyman, ...(await seedQuoteFixture(t.db, seeded.first, { handyman, ...options })) };
};
const pay = async (
  token: string,
  request: QuoteCheckoutRequest,
  before?: () => Promise<unknown>,
  delay = 6,
) => {
  // Every visit these tests book is inside the cancellation period: the booking needs the early-start request.
  const started = await post(path('checkout', token), { ...request, startWithinCancellationPeriod: true });
  expect(started.status).toBe(200);
  const reference = ((await started.json()) as { payUrl: string }).payUrl.split('/').at(-1)!;
  await before?.();
  payments.settlePayment(reference, minutesOn(5));
  now = minutesOn(delay);
  const delivery = payments.webhookFor(reference, SECRET, now);
  const hook = await routes(
    new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
  return hook.json();
};
const openCards = (jobId: string) =>
  t.admin<{ kind: string; reason: string }>(
    'select kind, reason from exceptions where job_id = $1 and resolved_at is null order by reason',
    [jobId],
  );
const queued = (type: string, like: string) =>
  t.admin<{ dedupe_key: string; payload: unknown }>(
    'select dedupe_key, payload from queue.jobs where type = $1 and dedupe_key like $2',
    [type, like],
  );

describe('booking against his diary', () => {
  it('tells the handyman when a customer books and pays', async () => {
    now = NOW;
    const { token, jobId, handyman } = await quoted('Test Handyman One');
    expect(await pay(token, { day: THU, slot: 'am', paymentOption: 'deposit_then_balance' })).toEqual({
      ok: true,
      outcome: 'booked',
    });
    const [booking] = await t.admin<{ id: string }>('select id from bookings where job_id = $1', [jobId]);
    expect(await queued('handyman.notify', `handyman.booked:${booking!.id}`)).toEqual([
      {
        dedupe_key: `handyman.booked:${booking!.id}`,
        payload: { jobId, contractorPartyId: handyman, kind: 'booked', subjectId: booking!.id },
      },
    ]);
    expect(await openCards(jobId)).toEqual([]);
  });

  it.each([6, 25])('still books a since-closed day with a webhook delayed %i minutes', async (delay) => {
    now = NOW;
    const { token, jobId, handyman } = await quoted('Test Handyman Two');
    const outcome = await pay(
      token,
      { day: THU, slot: 'am', paymentOption: 'deposit_then_balance' },
      () =>
        withBusiness(t.db, seeded.first, (scope) =>
          setTypedDay(scope, { partyId: handyman, day: THU, isAvailable: false, by: BEN }, minutesOn(3)),
        ),
      delay,
    );
    expect(outcome).toEqual({ ok: true, outcome: 'booked' });
    expect(await t.admin('select status from bookings where job_id = $1', [jobId])).toEqual([
      { status: 'confirmed' },
    ]);
    // The shut day sends her the date picker by itself (ruling 252, the founder’s decision of 18 Nov 2026): no card for Ben.
    expect(await openCards(jobId)).toEqual([]);
    const [booking] = await t.admin<{ id: string }>('select id from bookings where job_id = $1', [jobId]);
    expect(await queued('booking.day_move', `booking.day_move:date_clash:${booking!.id}:%`)).toEqual([
      {
        dedupe_key: `booking.day_move:date_clash:${booking!.id}:paid`,
        payload: { jobId, reason: 'date_clash', subjectId: booking!.id },
      },
    ]);
  });
});

describe('a quote with no day to book', () => {
  // The approved plan for quotes to send themselves (December 2026): no free day is nobody's card.
  it('raises no card while the diary has no day, and records when one opens', async () => {
    now = NOW;
    const { token, jobId, handyman, versionId } = await quoted('Test Handyman Three');
    const recorded = async () =>
      (
        await t.admin<{ type: string }>(
          `select type from events where subject_id = $1 and type in ('quote.no_dates_found', 'quote.dates_found') order by seq`,
          [versionId],
        )
      ).map((event) => event.type);
    // His whole working week switched off: nothing to book.
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          { partyId: handyman, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: false, by: BEN },
          minutesOn(1),
        );
    });
    expect((await page(token)).dates).toEqual([]);
    await page(token);
    expect(await openCards(jobId)).toEqual([]);
    expect(await recorded()).toEqual(['quote.no_dates_found']);

    await withBusiness(t.db, seeded.first, (scope) =>
      setStandingDay(
        scope,
        { partyId: handyman, dayOfWeek: 4, startTime: '09:00', endTime: '18:00', isActive: true, by: BEN },
        minutesOn(2),
      ),
    );
    expect((await page(token)).dates.map((date) => date.day)).toContain(THU);
    expect(await openCards(jobId)).toEqual([]);
    expect(await recorded()).toEqual(['quote.no_dates_found', 'quote.dates_found']);
  });
});

describe('stale Flex and Relax days', () => {
  const choice = { threeLines: true, choice: { explanation: 'Three small jobs', now: NOW } };

  it('are suggested afresh on the first open, and the page says so until they are', async () => {
    now = NOW;
    const fixture = await quoted('Test Handyman Four', choice);
    await offerFlexDays(
      t.db,
      seeded.first,
      fixture,
      {
        flex: ['2026-10-09'].map((date) => ({ date, routeReason: 'Near your other job' })),
        relax: ['2026-10-09'].map((date) => ({ date, routeReason: 'On his round' })),
      },
      NOW,
    );
    const opened = await page(fixture.token, 'open');
    expect(opened.datesRefreshing).toBe(true);
    expect(await queued('quote.flex_renew', `quote.flex_renew:${fixture.versionId}:%`)).toEqual([
      {
        dedupe_key: expect.stringContaining(`quote.flex_renew:${fixture.versionId}:`),
        payload: { versionId: fixture.versionId },
      },
    ]);
    await page(fixture.token);
    expect(await queued('quote.flex_renew', `quote.flex_renew:${fixture.versionId}:%`)).toHaveLength(1);
  });

  it('are suggested afresh again after completed suggestions close the same day', async () => {
    now = NOW;
    const fixture = await quoted('Test Handyman Five', choice);
    await offerFlexDays(
      t.db,
      seeded.first,
      fixture,
      {
        flex: ['2026-10-07', '2026-10-08'].map((date) => ({ date, routeReason: 'Near your other job' })),
        relax: ['2026-10-07', '2026-10-08'].map((date) => ({ date, routeReason: 'On his round' })),
      },
      NOW,
    );
    // Saturday, the link not yet opened (so its price is not yet running out): every suggested day has gone.
    now = new Date('2026-10-10T09:00:00Z');
    const stale = await page(fixture.token);
    const tiers = (view: QuotePageView, tier: string) =>
      view.quote!.dateTiers.find((option) => option.tier === tier)!.days.map((day) => day.day);
    expect(tiers(stale, 'flex')).toEqual([]);
    expect(stale.datesRefreshing).toBe(true);
    expect(await queued('quote.flex_renew', `quote.flex_renew:${fixture.versionId}:%`)).toHaveLength(1);

    // What the worker writes: fresh days from his diary, kept to those it still takes.
    const version = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, fixture.versionId),
    ))!;
    const minutes = version.lines.reduce((sum, line) => sum + line.minutes + line.allowanceMinutes, 0);
    const fresh = {
      flex: ['2026-10-13', '2026-10-14'].map((date) => ({ date, routeReason: 'A clear day' })),
      relax: ['2026-10-13', '2026-10-14'].map((date) => ({ date, routeReason: 'A clear day' })),
    };
    const write = () =>
      renewQuoteFlexDays(
        t.db,
        seeded.first,
        { versionId: version.id, pricedFor: version.pricedFor!, minutes, days: fresh },
        now,
      );
    expect(await write()).toBe(true);
    expect(await write()).toBe(false);
    await t.admin(`update queue.jobs set status = 'done' where type = 'quote.flex_renew'`);
    const renewed = await page(fixture.token);
    expect(tiers(renewed, 'flex')).toEqual(['2026-10-13', '2026-10-14']);
    expect(renewed.datesRefreshing).toBeUndefined();
    now = new Date('2026-10-10T14:00:00Z');
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const day of ['2026-10-13', '2026-10-14'])
        await setTypedDay(scope, { partyId: fixture.handyman, day, isAvailable: false, by: BEN }, now);
    });
    expect((await page(fixture.token)).datesRefreshing).toBe(true);
    await page(fixture.token);
    expect(await queued('quote.flex_renew', `quote.flex_renew:${fixture.versionId}:%`)).toHaveLength(2);
    expect(
      await renewQuoteFlexDays(
        t.db,
        seeded.first,
        {
          versionId: version.id,
          pricedFor: version.pricedFor!,
          minutes,
          days: {
            flex: [{ date: '2026-10-15', routeReason: 'A clear day' }],
            relax: [{ date: '2026-10-15', routeReason: 'A clear day' }],
          },
        },
        now,
      ),
    ).toBe(true);
    await t.admin(`update queue.jobs set status = 'done' where type = 'quote.flex_renew'`);
    expect(tiers(await page(fixture.token), 'flex')).toEqual(['2026-10-15']);
  });
});
