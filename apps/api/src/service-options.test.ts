/**
 * The priced service options on the quote page (the pricing-strategy calls of 22 Oct 2026: segments
 * retired, what customers value sold to anyone): offered the same to every customer, priced before
 * booking, made lines of the quote with the booking, charged, paid for at the handyman's own card on
 * their time, and carried with the job when extra work is found. Driven through the real quote routes.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  QUOTE_PAGE_ROUTES,
  QuoteChoicePrice,
  QuoteCheckoutStarted,
  QuotePageView,
  arrivalWindowStartsIn,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import { loadPrincipal } from '@handy-os/identity';
import { replayPriceFactors, type PriceFactorBasis } from '@handy-os/domain';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { proposeExtraWork, reportProgress } from '@handy-os/orchestration';
import { customerSaidYes } from '@handy-os/orchestration/testing';
import {
  DEFAULT_SERVICE_OPTIONS,
  loadQuoteForJob,
  payAtRateCard,
  payRateCardOf,
  setQuotingSetting,
} from '@handy-os/quoting';
import { jobPay } from './job-money';
import { recordedQuoteChoices } from './quote-choices';
import {
  offerFlexDays,
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
  useEachTaskMinimum,
  type QuoteFixture,
} from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { agreedDates } from './views/agreed-work';
import { jobSheet } from './views/sheet';

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'service_options_test_only_secret';
/** The page's clock: NOW, unless a test moves it on. */
let clock = NOW;

let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
const payments = createFakePaymentProvider({ now: () => NOW });
let routes: (request: Request) => Promise<Response>;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  await useEachTaskMinimum(t.db, business);
  routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers, now: () => NOW },
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => clock,
  });
}, 120_000);
afterAll(() => t.close());

/** An approved three-line quote, drafted as the quote agent drafts it (priced at Handy's card), or by the engine. */
async function quoted(options: { drafter?: 'agent' | 'engine'; customer?: string } = {}) {
  const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, business, {
    handyman,
    threeLines: true,
    ...(options.customer ? { customer: options.customer } : {}),
    ...(options.drafter === 'engine'
      ? {}
      : { choice: { explanation: 'A tap, three shelves and a sticking door, in one visit.', now: NOW } }),
  });
  return { handyman, ...fixture };
}

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (address: string, body?: unknown) =>
  routes(
    new Request(`${API}${address}`, {
      method: 'POST',
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }),
  );
async function page(token: string): Promise<QuotePageView> {
  const response = await routes(new Request(`${API}${path('view', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
}
async function price(token: string, body: unknown): Promise<QuoteChoicePrice> {
  const response = await post(path('price', token), body);
  expect(response.status).toBe(200);
  return QuoteChoicePrice.parse(await response.json());
}
/**
 * The provider settles the payment and signs its news at `at`; the endpoint receives it when the
 * page's `clock` reads, which the signature tolerance requires to be close to `at`.
 */
async function deliver(payUrl: string, at = NOW) {
  const reference = payUrl.split('/').at(-1)!;
  payments.settlePayment(reference, at);
  const delivery = payments.webhookFor(reference, SECRET, at);
  const response = await routes(
    new Request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { ok: boolean; outcome: string };
}
const pay = (payUrl: string) => deliver(payUrl);
const currentOf = (fixture: QuoteFixture) =>
  withBusiness(t.db, business, async (scope) => (await loadQuoteForJob(scope, fixture.jobId))!.current!);
/** Pick a Day begins after the dates reserved for Priority. */
const pickADayOf = (view: QuotePageView) =>
  view.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!.days[0]!;
const doorOf = (view: QuotePageView) => view.quote!.lines.find((l) => /back door/.test(l.description))!.key;
/** The arrival window's price: £15 flat, whatever the work comes to. */
const windowOn = (_work: number) => 1_500;

describe('the priced service options', () => {
  it('offers every customer the same options at the business’s prices, and only on a price-card quote', async () => {
    const returning = await quoted();
    const newcomer = await quoted({ customer: await seedFixtureCustomer(t.db, business) });
    const a = await page(returning.token);
    const b = await page(newcomer.token);
    expect(a.serviceOptions?.map((o) => o.option)).toEqual([
      'arrival_window',
      'key_collection',
      'alarm_check',
    ]);
    // Tenant liaison is the tenant's day picker, sold only on a landlord's own job (landlord-own-job.test.ts).
    // The smoke and CO alarm check: £15 and 15 minutes (HAO-540's approved plan).
    expect(a.serviceOptions?.find((o) => o.option === 'alarm_check')).toMatchObject({
      fixedPence: 1_500,
      percentBps: 0,
      minutes: 15,
    });
    expect(a.serviceOptions?.find((o) => o.option === 'arrival_window')).toMatchObject({
      fixedPence: 1_500,
      percentBps: 0,
      minutes: 0,
    });
    // Who the customer is moves nothing: the same work and options are the same price.
    expect(b.serviceOptions).toEqual(a.serviceOptions);
    const options = ['arrival_window', 'alarm_check'];
    expect(await price(newcomer.token, { options })).toEqual(await price(returning.token, { options }));

    // A quote priced before Handy's card pays a labour share, not his card on time: none is offered.
    const engine = await quoted({ drafter: 'engine' });
    expect((await page(engine.token)).serviceOptions).toBeUndefined();
    const refused = await post(path('price', engine.token), { options: ['alarm_check'] });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'option_unavailable' }]);
  });

  it('never sells the photo report: it comes free with every job', async () => {
    const fixture = await quoted();
    expect((await page(fixture.token)).serviceOptions?.map((o) => o.option)).not.toContain('photo_report');
    const refused = await post(path('price', fixture.token), { options: ['photo_report'] });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'option_unavailable' }]);
  });

  it('prices the options on the work kept at the tier, and leaves the tier’s discount off them', async () => {
    const fixture = await quoted();
    const door = doorOf(await page(fixture.token));
    const work = await price(fixture.token, { declined: [door], tier: 'flex' });
    const chosen = await price(fixture.token, {
      declined: [door],
      tier: 'flex',
      options: ['alarm_check', 'arrival_window'],
    });
    expect(work.serviceOptions).toEqual([
      { option: 'arrival_window', pricePence: windowOn(work.totalPence) },
      { option: 'key_collection', pricePence: 2_500 },
      { option: 'alarm_check', pricePence: 1_500 },
    ]);
    expect(chosen.discountPence).toBe(work.discountPence);
    expect(chosen.totalPence).toBe(work.totalPence + 1_500 + windowOn(work.totalPence));
    expect(chosen.deposit.duePence).toBeGreaterThan(work.deposit.duePence);
    const flex = chosen.dateTiers!.find((tier) => tier.tier === 'flex')!;
    expect(flex.totalPence).toBe(chosen.totalPence);
  });

  it('stops offering an option the business switches off, and refuses it when named', async () => {
    const fixture = await quoted();
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(
        scope,
        'quoting.service_options',
        { key_collection: { ...DEFAULT_SERVICE_OPTIONS.key_collection, enabled: false } },
        systemActor('test'),
      ),
    );
    try {
      const view = await page(fixture.token);
      expect(view.serviceOptions?.map((o) => o.option)).not.toContain('key_collection');
      const day = pickADayOf(view);
      for (const [action, body] of [
        ['price', { options: ['key_collection'] }],
        [
          'checkout',
          {
            day: day.day,
            slot: day.slots[0],
            paymentOption: 'deposit_then_balance',
            options: ['key_collection'],
          },
        ],
      ] as const) {
        const response = await post(path(action, fixture.token), body);
        expect([response.status, await response.json()]).toEqual([409, { error: 'option_unavailable' }]);
      }
      expect((await currentOf(fixture)).lines).toHaveLength(3);
    } finally {
      await withBusiness(t.db, business, (scope) =>
        setQuotingSetting(scope, 'quoting.service_options', {}, systemActor('test')),
      );
    }
  });

  it('makes the options chosen lines of the quote with the booking, charged, recorded and paid for', async () => {
    const fixture = await quoted();
    const before = await currentOf(fixture);
    const view = await page(fixture.token);
    const door = doorOf(view);
    const options = ['arrival_window', 'alarm_check'];
    const work = await price(fixture.token, { declined: [door] });
    const expected = await price(fixture.token, { declined: [door], options });
    const day = pickADayOf(view);
    const choice = {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      declined: [door],
      options,
      arrivalWindow: arrivalWindowStartsIn(day.slots[0]!)[0],
    };
    const response = await post(path('checkout', fixture.token), choice);
    expect(response.status).toBe(200);
    expect(QuoteCheckoutStarted.parse(await response.json()).amountPence).toBe(expected.deposit.duePence);

    // Each option is an accepted line of the approved version, on its own basis, after the work.
    const version = await currentOf(fixture);
    expect(version.id).toBe(before.id);
    expect(version.totalPence).toBe(before.totalPence);
    expect(version.lines.map((line) => [line.lineKey, line.status, line.priceBasis, line.linePence])).toEqual(
      [
        ...before.lines.map((line) => [
          line.lineKey,
          line.lineKey === door ? 'declined' : 'accepted',
          line.priceBasis,
          line.linePence,
        ]),
        ['service_option:arrival_window', 'accepted', 'service_option', windowOn(work.totalPence)],
        ['service_option:alarm_check', 'accepted', 'service_option', 1_500],
      ],
    );
    // The price record has the choice beside the date tier, one effect per line, for every entry.
    const factors = (version.pricing as { factors: Array<Record<string, unknown>> }).factors;
    expect(factors.every((f) => (f.perLinePence as unknown[]).length === 5)).toBe(true);
    expect(factors.find((f) => f.name === 'service_option')).toMatchObject({
      version: 1,
      stage: 'customer_choice',
      effectPence: 1_500 + windowOn(work.totalPence),
      perLinePence: [0, 0, 0, 1_500, windowOn(work.totalPence)],
      inputs: {
        options: [
          {
            option: 'arrival_window',
            lineKey: 'service_option:arrival_window',
            fixedPence: 1_500,
            percentBps: 0,
            workPence: work.totalPence,
          },
          {
            option: 'alarm_check',
            lineKey: 'service_option:alarm_check',
            fixedPence: 1_500,
            percentBps: 0,
            workPence: work.totalPence,
          },
        ],
      },
    });
    const events = await t.admin(
      `select payload from events where type = 'quote.service_options_chosen' and subject_id = $1`,
      [version.id],
    );
    expect(events.map((e) => e.payload)).toEqual([
      {
        quoteId: fixture.quoteId,
        versionNo: version.versionNo,
        options: ['arrival_window', 'alarm_check'],
        optionsPence: 1_500 + windowOn(work.totalPence),
      },
    ]);
    // A date tier takes nothing off an option once it is a line: it is charged as it was priced.
    const atFlex = await withBusiness(t.db, business, (scope) =>
      recordedQuoteChoices.charge(scope, version, {
        accepted: version.lines.filter((l) => l.status === 'accepted').map((l) => l.lineKey),
        tier: 'flex',
      }),
    );
    expect(atFlex.lines.slice(-2).map((line) => line.grossPence)).toEqual([1_500, windowOn(work.totalPence)]);

    const holding = await page(fixture.token);
    expect(holding.serviceOptions).toBeUndefined();
    expect(holding.quote!.totalPence).toBe(expected.totalPence);
    expect(holding.quote!.lines.slice(-2).map((line) => line.serviceOption)).toEqual([
      'arrival_window',
      'alarm_check',
    ]);

    // Cancelled, the options stand with the answers: another set is refused, the same set books.
    await post(path('cancel', fixture.token));
    const other = await post(path('checkout', fixture.token), { ...choice, options: ['alarm_check'] });
    expect([other.status, await other.json()]).toEqual([409, { error: 'lines_fixed' }]);
    const retry = await post(path('checkout', fixture.token), { ...choice, options: [...options].reverse() });
    expect(retry.status).toBe(200);
    await pay(QuoteCheckoutStarted.parse(await retry.json()).payUrl);
    expect((await currentOf(fixture)).lines).toHaveLength(5);

    const [invoice] = await t.admin('select total_gross_pence from invoices where job_id = $1', [
      fixture.jobId,
    ]);
    expect(invoice!.total_gross_pence).toBe(expected.totalPence);
    const tasks = await t.admin('select title, estimated_minutes from tasks where job_id = $1', [
      fixture.jobId,
    ]);
    expect(tasks.map((task) => [task.title, task.estimated_minutes])).toEqual(
      expect.arrayContaining([
        ['Smoke and CO alarm check', 15],
        ['Guaranteed 2-hour arrival window', 0],
      ]),
    );
    // His pay is his own card on the time kept (C5a): the photo report's 15 minutes pay, the window's none.
    const card = payRateCardOf(version.pricing)!;
    const kept = version.lines.filter((line) => line.status === 'accepted');
    const paid = await withBusiness(t.db, business, (scope) =>
      jobPay(scope, fixture.handyman, fixture.jobId),
    );
    expect(paid!.approvedPayPence).toBe(payAtRateCard(kept, card));
    expect(paid!.approvedPayPence).toBe(
      payAtRateCard(
        kept.filter((line) => line.lineKey !== 'service_option:arrival_window'),
        card,
      ),
    );
    expect(paid!.approvedPayPence).toBeGreaterThan(payAtRateCard(kept.slice(0, 2), card));
  });

  // Intent: HAO-1274 (the captain chose "use paid checkout work"): his agreed pay is for the work the customer
  // paid for, so an option a competing checkout added to the same version before the first payment landed
  // does not enter the pay of the checkout that was settled.
  it('agrees pay on the checkout that was paid, not on the option a competing checkout added', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    const door = doorOf(view);
    const day = pickADayOf(view);
    const choice = {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      declined: [door],
    };
    const started = async (body: unknown) => {
      const response = await post(path('checkout', fixture.token), body);
      expect(response.status).toBe(200);
      return QuoteCheckoutStarted.parse(await response.json()).payUrl;
    };
    const plain = await started(choice);
    // Her payment window passes before the provider's news of the first payment arrives; she opens another
    // checkout, which adds the option to the same version.
    clock = new Date(NOW.getTime() + 25 * 60_000);
    const competing = await started({ ...choice, options: ['alarm_check'] });
    clock = NOW;
    await pay(plain);

    const agreedRows = () =>
      t.admin(
        `select revision, labour_pence::int as labour, route_band_pence::int as route, gift_pence::int as gift from agreed_pay where job_id = $1 order by revision`,
        [fixture.jobId],
      );
    // The lead held the job on the full quote (3,300p) before she paid; the payment settles on the work its
    // own checkout charged, 2,500p, which has no option and no route band or gift.
    const afterFirst = await agreedRows();
    expect(afterFirst.at(-1)).toMatchObject({ labour: 2_500, route: 0, gift: 0 });

    // The competing checkout's payment arrives next: the job is already booked, so it is held, not agreed.
    clock = new Date(NOW.getTime() + 27 * 60_000);
    expect(await deliver(competing, new Date(NOW.getTime() + 26 * 60_000))).toEqual({
      ok: true,
      outcome: 'unallocated',
    });
    clock = NOW;
    expect(await agreedRows()).toEqual(afterFirst);
  });

  // Intent: the captain's "the paid two-hour window becomes real": she picks the two hours inside
  // the part of the day she picked, and what she was told is kept with the payment.
  it('keeps the two hours she picked on her payment, and refuses a window with no valid hours', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    const day = pickADayOf(view);
    const slot = day.slots[0]!;
    const base = {
      day: day.day,
      slot,
      paymentOption: 'deposit_then_balance',
      declined: [doorOf(view)],
    };
    const book = (extra: Record<string, unknown>) =>
      post(path('checkout', fixture.token), { ...base, ...extra });
    const refusals = [
      // The extra with no hours, hours without the extra, and hours outside the part she picked.
      { options: ['arrival_window'] },
      { arrivalWindow: arrivalWindowStartsIn(slot)[0] },
      { options: ['arrival_window'], arrivalWindow: arrivalWindowStartsIn(slot === 'am' ? 'pm' : 'am')[0] },
    ];
    for (const extra of refusals) {
      const refused = await book(extra);
      expect([refused.status, await refused.json()]).toEqual([409, { error: 'window_unavailable' }]);
    }
    expect(await t.admin('select 1 from checkouts where job_id = $1', [fixture.jobId])).toEqual([]);

    const start = arrivalWindowStartsIn(slot).at(-1)!;
    const started = await book({ options: ['arrival_window'], arrivalWindow: start });
    expect(started.status).toBe(200);
    expect(await t.admin('select arrival from checkouts where job_id = $1', [fixture.jobId])).toEqual([
      { arrival: { kind: 'window', start } },
    ]);
    // Her confirmation names those two hours, not the part of the day.
    await pay(QuoteCheckoutStarted.parse(await started.json()).payUrl);
    const told = providers.messaging.sent.at(-1)!.body;
    expect(told).toContain(
      slot === 'am' ? 'arriving between 11am and 1pm.' : 'arriving between 4pm and 6pm.',
    );
  });

  it('keeps only the day for a way that names no part of it, and the part for Pick a day', async () => {
    const part = await quoted();
    const partView = await page(part.token);
    const partDay = pickADayOf(partView);
    const plain = await post(path('checkout', part.token), {
      day: partDay.day,
      slot: partDay.slots[0],
      paymentOption: 'deposit_then_balance',
      declined: [doorOf(partView)],
    });
    expect(plain.status).toBe(200);
    expect(await t.admin('select arrival from checkouts where job_id = $1', [part.jobId])).toEqual([
      { arrival: { kind: 'part' } },
    ]);

    const flex = await quoted();
    const flexView = await page(flex.token);
    await offerFlexDays(
      t.db,
      business,
      flex,
      { flex: [{ date: pickADayOf(flexView).day, routeReason: 'Already nearby that morning' }] },
      NOW,
    );
    const flexible = await post(path('checkout', flex.token), {
      tier: 'flex',
      days: [pickADayOf(flexView).day],
      paymentOption: 'deposit_then_balance',
    });
    expect(flexible.status).toBe(200);
    expect(await t.admin('select arrival from checkouts where job_id = $1', [flex.jobId])).toEqual([
      { arrival: { kind: 'day' } },
    ]);
  });

  it('carries the options chosen with the job when extra work is found and accepted', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    await offerFlexDays(
      t.db,
      business,
      fixture,
      { flex: [{ date: pickADayOf(view).day, routeReason: 'Already nearby that morning' }] },
      NOW,
    );
    const started = await post(path('checkout', fixture.token), {
      tier: 'flex',
      days: [pickADayOf(view).day],
      paymentOption: 'deposit_then_balance',
      options: ['key_collection'],
    });
    expect(started.status).toBe(200);
    await pay(QuoteCheckoutStarted.parse(await started.json()).payUrl);
    const [original] = await t.admin('select total_gross_pence from invoices where job_id = $1', [
      fixture.jobId,
    ]);
    const notices = { providers, now: () => NOW };
    await customerSaidYes(t.db, business, fixture.jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(
        t.db,
        business,
        { jobId: fixture.jobId, byPartyId: fixture.handyman, step },
        notices,
      );
    const proposed = await proposeExtraWork(
      t.db,
      business,
      {
        jobId: fixture.jobId,
        byPartyId: fixture.handyman,
        line: { title: 'Paint the patch', category: 'painting', minutes: 20 },
      },
      { ...notices, quoteLinkUrl: () => 'https://app.handy.example.invalid/quote' },
    );
    const offered = (await page(fixture.token)).extraWork!;
    const accepted = await post(path('acceptExtraWork', fixture.token), {
      extraWorkId: proposed.extraWorkId,
    });
    expect(accepted.status).toBe(200);
    const current = await currentOf(fixture);
    expect(current.lines.map((line) => [line.lineKey, line.status])).toEqual(
      expect.arrayContaining([['service_option:key_collection', 'accepted']]),
    );
    expect(current.lines.find((line) => line.lineKey === 'service_option:key_collection')!.linePence).toBe(
      2_500,
    );
    expect(current.totalPence).toBe((original!.total_gross_pence as number) + offered.pricePence);
  });

  // HAO-965, the captain's choice on its review: options added after booking are marked Added with
  // their date on the handyman's sheet, and he is sent the change message.
  it('marks an option added after booking on his sheet, dates it, and tells him once', async () => {
    const fixture = await quoted();
    const day = pickADayOf(await page(fixture.token));
    const started = await post(path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(started.status).toBe(200);
    await pay(QuoteCheckoutStarted.parse(await started.json()).payUrl);
    const sheet = () =>
      withBusiness(t.db, business, async (scope) =>
        jobSheet(scope, (await loadPrincipal(scope, fixture.handyman))!, fixture.jobId, NOW),
      );
    const before = (await sheet())!.agreed!;
    expect(before.lines.filter((line) => line.changed)).toEqual([]);

    const addedAt = new Date(NOW.getTime() + 3_600_000);
    try {
      clock = addedAt;
      for (let press = 0; press < 2; press++)
        await post(path('extras', fixture.token), { options: ['key_collection'] });
    } finally {
      clock = NOW;
    }

    const after = (await sheet())!.agreed!;
    expect(after.agreedOn).toBe(addedAt.toISOString());
    expect(after.versionNo).toBe(before.versionNo);
    expect(after.removed).toEqual([]);
    expect(after.lines.map((line) => [line.lineKey, line.changed])).toEqual([
      ...before.lines.map((line) => [line.lineKey, undefined]),
      ['service_option:key_collection', { on: addedAt.toISOString(), added: true }],
    ]);
    expect(
      await withBusiness(t.db, business, async (scope) =>
        (await agreedDates(scope, [fixture.jobId])).get(fixture.jobId),
      ),
    ).toBe(addedAt.toISOString());
    expect(
      await t.admin(
        `select payload->>'contractorPartyId' as to from queue.jobs where type = 'handyman.notify'
         and payload->>'jobId' = $1 and payload->>'kind' = 'work_changed'`,
        [fixture.jobId],
      ),
    ).toEqual([{ to: fixture.handyman }]);
  });

  it('leaves the options chosen behind when a lapsed quote is issued again, and offers them afresh', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    const day = pickADayOf(view);
    const started = await post(path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      options: ['alarm_check'],
    });
    expect(started.status).toBe(200);
    await post(path('cancel', fixture.token));
    const before = await currentOf(fixture);
    expect(before.lines).toHaveLength(4);
    try {
      // Past the price lock: 72 hours on a job of £250 or more, as this one is at the default card.
      clock = new Date(NOW.getTime() + 73 * 3_600_000);
      expect((await page(fixture.token)).state).toBe('expired');
      expect((await post(path('refresh', fixture.token))).status).toBe(200);
      const after = await currentOf(fixture);
      expect(after.id).not.toBe(before.id);
      expect(after.lines.map((line) => line.lineKey)).toEqual(before.lines.slice(0, 3).map((l) => l.lineKey));
      expect(after.lines.reduce((sum, line) => sum + line.linePence, 0)).toBe(after.totalPence);
      const basis = (after.pricing as { factorBasis: PriceFactorBasis }).factorBasis;
      expect(replayPriceFactors(basis).totalPence).toBe(after.totalPence);
      expect((await page(fixture.token)).serviceOptions?.map((o) => o.option)).toContain('alarm_check');
    } finally {
      clock = NOW;
    }
  });
});
