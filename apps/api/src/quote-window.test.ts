/**
 * The customer's window on the quote page (the founder's decision of 18 Nov 2026): the dates stay
 * inside the window the desk inferred, the page says which window was searched, and the customer
 * widens it to the first window that adds a day. A handyman who picked his days to accept the job has dates on the
 * page from them. The quote page's own routes and an embedded Postgres; every person is invented.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_PAGE_ROUTES,
  QuotePageView,
  partyActor,
  systemActor,
  type CustomerTimeframe,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { setContractorProfile, vetHandyman } from '@handy-os/orchestration';
import { setStandingDay, setTypedDay } from '@handy-os/scheduling';
import { eq } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK: urgent is the 6th to the 8th, so the page offers the 7th and 8th. */
const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('quote-window-test');

let t: TestDatabase;
let seeded: SeededBusinesses;
let routes: (request: Request) => Promise<Response>;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'whsec_quote_window_test_only',
    publicBaseUrl: `${API}/`,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => NOW,
  });
}, 120_000);
afterAll(() => t.close());

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const page = async (token: string) => {
  const response = await routes(new Request(`${API}${path('view', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
};
const widen = (token: string, to: string) =>
  routes(
    new Request(`${API}${path('widenWindow', token)}`, {
      method: 'POST',
      body: JSON.stringify({ to }),
      headers: { 'content-type': 'application/json' },
    }),
  );
const wantedBy = (jobId: string, timeframe: CustomerTimeframe) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx.update(schema.jobs).set({ customerTimeframe: timeframe }).where(eq(schema.jobs.id, jobId));
    await appendEvent(scope, {
      type: 'job.customer_timeframe_recorded',
      actor: TEST,
      subjectId: jobId,
      payload: {},
      idempotencyKey: `test:timeframe:${jobId}`,
    });
  });
const quoted = async (name: string, timeframe: CustomerTimeframe | null) => {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, name, NOW);
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman });
  if (timeframe) await wantedBy(fixture.jobId, timeframe);
  return { handyman, ...fixture };
};
const URGENT: CustomerTimeframe = { urgency: 'urgent', byDate: null, label: 'invented urgent words' };
const days = (view: QuotePageView) => view.dates.map((date) => date.day);

describe('the window on the quote page', () => {
  it('keeps the dates inside an urgent window and says so, with later dates to widen to', async () => {
    const { token } = await quoted('Window Handyman One', URGENT);
    const view = await page(token);
    expect(days(view)).toEqual(['2026-10-07', '2026-10-08']);
    expect(view.window).toEqual({
      urgency: 'urgent',
      through: '2026-10-08',
      byDate: null,
      wider: 'this_week',
      laterDates: true,
    });
  });

  it('widens as the customer asks, keeping the customer’s words out of it, until any time', async () => {
    const { token, jobId } = await quoted('Window Handyman Two', URGENT);
    const thisWeek = await widen(token, 'this_week');
    expect(thisWeek.status).toBe(200);
    const view = QuotePageView.parse(await thisWeek.json());
    expect(view.window).toMatchObject({
      urgency: 'this_week',
      through: '2026-10-11',
      wider: 'next_two_weeks',
    });
    // The diary works Monday to Friday: Saturday and Sunday are not offered.
    expect(days(view)).toEqual(['2026-10-07', '2026-10-08', '2026-10-09']);

    const [job] = await t.admin<{ customer_timeframe: CustomerTimeframe; scope: Record<string, unknown> }>(
      'select customer_timeframe, scope from jobs where id = $1',
      [jobId],
    );
    expect(job!.customer_timeframe).toEqual({
      urgency: 'this_week',
      byDate: null,
      label: 'This week is fine',
    });
    expect(job!.scope.originalCustomerTimeframe).toEqual(URGENT);

    await widen(token, 'next_two_weeks');
    // A window no further out than hers changes nothing, so a late or repeated tap is safe.
    const narrower = QuotePageView.parse(await (await widen(token, 'this_week')).json());
    expect(narrower.window?.urgency).toBe('next_two_weeks');
    const any = QuotePageView.parse(await (await widen(token, 'flexible')).json());
    expect(any.window).toBeUndefined();
    expect(days(any).length).toBeGreaterThan(days(view).length);
  });

  // HAO-382: a job nobody holds (customer picks) had its dates cut to the window with no word of it.
  it('says the window of a job nobody holds, and offers the first wider one that adds a day', async () => {
    // The one handyman who may claim it works Mondays to Fridays and has the rest of this week off.
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Window Handyman Six', NOW);
    const [near] = await t.admin<{ latitude: number; longitude: number }>(
      `select latitude, longitude from properties where business_id = $1 and id = $2`,
      [seeded.first.businessId, seeded.first.propertyId],
    );
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setContractorProfile(
        scope,
        {
          partyId: handyman,
          skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'general'],
          radiusMiles: 10,
          base: { latitude: near!.latitude, longitude: near!.longitude },
          by: TEST,
        },
        new Date(NOW.getTime() + 60_000),
      );
      await vetHandyman(
        scope,
        { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: TEST },
        NOW,
      );
      for (const day of ['2026-10-07', '2026-10-08', '2026-10-09'])
        await setTypedDay(
          scope,
          { partyId: handyman, day, isAvailable: false, by: partyActor(handyman) },
          new Date(NOW.getTime() - 60_000),
        );
    });
    const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman: '', lead: false });
    await wantedBy(fixture.jobId, URGENT);
    const view = await page(fixture.token);
    expect(view.handymanName).toBeNull();
    expect(days(view)).toEqual([]);
    // This week holds no open day, so the offer steps over it.
    expect(view.window).toMatchObject({ urgency: 'urgent', wider: 'next_two_weeks', laterDates: true });
    const widened = QuotePageView.parse(await (await widen(fixture.token, view.window!.wider!)).json());
    expect(widened.window?.urgency).toBe('next_two_weeks');
    expect(days(widened)[0]).toBe('2026-10-12');
  });

  it('shows no window when nothing narrows the dates', async () => {
    const { token } = await quoted('Window Handyman Three', null);
    expect((await page(token)).window).toBeUndefined();
  });

  it('refuses a window that is not one', async () => {
    const { token } = await quoted('Window Handyman Four', URGENT);
    expect((await widen(token, 'tomorrow')).status).toBe(422);
    expect((await widen(token, 'urgent')).status).toBe(422);
  });

  it('offers the customer the day a handyman with no working days picked to accept, and nothing goes to Ben', async () => {
    const { token, handyman, jobId } = await quoted('Window Handyman Five', URGENT);
    // He had no working days: his standing week is switched off, and he picked Thursday to accept.
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const dayOfWeek of [1, 2, 3, 4, 5])
        await setStandingDay(
          scope,
          { partyId: handyman, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: false, by: TEST },
          new Date(NOW.getTime() - 60_000),
        );
      await setTypedDay(
        scope,
        { partyId: handyman, day: '2026-10-08', isAvailable: true, by: partyActor(handyman) },
        new Date(NOW.getTime() - 60_000),
      );
    });
    expect(days(await page(token))).toEqual(['2026-10-08']);
    expect(
      await t.admin(`select reason from exceptions where job_id = $1 and resolved_at is null`, [jobId]),
    ).toEqual([]);
  });
});
