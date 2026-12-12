/**
 * Extras before paying on Handy's price (HAO-381, piece 4): the service options are offered on
 * a job nobody holds, charged at booking through the price writer as lines of the checkout, and
 * never ticked for her. Piece 5, after paying: the ones she did not take can be added to what she
 * pays after the job until the day before the visit. Invented people; the fake payment provider;
 * no model.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { QUOTE_PAGE_ROUTES, QuotePageView, QuotePicksView, systemActor } from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  memoryObjectStore,
  postJobToFeed,
  readFeed,
  reviseJobPost,
  setContractorProfile,
  vetHandyman,
} from '@handy-os/orchestration';
import {
  DEFAULT_SERVICE_OPTIONS,
  judgeInstantPrice,
  loadQuoteForJob,
  setQuotingSetting,
} from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const NOW = new Date('2026-10-06T10:00:00Z');
const BY = systemActor('picks-extras-test');
let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
}, 120_000);
afterAll(() => t.close());

/** A vetted handyman near the property, whose skills cover the fixtures' work. */
async function vetted(name: string): Promise<string> {
  const handyman = await seedFixtureHandyman(t.db, business, name, NOW);
  await withBusiness(t.db, business, async (scope) => {
    const [property] = await scope.tx
      .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, business.propertyId),
        ),
      );
    await setContractorProfile(
      scope,
      {
        partyId: handyman,
        skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'door_fitting', 'general'],
        radiusMiles: 10,
        base:
          property?.latitude != null && property.longitude != null
            ? { latitude: property.latitude, longitude: property.longitude }
            : null,
        by: BY,
      },
      new Date(NOW.getTime() + 60_000),
    );
    await vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW);
  });
  return handyman;
}

/** The fixture's quote as customer picks sells it: Handy's price, open to offers. */
async function onSale(sam: string, quote: Partial<Parameters<typeof seedQuoteFixture>[2]> = {}) {
  const fixture = await seedQuoteFixture(t.db, business, { handyman: sam, lead: false, ...quote });
  await withBusiness(t.db, business, (scope) =>
    judgeInstantPrice(scope, {
      quoteId: fixture.quoteId,
      jobId: fixture.jobId,
      scopeVersion: 1,
      modelConfident: false,
      note: null,
      lineConfidences: [0.6, 0.6],
      openQuestionImpacts: ['high'],
      by: BY,
      attemptKey: `picks-extras:${fixture.jobId}`,
      now: NOW,
    }),
  );
  const handy = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
    .current!;
  return { fixture, handy };
}

/** Her page on the job, and the booking of Handy's price its Book button makes. */
async function sold(sam: string, quote: Partial<Parameters<typeof seedQuoteFixture>[2]> = {}) {
  const { fixture, handy } = await onSale(sam, quote);
  const payments = createFakePaymentProvider({ now: () => NOW });
  /** The moment her page is read at: a test moves it to the day of the visit. */
  const clock = { at: NOW };
  const routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => clock.at },
    paymentWebhookSecretFor: () => 'picks-extras-test-secret',
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => clock.at,
  });
  const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
    QUOTE_PAGE_ROUTES[route].replace(':token', fixture.token);
  const picks = async (query = '') =>
    QuotePicksView.parse(await (await routes(new Request(`${API}${path('picks')}${query}`))).json());
  const bookInstant = (body: Record<string, unknown>) =>
    routes(
      new Request(`${API}${path('bookInstant')}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  /** The provider's signed webhook saying a checkout's payment went through. */
  const pay = (payUrl: string) => {
    const reference = payUrl.split('/').at(-1)!;
    payments.settlePayment(reference, NOW);
    const delivery = payments.webhookFor(reference, 'picks-extras-test-secret', NOW);
    return routes(
      new Request(`${API}/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        body: delivery.rawBody,
      }),
    );
  };
  return { fixture, handy, picks, bookInstant, routes, pay, clock };
}

/** Books Handy's price on its first open day, with the extras named; returns the page she saw and the checkout. */
async function bookedWith(options: string[] | undefined) {
  const { fixture, bookInstant, routes } = await sold(await vetted(`Sam ${randomUUID().slice(0, 4)}`), {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door in one visit.', now: NOW },
  });
  const page = QuotePageView.parse(
    await (
      await routes(new Request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', fixture.token)}`))
    ).json(),
  );
  const pickADay = page.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!.days[0]!;
  const response = await bookInstant({
    tier: 'pick_a_day',
    day: pickADay.day,
    slot: pickADay.slots[0],
    paymentOption: 'deposit_then_balance',
    ...(options ? { options } : {}),
  });
  const rows = await t.admin<{ lines: { grossPence: number }[] }>(
    `select lines from checkouts where business_id = $1 and job_id = $2 and status = 'open'`,
    [business.businessId, fixture.jobId],
  );
  return { page, status: response.status, lines: rows[0]?.lines ?? [] };
}

it('offers the extras on Handy’s price at the business’s prices, none chosen', async () => {
  const { page } = await bookedWith(undefined);
  expect(page.serviceOptions?.map((o) => [o.option, o.fixedPence])).toEqual([
    ['photo_report', 1_500],
    ['tenant_liaison', expect.any(Number)],
    ['arrival_window', expect.any(Number)],
    ['key_collection', 2_500],
    ['alarm_check', 1_500],
  ]);
  expect(page.quote!.lines.some((line) => line.serviceOption)).toBe(false);
}, 120_000);

it('charges the extras she added as lines of the booking, and nothing for the ones she did not', async () => {
  const plain = await bookedWith(undefined);
  expect(plain.status).toBe(200);
  const extras = await bookedWith(['photo_report', 'key_collection']);
  expect(extras.status).toBe(200);
  expect(extras.lines.length).toBe(plain.lines.length + 2);
  // £15 and £25: the business's own prices for the two extras, which come after the work. The £50
  // step takes a different amount off the work of each total, so the extras are read as their own
  // lines, not as a difference of totals.
  expect(extras.lines.slice(plain.lines.length).map((line) => line.grossPence)).toEqual([1_500, 2_500]);
}, 120_000);

it('refuses an extra the business has switched off, and books nothing', async () => {
  await withBusiness(t.db, business, (scope) =>
    setQuotingSetting(
      scope,
      'quoting.service_options',
      { key_collection: { ...DEFAULT_SERVICE_OPTIONS.key_collection, enabled: false } },
      BY,
    ),
  );
  try {
    const refused = await bookedWith(['key_collection']);
    expect(refused.page.serviceOptions?.map((o) => o.option)).not.toContain('key_collection');
    // A saved setting naming one option leaves the others, the alarm check included, at their defaults.
    expect(refused.page.serviceOptions?.map((o) => o.option)).toContain('alarm_check');
    expect(refused.status).toBe(409);
    expect(refused.lines).toEqual([]);
  } finally {
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.service_options', {}, BY),
    );
  }
}, 120_000);

it('stops offering the alarm check when the business switches it off, and books nothing for it', async () => {
  await withBusiness(t.db, business, (scope) =>
    setQuotingSetting(
      scope,
      'quoting.service_options',
      { alarm_check: { ...DEFAULT_SERVICE_OPTIONS.alarm_check, enabled: false } },
      BY,
    ),
  );
  try {
    const refused = await bookedWith(['alarm_check']);
    expect(refused.page.serviceOptions?.map((o) => o.option)).not.toContain('alarm_check');
    expect(refused.status).toBe(409);
    expect(refused.lines).toEqual([]);
  } finally {
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.service_options', {}, BY),
    );
  }
}, 120_000);

it('refuses a repeat booking of the same job with different extras once its first choice is kept', async () => {
  const { fixture, bookInstant, routes } = await sold(await vetted(`Sam ${randomUUID().slice(0, 4)}`), {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door in one visit.', now: NOW },
  });
  const page = QuotePageView.parse(
    await (
      await routes(new Request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', fixture.token)}`))
    ).json(),
  );
  const pickADay = page.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!.days[0]!;
  const book = (options: string[]) =>
    bookInstant({
      tier: 'pick_a_day',
      day: pickADay.day,
      slot: pickADay.slots[0],
      paymentOption: 'deposit_then_balance',
      options,
    });
  expect((await book(['photo_report'])).status).toBe(200);
  const other = await book(['key_collection']);
  expect([other.status, await other.json()]).toEqual([409, { error: 'lines_fixed' }]);
}, 120_000);

it('refuses a name that is not one of the extras', async () => {
  const refused = await bookedWith(['gold_plating']);
  expect(refused.status).toBe(422);
  expect(refused.lines).toEqual([]);
}, 120_000);

it('lists the extras she added on the job’s Feed post as their own line, not as a part to time', async () => {
  const sam = await vetted(`Sam ${randomUUID().slice(0, 4)}`);
  const { fixture, bookInstant, routes, pay } = await sold(sam, {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door in one visit.', now: NOW },
  });
  await withBusiness(t.db, business, (scope) => postJobToFeed(scope, fixture.jobId, NOW));
  const page = QuotePageView.parse(
    await (
      await routes(new Request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', fixture.token)}`))
    ).json(),
  );
  const pickADay = page.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!.days[0]!;
  const started = await bookInstant({
    tier: 'pick_a_day',
    day: pickADay.day,
    slot: pickADay.slots[0],
    paymentOption: 'deposit_then_balance',
    options: ['key_collection'],
  });
  expect(started.status).toBe(200);
  expect((await pay(((await started.json()) as { payUrl: string }).payUrl)).status).toBe(200);
  // The post is brought to the quote as booked (a re-price does this): the paid job's tasks include
  // one for every line, the extra's too, and the post must not time it.
  await withBusiness(t.db, business, async (scope) => {
    const current = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
    await reviseJobPost(scope, { jobId: fixture.jobId, versionId: current.id, by: BY, now: NOW });
  });
  const feed = await withBusiness(t.db, business, (scope) =>
    readFeed(scope, { partyId: sam, plays: true }, { limit: 20 }, { store: memoryObjectStore() }),
  );
  const post = feed.posts.find((item) => item.title.length > 0 && item.kind === 'job')!;
  expect(post.extras).toEqual([{ option: 'key_collection', label: 'Key collection' }]);
  expect(post.parts.map((part) => part.title)).not.toContain('Key collection');
}, 120_000);

/** Books Handy's price plain on its first open day and pays: the way most customers book. */
async function paidPlain() {
  const sam = await vetted(`Sam ${randomUUID().slice(0, 4)}`);
  const sale = await sold(sam, {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door in one visit.', now: NOW },
  });
  const { fixture, bookInstant, routes, pay } = sale;
  const view = async () =>
    QuotePageView.parse(
      await (
        await routes(new Request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', fixture.token)}`))
      ).json(),
    );
  const open = await view();
  const day = open.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!.days[0]!;
  const started = await bookInstant({
    tier: 'pick_a_day',
    day: day.day,
    slot: day.slots[0],
    paymentOption: 'deposit_then_balance',
  });
  expect(started.status).toBe(200);
  expect((await pay(((await started.json()) as { payUrl: string }).payUrl)).status).toBe(200);
  const addExtras = (options: string[]) =>
    routes(
      new Request(`${API}${QUOTE_PAGE_ROUTES.extras.replace(':token', fixture.token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ options }),
      }),
    );
  const stored = async () => {
    const [invoice] = await t.admin<{ total: number }>(
      `select total_gross_pence as total from invoices where business_id = $1 and job_id = $2 and status <> 'void'`,
      [business.businessId, fixture.jobId],
    );
    const [booking] = await t.admin<{ minutes: number }>(
      `select minutes from bookings where business_id = $1 and job_id = $2 and status = 'confirmed'`,
      [business.businessId, fixture.jobId],
    );
    return { invoiceTotal: Number(invoice!.total), visitMinutes: booking!.minutes };
  };
  return { ...sale, view, addExtras, stored, visitDay: day.day };
}

it('offers the extras she did not take once she has paid, and adds them to what she pays after the job', async () => {
  const { view, addExtras, stored } = await paidPlain();
  const before = await view();
  expect(before.state).toBe('accepted');
  expect(before.extrasToAdd?.map((o) => [o.option, o.pricePence])).toEqual([
    ['photo_report', 1_500],
    ['tenant_liaison', 2_500],
    ['key_collection', 2_500],
    ['alarm_check', 1_500],
  ]);
  const owedBefore = before.booking!.balancePence;
  const paidBefore = before.booking!.paidPence;
  const was = await stored();

  const added = await addExtras(['photo_report', 'key_collection', 'alarm_check']);
  expect(added.status).toBe(200);
  const after = QuotePageView.parse(await added.json());
  // £15, £25 and £15 more after the job; nothing more is paid now.
  expect(after.booking!.balancePence).toBe(owedBefore + 5_500);
  expect(after.booking!.paidPence).toBe(paidBefore);
  expect(after.extrasToAdd?.map((o) => o.option)).toEqual(['tenant_liaison']);
  expect(after.quote!.lines.filter((line) => line.serviceOption).map((line) => line.pricePence)).toEqual([
    1_500, 2_500, 1_500,
  ]);
  // The invoice carries the three lines and the visit is 15 + 30 + 15 minutes longer.
  const now = await stored();
  expect(now.invoiceTotal).toBe(was.invoiceTotal + 5_500);
  expect(now.visitMinutes).toBe(was.visitMinutes + 60);
  // The page read again says the same.
  expect((await view()).booking!.balancePence).toBe(owedBefore + 5_500);
}, 180_000);

it('adds an extra once: asked again it is refused and the balance stays', async () => {
  const { view, addExtras, stored } = await paidPlain();
  expect((await addExtras(['photo_report'])).status).toBe(200);
  const once = (await view()).booking!.balancePence;
  const again = await addExtras(['photo_report']);
  expect([again.status, await again.json()]).toEqual([409, { error: 'option_unavailable' }]);
  expect((await view()).booking!.balancePence).toBe(once);
  const { invoiceTotal } = await stored();
  expect(invoiceTotal).toBeGreaterThan(0);
}, 180_000);

it('prices an extra after paying exactly as it was priced before: the same for anyone', async () => {
  const { view, addExtras } = await paidPlain();
  const offered = (await view()).extrasToAdd!;
  const keys = offered.find((o) => o.option === 'key_collection')!;
  const { booking: before } = await view();
  const after = QuotePageView.parse(await (await addExtras(['key_collection'])).json());
  expect(after.booking!.balancePence - before!.balancePence).toBe(keys.pricePence);
}, 180_000);

// Intent: the paid arrival window is two hours inside the part of the day she picked, so it is sold
// while booking and cannot be added once the part is fixed.
it('does not offer or accept the arrival window after paying', async () => {
  const { view, addExtras } = await paidPlain();
  expect((await view()).extrasToAdd?.some((o) => o.option === 'arrival_window')).toBe(false);
  const refused = await addExtras(['arrival_window']);
  expect([refused.status, await refused.json()]).toEqual([409, { error: 'option_unavailable' }]);
}, 180_000);

it('stops offering and refuses extras from the day of the visit', async () => {
  const { view, addExtras, clock, visitDay } = await paidPlain();
  expect((await view()).extrasToAdd).toBeDefined();
  // Midday on the day of the visit: the day before has passed.
  clock.at = new Date(`${visitDay}T11:00:00Z`);
  expect((await view()).extrasToAdd).toBeUndefined();
  const late = await addExtras(['photo_report']);
  expect([late.status, await late.json()]).toEqual([409, { error: 'not_booked' }]);
}, 180_000);

it('refuses a name that is not one of the extras, and extras on a quote not yet paid', async () => {
  const { view, addExtras } = await paidPlain();
  const unknown = await addExtras(['gold_plating']);
  expect(unknown.status).toBe(422);
  const empty = await addExtras([]);
  expect(empty.status).toBe(422);
  expect((await view()).extrasToAdd).toBeDefined();

  const sam = await vetted(`Sam ${randomUUID().slice(0, 4)}`);
  const { fixture, routes } = await sold(sam, {
    threeLines: true,
    choice: { explanation: 'A tap, shelves and a door in one visit.', now: NOW },
  });
  const unpaid = await routes(
    new Request(`${API}${QUOTE_PAGE_ROUTES.extras.replace(':token', fixture.token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ options: ['photo_report'] }),
    }),
  );
  expect([unpaid.status, await unpaid.json()]).toEqual([409, { error: 'not_booked' }]);
}, 180_000);

it('widens the one option entry of the price record when she adds extras in two goes', async () => {
  const { addExtras, fixture } = await paidPlain();
  expect((await addExtras(['photo_report'])).status).toBe(200);
  expect((await addExtras(['key_collection'])).status).toBe(200);
  const [version] = await t.admin<{ entries: { inputs: { options: { option: string }[] } }[] }>(
    `select jsonb_path_query_array(pricing, '$.factors[*] ? (@.name == "service_option")') as entries
       from quote_versions where business_id = $1 and quote_id = $2 and status = 'approved'`,
    [business.businessId, fixture.quoteId],
  );
  expect(version!.entries).toHaveLength(1);
  expect(version!.entries[0]!.inputs.options.map((o) => o.option)).toEqual([
    'photo_report',
    'key_collection',
  ]);
}, 180_000);
