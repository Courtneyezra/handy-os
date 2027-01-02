import {
  DEFAULT_COMMERCIAL_POLICY,
  NO_FACTOR_INPUTS,
  NO_PRICE_FACTORS,
  priceFactorBasis,
  totalAfterPriceStep,
} from '@handy-os/domain';
/**
 * The customer's choice on the quote page (PRD requirements 20 to 22): the lines kept, the date
 * tier, the place held while they pay, and "message us" through the gate. Driven through the real
 * quote routes over WP5's records: a quote drafted as the quote agent drafts it, with its explanation
 * and tiers, and an engine draft, which offers no tiers.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  EARLY_START_REQUEST,
  systemActor,
  QUOTE_PAGE_ROUTES,
  QuoteChoicePrice,
  QuoteCheckoutStarted,
  QuoteMessageUsSent,
  QuotePageView,
} from '@handy-os/contracts';
import { withBusiness, writeSetting } from '@handy-os/db';
import { setTestQuotePricing } from '@handy-os/quoting/testing';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider, paymentTermsOf } from '@handy-os/money';
import {
  DEFAULT_FLEX_CONFIG,
  flexConfigForPricing,
  flexOptionsFor,
  setQuotingSetting,
  loadFlexConfig,
  decideQuoteLines,
  approveOrEditQuote,
  draftAgentQuote,
  loadQuoteForJob,
  flexibleSaleAllowed,
  letUsPickDecision,
  keptLinesPriced,
  letUsPickCost,
  serviceOptionVatRateBps,
  loadQuoteVersion,
  renewQuoteFlexDays,
  payOf,
  dateRouteChosenOf,
  workPayOfVersion,
  dateRoutePayPence,
  setLoneVisitSetting,
  payAtRateCard,
  payRateCardOf,
  DEFAULT_COST_ASSUMPTIONS,
  setCostAssumptions,
  customerContribution,
  QuoteEconomicsError,
  shownPrice,
  steppedCharge,
  chargeQuoteChoice,
  loadEconomicsContext,
  contributionBasis,
  economicsLinesAtTotal,
} from '@handy-os/quoting';
import { loadJobBooking } from '@handy-os/scheduling';
import { proposeExtraWork, recordEarlyStartRequest, reportProgress } from '@handy-os/orchestration';
import { customerSaidYes } from '@handy-os/orchestration/testing';
import { jobPay } from './job-money';
import {
  chargeFor,
  chargeOptions,
  optionEconomicsLines,
  checkoutPriceOf,
  stepWhole,
  tiersOnPage,
  totalsOf,
} from './quote-choice';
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

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'wp7_choice_test_only_secret';

let t: TestDatabase;
let business: SeededBusiness;
const providers = createFakeProviders();
const payments = createFakePaymentProvider({ now: () => NOW });
const deps = {
  payments,
  documents: createFakeDocumentStore(),
  notices: { providers, now: () => NOW },
  paymentWebhookSecretFor: () => SECRET,
  publicBaseUrl: API,
  webBaseUrl: 'https://app.handy.example.invalid',
  now: () => NOW,
};
let routes: (request: Request) => Promise<Response>;

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  routes = createQuotePageRoutes({ db: t.db, ...deps });
  await useEachTaskMinimum(t.db, business);
}, 120_000);
afterAll(() => t.close());

/**
 * A fresh handyman with a clear diary, and an approved three-line quote of his with its link: drafted
 * as the quote agent drafts it, with its explanation and tiers, or by the engine, with neither.
 */
async function quoted(drafter: 'agent' | 'engine' = 'agent'): Promise<QuoteFixture> {
  const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  return seedQuoteFixture(t.db, business, {
    handyman,
    threeLines: true,
    ...(drafter === 'agent'
      ? {
          choice: {
            explanation: 'A dripping tap, three shelves and a sticking door, all in one visit.',
            now: NOW,
          },
        }
      : {}),
  });
}

/** The diary days the route suggests for Flex and Relax, best first, as suggest_slots gives them. */
const suggest = (fixture: QuoteFixture, days: string[]) =>
  offerFlexDays(
    t.db,
    business,
    fixture,
    {
      flex: days.map((date) => ({ date, routeReason: 'Already nearby that morning' })),
      relax: days.map((date) => ({ date, routeReason: 'On his round that day' })),
    },
    NOW,
  );

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (to: typeof routes, address: string, body?: unknown) =>
  to(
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
  const response = await post(routes, path('price', token), body);
  expect(response.status).toBe(200);
  return QuoteChoicePrice.parse(await response.json());
}
/**
 * The diary's days past Priority's reach: from NOW, a Tuesday, Wednesday and Thursday are Priority's
 * (the next working day, within 48 hours), so Pick a Day and Flex begin on the Friday.
 */
const PRIORITY_ENDS = '2026-10-08';
const past = <T extends { day: string }>(dates: readonly T[]) =>
  dates.filter((date) => date.day > PRIORITY_ENDS);
const keyOf = (view: QuotePageView, label: RegExp) =>
  view.quote!.lines.find((l) => label.test(l.description))!.key;
const bookingOf = (jobId: string) => withBusiness(t.db, business, (scope) => loadJobBooking(scope, jobId));
async function pay(payUrl: string) {
  const reference = payUrl.split('/').at(-1)!;
  payments.settlePayment(reference, NOW);
  const delivery = payments.webhookFor(reference, SECRET, NOW);
  const response = await routes(
    new Request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
  expect(response.status).toBe(200);
}

describe('the quote page with line answers and date tiers', () => {
  it('keeps handyman review notes out of every customer quote field after approval', async () => {
    const reviewNote = 'The desk read possibly excluded work; the assigned handyman must decide';
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, { handyman, reviewNote });
    const draft = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, fixture.versionId));
    expect(draft!.lines[0]!.checkThis).toBe(true);
    expect(draft!.lines[0]!.checkReason).toContain(reviewNote);
    const view = await page(fixture.token);
    expect(view.quote!.lines).toHaveLength(2);
    expect(JSON.stringify(view.quote!.lines)).not.toMatch(
      /possibly excluded|handyman must decide|desk read|reviewNote/i,
    );
  });

  it('leads with the explanation, offers each line to decline, and prices the four tiers', async () => {
    const fixture = await quoted();
    const first = await page(fixture.token);
    await suggest(fixture, [past(first.dates)[2]!.day, past(first.dates)[0]!.day, '2026-12-25']);
    const view = await page(fixture.token);
    const quote = view.quote!;
    expect(quote.explanation).toBe('A dripping tap, three shelves and a sticking door, all in one visit.');
    expect(quote.answerable).toBe(true);
    expect(quote.lines.map((line) => [line.key, line.answer])).toEqual([
      ['line_1', null],
      ['line_2', null],
      ['line_3', null],
    ]);
    expect(quote.dateTiers.map((tier) => tier.tier)).toEqual(['priority', 'pick_a_day', 'flex', 'relax']);
    const [priority, pickADay, flex, relax] = quote.dateTiers;
    expect(pickADay!.discountLabel).toBe('');
    // His diary is clear, and the tier-capacity hook is off by default: the published Flex 10% and Relax 15%.
    expect(flex!.discountLabel).toBe('−10% on labour');
    expect(relax!.discountLabel).toBe('−15% on labour');
    // Pick a Day is the quote's own price; Flex and Relax are 10% and 15% off the labour, to the pound.
    const version = await withBusiness(
      t.db,
      business,
      async (scope) => (await loadQuoteForJob(scope, fixture.jobId))!.current!,
    );
    // The prices below are before the £50 step, which takes a total from a step to £4 over it down to £1 under.
    const base = quote.totalPence + (quote.stepPence ?? 0);
    const labour = base - version.materialsPence;
    expect(pickADay).toMatchObject({ totalPence: quote.totalPence, discountPence: 0, popular: false });
    const flexPence = Math.round((base - Math.round(labour * 0.1)) / 100) * 100;
    expect(flex!.totalPence).toBe(totalAfterPriceStep(flexPence));
    expect(flex!.discountPence).toBe(base - flexPence);
    expect(flex!.popular).toBe(true);
    expect(relax!.totalPence).toBe(
      totalAfterPriceStep(Math.round((base - Math.round(labour * 0.15)) / 100) * 100),
    );
    expect(flex!.depositPence).toBeLessThan(pickADay!.depositPence);
    // Priority: 30% of the labour, at least £35 and at most £100, on the next working day or within 48 hours.
    const premium = Math.min(10_000, Math.max(3_500, Math.round((labour * 0.3) / 100) * 100));
    expect(priority).toMatchObject({
      label: 'Priority',
      chooser: 'exact_date',
      discountPence: 0,
      premiumPence: premium,
      premiumLabel: '+30% on labour',
      totalPence: totalAfterPriceStep(base + premium),
    });
    expect(priority!.days.map((day) => day.day)).toEqual(['2026-10-07', '2026-10-08']);
    // Pick a Day offers every diary day within its 14 past Priority's; Flex only the route's days the diary has, in the route's order.
    expect(pickADay!.days[0]!.day).toBe('2026-10-09');
    expect(pickADay!.days.every((day) => day.day <= '2026-10-20')).toBe(true);
    expect(flex!.days.map((day) => [day.day, day.reason])).toEqual([
      [past(first.dates)[2]!.day, 'Already nearby that morning'],
      [past(first.dates)[0]!.day, 'Already nearby that morning'],
    ]);
  });

  it('keeps legacy whole-price Flex discounts for materials-heavy quotes and partial acceptance', async () => {
    const fixture = await quoted();
    await withBusiness(t.db, business, async (scope) => {
      const current = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
      const stored = current.flexOptions as { baseTotalPence: number; tiers: Array<Record<string, unknown>> };
      const version = {
        ...current,
        flexOptions: {
          baseTotalPence: 106_000,
          tiers: stored.tiers.map(({ discountBasis: _basis, discountLabel: _label, ...option }) => ({
            ...option,
            // A legacy Flex at 10% of the whole price.
            discountBps: option.tier === 'flex' ? 1_000 : option.discountBps,
            totalPence: option.tier === 'flex' ? 95_400 : 106_000,
            discountPence: option.tier === 'flex' ? 10_600 : 0,
          })),
        },
        lines: current.lines.slice(0, 2).map((line) => ({
          ...line,
          labourPence: 3_000,
          materialsPence: 50_000,
          adjustmentPence: 0,
        })),
      };
      const tiers = await recordedQuoteChoices.tiersOf(scope, version);
      expect(tiers.find((tier) => tier.tier === 'flex')!.discountLabel).toBe('−10%');
      const all = await recordedQuoteChoices.charge(scope, version, {
        accepted: version.lines.map((line) => line.lineKey),
        tier: 'flex',
      });
      expect(all.discountPence).toBe(10_600);
      expect(all.lines.map((line) => line.grossPence)).toEqual([2_700, 45_000, 2_700, 45_000]);
      const partial = await recordedQuoteChoices.charge(scope, version, {
        accepted: [version.lines[0]!.lineKey],
        tier: 'flex',
      });
      expect(partial.discountPence).toBe(5_300);
      expect(partial.lines.map((line) => line.grossPence)).toEqual([2_700, 45_000]);
    });
  });

  it('prices the lines kept at a tier, and refuses a tier not on offer or a choice that keeps nothing', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    const door = keyOf(view, /back door/);
    const doorPence = view.quote!.lines.find((l) => l.key === door)!.pricePence;
    const kept = await price(fixture.token, { declined: [door] });
    const whole = view.quote!.totalPence + (view.quote!.stepPence ?? 0);
    expect(kept).toMatchObject({ totalPence: totalAfterPriceStep(whole - doorPence), discountPence: 0 });
    expect(kept.deposit.duePence + kept.deposit.balancePence).toBe(kept.totalPence);
    const flex = await price(fixture.token, { declined: [door], tier: 'flex' });
    expect(flex.discountPence).toBeGreaterThan(0);
    expect(flex.totalPence + (flex.stepPence ?? 0)).toBe(
      kept.totalPence + (kept.stepPence ?? 0) - flex.discountPence,
    );

    const unknown = await post(routes, path('price', fixture.token), { tier: 'tomorrow' });
    expect(unknown.status).toBe(422);
    const nothing = await post(routes, path('price', fixture.token), {
      declined: view.quote!.lines.map((line) => line.key),
    });
    expect([nothing.status, await nothing.json()]).toEqual([409, { error: 'lines_fixed' }]);
  });

  it('sizes preview dates, checkout holds and retry dates for the kept work', async () => {
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, { handyman, threeLines: true });
    await draftAgentQuote(
      t.db,
      business,
      {
        jobId: fixture.jobId,
        pricedForPartyId: handyman,
        lines: ['tap', 'shelves'].map((name, i) => ({
          lineKey: `work_${i}`,
          description: name,
          category: 'shelving',
          minutes: 180,
          materials: [],
          confidence: 0.9,
          assumptions: [],
        })),
        openQuestions: [],
        explanation: 'Two shelving jobs',
        flexDays: {},
        attemptKey: fixture.jobId,
      },
      NOW,
    );
    const full = await page(fixture.token);
    expect(past(full.dates)[0]!.slots).toEqual(['full_day']);
    const declined = [full.quote!.lines[1]!.key];
    const preview = await price(fixture.token, { declined });
    expect(past(preview.dates!)[0]!.slots).toEqual(['am', 'pm']);
    expect(preview.dateTiers![0]!.days[0]!.slots).toEqual(['am', 'pm']);
    const day = past(preview.dates!)[0]!;
    const response = await post(routes, path('checkout', fixture.token), {
      day: day.day,
      slot: 'am',
      declined,
      paymentOption: 'deposit_then_balance',
    });
    expect(response.status).toBe(200);
    const held = await bookingOf(fixture.jobId);
    expect(held).toMatchObject({ status: 'held', slot: 'am' });
    expect(held!.minutes).toBeGreaterThanOrEqual(180);
    expect(held!.minutes).toBeLessThanOrEqual(240);
    await post(routes, path('cancel', fixture.token));
    const retry = await page(fixture.token);
    expect(past(retry.dates)[0]!.slots).toEqual(['am', 'pm']);
    expect(retry.quote!.dateTiers[0]!.days[0]!.slots).toEqual(['am', 'pm']);
  });

  it.each([false, true])(
    'answers a revision’s new line after cancelling checkout (declined: %s)',
    async (declineNew) => {
      const fixture = await quoted();
      const first = await page(fixture.token);
      const door = keyOf(first, /back door/);
      const started = await post(routes, path('checkout', fixture.token), {
        day: past(first.dates)[0]!.day,
        slot: past(first.dates)[0]!.slots[0],
        declined: [door],
        paymentOption: 'deposit_then_balance',
      });
      expect(started.status).toBe(200);
      expect((await post(routes, path('cancel', fixture.token))).status).toBe(200);
      await approveOrEditQuote(
        t.db,
        business,
        {
          versionId: fixture.versionId,
          byPartyId: business.parties.operator,
          edit: {
            lines: [{ lineKey: 'patch', add: { title: 'Paint a patch', category: 'painting', minutes: 20 } }],
          },
        },
        NOW,
      );
      const revised = await page(fixture.token);
      expect(revised.quote!.answerable).toBe(true);
      expect(revised.quote!.lines.map((line) => line.answer)).toEqual([
        'accepted',
        'accepted',
        'declined',
        null,
      ]);
      const changedAnswer = await post(routes, path('price', fixture.token), { declined: [] });
      expect(changedAnswer.status).toBe(409);
      const declined = declineNew ? [door, 'patch'] : [door];
      const expected = await price(fixture.token, { declined });
      const day = past(expected.dates!)[0]!;
      const checkout = await post(routes, path('checkout', fixture.token), {
        day: day.day,
        slot: day.slots[0],
        declined,
        paymentOption: 'deposit_then_balance',
      });
      expect(checkout.status).toBe(200);
      expect(QuoteCheckoutStarted.parse(await checkout.json()).amountPence).toBe(expected.deposit.duePence);
      const holding = await page(fixture.token);
      expect(holding.quote!.answerable).toBe(false);
      expect(holding.quote!.lines.map((line) => line.answer)).toEqual([
        'accepted',
        'accepted',
        'declined',
        declineNew ? 'declined' : 'accepted',
      ]);
    },
  );

  it('holds a day for the lines kept, charges their deposit, and records the answers once', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    const door = keyOf(view, /back door/);
    const expected = await price(fixture.token, { declined: [door] });
    const day = past(view.dates)[0]!;
    const response = await post(routes, path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      declined: [door],
    });
    expect(response.status).toBe(200);
    const started = QuoteCheckoutStarted.parse(await response.json());
    expect(started.amountPence).toBe(expected.deposit.duePence);
    // The day is held, not booked, while they pay: the soft hold.
    expect(await bookingOf(fixture.jobId)).toMatchObject({ status: 'held', firstDay: day.day });

    const holding = await page(fixture.token);
    expect(holding.quote!.answerable).toBe(false);
    expect(holding.quote!.lines.map((line) => line.answer)).toEqual(['accepted', 'accepted', 'declined']);
    expect(holding.quote!.totalPence).toBe(expected.totalPence);

    // Cancelled, the answers stand: choosing again with the door back in is refused.
    await post(routes, path('cancel', fixture.token));
    const again = await post(routes, path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect([again.status, await again.json()]).toEqual([409, { error: 'lines_fixed' }]);

    // The deposit confirms the hold: the job is booked, and the page's price is what they kept.
    const retry = await post(routes, path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      declined: [door],
    });
    expect(retry.status).toBe(200);
    await pay(QuoteCheckoutStarted.parse(await retry.json()).payUrl);
    expect(await bookingOf(fixture.jobId)).toMatchObject({ status: 'confirmed', firstDay: day.day });
    const booked = await page(fixture.token);
    expect(booked.state).toBe('accepted');
    expect(booked.quote!.totalPence).toBe(expected.totalPence);
    expect(booked.booking!.paidPence).toBe(expected.deposit.duePence);
  });

  it('prices the jobs kept as their own quote: the time block goes when they fall under four hours, and the charge and invoice follow', async () => {
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, {
      handyman,
      threeLines: true,
      tapMinutes: 150,
      choice: { explanation: 'A long tap job, three shelves and a sticking door.', now: NOW },
    });
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, fixture.versionId),
    ))!;
    const timeBlock = (
      version.pricing as { factors: { name: string; inputs: { percent?: number } }[] }
    ).factors.find((f) => f.name === 'time_block')!.inputs.percent;
    expect(timeBlock).toBe(5);
    const view = await page(fixture.token);
    const shelves = keyOf(view, /shelves/i);
    const listed = view
      .quote!.lines.filter((line) => line.key !== shelves)
      .reduce((sum, line) => sum + line.pricePence, 0);
    // Nothing crossed: the price is the quote's own.
    expect((await price(fixture.token, {})).totalPence).toBe(view.quote!.totalPence);
    // Crossed under four hours on site: the 5% is no longer taken off.
    const expected = await price(fixture.token, { declined: [shelves] });
    expect(expected.totalPence).toBeGreaterThan(listed);

    const day = past(expected.dates!)[0]!;
    const response = await post(routes, path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      declined: [shelves],
    });
    expect(response.status).toBe(200);
    const started = QuoteCheckoutStarted.parse(await response.json());
    expect(started.amountPence).toBe(expected.deposit.duePence);
    await pay(started.payUrl);

    const [checkout] = await t.admin<{ lines: { grossPence: number }[] }>(
      'select lines from checkouts where business_id = $1 and job_id = $2 order by created_at desc limit 1',
      [business.businessId, fixture.jobId],
    );
    const [invoice] = await t.admin<{ lines: { grossPence: number }[] }>(
      'select lines from invoices where business_id = $1 and job_id = $2',
      [business.businessId, fixture.jobId],
    );
    const gross = (lines: { grossPence: number }[]) => lines.reduce((sum, line) => sum + line.grossPence, 0);
    expect(gross(checkout!.lines)).toBe(expected.totalPence);
    expect(gross(invoice!.lines)).toBe(expected.totalPence);
    // The page, once booked, shows the lines kept at the price charged.
    const booked = await page(fixture.token);
    expect(booked.quote!.totalPence).toBe(expected.totalPence);
    expect(
      booked
        .quote!.lines.filter((line) => line.answer === 'accepted')
        .reduce((sum, line) => sum + line.pricePence, 0),
    ).toBe(expected.totalPence);
  });

  it.each(['deposit_then_balance', 'pay_in_full'] as const)(
    'keeps answered work and its Flex charge with %s when extra work is accepted',
    async (paymentOption) => {
      const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
      const fixture = await seedQuoteFixture(t.db, business, {
        handyman,
        threeLines: true,
        choice: { explanation: 'Three small jobs', now: NOW },
      });
      const first = await page(fixture.token);
      await suggest(fixture, [past(first.dates)[0]!.day]);
      const declined = [keyOf(first, /back door/)];
      const expected = await price(fixture.token, { declined, tier: 'flex' });
      const started = await post(routes, path('checkout', fixture.token), {
        tier: 'flex',
        days: [past(first.dates)[0]!.day],
        declined,
        paymentOption,
      });
      expect(started.status).toBe(200);
      await pay(QuoteCheckoutStarted.parse(await started.json()).payUrl);
      const [originalInvoice] = await t.admin(
        'select lines, total_gross_pence from invoices where job_id = $1',
        [fixture.jobId],
      );
      const agreedTotal = originalInvoice!.total_gross_pence as number;
      if (paymentOption === 'deposit_then_balance') expect(agreedTotal).toBe(expected.totalPence);
      else expect(agreedTotal).toBeLessThan(expected.totalPence);
      const original = await withBusiness(
        t.db,
        business,
        async (scope) => (await loadQuoteForJob(scope, fixture.jobId))!.current!,
      );
      const notices = { providers, now: () => NOW };
      await customerSaidYes(t.db, business, fixture.jobId, new Date('2026-10-06T10:00:00Z'));
      for (const step of ['on_my_way', 'arrived'] as const)
        await reportProgress(t.db, business, { jobId: fixture.jobId, byPartyId: handyman, step }, notices);
      const proposed = await proposeExtraWork(
        t.db,
        business,
        {
          jobId: fixture.jobId,
          byPartyId: handyman,
          line: { title: 'Paint the patch', category: 'painting', minutes: 20 },
        },
        { ...notices, quoteLinkUrl: () => 'https://app.handy.example.invalid/quote' },
      );
      expect(proposed.status).toBe('proposed');
      const offered = (await page(fixture.token)).extraWork!;
      expect(offered.lines.slice(0, 3).map((line) => line.answer)).toEqual([
        'accepted',
        'accepted',
        'declined',
      ]);
      expect(offered.totalPence).toBe(agreedTotal + offered.pricePence);
      const response = await post(routes, path('acceptExtraWork', fixture.token), {
        extraWorkId: proposed.extraWorkId,
      });
      expect(response.status).toBe(200);
      const current = await withBusiness(
        t.db,
        business,
        async (scope) => (await loadQuoteForJob(scope, fixture.jobId))!.current!,
      );
      expect(current.lines.map((line) => line.status)).toEqual([
        'accepted',
        'accepted',
        'declined',
        'accepted',
      ]);
      expect(current.totalPence).toBe(agreedTotal + offered.pricePence);
      const [invoice] = await t.admin('select lines, total_gross_pence from invoices where job_id = $1', [
        fixture.jobId,
      ]);
      expect(invoice!.total_gross_pence).toBe(current.totalPence);
      expect(invoice!.lines).toEqual(expect.arrayContaining(originalInvoice!.lines as unknown[]));
      expect(
        (invoice!.lines as Array<{ category: string }>).some((line) => line.category === 'door_fitting'),
      ).toBe(false);
      const tasks = await t.admin('select title from tasks where job_id = $1', [fixture.jobId]);
      expect(tasks.map((task) => task.title).sort()).toEqual(
        ['Fix the dripping kitchen tap', 'Put up three shelves', 'Paint the patch'].sort(),
      );
      const share = (original.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent;
      // An agent draft pays him at his own card on the time kept, the extra work's included (C5a).
      const card = payRateCardOf(current.pricing)!;
      const kept = current.lines.filter((line) => line.status !== 'declined');
      expect(payOf(current, share)).toBe(payAtRateCard(kept, card));
      expect(payOf(current, share)).toBeGreaterThan(payOf(original, share));
      const paid = await withBusiness(t.db, business, (scope) => jobPay(scope, handyman, fixture.jobId));
      expect(paid!.approvedPayPence).toBe(payOf(current, share));
    },
  );

  it('holds the route’s first of the days offered for Flex, and refuses days that are not its own', async () => {
    const fixture = await quoted();
    const first = await page(fixture.token);
    // Within Flex's seven days, past Priority's reach: Friday, Monday and Tuesday.
    await suggest(fixture, [past(first.dates)[2]!.day, past(first.dates)[1]!.day, past(first.dates)[0]!.day]);
    const flexDays = (await page(fixture.token)).quote!.dateTiers.find((tier) => tier.tier === 'flex')!.days;

    const tooMany = await post(routes, path('checkout', fixture.token), {
      tier: 'flex',
      days: flexDays.map((day) => day.day).concat(past(first.dates)[5]!.day),
      paymentOption: 'deposit_then_balance',
    });
    expect([tooMany.status, await tooMany.json()]).toEqual([409, { error: 'tier_unavailable' }]);
    // Tomorrow is Priority's: not a day Flex offers.
    const notOffered = await post(routes, path('checkout', fixture.token), {
      tier: 'flex',
      days: [first.dates[0]!.day],
      paymentOption: 'deposit_then_balance',
    });
    expect([notOffered.status, await notOffered.json()]).toEqual([409, { error: 'tier_unavailable' }]);

    // She offers the soonest and the third: the route ranks the third first, so it is held.
    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'flex',
      days: [past(first.dates)[0]!.day, past(first.dates)[2]!.day],
      paymentOption: 'deposit_then_balance',
    });
    expect(response.status).toBe(200);
    const flex = (await page(fixture.token)).quote!;
    expect(await bookingOf(fixture.jobId)).toMatchObject({
      status: 'held',
      firstDay: past(first.dates)[2]!.day,
    });
    expect(QuoteCheckoutStarted.parse(await response.json()).amountPence).toBeLessThan(
      first.quote!.deposit.duePence,
    );
    // The page's price while she pays is the Flex price of the whole quote.
    expect(flex.totalPence).toBe(first.quote!.dateTiers.find((tier) => tier.tier === 'flex')!.totalPence);
  });

  it('leaves the day to the business for Relax: the route’s best day in the window is held', async () => {
    const fixture = await quoted();
    const first = await page(fixture.token);
    await suggest(fixture, [past(first.dates)[4]!.day]);
    const withDay = await post(routes, path('checkout', fixture.token), {
      tier: 'relax',
      day: past(first.dates)[0]!.day,
      slot: 'am',
      paymentOption: 'deposit_then_balance',
    });
    expect([withDay.status, await withDay.json()]).toEqual([409, { error: 'tier_unavailable' }]);
    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'relax',
      paymentOption: 'deposit_then_balance',
    });
    expect(response.status).toBe(200);
    expect(await bookingOf(fixture.jobId)).toMatchObject({
      status: 'held',
      firstDay: past(first.dates)[4]!.day,
    });
  });
});

it('projects busy-week adjustments for the exact kept scope in price answers', async () => {
  const fixture = await quoted();
  await withBusiness(t.db, business, async (scope) => {
    const version = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
    const line = version.lines[0]!;
    await setTestQuotePricing(
      scope,
      version.id,
      {
        ...(version.pricing as Record<string, unknown>),
        factors: [{ name: 'commercial_demand', label: 'Busy week', perLinePence: [1000, 1000, 0] }],
      },
      {
        id: line.id,
        labourPence: line.labourPence,
        materialsPence: line.materialsPence,
        adjustmentPence: line.adjustmentPence,
      },
    );
  });
  const view = await page(fixture.token);
  const lines = view.quote!.lines;
  const adjustment = (pence: number) => [{ label: 'Busy week', pence, reason: 'Busy week' }];
  expect((await price(fixture.token, {})).adjustments).toEqual(adjustment(2000));
  expect((await price(fixture.token, { declined: [lines[1]!.key] })).adjustments).toEqual(adjustment(1000));
  expect((await price(fixture.token, { declined: [lines[0]!.key, lines[1]!.key] })).adjustments).toEqual([]);
});

describe("Pick a Day's route bands", () => {
  it('records and pays no route band when emergency checkout charges none', async () => {
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, {
      handyman,
      choice: { explanation: 'Emergency attendance', now: NOW },
    });
    await t.admin(
      `DO $$ BEGIN
        SET LOCAL session_replication_role = replica;
        UPDATE quote_versions SET pricing = pricing || '{"emergencyRate":{"version":1,"hourlyPence":9000,"minimumChargePence":9000}}'::jsonb
        WHERE id = '${fixture.versionId}'::uuid;
      END $$`,
    );
    const day = past((await page(fixture.token)).dates)[0]!;
    await offerFlexDays(
      t.db,
      business,
      fixture,
      {
        pick_a_day: [{ date: day.day, routeReason: 'A free day', jobsThatDay: 0, addedDriveMinutes: 14 }],
      },
      NOW,
    );
    const view = await page(fixture.token);
    expect(view.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!.days[0]!.band!.pence).toBe(2000);
    const charged = await price(fixture.token, { tier: 'pick_a_day', day: day.day });
    expect(charged.routeBandPence ?? 0).toBe(0);
    expect(view.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!.days[0]!.totalPence).toBe(
      charged.totalPence,
    );
    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'pick_a_day',
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(response.status).toBe(200);
    const started = QuoteCheckoutStarted.parse(await response.json());
    expect(started.amountPence).toBe(charged.deposit.duePence);
    await pay(started.payUrl);
    const version = await withBusiness(
      t.db,
      business,
      async (scope) => (await loadQuoteForJob(scope, fixture.jobId))!.current!,
    );
    expect(dateRouteChosenOf(version.pricing)).toBeNull();
    const share = (version.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent;
    const expectedPay = payAtRateCard(
      version.lines.filter((line) => line.status !== 'declined'),
      payRateCardOf(version.pricing)!,
    );
    expect(payOf(version, share)).toBe(expectedPay);
    const paid = await withBusiness(t.db, business, (scope) => jobPay(scope, handyman, fixture.jobId));
    expect(paid!.approvedPayPence).toBe(expectedPay);
    const [invoice] = await t.admin('select total_gross_pence from invoices where job_id = $1', [
      fixture.jobId,
    ]);
    expect(invoice!.total_gross_pence).toBe(charged.totalPence);
  });

  it('offers only the days stored with a band, shows each band before the tap, charges the day picked, and pays him the band', async () => {
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, {
      handyman,
      threeLines: true,
      choice: { explanation: 'Three small jobs', now: NOW },
    });
    const first = await page(fixture.token);
    const [near, opens, unpriced] = past(first.dates);
    // The route measured two days: one he already works close by, one the job would open for him.
    await offerFlexDays(
      t.db,
      business,
      fixture,
      {
        pick_a_day: [
          { date: near!.day, routeReason: 'Already nearby', jobsThatDay: 2, addedDriveMinutes: 4 },
          { date: opens!.day, routeReason: 'A free day', jobsThatDay: 0, addedDriveMinutes: 14 },
        ],
      },
      NOW,
    );
    const view = await page(fixture.token);
    const pick = view.quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!;
    expect(pick.days.map((d) => [d.day, d.band])).toEqual([
      [near!.day, { kind: 'nearby', pence: 0, label: 'We’re nearby' }],
      [opens!.day, { kind: 'new_day', pence: 2000, label: '+£20' }],
    ]);
    for (const day of pick.days) {
      const exact = await price(fixture.token, { tier: 'pick_a_day', day: day.day });
      expect(day.totalPence).toBe(exact.totalPence);
    }
    // Pick a Day is at full price; the day picked adds its band, the same for anyone.
    expect(pick.totalPence).toBe(view.quote!.totalPence);
    const nearby = await price(fixture.token, { tier: 'pick_a_day', day: near!.day });
    expect(nearby.totalPence).toBe(pick.totalPence);
    expect(nearby.routeBandPence).toBeUndefined();
    const opening = await price(fixture.token, { tier: 'pick_a_day', day: opens!.day });
    expect(opening).toMatchObject({
      totalPence: totalAfterPriceStep(pick.totalPence + (pick.stepPence ?? 0) + 2000),
      routeBandPence: 2000,
    });
    expect(opening.deposit.duePence).toBeGreaterThan(nearby.deposit.duePence);

    // A diary day the version holds no band for is not on offer.
    const refused = await post(routes, path('checkout', fixture.token), {
      tier: 'pick_a_day',
      day: unpriced!.day,
      slot: unpriced!.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'slot_unavailable' }]);

    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'pick_a_day',
      day: opens!.day,
      slot: opens!.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(response.status).toBe(200);
    const started = QuoteCheckoutStarted.parse(await response.json());
    expect(started.amountPence).toBe(opening.deposit.duePence);
    await pay(started.payUrl);
    expect(await bookingOf(fixture.jobId)).toMatchObject({ status: 'confirmed', firstDay: opens!.day });
    const [invoice] = await t.admin('select total_gross_pence from invoices where job_id = $1', [
      fixture.jobId,
    ]);
    expect(invoice!.total_gross_pence).toBe(opening.totalPence);

    // He keeps the band: his pay is his card on the time kept, and the £20 net of its VAT.
    const version = await withBusiness(
      t.db,
      business,
      async (scope) => (await loadQuoteForJob(scope, fixture.jobId))!.current!,
    );
    const share = (version.pricing as { handymanLabourSharePercent: number }).handymanLabourSharePercent;
    const card = payRateCardOf(version.pricing)!;
    const kept = version.lines.filter((line) => line.status !== 'declined');
    expect(version.pricing).toMatchObject({ dateRouteChosen: { day: opens!.day, bandPence: 2000 } });
    const band =
      2000 - (version.pricing as { dateRouteChosen: { vatPence: number } }).dateRouteChosen.vatPence;
    expect(payOf(version, share)).toBe(payAtRateCard(kept, card) + band);
    const paid = await withBusiness(t.db, business, (scope) => jobPay(scope, handyman, fixture.jobId));
    expect(paid!.approvedPayPence).toBe(payOf(version, share));
  });

  /**
   * Books one Pick a Day date through the page, checkout and the payment webhook with the lone-visit charge on at
   * `floorPence`, offering `days` (after offering the first once with the charge off, when `lockedFirst`), and
   * picks day `pick`. Returns what the page showed and, once paid, the version, his pay page and the invoice.
   */
  async function bookedWithLoneCharge(opts: {
    floorPence: number;
    days: { jobsThatDay: number; addedDriveMinutes: number }[];
    lockedFirst?: boolean;
    /** A new customer who takes the welcome gift with the visit. */
    gift?: boolean;
    /** Publish a £0 band for a day he has no work on, so a lone date adds nothing to show. */
    freeNewDay?: boolean;
    /** Three lines, the default; false drafts the two-line quote. */
    threeLines?: boolean;
    pick: number;
  }) {
    const flexBefore = await withBusiness(t.db, business, (scope) => loadFlexConfig(scope));
    await withBusiness(t.db, business, async (scope) => {
      await writeSetting(scope, { key: 'allocation.strategy', value: 'full_days', by: systemActor('test') });
      await setLoneVisitSetting(
        scope,
        'routing.lone_visit_floor_pence',
        opts.floorPence,
        systemActor('test'),
      );
    });
    if (opts.freeNewDay)
      await withBusiness(t.db, business, (scope) =>
        setQuotingSetting(
          scope,
          'quoting.flex_tiers',
          {
            ...flexBefore,
            tiers: flexBefore.tiers.map((rule) =>
              rule.tier === 'pick_a_day'
                ? { ...rule, routeBands: { ...rule.routeBands, newDayPence: 0 } }
                : rule,
            ),
          } as typeof flexBefore,
          systemActor('test'),
        ),
      );
    try {
      const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
      const customer = opts.gift ? await seedFixtureCustomer(t.db, business) : undefined;
      const fixture = await seedQuoteFixture(t.db, business, {
        handyman,
        threeLines: opts.threeLines ?? true,
        ...(customer ? { customer } : {}),
        choice: { explanation: 'Three small jobs', now: NOW },
      });
      const view = await page(fixture.token);
      const giftId = opts.gift ? view.welcomeGift!.options[0]!.id : undefined;
      const open = past(view.dates);
      const offered = (count: number) =>
        open.slice(1, 1 + count).map((date, index) => ({
          date: date.day,
          routeReason: 'Offered',
          ...opts.days[index]!,
        }));
      const switchCharge = (on: boolean) =>
        withBusiness(t.db, business, (scope) =>
          setLoneVisitSetting(scope, 'routing.lone_visit_charge', on, systemActor('test')),
        );
      await switchCharge(false);
      if (opts.lockedFirst) await offerFlexDays(t.db, business, fixture, { pick_a_day: offered(1) }, NOW);
      await switchCharge(true);
      if (opts.lockedFirst) {
        const current = (await withBusiness(t.db, business, (scope) =>
          loadQuoteVersion(scope, fixture.versionId),
        ))!;
        const renewed = await renewQuoteFlexDays(
          t.db,
          business,
          {
            versionId: current.id,
            pricedFor: current.pricedFor!,
            minutes: current.lines.reduce((sum, line) => sum + line.minutes + line.allowanceMinutes, 0),
            days: { pick_a_day: offered(opts.days.length) },
          },
          NOW,
        );
        expect(renewed).toBe(true);
      } else await offerFlexDays(t.db, business, fixture, { pick_a_day: offered(opts.days.length) }, NOW);
      const day = open[1 + opts.pick]!;
      if (giftId) {
        const giftPart = giftId ? { gift: giftId } : {};
        const body = (which: typeof day) => ({
          tier: 'pick_a_day',
          day: which.day,
          slot: which.slots[0],
          paymentOption: 'deposit_then_balance',
          ...giftPart,
        });
        const other = opts.days.length > 1 ? open[1 + (opts.pick === 0 ? 1 : 0)] : undefined;
        const priceBody = (which: typeof day) => ({ tier: 'pick_a_day', day: which.day, ...giftPart });
        const priced = await post(routes, path('price', fixture.token), priceBody(day));
        const checkout = await post(routes, path('checkout', fixture.token), body(day));
        const otherPriced = other && (await post(routes, path('price', fixture.token), priceBody(other)));
        const sibling = other && (await post(routes, path('checkout', fixture.token), body(other)));
        if (sibling) {
          expect(sibling.status).toBe(200);
          await pay(QuoteCheckoutStarted.parse(await sibling.json()).payUrl);
        }
        const giftsBooked = sibling
          ? (
              await t.admin<{ sku: string }>(
                "select welcome_gift ->> 'skuId' as sku from checkouts where job_id = $1 and status = 'paid' and paid_at is not null and welcome_gift is not null",
                [fixture.jobId],
              )
            ).map((row) => row.sku)
          : [];
        return {
          priced: [priced.status, await priced.json()],
          checkout: [checkout.status, await checkout.json()],
          calendar: otherPriced
            ? QuoteChoicePrice.parse(await otherPriced.json()).dateTiers!.find(
                (tier) => tier.tier === 'pick_a_day',
              )!.days
            : [],
          lone: day.day,
          other: other?.day,
          giftId,
          giftsBooked,
        };
      }
      const shown = await price(fixture.token, { tier: 'pick_a_day', day: day.day });
      const response = await post(routes, path('checkout', fixture.token), {
        tier: 'pick_a_day',
        day: day.day,
        slot: day.slots[0],
        paymentOption: 'deposit_then_balance',
      });
      expect(response.status).toBe(200);
      await pay(QuoteCheckoutStarted.parse(await response.json()).payUrl);
      const version = await withBusiness(
        t.db,
        business,
        async (scope) => (await loadQuoteForJob(scope, fixture.jobId))!.current!,
      );
      const pays = await withBusiness(t.db, business, (scope) => jobPay(scope, handyman, fixture.jobId));
      const [invoice] = await t.admin<{ total_gross_pence: number }>(
        'select total_gross_pence from invoices where job_id = $1',
        [fixture.jobId],
      );
      return { shown, version, pays: pays!, invoiceGross: invoice!.total_gross_pence };
    } finally {
      await withBusiness(t.db, business, async (scope) => {
        await setLoneVisitSetting(scope, 'routing.lone_visit_charge', false, systemActor('test'));
        await writeSetting(scope, { key: 'allocation.strategy', value: 'as_built', by: systemActor('test') });
        await setQuotingSetting(scope, 'quoting.flex_tiers', flexBefore, systemActor('test'));
      });
    }
  }

  // Intent: HAO-1908 Part pick-a-day-charge (acceptance 1 and 5 at the quote page and checkout): the customer
  // books the lifted day through checkout and pays what the page showed, the accepted-choice check passes against the
  // neutral price, the settled choice records the lift, and his live agreed pay is the floor.
  it('books a lone day with its lift through checkout, and pays him the floor', async () => {
    const { shown, version, pays, invoiceGross } = (await bookedWithLoneCharge({
      floorPence: 7_500,
      threeLines: false,
      days: [{ jobsThatDay: 0, addedDriveMinutes: 14 }],
      pick: 0,
    })) as Extract<Awaited<ReturnType<typeof bookedWithLoneCharge>>, { shown: unknown }>;
    expect(invoiceGross).toBe(shown.totalPence);
    // £33 of labour plus the £50.40 band, £8.40 of it VAT, is £75: the £20 day band lifted by £30.40.
    expect(shown.dateTiers!.find((tier) => tier.tier === 'pick_a_day')!.routeBandPence).toBe(5040);
    const chosen = dateRouteChosenOf(version.pricing)!;
    expect(chosen).toMatchObject({ band: 'new_day', bandPence: 5040, vatPence: 840, lonePence: 3040 });
    const work = workPayOfVersion(version)!;
    expect(work.labourPence).toBe(3300);
    expect(work.labourPence + dateRoutePayPence(version.pricing) + work.giftPence).toBe(7_500);
    expect(pays.agreedPayPence).toBe(7_500);
    const [recorded] = await t.admin<{ lone: number }>(
      "select (payload ->> 'lonePence')::int as lone from events where type = 'quote.date_route_chosen' and subject_id = $1 and (payload ->> 'lonePence') is not null",
      [version.id],
    );
    expect(recorded!.lone).toBe(3040);
  });

  // Intent: the captain's choice on HAO-1911, "No gift on lone dates": a lone Pick a Day date is neither offered nor
  // accepted with a welcome gift, at the price answer and at checkout, while a date that carries work still is.
  it.each([
    ['lifted', 15_000, false],
    ['unlifted', 1_000, false],
    ['£0-band', 1_000, true],
  ])(
    'refuses the welcome gift on a %s lone date at price and checkout, and takes it on a worked date',
    async (_kind, floorPence, freeNewDay) => {
      const out = (await bookedWithLoneCharge({
        floorPence,
        days: [
          { jobsThatDay: 0, addedDriveMinutes: 14 },
          { jobsThatDay: 1, addedDriveMinutes: 10 },
        ],
        gift: true,
        freeNewDay,
        pick: 0,
      })) as Exclude<Awaited<ReturnType<typeof bookedWithLoneCharge>>, { shown: unknown }>;
      expect(out.priced).toEqual([409, { error: 'gift_unavailable' }]);
      expect(out.checkout).toEqual([409, { error: 'gift_unavailable' }]);
      expect(out.calendar.map((d) => d.day)).toEqual([out.other]);
      // The worked sibling takes the gift through to a paid checkout that carries it.
      expect(out.giftsBooked).toEqual([out.giftId]);
    },
  );

  // Intent: the engineering call on HAO-1911, "remove the contractor's internal work-pay figure from the public quote
  // price response, with a test that reads the raw JSON": neither the page nor the price answer carries his pay or the
  // floor a lifted day was set from.
  it('keeps the handyman’s work pay and the floor out of the page and price answers, read as raw JSON', async () => {
    await withBusiness(t.db, business, async (scope) => {
      await writeSetting(scope, { key: 'allocation.strategy', value: 'full_days', by: systemActor('test') });
      await setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', 15_000, systemActor('test'));
      await setLoneVisitSetting(scope, 'routing.lone_visit_charge', true, systemActor('test'));
    });
    try {
      const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
      const fixture = await seedQuoteFixture(t.db, business, {
        handyman,
        threeLines: true,
        choice: { explanation: 'Three small jobs', now: NOW },
      });
      const day = past((await page(fixture.token)).dates)[1]!;
      await offerFlexDays(
        t.db,
        business,
        fixture,
        { pick_a_day: [{ date: day.day, routeReason: 'Free', jobsThatDay: 0, addedDriveMinutes: 14 }] },
        NOW,
      );
      const stored = await withBusiness(t.db, business, (scope) =>
        loadQuoteVersion(scope, fixture.versionId),
      );
      const storedBand = (
        stored!.flexOptions as { tiers: { days: { band?: Record<string, unknown> }[] }[] }
      ).tiers
        .flatMap((tier) => tier.days)
        .find((d) => d.band)!.band!;
      expect(storedBand.lonePence, 'the stored band does carry the lift').toBeGreaterThan(0);
      const viewText = await (await routes(new Request(`${API}${path('view', fixture.token)}`))).text();
      const priceText = await (
        await post(routes, path('price', fixture.token), { tier: 'pick_a_day', day: day.day })
      ).text();
      const picksText = await (await routes(new Request(`${API}${path('picks', fixture.token)}`))).text();
      for (const secret of ['lonePence', 'loneDate', 'loneVisit', 'payPence', 'floorPence', '"band"'])
        expect(picksText, `picks ${secret}`).not.toContain(secret);
      for (const text of [viewText, priceText]) {
        for (const secret of ['lonePence', 'loneDate', 'loneVisit', 'payPence', 'floorPence'])
          expect(text, secret).not.toContain(secret);
        expect(text).toContain('"band":{"kind":"new_day","pence":');
      }
    } finally {
      await withBusiness(t.db, business, async (scope) => {
        await setLoneVisitSetting(scope, 'routing.lone_visit_charge', false, systemActor('test'));
        await writeSetting(scope, { key: 'allocation.strategy', value: 'as_built', by: systemActor('test') });
      });
    }
  });

  // Intent: acceptance 4, the worked control: a day he already works is charged today's £10 band, no lift, and
  // his live pay is his time plus that band net of its VAT.
  it('charges a worked day its plain band, with no lift, through to his live pay', async () => {
    const { version, pays } = (await bookedWithLoneCharge({
      floorPence: 15_000,
      days: [{ jobsThatDay: 1, addedDriveMinutes: 14 }],
      pick: 0,
    })) as Extract<Awaited<ReturnType<typeof bookedWithLoneCharge>>, { shown: unknown }>;
    const chosen = dateRouteChosenOf(version.pricing)!;
    expect(chosen).toMatchObject({ band: 'worked', bandPence: 1000 });
    expect(chosen.lonePence).toBeUndefined();
    const work = workPayOfVersion(version)!;
    expect(pays.agreedPayPence).toBe(work.labourPence + work.giftPence + 1000 - chosen.vatPence);
    expect(pays.agreedPayPence).toBeLessThan(15_000);
  });

  // Intent: acceptance 4, the price-locked control: a date the customer was shown before the charge went on keeps
  // the price it was shown, so no lift reaches checkout or his pay.
  it('keeps the price of a date shown before the charge went on, through to his live pay', async () => {
    const { version, pays } = (await bookedWithLoneCharge({
      floorPence: 15_000,
      days: [
        { jobsThatDay: 0, addedDriveMinutes: 14 },
        { jobsThatDay: 0, addedDriveMinutes: 14 },
      ],
      lockedFirst: true,
      pick: 0,
    })) as Extract<Awaited<ReturnType<typeof bookedWithLoneCharge>>, { shown: unknown }>;
    const chosen = dateRouteChosenOf(version.pricing)!;
    expect(chosen).toMatchObject({ band: 'new_day', bandPence: 2000 });
    expect(chosen.lonePence).toBeUndefined();
    const work = workPayOfVersion(version)!;
    expect(pays.agreedPayPence).toBe(work.labourPence + work.giftPence + 2000 - chosen.vatPence);
  });
  // Intent: HAO-1908 Part 4 (the captain's answer price_in, and his calls on HAO-2181): with the lone-visit charge on,
  // Let us pick is offered and sold only where its price covers Handy's possible top-up; off, it is main's.
  describe('Let us pick with the lone-visit charge on (HAO-1908 Part 4)', () => {
    const TEST = systemActor('test');
    const setCharge = (on: boolean, floorPence = 7_500) =>
      withBusiness(t.db, business, async (scope) => {
        await writeSetting(scope, {
          key: 'allocation.strategy',
          value: on ? 'full_days' : 'as_built',
          by: TEST,
        });
        await setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', floorPence, TEST);
        await setLoneVisitSetting(scope, 'routing.lone_visit_charge', on, TEST);
      });
    afterEach(() => setCharge(false));
    /** The default one-hour general-fixing job (the fixture's tap alone) at Handy's own price: nobody holds it, and its £33 pay is under the £75 floor. */
    async function job(tapOnly = true) {
      const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
      const fixture = await seedQuoteFixture(t.db, business, {
        handyman,
        lead: false,
        choice: { explanation: 'The dripping tap.', ...(tapOnly ? { tapOnly } : {}), now: NOW },
      });
      await suggest(fixture, ['2026-10-09', '2026-10-12']);
      const version = (await withBusiness(t.db, business, (scope) =>
        loadQuoteVersion(scope, fixture.versionId),
      ))!;
      return { fixture, version, keys: version.lines.map((line) => line.lineKey) };
    }
    const tiers = async (token: string) => (await page(token)).quote!.dateTiers!.map((tier) => tier.tier);

    it('offers no Let us pick on the default one-hour job at £75, on the page and the desk', async () => {
      await setCharge(true);
      const { fixture, version, keys } = await job();
      const shown = await tiers(fixture.token);
      expect(shown).not.toContain('relax');
      // Priority is a tier of its own: whatever the charge-off page offers of it stays (this fixture's diary has no
      // day in its reach, so it is the same set with and without the charge).
      await setCharge(false);
      const main = await tiers(fixture.token);
      await setCharge(true);
      expect(shown).toEqual(main.filter((tier) => tier !== 'relax'));
      expect(shown).toContain('pick_a_day');
      // The desk words the offer from the same gate.
      expect(await withBusiness(t.db, business, (scope) => flexibleSaleAllowed(scope, version, keys))).toBe(
        false,
      );
      await setCharge(false);
      expect(await tiers(fixture.token)).toContain('relax');
      expect(await withBusiness(t.db, business, (scope) => flexibleSaleAllowed(scope, version, keys))).toBe(
        true,
      );
    });

    // Intent: the captain's call on HAO-2181: the £50 price step is main's for every caller; the top-up only decides
    // whether the offer stands, on that same price.
    it('offers Let us pick at the price the charge-off page shows, and costs no top-up on a named job', async () => {
      const relax = async (token: string) =>
        (await page(token)).quote!.dateTiers!.find((tier) => tier.tier === 'relax')?.totalPence;
      const { fixture, version, keys } = await job();
      await setCharge(false);
      const main = await relax(fixture.token);
      expect(main).toBeGreaterThan(0);
      await setCharge(true, 0);
      expect(await relax(fixture.token)).toBe(main);
      // A named job's Let us pick is the handyman's own: no top-up is costed, and it is offered as on main.
      const named = await quoted();
      const namedVersion = (await withBusiness(t.db, business, (scope) =>
        loadQuoteVersion(scope, named.versionId),
      ))!;
      await setCharge(true);
      await withBusiness(t.db, business, async (scope) => {
        const cost = await letUsPickCost(
          scope,
          namedVersion,
          keptLinesPriced(
            namedVersion,
            namedVersion.lines.map((line) => line.lineKey),
          ),
        );
        expect(cost).toBeUndefined();
        expect(
          await flexibleSaleAllowed(
            scope,
            namedVersion,
            namedVersion.lines.map((line) => line.lineKey),
          ),
        ).toBe(true);
        expect(await flexibleSaleAllowed(scope, version, keys)).toBe(false);
      });
    });

    // Intent: the captain's call on HAO-2181: a job whose work pay already reaches the floor costs no top-up and stays
    // offered, and one that falls short of it carries a positive top-up at the same price the charge-off page shows.
    it('costs a top-up of zero where the pay equals the floor, and a positive one, at the charge-off price, where it does not', async () => {
      const relax = async (token: string) =>
        (await page(token)).quote!.dateTiers!.find((tier) => tier.tier === 'relax')?.totalPence;
      const costOf = (version: Awaited<ReturnType<typeof job>>['version'], keys: string[]) =>
        withBusiness(t.db, business, (scope) =>
          letUsPickCost(scope, version, keptLinesPriced(version, keys), null),
        );
      // Floor equal to the £10 of pay the one-hour job earns: nothing to top up, and the offer stands.
      const small = await job();
      await setCharge(true, 1_000);
      expect((await costOf(small.version, small.keys))?.topUpPence).toBe(0);
      expect(
        await withBusiness(t.db, business, (s) => flexibleSaleAllowed(s, small.version, small.keys)),
      ).toBe(true);
      // Under a £25 floor: £15 of top-up, offered, and the price is the charge-off page's.
      await setCharge(false);
      const main = await relax(small.fixture.token);
      await setCharge(true, 2_500);
      expect((await costOf(small.version, small.keys))?.topUpPence).toBeGreaterThan(0);
      expect(
        await withBusiness(t.db, business, (s) => flexibleSaleAllowed(s, small.version, small.keys)),
      ).toBe(true);
      expect(await relax(small.fixture.token)).toBe(main);
    });

    // Intent: HAO-1908 Part 4: a Let us pick is sold only where both payment options pass. A price that passes under
    // one option only is withdrawn at the offer.
    it('refuses a Let us pick that passes under one payment option only, at the offer', async () => {
      await setCharge(true, 2_500);
      const { version, keys } = await job();
      const fixedFee = (providerFixedPence: number) =>
        withBusiness(t.db, business, (scope) =>
          setCostAssumptions(
            scope,
            { ...DEFAULT_COST_ASSUMPTIONS, version: 3 + providerFixedPence, providerFixedPence },
            TEST,
          ),
        );
      try {
        const passes = (paymentOption: 'deposit_then_balance' | 'pay_in_full') =>
          withBusiness(t.db, business, async (scope) => {
            const charged = await chargeQuoteChoice(scope, version, { accepted: keys, tier: 'relax' });
            try {
              await customerContribution(scope, version, keys, charged.lines, {
                paymentOption,
                letUsPick: charged.letUsPick,
                routeBandPence: charged.routeBandPence,
              });
              return true;
            } catch (error) {
              if (error instanceof QuoteEconomicsError) return false;
              throw error;
            }
          });
        let split: { deposit: boolean; fee: number } | null = null;
        for (let fee = 0; fee <= 3_000 && !split; fee += 25) {
          await fixedFee(fee);
          const [deposit, full] = [await passes('deposit_then_balance'), await passes('pay_in_full')];
          if (deposit !== full) split = { deposit, fee };
        }
        expect(split, 'a fee at which exactly one payment option passes').not.toBeNull();
        expect(await withBusiness(t.db, business, (scope) => flexibleSaleAllowed(scope, version, keys))).toBe(
          false,
        );
      } finally {
        await withBusiness(t.db, business, (scope) =>
          setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, TEST),
        );
      }
    });

    // Intent: the captain's call on HAO-2181: the tier display costs the gift in both of its checks, so the page offers
    // Let us pick exactly where the gift-inclusive judgement allows it.
    it('shows Let us pick where the judgement with the gift and the options chosen allows it', async () => {
      const gift = { minutes: 60, listPricePence: 3_000, vatPence: 500, handymanPayBps: 10_000 };
      const { fixture, version, keys } = await job();
      const view = await page(fixture.token);
      const shown: boolean[] = [];
      const judged: boolean[] = [];
      for (let floor = 2_500; floor <= 20_000; floor += 500) {
        await setCharge(true, floor);
        await withBusiness(t.db, business, async (scope) => {
          const tiersOf = await tiersOnPage(
            scope,
            recordedQuoteChoices,
            version,
            keys,
            past(view.dates),
            '2026-10-07',
            paymentTermsOf(30, 3),
            null,
            ['alarm_check'],
            false,
            { gift },
          );
          shown.push(tiersOf.some((tier) => tier.tier === 'relax'));
          const charged = await chargeQuoteChoice(scope, version, { accepted: keys, tier: 'relax' });
          const added = await chargeOptions(scope, version, keys, charged.lines, ['alarm_check']);
          const sold = await stepWhole(scope, version, keys, charged, added);
          const cost = await letUsPickCost(scope, version, charged.letUsPick!.workLines, gift, added.priced);
          let ok = true;
          for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
            try {
              await customerContribution(scope, version, keys, sold.lines, {
                paymentOption,
                letUsPick: cost,
                routeBandPence: charged.routeBandPence,
                gift,
              });
            } catch (error) {
              if (!(error instanceof QuoteEconomicsError)) throw error;
              ok = false;
            }
          judged.push(ok);
        });
      }
      expect(shown).toEqual(judged);
      expect(new Set(judged).size, 'the scan crosses the floor where the offer is withdrawn').toBe(2);
    });

    // Intent: the captain's call on HAO-2181: the instant page and /picks judge the gift and options the customer has
    // chosen, so their offer (`flexibleSaleAllowed`) and the tier display agree at every floor.
    it('judges the offer on the chosen gift and options as the tier display does', async () => {
      const gift = { minutes: 60, listPricePence: 3_000, vatPence: 500, handymanPayBps: 10_000 };
      const { fixture, version, keys } = await job();
      const view = await page(fixture.token);
      const shown: boolean[] = [];
      const offered: boolean[] = [];
      const bare: boolean[] = [];
      for (let floor = 2_500; floor <= 20_000; floor += 500) {
        await setCharge(true, floor);
        await withBusiness(t.db, business, async (scope) => {
          const tiersOf = await tiersOnPage(
            scope,
            recordedQuoteChoices,
            version,
            keys,
            past(view.dates),
            '2026-10-07',
            paymentTermsOf(30, 3),
            null,
            ['alarm_check'],
            false,
            { gift },
          );
          shown.push(tiersOf.some((tier) => tier.tier === 'relax'));
          const charged = await chargeQuoteChoice(scope, version, { accepted: keys, tier: 'relax' });
          const added = await chargeOptions(scope, version, keys, charged.lines, ['alarm_check']);
          offered.push(await flexibleSaleAllowed(scope, version, keys, { gift, options: added.priced }));
          bare.push(await flexibleSaleAllowed(scope, version, keys));
        });
      }
      expect(offered).toEqual(shown);
      expect(offered, 'the gift and option move where the offer is withdrawn').not.toEqual(bare);
    });

    // Intent: HAO-2227 engineering call — the tier steps a Let us pick with the gift, as the gate does: at the floors where
    // the gift decides whether the £50 step is taken, the tier shows the stepped-with-gift price, not the bare step's.
    it('steps the Let us pick tier with the chosen gift, as the offer gate does', async () => {
      const { fixture, version: stored, keys } = await job();
      const view = await page(fixture.token);
      const shown: number[] = [];
      const withGift: number[] = [];
      const withoutGift: number[] = [];
      const sum = (lines: readonly { grossPence: number }[]) =>
        lines.reduce((total, line) => total + line.grossPence, 0);
      // The work's price is raised so the £50 step can land on it, and the floor is scanned finely where the margin is thin.
      await setCharge(true, 2_500);
      for (let minutes = 100; minutes <= 1_500; minutes += 10)
        for (const rise of [250, 350, 450]) {
          const gift = { minutes, listPricePence: 24_000, vatPence: 4_000, handymanPayBps: 10_000 };
          const version = {
            ...stored,
            lines: stored.lines.map((line, i) =>
              i === 0
                ? { ...line, labourPence: line.labourPence + rise, linePence: line.linePence + rise }
                : line,
            ),
          };
          await withBusiness(t.db, business, async (scope) => {
            const tiersOf = await tiersOnPage(
              scope,
              recordedQuoteChoices,
              version,
              keys,
              past(view.dates),
              '2026-10-07',
              paymentTermsOf(30, 3),
              null,
              [],
              false,
              { gift },
            );
            const relax = tiersOf.find((tier) => tier.tier === 'relax');
            if (!relax) return;
            const charged = await chargeQuoteChoice(scope, version, {
              accepted: keys,
              tier: 'relax',
              gift,
            });
            const added = await chargeOptions(scope, version, keys, charged.lines, []);
            shown.push(relax.totalPence);
            withGift.push(sum((await stepWhole(scope, version, keys, charged, added, { gift })).lines));
            withoutGift.push(sum((await stepWhole(scope, version, keys, charged, added)).lines));
          });
        }
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).toEqual(withGift);
      expect(withGift, 'the gift moves where the step is taken').not.toEqual(withoutGift);
    }, 120_000);

    // Intent: the captain's "with the charge off, exactly main's result": the server's one decision, asked with a gift and
    // options chosen, is main's gate on the bare lines and carries no cost, at every floor.
    it('decides as main does with the charge off, whatever gift and options are chosen', async () => {
      const gift = { minutes: 60, listPricePence: 3_000, vatPence: 500, handymanPayBps: 10_000 };
      const { version, keys } = await job();
      const mainsGate = (scope: Parameters<Parameters<typeof withBusiness>[2]>[0]) =>
        chargeQuoteChoice(scope, version, { accepted: keys, tier: 'relax' }).then(
          async ({ lines, discountPence }) => {
            if (!discountPence) return false;
            try {
              for (const paymentOption of ['deposit_then_balance', 'pay_in_full'] as const)
                await customerContribution(scope, version, keys, lines, { paymentOption });
              return true;
            } catch (error) {
              if (error instanceof QuoteEconomicsError) return false;
              throw error;
            }
          },
        );
      const decided: unknown[] = [];
      const main: boolean[] = [];
      for (const floor of [2_500, 7_500, 15_000]) {
        await setCharge(false, floor);
        await withBusiness(t.db, business, async (scope) => {
          const charged = await chargeQuoteChoice(scope, version, { accepted: keys, tier: 'relax' });
          const added = await chargeOptions(scope, version, keys, charged.lines, ['alarm_check']);
          decided.push(await letUsPickDecision(scope, version, keys, { gift, options: added.priced }));
          main.push(await mainsGate(scope));
        });
      }
      expect(decided).toEqual(main.map((offered) => ({ offered })));
      expect(main).toContain(true);
    });

    // Intent: HAO-2227 — a chosen option is costed from its own figures: nothing of the first job line's sku, tier, unit
    // count, receipts or adjustment rides into it.
    it('builds the chosen option’s cost line from the option, not from another job line', async () => {
      await setCharge(true);
      const { version, keys } = await job();
      const template = {
        ...version.lines[0]!,
        skuId: '00000000-0000-4000-8000-000000000001',
        fixedTier: 'premium',
        selectedTier: 'premium',
        unitCount: 4,
        materialsPence: 900,
        adjustmentPence: 300,
        eitherOr: 'pair',
        aiLabourPence: 999,
      };
      await withBusiness(t.db, business, async (scope) => {
        const charged = await chargeQuoteChoice(scope, version, { accepted: keys, tier: 'relax' });
        const added = await chargeOptions(scope, version, keys, charged.lines, ['alarm_check']);
        const [option] = added.priced;
        const cost = await letUsPickCost(scope, version, [template], null, added.priced);
        const line = cost!.workLines.find((l) => l.lineKey === option!.lineKey)!;
        expect(line).toMatchObject({
          category: 'other',
          skuId: null,
          fixedTier: null,
          selectedTier: null,
          unitCount: null,
          materialsPence: 0,
          adjustmentPence: 0,
          eitherOr: null,
          aiLabourPence: null,
          labourPence: option!.pricePence,
          minutes: option!.minutes,
        });
      });
    });

    it('costs a chosen option once, whether or not the extra lines are passed again', async () => {
      await setCharge(true);
      const { version, keys } = await job();
      await withBusiness(t.db, business, async (scope) => {
        const charged = await chargeQuoteChoice(scope, version, { accepted: keys, tier: 'relax' });
        const added = await chargeOptions(scope, version, keys, charged.lines, ['alarm_check']);
        const whole = await stepWhole(scope, version, keys, charged, added);
        const cost = await letUsPickCost(scope, version, charged.letUsPick!.workLines, null, added.priced);
        const payOf = async (extraLines: ReturnType<typeof optionEconomicsLines>) => {
          try {
            return (
              await customerContribution(scope, version, keys, whole.lines, {
                paymentOption: 'deposit_then_balance',
                letUsPick: cost,
                routeBandPence: charged.routeBandPence,
                extraLines,
              })
            ).basis.agreedContractorPayPence;
          } catch (error) {
            if (error instanceof QuoteEconomicsError) return error.basis!.agreedContractorPayPence;
            throw error;
          }
        };
        const once = await payOf([]);
        expect(await payOf(optionEconomicsLines(added.priced, 2_000))).toBe(once);
        // Labour for the work and the option, plus the top-up to the floor, is the whole floor.
        expect(once).toBe(7_500);
      });
    });

    // Intent: the captain's call on HAO-2181: the option line is stored as the writer stores it, with no allowance time
    // and the highest VAT rate among the kept work (`serviceOptionVatRateBps`), whichever line comes first.
    it('stores the option line as the writer does: no allowance time, the highest kept VAT rate', async () => {
      await setCharge(true);
      const { version } = await job();
      const [first] = version.lines;
      const padded = {
        ...version,
        lines: [
          { ...first!, allowanceMinutes: 45, vatRateBps: 500 },
          { ...first!, lineKey: 'line_vat', allowanceMinutes: 45, vatRateBps: 2_000 },
        ],
      };
      const keys = padded.lines.map((line) => line.lineKey);
      await withBusiness(t.db, business, async (scope) => {
        const charged = await chargeQuoteChoice(scope, padded, { accepted: keys, tier: 'relax' });
        const added = await chargeOptions(scope, padded, keys, charged.lines, ['alarm_check']);
        const cost = await letUsPickCost(scope, padded, keptLinesPriced(padded, keys), null, added.priced);
        const optionLine = cost!.workLines.find((line) => line.lineKey === added.priced[0]!.lineKey)!;
        expect(optionLine.allowanceMinutes).toBe(0);
        expect(optionLine.vatRateBps).toBe(serviceOptionVatRateBps(padded.lines));
        expect(optionLine.vatRateBps).toBe(2_000);
      });
    });
  });

  describe('a lifted lone date judged on live costs (HAO-2056 Part 2)', () => {
    const TEST = systemActor('test');
    const costs = (providerFixedPence: number) =>
      withBusiness(t.db, business, (scope) =>
        setCostAssumptions(
          scope,
          providerFixedPence
            ? { ...DEFAULT_COST_ASSUMPTIONS, version: 3, providerFixedPence }
            : DEFAULT_COST_ASSUMPTIONS,
          TEST,
        ),
      );
    beforeEach(async () => {
      await withBusiness(t.db, business, async (scope) => {
        await writeSetting(scope, { key: 'allocation.strategy', value: 'full_days', by: TEST });
        await setLoneVisitSetting(scope, 'routing.lone_visit_floor_pence', 7_500, TEST);
        await setLoneVisitSetting(scope, 'routing.lone_visit_charge', true, TEST);
      });
    });
    afterEach(async () => {
      await costs(0);
      await withBusiness(t.db, business, async (scope) => {
        await setLoneVisitSetting(scope, 'routing.lone_visit_charge', false, TEST);
        await writeSetting(scope, { key: 'allocation.strategy', value: 'as_built', by: TEST });
      });
    });

    /** An approved two-line quote offering one lone date (lifted to the floor) and one worked date. */
    async function offered(only: 'both' | 'lone' | 'two_lone' = 'both') {
      const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
      const fixture = await seedQuoteFixture(t.db, business, {
        handyman,
        threeLines: false,
        choice: { explanation: 'Two small jobs', now: NOW },
      });
      const open = past((await page(fixture.token)).dates);
      await offerFlexDays(
        t.db,
        business,
        fixture,
        {
          pick_a_day: [
            { date: open[1]!.day, routeReason: 'Free', jobsThatDay: 0, addedDriveMinutes: 14 },
            ...(only === 'lone'
              ? []
              : [
                  {
                    date: open[2]!.day,
                    routeReason: only === 'two_lone' ? 'Also free' : 'Busy',
                    jobsThatDay: only === 'two_lone' ? 0 : 1,
                    addedDriveMinutes: only === 'two_lone' ? 14 : 10,
                  },
                ]),
          ],
        },
        NOW,
      );
      return { fixture, handyman, lone: open[1]!, worked: open[2]! };
    }
    const checkoutOf = (token: string, day: { day: string; slots: string[] }) =>
      post(routes, path('checkout', token), {
        tier: 'pick_a_day',
        day: day.day,
        slot: day.slots[0],
        paymentOption: 'deposit_then_balance',
      });
    const calendarOf = async (token: string, day: string) =>
      (await price(token, { tier: 'pick_a_day', day })).dateTiers!.find((tier) => tier.tier === 'pick_a_day')!
        .days;

    // Intent: HAO-2056 Part 2, acceptance 3: costs rise after a lifted date was shown on an approved version, so
    // it breaks the floor; the calendar leaves it off, and the exact price and a new checkout refuse it with the
    // same answer, while the worked date an approved version grandfathers stays.
    it('leaves a lifted date off the calendar, and refuses it at price and checkout alike, once costs break its floor', async () => {
      const { fixture, lone, worked } = await offered();
      expect((await calendarOf(fixture.token, worked.day)).map((d) => d.day)).toEqual([lone.day, worked.day]);
      await costs(500_000);
      expect((await calendarOf(fixture.token, worked.day)).map((d) => d.day)).toEqual([worked.day]);
      const priced = await post(routes, path('price', fixture.token), { tier: 'pick_a_day', day: lone.day });
      const checkout = await checkoutOf(fixture.token, lone);
      expect([priced.status, await priced.json()]).toEqual([200, { needsConfirmation: true }]);
      expect([checkout.status, await checkout.json()]).toEqual([200, { needsConfirmation: true }]);
      expect(await bookingOf(fixture.jobId)).toBeNull();
    });

    // Intent: HAO-2056 Part 2 cut, switch-off parity: with the lone charge off, a checkout in progress for an
    // ordinary date is kept through a cost rise and retried as the same payment, as on main.
    it('retries an ordinary held date as the same payment when costs rise with the switch off', async () => {
      await withBusiness(t.db, business, (scope) =>
        setLoneVisitSetting(scope, 'routing.lone_visit_charge', false, TEST),
      );
      const { fixture, lone } = await offered();
      const started = QuoteCheckoutStarted.parse(await (await checkoutOf(fixture.token, lone)).json());
      await costs(500_000);
      const again = await checkoutOf(fixture.token, lone);
      expect(QuoteCheckoutStarted.parse(await again.json()).payUrl).toBe(started.payUrl);
    });

    // Intent: HAO-2056 Part 2 cut: the one shared decision tests both payment options, so a lifted date that only
    // one option puts under the floor is off the calendar and refused at price and at checkout, whichever option
    // the customer submits.
    it('refuses a lifted date that fails under one payment option alone, at the calendar, price and checkout', async () => {
      const { fixture, lone, worked } = await offered();
      await costs(8_000);
      expect((await calendarOf(fixture.token, worked.day)).map((d) => d.day)).toEqual([worked.day]);
      const priced = await post(routes, path('price', fixture.token), { tier: 'pick_a_day', day: lone.day });
      expect(await priced.json()).toEqual({ needsConfirmation: true });
      for (const paymentOption of ['deposit_then_balance', 'pay_in_full'])
        expect(
          await (
            await post(routes, path('checkout', fixture.token), {
              tier: 'pick_a_day',
              day: lone.day,
              slot: lone.slots[0],
              paymentOption,
            })
          ).json(),
        ).toEqual({ needsConfirmation: true });
    });

    // Intent: HAO-2056 Part 2 cut, switch-off parity: a lift already priced on the version is allowed everywhere
    // once the switch is off, as on main, even when costs have risen under it.
    it('allows a stored lift at the calendar, price and checkout once the switch is off', async () => {
      const { fixture, lone, worked } = await offered();
      await costs(500_000);
      await withBusiness(t.db, business, (scope) =>
        setLoneVisitSetting(scope, 'routing.lone_visit_charge', false, TEST),
      );
      expect((await calendarOf(fixture.token, worked.day)).map((d) => d.day)).toEqual([lone.day, worked.day]);
      expect((await price(fixture.token, { tier: 'pick_a_day', day: lone.day })).totalPence).toBeGreaterThan(
        0,
      );
      expect(
        QuoteCheckoutStarted.safeParse(await (await checkoutOf(fixture.token, lone)).json()).success,
      ).toBe(true);
    });

    // Intent: HAO-2056 Part 2 cut, main's behaviour kept: a renewal that drops an ordinary date leaves it
    // unsold, as before; the lone rule adds no fallback for it.
    it('refuses a date a renewal dropped, ordinary as it was, as main does', async () => {
      const { fixture, lone, worked } = await offered();
      const current = (await withBusiness(t.db, business, (scope) =>
        loadQuoteVersion(scope, fixture.versionId),
      ))!;
      expect(
        await renewQuoteFlexDays(
          t.db,
          business,
          {
            versionId: current.id,
            pricedFor: current.pricedFor!,
            minutes: current.lines.reduce((sum, line) => sum + line.minutes + line.allowanceMinutes, 0),
            days: {
              pick_a_day: [{ date: lone.day, routeReason: 'Offered', jobsThatDay: 0, addedDriveMinutes: 14 }],
            },
          },
          NOW,
        ),
      ).toBe(true);
      const refused = await checkoutOf(fixture.token, worked);
      expect([refused.status, await refused.json()]).toEqual([409, { error: 'slot_unavailable' }]);
    });

    // Intent: HAO-2056 Part 2 cut, main's behaviour kept: a payment opened on an ordinary date whose date a renewal
    // then removes is answered as main answers it; no fallback revives the removed date for the held payment.
    it('answers a held ordinary date a renewal removed as main does, with no fallback', async () => {
      const { fixture, lone, worked } = await offered();
      QuoteCheckoutStarted.parse(await (await checkoutOf(fixture.token, worked)).json());
      const current = (await withBusiness(t.db, business, (scope) =>
        loadQuoteVersion(scope, fixture.versionId),
      ))!;
      expect(
        await renewQuoteFlexDays(
          t.db,
          business,
          {
            versionId: current.id,
            pricedFor: current.pricedFor!,
            minutes: current.lines.reduce((sum, line) => sum + line.minutes + line.allowanceMinutes, 0),
            days: {
              pick_a_day: [{ date: lone.day, routeReason: 'Offered', jobsThatDay: 0, addedDriveMinutes: 14 }],
            },
          },
          NOW,
        ),
      ).toBe(true);
      const retry = await checkoutOf(fixture.token, worked);
      expect([retry.status, await retry.json()]).toEqual([409, { error: 'slot_unavailable' }]);
    });

    // Intent: HAO-2056 Part 2 cut, main's behaviour kept: an ordinary date (no lift) is not judged by the lone
    // rule, so when costs rise it is priced and sold as before, grandfathered by the approved version.
    it('keeps an ordinary date priced and sold as main does when costs rise', async () => {
      const { fixture, worked } = await offered();
      await costs(500_000);
      // The approved version grandfathers it: still priced (not needsConfirmation) and sold, as on main.
      expect(
        (await price(fixture.token, { tier: 'pick_a_day', day: worked.day })).totalPence,
      ).toBeGreaterThan(0);
      const checkout = await checkoutOf(fixture.token, worked);
      expect(checkout.status).toBe(200);
      expect(QuoteCheckoutStarted.safeParse(await checkout.json()).success).toBe(true);
    });
  });
});

describe("Pick a Day's route bands and the fast-track fee", () => {
  it('reports the cheapest day’s fast-track fee and route charge, so the tier’s rows add up to its total', async () => {
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, {
      handyman,
      threeLines: true,
      choice: { explanation: 'Three small jobs', now: NOW },
    });
    const [first, second] = past((await page(fixture.token)).dates);
    // Every date carries a charge, the second dearer: the tier stands for the first.
    await offerFlexDays(
      t.db,
      business,
      fixture,
      {
        pick_a_day: [
          { date: first!.day, routeReason: 'A free day', jobsThatDay: 0, addedDriveMinutes: 14 },
          { date: second!.day, routeReason: 'A free day', jobsThatDay: 0, addedDriveMinutes: 40 },
        ],
      },
      NOW,
    );
    // Handy's fast-track fee is a tenth of the work charged, and the route charge is work: a fee
    // worked out without the day's charge is smaller than the one the cheapest day pays.
    const fastTrack: typeof recordedQuoteChoices = {
      ...recordedQuoteChoices,
      charge: async (scope, version, request) => {
        const charged = await recordedQuoteChoices.charge(scope, version, request);
        const top = charged.lines.reduce((a, b) => (b.vatRateBps > a.vatRateBps ? b : a));
        const grossPence = Math.round(charged.lines.reduce((sum, line) => sum + line.grossPence, 0) / 10);
        return {
          ...charged,
          lines: [
            ...charged.lines,
            {
              category: 'fast_track_fee',
              kind: 'fee',
              grossPence,
              vatRate: top.vatRate,
              vatRateBps: top.vatRateBps,
            },
          ],
          fastTrackPence: grossPence,
        } as typeof charged;
      },
    };
    const view = await page(fixture.token);
    const tiers = await withBusiness(t.db, business, async (scope) => {
      const version = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
      return tiersOnPage(
        scope,
        fastTrack,
        version,
        version.lines.map((line) => line.lineKey),
        past(view.dates),
        '2026-10-07',
        paymentTermsOf(30, 3),
      );
    });
    const pick = tiers.find((tier) => tier.tier === 'pick_a_day')!;
    const jobsPence = view.quote!.lines.reduce((sum, line) => sum + line.pricePence, 0);
    expect(pick.routeBandPence).toBe(2000);
    expect(pick.fastTrackPence).toBe(Math.round((jobsPence + 2000) / 10));
    expect(jobsPence - pick.discountPence + (pick.fastTrackPence ?? 0) + (pick.routeBandPence ?? 0)).toBe(
      pick.totalPence,
    );
  }, 120_000);
});

describe('Priority', () => {
  it('is offered only while the diary has a day in its reach, and that day is no other tier’s', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    const tiers = view.quote!.dateTiers;
    expect(tiers.find((tier) => tier.tier === 'priority')!.days.map((day) => day.day)).toEqual([
      '2026-10-07',
      '2026-10-08',
    ]);
    // Tomorrow is not Pick a Day's at the full price, with a tier named or without one.
    for (const body of [{ tier: 'pick_a_day' }, {}]) {
      const tomorrow = await post(routes, path('checkout', fixture.token), {
        ...body,
        day: '2026-10-07',
        slot: 'am',
        paymentOption: 'deposit_then_balance',
      });
      expect([tomorrow.status, await tomorrow.json()]).toEqual([409, { error: 'tier_unavailable' }]);
    }
    // With no room in its reach, the page leaves Priority off.
    await withBusiness(t.db, business, async (scope) => {
      const version = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
      const accepted = version.lines.map((line) => line.lineKey);
      const terms = paymentTermsOf(30, 3);
      const full = await tiersOnPage(
        scope,
        recordedQuoteChoices,
        version,
        accepted,
        past(view.dates),
        '2026-10-07',
        terms,
      );
      expect(full.map((tier) => tier.tier)).toEqual(['pick_a_day', 'flex', 'relax']);
      // A Friday's Priority reaches the handyman's Monday, his next working day.
      const friday = await tiersOnPage(
        scope,
        recordedQuoteChoices,
        version,
        accepted,
        view.dates,
        '2026-10-10',
        terms,
        '2026-10-12',
      );
      expect(friday.find((tier) => tier.tier === 'priority')!.days.map((day) => day.day)).toEqual([
        '2026-10-12',
      ]);
      expect(friday.find((tier) => tier.tier === 'pick_a_day')!.days[0]!.day).toBe('2026-10-13');
    });
  });

  // Intent: HAO-1285, checkout asks for no early-start tick; an older page's flag is kept as version 1.
  it('books Priority with no early-start flag and records no request', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    const priority = view.quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    const day = priority.days[0]!;
    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'priority',
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(response.status).toBe(200);
    const started = QuoteCheckoutStarted.parse(await response.json());
    expect(started.amountPence).toBe(priority.depositPence);
    const held = await bookingOf(fixture.jobId);
    expect(held).toMatchObject({ status: 'held', firstDay: day.day, earlyStartRequest: null });
    await pay(started.payUrl);
    expect((await page(fixture.token)).quote!.totalPence).toBe(priority.totalPence);
  });

  // Intent: HAO-1285, one writer keeps the customer's yes to an early start on the booking, as version 3.
  it('keeps the yes once, as version 3 with how it came, with no flag from the page', async () => {
    const fixture = await quoted();
    const priority = (await page(fixture.token)).quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    const day = priority.days[0]!;
    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'priority',
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    await pay(QuoteCheckoutStarted.parse(await response.json()).payUrl);
    const book = await bookingOf(fixture.jobId);
    const yes = new Date('2026-10-08T10:30:00Z');
    const SHOWN = {
      message: 'Yes, please start before the 14 days are up (the words the message showed).',
      door: 'Yes, start today (the words the handyman showed at the door).',
    };
    const say = (how: 'message' | 'door', at = yes) =>
      withBusiness(t.db, business, (scope) =>
        recordEarlyStartRequest(
          scope,
          { jobId: fixture.jobId, how, wording: SHOWN[how], by: systemActor('test') },
          at,
        ),
      );
    await expect(
      withBusiness(t.db, business, (scope) =>
        recordEarlyStartRequest(
          scope,
          { jobId: fixture.jobId, how: 'door', wording: '  ', by: systemActor('test') },
          yes,
        ),
      ),
    ).rejects.toThrow('words it was given in');
    expect(await say('message')).toEqual({ bookings: 1, claims: 0 });
    expect(await bookingOf(fixture.jobId)).toMatchObject({
      earlyStartRequest: {
        version: 3,
        wording: SHOWN.message,
        requestedAt: yes.toISOString(),
        how: 'message',
      },
    });
    // Said again at the door, it stays as first said and writes no second event.
    expect(await say('door', new Date('2026-10-09T08:00:00Z'))).toEqual({ bookings: 0, claims: 0 });
    // The whole first record is read back: neither the door's words nor its later time replaced them.
    expect((await bookingOf(fixture.jobId))!.earlyStartRequest).toEqual({
      version: 3,
      wording: SHOWN.message,
      requestedAt: yes.toISOString(),
      how: 'message',
    });
    expect(
      await t.admin(
        "select payload from events where type = 'booking.early_start_requested' and subject_id = $1",
        [book!.id],
      ),
    ).toEqual([{ payload: { requestVersion: 3, how: 'message' } }]);
  });

  // Intent: HAO-1285, an older page's version 1 yes is never rewritten by a later request.
  it('leaves an older page’s version 1 as first said', async () => {
    const fixture = await quoted();
    const priority = (await page(fixture.token)).quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    const day = priority.days[0]!;
    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'priority',
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      startWithinCancellationPeriod: true,
    });
    await pay(QuoteCheckoutStarted.parse(await response.json()).payUrl);
    const recorded = await withBusiness(t.db, business, (scope) =>
      recordEarlyStartRequest(
        scope,
        { jobId: fixture.jobId, how: 'message', wording: 'Yes, start early.', by: systemActor('test') },
        new Date('2026-10-08T10:30:00Z'),
      ),
    );
    expect(recorded).toEqual({ bookings: 0, claims: 0 });
    expect(await bookingOf(fixture.jobId)).toMatchObject({
      earlyStartRequest: { version: 1, how: 'older_page' },
    });
  });

  // Intent: HAO-1285, a retry of the same checkout from an older page keeps its tick as version 1.
  it('keeps an older page’s flag sent on a retry of the checkout already open', async () => {
    const fixture = await quoted();
    const priority = (await page(fixture.token)).quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    const day = priority.days[0]!;
    const body = {
      tier: 'priority',
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    };
    const first = QuoteCheckoutStarted.parse(
      await (await post(routes, path('checkout', fixture.token), body)).json(),
    );
    expect((await bookingOf(fixture.jobId))!.earlyStartRequest).toBeNull();
    const retry = QuoteCheckoutStarted.parse(
      await (
        await post(routes, path('checkout', fixture.token), { ...body, startWithinCancellationPeriod: true })
      ).json(),
    );
    expect(retry.payUrl).toBe(first.payUrl);
    expect((await bookingOf(fixture.jobId))!.earlyStartRequest).toMatchObject({
      version: 1,
      how: 'older_page',
    });
  });

  it('keeps the flag of a page opened before checkout stopped asking as version 1', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    const priority = view.quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    const day = priority.days[0]!;
    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'priority',
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      startWithinCancellationPeriod: true,
    });
    expect(response.status).toBe(200);
    const started = QuoteCheckoutStarted.parse(await response.json());
    const held = await bookingOf(fixture.jobId);
    expect(held).toMatchObject({
      status: 'held',
      firstDay: day.day,
      earlyStartRequest: {
        version: 1,
        wording: EARLY_START_REQUEST.wording,
        requestedAt: NOW.toISOString(),
        how: 'older_page',
      },
    });
    const [event] = await t.admin(
      "select payload from events where type = 'booking.held' and subject_id = $1",
      [held!.id],
    );
    expect(event!.payload).toMatchObject({ earlyStartRequested: true });
    await pay(started.payUrl);
    expect(await bookingOf(fixture.jobId)).toMatchObject({
      status: 'confirmed',
      earlyStartRequest: { version: 1 },
    });
  });
});

// HAO-643: while a payment is in progress the page offers no tiers, so it lists the rows of the
// choice being paid for, which must add up to the total charged.
describe('a payment in progress', () => {
  it('reads a checkout back at its stepped lines, or at the exact ones where the step was refused', async () => {
    const fixture = await quoted();
    await withBusiness(t.db, business, async (scope) => {
      const version = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
      const accepted = version.lines.map((line) => line.lineKey);
      const day = '2026-10-07';
      const exact = await chargeFor(scope, recordedQuoteChoices, version, accepted, 'pick_a_day', day);
      const stepped = await stepWhole(scope, version, accepted, exact, { priced: [], lines: [] });
      expect(stepped.stepPence).toBe(400);

      expect(
        await checkoutPriceOf(scope, recordedQuoteChoices, version, { lines: stepped.lines, day }),
      ).toMatchObject({ tier: 'pick_a_day', stepPence: 400 });
      const unstepped = await checkoutPriceOf(scope, recordedQuoteChoices, version, {
        lines: exact.lines,
        day,
      });
      expect(unstepped).toMatchObject({ tier: 'pick_a_day' });
      expect(unstepped!.stepPence).toBeUndefined();
    });
  });

  // HAO-469: Evening is stepped exactly as the same visit by day, then the frozen fee is added, so its
  // own pay never leaves it unstepped and £21 to £25 above the daytime price.
  it('steps an evening as its daytime visit is stepped, then adds the fee', async () => {
    const fixture = await quoted();
    await withBusiness(t.db, business, async (scope) => {
      const current = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
      const version = { ...current, pricing: { ...(current.pricing as object), eveningFeePence: 2000 } };
      const accepted = version.lines.map((line) => line.lineKey);
      const day = '2026-10-07';
      const by = async (slot: 'am' | 'evening') =>
        stepWhole(
          scope,
          version,
          accepted,
          await chargeFor(scope, recordedQuoteChoices, version, accepted, 'pick_a_day', day, slot),
          {
            priced: [],
            lines: [],
          },
        );
      const daytime = await by('am');
      const evening = await by('evening');
      const total = (lines: readonly { grossPence: number }[]) =>
        lines.reduce((sum, l) => sum + l.grossPence, 0);
      expect(daytime.stepPence).toBe(400);
      expect(evening.stepPence).toBe(daytime.stepPence);
      expect(total(evening.lines)).toBe(total(daytime.lines) + 2000);
    });
  });

  // HAO-469 (the captain's near-floor ask): the step is judged on the daytime charge and costs, so the
  // handyman's £20 never takes it away from Evening where the same visit by day keeps it. The cost at
  // which the daytime step first fails the floor is found, then Evening is held to the daytime answer
  // in the £15 below it, the band where counting the £20 as pay with no sale would have dropped it.
  it('keeps the step on an evening wherever the daytime visit keeps it, up to the floor', async () => {
    const fixture = await quoted();
    const current = (await withBusiness(t.db, business, (scope) => loadQuoteForJob(scope, fixture.jobId)))!
      .current!;
    const version = { ...current, pricing: { ...(current.pricing as object), eveningFeePence: 2000 } };
    const accepted = version.lines.map((line) => line.lineKey);
    const stepAt = async (providerFixedPence: number, slot: 'am' | 'evening') => {
      await withBusiness(t.db, business, (scope) =>
        setCostAssumptions(
          scope,
          { ...DEFAULT_COST_ASSUMPTIONS, version: 2, providerFixedPence },
          systemActor('test'),
        ),
      );
      return withBusiness(
        t.db,
        business,
        async (scope) =>
          (
            await stepWhole(
              scope,
              version,
              accepted,
              await chargeFor(
                scope,
                recordedQuoteChoices,
                version,
                accepted,
                'pick_a_day',
                '2026-10-07',
                slot,
              ),
              { priced: [], lines: [] },
            )
          ).stepPence,
      );
    };
    try {
      expect(await stepAt(0, 'am')).toBe(400);
      // The fixed cost at which the daytime step is first refused by the floor.
      let [kept, lost] = [0, 100_000];
      while (lost - kept > 100) {
        const mid = Math.floor((kept + lost) / 2);
        if ((await stepAt(mid, 'am')) > 0) kept = mid;
        else lost = mid;
      }
      for (let cost = kept - 1500; cost <= kept; cost += 100) {
        expect([cost, await stepAt(cost, 'evening')]).toEqual([cost, 400]);
      }
    } finally {
      await withBusiness(t.db, business, (scope) =>
        setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, systemActor('test')),
      );
    }
  });

  // Review finding F65-filter-records-hypothetical (HAO-469): checkout records the below-floor price it
  // honours; the page's question whether an evening would clear the floor is not a booking and must not.
  it('records an honoured below-floor price at checkout but not when only asked', async () => {
    const fixture = await quoted();
    await withBusiness(t.db, business, (scope) =>
      setCostAssumptions(
        scope,
        { ...DEFAULT_COST_ASSUMPTIONS, version: 3, providerFixedPence: 500_000 },
        systemActor('test'),
      ),
    );
    try {
      const recorded = async () =>
        Number(
          (
            await t.admin<{ n: string }>(
              `select count(*) as n from events where type = 'quote.below_floor_honoured' and subject_id = $1`,
              [fixture.versionId],
            )
          )[0]!.n,
        );
      await withBusiness(t.db, business, async (scope) => {
        const version = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
        const accepted = version.lines.map((line) => line.lineKey);
        const work = await chargeFor(scope, recordedQuoteChoices, version, accepted, null);
        const terms = paymentTermsOf(30, 3);
        await totalsOf(scope, work.lines, terms, { version, accepted, probe: true });
      });
      expect(await recorded()).toBe(0);
      await withBusiness(t.db, business, async (scope) => {
        const version = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
        const accepted = version.lines.map((line) => line.lineKey);
        const work = await chargeFor(scope, recordedQuoteChoices, version, accepted, null);
        await totalsOf(scope, work.lines, paymentTermsOf(30, 3), { version, accepted });
      });
      expect(await recorded()).toBe(1);
    } finally {
      await withBusiness(t.db, business, (scope) =>
        setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, systemActor('test')),
      );
    }
  });

  // HAO-469: the receipt's £20 row is read from the checkout's own fee line, and a tier is recognised
  // whatever order a later fee or extra put the lines in.
  it('reads an evening checkout back with its fee whatever the order of its lines', async () => {
    const fixture = await quoted();
    await withBusiness(t.db, business, async (scope) => {
      const current = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
      const version = { ...current, pricing: { ...(current.pricing as object), eveningFeePence: 2000 } };
      const accepted = version.lines.map((line) => line.lineKey);
      const day = '2026-10-07';
      const charged = await chargeFor(
        scope,
        recordedQuoteChoices,
        version,
        accepted,
        'pick_a_day',
        day,
        'evening',
      );
      const reordered = [...charged.lines].reverse();
      expect(
        await checkoutPriceOf(scope, recordedQuoteChoices, version, {
          lines: reordered,
          day,
          slot: 'evening',
        }),
      ).toMatchObject({ tier: 'pick_a_day', eveningPence: 2000 });
      const extra = {
        category: 'reschedule_fee',
        kind: 'fee',
        grossPence: 700,
        vatRate: 'standard',
        vatRateBps: charged.lines[0]!.vatRateBps,
      } as const;
      expect(
        await checkoutPriceOf(scope, recordedQuoteChoices, version, {
          lines: [extra, ...charged.lines],
          day,
          slot: 'evening',
        }),
      ).toMatchObject({ eveningPence: 2000 });
      // A checkout opened before its tier was kept, and whose lines no tier charges, keeps the £20 it
      // agreed and is not read as any way to book.
      const unmatched = charged.lines.map((line) =>
        line.category === 'evening_fee' ? line : { ...line, grossPence: line.grossPence + 300 },
      );
      expect(
        await checkoutPriceOf(scope, recordedQuoteChoices, version, {
          lines: unmatched,
          day,
          slot: 'evening',
        }),
      ).toMatchObject({ eveningPence: 2000, tierUnknown: true });
    });
  });

  /** The page's rows while she pays: the lines kept, then the rows of the choice paid for. */
  const rowsOf = (view: QuotePageView) => {
    const quote = view.quote!;
    const paying = view.checkout!.price!;
    const jobs = quote.lines
      .filter((line) => line.answer !== 'declined')
      .reduce((sum, line) => sum + line.pricePence, 0);
    return (
      jobs -
      paying.discountPence +
      (paying.premiumPence ?? 0) +
      (paying.routeBandPence ?? 0) -
      (paying.stepPence ?? 0) +
      (quote.fastTrackPence ?? 0) +
      (quote.fixedPriceCoverPence ?? 0)
    );
  };

  /** Starts the payment for a choice, and reads the page while it is open. */
  async function paying(fixture: QuoteFixture, choice: Record<string, unknown>) {
    const response = await post(routes, path('checkout', fixture.token), {
      paymentOption: 'deposit_then_balance',
      ...choice,
    });
    expect(response.status).toBe(200);
    const view = await page(fixture.token);
    expect(view.checkout).not.toBeNull();
    return view;
  }

  it('reports Flex and Let us pick as charged, and the rows add up to the total', async () => {
    for (const tier of ['flex', 'relax'] as const) {
      const fixture = await quoted();
      const first = await page(fixture.token);
      await suggest(fixture, [past(first.dates)[0]!.day]);
      const expected = await price(fixture.token, { tier });
      expect(expected.discountPence).toBeGreaterThan(0);
      const view = await paying(
        fixture,
        tier === 'flex' ? { tier, days: [past(first.dates)[0]!.day] } : { tier },
      );
      expect(view.checkout!.price, tier).toMatchObject({
        tier,
        discountPence: expected.discountPence,
      });
      expect(view.checkout!.price!.premiumPence, tier).toBeUndefined();
      expect(view.quote!.totalPence, tier).toBe(expected.totalPence);
      expect(rowsOf(view), tier).toBe(view.quote!.totalPence);
    }
  });

  it('reports Priority’s premium, and the rows add up to the total', async () => {
    const fixture = await quoted();
    const first = await page(fixture.token);
    const priority = first.quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    const day = priority.days[0]!;
    const expected = await price(fixture.token, { tier: 'priority' });
    expect(expected.premiumPence).toBeGreaterThan(0);
    const view = await paying(fixture, {
      tier: 'priority',
      day: day.day,
      slot: day.slots[0],
      startWithinCancellationPeriod: true,
    });
    expect(view.checkout!.price).toMatchObject({
      tier: 'priority',
      label: priority.label,
      discountPence: 0,
      premiumPence: expected.premiumPence,
    });
    expect(view.quote!.totalPence).toBe(expected.totalPence);
    expect(rowsOf(view)).toBe(view.quote!.totalPence);
  });

  it('reports the route charge of the Pick a Day date held, and the rows add up to the total', async () => {
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, {
      handyman,
      threeLines: true,
      choice: { explanation: 'Three small jobs', now: NOW },
    });
    const [near, opens] = past((await page(fixture.token)).dates);
    await offerFlexDays(
      t.db,
      business,
      fixture,
      {
        pick_a_day: [
          { date: near!.day, routeReason: 'Already nearby', jobsThatDay: 2, addedDriveMinutes: 4 },
          { date: opens!.day, routeReason: 'A free day', jobsThatDay: 0, addedDriveMinutes: 14 },
        ],
      },
      NOW,
    );
    const expected = await price(fixture.token, { tier: 'pick_a_day', day: opens!.day });
    expect(expected.routeBandPence).toBe(2000);
    const view = await paying(fixture, { tier: 'pick_a_day', day: opens!.day, slot: opens!.slots[0] });
    expect(view.checkout!.price).toMatchObject({
      tier: 'pick_a_day',
      discountPence: 0,
      routeBandPence: 2000,
    });
    expect(view.quote!.totalPence).toBe(expected.totalPence);
    expect(rowsOf(view)).toBe(view.quote!.totalPence);
  });

  it('reports Flex with a job crossed off and an extra added, and the rows add up to the total', async () => {
    const fixture = await quoted();
    const first = await page(fixture.token);
    await suggest(fixture, [past(first.dates)[0]!.day]);
    const choice = { tier: 'flex', declined: [keyOf(first, /back door/)], options: ['alarm_check'] };
    const expected = await price(fixture.token, choice);
    const view = await paying(fixture, { ...choice, days: [past(first.dates)[0]!.day] });
    expect(view.checkout!.price).toMatchObject({ tier: 'flex', discountPence: expected.discountPence });
    expect(view.quote!.totalPence).toBe(expected.totalPence);
    expect(rowsOf(view)).toBe(view.quote!.totalPence);
  });
});

// The founder's choice for a customer who asks for a price two ways: the quote shows both as
// either-or lines and the customer keeps one.
describe('an either-or pair on the quote page', () => {
  it('shows both, prices and charges the one kept, and records the answer', async () => {
    const handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
    const fixture = await seedQuoteFixture(t.db, business, {
      handyman,
      threeLines: true,
      choice: { explanation: 'A tap, shelves and a door, one of two ways.', now: NOW, doorOption: true },
    });
    const view = await page(fixture.token);
    const lines = view.quote!.lines;
    expect(lines.map((line) => [line.key, line.eitherOr])).toEqual([
      ['line_1', undefined],
      ['line_2', undefined],
      ['line_3', { group: 'line_3', counted: true }],
      ['line_4', { group: 'line_3', counted: false }],
    ]);
    const [tap, shelves, eased] = lines.map((line) => line.pricePence);
    expect(view.quote!.totalPence + (view.quote!.stepPence ?? 0)).toBe(tap! + shelves! + eased!);

    const other = await price(fixture.token, { declined: ['line_3'] });
    expect(other.lines!.map((line) => line.key)).toEqual(['line_1', 'line_2', 'line_4']);
    // The total is the prices on the lines she keeps. The whole-pound rounding can move between them,
    // so it is not the sum of the prices shown before she changed her pick.
    expect(other.totalPence + (other.stepPence ?? 0)).toBe(
      other.lines!.reduce((sum, line) => sum + line.pricePence, 0),
    );
    expect(other.totalPence).toBeGreaterThan(view.quote!.totalPence);
    expect(other.deposit.duePence).toBeGreaterThan(view.quote!.deposit.duePence);
    const both = await post(routes, path('price', fixture.token), { declined: ['line_3', 'line_4'] });
    expect([both.status, await both.json()]).toEqual([409, { error: 'lines_fixed' }]);

    const day = other.dateTiers!.find((tier) => tier.tier === 'pick_a_day')!.days[0]!;
    const choice = {
      paymentOption: 'deposit_then_balance',
      tier: 'pick_a_day',
      day: day.day,
      slot: day.slots[0],
      declined: ['line_3'],
    };
    const started = await post(routes, path('checkout', fixture.token), choice);
    expect(started.status).toBe(200);
    const { payUrl } = QuoteCheckoutStarted.parse(await started.json());
    const [checkout] = await t.admin<{ amount_pence: number }>(
      `select amount_pence from checkouts where business_id = $1 and job_id = $2 and status = 'open'`,
      [business.businessId, fixture.jobId],
    );
    expect(checkout!.amount_pence).toBe(other.deposit.duePence);

    // Her pick is on the record. A tab still offering the first option names neither as declined, and
    // is refused rather than charged for the other one. The page as it now reads pays the same payment.
    expect((await page(fixture.token)).quote!.declinedOptions).toEqual(['line_3']);
    const stale = await post(routes, path('checkout', fixture.token), { ...choice, declined: [] });
    expect([stale.status, await stale.json()]).toEqual([409, { error: 'lines_fixed' }]);
    const again = await post(routes, path('checkout', fixture.token), choice);
    expect(QuoteCheckoutStarted.parse(await again.json()).payUrl).toBe(payUrl);
    await pay(payUrl);

    const after = (await page(fixture.token)).quote!;
    expect(after.lines.map((line) => [line.key, line.answer, line.eitherOr])).toEqual([
      ['line_1', 'accepted', undefined],
      ['line_2', 'accepted', undefined],
      ['line_4', 'accepted', undefined],
    ]);
    expect(after.totalPence).toBe(other.totalPence);
  });
});

describe('message us', () => {
  it('sends the business’s WhatsApp through the gate once a paid customer asks, once a day', async () => {
    const fixture = await quoted();
    const before = await post(routes, path('messageUs', fixture.token));
    expect([before.status, await before.json()]).toEqual([409, { error: 'not_ready' }]);

    const day = past((await page(fixture.token)).dates)[0]!;
    const started = await post(routes, path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    await pay(QuoteCheckoutStarted.parse(await started.json()).payUrl);

    const sentAt = providers.messaging.sent.length;
    const asked = await post(routes, path('messageUs', fixture.token));
    expect(asked.status).toBe(200);
    expect(QuoteMessageUsSent.parse(await asked.json())).toEqual({
      sent: true,
      whatsapp: business.businessPhone,
    });
    const sent = providers.messaging.sent.slice(sentAt);
    expect(sent).toHaveLength(1);
    // From the business's own number, to the customer, as the approved template: never a masked or a personal number.
    expect(sent[0]).toMatchObject({ channel: 'whatsapp', from: business.businessPhone });
    expect(sent[0]!.to.replace('whatsapp:', '')).toBe(business.customerPhone);
    expect(sent[0]!.body).toContain(
      'If there is anything you want to ask or add, just reply to this message.',
    );

    await post(routes, path('messageUs', fixture.token));
    expect(providers.messaging.sent.slice(sentAt)).toHaveLength(1);
  });
});

describe('a quote with no date tiers', () => {
  it('an engine draft: its lines can be answered, a tier is refused, and a day books the lines kept', async () => {
    const fixture = await quoted('engine');
    const view = await page(fixture.token);
    expect(view.quote).toMatchObject({ explanation: null, answerable: true, dateTiers: [] });
    const day = view.dates[0]!;
    const tier = await post(routes, path('checkout', fixture.token), {
      tier: 'flex',
      paymentOption: 'deposit_then_balance',
    });
    expect([tier.status, await tier.json()]).toEqual([409, { error: 'tier_unavailable' }]);
    const door = keyOf(view, /back door/);
    const expected = await price(fixture.token, { declined: [door] });
    const response = await post(routes, path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
      declined: [door],
    });
    expect(QuoteCheckoutStarted.parse(await response.json()).amountPence).toBe(expected.deposit.duePence);
    expect((await page(fixture.token)).quote!.lines.map((line) => line.answer)).toEqual([
      'accepted',
      'accepted',
      'declined',
    ]);
  });
});

it('reconciles selected emergency labour before both null and date-tier charges', async () => {
  const fixture = await quoted();
  await withBusiness(t.db, business, async (scope) => {
    const current = (await loadQuoteForJob(scope, fixture.jobId))!.current!;
    const version = {
      ...current,
      pricing: {
        ...z.looseObject({}).parse(current.pricing),
        emergencyRate: { version: 1, hourlyPence: 9000, minimumChargePence: 9000 },
      },
      lines: current.lines
        .slice(0, 2)
        .map((line) => ({ ...line, minutes: 30, labourPence: 4500, materialsPence: 0, adjustmentPence: 0 })),
    };
    for (const tier of [null, 'pick_a_day', 'flex', 'priority'] as const) {
      const minimumAndUplift = {
        ...version,
        pricing: { ...version.pricing, emergencyMinimum: { [version.lines[0]!.lineKey]: 4500 } },
        lines: [{ ...version.lines[0]!, adjustmentPence: 5000 }],
      };
      const reissued = await recordedQuoteChoices.charge(scope, minimumAndUplift, {
        accepted: [version.lines[0]!.lineKey],
        tier,
      });
      expect(reissued.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(9500);

      for (const accepted of [version.lines.map((line) => line.lineKey), [version.lines[0]!.lineKey]]) {
        const result = await recordedQuoteChoices.charge(scope, version, { accepted, tier });
        expect(result.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(9000);
        expect(result).toMatchObject({ discountPence: 0, premiumPence: 0 });
        const uplifted = {
          ...version,
          lines: version.lines.map((line) => ({ ...line, adjustmentPence: 300 })),
        };
        const uplift = await recordedQuoteChoices.charge(scope, uplifted, { accepted, tier });
        expect(uplift.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(
          9000 + accepted.length * 300,
        );
        const carried = {
          ...version,
          pricing: {
            ...version.pricing,
            emergencyMinimum: { [version.lines[0]!.lineKey]: 4500, [version.lines[1]!.lineKey]: -4500 },
          },
          lines: version.lines.map((line, i) => ({ ...line, adjustmentPence: i === 0 ? 4500 : -4500 })),
        };
        const carry = await recordedQuoteChoices.charge(scope, carried, { accepted, tier });
        expect(carry.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(9000);
      }
    }
  });
});

// The captain's approved £50 steps (quote page plan, piece 4): the step is taken once on the whole
// charge, off the labour, and never where the labour cannot carry it or the floor would fail.
describe('the £50 step on a choice', () => {
  const line = (kind: 'labour' | 'materials', grossPence: number) => ({
    category: 'carpentry' as const,
    kind,
    grossPence,
    vatRate: 'standard' as const,
    vatRateBps: 2000,
  });

  it('prices, charges and invoices the same total just under the step, with lines that add up', async () => {
    const fixture = await quoted();
    const view = await page(fixture.token);
    // The fixture's £303 is £3 over the £300 step: it shows £299.
    expect(view.quote!.totalPence + (view.quote!.stepPence ?? 0)).toBe(30_300);
    expect(view.quote).toMatchObject({ totalPence: 29_900, stepPence: 400 });
    const day = past(view.dates)[0]!;
    const priced = QuoteChoicePrice.parse(
      await (await post(routes, path('price', fixture.token), { tier: 'pick_a_day', day: day.day })).json(),
    );
    expect(priced).toMatchObject({ totalPence: 29_900, stepPence: 400 });
    const response = await post(routes, path('checkout', fixture.token), {
      tier: 'pick_a_day',
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(response.status).toBe(200);
    const [checkout] = await t.admin<{ lines: { grossPence: number }[] }>(
      'select lines from checkouts where business_id = $1 and job_id = $2 order by created_at desc limit 1',
      [business.businessId, fixture.jobId],
    );
    expect(checkout!.lines.reduce((sum, row) => sum + row.grossPence, 0)).toBe(29_900);
  });

  it('says the stepped total and its deposit wherever the price is shown, never the exact £303', async () => {
    const fixture = await quoted();
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, fixture.versionId),
    ))!;
    const shown = await withBusiness(t.db, business, (scope) => shownPrice(scope, version));
    expect(shown).toEqual({ totalPence: 29_900, depositPence: 9_800 });
  });

  it.each([
    // [labour, materials, extra fee after the work, total shown]
    [20_000, 0, 0, 19_900], // £200 shows £199
    [20_400, 0, 0, 19_900], // £204 shows £199
    [25_400, 0, 0, 24_900], // £254 shows £249
    [20_500, 0, 0, 20_500], // £205 stays exact
    [21_300, 0, 0, 21_300], // £213 stays exact
    [27_400, 0, 0, 27_400], // £274 stays exact
    [4_900, 0, 0, 4_900], // under £50 stays exact
    [20_000, 0, 400, 19_900], // an extra is part of the final total; the step comes off labour only
  ])('shows %i of labour, %i of materials and a %i extra as %i', async (labour, materials, extra, shown) => {
    const fixture = await quoted();
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, fixture.versionId),
    ))!;
    const work = [line('labour', labour), ...(materials ? [line('materials', materials)] : [])];
    const lines = [...work, ...(extra ? [{ ...line('materials', extra), kind: 'fee' as const }] : [])];
    const stepped = await withBusiness(t.db, business, (scope) =>
      steppedCharge(scope, version, ['line_1'], lines, work.length),
    );
    expect(stepped.lines.reduce((sum, row) => sum + row.grossPence, 0)).toBe(shown);
    expect(stepped.lines.slice(work.length)).toEqual(lines.slice(work.length));
  });

  it.each([
    // [declined, tier, options, total shown, step taken]
    [['line_2', 'line_3'], 'flex', [], 9_900, 400], // Let us pick's own total, £103 before the step
    [['line_2'], 'flex', ['alarm_check'], 19_900, 400], // a picked extra is in the total the step looks at
    [['line_2', 'line_3'], undefined, ['alarm_check', 'key_collection'], 14_900, 400],
    [['line_2', 'line_3'], undefined, [], 11_300, 0], // £113 stays exact
    [['line_1'], 'priority', ['key_collection'], 27_200, 0], // Priority's price and a £25 extra, no step
  ])('prices %j at %s with %j as %i, the step taking %i', async (declined, tier, options, total, step) => {
    const fixture = await quoted();
    const priced = await price(fixture.token, { declined, options, ...(tier ? { tier } : {}) });
    expect(priced.totalPence).toBe(total);
    expect(priced.stepPence ?? 0).toBe(step);
    expect(priced.deposit.duePence + priced.deposit.balancePence).toBe(total);
  });

  it('leaves the price exact where the labour cannot carry the step', async () => {
    const fixture = await quoted();
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, fixture.versionId),
    ))!;
    // £303 with only £3 of labour: the £4 the step takes is more than the labour has.
    const lines = [line('labour', 300), line('materials', 30_000)];
    const stepped = await withBusiness(t.db, business, (scope) =>
      steppedCharge(scope, version, ['line_1'], lines, 2),
    );
    expect(stepped).toEqual({ lines, stepPence: 0 });
  });
});

// The approved plan for quotes to send themselves (December 2026): an honoured old price below the
// floor is a line in the founder's week, never a card.
it('rechecks costs but honors the issued price at preview and checkout, recorded with no card', async () => {
  const fixture = await quoted();
  const before = await page(fixture.token);
  const day = past(before.dates)[0]!;
  const version = (await withBusiness(t.db, business, (scope) =>
    loadQuoteVersion(scope, fixture.versionId),
  ))!;
  try {
    await withBusiness(t.db, business, (scope) =>
      setCostAssumptions(
        scope,
        { ...DEFAULT_COST_ASSUMPTIONS, version: 2, providerFixedPence: 100_000 },
        systemActor('test'),
      ),
    );
    const preview = await post(routes, path('price', fixture.token), { declined: [], options: [] });
    expect(preview.status).toBe(200);
    // A £303 total is steppable, but at this cost the lower price would fail the floor: it stays £303.
    expect(QuoteChoicePrice.parse(await preview.json())).toMatchObject({ totalPence: 30_300 });
    const checkout = await post(routes, path('checkout', fixture.token), {
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(checkout.status).toBe(200);
    expect((await bookingOf(fixture.jobId))?.status).toBe('held');
    // The lines taken at checkout are the exact £303 too, not the stepped £299.
    const [charged] = await t.admin<{ lines: { grossPence: number }[] }>(
      'select lines from checkouts where business_id = $1 and job_id = $2 order by created_at desc limit 1',
      [business.businessId, fixture.jobId],
    );
    expect(charged!.lines.reduce((sum, row) => sum + row.grossPence, 0)).toBe(30_300);
    const after = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, fixture.versionId),
    ))!;
    expect(after.totalPence).toBe(version.totalPence);
    expect(after.pricing).toMatchObject({ checkoutEconomics: { passed: false, grandfathered: true } });
    const rows = await t.admin<{ reason: string }>(
      'select reason from exceptions where business_id = $1 and job_id = $2',
      [business.businessId, fixture.jobId],
    );
    expect(rows.some((row) => row.reason === 'quote_economics')).toBe(false);
    expect(
      await t.admin('select subject_id from events where business_id = $1 and job_id = $2 and type = $3', [
        business.businessId,
        fixture.jobId,
        'quote.below_floor_honoured',
      ]),
    ).toEqual([{ subject_id: fixture.versionId }]);
  } finally {
    await withBusiness(t.db, business, (scope) =>
      setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, systemActor('test')),
    );
  }
});

it('holds a newly selected partial scope at preview and checkout without starting payment', async () => {
  const fixture = await quoted();
  const view = await page(fixture.token);
  const day = past(view.dates)[0]!;
  const declined = [keyOf(view, /back door/)];
  const passing = await post(routes, path('price', fixture.token), { declined });
  expect(passing.status).toBe(200);
  expect(QuoteChoicePrice.safeParse(await passing.json()).success).toBe(true);
  try {
    await withBusiness(t.db, business, (scope) =>
      setCostAssumptions(
        scope,
        { ...DEFAULT_COST_ASSUMPTIONS, version: 2, providerFixedPence: 100_000 },
        systemActor('test'),
      ),
    );
    for (const route of ['price', 'checkout'] as const) {
      const response = await post(routes, path(route, fixture.token), {
        declined,
        ...(route === 'checkout'
          ? { day: day.day, slot: day.slots[0], paymentOption: 'deposit_then_balance' }
          : {}),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ needsConfirmation: true });
    }
    expect(await bookingOf(fixture.jobId)).toBeNull();
    const rows = await t.admin<{ reason: string; context: { economics: { grandfathered: boolean } } }>(
      'select reason, context from exceptions where business_id = $1 and job_id = $2',
      [business.businessId, fixture.jobId],
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        reason: 'quote_economics',
        context: expect.objectContaining({ economics: expect.objectContaining({ grandfathered: false }) }),
      }),
    );
  } finally {
    await withBusiness(t.db, business, (scope) =>
      setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, systemActor('test')),
    );
  }
});

it('keeps an accepted quote readable when cost assumptions later change', async () => {
  const fixture = await quoted();
  const view = await page(fixture.token);
  const day = past(view.dates)[0]!;
  const response = await post(routes, path('checkout', fixture.token), {
    day: day.day,
    slot: day.slots[0],
    paymentOption: 'deposit_then_balance',
  });
  const started = QuoteCheckoutStarted.parse(await response.json());
  await pay(started.payUrl);
  const accepted = await page(fixture.token);
  expect(accepted.state).toBe('accepted');
  try {
    await withBusiness(t.db, business, (scope) =>
      setCostAssumptions(
        scope,
        { ...DEFAULT_COST_ASSUMPTIONS, version: 2, providerFixedPence: 100_000 },
        systemActor('test'),
      ),
    );
    const historical = await page(fixture.token);
    expect(historical.state).toBe('accepted');
    expect(historical.quote!.totalPence).toBe(accepted.quote!.totalPence);
  } finally {
    await withBusiness(t.db, business, (scope) =>
      setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, systemActor('test')),
    );
  }
});

it('checks newly selected gifts and loads agreed route pay at the shared boundary', async () => {
  const fixture = await quoted();
  await withBusiness(t.db, business, async (scope) => {
    const version = (await loadQuoteVersion(scope, fixture.versionId))!;
    const accepted = version.lines.map((line) => line.lineKey);
    const charged = await recordedQuoteChoices.charge(scope, version, { accepted, tier: null });
    const passing = await customerContribution(scope, version, accepted, charged.lines, {
      paymentOption: 'deposit_then_balance',
      gift: { minutes: 1, listPricePence: 100, vatPence: 0, handymanPayBps: 10_000 },
    });
    expect(passing.basis.passed).toBe(true);
    expect(passing.basis.grandfathered).not.toBe(true);
    await expect(
      customerContribution(scope, version, accepted, charged.lines, {
        paymentOption: 'deposit_then_balance',
        gift: { minutes: 100_000, listPricePence: 1_000_000, vatPence: 0, handymanPayBps: 10_000 },
      }),
    ).rejects.toMatchObject({ name: 'QuoteEconomicsError', grandfathered: false });
    const pricing = {
      ...(version.pricing as object),
      dateRouteChosen: {
        day: '2026-10-07',
        band: 'new_day',
        bandPence: 2000,
        vatPence: 333,
      },
    };
    const base = await loadEconomicsContext(scope, version.pricing, 50, version.jobId, version.id);
    const route = await loadEconomicsContext(scope, pricing, 50, version.jobId, version.id);
    const choice = {
      costLines: version.lines,
      chargedLines: economicsLinesAtTotal(version.lines, version.totalPence),
      terms: paymentTermsOf(30, 0),
      paymentOption: 'deposit_then_balance' as const,
    };
    expect(
      contributionBasis(route, choice).agreedContractorPayPence -
        contributionBasis(base, choice).agreedContractorPayPence,
    ).toBe(1667);
  });
});

it('holds the reviewer partial-scope example: two £30 lines pass but one cannot cover £20 contribution', async () => {
  const fixture = await quoted();
  await withBusiness(t.db, business, async (scope) => {
    const current = (await loadQuoteVersion(scope, fixture.versionId))!;
    const lines = current.lines.slice(0, 2).map((line) => ({
      ...line,
      minutes: 30,
      allowanceMinutes: 0,
      labourPence: 3000,
      materialsPence: 0,
      adjustmentPence: 0,
      materials: [],
      vatRateBps: 2000,
    }));
    const version = {
      ...current,
      lines,
      pricing: { ...(current.pricing as object), payRateCard: { hourlyPence: 1000 } },
    };
    const full = await customerContribution(
      scope,
      version,
      lines.map((line) => line.lineKey),
      economicsLinesAtTotal(lines, 6000),
      { paymentOption: 'deposit_then_balance' },
    );
    expect(full.basis.passed).toBe(true);
    await expect(
      customerContribution(scope, version, [lines[0]!.lineKey], economicsLinesAtTotal([lines[0]!], 3000), {
        paymentOption: 'deposit_then_balance',
      }),
    ).rejects.toMatchObject({
      name: 'QuoteEconomicsError',
      grandfathered: false,
      basis: { passed: false, agreedContractorPayPence: 500, contributionPence: expect.any(Number) },
    });
  });
});

it('refuses a retained small scope whose structural fees would inflate its date envelope', async () => {
  const fixture = await quoted();
  const view = await page(fixture.token);
  await withBusiness(t.db, business, async (scope) => {
    const stored = (await loadQuoteVersion(scope, fixture.versionId))!;
    const [large, small] = stored.lines;
    const basis = priceFactorBasis(
      [
        {
          key: large!.lineKey,
          category: 'plumbing_minor',
          minutes: 60,
          materials: [],
          categoryMinimumPence: null,
        },
        {
          key: small!.lineKey,
          category: 'plumbing_minor',
          minutes: 9,
          materials: [],
          categoryMinimumPence: null,
        },
      ],
      {
        version: 1,
        hourlyPence: 40000,
        minimumChargePence: 0,
        materialsMarkupBps: 0,
        categoryHourlyPence: {},
        categoryMinimumPence: {},
        areas: { enabled: false, rules: [] },
      },
      {
        ...NO_PRICE_FACTORS,
        structural_costs: { ...NO_PRICE_FACTORS.structural_costs, enabled: true, attendanceFeePence: 46000 },
        commercial: { ...DEFAULT_COMMERCIAL_POLICY, enabled: true, startedAt: '2026-10-01T00:00:00Z' },
      },
      {
        ...NO_FACTOR_INPUTS,
        visitCount: 1,
        commercial: {
          version: 1,
          profile: 'stretch',
          cohort: 'treatment',
          capturedAt: '2026-11-04T09:00:00Z',
          projection: { bundle: null, portfolio: null },
          demand: null,
          comparison: {
            treatment: { viewed: 100, paid: 40 },
            control: { viewed: 20, paid: 8 },
            maturedDays: 21,
          },
          serviceOptions: [],
        },
      },
    );
    const version = {
      ...stored,
      pricing: { factorBasis: basis, picksSend: true },
      lines: [
        { ...large!, labourPence: 40000, adjustmentPence: 40000, materialsPence: 0, linePence: 80000 },
        { ...small!, labourPence: 6000, adjustmentPence: 6000, materialsPence: 0, linePence: 12000 },
      ],
      flexOptions: {
        baseTotalPence: 92000,
        tiers: [
          {
            tier: 'pick_a_day',
            label: 'Pick a Day',
            summary: '',
            chooser: 'exact_date',
            discountBps: 0,
            discountLabel: '',
            maxDates: 1,
            windowDays: 1,
            horizonDays: 14,
            confirmNoticeHours: 0,
            popular: false,
            totalPence: 92000,
            discountPence: 0,
            premiumPence: 0,
            premiumLabel: '',
            depositPence: 0,
            routeBands: {
              nearbyMaxAddedMinutes: 15,
              nearbyPence: 0,
              workedPence: 1000,
              newDayPence: 2000,
              farRoundTripMinutes: 45,
              farNewDayPence: 4000,
              weekendPence: 1000,
            },
            days: [
              { date: '2026-11-07', routeReason: 'Far weekend', band: { kind: 'new_day_far', pence: 5000 } },
            ],
          },
        ],
      },
    };
    await expect(
      recordedQuoteChoices.charge(scope, version, {
        accepted: [small!.lineKey],
        tier: 'pick_a_day',
        day: '2026-11-07',
      }),
    ).rejects.toThrow('combined envelope');
    // Intent: HAO-1911 Part 1, no change to ordinary pricing: a calendar over a date that needs a requote still
    // answers with the requote refusal, and only a gift refusal drops a date from it.
    const offered = past(view.dates)[1]!;
    const onCalendar = {
      ...version,
      flexOptions: {
        ...version.flexOptions,
        tiers: version.flexOptions.tiers.map((tier) => ({
          ...tier,
          days: tier.days.map((day) => ({ ...day, date: offered.day })),
        })),
      },
    };
    await expect(
      tiersOnPage(
        scope,
        recordedQuoteChoices,
        onCalendar,
        [small!.lineKey],
        past(view.dates),
        '2026-10-07',
        paymentTermsOf(30, 3),
      ),
    ).rejects.toMatchObject({ refusal: 'scope_requote_needed' });
    const base = await recordedQuoteChoices.charge(scope, version, {
      accepted: [small!.lineKey],
      tier: null,
    });
    expect(base.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(12000);
    await setTestQuotePricing(scope, version.id, version.pricing, {
      id: small!.id,
      labourPence: 6000,
      materialsPence: 0,
      adjustmentPence: 8000,
    });
    await expect(
      decideQuoteLines(scope, {
        versionId: version.id,
        declined: stored.lines.filter((line) => line.id !== small!.id).map((line) => line.lineKey),
        by: systemActor('test'),
      }),
    ).rejects.toThrow('combined envelope');
    const unchanged = (await loadQuoteVersion(scope, version.id))!;
    expect(unchanged.lines.map((line) => line.status)).toEqual(stored.lines.map((line) => line.status));
  });
});

it('keeps frozen rounding for a partial commercial Priority charge after live settings change', async () => {
  const fixture = await quoted();
  await withBusiness(t.db, business, async (scope) => {
    const stored = (await loadQuoteVersion(scope, fixture.versionId))!;
    const neutral = {
      ...DEFAULT_FLEX_CONFIG,
      roundToWholePounds: false,
      tiers: DEFAULT_FLEX_CONFIG.tiers.map((rule) =>
        rule.tier === 'priority'
          ? { ...rule, premium: { labourBps: 1000, minPence: 1000, maxPence: 5000 } }
          : rule,
      ),
    };
    const lines = stored.lines.slice(0, 2).map((line, i) => ({
      ...line,
      minutes: i === 0 ? 400 : 353,
      labourPence: i === 0 ? 40000 : 35300,
      materialsPence: 0,
      adjustmentPence: 0,
      linePence: i === 0 ? 40000 : 35300,
      materials: [],
    }));
    const pricing = {
      factorBasis: priceFactorBasis(
        lines.map((line) => ({
          key: line.lineKey,
          category: 'plumbing_minor',
          minutes: line.minutes,
          materials: [],
          categoryMinimumPence: null,
        })),
        {
          version: 1,
          hourlyPence: 6000,
          minimumChargePence: 0,
          materialsMarkupBps: 0,
          categoryHourlyPence: {},
          categoryMinimumPence: {},
          areas: { enabled: false, rules: [] },
        },
        {
          ...NO_PRICE_FACTORS,
          commercial: {
            ...DEFAULT_COMMERCIAL_POLICY,
            enabled: true,
            startedAt: '2026-10-01T00:00:00Z',
            scalesBps: { ...DEFAULT_COMMERCIAL_POLICY.scalesBps, date_product: 5000 },
          },
        },
        {
          ...NO_FACTOR_INPUTS,
          commercial: {
            version: 1,
            profile: 'stretch',
            cohort: 'treatment',
            capturedAt: NOW.toISOString(),
            projection: { bundle: null, portfolio: null },
            demand: null,
            comparison: {
              treatment: { viewed: 100, paid: 40 },
              control: { viewed: 20, paid: 8 },
              maturedDays: 21,
            },
            serviceOptions: [],
            neutralDateConfig: neutral,
          },
        },
      ),
    };
    const config = flexConfigForPricing(neutral, pricing).config;
    const flexOptions = flexOptionsFor(
      config,
      { finalPricePence: 75300, totalMaterialsWithMarginPence: 0 },
      30,
      {},
      'labour',
    );
    const issued = { ...stored, pricing, lines, totalPence: 75300, flexOptions };
    const previous = await loadFlexConfig(scope);
    try {
      await setQuotingSetting(
        scope,
        'quoting.flex_tiers',
        { ...neutral, roundToWholePounds: true },
        systemActor('test'),
      );
      const accepted = [lines[1]!.lineKey];
      const charged = await recordedQuoteChoices.charge(scope, issued, { accepted, tier: 'priority' });
      expect(charged.premiumPence).toBe(6178);
      expect(charged.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(41478);
    } finally {
      await setQuotingSetting(scope, 'quoting.flex_tiers', previous, systemActor('test'));
    }
  });
});
