/**
 * Intent: HAO-611's approved plan, piece 5 (the captain's per-quote Priority answer): per quote the
 * ways to book follow the job and the customer's request. A certified trade, or a part to order,
 * withholds Priority from the page, its checkout and the desk's account of the page; an urgent
 * customer's page recommends Priority, and one who cannot have it is told the soonest day.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openConversation } from '@handy-os/desk/testing';
import { createCaseFile, loadCaseFile, saveCaseFile } from '@handy-os/desk';
import { QUOTE_PAGE_ROUTES, QuotePageView, systemActor, type CustomerTimeframe } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { instantPagePriority, instantPageToday } from '@handy-os/orchestration';
import { loadQuoteForJob } from '@handy-os/quoting';
import { priorityWithheldOn } from '@handy-os/scheduling';
import { eq } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes } from './quote-page';

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK: Priority reaches the 7th and 8th. */
const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('quote-ways-test');
const URGENT: CustomerTimeframe = { urgency: 'urgent', byDate: null, label: 'invented urgent words' };

let t: TestDatabase;
let business: SeededBusiness;
let routes: (request: Request) => Promise<Response>;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  routes = createQuotePageRoutes({
    db: t.db,
    payments: createFakePaymentProvider({ now: () => NOW }),
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => 'whsec_quote_ways_test_only',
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
const tiersOf = (view: QuotePageView) => view.quote!.dateTiers.map((tier) => tier.tier);

let handymen = 0;
const quoted = async (timeframe: CustomerTimeframe | null = null) => {
  const handyman = await seedFixtureHandyman(t.db, business, `Ways Handyman ${++handymen}`, NOW);
  const fixture = await seedQuoteFixture(t.db, business, {
    handyman,
    choice: { explanation: 'Three small jobs', now: NOW },
  });
  if (timeframe)
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ customerTimeframe: timeframe })
        .where(eq(schema.jobs.id, fixture.jobId));
      await appendEvent(scope, {
        type: 'job.customer_timeframe_recorded',
        actor: TEST,
        subjectId: fixture.jobId,
        payload: {},
        idempotencyKey: `ways:timeframe:${fixture.jobId}`,
      });
    });
  return fixture;
};

/** The job is gas work for a registered fitter: a certified trade. */
const certified = (jobId: string) =>
  withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.tasks).values({
      id,
      businessId: scope.businessId,
      jobId,
      title: 'Gas hob connection',
      requiredSkills: ['plumbing'],
      requiredAccreditations: ['gas safe'],
      capability: 'human',
      estimatedMinutes: 90,
    });
    await appendEvent(scope, {
      type: 'task.created',
      actor: TEST,
      subjectId: id,
      payload: { jobId },
      idempotencyKey: `ways:task:${id}`,
      jobId,
    });
  });

/** The desk's record that she is comparing prices. */
const comparingPrices = async (jobId: string) => {
  const { file } = openConversation(
    { personId: business.parties.customer, text: 'I am getting a few quotes', at: NOW.toISOString() },
    { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
  );
  await withBusiness(t.db, business, (scope) =>
    createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId,
      by: TEST,
    }),
  );
  await withBusiness(t.db, business, async (scope) => {
    const held = (await loadCaseFile(scope, file.id))!;
    held.file.context = {
      signals: [],
      marks: [],
      picture: {
        version: 1,
        facts: [{ dimension: 'priceSensitivity', value: 'explicitly_comparing', status: 'confirmed' }],
      },
    } as unknown as NonNullable<typeof held.file.context>;
    await saveCaseFile(scope, held, { by: TEST, now: NOW });
  });
};

const checkout = (token: string, tier: string, day: string) =>
  routes(
    new Request(`${API}${path('checkout', token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tier,
        day,
        slot: 'am',
        paymentOption: 'deposit_then_balance',
        startWithinCancellationPeriod: true,
      }),
    }),
  );

describe('the way the page recommends', () => {
  it('is Pick a day with nothing read, and Priority for an urgent customer', async () => {
    const plain = await page((await quoted()).token);
    expect(plain.wayAdvice).toEqual({ recommend: 'pick_a_day' });
    expect(tiersOf(plain)).toContain('priority');
    const urgent = await page((await quoted(URGENT)).token);
    expect(urgent.wayAdvice).toEqual({ recommend: 'priority' });
    expect(tiersOf(urgent)).toContain('priority');
  });

  it('is Let us pick for a customer comparing prices', async () => {
    const fixture = await quoted();
    await comparingPrices(fixture.jobId);
    expect((await page(fixture.token)).wayAdvice).toEqual({ recommend: 'let_us_pick' });
  });
});

describe('a job Priority is withheld from', () => {
  it('shows and books no Priority, and gives its days to no cheaper tier', async () => {
    const fixture = await quoted();
    await certified(fixture.jobId);
    const view = await page(fixture.token);
    expect(view.wayAdvice).toEqual({ recommend: 'pick_a_day', priorityWithheld: true });
    expect(tiersOf(view)).toEqual(['pick_a_day', 'flex', 'relax']);
    const priority = await checkout(fixture.token, 'priority', '2026-10-07');
    expect([priority.status, await priority.json()]).toEqual([409, { error: 'tier_unavailable' }]);
    const tomorrow = await checkout(fixture.token, 'pick_a_day', '2026-10-07');
    expect([tomorrow.status, await tomorrow.json()]).toEqual([409, { error: 'tier_unavailable' }]);
  });

  it('tells an urgent customer the soonest day, past the window that holds none', async () => {
    const fixture = await quoted(URGENT);
    await certified(fixture.jobId);
    expect((await page(fixture.token)).wayAdvice).toEqual({
      recommend: 'priority',
      priorityWithheld: true,
      soonestDay: '2026-10-09',
    });
  });

  it('is left out of what the desk says the page offers', async () => {
    const offered = (jobId: string) =>
      withBusiness(t.db, business, async (scope) => {
        const version = (await loadQuoteForJob(scope, jobId))!.current!;
        return {
          priority: await instantPagePriority(scope, jobId, version, NOW),
          today: await instantPageToday(scope, jobId, version, NOW),
        };
      });
    const open = await quoted();
    expect((await offered(open.jobId)).priority).toBe(true);
    const withheld = await quoted();
    await certified(withheld.jobId);
    expect(await offered(withheld.jobId)).toEqual({ priority: false, today: null });
  });

  it('reads a part the price list does not hold as one to order', async () => {
    const fixture = await quoted();
    await withBusiness(t.db, business, async (scope) => {
      const { lines } = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
      expect(await priorityWithheldOn(scope, fixture.jobId, lines)).toBe(false);
      const offList = {
        skuId: null,
        skuCode: null,
        name: 'Basin waste for an old basin',
        quantity: 1,
        unitCostPence: 1500,
        estimate: true,
      };
      const [first, ...rest] = lines;
      const ordered = [{ ...first!, materials: [offList] }, ...rest];
      expect(await priorityWithheldOn(scope, fixture.jobId, ordered)).toBe(true);
    });
  });
});
