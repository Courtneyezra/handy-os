/**
 * The founder's who-books screen (HAO-611 piece 7): quote links opened, tapped and paid, read by what
 * the desk read of the customer, the channel they wrote on, the way they booked and the page test
 * their link was shown, each with a count and a range; and the record each link keeps of what it was
 * shown.
 *
 * Invented customers on the embedded database. Messages arrive through the real writers, the page
 * and the payment provider's webhook are driven through the real quote routes with a fake provider:
 * no keys and no network.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  systemActor,
  type FounderBookings,
} from '@handy-os/contracts';
import { attributeTurnToJob, receiveMessage } from '@handy-os/comms';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import { sql } from 'drizzle-orm';
import {
  loadQuotePageConfig,
  recordQuotePageInteraction,
  tagJobWithOffer,
  wayOfChoice,
} from '@handy-os/quoting';
import { seedFixtureHandyman, seedQuoteFixture, type QuoteFixture } from '../quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from '../quote-page';
import { founderBookings, bookedShare } from './founder-bookings';
import { previewSettingEdit, saveSettingEdit } from '../founder-setting-edits';

const MINUTE = 60_000;
const API = 'https://api.handy.example.invalid';
const SECRET = 'whsec_founder_bookings_test_only';

let t: TestDatabase;
let seeded: SeededBusinesses;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());

/** An hour behind, so every payment and page open is in the past of the screen's own `now`. */
const clock = new Date(Date.now() - 60 * MINUTE);
/** What the page's clock reads; a test moves it to after a switch it has just made. */
const moment = { at: clock };
const payments = createFakePaymentProvider({ now: () => clock });

const routes = () =>
  createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => moment.at,
  });

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, quote: QuoteFixture) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', quote.token);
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
const page = (quote: QuoteFixture, name: 'quote_opened' | 'book_tapped') =>
  post(path('interaction', quote), { name });

/** Opens a checkout on the quote's first day and returns its payment reference, unpaid. */
async function startCheckout(quote: QuoteFixture) {
  const response = await routes()(new Request(`${API}${path('view', quote)}`));
  const [date] = QuotePageView.parse(await response.json()).dates;
  const started = QuoteCheckoutStarted.parse(
    await post(path('checkout', quote), {
      day: date!.day,
      slot: date!.slots[0],
      paymentOption: 'deposit_then_balance',
    }),
  );
  return started.payUrl.split('/').at(-1)!;
}

async function pay(quote: QuoteFixture) {
  const reference = await startCheckout(quote);
  payments.settlePayment(reference, clock);
  const delivery = payments.webhookFor(reference, SECRET, clock);
  await post(`/webhooks/payments/${seeded.first.businessId}`, delivery.rawBody, {
    [PAYMENT_SIGNATURE_HEADER]: delivery.signature,
  });
}

type Fact = { dimension: string; value: string; polarity?: 'asserted' | 'negated' };
let callers = 0;

/**
 * A customer who wrote on a channel and whose case file holds these picture facts. The facts are
 * written the way the desk keeps them, as supported readings with the customer's words left out.
 */
async function customer(title: string, channel: 'whatsapp' | 'sms', facts: Fact[], handyman: string) {
  callers += 1;
  const arrived = await receiveMessage(t.db, seeded.first, {
    channel,
    from: `+447700900${700 + callers}`,
    to: seeded.first.businessPhone,
    body: 'Could you price this for me?',
    providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
  });
  if (arrived.outcome !== 'recorded') throw new Error(`not recorded: ${arrived.outcome}`);
  const quote = await seedQuoteFixture(t.db, seeded.first, { handyman, title, customer: arrived.partyId });
  await withBusiness(t.db, seeded.first, async (scope) => {
    await attributeTurnToJob(scope, { turnId: arrived.turnId, jobId: quote.jobId, by: systemActor('test') });
    const caseFileId = randomUUID();
    await scope.tx.insert(schema.caseFiles).values({
      id: caseFileId,
      businessId: scope.businessId,
      conversationId: arrived.conversationId,
      partyId: arrived.partyId,
      jobId: quote.jobId,
      stage: 'scoping',
      openedAt: clock,
      record: {
        context: {
          picture: {
            facts: facts.map((fact, i) => ({
              id: `f${i}`,
              ...fact,
              status: 'supported',
              observedAt: '2026-11-01T09:00:00.000Z',
            })),
          },
        },
      },
    });
    await appendEvent(scope, {
      type: 'casefile.opened',
      actor: systemActor('test'),
      subjectId: caseFileId,
      payload: { conversationId: arrived.conversationId, partyId: arrived.partyId },
      idempotencyKey: `bookings-test:casefile:${caseFileId}`,
    });
  });
  return quote;
}

const group = (data: FounderBookings, dimension: FounderBookings['dimensions'][number]['dimension']) =>
  Object.fromEntries(
    data.dimensions
      .find((d) => d.dimension === dimension)!
      .groups.map((g) => [g.group, [g.opened, g.booked]]),
  );

describe('the founder’s who-books screen', () => {
  // Intent: HAO-611 piece 7 asks for bookings read by customer group and way to book.
  it('counts opened and booked links by group, channel, way and page test, each with a range', async () => {
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', clock);
    const alex = await seedFixtureHandyman(t.db, seeded.first, 'Alex Example', clock);
    const landlordPaid = await customer(
      'Fix the gate',
      'whatsapp',
      [
        { dimension: 'property', value: 'landlord' },
        { dimension: 'urgency', value: 'urgent' },
        // Two worries on one customer (HAO-1096 part 2): counted under each.
        { dimension: 'concerns', value: 'workmanship' },
        { dimension: 'concerns', value: 'reliability' },
      ],
      sam,
    );
    const homeBrowsing = await customer(
      'Hang the mirror',
      'whatsapp',
      [{ dimension: 'property', value: 'own_home' }],
      sam,
    );
    const comparing = await customer(
      'Paint the fence',
      'sms',
      [
        { dimension: 'property', value: 'own_home' },
        { dimension: 'priceSensitivity', value: 'explicitly_comparing' },
        { dimension: 'concerns', value: 'workmanship' },
      ],
      alex,
    );
    // A landlord the customer denied being: the negated fact is no reading.
    const denied = await customer(
      'Mend the step',
      'sms',
      [
        { dimension: 'property', value: 'landlord', polarity: 'negated' },
        { dimension: 'concerns', value: 'reliability', polarity: 'negated' },
      ],
      alex,
    );

    // HAO-723: two of the four came from the Christmas offer (the business's default offer).
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const quote of [landlordPaid, comparing])
        await tagJobWithOffer(scope, {
          jobId: quote.jobId,
          offerKey: 'christmas-2026',
          source: 'form',
          by: systemActor('test'),
          at: clock,
          whileLive: false,
        });
    });
    for (const quote of [landlordPaid, homeBrowsing, comparing, denied]) await page(quote, 'quote_opened');
    for (const quote of [landlordPaid, comparing]) await page(quote, 'book_tapped');
    await pay(landlordPaid);
    // Opened and not paid: it is a checkout of the way, never a booking.
    await startCheckout(comparing);

    const data = await withBusiness(t.db, seeded.first, (scope) =>
      founderBookings(scope, new Date(Date.now() + 5 * MINUTE)),
    );

    expect(data.funnel).toMatchObject({ opened: 4, bookTapped: 2, booked: 1 });
    expect(group(data, 'property')).toEqual({ landlord: [1, 1], own_home: [2, 0], unknown: [1, 0] });
    expect(group(data, 'urgency')).toEqual({ urgent: [1, 1], unknown: [3, 0] });
    expect(group(data, 'priceFocus')).toEqual({ explicitly_comparing: [1, 0], none: [3, 1] });
    // A worry the customer denied is no reading; one with two worries is in both groups.
    expect(group(data, 'worries')).toEqual({ workmanship: [2, 1], reliability: [1, 1], none: [2, 0] });
    expect(group(data, 'channel')).toEqual({ whatsapp: [2, 1], sms: [2, 0] });
    expect(group(data, 'offer')).toEqual({ 'Christmas offer': [2, 1], 'No offer': [2, 0] });
    // The seeded property is one postcode district; every job is in it.
    expect(data.dimensions.find((d) => d.dimension === 'area')!.groups).toHaveLength(1);
    // Two checkouts opened on the day the customer picked, one paid.
    expect(data.ways).toEqual([
      { way: 'let_us_pick', ...bookedShare(0, 0) },
      { way: 'pick_a_day', ...bookedShare(2, 1) },
      { way: 'priority', ...bookedShare(0, 0) },
    ]);
    // The page test was off when these links were opened, so no variant is counted.
    const page_ = data.tests.find((test) => test.test === 'page')!;
    expect(page_.running).toBe(false);
    expect(page_.variants).toEqual([]);
    // One in four booked: the range is wide, and holds the share.
    const landlords = data.dimensions
      .find((d) => d.dimension === 'property')!
      .groups.find((g) => g.group === 'landlord')!;
    expect(landlords.rate).toBe(1);
    expect(landlords.low!).toBeCloseTo(0.2065, 3);
  });

  // Intent: HAO-611 piece 7, a booking nobody chose a way for (the landlord plan opens its own
  // checkout, never through the page) is a booking in the funnel and in no way.
  it('counts a paid checkout that the page never opened in the funnel, under no way', async () => {
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Automatic', clock);
    const quote = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, title: 'Booked for them' });
    await page(quote, 'quote_opened');
    const ways = (data: FounderBookings) => data.ways.map((w) => [w.way, w.opened, w.booked]);
    const read = () =>
      withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, new Date(Date.now() + 5 * MINUTE)));
    const before = await read();
    await withBusiness(t.db, seeded.first, (scope) =>
      appendEvent(scope, {
        type: 'checkout.paid',
        actor: systemActor('test'),
        subjectId: randomUUID(),
        jobId: quote.jobId,
        payload: { invoiceId: randomUUID(), paymentId: randomUUID() },
        idempotencyKey: `bookings-test:automatic:${quote.jobId}`,
      }),
    );
    const after = await read();
    expect(after.funnel.booked).toBe(before.funnel.booked + 1);
    expect(ways(after)).toEqual(ways(before));
  });

  // Intent: a small group reads as a guess: Wilson's 95% range on typed worked figures.
  it('gives the 95% Wilson range of a share, and none for nothing opened', () => {
    expect(bookedShare(0, 0)).toEqual({ opened: 0, booked: 0, rate: null, low: null, high: null });
    const half = bookedShare(100, 50);
    expect(half.rate).toBe(0.5);
    expect(half.low!).toBeCloseTo(0.4038, 3);
    expect(half.high!).toBeCloseTo(0.5962, 3);
  });

  // Intent: the founder sees only their own business's links.
  it('never counts another business’s links', async () => {
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Neighbour', clock);
    await page(await seedQuoteFixture(t.db, seeded.first, { handyman: sam, title: 'Ours' }), 'quote_opened');
    const before = await withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, new Date()));
    const other = await withBusiness(t.db, seeded.second, (scope) => founderBookings(scope, new Date()));
    expect(other.funnel.opened).toBe(0);
    expect(other.dimensions.every((d) => d.groups.length === 0)).toBe(true);
    expect(before.funnel.opened).toBeGreaterThan(0);
  });
});

describe('what a quote link keeps of what it was shown', () => {
  // Intent: HAO-611 piece 7 asks that each link saves the versions it was shown and the way booked.
  it('keeps the page-test variation on quote_opened, and the way and checkout on way_chosen', async () => {
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Record', clock);
    const quote = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, title: 'Record the link' });
    await page(quote, 'quote_opened');
    await page(quote, 'book_tapped');
    await pay(quote);
    const kept = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(
          sql`${schema.events.type} = 'quote_page.interaction' and ${schema.events.subjectId} = ${quote.versionId}`,
        ),
    );
    const named = (name: string) =>
      kept.map((row) => row.payload as Record<string, unknown>).find((p) => p.name === name)!;
    expect(named('quote_opened').variation).toEqual({
      page: 'price_first',
      defaultDay: 'preset',
      barTheme: 'dark',
      giftCard: 'shown',
    });
    expect(named('way_chosen')).toMatchObject({ way: 'pick_a_day', checkoutId: expect.any(String) });
    expect(named('paid')).not.toHaveProperty('way');
  });

  it('keeps the recipe and variant words it is given, and refuses anything that is not a closed word', async () => {
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Words', clock);
    const quote = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, title: 'Name the recipe' });
    const record = (shown: Record<string, string>, scope: BusinessScope) =>
      recordQuotePageInteraction(scope, {
        versionId: quote.versionId,
        name: 'quote_opened',
        detail: { shown } as never,
        variation: { page: 'express', defaultDay: 'preset', barTheme: 'dark', giftCard: 'shown' },
        by: systemActor('test'),
      });
    await withBusiness(t.db, seeded.first, (scope) =>
      record(
        { recipe: 'deadline_first', replyStyle: 'brief', screen: 'recap', followUp: 'urgent_hour' },
        scope,
      ),
    );
    const [row] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ payload: schema.events.payload })
        .from(schema.events)
        .where(
          sql`${schema.events.subjectId} = ${quote.versionId} and ${schema.events.type} = 'quote_page.interaction'`,
        ),
    );
    expect(row!.payload).toMatchObject({
      shown: { recipe: 'deadline_first', replyStyle: 'brief', screen: 'recap', followUp: 'urgent_hour' },
    });
    await expect(
      withBusiness(t.db, seeded.first, (scope) => record({ recipe: 'Hi Sam, 07700 900123' }, scope)),
    ).rejects.toThrow();
  });

  // Intent: the way is read from what the checkout was resolved to, never from what it charged.
  it('reads Priority from the priority tier, Let us pick from a flexible or relaxed choice, else Pick a day', () => {
    expect(wayOfChoice({ tier: 'priority', flexible: false })).toBe('priority');
    expect(wayOfChoice({ tier: 'relax', flexible: true })).toBe('let_us_pick');
    expect(wayOfChoice({ tier: 'pick_a_day', flexible: true })).toBe('let_us_pick');
    expect(wayOfChoice({ tier: 'flex', flexible: false })).toBe('pick_a_day');
    expect(wayOfChoice({ tier: null })).toBe('pick_a_day');
  });
});

describe('the switch for each page test', () => {
  // Intent: HAO-611 piece 7 asks for a switch to run each page test, through the one settings writer.
  it('turns a test on only with its own preview, and off again', async () => {
    const tests = { page: true, defaultDay: false, barTheme: false, giftCard: false };
    const on = { standardPage: 'price_first', ...tests } as const;
    const by = systemActor('test');
    await withBusiness(t.db, seeded.first, async (scope) => {
      const checkoutBefore = (await loadQuotePageConfig(scope)).checkout;
      const preview = await previewSettingEdit(scope, 'quote_page_tests', on);
      expect(preview.changes).toEqual([
        {
          label: 'Price-first page against the Express page and the earlier page',
          before: 'off',
          after: 'running',
        },
      ]);
      await expect(
        saveSettingEdit(scope, 'quote_page_tests', { edit: on, previewKey: 'not-the-preview', by }),
      ).rejects.toThrow();
      expect((await loadQuotePageConfig(scope)).experiments.page).toBe(false);
      await saveSettingEdit(scope, 'quote_page_tests', { edit: on, previewKey: preview.previewKey, by });
      const config = await loadQuotePageConfig(scope);
      expect(config.experiments).toEqual(tests);
      // The checkout the same setting holds is untouched.
      expect(config.checkout).toEqual(checkoutBefore);
    });
    const running = await withBusiness(t.db, seeded.first, (scope) => founderBookings(scope, new Date()));
    expect(running.tests.find((test) => test.test === 'page')!.running).toBe(true);
    // Only a link first opened after the switch counts under the test.
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam After', clock);
    const late = await seedQuoteFixture(t.db, seeded.first, { handyman: sam, title: 'After' });
    moment.at = new Date();
    await page(late, 'quote_opened');
    moment.at = clock;
    const after = await withBusiness(t.db, seeded.first, (scope) =>
      founderBookings(scope, new Date(Date.now() + 5 * MINUTE)),
    );
    // The link is split into one of the three arms: the earlier links are not counted at all.
    const arms = after.tests.find((test) => test.test === 'page')!.variants;
    expect(arms.map((arm) => arm.opened)).toEqual([1]);
    expect(['price_first', 'express', 'live']).toContain(arms[0]!.variant);
    expect(after.funnel.opened).toBeGreaterThan(1);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const off = { page: false, defaultDay: false, barTheme: false, giftCard: false };
      const edit = { standardPage: 'price_first', ...off } as const;
      const preview = await previewSettingEdit(scope, 'quote_page_tests', edit);
      await saveSettingEdit(scope, 'quote_page_tests', { edit, previewKey: preview.previewKey, by });
      expect((await loadQuotePageConfig(scope)).experiments).toEqual(off);
    });
  });

  // Intent: the quote page redesign may go ahead only if the founder can "switch back to the
  // original as a variation": the standard page is theirs to choose, beside the tests.
  it('switches every link back to the Express page as the standard page, and forward again', async () => {
    const off = { page: false, defaultDay: false, barTheme: false, giftCard: false };
    const by = systemActor('test');
    await withBusiness(t.db, seeded.first, async (scope) => {
      const before = await loadQuotePageConfig(scope);
      expect(before.standardPage).toBe('price_first');
      const back = { standardPage: 'express', ...off } as const;
      const preview = await previewSettingEdit(scope, 'quote_page_tests', back);
      expect(preview.changes).toEqual([
        { label: 'Standard page', before: 'Price-first page', after: 'Express page' },
      ]);
      expect(preview.notes).toContain(
        'Every open quote link shows the Express page the next time it is read, opened before or not.',
      );
      await saveSettingEdit(scope, 'quote_page_tests', { edit: back, previewKey: preview.previewKey, by });
      // Only the standard page moved: the tests and the checkout the same setting holds are as they were.
      expect(await loadQuotePageConfig(scope)).toEqual({ ...before, standardPage: 'express' });
      expect((await founderBookings(scope, new Date())).standardPage).toBe('express');

      const forward = { standardPage: 'price_first', ...off } as const;
      const again = await previewSettingEdit(scope, 'quote_page_tests', forward);
      expect(again.changes).toEqual([
        { label: 'Standard page', before: 'Express page', after: 'Price-first page' },
      ]);
      await saveSettingEdit(scope, 'quote_page_tests', { edit: forward, previewKey: again.previewKey, by });
      expect(await loadQuotePageConfig(scope)).toEqual(before);
    });
  });

  it('refuses a standard page that is not one of the three', async () => {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await expect(
        previewSettingEdit(scope, 'quote_page_tests', {
          standardPage: 'original',
          page: false,
          defaultDay: false,
          barTheme: false,
          giftCard: false,
        } as never),
      ).rejects.toThrow(/standardPage/);
      expect((await loadQuotePageConfig(scope)).standardPage).toBe('price_first');
    });
  });
});

describe('the switch and share for the tailoring test', () => {
  // Intent: HAO-1096 Part 1: the founder changes the share on Who books through the settings preview.
  it('switches on and sets the share only with its own preview, keeping the first switch-on moment', async () => {
    const by = systemActor('test');
    const on = { enabled: true, standardPercent: 50 };
    await withBusiness(t.db, seeded.second, async (scope) => {
      expect((await founderBookings(scope, new Date())).tailoring).toMatchObject({
        enabled: false,
        standardPercent: 50,
        since: null,
      });
      const preview = await previewSettingEdit(scope, 'tailoring', on);
      expect(preview.changes).toEqual([{ label: 'The test', before: 'off', after: 'on' }]);
      await expect(
        saveSettingEdit(scope, 'tailoring', { edit: on, previewKey: 'not-the-preview', by }),
      ).rejects.toThrow();
      expect((await founderBookings(scope, new Date())).tailoring.enabled).toBe(false);
      await saveSettingEdit(scope, 'tailoring', { edit: on, previewKey: preview.previewKey, by });
      const first = (await founderBookings(scope, new Date())).tailoring;
      expect(first).toMatchObject({ enabled: true, standardPercent: 50 });
      expect(first.since).not.toBeNull();

      const twenty = { enabled: true, standardPercent: 20 };
      const again = await previewSettingEdit(scope, 'tailoring', twenty);
      expect(again.changes).toEqual([
        { label: 'New customers who see the standard version', before: '50%', after: '20%' },
      ]);
      await saveSettingEdit(scope, 'tailoring', { edit: twenty, previewKey: again.previewKey, by });
      const second = (await founderBookings(scope, new Date())).tailoring;
      expect(second.standardPercent).toBe(20);
      expect(second.since).toBe(first.since);
    });
  });
});
