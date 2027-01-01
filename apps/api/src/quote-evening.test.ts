/** Evening visits on the quote page: offered on a business quote only, charged the frozen fee. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customerInputSequence, deliveryReported } from '@handy-os/comms';
import { createFakeProviders, withTwilioSuspended, type FakeProviders } from '@handy-os/comms/testing';
import { eq } from 'drizzle-orm';
import {
  QUOTE_PAGE_ROUTES,
  QuotePageView,
  arrivalWindowStartsIn,
  exceptionKey,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  caseFileOfJob,
  createCaseFile,
  recordCustomerPicture,
  recordPresentation,
  resolveException,
  saveQuotePresentation,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
  type FakePaymentProvider,
} from '@handy-os/money';
import {
  DEFAULT_COST_ASSUMPTIONS,
  DEFAULT_SERVICE_OPTIONS,
  dateRoutePayPence,
  setCostAssumptions,
  setQuotingSetting,
} from '@handy-os/quoting';
import {
  dayOnOffer,
  paidDayAskDied,
  feedPostView,
  postJobToFeed,
  releaseLead,
  setContractorProfile,
  vetHandyman,
} from '@handy-os/orchestration';
import { sendBookingReminder, sendJobAsk, setStandingDay, setTypedDay } from '@handy-os/scheduling';
import { seedFixtureHandyman, seedQuoteFixture, type QuoteFixture } from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const TEST = systemActor('test');
const EVENING_FEE = 2000;
const deps = { now: () => NOW };

let t: TestDatabase;
let business: SeededBusiness;
let handyman: string;
let routes: (request: Request) => Promise<Response>;
let payments: FakePaymentProvider;
/** The page's clock: a test moves it to be inside a visit's last 24 hours. */
let clock = NOW;
const SECRET = 'quote_presentation_test_only_secret';

beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  handyman = await seedFixtureHandyman(t.db, business, 'Sam Sample', NOW);
  // These tests prove the mechanics of charging, refunding and paying an evening at a fee below the
  // £25 paid window; the default fee has its own test below.
  await withBusiness(t.db, business, async (scope) => {
    await setQuotingSetting(scope, 'quoting.evening_fee_pence', EVENING_FEE, TEST);
    await setQuotingSetting(scope, 'quoting.evening_priority_fee_pence', EVENING_FEE, TEST);
  });
  payments = createFakePaymentProvider({ now: () => clock });
  routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    notices: { providers: createFakeProviders(), now: () => clock },
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: 'https://app.handy.example.invalid',
    now: () => clock,
  });
}, 120_000);
afterAll(() => t.close());

/** The page as the API sends it, held to the contract. */
async function view(token: string): Promise<QuotePageView> {
  const response = await routes(new Request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
}

const send = (
  route: 'checkout' | 'bookInstant' | 'price' | 'holdDateChange' | 'confirmDateChange' | 'pickDay',
  token: string,
  body: unknown,
) =>
  routes(
    new Request(`${API}${QUOTE_PAGE_ROUTES[route].replace(':token', token)}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  );

/** A paid two-hour window at a fixed price, or at its default with null. */
const setWindowPrice = (fixedPence: number | null) =>
  withBusiness(t.db, business, (scope) =>
    setQuotingSetting(
      scope,
      'quoting.service_options',
      fixedPence === null
        ? {}
        : { arrival_window: { ...DEFAULT_SERVICE_OPTIONS.arrival_window, fixedPence } },
      TEST,
    ),
  );

/**
 * A short job, so it fits the evening's 180 minutes: the longer line is cut to 30, which brings the
 * default fixture (two lines and a materials trip, 210 minutes) under it and trims the choice
 * fixture (three lines) likewise. The event guard is off for this one fixture edit.
 */
async function quoted(tiers = false, who: string = handyman) {
  const fixture = await seedQuoteFixture(t.db, business, {
    handyman: who,
    ...(tiers ? { choice: { explanation: 'A short job, all in one visit.', now: NOW } } : {}),
  });
  await t.admin(`set session_replication_role = replica`);
  await t.admin(`update quote_lines set minutes = 30 where quote_version_id = $1 and minutes = 90`, [
    fixture.versionId,
  ]);
  await t.admin(`set session_replication_role = origin`);
  return fixture;
}

/** Keep a picture of the job's property on the quote's version, the way the quote agent's lane does. */
async function setOutFor(fixture: QuoteFixture, property: [string, string]) {
  const { file, turn } = openConversation(
    { personId: business.parties.customer, text: property[1], at: NOW.toISOString() },
    { newId: (prefix) => (prefix === 'case' ? randomUUID() : `${prefix}_${randomUUID()}`) },
  );
  const refused = recordCustomerPicture(
    file,
    [
      {
        turnId: turn.id,
        dimension: 'property',
        value: property[0],
        quote: property[1],
        basis: 'said' as const,
        polarity: 'asserted' as const,
        speaker: 'customer' as const,
        message: 1,
      },
    ],
    deps,
  );
  expect(refused).toEqual([]);
  await withBusiness(t.db, business, async (scope) => {
    await createCaseFile(scope, {
      file,
      conversationId: business.conversationId,
      partyId: business.parties.customer,
      jobId: fixture.jobId,
      by: TEST,
    });
    const held = (await caseFileOfJob(scope, fixture.jobId))!;
    const key = `quote:${fixture.jobId}:evening`;
    recordPresentation(
      held.file,
      { purpose: 'quote', sourceTurnId: held.file.turns.at(-1)?.id ?? null, key },
      deps,
    );
    const receipt = held.file.context!.presentations!.find((r) => r.id === `presentation:${key}`)!;
    receipt.quoteVersionId = fixture.versionId;
    await saveQuotePresentation(scope, held, held.file, receipt, systemActor('quote-agent'));
  });
}

beforeAll(async () => {
  // His evenings open on Wednesdays: the evening is a saved switch of its own, off until set.
  for (const dayOfWeek of [3, 4, 5])
    await withBusiness(t.db, business, (scope) =>
      setStandingDay(
        scope,
        {
          partyId: handyman,
          dayOfWeek,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          evening: true,
          by: TEST,
        },
        new Date(NOW.getTime() - 1),
      ),
    );
});

const WEDNESDAY = '2026-10-07';
const EVENING_ASKED = { day: WEDNESDAY, slot: 'evening', paymentOption: 'deposit_then_balance' } as const;

// Intent (approved plan for evening booking, piece 2): a business customer can book Evening, 6pm to
// 9pm, for up to 180 minutes of work, at £20 more; nobody else is offered it.
describe('booking an evening on a business quote', () => {
  it('offers the evening and its fee on a business quote, and prices a visit at it', async () => {
    const fixture = await quoted();
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    const page = await view(fixture.token);
    expect(page.quote!.eveningFeePence).toBe(2000);
    expect(page.dates.find((d) => d.day === WEDNESDAY)?.slots).toContain('evening');

    const priceOf = async (slot: 'am' | 'evening') => {
      const response = await send('price', fixture.token, { declined: [], day: WEDNESDAY, slot });
      expect(response.status).toBe(200);
      return (await response.json()) as { totalPence: number; eveningPence?: number };
    };
    const daytime = await priceOf('am');
    const evening = await priceOf('evening');
    expect(evening.eveningPence).toBe(2000);
    expect(daytime.eveningPence ?? 0).toBe(0);
    // The step rounds the daytime price; the evening is that price plus the fee, never rounded with it.
    expect(evening.totalPence).toBe(daytime.totalPence + 2000);
  });

  it('books the evening and charges the fee once, on top of the quote', async () => {
    const fixture = await quoted();
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    const evening = await send('checkout', fixture.token, EVENING_ASKED);
    expect(evening.status).toBe(200);
    const [booking] = await t.admin(`select slot, status from bookings where job_id = $1`, [fixture.jobId]);
    expect(booking).toEqual({ slot: 'evening', status: 'held' });
    const [version] = await t.admin<{ pricing: { eveningFeePence: number; eveningChosen: unknown } }>(
      `select pricing from quote_versions where id = $1`,
      [fixture.versionId],
    );
    const charged = async (jobId: string) =>
      (
        await t.admin<{ lines: { category: string; grossPence: number }[] }>(
          `select lines from checkouts where job_id = $1`,
          [jobId],
        )
      )[0]!.lines;
    const total = (lines: { grossPence: number }[]) => lines.reduce((sum, line) => sum + line.grossPence, 0);
    const daytimeJob = await quoted();
    await setOutFor(daytimeJob, ['business_premises', 'It is for my shop.']);
    expect((await send('checkout', daytimeJob.token, { ...EVENING_ASKED, slot: 'am' })).status).toBe(200);
    const eveningLines = await charged(fixture.jobId);
    expect(total(eveningLines)).toBe(total(await charged(daytimeJob.jobId)) + 2000);
    expect(eveningLines.filter((line) => line.category === 'evening_fee')).toMatchObject([
      { grossPence: 2000 },
    ]);
    // Reopening the payment reads the separate £20 back from the charged lines.
    const reopened = await view(fixture.token);
    expect(reopened.checkout?.price).toMatchObject({ eveningPence: 2000 });
    const pricing = version!.pricing;
    expect(pricing.eveningFeePence).toBe(2000);
    expect(pricing.eveningChosen).toEqual({ feePence: 2000, vatPence: 333 });
  });

  // The fee readback does not depend on the charge matching a tier's lines in order: an extra among them
  // must not drop the separate £20 at checkout or on reopening.
  it('reads the separate fee back when a compatible extra is among the charged lines', async () => {
    const fixture = await quoted(true);
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    const before = await view(fixture.token);
    const priority = before.quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    const offered = before.serviceOptions ?? [];
    expect(offered.map((o) => o.option)).toContain('alarm_check');
    try {
      const started = await send('checkout', fixture.token, {
        ...EVENING_ASKED,
        tier: 'priority',
        day: THURSDAY,
        startWithinCancellationPeriod: true,
        options: ['alarm_check'],
      });
      expect([started.status, await started.clone().json()]).toEqual([200, expect.anything()]);
      const lines = (
        await t.admin<{ lines: { category: string; grossPence: number }[] }>(
          `select lines from checkouts where job_id = $1`,
          [fixture.jobId],
        )
      )[0]!.lines;
      expect(lines.filter((line) => line.category === 'evening_fee')).toMatchObject([{ grossPence: 2000 }]);
      expect(lines.length).toBeGreaterThan(2);
      const reopened = await view(fixture.token);
      expect(reopened.checkout).toMatchObject({ day: THURSDAY, slot: 'evening' });
      expect(reopened.checkout?.price).toMatchObject({
        tier: 'priority',
        eveningPence: 2000,
        premiumPence: priority.premiumPence,
      });
    } finally {
      // Frees the handyman's Thursday evening for the tests after this one, even if an assertion failed.
      await t.admin(`set session_replication_role = replica`);
      await t.admin(
        `update bookings set status = 'released', released_at = now(), released_reason = 'replaced' where job_id = $1`,
        [fixture.jobId],
      );
      await t.admin(`set session_replication_role = origin`);
    }
  });

  // The goal: a business customer books Evening on Pick a day and on Priority.
  it('books the evening under Priority, at its price plus the fee, and refuses it under Relax', async () => {
    const fixture = await quoted(true);
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    const page = await view(fixture.token);
    const priority = page.quote!.dateTiers.find((tier) => tier.tier === 'priority')!;
    expect(priority.days.find((day) => day.day === THURSDAY)?.slots).toContain('evening');

    const priced = await send('price', fixture.token, {
      declined: [],
      tier: 'priority',
      day: THURSDAY,
      slot: 'evening',
    });
    expect(priced.status).toBe(200);
    expect(await priced.json()).toMatchObject({
      totalPence: priority.totalPence + 2000,
      eveningPence: 2000,
      premiumPence: priority.premiumPence,
    });

    const ask = { tier: 'priority', day: THURSDAY, slot: 'evening', paymentOption: 'deposit_then_balance' };
    const booked = await send('checkout', fixture.token, { ...ask, startWithinCancellationPeriod: true });
    expect(booked.status).toBe(200);
    const [booking] = await t.admin(`select slot, status from bookings where job_id = $1`, [fixture.jobId]);
    expect(booking).toEqual({ slot: 'evening', status: 'held' });
    const [checkout] = await t.admin<{ lines: { category: string; grossPence: number }[] }>(
      `select lines from checkouts where job_id = $1`,
      [fixture.jobId],
    );
    expect(checkout!.lines.filter((line) => line.category === 'evening_fee')).toEqual([
      expect.objectContaining({ grossPence: 2000 }),
    ]);
    expect(checkout!.lines.reduce((sum, line) => sum + line.grossPence, 0)).toBe(priority.totalPence + 2000);

    // Frees the handyman's Thursday evening for the tests after this one.
    await t.admin(`set session_replication_role = replica`);
    await t.admin(
      `update bookings set status = 'released', released_at = now(), released_reason = 'replaced' where job_id = $1`,
      [fixture.jobId],
    );
    await t.admin(`set session_replication_role = origin`);

    // Relax names no day, so only the evening rule refuses it. Flex's daytime-only days are covered in date-tiers.test.ts.
    const refused = await send('checkout', fixture.token, {
      tier: 'relax',
      slot: 'evening',
      paymentOption: 'deposit_then_balance',
    });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'tier_unavailable' }]);
  });

  // Plan (HAO-454): an evening is open only where a handyman has it free, so one booked is gone for the next customer.
  it('offers an evening to no one else once the handyman holds it', async () => {
    const first = await quoted();
    await setOutFor(first, ['business_premises', 'It is for my shop.']);
    const second = await quoted();
    await setOutFor(second, ['business_premises', 'It is for my shop.']);
    const taken = '2026-10-21';
    const asked = { ...EVENING_ASKED, day: taken };
    expect((await view(second.token)).dates.find((d) => d.day === taken)?.slots).toContain('evening');
    expect((await send('checkout', first.token, asked)).status).toBe(200);

    expect((await view(second.token)).dates.find((d) => d.day === taken)?.slots ?? []).not.toContain(
      'evening',
    );
    const refused = await send('checkout', second.token, asked);
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'slot_unavailable' }]);
  });

  it('offers no evening on a version written before the fee was frozen', async () => {
    const fixture = await quoted();
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    await t.admin(`set session_replication_role = replica`);
    await t.admin(`update quote_versions set pricing = pricing - 'eveningFeePence' where id = $1`, [
      fixture.versionId,
    ]);
    await t.admin(`set session_replication_role = origin`);
    const page = await view(fixture.token);
    expect(page.quote!.eveningFeePence).toBeUndefined();
    expect(page.dates.flatMap((d) => d.slots)).not.toContain('evening');
    expect((await send('checkout', fixture.token, EVENING_ASKED)).status).toBe(409);
  });

  it('offers a homeowner no evening and refuses one asked for', async () => {
    const fixture = await quoted();
    await setOutFor(fixture, ['own_home', 'It is my home.']);
    const page = await view(fixture.token);
    expect(page.quote!.eveningFeePence).toBeUndefined();
    expect(page.dates.flatMap((d) => d.slots)).not.toContain('evening');
    const refused = await send('checkout', fixture.token, EVENING_ASKED);
    expect(refused.status).toBe(409);
    expect(await t.admin(`select 1 from bookings where job_id = $1`, [fixture.jobId])).toEqual([]);
  });
});

/** Frees a job's booked days so later tests find the same handyman's diary as they would alone, even after a failed assertion. */
async function freeDiary(jobId: string) {
  await t.admin(`set session_replication_role = replica`);
  await t.admin(
    `update bookings set status = 'released', confirmed_at = null, released_at = now(), released_reason = 'replaced' where job_id = $1`,
    [jobId],
  );
  await t.admin(`set session_replication_role = origin`);
}

/** Check out and pay for a booking, the provider's webhook and all. */
async function payFor(fixture: QuoteFixture, request: Record<string, unknown>) {
  const answer = await send('checkout', fixture.token, request);
  const started = (await answer.json()) as { payUrl: string };
  expect([answer.status, started.payUrl ? 'started' : started]).toEqual([200, 'started']);
  payments.settlePayment(started.payUrl.split('/').at(-1)!, clock);
  const [row] = await t.admin<{ provider_reference: string }>(
    `select provider_reference from checkouts where job_id = $1`,
    [fixture.jobId],
  );
  const delivery = payments.webhookFor(row!.provider_reference, SECRET, clock);
  const response = await routes(
    new Request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
  expect(response.status).toBe(200);
}

/** The extras the job's Feed post shows a handyman, read as he reads them: the Feed's own projection. */
async function feedExtras(jobId: string) {
  const [post] = await t.admin<{ id: string }>(
    `select id from feed_posts where job_id = $1 and kind = 'job'`,
    [jobId],
  );
  const seen = await withBusiness(t.db, business, (scope) =>
    feedPostView(scope, post!.id, { partyId: handyman, plays: true }, { store: memoryObjectStore() }),
  );
  return seen.extras?.map((extra) => extra.option) ?? [];
}

// What the handyman is paid for the evening: the frozen fee net of its VAT, read from the version
// the way the money screens read it.
const eveningPay = async (versionId: string) =>
  dateRoutePayPence(
    (await t.admin<{ pricing: unknown }>(`select pricing from quote_versions where id = $1`, [versionId]))[0]!
      .pricing,
  );

const THURSDAY = '2026-10-08';
const FRIDAY = '2026-10-09';

// Intent (the captain, 6 Dec 2026, on the review of piece 2): a booking moved after payment may switch
// between daytime and evening, and the £20 difference is charged or given back.
// Intent (the captain, 17 Dec 2026): an evening costs £65 more, for quotes written from now on. A quote
// written at £20 keeps its £20, and the handyman is paid the fee net of VAT either way.
describe('the default evening fee of £65', () => {
  const FRESH_EVENING = '2026-10-14';
  const clearFee = async () => {
    await t.admin(`set session_replication_role = replica`);
    await t.admin(`delete from settings where business_id = $1 and key like 'quoting.evening%fee_pence'`, [
      business.businessId,
    ]);
    await t.admin(`set session_replication_role = origin`);
  };

  it('charges £65 and pays him £54.17 on a new quote, and leaves a quote written at £20 as it was', async () => {
    const who = await seedFixtureHandyman(t.db, business, 'Eve Default', NOW);
    await withBusiness(t.db, business, (scope) =>
      setStandingDay(
        scope,
        {
          partyId: who,
          dayOfWeek: 3,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          evening: true,
          by: TEST,
        },
        new Date(NOW.getTime() - 1),
      ),
    );
    const older = await quoted(false, who);
    await clearFee();
    try {
      const fresh = await quoted(false, who);
      await setOutFor(older, ['business_premises', 'It is for my shop.']);
      await setOutFor(fresh, ['business_premises', 'It is for my shop.']);
      expect((await view(older.token)).quote!.eveningFeePence).toBe(2000);
      expect((await view(fresh.token)).quote!.eveningFeePence).toBe(6500);

      await payFor(fresh, { day: FRESH_EVENING, slot: 'evening', paymentOption: 'deposit_then_balance' });
      const invoice = await invoiceOf(fresh.jobId);
      expect(
        invoice.lines.filter((line) => line.category === 'evening_fee').map((l) => l.grossPence),
      ).toEqual([6500]);
      expect(await eveningPay(fresh.versionId)).toBe(5417);
    } finally {
      await withBusiness(t.db, business, async (scope) => {
        await setQuotingSetting(scope, 'quoting.evening_fee_pence', EVENING_FEE, TEST);
        await setQuotingSetting(scope, 'quoting.evening_priority_fee_pence', EVENING_FEE, TEST);
      });
    }
  });
});

// Intent (the captain, 17 Dec 2026, "65 for the lowest type of booking and potentially 120 for a priority
// late night"): an evening booked as Priority costs £120, its premium on top; Pick a day stays at £65. A
// quote written before the Priority fee was kept charges its one fee under Priority too.
describe('the Priority evening fee of £120', () => {
  const PRIORITY_DAY = '2026-10-07';
  const reset = async () => {
    await t.admin(`set session_replication_role = replica`);
    await t.admin(`delete from settings where business_id = $1 and key like 'quoting.evening%fee_pence'`, [
      business.businessId,
    ]);
    await t.admin(`set session_replication_role = origin`);
  };
  const restore = () =>
    withBusiness(t.db, business, async (scope) => {
      await setQuotingSetting(scope, 'quoting.evening_fee_pence', EVENING_FEE, TEST);
      await setQuotingSetting(scope, 'quoting.evening_priority_fee_pence', EVENING_FEE, TEST);
    });
  const priced = async (token: string, tier: string, day: string) =>
    (await (await send('price', token, { declined: [], tier, day, slot: 'evening' })).json()) as {
      eveningPence?: number;
    };

  async function fresh() {
    const who = await seedFixtureHandyman(t.db, business, 'Eve Priority', NOW);
    await withBusiness(t.db, business, (scope) =>
      setStandingDay(
        scope,
        {
          partyId: who,
          dayOfWeek: 3,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          evening: true,
          by: TEST,
        },
        new Date(NOW.getTime() - 1),
      ),
    );
    await reset();
    const fixture = await quoted(true, who);
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    return fixture;
  }

  it('charges £120 for a Priority evening, pays him £100 net of VAT, and shows both fees on the page', async () => {
    try {
      const fixture = await fresh();
      const quote = (await view(fixture.token)).quote!;
      expect([quote.eveningFeePence, quote.eveningPriorityFeePence]).toEqual([6500, 12000]);
      expect((await priced(fixture.token, 'priority', PRIORITY_DAY)).eveningPence).toBe(12000);
      await payFor(fixture, {
        tier: 'priority',
        day: PRIORITY_DAY,
        slot: 'evening',
        paymentOption: 'deposit_then_balance',
        startWithinCancellationPeriod: true,
      });
      const invoice = await invoiceOf(fixture.jobId);
      expect(
        invoice.lines.filter((line) => line.category === 'evening_fee').map((l) => l.grossPence),
      ).toEqual([12000]);
      expect(await eveningPay(fixture.versionId)).toBe(10000);
    } finally {
      await restore();
    }
  });

  /** Handy's price: the lead is released, and the handyman is vetted and near the property, so he still fits the job. */
  async function unname(fixture: QuoteFixture) {
    const who = (
      await t.admin(
        `select contractor_party_id as id from assignments where job_id = $1 and released_at is null`,
        [fixture.jobId],
      )
    )[0]!.id as string;
    await withBusiness(t.db, business, (scope) => releaseLead(scope, fixture.jobId, TEST, NOW, 'moved'));
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx
        .update(schema.properties)
        .set({ latitude: 52.9268, longitude: -1.2152, locationSource: 'postcode', postcode: 'NG9 1AA' })
        .where(eq(schema.properties.id, business.propertyId));
      await appendEvent(scope, {
        type: 'property.address_recorded',
        actor: TEST,
        subjectId: business.propertyId,
        payload: {},
        idempotencyKey: `evening:property:${fixture.jobId}`,
      });
      await setContractorProfile(
        scope,
        {
          partyId: who,
          skills: ['plumbing', 'shelving', 'plumbing_minor', 'silicone_sealant', 'door_fitting', 'general'],
          radiusMiles: 10,
          base: { latitude: 52.9268, longitude: -1.2152 },
          by: TEST,
        },
        new Date(NOW.getTime() + 1),
      );
      await vetHandyman(scope, { partyId: who, approved: true, insuredUntil: '2027-11-01', by: TEST }, NOW);
    });
  }

  // Review of HAO-469 (captain's choice): a Priority evening needs a named handyman, so Handy's price,
  // where no handyman holds the job, offers and prices none, while Pick a Day keeps its evening.
  it('offers and prices no Priority evening where no handyman is named, and keeps Pick a day’s', async () => {
    try {
      const fixture = await fresh();
      const named = (await view(fixture.token)).quote!.dateTiers;
      const eveningDays = (tier: string) =>
        named.find((x) => x.tier === tier)?.days.filter((d) => d.slots.includes('evening')) ?? [];
      expect(eveningDays('priority').length).toBeGreaterThan(0);
      await unname(fixture);
      const open = (await view(fixture.token)).quote!.dateTiers;
      const unnamed = (tier: string) =>
        open.find((x) => x.tier === tier)?.days.filter((d) => d.slots.includes('evening')) ?? [];
      expect(unnamed('priority')).toEqual([]);
      expect(unnamed('pick_a_day').length).toBeGreaterThan(0);
      const refused = await send('price', fixture.token, {
        declined: [],
        tier: 'priority',
        day: PRIORITY_DAY,
        slot: 'evening',
      });
      expect([refused.status, await refused.json()]).toEqual([409, { error: 'tier_unavailable' }]);
      // Repricing an ordinary choice still succeeds, with the same offers.
      const repriced = await send('price', fixture.token, { declined: [] });
      expect(repriced.status).toBe(200);
      const again = ((await repriced.json()) as { dateTiers: typeof open }).dateTiers;
      expect(again.find((x) => x.tier === 'priority')?.days.some((d) => d.slots.includes('evening'))).toBe(
        false,
      );
      expect(again.find((x) => x.tier === 'pick_a_day')?.days.some((d) => d.slots.includes('evening'))).toBe(
        true,
      );
      // Handy's price books the first available handyman through its own route, which refuses the slot
      // itself (a plain checkout would answer quote_changed first): nothing is claimed, held or taken.
      const sold = await send('bookInstant', fixture.token, {
        tier: 'priority',
        slot: 'evening',
        paymentOption: 'deposit_then_balance',
        startWithinCancellationPeriod: true,
      });
      expect([sold.status, await sold.json()]).toEqual([409, { error: 'tier_unavailable' }]);
      expect(await t.admin(`select 1 from bookings where job_id = $1`, [fixture.jobId])).toEqual([]);
      expect(await t.admin(`select 1 from job_claims where job_id = $1`, [fixture.jobId])).toEqual([]);
      expect(await t.admin(`select 1 from checkouts where job_id = $1`, [fixture.jobId])).toEqual([]);
    } finally {
      await restore();
    }
  });

  it('charges the one fee under Priority on a quote written before the Priority fee was kept', async () => {
    try {
      const fixture = await fresh();
      await t.admin(`set session_replication_role = replica`);
      await t.admin(`update quote_versions set pricing = pricing - 'eveningPriorityFeePence' where id = $1`, [
        fixture.versionId,
      ]);
      await t.admin(`set session_replication_role = origin`);
      expect((await view(fixture.token)).quote!.eveningPriorityFeePence).toBe(6500);
      expect((await priced(fixture.token, 'priority', PRIORITY_DAY)).eveningPence).toBe(6500);
    } finally {
      await restore();
    }
  });
});

// Review finding F65-floor-offer (HAO-469, the captain's £65 evening fee): the fee that cleared the
// contribution floor at £20 can fail it at £65, so a customer who declines a job is offered no Evening
// that the price route would then refuse. The two provider fixed costs are worked out on this fixture:
// at £30 every evening clears the floor; at £35 a £65 Pick a Day evening does not (nor an untiered one
// at £6), while the daytime visit and Priority's evening still do.
describe('the evening offered once a customer declines a job, at the £65 default fee', () => {
  const PRIORITY_DAY = '2026-10-07';
  const PICK_A_DAY = '2026-10-14';
  type Reading = {
    totalPence?: number;
    needsConfirmation?: true;
    dates?: { day: string; slots: string[] }[];
    dateTiers?: { tier: string; days: { day: string; slots: string[] }[] }[];
  };
  const fixedCost = (pence: number, version: number) =>
    withBusiness(t.db, business, (scope) =>
      setCostAssumptions(scope, { ...DEFAULT_COST_ASSUMPTIONS, version, providerFixedPence: pence }, TEST),
    );
  const reading = async (token: string, body: Record<string, unknown>) =>
    (await (await send('price', token, body)).json()) as Reading;
  const slotsOn = (days: { day: string; slots: string[] }[] | undefined, day: string) =>
    days?.find((d) => d.day === day)?.slots;

  async function freshAtDefault(tiers: boolean) {
    const who = await seedFixtureHandyman(t.db, business, 'Eve Floor', NOW);
    await withBusiness(t.db, business, (scope) =>
      setStandingDay(
        scope,
        {
          partyId: who,
          dayOfWeek: 3,
          startTime: '09:00',
          endTime: '18:00',
          isActive: true,
          evening: true,
          by: TEST,
        },
        new Date(NOW.getTime() - 1),
      ),
    );
    await t.admin(`set session_replication_role = replica`);
    await t.admin(`delete from settings where business_id = $1 and key like 'quoting.evening%fee_pence'`, [
      business.businessId,
    ]);
    await t.admin(`set session_replication_role = origin`);
    const fixture = await quoted(tiers, who);
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    return { fixture, declined: [(await view(fixture.token)).quote!.lines[0]!.key] };
  }
  const restore = async () => {
    await fixedCost(DEFAULT_COST_ASSUMPTIONS.providerFixedPence, 90);
    await withBusiness(t.db, business, async (scope) => {
      await setQuotingSetting(scope, 'quoting.evening_fee_pence', EVENING_FEE, TEST);
      await setQuotingSetting(scope, 'quoting.evening_priority_fee_pence', EVENING_FEE, TEST);
    });
  };

  it('keeps Priority and the daytime visit, and drops the Pick a Day evening the floor refuses', async () => {
    const { fixture, declined } = await freshAtDefault(true);
    try {
      const evening = (tier: string, day: string) =>
        reading(fixture.token, { declined, tier, day, slot: 'evening' });
      await fixedCost(3000, 10);
      const clear = await evening('pick_a_day', PICK_A_DAY);
      expect(clear.totalPence).toBeGreaterThan(0);
      expect(slotsOn(clear.dates, PICK_A_DAY)).toContain('evening');
      expect(
        slotsOn(clear.dateTiers!.find((tier) => tier.tier === 'pick_a_day')!.days, PICK_A_DAY),
      ).toContain('evening');

      await fixedCost(3500, 11);
      expect((await evening('pick_a_day', PICK_A_DAY)).needsConfirmation).toBe(true);
      const daytime = await reading(fixture.token, {
        declined,
        tier: 'pick_a_day',
        day: PICK_A_DAY,
        slot: 'am',
      });
      expect(daytime.totalPence).toBeGreaterThan(0);
      expect(slotsOn(daytime.dates, PICK_A_DAY)).toEqual(['am', 'pm']);
      expect(
        slotsOn(daytime.dateTiers!.find((tier) => tier.tier === 'pick_a_day')!.days, PICK_A_DAY),
      ).toEqual(['am', 'pm']);
      // Priority's evening clears the floor at the same cost, so it stays on offer and sells.
      expect(
        slotsOn(daytime.dateTiers!.find((tier) => tier.tier === 'priority')!.days, PRIORITY_DAY),
      ).toContain('evening');
      expect(slotsOn(daytime.dates, PRIORITY_DAY)).toContain('evening');
      expect((await evening('priority', PRIORITY_DAY)).totalPence).toBeGreaterThan(0);
    } finally {
      await restore();
    }
  });

  it('drops the evening from the dates of a quote with no tiers when the floor refuses it', async () => {
    const { fixture, declined } = await freshAtDefault(false);
    try {
      await fixedCost(0, 20);
      const clear = await reading(fixture.token, { declined, day: PICK_A_DAY, slot: 'evening' });
      expect(clear.totalPence).toBeGreaterThan(0);
      expect(slotsOn(clear.dates, PICK_A_DAY)).toContain('evening');

      await fixedCost(600, 21);
      expect(
        (await reading(fixture.token, { declined, day: PICK_A_DAY, slot: 'evening' })).needsConfirmation,
      ).toBe(true);
      const daytime = await reading(fixture.token, { declined, day: PICK_A_DAY, slot: 'am' });
      expect(daytime.totalPence).toBeGreaterThan(0);
      expect(slotsOn(daytime.dates, PICK_A_DAY)).toEqual(['am', 'pm']);
    } finally {
      await restore();
    }
  });
});

describe('moving a paid booking between daytime and evening', () => {
  const lines = async (jobId: string) =>
    (
      await t.admin<{
        lines: { category: string; grossPence: number; option?: string }[];
        total_gross_pence: number;
      }>(`select lines, total_gross_pence from invoices where job_id = $1`, [jobId])
    )[0]!;
  const evenings = (invoice: { lines: { category: string }[] }) =>
    invoice.lines.filter((line) => line.category === 'evening_fee').length;
  const chosen = async (versionId: string) =>
    (
      await t.admin<{ chosen: unknown }>(
        `select pricing->'eveningChosen' as chosen from quote_versions where id = $1`,
        [versionId],
      )
    )[0]!.chosen;
  const move = async (token: string, to: { day: string; slot: string }, accepted: Record<string, number>) => {
    const held = (await (await send('holdDateChange', token, to)).json()) as {
      changeId: string;
      eveningPence?: number;
    };
    return {
      held,
      response: await send('confirmDateChange', token, { changeId: held.changeId, ...accepted }),
    };
  };

  it('refunds the fee going to daytime, and charges it again going back to an evening', async () => {
    const fixture = await quoted();
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    await payFor(fixture, { ...EVENING_ASKED, day: THURSDAY });
    const paidTotal = (await lines(fixture.jobId)).total_gross_pence;
    expect(evenings(await lines(fixture.jobId))).toBe(1);
    expect(await eveningPay(fixture.versionId)).toBe(1667);

    // Out of the evening: the fee comes off, and the customer must say yes to that figure.
    const stale = await move(fixture.token, { day: FRIDAY, slot: 'am' }, { acceptedFeePence: 0 });
    expect(stale.held.eveningPence).toBe(-2000);
    expect(stale.response.status).toBe(409);
    const out = await move(
      fixture.token,
      { day: FRIDAY, slot: 'am' },
      { acceptedFeePence: 0, acceptedEveningPence: -2000 },
    );
    expect(out.response.status).toBe(200);
    expect(await chosen(fixture.versionId)).toBeNull();
    expect(await eveningPay(fixture.versionId)).toBe(0);
    const daytime = await lines(fixture.jobId);
    expect([evenings(daytime), daytime.total_gross_pence]).toEqual([0, paidTotal - 2000]);

    // Back into an evening: the frozen fee is charged and his pay carries it again.
    const back = await move(
      fixture.token,
      { day: FRIDAY, slot: 'evening' },
      { acceptedFeePence: 0, acceptedEveningPence: 2000 },
    );
    expect(back.held.eveningPence).toBe(2000);
    expect(back.response.status).toBe(200);
    expect(await chosen(fixture.versionId)).toEqual({ feePence: 2000, vatPence: 333 });
    expect(await eveningPay(fixture.versionId)).toBe(1667);
    const evening = await lines(fixture.jobId);
    expect([evenings(evening), evening.total_gross_pence]).toEqual([1, paidTotal]);
  });

  // Intent (the captain, 16 Dec 2026): a booking with a paid two-hour window may move into an evening
  // by agreement; the window ends, comes off the invoice, and the £20 evening difference is separate.
  it('moves a paid arrival window into an evening only when the customer agrees to give it up', async () => {
    const fixture = await quoted(true);
    try {
      await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
      await withBusiness(t.db, business, (scope) => postJobToFeed(scope, fixture.jobId, NOW));
      const offered = (await view(fixture.token)).quote!.dateTiers.find(
        (tier) => tier.tier === 'pick_a_day',
      )!;
      const day = offered.days.find((candidate) => candidate.slots.includes('am'))!;
      await payFor(fixture, {
        paymentOption: 'deposit_then_balance',
        day: day.day,
        slot: 'am',
        options: ['arrival_window'],
        arrivalWindow: arrivalWindowStartsIn('am')[0],
      });
      const paidTotal = (await lines(fixture.jobId)).total_gross_pence;
      // The Feed tells a handyman of the paid window, as a post that was made before she paid.
      expect(await feedExtras(fixture.jobId)).toEqual(['arrival_window']);
      const told = async () =>
        (
          await t.admin<{ arrival: { kind: string } }>(`select arrival from checkouts where job_id = $1`, [
            fixture.jobId,
          ])
        )[0]!.arrival.kind;
      expect(await told()).toBe('window');

      // Any evening the page offers her now, not one an earlier test left taken.
      const target = (await view(fixture.token)).dates.find((d) => d.slots.includes('evening'))!;
      const to = { day: target.day, slot: 'evening' };
      const holding = await send('holdDateChange', fixture.token, to);
      expect(holding.status).toBe(200);
      const held = (await holding.json()) as {
        changeId: string;
        eveningPence?: number;
        windowPence?: number;
      };
      expect(held.eveningPence).toBe(2000);
      // The window's price on the price list, £15, paid with the deposit and undiscounted.
      expect(held.windowPence).toBe(1500);
      const confirm = (accepted: Record<string, number>) =>
        send('confirmDateChange', fixture.token, {
          changeId: held.changeId,
          acceptedFeePence: 0,
          ...accepted,
        });
      // Agreeing to the £20 alone is not agreeing to lose the window.
      expect((await confirm({ acceptedEveningPence: 2000 })).status).toBe(409);
      expect(await told()).toBe('window');

      expect(
        (await confirm({ acceptedEveningPence: 2000, acceptedWindowPence: held.windowPence! })).status,
      ).toBe(200);
      expect(await told()).toBe('part');
      expect(await eveningPay(fixture.versionId)).toBe(1667);
      // Nor does the handyman's Feed keep the ended window among the job's extras.
      expect(await feedExtras(fixture.jobId)).toEqual([]);
      const moved = await lines(fixture.jobId);
      expect(moved.total_gross_pence).toBe(paidTotal - 1500 + 2000);
      expect(evenings(moved)).toBe(1);
      // The accepted page states what the invoice comes to: the old window is not listed as her work,
      // and its price is the invoice's, the £20 evening visit in it.
      const page = (await view(fixture.token)).quote!;
      expect(page.lines.filter((line) => /arrival window/i.test(line.description))).toEqual([]);
      expect(page.totalPence).toBe(moved.total_gross_pence);

      // The day-before reminder, produced for real through the sender's stand-in, tells her the
      // evening's hours, not the two-hour window she gave up.
      const [booking] = await t.admin<{ id: string }>(
        `select id from bookings where job_id = $1 and status = 'confirmed' and $2::date = any(days)`,
        [fixture.jobId, target.day],
      );
      const providers = createFakeProviders(randomUUID());
      const eveBefore = new Date(`${target.day}T12:00:00Z`);
      eveBefore.setUTCDate(eveBefore.getUTCDate() - 1);
      const reminded = await sendBookingReminder(
        t.db,
        { businessId: business.businessId },
        { bookingId: booking!.id, day: target.day },
        { providers, now: () => eveBefore },
      );
      expect(reminded).toBe('sent');
      expect(providers.messaging.sent.map((message) => message.body).join('\n')).toMatch(
        /a reminder that you're booked with .* tomorrow, .*, arriving between 6pm and 9pm\./,
      );
    } finally {
      await freeDiary(fixture.jobId);
    }
  });

  const openRefunds = (jobId: string) =>
    t.admin<{ amount: number; reason: string }>(
      `select (context->>'amountPence')::int as amount, reason from exceptions
       where job_id = $1 and kind = 'refund' and resolved_at is null`,
      [jobId],
    );

  /** A paid-in-full evening booking, left for daytime inside 24 hours: the £15 late fee applies. */
  async function leftEveningInsideADay() {
    const fixture = await quoted();
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    await payFor(fixture, { ...EVENING_ASKED, day: THURSDAY, paymentOption: 'pay_in_full' });
    const taken = (await lines(fixture.jobId)).total_gross_pence;
    clock = new Date('2026-10-08T09:00:00Z');
    const out = await move(
      fixture.token,
      { day: '2026-10-14', slot: 'am' },
      { acceptedFeePence: 1500, acceptedEveningPence: -2000 },
    );
    expect(out.response.status).toBe(200);
    return { fixture, taken };
  }

  // The reviewer's finding on the refund path: a customer who paid in full and leaves an evening inside
  // 24 hours owes nothing, and Ben is asked to refund only what the late fee leaves of the fee paid.
  it('leaves nothing owed when a paid-in-full customer leaves an evening inside 24 hours, and withdraws the refund on a move back', async () => {
    try {
      const { fixture, taken } = await leftEveningInsideADay();
      const left = await lines(fixture.jobId);
      expect(left.total_gross_pence).toBe(taken);
      // The £20 paid for the evening, less the £15 late fee, less the 60p pay-in-full discount that
      // the invoice carries on this job.
      expect(await openRefunds(fixture.jobId)).toEqual([{ amount: 440, reason: 'overcharged' }]);
      // Paid in full takes 3% off each line: the page states the invoice's total, never the checkout's.
      expect((await view(fixture.token)).quote!.totalPence).toBe(left.total_gross_pence);

      const back = await move(
        fixture.token,
        { day: '2026-10-15', slot: 'evening' },
        { acceptedFeePence: 0, acceptedEveningPence: 2000 },
      );
      expect(back.response.status).toBe(200);
      expect(await openRefunds(fixture.jobId)).toEqual([]);
      // Nothing was given back, so the evening is paid as before and the £15 late fee is owed. Paying
      // in full took 3% (60p) off the £20 fee, which a move back charges in full.
      expect((await lines(fixture.jobId)).total_gross_pence).toBe(taken + 1500 + 60);
    } finally {
      clock = NOW;
    }
  });

  // The reviewer's finding on a refund already with the payment provider: the card stays open for the
  // provider's confirmation, and what it will pay out counts as given back.
  it('charges the evening again over a refund still with the provider, and leaves its card open', async () => {
    try {
      const { fixture, taken } = await leftEveningInsideADay();
      await t.admin(`set session_replication_role = replica`);
      await t.admin(
        `update exceptions set context = context || '{"pendingPence": 440}'::jsonb
         where job_id = $1 and kind = 'refund'`,
        [fixture.jobId],
      );
      await t.admin(`set session_replication_role = origin`);
      const back = await move(
        fixture.token,
        { day: '2026-11-05', slot: 'evening' },
        { acceptedFeePence: 0, acceptedEveningPence: 2000 },
      );
      expect(back.response.status).toBe(200);
      expect(await openRefunds(fixture.jobId)).toHaveLength(1);
      expect((await lines(fixture.jobId)).total_gross_pence).toBe(taken + 2000);
    } finally {
      clock = NOW;
    }
  });

  // Ben's refund is a ledger entry that no payment shows: a later evening charges the fee again, and a
  // second move out refunds nothing more.
  it('charges the evening again after Ben refunded it, and refunds nothing twice', async () => {
    try {
      const { fixture, taken } = await leftEveningInsideADay();
      await t.admin(`set session_replication_role = replica`);
      await t.admin(
        `update exceptions set resolved_at = now(), resolution = 'refunded', resolved_by = 'system:test'
         where job_id = $1 and kind = 'refund'`,
        [fixture.jobId],
      );
      await t.admin(`set session_replication_role = origin`);

      const back = await move(
        fixture.token,
        { day: '2026-10-22', slot: 'evening' },
        { acceptedFeePence: 0, acceptedEveningPence: 2000 },
      );
      expect(back.response.status).toBe(200);
      // The customer has had £4.40 back and the evening is booked again at £20: £20 is owed.
      expect((await lines(fixture.jobId)).total_gross_pence).toBe(taken + 2000);

      const again = await move(
        fixture.token,
        { day: '2026-10-28', slot: 'am' },
        { acceptedFeePence: 0, acceptedEveningPence: -2000 },
      );
      expect(again.response.status).toBe(200);
      expect(await openRefunds(fixture.jobId)).toEqual([]);
      expect((await lines(fixture.jobId)).total_gross_pence).toBe(taken);
    } finally {
      clock = NOW;
    }
  });

  // The captain, 6 Dec 2026, on the paid-day picker: evenings are offered to everyone there, and an
  // evening she did not pay for needs her agreeing to its £20 first.
  it('offers a paid customer with no day an evening, and adds its fee once she agrees', async () => {
    const wednesday = '2026-10-29';
    const fixture = await quoted();
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    const webhook = async (reference: string) => {
      const delivery = payments.webhookFor(reference, SECRET, clock);
      return routes(
        new Request(`${API}/webhooks/payments/${business.businessId}`, {
          method: 'POST',
          body: delivery.rawBody,
          headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
        }),
      );
    };
    const ask = { day: wednesday, slot: 'am', paymentOption: 'deposit_then_balance' } as const;
    const first = (await (await send('checkout', fixture.token, ask)).json()) as { payUrl: string };
    const referenceOf = (url: string) => url.split('/').at(-1)!;
    try {
      clock = new Date(NOW.getTime() + 21 * 60_000);
      // Another customer takes her morning while her payment is on its way.
      const other = await quoted();
      const quick = (await (await send('checkout', other.token, ask)).json()) as { payUrl: string };
      payments.settlePayment(referenceOf(quick.payUrl), new Date(NOW.getTime() + 22 * 60_000));
      clock = new Date(NOW.getTime() + 23 * 60_000);
      await webhook(referenceOf(quick.payUrl));
      payments.settlePayment(referenceOf(first.payUrl), new Date(NOW.getTime() + 19.5 * 60_000));
      clock = new Date(NOW.getTime() + 25 * 60_000);
      await webhook(referenceOf(first.payUrl));

      const page = await view(fixture.token);
      expect(page.pickDay).toBe(true);
      expect(page.pickDayEvening).toEqual({ chargePence: 2000, refundPence: 0 });
      expect(page.dates.find((d) => d.day === '2026-10-30')?.slots).toContain('evening');
      const evening = { day: '2026-10-30', slot: 'evening' };

      const unagreed = await send('pickDay', fixture.token, evening);
      expect([unagreed.status, await unagreed.json()]).toEqual([409, { error: 'date_change_fee_changed' }]);
      const before = (await lines(fixture.jobId)).total_gross_pence;
      const agreed = await send('pickDay', fixture.token, { ...evening, acceptedEveningPence: 2000 });
      expect(agreed.status).toBe(200);
      const after = await lines(fixture.jobId);
      expect([evenings(after), after.total_gross_pence]).toEqual([1, before + 2000]);
      expect(await chosen(fixture.versionId)).toEqual({ feePence: 2000, vatPence: 333 });
    } finally {
      clock = NOW;
    }
  });

  /**
   * A customer pays in full for a morning with a two-hour arrival window while another customer's
   * payment takes that morning first, so hers lands with no day and Ben's card for a paid job with no
   * date is open. The page's clock is left 25 minutes on; the caller sets it back.
   */
  async function paidWindowWithNoDay() {
    const fixture = await quoted(true);
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    await withBusiness(t.db, business, (scope) => postJobToFeed(scope, fixture.jobId, NOW));
    const offered = (await view(fixture.token)).quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!;
    const day = offered.days.find((candidate) => candidate.slots.includes('am'))!;
    const ask = { day: day.day, slot: 'am', paymentOption: 'pay_in_full' } as const;
    const firstAnswer = await send('checkout', fixture.token, {
      ...ask,
      options: ['arrival_window'],
      arrivalWindow: arrivalWindowStartsIn('am')[0],
    });
    expect(firstAnswer.status).toBe(200);
    const first = (await firstAnswer.json()) as { payUrl: string };
    const referenceOf = (url: string) => url.split('/').at(-1)!;
    clock = new Date(NOW.getTime() + 21 * 60_000);
    const other = await quoted(true);
    const quickAnswer = await send('checkout', other.token, {
      ...ask,
      paymentOption: 'deposit_then_balance',
    });
    expect(quickAnswer.status).toBe(200);
    const quick = (await quickAnswer.json()) as { payUrl: string };
    payments.settlePayment(referenceOf(quick.payUrl), new Date(NOW.getTime() + 22 * 60_000));
    clock = new Date(NOW.getTime() + 23 * 60_000);
    expect((await settleWebhook(referenceOf(quick.payUrl))).status).toBe(200);
    payments.settlePayment(referenceOf(first.payUrl), new Date(NOW.getTime() + 19.5 * 60_000));
    clock = new Date(NOW.getTime() + 25 * 60_000);
    expect((await settleWebhook(referenceOf(first.payUrl))).status).toBe(200);
    expect(
      await t.admin(`select 1 from bookings where job_id = $1 and status = 'confirmed'`, [fixture.jobId]),
    ).toEqual([]);
    return fixture;
  }
  const windowLine = (invoice: { lines: { option?: string; grossPence: number }[] }) =>
    invoice.lines.filter((line) => line.option === 'arrival_window');

  // The captain, 16 Dec 2026: a paid two-hour window is daytime-only, so an evening ends it with the
  // customer's agreement, on this route as on a change of date. Paid in full, the window was discounted
  // with every other line: it is that amount, found by its option, that comes off.
  for (const fee of [EVENING_FEE, 6500])
    it(`ends a paid arrival window when a customer with no day picks an evening, as she agrees, at a £${fee / 100} fee`, async () => {
      await withBusiness(t.db, business, (scope) =>
        setQuotingSetting(scope, 'quoting.evening_fee_pence', fee, TEST),
      );
      let jobId: string | undefined;
      try {
        const fixture = await paidWindowWithNoDay();
        jobId = fixture.jobId;
        const paid = await lines(fixture.jobId);
        // Paid in full, the £15 window carries its share of the discount.
        expect(windowLine(paid).map((line) => line.grossPence)).toEqual([1455]);
        expect(await feedExtras(fixture.jobId)).toEqual(['arrival_window']);

        const page = await view(fixture.token);
        expect(page.pickDayEvening).toMatchObject({ chargePence: fee, windowPence: 1455 });
        const evening = await view(fixture.token).then(
          (v) => v.dates.find((d) => d.slots.includes('evening'))!.day,
        );
        const choice = { day: evening, slot: 'evening' };
        for (const partial of [{ acceptedEveningPence: fee }, { acceptedWindowPence: 1455 }]) {
          const refused = await send('pickDay', fixture.token, { ...choice, ...partial });
          expect([refused.status, await refused.json()]).toEqual([409, { error: 'date_change_fee_changed' }]);
        }
        const agreed = await send('pickDay', fixture.token, {
          ...choice,
          acceptedEveningPence: fee,
          acceptedWindowPence: 1455,
        });
        expect(agreed.status).toBe(200);
        const after = await lines(fixture.jobId);
        expect(windowLine(after)).toEqual([]);
        expect(after.lines.length).toBe(paid.lines.length - 1 + 1);
        expect(after.total_gross_pence).toBe(paid.total_gross_pence - 1455 + fee);
        const [checkout] = await t.admin<{ arrival: { kind: string } }>(
          `select arrival from checkouts where job_id = $1`,
          [fixture.jobId],
        );
        expect(checkout!.arrival.kind).toBe('part');
        expect(await feedExtras(fixture.jobId)).toEqual([]);
      } finally {
        clock = NOW;
        if (jobId) await freeDiary(jobId);
        await withBusiness(t.db, business, (scope) =>
          setQuotingSetting(scope, 'quoting.evening_fee_pence', EVENING_FEE, TEST),
        );
      }
    });

  /** Her picker as the booking skill's ask leaves it: open, free, with no evening. */
  const expectFree = (page: QuotePageView) => {
    expect([page.pickDay, page.pickDayEvening]).toEqual([true, undefined]);
    expect(page.dates.length).toBeGreaterThan(0);
    expect(page.dates.filter((date) => date.slots.includes('evening'))).toEqual([]);
  };

  /**
   * The later release's ask for her lost day, asked instead of Ben's card: queued under its key, free
   * on her link while it waits with no try made, sent through the one gate on `providers` under the
   * same key, and its job ended `as`.
   */
  async function askedBeforeRollback(
    { jobId, token }: QuoteFixture,
    providers: FakeProviders,
    as: 'done' | 'dead',
  ) {
    const card = exceptionKey.paidWithoutDate(jobId);
    await withBusiness(t.db, business, (scope) =>
      resolveException(scope, { key: card, resolution: 'cleared', by: TEST, at: clock }),
    );
    const lost = await t.admin<{ id: string }>(
      `select id from bookings where job_id = $1 and not offer_hold`,
      [jobId],
    );
    expect(lost).toHaveLength(1);
    const work = { jobId, visit: lost[0]!.id };
    const key = `booking.paid_day_ask:${jobId}:${work.visit}`;
    const customer = business.parties.customer;
    const preparedThrough = await withBusiness(t.db, business, async (scope) => {
      await enqueueJob(scope, { type: 'booking.paid_day_ask', payload: work, dedupeKey: key }, clock);
      return customerInputSequence(scope, customer);
    });
    expectFree(await view(token));
    const body = 'Your day went before your payment landed. Pick another here, at no extra cost.';
    const sent = await sendJobAsk(
      t.db,
      business,
      { preparedThrough, toPartyId: customer, jobId, body, idempotencyKey: key },
      undefined,
      { providers, now: () => clock },
    );
    await t.admin(`update queue.jobs set status = $2, finished_at = $3 where dedupe_key = $1`, [
      key,
      as,
      clock,
    ]);
    return { work, sent };
  }

  // Intent (rule B15): the booking skill's ask for a paid day tells her a day costs nothing more, so once
  // it may have reached her a release rolled back to keeps her link free: neither the ask's fallback card
  // nor her pick adds an evening's fee or ends her paid window, even a window and an evening worth £0.
  // A failure the provider reports after taking the ask does not say it never reached her.
  it.each([
    { fee: EVENING_FEE, windowPrice: null, failedLate: false },
    { fee: 0, windowPrice: 0, failedLate: false },
    { fee: EVENING_FEE, windowPrice: null, failedLate: true },
  ])(
    'keeps a link the ask promised free after a rollback (evening $fee pence, failed late: $failedLate)',
    async ({ fee, windowPrice, failedLate }) => {
      let jobId: string | undefined;
      await withBusiness(t.db, business, (scope) =>
        setQuotingSetting(scope, 'quoting.evening_fee_pence', fee, TEST),
      );
      await setWindowPrice(windowPrice);
      try {
        const fixture = await paidWindowWithNoDay();
        jobId = fixture.jobId;
        const paid = await lines(fixture.jobId);
        const evening = (await view(fixture.token)).dates.find((date) => date.slots.includes('evening'))!;
        const providers = createFakeProviders(randomUUID());
        const { work, sent } = await askedBeforeRollback(fixture, providers, 'done');
        expect(sent.outcome).toBe('sent');
        if (failedLate) {
          const report = {
            deliveryId: providers.messaging.sent[0]!.id,
            status: 'failed',
            code: 30008,
          } as const;
          const reported = await deliveryReported(t.db, business, report, { providers, now: () => clock });
          expect(reported.outcome).toBe('failed');
        }

        // Rolled back: she opens her link, then a day on this release's worker runs the ask's fallback
        // as Ben's card, as its handler does.
        const opened = await view(fixture.token);
        const later = new Date(clock.getTime() + 24 * 60 * 60_000);
        expect(await withBusiness(t.db, business, (scope) => paidDayAskDied(scope, work, later))).toBe(true);
        const carded = await view(fixture.token);
        for (const page of [opened, carded]) expectFree(page);

        // The evening her ordinary picker offered is not booked, even at its fee and her window.
        const refused = await send('pickDay', fixture.token, {
          day: evening.day,
          slot: 'evening',
          acceptedEveningPence: fee,
          acceptedWindowPence: windowLine(paid)[0]?.grossPence ?? 0,
        });
        expect([refused.status, await refused.json()]).toEqual([409, { error: 'slot_unavailable' }]);
        const morning = carded.dates.find((date) => date.slots.includes('am'))!;
        const picked = await send('pickDay', fixture.token, { day: morning.day, slot: 'am' });
        expect(picked.status).toBe(200);
        expect(QuotePageView.parse(await picked.json()).booking).toMatchObject({
          days: [morning.day],
          slot: 'am',
        });
        expect(await lines(fixture.jobId)).toEqual(paid);
        expect(
          await t.admin(`select arrival->>'kind' as kind from checkouts where job_id = $1`, [fixture.jobId]),
        ).toEqual([{ kind: 'window' }]);
        expect(await refundCards(fixture.jobId)).toEqual([]);
      } finally {
        clock = NOW;
        if (jobId) await freeDiary(jobId);
        await setWindowPrice(null);
        await withBusiness(t.db, business, (scope) =>
          setQuotingSetting(scope, 'quoting.evening_fee_pence', EVENING_FEE, TEST),
        );
      }
    },
  );

  // Intent (rule B15): an ask the provider refused at every try never reached her, so nothing was
  // promised: once this release's worker takes the dead ask as Ben's card, her ordinary picker stands.
  it('leaves the ordinary picker after a rollback when every try of the ask was refused', async () => {
    let jobId: string | undefined;
    try {
      const fixture = await paidWindowWithNoDay();
      jobId = fixture.jobId;
      const suspended = withTwilioSuspended(createFakeProviders(randomUUID()), () => true);
      const { work, sent } = await askedBeforeRollback(fixture, suspended, 'dead');
      expect(sent.outcome).toBe('failed');
      expect((await view(fixture.token)).pickDay).toBeUndefined();
      expect(await withBusiness(t.db, business, (scope) => paidDayAskDied(scope, work, clock))).toBe(true);
      const carded = await view(fixture.token);
      expect(carded.pickDayEvening).toEqual({ chargePence: EVENING_FEE, refundPence: 0, windowPence: 1455 });
      expect(carded.dates.some((date) => date.slots.includes('evening'))).toBe(true);
    } finally {
      clock = NOW;
      if (jobId) await freeDiary(jobId);
    }
  });
});

const MORNING = '2026-10-14';
const EVENING_ONLY = '2026-10-16';

/** The invoice and Ben's refund cards of one job, read straight from the tables. */
const invoiceOf = async (jobId: string) =>
  (
    await t.admin<{
      lines: { category: string; grossPence: number; option?: string }[];
      total_gross_pence: number;
    }>(`select lines, total_gross_pence from invoices where job_id = $1`, [jobId])
  )[0]!;
const refundCards = (jobId: string) =>
  t.admin<{ key: string; amount: number; pending: number | null; open: boolean; resolution: string | null }>(
    `select public_key as key, (context->>'amountPence')::int as amount,
            (context->>'pendingPence')::int as pending, resolved_at is null as open, resolution
     from exceptions where job_id = $1 and kind = 'refund' order by public_key`,
    [jobId],
  );

const settleWebhook = (reference: string) => {
  const delivery = payments.webhookFor(reference, SECRET, clock);
  return routes(
    new Request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
};

// Intent (the captain, 17 Dec 2026, £65 evening fee): a window of £24.25 settled against a £65 evening
// reduces what she owes for it; nothing is refunded, where at £20 the £4.25 left over goes back.
describe('a paid window moved into an evening at the £65 default fee', () => {
  it('takes the window off what the evening costs, and refunds nothing', async () => {
    await withBusiness(t.db, business, async (scope) => {
      await setQuotingSetting(scope, 'quoting.evening_fee_pence', 6500, TEST);
      await setQuotingSetting(
        scope,
        'quoting.service_options',
        { arrival_window: { ...DEFAULT_SERVICE_OPTIONS.arrival_window, fixedPence: 2500 } },
        TEST,
      );
    });
    const fixture = await quoted(true);
    try {
      await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
      const day = (await view(fixture.token))
        .quote!.dateTiers.find((tier) => tier.tier === 'pick_a_day')!
        .days.filter((candidate) => candidate.slots.includes('am'))
        .at(-1)!;
      await payFor(fixture, {
        paymentOption: 'pay_in_full',
        day: day.day,
        slot: 'am',
        options: ['arrival_window'],
        arrivalWindow: arrivalWindowStartsIn('am')[0],
      });
      const paid = await invoiceOf(fixture.jobId);
      const eveningDay = (await view(fixture.token)).dates.find(
        (d) => d.slots.includes('evening') && d.day !== day.day,
      )!;
      const held = await send('holdDateChange', fixture.token, { day: eveningDay.day, slot: 'evening' });
      const { changeId, eveningPence, windowPence } = (await held.json()) as {
        changeId: string;
        eveningPence?: number;
        windowPence?: number;
      };
      expect([eveningPence, windowPence]).toEqual([6500, 2425]);
      const done = await send('confirmDateChange', fixture.token, {
        changeId,
        acceptedFeePence: 0,
        acceptedEveningPence: 6500,
        acceptedWindowPence: 2425,
      });
      expect(done.status).toBe(200);
      expect(await refundCards(fixture.jobId)).toEqual([]);
      const moved = await invoiceOf(fixture.jobId);
      expect(moved.lines.filter((line) => line.category === 'evening_fee').map((l) => l.grossPence)).toEqual([
        6500,
      ]);
      expect(moved.total_gross_pence).toBe(paid.total_gross_pence + 6500 - 2425);
    } finally {
      await freeDiary(fixture.jobId);
      await withBusiness(t.db, business, async (scope) => {
        await setQuotingSetting(scope, 'quoting.evening_fee_pence', EVENING_FEE, TEST);
        await setQuotingSetting(scope, 'quoting.service_options', {}, TEST);
      });
    }
  });
});

// Intent (the captain, 16 Dec 2026, on the review's window-refund question): a window settled against a
// new evening, and the evening moved out of again, refunds its price once between the two, whatever
// state Ben's first refund is in; no later move cancels or repeats it.
describe('a paid window refunded across later moves between daytime and evening', () => {
  const WINDOW_LISTED = 2500;
  // The window lists at £25; paid in full, 3% comes off every line, so the invoice charges 2425.
  const WINDOW_CHARGED = 2425;

  for (const state of ['not started', 'with the provider', 'refunded'] as const) {
    it(`credits the £24.25 charged for a £25 window once, with Ben's first card ${state}`, async () => {
      await withBusiness(t.db, business, (scope) =>
        setQuotingSetting(
          scope,
          'quoting.service_options',
          { arrival_window: { ...DEFAULT_SERVICE_OPTIONS.arrival_window, fixedPence: WINDOW_LISTED } },
          TEST,
        ),
      );
      const fixture = await quoted(true);
      try {
        await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
        const offered = (await view(fixture.token)).quote!.dateTiers.find(
          (tier) => tier.tier === 'pick_a_day',
        )!;
        const day = offered.days.filter((candidate) => candidate.slots.includes('am')).at(-1)!;
        await payFor(fixture, {
          paymentOption: 'pay_in_full',
          day: day.day,
          slot: 'am',
          options: ['arrival_window'],
          arrivalWindow: arrivalWindowStartsIn('am')[0],
        });
        const paid = await invoiceOf(fixture.jobId);
        expect(
          paid.lines.filter((line) => line.option === 'arrival_window').map((l) => l.grossPence),
        ).toEqual([WINDOW_CHARGED]);

        const move = async (to: { day: string; slot: string }, accepted: Record<string, number>) => {
          const held = await send('holdDateChange', fixture.token, to);
          expect(held.status).toBe(200);
          const { changeId } = (await held.json()) as { changeId: string };
          const done = await send('confirmDateChange', fixture.token, {
            changeId,
            acceptedFeePence: 0,
            ...accepted,
          });
          expect(done.status).toBe(200);
        };
        const eveningDay = (await view(fixture.token)).dates.find(
          (d) => d.slots.includes('evening') && d.day !== day.day,
        )!;
        await move(
          { day: eveningDay.day, slot: 'evening' },
          { acceptedEveningPence: 2000, acceptedWindowPence: WINDOW_CHARGED },
        );
        // Taken £24.25 for a window now ended, owing £20 for the evening: £4.25 goes back, as the window's own card.
        const afterIn = await refundCards(fixture.jobId);
        expect(afterIn.map((card) => [card.key.split(':')[1], card.amount])).toEqual([['window', 425]]);
        // The invoice keeps the refund as an accounting line, so its total stays what was taken.
        expect((await invoiceOf(fixture.jobId)).total_gross_pence).toBe(paid.total_gross_pence);

        const windowKey = afterIn[0]!.key;
        await t.admin(`set session_replication_role = replica`);
        if (state === 'with the provider')
          await t.admin(
            `update exceptions set context = context || '{"pendingPence": 425}'::jsonb where public_key = $1`,
            [windowKey],
          );
        if (state === 'refunded')
          await t.admin(
            `update exceptions set resolved_at = now(), resolution = 'refunded', resolved_by = 'system:test'
             where public_key = $1`,
            [windowKey],
          );
        await t.admin(`set session_replication_role = origin`);

        const daytimeDay = (await view(fixture.token)).dates.find(
          (d) => d.slots.includes('am') && d.day !== eveningDay.day,
        )!;
        await move({ day: daytimeDay.day, slot: 'am' }, { acceptedEveningPence: -2000 });

        // Out of the evening again, the rest of the £24.25 taken goes back as one more card: £24.25 in all,
        // not the £25 list price and not £4.25 twice. The invoice total still stays what was taken, in
        // every state of the first refund, since the refund lines it keeps stand even once Ben has paid.
        expect((await invoiceOf(fixture.jobId)).total_gross_pence).toBe(paid.total_gross_pence);
        const cards = await refundCards(fixture.jobId);
        expect(cards.map((card) => [card.key.split(':')[1], card.amount])).toEqual([
          ['evening', 2000],
          ['window', 425],
        ]);
        expect(cards.reduce((sum, card) => sum + card.amount, 0)).toBe(WINDOW_CHARGED);
        const first = cards.find((card) => card.key === windowKey)!;
        expect([first.open, first.pending, first.resolution]).toEqual(
          state === 'refunded'
            ? [false, null, 'refunded']
            : [true, state === 'not started' ? null : 425, null],
        );
      } finally {
        await freeDiary(fixture.jobId);
        await withBusiness(t.db, business, (scope) =>
          setQuotingSetting(scope, 'quoting.service_options', {}, TEST),
        );
      }
    });
  }
});

// Intent (the captain, 16 Dec 2026, on the review's window-availability question): the date-change
// picker, the paid-day picker and the watcher agree on a day with only an evening. A window proven free
// on the paid version ends with nothing to credit, so the evening is offered; a paid window whose
// charged line cannot be identified is not settled on a guess, so no evening is offered.
describe('an evening-only day with a paid arrival window', () => {
  /** A handyman with one morning, 14 October, and an evening alone on 16 October. */
  async function oneMorningAndAnEvening() {
    const who = await seedFixtureHandyman(t.db, business, 'Ola Evening', NOW);
    await withBusiness(t.db, business, async (scope) => {
      const before = new Date(NOW.getTime() - 1);
      for (const dayOfWeek of [1, 2, 4, 5])
        await setStandingDay(
          scope,
          { partyId: who, dayOfWeek, startTime: '09:00', endTime: '18:00', isActive: false, by: TEST },
          before,
        );
      // Wednesdays are mornings only, and only the 14th is open, within the days Pick a day reaches.
      await setStandingDay(
        scope,
        { partyId: who, dayOfWeek: 3, startTime: '09:00', endTime: '13:00', isActive: true, by: TEST },
        before,
      );
      for (const day of ['2026-10-07', '2026-10-21', '2026-10-28', '2026-11-04', '2026-11-11'])
        await setTypedDay(scope, { partyId: who, day, isAvailable: false, by: TEST }, before);
      await setTypedDay(
        scope,
        { partyId: who, day: EVENING_ONLY, isAvailable: false, evening: true, by: TEST },
        before,
      );
    });
    return who;
  }
  const ask = (extra: Record<string, unknown> = {}) => ({
    day: MORNING,
    slot: 'am',
    paymentOption: 'pay_in_full',
    options: ['arrival_window'],
    arrivalWindow: arrivalWindowStartsIn('am')[0],
    ...extra,
  });
  /** An invoice from before its lines named their option. */
  async function untag(jobId: string) {
    await t.admin(`set session_replication_role = replica`);
    await t.admin(
      `update invoices set lines = (select coalesce(jsonb_agg(l - 'option'), '[]'::jsonb) from jsonb_array_elements(lines) l)
       where job_id = $1`,
      [jobId],
    );
    await t.admin(`set session_replication_role = origin`);
  }
  const eveningDays = async (token: string) =>
    (await view(token)).dates.filter((d) => d.slots.includes('evening')).map((d) => d.day);
  const offeredNow = (fixture: QuoteFixture) =>
    withBusiness(t.db, business, (scope) => dayOnOffer(scope, fixture.jobId, fixture.versionId, clock));

  /** Paid for the morning, then the day goes to another payment, so she is left to pick one. */
  async function paidWithoutADay(who: string) {
    const fixture = await quoted(true, who);
    await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
    const firstAnswer = await send('checkout', fixture.token, ask());
    expect(firstAnswer.status).toBe(200);
    const first = (await firstAnswer.json()) as { payUrl: string };
    const referenceOf = (url: string) => url.split('/').at(-1)!;
    clock = new Date(NOW.getTime() + 21 * 60_000);
    const other = await quoted(true, who);
    const quickAnswer = await send(
      'checkout',
      other.token,
      ask({ paymentOption: 'deposit_then_balance', options: [], arrivalWindow: undefined }),
    );
    expect(quickAnswer.status).toBe(200);
    const quick = (await quickAnswer.json()) as { payUrl: string };
    payments.settlePayment(referenceOf(quick.payUrl), new Date(NOW.getTime() + 22 * 60_000));
    clock = new Date(NOW.getTime() + 23 * 60_000);
    expect((await settleWebhook(referenceOf(quick.payUrl))).status).toBe(200);
    payments.settlePayment(referenceOf(first.payUrl), new Date(NOW.getTime() + 19.5 * 60_000));
    clock = new Date(NOW.getTime() + 25 * 60_000);
    expect((await settleWebhook(referenceOf(first.payUrl))).status).toBe(200);
    expect((await view(fixture.token)).pickDay).toBe(true);
    return fixture;
  }

  for (const record of [
    { name: 'a window proven free', price: 0, untagged: false, offered: true },
    {
      name: 'a charged window whose invoice line cannot be told',
      price: 1500,
      untagged: true,
      offered: false,
    },
  ] as const) {
    it(`agrees on the evening for ${record.name}, with her day booked and with it lost`, async () => {
      await setWindowPrice(record.price);
      const who = await oneMorningAndAnEvening();
      const expected = record.offered ? [EVENING_ONLY] : [];
      const booked = await quoted(true, who);
      try {
        // The date-change picker, with her morning booked and paid.
        await setOutFor(booked, ['business_premises', 'It is for my shop.']);
        await payFor(booked, ask());
        if (record.untagged) await untag(booked.jobId);
        expect(await eveningDays(booked.token)).toEqual(expected);
        await freeDiary(booked.jobId);

        // The paid-day picker and the watcher, with her morning gone to another payment.
        const lost = await paidWithoutADay(who);
        if (record.untagged) await untag(lost.jobId);
        expect(await eveningDays(lost.token)).toEqual(expected);
        expect(await offeredNow(lost)).toBe(record.offered);
      } finally {
        clock = NOW;
        await setWindowPrice(null);
      }
    });
  }

  // Intent (the captain, 16 Dec 2026): a window proven free ends with nothing to credit. Moving into the
  // evening by agreement ends the promise, comes off no money, and adds only the £20.
  it('ends a free paid window when she moves into an evening, with nothing credited or refunded', async () => {
    await setWindowPrice(0);
    const who = await oneMorningAndAnEvening();
    const fixture = await quoted(true, who);
    try {
      await setOutFor(fixture, ['business_premises', 'It is for my shop.']);
      await withBusiness(t.db, business, (scope) => postJobToFeed(scope, fixture.jobId, NOW));
      await payFor(fixture, ask());
      const paid = await invoiceOf(fixture.jobId);
      const told = async () =>
        (
          await t.admin<{ arrival: { kind: string } }>(`select arrival from checkouts where job_id = $1`, [
            fixture.jobId,
          ])
        )[0]!.arrival.kind;
      expect(await told()).toBe('window');
      expect(await feedExtras(fixture.jobId)).toEqual(['arrival_window']);

      const held = await send('holdDateChange', fixture.token, { day: EVENING_ONLY, slot: 'evening' });
      expect(held.status).toBe(200);
      const { changeId, eveningPence } = (await held.json()) as { changeId: string; eveningPence?: number };
      expect(eveningPence).toBe(2000);
      const done = await send('confirmDateChange', fixture.token, {
        changeId,
        acceptedFeePence: 0,
        acceptedEveningPence: 2000,
        acceptedWindowPence: 0,
      });
      expect(done.status).toBe(200);

      expect(await told()).toBe('part');
      expect(await feedExtras(fixture.jobId)).toEqual([]);
      const moved = await invoiceOf(fixture.jobId);
      expect(moved.total_gross_pence).toBe(paid.total_gross_pence + 2000);
      expect(moved.lines.filter((line) => line.category === 'window_refund')).toEqual([]);
      expect(await refundCards(fixture.jobId)).toEqual([]);
    } finally {
      await freeDiary(fixture.jobId);
      clock = NOW;
      await setWindowPrice(null);
    }
  });
});
