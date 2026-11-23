/**
 * The Express quote page's server side (docs/handover/quote-express): the variation a link is
 * shown, the device wallet on offer, a wallet payment from hold to booking, and the first-party
 * record of page interactions. Driven through the real quote routes; an embedded Postgres and the
 * fake provider, no keys and no network.
 *
 * The rule the handoff's section 4 sets is held here from the server's side: nothing about how the
 * page is set out changes a price.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  QUOTE_PAGE_BASELINE,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  systemActor,
  type QuoteCheckoutRequest,
  type QuotePageInteraction,
} from '@handy-os/contracts';
import { schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  loadOpenCheckout,
  type FakePaymentProvider,
  type PaymentProvider,
  fakeReferenceOfSecret,
} from '@handy-os/money';
import {
  approveOrEditQuote,
  quotePageVariation,
  setQuotingSetting,
  type QuotePageConfig,
} from '@handy-os/quoting';
import { and, asc, eq } from 'drizzle-orm';
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_quote_express_test_only';
const WED = '2026-10-07';
const KEY = 'pk_test_invented';
const TEST = systemActor('test');
const DEPOSIT: QuoteCheckoutRequest = { day: WED, slot: 'am', paymentOption: 'deposit_then_balance' };
const ALL_RUNNING: QuotePageConfig = {
  walletVisitDays: true,
  experiments: { page: true, defaultDay: true, barTheme: true, giftCard: true },
};

let t: TestDatabase;
let seeded: SeededBusinesses;
let payments: FakePaymentProvider;
let routes: (request: Request) => Promise<Response>;
let errors: unknown[];
let reset: () => Promise<void>;

const routesWith = (provider: PaymentProvider | null) =>
  createQuotePageRoutes({
    db: t.db,
    payments: provider,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: WEB,
    now: () => NOW,
    onError: (error) => errors.push(error),
  });

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
}, 120_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  errors = [];
  payments = createFakePaymentProvider({ now: () => NOW, publishableKey: KEY });
  routes = routesWith(payments);
});

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (address: string, body?: unknown, on = routes) =>
  on(
    new Request(`${API}${address}`, {
      method: 'POST',
      ...(body === undefined
        ? {}
        : {
            body: typeof body === 'string' ? body : JSON.stringify(body),
            headers: { 'content-type': 'application/json' },
          }),
    }),
  );
async function page(token: string, on = routes): Promise<QuotePageView> {
  const response = await on(new Request(`${API}${path('view', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
}
const report = (token: string, interaction: QuotePageInteraction | object | string) =>
  post(path('interaction', token), interaction);

async function quoted(newCustomer = false) {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const customer = newCustomer ? await seedFixtureCustomer(t.db, seeded.first) : undefined;
  return seedQuoteFixture(t.db, seeded.first, { handyman, ...(customer ? { customer } : {}) });
}
const configure = (config: QuotePageConfig) =>
  withBusiness(t.db, seeded.first, (scope) => setQuotingSetting(scope, 'quoting.quote_page', config, TEST));

/** The page interactions on the event record for a quote version, oldest first. */
const interactions = (versionId: string) =>
  withBusiness(t.db, seeded.first, async (scope) =>
    (
      await scope.tx
        .select({ payload: schema.events.payload, actor: schema.events.actor, jobId: schema.events.jobId })
        .from(schema.events)
        .where(
          and(
            eq(schema.events.businessId, scope.businessId),
            eq(schema.events.type, 'quote_page.interaction'),
            eq(schema.events.subjectId, versionId),
          ),
        )
        .orderBy(asc(schema.events.seq))
    ).map((row) => {
      // Never on a job's timeline: the event names its quote version and no job.
      expect(row.jobId).toBeNull();
      return { ...(row.payload as Record<string, unknown>), actor: row.actor } as Record<string, unknown>;
    }),
  );
const openCheckoutOf = (jobId: string) =>
  withBusiness(t.db, seeded.first, (scope) => loadOpenCheckout(scope, jobId));

function webhook(reference: string) {
  const delivery = payments.webhookFor(reference, SECRET, NOW);
  return routes(
    new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
}

describe('how the page is set out', () => {
  it('shows every link the baseline while no test is running, and payment on the page without visit days', async () => {
    const { token } = await quoted();
    expect((await page(token)).express).toEqual({
      variation: QUOTE_PAGE_BASELINE,
      payments: { provider: 'stripe', publishableKey: KEY, visitDays: false },
    });
  });

  it('offers no payment on the page when payments are off', async () => {
    const { token } = await quoted();
    expect((await page(token, routesWith(null))).express).toEqual({ variation: QUOTE_PAGE_BASELINE });
  });

  it('gives a link the variant its own hash picks, the same on every read, once tests run', async () => {
    const { token } = await quoted();
    await configure(ALL_RUNNING);
    const first = (await page(token)).express;
    expect(first?.variation).toEqual(quotePageVariation(ALL_RUNNING, token));
    expect(first?.payments?.visitDays).toBe(true);
    expect((await page(token)).express).toEqual(first);
  });

  it('splits links over both variants of a running test', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 64; i++) seen.add(quotePageVariation(ALL_RUNNING, `link-${i}`).page);
    expect([...seen].sort()).toEqual(['express', 'live']);
  });

  it('never changes a price: the quote, its tiers and its days are the same under every setting', async () => {
    const { token } = await quoted(true);
    const priceOf = async () => ({ ...(await page(token)), express: undefined });
    const baseline = await priceOf();
    expect(baseline.quote?.totalPence).toBeGreaterThan(0);
    await configure(ALL_RUNNING);
    expect(await priceOf()).toEqual(baseline);
    await configure({
      walletVisitDays: false,
      experiments: { page: false, defaultDay: true, barTheme: false, giftCard: true },
    });
    expect(await priceOf()).toEqual(baseline);
    const priced = async () => (await post(path('price', token), { declined: [] })).json();
    const before = await priced();
    await configure(ALL_RUNNING);
    expect(await priced()).toEqual(before);
  });

  it('refuses a quote page setting that is not its shape', async () => {
    await expect(
      withBusiness(t.db, seeded.first, (scope) =>
        setQuotingSetting(
          scope,
          'quoting.quote_page',
          { walletVisitDays: false, experiments: { page: true, pricing: true } } as never,
          TEST,
        ),
      ),
    ).rejects.toThrow(/quoting\.quote_page/);
  });
});

describe('a booking paid on the page', () => {
  it('holds the date, answers a secret in place of a pay page, and books only when the money lands', async () => {
    const { token, jobId } = await quoted();
    const before = await page(token);
    const response = await post(path('checkout', token), DEPOSIT);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const started = QuoteCheckoutStarted.parse(await response.json());
    expect(started.amountPence).toBe(before.quote!.deposit.duePence);
    expect(started).not.toHaveProperty('payUrl');

    const row = (await openCheckoutOf(jobId))!;
    expect(started.clientSecret).toBe(await payments.inPage!.secretFor(row.providerReference!));

    const waiting = await page(token);
    expect(waiting.state).toBe('open');
    expect(waiting.checkout).toMatchObject({ day: WED, slot: 'am', amountPence: started.amountPence });
    expect(waiting.checkout).not.toHaveProperty('payUrl');

    payments.settlePayment(row.providerReference!, NOW);
    expect((await webhook(row.providerReference!)).status).toBe(200);
    const paid = await page(token);
    expect(paid.state).toBe('accepted');
    expect(paid.booking).toMatchObject({ days: [WED], slot: 'am', paidPence: started.amountPence });
  });

  it('is one path for card and wallet: the same choice is the same payment, with no second hold', async () => {
    const { token, jobId } = await quoted();
    const ask = async (body: QuoteCheckoutRequest) =>
      QuoteCheckoutStarted.parse(await (await post(path('checkout', token), body)).json());
    const first = await ask(DEPOSIT);
    const reference = (await openCheckoutOf(jobId))!.providerReference;
    expect(await ask(DEPOSIT)).toEqual(first);
    expect((await openCheckoutOf(jobId))!.providerReference).toBe(reference);
    // A `wallet` flag from an older page is no longer a way to pay: refused as malformed.
    expect((await post(path('checkout', token), { ...DEPOSIT, wallet: true })).status).toBe(422);
  });

  it('stays the same payment after a declined card, so she can try again', async () => {
    const { token, jobId } = await quoted();
    const started = QuoteCheckoutStarted.parse(await (await post(path('checkout', token), DEPOSIT)).json());
    const reference = fakeReferenceOfSecret(started.clientSecret);
    expect(payments.confirmInPage(reference, { card: '4000000000000002' }, NOW)).toMatchObject({
      status: 'declined',
    });
    const again = QuoteCheckoutStarted.parse(await (await post(path('checkout', token), DEPOSIT)).json());
    expect(again.clientSecret).toBe(started.clientSecret);
    expect((await page(token)).state).toBe('open');
    expect(payments.confirmInPage(reference, { card: '4242424242424242' }, NOW).status).toBe('succeeded');
    expect((await webhook(reference)).status).toBe(200);
    expect((await page(token)).state).toBe('accepted');
    expect(await openCheckoutOf(jobId)).toBeNull();
  });

  it('refuses another choice while one payment is under way', async () => {
    const { token } = await quoted();
    expect((await post(path('checkout', token), DEPOSIT)).status).toBe(200);
    const other = await post(path('checkout', token), { ...DEPOSIT, paymentOption: 'pay_in_full' });
    expect(other.status).toBe(409);
    expect(await other.json()).toEqual({ error: 'payment_in_progress' });
  });

  it('takes no booking, and holds no date, when the provider cannot take one on the page', async () => {
    const { token, jobId } = await quoted();
    const { inPage, ...withoutInPage } = createFakePaymentProvider({ now: () => NOW });
    expect(inPage).toBeDefined();
    const hostedOnly = routesWith(withoutInPage);
    const refused = await post(path('checkout', token), DEPOSIT, hostedOnly);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ error: 'payments_not_configured' });
    expect(await openCheckoutOf(jobId)).toBeNull();
    const shown = await page(token, hostedOnly);
    expect(shown.checkout).toBeNull();
    expect(shown.express?.payments).toBeUndefined();
  });

  it('is withdrawn by the customer’s cancel, which frees the date to be chosen again', async () => {
    const { token, jobId } = await quoted();
    await post(path('checkout', token), DEPOSIT);
    const reference = (await openCheckoutOf(jobId))!.providerReference!;
    const after = QuotePageView.parse(await (await post(path('cancel', token))).json());
    expect(after.checkout).toBeNull();
    expect(after.dates[0]).toEqual({ day: WED, slots: ['am', 'pm'] });
    expect((await payments.getPayment(reference))?.status).toBe('cancelled');
  });
});

describe('page interactions', () => {
  it('attributes an older displayed version and refuses another quote version', async () => {
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    const first = await seedQuoteFixture(t.db, seeded.first, { handyman });
    const newer = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId: first.versionId,
        byPartyId: handyman,
        edit: { lines: [{ lineKey: 'line_2', minutes: 105 }] },
      },
      NOW,
    );
    const other = await quoted();
    expect((await report(first.token, { name: 'panel_opened', versionId: first.versionId })).status).toBe(
      200,
    );
    expect((await interactions(first.versionId)).map((i) => i.name)).toEqual(['panel_opened']);
    expect(await interactions(newer.versionId)).toEqual([]);
    expect((await report(first.token, { name: 'panel_opened', versionId: other.versionId })).status).toBe(
      422,
    );
    expect(await interactions(other.versionId)).toEqual([]);
    expect((await report(first.token, { name: 'panel_opened' })).status).toBe(200);
    expect((await interactions(newer.versionId)).map((i) => i.name)).toEqual(['panel_opened']);
  });

  it('keeps each kind once for the quote version, with the variation the link is shown', async () => {
    const { token, versionId } = await quoted();
    for (const interaction of [
      { name: 'quote_opened' },
      { name: 'skeleton_ms', ms: 640 },
      { name: 'day_changed', source: 'strip' },
      { name: 'day_changed', source: 'panel' },
      { name: 'day_changed', source: 'strip' },
      { name: 'panel_opened' },
      { name: 'addon_toggled', id: 'photo_report' },
      { name: 'pay_option', option: 'full' },
      { name: 'nudge_shown' },
      { name: 'book_tapped' },
      { name: 'book_tapped' },
      { name: 'wallet_shown', wallet: 'apple' },
      { name: 'wallet_day_changed' },
      { name: 'skeleton_ms', ms: 9000 },
    ] satisfies QuotePageInteraction[]) {
      const response = await report(token, interaction);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    }
    const kept = await interactions(versionId);
    expect(kept.map(({ actor: _actor, variation: _variation, ...rest }) => rest)).toEqual([
      { name: 'quote_opened' },
      { name: 'skeleton_ms', ms: 640 },
      { name: 'day_changed', source: 'strip' },
      { name: 'day_changed', source: 'panel' },
      { name: 'panel_opened' },
      { name: 'addon_toggled', addon: 'photo_report' },
      { name: 'pay_option', payOption: 'full' },
      { name: 'nudge_shown' },
      { name: 'book_tapped' },
      { name: 'wallet_shown', wallet: 'apple' },
      { name: 'wallet_day_changed' },
    ]);
    for (const event of kept) {
      expect(event.variation).toEqual(QUOTE_PAGE_BASELINE);
      expect(event.actor).toBe(`party:${seeded.first.parties.customer}`);
    }
  });

  it('records the variant a running test gave the link', async () => {
    const { token, versionId } = await quoted();
    await configure(ALL_RUNNING);
    await report(token, { name: 'quote_opened' });
    expect((await interactions(versionId))[0]?.variation).toEqual(quotePageVariation(ALL_RUNNING, token));
  });

  it('refuses anything outside the closed vocabulary, and never a customer’s words or an amount', async () => {
    const { token, versionId } = await quoted();
    for (const body of [
      { name: 'made_up' },
      { name: 'paid', amountPence: 100, mode: 'deposit' },
      { name: 'quote_opened', note: 'please call me' },
      { name: 'day_changed', source: 'elsewhere' },
      { name: 'addon_toggled', id: 'gold_plating' },
      { name: 'skeleton_ms', ms: -1 },
      { name: 'skeleton_ms', ms: 99_999_999 },
      { name: 'gift_changed', id: 'not-a-uuid' },
      [],
    ])
      expect((await report(token, body)).status).toBe(422);
    expect((await report(token, '{')).status).toBe(400);
    expect((await report(token, { name: 'quote_opened', pad: 'x'.repeat(400) })).status).toBe(413);
    expect(
      (
        await routes(
          new Request(`${API}${path('interaction', token)}`, { method: 'POST', body: 'name=quote_opened' }),
        )
      ).status,
    ).toBe(415);
    expect((await report('no-such-link', { name: 'quote_opened' })).status).toBe(404);
    expect(await interactions(versionId)).toEqual([]);
  });

  it('keeps a gift only when it is one on offer to this customer', async () => {
    const returning = await quoted();
    expect((await report(returning.token, { name: 'gift_changed', id: randomUUID() })).status).toBe(422);

    const fresh = await quoted(true);
    const offer = (await page(fresh.token)).welcomeGift;
    expect(offer?.options.length).toBeGreaterThan(0);
    expect((await report(fresh.token, { name: 'gift_changed', id: randomUUID() })).status).toBe(422);
    const picked = offer!.options[0]!.id;
    expect((await report(fresh.token, { name: 'gift_changed', id: picked })).status).toBe(200);
    expect((await report(fresh.token, { name: 'gift_shown' })).status).toBe(200);
    expect((await report(fresh.token, { name: 'gift_removed' })).status).toBe(200);
    expect((await interactions(fresh.versionId)).map(({ name, giftId }) => ({ name, giftId }))).toEqual([
      { name: 'gift_changed', giftId: picked },
      { name: 'gift_shown', giftId: undefined },
      { name: 'gift_removed', giftId: undefined },
    ]);
  });

  it('records `paid` itself when the money lands, with the amount and the mode, once', async () => {
    const { token, jobId, versionId } = await quoted();
    const started = QuoteCheckoutStarted.parse(await (await post(path('checkout', token), DEPOSIT)).json());
    const reference = (await openCheckoutOf(jobId))!.providerReference!;
    payments.settlePayment(reference, NOW);
    expect((await webhook(reference)).status).toBe(200);
    expect((await webhook(reference)).status).toBe(200);
    expect(errors).toEqual([]);
    expect(await interactions(versionId)).toEqual([
      {
        name: 'paid',
        variation: QUOTE_PAGE_BASELINE,
        amountPence: started.amountPence,
        mode: 'deposit',
        actor: 'system:payment-provider',
      },
    ]);
  });

  it('records a card payment in full the same way', async () => {
    const { token, versionId } = await quoted();
    const started = QuoteCheckoutStarted.parse(
      await (await post(path('checkout', token), { ...DEPOSIT, paymentOption: 'pay_in_full' })).json(),
    );
    const reference = fakeReferenceOfSecret(started.clientSecret);
    payments.settlePayment(reference, NOW);
    expect((await webhook(reference)).status).toBe(200);
    expect(await interactions(versionId)).toMatchObject([
      { name: 'paid', amountPence: started.amountPence, mode: 'full' },
    ]);
  });
});
