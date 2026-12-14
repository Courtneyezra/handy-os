/**
 * The measuring agent (HAO-611 piece 8) against the embedded database: what it reads from the event
 * record, what it writes and as whom, the founder's lock and undo, a link keeping the variant it was
 * first shown however the split moves, and that no price is written.
 *
 * Invented links on the quote fixture; a payment goes through the real page routes and the fake
 * provider. No keys and no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_PAGE_BASELINE,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  agentActor,
  partyActor,
  type QuotePageVariation,
} from '@handy-os/contracts';
import { readSettingHistory, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  MeasuringAgentEditRefused,
  editMeasuringAgent,
  loadMeasuringAgentConfig,
  loadQuotePageConfig,
  measuringAgentView,
  quotePageVariationFor,
  readQuoteOutcomes,
  recordQuotePageInteraction,
  runMeasuringAgent,
  setQuotingSetting,
} from '@handy-os/quoting';
import { count, gt, max } from 'drizzle-orm';
import { seedFixtureHandyman, seedQuoteFixture, type QuoteFixture } from '../quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from '../quote-page';

const DAY = 86_400_000;
const API = 'https://api.handy.example.invalid';
const SECRET = 'whsec_measuring_agent_test_only';

let t: TestDatabase;
let seeded: SeededBusinesses;
let handyman: string;

/** Five days behind: old enough that a link opened then has had time to book. */
const opened = new Date(Date.now() - 5 * DAY);
const payments = createFakePaymentProvider({ now: () => opened });
const founder = partyActor('00000000-0000-4000-8000-000000000001');

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', opened);
}, 120_000);
afterAll(() => t.close());

const routes = () =>
  createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => opened,
  });

const post = async (address: string, body: unknown, headers: Record<string, string> = {}) => {
  const response = await routes()(
    new Request(`${API}${address}`, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...headers },
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as unknown;
};

async function pay(quote: QuoteFixture) {
  const view = await routes()(new Request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', quote.token)}`));
  const [date] = QuotePageView.parse(await view.json()).dates;
  const started = QuoteCheckoutStarted.parse(
    await post(QUOTE_PAGE_ROUTES.checkout.replace(':token', quote.token), {
      day: date!.day,
      slot: date!.slots[0],
      paymentOption: 'deposit_then_balance',
    }),
  );
  const reference = started.payUrl.split('/').at(-1)!;
  payments.settlePayment(reference, opened);
  const delivery = payments.webhookFor(reference, SECRET, opened);
  await post(`/webhooks/payments/${seeded.first.businessId}`, delivery.rawBody, {
    [PAYMENT_SIGNATURE_HEADER]: delivery.signature,
  });
}

const link = async (title: string) => seedQuoteFixture(t.db, seeded.first, { handyman, title });

const variation = (over: Partial<QuotePageVariation> = {}): QuotePageVariation => ({
  page: 'express',
  defaultDay: 'preset',
  barTheme: 'dark',
  giftCard: 'shown',
  ...over,
});

const open = (quote: QuoteFixture, shown: QuotePageVariation, at: Date = opened) =>
  withBusiness(t.db, seeded.first, (scope) =>
    recordQuotePageInteraction(
      scope,
      {
        versionId: quote.versionId,
        name: 'quote_opened',
        detail: {},
        variation: shown,
        by: agentActor('test_page'),
      },
      at,
    ),
  );

const turnOn = (...tests: ('page' | 'barTheme')[]) =>
  withBusiness(t.db, seeded.first, async (scope) => {
    const stored = await import('@handy-os/quoting').then((q) => q.loadQuotePageConfig(scope));
    await setQuotingSetting(
      scope,
      'quoting.quote_page',
      {
        ...stored,
        experiments: { ...stored.experiments, ...Object.fromEntries(tests.map((x) => [x, true])) },
      },
      founder,
      'test: run the test',
    );
  });

describe('the measuring agent', () => {
  // Intent: HAO-611 piece 8 — the agent reports weekly, and with too little read it moves nothing.
  it('reports a run that read too little as the agent, and moves no split', async () => {
    await turnOn('page');
    const one = await link('Fix the gate');
    await open(one, variation());
    await pay(one);
    const two = await link('Hang the mirror');
    await open(two, variation({ page: 'live' }));

    const outcomes = await withBusiness(t.db, seeded.first, (scope) =>
      readQuoteOutcomes(scope, {
        from: new Date(opened.getTime() - DAY),
        to: new Date(opened.getTime() + DAY),
      }),
    );
    expect(outcomes.map((o) => [o.variation?.page, o.paid]).sort()).toEqual([
      ['express', true],
      ['live', false],
    ]);

    const report = await withBusiness(t.db, seeded.first, (scope) => runMeasuringAgent(scope, new Date()));
    expect(report.tests.map((x) => [x.test, x.outcome])).toEqual([['page', 'too_little_data']]);
    const config = await withBusiness(t.db, seeded.first, loadMeasuringAgentConfig);
    expect(config.weights).toEqual({});
    const history = await withBusiness(t.db, seeded.first, (scope) =>
      readSettingHistory(scope, 'quoting.measuring_agent'),
    );
    expect(history[0]!.changedBy).toBe('agent:quote_measuring');
    expect(history[0]!.reason).toBe('Weekly run: page too little data');
  });

  // Intent: HAO-611 piece 8 — "touches prices only within bounds a later piece 12 sets": until then, none.
  it('writes nothing but its own record: no quote version, no price', async () => {
    const countVersions = () =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const [row] = await scope.tx.select({ n: count() }).from(schema.quoteVersions);
        return row!.n;
      });
    const before = await countVersions();
    const lastSeq = await withBusiness(t.db, seeded.first, async (scope) => {
      const [row] = await scope.tx.select({ n: max(schema.events.seq) }).from(schema.events);
      return row!.n!;
    });
    await withBusiness(t.db, seeded.first, (scope) => runMeasuringAgent(scope, new Date()));
    expect(await countVersions()).toBe(before);
    const added = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx.select({ type: schema.events.type }).from(schema.events).where(gt(schema.events.seq, lastSeq)),
    );
    expect(new Set(added.map((e) => e.type))).toEqual(
      new Set(['setting.changed', 'setting.version_recorded']),
    );
  });

  // Intent: HAO-611 piece 8 — "You can lock or undo any change."
  it('leaves a locked test alone, and undoes the agent’s last change to a test and locks it', async () => {
    const baseline = { price_first: 34, express: 33, live: 33 };
    const shifted = { price_first: 20, express: 10, live: 70 };
    await withBusiness(t.db, seeded.first, async (scope) => {
      const config = await loadMeasuringAgentConfig(scope);
      const write = (weights: object, reason: string) =>
        writeSetting(scope, {
          key: 'quoting.measuring_agent',
          value: { ...config, weights },
          by: agentActor('quote_measuring'),
          reason,
        });
      await write({ page: { landlord: baseline } }, 'seed: before');
      await write({ page: { landlord: shifted } }, 'seed: shifted toward live');
    });

    await withBusiness(t.db, seeded.first, (scope) =>
      editMeasuringAgent(scope, { action: 'undo', test: 'page' }, founder),
    );
    const view = await withBusiness(t.db, seeded.first, measuringAgentView);
    expect(view.tests.find((x) => x.test === 'page')).toMatchObject({
      locked: true,
      split: { landlord: baseline },
    });
    expect(view.log[0]).toMatchObject({ by: 'founder', changed: ['page'] });

    // A locked test is not read: the run says so and leaves the split.
    const report = await withBusiness(t.db, seeded.first, (scope) => runMeasuringAgent(scope, new Date()));
    expect(report.tests.find((x) => x.test === 'page')).toMatchObject({ outcome: 'locked', groups: [] });
    await withBusiness(t.db, seeded.first, (scope) =>
      editMeasuringAgent(scope, { action: 'unlock', test: 'page' }, founder),
    );
    expect((await withBusiness(t.db, seeded.first, loadMeasuringAgentConfig)).locked).toEqual([]);
  });

  it('refuses an undo of a test the agent never changed', async () => {
    await expect(
      withBusiness(t.db, seeded.first, (scope) =>
        editMeasuringAgent(scope, { action: 'undo', test: 'giftCard' }, founder),
      ),
    ).rejects.toBeInstanceOf(MeasuringAgentEditRefused);
  });

  // Intent: the captain's ruling that a stop "stays stopped until you undo the stop" needs Undo to
  // reach a stop the agent made in an older week, even after it moved another group of the same test.
  it('lets each undo reach one agent change further back, to a stop made weeks ago', async () => {
    const even = { price_first: 34, express: 33, live: 33 };
    const stop = { price_first: 50, express: 0, live: 50 };
    const moved = { price_first: 20, express: 10, live: 70 };
    await withBusiness(t.db, seeded.first, async (scope) => {
      const config = await loadMeasuringAgentConfig(scope);
      const write = (weights: object, reason: string) =>
        writeSetting(scope, {
          key: 'quoting.measuring_agent',
          value: { ...config, weights },
          by: agentActor('quote_measuring'),
          reason,
        });
      await write({ page: { landlord: even } }, 'seed: week 0');
      await write({ page: { landlord: stop } }, 'seed: week 1 stops express for landlords');
      await write({ page: { landlord: stop, own_home: moved } }, 'seed: week 2 moves home owners');
      await write(
        { page: { landlord: stop, own_home: moved, unknown: moved } },
        'seed: week 3 moves the rest',
      );
      // Twelve quiet weekly runs push every change out of the log's newest twelve versions.
      for (let week = 4; week < 16; week++)
        await write(
          { page: { landlord: stop, own_home: moved, unknown: moved } },
          `seed: week ${week} changes nothing`,
        );
    });
    const undo = () =>
      withBusiness(t.db, seeded.first, (scope) =>
        editMeasuringAgent(scope, { action: 'undo', test: 'page' }, founder),
      );
    const splitOf = async () =>
      (await withBusiness(t.db, seeded.first, loadMeasuringAgentConfig)).weights.page;

    const canUndo = async () =>
      (await withBusiness(t.db, seeded.first, measuringAgentView)).tests.find((x) => x.test === 'page')
        ?.canUndo;
    expect(await canUndo()).toBe(true);
    await undo();
    expect(await splitOf()).toEqual({ landlord: stop, own_home: moved });
    await undo();
    expect(await splitOf()).toEqual({ landlord: stop });
    await undo();
    expect(await splitOf()).toEqual({ landlord: even });
  });
});

describe('a link under a moved split', () => {
  // Intent: a test is only fair if a link keeps what it was first shown, whatever the agent does next.
  it('keeps the variant it was first opened under, and a link not yet opened follows the new split', async () => {
    const opened_ = await link('Re-seal the bath');
    const fresh = await link('Rehang the door');
    const setSplit = (live: number) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        const config = await loadMeasuringAgentConfig(scope);
        await writeSetting(scope, {
          key: 'quoting.measuring_agent',
          value: {
            ...config,
            weights: {
              ...config.weights,
              page: { unknown: { price_first: 0, express: 100 - live, live } },
            },
          },
          by: agentActor('quote_measuring'),
          reason: `seed: ${live} live`,
        });
      });
    const shown = (quote: QuoteFixture) =>
      withBusiness(
        t.db,
        seeded.first,
        async (scope) => (await quotePageVariationFor(scope, quote.token)).variation.page,
      );

    await setSplit(100);
    expect(await shown(opened_)).toBe('live');
    await open(opened_, variation({ page: 'live' }));

    await setSplit(0);
    expect(await shown(opened_)).toBe('live');
    expect(await shown(fresh)).toBe('express');

    // Adverse case: a test switched off shows every link its standard page, opened or not, even while
    // another test still has a split, which is when the recorded variation is read.
    await withBusiness(t.db, seeded.first, async (scope) => {
      const stored = await loadQuotePageConfig(scope);
      const config = await loadMeasuringAgentConfig(scope);
      await writeSetting(scope, {
        key: 'quoting.measuring_agent',
        value: {
          ...config,
          weights: { ...config.weights, giftCard: { unknown: { shown: 60, hidden: 40 } } },
        },
        by: agentActor('quote_measuring'),
        reason: 'seed: another test has a split',
      });
      await setQuotingSetting(
        scope,
        'quoting.quote_page',
        { ...stored, experiments: { ...stored.experiments, page: false, giftCard: true } },
        founder,
        'test: switch the test off',
      );
    });
    expect(await shown(opened_)).toBe(QUOTE_PAGE_BASELINE.page);
    expect(await shown(fresh)).toBe(QUOTE_PAGE_BASELINE.page);
  });

  // Intent: the queue delivers a job at least once; a second delivery must not move a split twice.
  it('answers a run already on record for the same Monday as it was, writing nothing', async () => {
    const at = new Date();
    const history = () =>
      withBusiness(
        t.db,
        seeded.first,
        async (scope) => (await readSettingHistory(scope, 'quoting.measuring_agent')).length,
      );
    const first = await withBusiness(t.db, seeded.first, (scope) =>
      runMeasuringAgent(scope, at, '2026-12-14'),
    );
    const versions = await history();
    const second = await withBusiness(t.db, seeded.first, (scope) =>
      runMeasuringAgent(scope, at, '2026-12-14'),
    );
    expect(second).toEqual(first);
    expect(await history()).toBe(versions);
  });
});
