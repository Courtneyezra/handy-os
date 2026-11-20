/**
 * Ben moves a booked job (the captain's rule, Handy Street round 2):
 *
 *   another handyman, the same day   the customer is told "Your handyman is now {name}"; the price and
 *                                    the day stay; the new handyman sees a fixed-pay job to accept;
 *                                    nobody accepts and it goes back to Ben
 *   another day                      the customer must agree, so they get a link with new day options;
 *                                    the price lock and the deposit carry over; no fee
 *   pay                              the first handyman's pay for the job is released, no penalty
 *
 * Driven as Ben drives it, through `POST /v1/desk/jobs/:jobId/move`, on a job a customer really
 * booked and paid a deposit for on the quote page. An embedded Postgres, the fake payment provider
 * and fake channels: nothing is sent to anybody, and everyone here is invented.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dateChangeWords, dayMoveWords, notifyCustomerOfHandyman, receiveMessage } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  HandymanWorkView,
  JobEventTimeline,
  JobSheet,
  MoveJobResult,
  OfferPackView,
  QUOTE_PAGE_ROUTES,
  quoteLinkPath,
  QuoteCheckoutStarted,
  QuotePageView,
  systemActor,
  type MoveJobRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addIdentifier, createStubAuthProvider, linkLogin, loadPrincipal } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  NotAssignedError,
  previewPayout,
  type FakePaymentProvider,
} from '@handy-os/money';
import { respondToOffer, runDayMove } from '@handy-os/orchestration';
import { addTestHandyman, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { loadPricingSettings, loadQuoteVersion, payOf, setQuotingSetting } from '@handy-os/quoting';
import {
  BookingNotConfirmedError,
  confirmDateChange,
  dateChangePicker,
  holdDateChange,
  setTypedDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import { jobPay } from './job-money';
import {
  offerFlexDays,
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
  type QuoteFixture,
} from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { exceptionsQueue } from './views/desk';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK: the Wednesday morning visit is 22 hours away. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_first_business_test_only';
const WED = '2026-10-07';
const THU = '2026-10-08';
const TEST = systemActor('job-move-test');
/** What the job's quote asks of a handyman: its two lines' categories. */
const SKILLS = ['plumbing', 'shelving'];

let t: TestDatabase;
let seeded: SeededBusinesses;
let payments: FakePaymentProvider;
let providers: FakeProviders;
let app: ReturnType<typeof createApp>;
let reset: () => Promise<void>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  // The customer's home is on the map, so the matcher has somewhere to measure from.
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.properties)
      .set(TEST_CENTRE)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, seeded.first.propertyId),
        ),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: TEST,
      subjectId: seeded.first.propertyId,
      payload: {},
      idempotencyKey: `test:placed:${seeded.first.propertyId}`,
    });
  });
  reset = await snapshotTestDatabase(t);
}, 180_000);
afterAll(() => t.close());

beforeEach(async () => {
  await reset();
  payments = createFakePaymentProvider({ now: () => NOW });
  providers = createFakeProviders();
  app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        ben: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date(NOW.getTime() + 24 * 3_600_000),
        },
        dave: {
          provider: 'clerk',
          subject: 'user_dave_example',
          expiresAt: new Date(NOW.getTime() + 24 * 3_600_000),
        },
      }),
      clerkWebhookSigningSecret: null,
      now: () => NOW,
    },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    },
    notices: { providers, now: () => NOW },
    providers,
  });
});

// ---------------------------------------------------------------- the people and the booked job

const inside = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);
const as = (who: 'ben' | 'dave') => ({
  authorization: `Bearer ${who}`,
  [BUSINESS_HEADER]: seeded.first.businessId,
  'content-type': 'application/json',
});
const pagePath = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  `${API}${QUOTE_PAGE_ROUTES[route].replace(':token', token)}`;
const customerPost = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string, body: unknown) =>
  app.request(pagePath(route, token), {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
const page = async (token: string) => {
  const response = await app.request(pagePath('view', token));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
};

/** Another handyman who can do the job: both skills, based in the middle of town, weekdays nine to six. */
const handyman = (displayName: string) =>
  addTestHandyman(t.db, seeded.first, { skills: SKILLS, now: NOW, displayName });

interface Booked extends QuoteFixture {
  /** Sam, who holds the job and its Wednesday morning. */
  sam: string;
  bookingId: string;
}

/** The invented customer's number: nothing has come from it, so her WhatsApp window is shut. */
const HER_PHONE = '+447700900641';

/** A job a customer booked for Wednesday morning with Sam, and paid the deposit on. */
async function booked(
  multiDay = false,
  options: { declined?: string[]; gift?: boolean; rateCard?: boolean } = {},
): Promise<Booked> {
  const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const customer = await seedFixtureCustomer(t.db, seeded.first, 'Cara Customer');
  await inside((scope) =>
    addIdentifier(scope, {
      partyId: customer,
      address: { kind: 'phone_e164', value: HER_PHONE },
      source: 'test',
      by: TEST,
    }),
  );
  if (multiDay)
    await inside((scope) =>
      setTypedDay(
        scope,
        {
          partyId: sam,
          day: THU,
          isAvailable: false,
          by: TEST,
        },
        NOW,
      ),
    );
  const fixture = await seedQuoteFixture(t.db, seeded.first, {
    handyman: sam,
    customer,
    tapMinutes: multiDay ? 600 : undefined,
    ...(options.rateCard ? { choice: { explanation: 'The booked work', now: NOW } } : {}),
  });
  if (options.gift)
    await inside((scope) =>
      setQuotingSetting(
        scope,
        'quoting.welcome_gift',
        {
          enabled: true,
          firstTimeOnly: true,
          minQuotePence: 0,
          maxMinutes: 45,
          handymanPayBps: 10_000,
        },
        TEST,
      ),
    );
  const [gift] = options.gift
    ? await t.admin<{ id: string }>(`select id from skus where business_id = $1 and code = 'SEAL-BATH-01'`, [
        seeded.first.businessId,
      ])
    : [];
  if (options.rateCard)
    await offerFlexDays(
      t.db,
      seeded.first,
      fixture,
      {
        pick_a_day: [
          { date: '2026-10-09', routeReason: 'A clear route', jobsThatDay: 0, addedDriveMinutes: 14 },
        ],
      },
      NOW,
    );
  const started = await customerPost('checkout', fixture.token, {
    day: options.rateCard ? '2026-10-09' : WED,
    slot: multiDay ? 'full_day' : 'am',
    paymentOption: 'deposit_then_balance',
    ...(options.declined ? { declined: options.declined } : {}),
    ...(gift ? { gift: gift.id } : {}),
    ...(options.rateCard ? { tier: 'pick_a_day' } : {}),
  });
  expect([started.status, await started.clone().json()]).toEqual([
    200,
    expect.objectContaining({ payUrl: expect.any(String) }),
  ]);
  const reference = QuoteCheckoutStarted.parse(await started.json())
    .payUrl.split('/')
    .at(-1)!;
  payments.settlePayment(reference, NOW);
  const delivery = payments.webhookFor(reference, SECRET, NOW);
  const settled = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(settled.status).toBe(200);
  const [booking] = await t.admin<{ id: string }>(
    `select id from bookings where job_id = $1 and status = 'confirmed'`,
    [fixture.jobId],
  );
  // The booking's own confirmation is not what these tests are about.
  providers.messaging.sent.length = 0;
  return { ...fixture, sam, bookingId: booking!.id };
}

const move = (jobId: string, body: MoveJobRequest, who: 'ben' | 'dave' = 'ben') =>
  app.request(`${API}${API_ROUTES.deskMoveJob.path.replace(':jobId', jobId)}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: as(who),
  });
const moved = async (jobId: string, body: MoveJobRequest) => {
  const response = await move(jobId, body);
  expect(response.status).toBe(200);
  return MoveJobResult.parse(await response.json());
};

/** She writes on WhatsApp, which opens her 24-hour window. */
const customerWrites = async () => {
  const arrived = await receiveMessage(
    t.db,
    seeded.first,
    {
      channel: 'whatsapp',
      from: HER_PHONE,
      to: seeded.first.businessPhone,
      body: 'Morning, just checking you still have me down.',
      providerMessageId: `SM${randomUUID()}`,
    },
    { now: () => NOW },
  );
  expect(arrived.outcome).toBe('recorded');
};
const toHer = () => providers.messaging.sent.filter((wire) => wire.to === HER_PHONE);

// ---------------------------------------------------------------- what must not change

const bookingOf = async (jobId: string) =>
  (
    await t.admin<{
      id: string;
      contractor_party_id: string;
      days: string[];
      slot: string;
      status: string;
      move_kind: string | null;
      move_reason: string | null;
    }>(
      `select id, contractor_party_id, days::text[] as days, slot, status, move_kind, move_reason
       from bookings where job_id = $1 and status = 'confirmed'`,
      [jobId],
    )
  )[0]!;

/** The job's price and money as they stand: the accepted version, its price lock, the deposit and the ledger. */
async function money(job: Booked) {
  const view = await page(job.token);
  return {
    version: await t.admin(
      `select v.id, v.status, v.total_pence from quote_versions v join quotes q on q.id = v.quote_id
       where q.job_id = $1 order by v.version_no`,
      [job.jobId],
    ),
    priceLock: await t.admin(
      `select l.quote_version_id, l.opened_at, l.locked_until from quote_price_locks l
       join quote_versions v on v.id = l.quote_version_id join quotes q on q.id = v.quote_id
       where q.job_id = $1`,
      [job.jobId],
    ),
    checkouts: await t.admin(`select id, status, quote_version_id from checkouts where job_id = $1`, [
      job.jobId,
    ]),
    invoices: await t.admin(
      `select id, status, total_gross_pence, due_on_acceptance_pence from invoices where job_id = $1`,
      [job.jobId],
    ),
    payments: await t.admin(
      `select p.id, p.amount_pence from payments p join invoices i on i.id = p.invoice_id where i.job_id = $1`,
      [job.jobId],
    ),
    postings: await t.admin(
      `select account, direction, amount_pence from ledger_postings where job_id = $1 order by account, direction, amount_pence`,
      [job.jobId],
    ),
    priceOnPage: view.quote?.totalPence,
    paidPence: view.booking?.paidPence,
    balancePence: view.booking?.balancePence,
  };
}

const eventTypes = async (jobId: string, since = 0) =>
  (
    await t.admin<{ type: string; seq: string }>(
      `select type, seq from events where job_id = $1 and seq > $2 order by seq`,
      [jobId, since],
    )
  ).map((row) => row.type);
const lastSeq = async () =>
  Number((await t.admin<{ seq: string }>(`select coalesce(max(seq), 0) as seq from events`))[0]!.seq);
const payloadOf = async (jobId: string, type: string) =>
  (
    await t.admin<{ payload: Record<string, unknown> }>(
      `select payload from events where job_id = $1 and type = $2 order by seq desc limit 1`,
      [jobId, type],
    )
  )[0]?.payload;
const cardsOf = async (jobId: string) =>
  (await inside((scope) => exceptionsQueue(scope, NOW))).items.filter((item) => item.job?.jobId === jobId);
const leadOf = async (jobId: string) =>
  (
    await t.admin<{ id: string; contractor_party_id: string }>(
      `select id, contractor_party_id from assignments
       where job_id = $1 and role = 'lead' and released_at is null`,
      [jobId],
    )
  )[0] ?? null;
const openOffer = async (jobId: string) =>
  (
    await t.admin<{ id: string; contractor_party_id: string }>(
      `select id, contractor_party_id from offers where job_id = $1 and response is null`,
      [jobId],
    )
  )[0] ?? null;
const answer = (offerId: string, partyId: string, response: 'accepted' | 'declined') =>
  inside(async (scope) =>
    respondToOffer(scope, { offerId, response, by: (await loadPrincipal(scope, partyId))! }, NOW),
  );

// ---------------------------------------------------------------- another handyman, the same day

describe('to another handyman, the same day', () => {
  it('matches only kept work and leaves declined work out of the replacement brief', async () => {
    const job = await booked(false, { declined: ['line_2'] });
    const dave = await addTestHandyman(t.db, seeded.first, {
      skills: ['plumbing'],
      now: NOW,
      displayName: 'Dave Example',
    });
    expect(await moved(job.jobId, { to: 'handyman', reason: 'desk' })).toMatchObject({ outcome: 'offered' });
    const offer = (await openOffer(job.jobId))!;
    expect(offer.contractor_party_id).toBe(dave);
    await inside((scope) =>
      linkLogin(scope, { partyId: dave, provider: 'clerk', subject: 'user_dave_example', by: TEST }),
    );
    const response = await app.request(
      `${API}${API_ROUTES.handymanOfferPack.path.replace(':offerId', offer.id)}`,
      { headers: as('dave') },
    );
    expect(response.status).toBe(200);
    const pack = OfferPackView.parse(await response.json());
    const version = (await inside((scope) => loadQuoteVersion(scope, job.versionId)))!;
    const kept = version.lines.filter((line) => line.status !== 'declined');
    expect(kept).toHaveLength(1);
    expect(pack.draftQuote.map((line) => line.description)).toEqual(kept.map((line) => line.description));
    expect(pack.brief.title).toBe(kept[0]!.description);
    expect(pack.brief.summary).toBe(kept[0]!.description);
    expect(await answer(offer.id, dave, 'accepted')).toMatchObject({ response: 'accepted' });
  });

  it.each([false, true])(
    'offers the booked gift with the same pay and time (rate card: %s)',
    async (rateCard) => {
      const job = await booked(false, { gift: true, rateCard });
      const beforePay = await inside((scope) => jobPay(scope, job.sam, job.jobId));
      const [booking] = await t.admin<{ minutes: number }>(`select minutes from bookings where id = $1`, [
        job.bookingId,
      ]);
      const [checkout] = await t.admin<{ gift: { label: string; minutes: number } }>(
        `select welcome_gift as gift from checkouts where job_id = $1 and status = 'paid'`,
        [job.jobId],
      );
      expect(checkout!.gift).not.toBeNull();
      const dave = await addTestHandyman(t.db, seeded.first, {
        skills: [...SKILLS, 'door_fitting'],
        now: NOW,
        displayName: 'Dave Example',
      });
      expect(await moved(job.jobId, { to: 'handyman', reason: 'desk' })).toMatchObject({
        outcome: 'offered',
      });
      const offer = (await openOffer(job.jobId))!;
      await inside((scope) =>
        linkLogin(scope, { partyId: dave, provider: 'clerk', subject: 'user_dave_example', by: TEST }),
      );
      const work = await app.request(`${API}${API_ROUTES.handymanWork.path}`, { headers: as('dave') });
      expect(work.status).toBe(200);
      expect(HandymanWorkView.parse(await work.json()).offers).toEqual([
        expect.objectContaining({
          offerId: offer.id,
          payPence: beforePay!.approvedPayPence,
          payMinutes: booking!.minutes,
        }),
      ]);
      const response = await app.request(
        `${API}${API_ROUTES.handymanOfferPack.path.replace(':offerId', offer.id)}`,
        { headers: as('dave') },
      );
      expect(response.status).toBe(200);
      const pack = OfferPackView.parse(await response.json());
      expect(pack.draftQuote).toContainEqual({
        description: checkout!.gift.label,
        minutes: checkout!.gift.minutes,
        materials: [],
      });
      expect(pack.brief.summary).toContain(checkout!.gift.label);
      expect(await answer(offer.id, dave, 'accepted')).toMatchObject({ response: 'accepted' });
      expect(await inside((scope) => jobPay(scope, dave, job.jobId))).toEqual(beforePay);
    },
  );

  it('offers and transfers every booked day across a gap in the original diary', async () => {
    const job = await booked(true);
    const dave = await handyman('Dave Example');
    const days = [WED, '2026-10-09'];
    expect(await bookingOf(job.jobId)).toMatchObject({ days, slot: 'full_day' });
    expect(await moved(job.jobId, { to: 'handyman', reason: 'desk' })).toMatchObject({ outcome: 'offered' });
    const offer = (await openOffer(job.jobId))!;
    expect(offer.contractor_party_id).toBe(dave);
    await inside((scope) =>
      linkLogin(scope, { partyId: dave, provider: 'clerk', subject: 'user_dave_example', by: TEST }),
    );
    const response = await app.request(
      `${API}${API_ROUTES.handymanOfferPack.path.replace(':offerId', offer.id)}`,
      { headers: as('dave') },
    );
    expect(response.status).toBe(200);
    expect(OfferPackView.parse(await response.json())).toMatchObject({
      booked: { days, slot: 'full_day' },
      suggestedDays: [],
    });
    expect(await answer(offer.id, dave, 'accepted')).toMatchObject({ response: 'accepted' });
    expect(await bookingOf(job.jobId)).toMatchObject({
      contractor_party_id: dave,
      days,
      slot: 'full_day',
      move_kind: null,
    });
  });

  it('releases the first handyman and his pay, offers it at fixed pay for the booked day, and hands the booking over as it stands', async () => {
    const job = await booked();
    const dave = await handyman('Dave Example');
    const before = await money(job);
    const samPay = await inside((scope) => jobPay(scope, job.sam, job.jobId));
    expect(samPay).not.toBeNull();
    const seq = await lastSeq();

    expect(await moved(job.jobId, { to: 'handyman', reason: 'desk' })).toEqual({
      jobId: job.jobId,
      to: 'handyman',
      outcome: 'offered',
    });

    // Sam is off the job at once. His pay for it went with him: nothing posted, nothing charged.
    expect(await leadOf(job.jobId)).toBeNull();
    expect(
      await t.admin(
        `select released_reason from assignments where job_id = $1 and contractor_party_id = $2`,
        [job.jobId, job.sam],
      ),
    ).toEqual([{ released_reason: 'moved' }]);
    expect(await payloadOf(job.jobId, 'assignment.pay_released')).toEqual({
      jobId: job.jobId,
      reason: 'desk',
      penaltyPence: 0,
    });
    expect(await inside((scope) => jobPay(scope, job.sam, job.jobId))).toBeNull();
    await expect(
      inside((scope) =>
        previewPayout(scope, {
          jobId: job.jobId,
          contractorPartyId: job.sam,
          labourPence: 5_000,
          materialsPence: 0,
          signedOffAt: NOW,
          by: TEST,
        }),
      ),
    ).rejects.toBeInstanceOf(NotAssignedError);

    // The booking stands: the same day, still in Sam's diary until somebody takes it.
    expect(await bookingOf(job.jobId)).toMatchObject({
      contractor_party_id: job.sam,
      days: [WED],
      slot: 'am',
      move_kind: 'handyman',
      move_reason: 'desk',
    });
    expect(await money(job)).toEqual(before);

    // Dave is offered the version the customer accepted, for the day they booked: fixed pay.
    const offer = (await openOffer(job.jobId))!;
    expect(offer.contractor_party_id).toBe(dave);
    expect(await payloadOf(job.jobId, 'offer.made')).toMatchObject({
      contractorPartyId: dave,
      quoteVersionId: job.versionId,
    });
    await inside((scope) =>
      linkLogin(scope, { partyId: dave, provider: 'clerk', subject: 'user_dave_example', by: TEST }),
    );
    const work = await app.request(`${API}${API_ROUTES.handymanWork.path}`, { headers: as('dave') });
    expect(work.status).toBe(200);
    const version = (await inside((scope) => loadQuoteVersion(scope, job.versionId)))!;
    const { settings } = await inside((scope) => loadPricingSettings(scope));
    const fixedPay = payOf(version, settings.handymanLabourSharePercent);
    expect(fixedPay).toBeGreaterThan(0);
    expect(HandymanWorkView.parse(await work.json()).offers).toEqual([
      expect.objectContaining({ offerId: offer.id, payPence: fixedPay }),
    ]);
    const pack = await app.request(
      `${API}${API_ROUTES.handymanOfferPack.path.replace(':offerId', offer.id)}`,
      { headers: as('dave') },
    );
    expect(pack.status).toBe(200);
    expect(OfferPackView.parse(await pack.json())).toMatchObject({
      booked: { days: [WED], slot: 'am' },
      suggestedDays: [],
    });

    const accepted = await answer(offer.id, dave, 'accepted');
    if (accepted.response !== 'accepted') throw new Error('expected an acceptance');

    // The place is his: the same day and the same part of it. The move is finished, with no fee.
    expect(await bookingOf(job.jobId)).toMatchObject({
      id: job.bookingId,
      contractor_party_id: dave,
      days: [WED],
      slot: 'am',
      move_kind: null,
      move_reason: null,
    });
    expect(await payloadOf(job.jobId, 'booking.handyman_changed')).toEqual({
      fromContractorPartyId: job.sam,
      toContractorPartyId: dave,
      day: WED,
      slot: 'am',
    });
    expect(await payloadOf(job.jobId, 'booking.move_closed')).toEqual({
      kind: 'handyman',
      outcome: 'handyman_changed',
      feePence: 0,
    });
    expect((await leadOf(job.jobId))?.contractor_party_id).toBe(dave);
    // The work goes with the place: every task of the job is his now.
    expect(
      await t.admin(`select distinct assignee_party_id from tasks where job_id = $1`, [job.jobId]),
    ).toEqual([{ assignee_party_id: dave }]);

    // The price, the price lock, the deposit and the ledger are exactly as they were.
    expect(await money(job)).toEqual(before);
    // Dave is paid what the job paid Sam: the same version, the same pay.
    expect(await inside((scope) => jobPay(scope, dave, job.jobId))).toEqual(samPay);

    // Every step is on the job's record, in order.
    expect(await eventTypes(job.jobId, seq)).toEqual(
      expect.arrayContaining([
        'booking.move_requested',
        'assignment.released',
        'assignment.pay_released',
        'offer.made',
        'offer.responded',
        'assignment.made',
        'booking.handyman_changed',
        'task.assignee_changed',
        'booking.move_closed',
      ]),
    );
    const record = await app.request(`${API}${API_ROUTES.deskJobEvents.path.replace(':jobId', job.jobId)}`, {
      headers: as('ben'),
    });
    expect(record.status).toBe(200);
    const recorded = JobEventTimeline.parse(await record.json()).events.map((event) => event.type);
    for (const type of [
      'booking.move_requested',
      'assignment.pay_released',
      'booking.handyman_changed',
      'booking.move_closed',
    ])
      expect(recorded).toContain(type);
  });

  it('tells the customer "Your handyman is now {name}" through the gate, once, while her window is open', async () => {
    const job = await booked();
    const dave = await handyman('Dave Example');
    await moved(job.jobId, { to: 'handyman', reason: 'handyman_notice' });
    const accepted = await answer((await openOffer(job.jobId))!.id, dave, 'accepted');
    if (accepted.response !== 'accepted') throw new Error('expected an acceptance');
    expect(await payloadOf(job.jobId, 'assignment.pay_released')).toMatchObject({
      reason: 'handyman_notice',
      penaltyPence: 0,
    });
    // The chain queued the customer's notice with the assignment, as it does for any assignment.
    expect(
      await t.admin(
        `select 1 from queue.jobs where type = 'customer.handyman_assigned' and payload->>'assignmentId' = $1`,
        [accepted.assignmentId],
      ),
    ).toHaveLength(1);

    await customerWrites();
    const tell = () =>
      notifyCustomerOfHandyman(t.db, seeded.first, accepted.assignmentId, { providers, now: () => NOW });
    expect(await tell()).toMatchObject({ outcome: 'sent', channel: 'whatsapp' });
    expect(await tell()).toMatchObject({ outcome: 'sent', duplicate: true });
    expect(toHer().map((wire) => wire.body)).toEqual(['Your handyman is now Dave.']);
    expect(toHer()[0]).toMatchObject({ channel: 'whatsapp' });
    expect(toHer()[0]).not.toHaveProperty('contentSid');
  });

  it('has no approved template for that message: outside her window nothing is sent and Ben is told', async () => {
    const job = await booked();
    const dave = await handyman('Dave Example');
    await moved(job.jobId, { to: 'handyman', reason: 'desk' });
    const accepted = await answer((await openOffer(job.jobId))!.id, dave, 'accepted');
    if (accepted.response !== 'accepted') throw new Error('expected an acceptance');

    const result = await notifyCustomerOfHandyman(t.db, seeded.first, accepted.assignmentId, {
      providers,
      now: () => NOW,
    });
    expect(result).toMatchObject({ outcome: 'refused', reason: 'window_shut' });
    expect(toHer()).toEqual([]);
    expect(await cardsOf(job.jobId)).toEqual([
      expect.objectContaining({ kind: 'message_unsent', reason: 'handyman_changed_window_shut' }),
    ]);
  });

  it('goes back to Ben when nobody can take the booked day, and a handyman who is busy that day is never asked', async () => {
    const job = await booked();
    // Dave could do the work, but not on Wednesday.
    const dave = await handyman('Dave Example');
    await inside((scope) =>
      setTypedDay(scope, { partyId: dave, day: WED, isAvailable: false, by: TEST }, NOW),
    );
    // The job was with Ben once before, when nobody had been offered it, and he placed it with Sam.
    // Coming back to him now is a new hand-over, not that old one.
    await inside(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ escalatedToOperatorAt: new Date(NOW.getTime() - 86_400_000) })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId)));
      await appendEvent(scope, {
        type: 'job.escalated_to_operator',
        actor: TEST,
        subjectId: job.jobId,
        payload: { reason: 'no_match' },
        idempotencyKey: `job.escalated_to_operator:${job.jobId}:0`,
        jobId: job.jobId,
      });
    });
    const before = await money(job);
    const seq = await lastSeq();

    expect(await moved(job.jobId, { to: 'handyman', reason: 'desk' })).toMatchObject({
      outcome: 'with_ben',
    });
    expect(await eventTypes(job.jobId, seq)).toContain('job.escalated_to_operator');
    expect(await openOffer(job.jobId)).toBeNull();
    expect(
      await t.admin(`select 1 from offers where job_id = $1 and contractor_party_id = $2`, [job.jobId, dave]),
    ).toEqual([]);
    expect(await cardsOf(job.jobId)).toEqual([expect.objectContaining({ kind: 'unassigned' })]);
    expect(await payloadOf(job.jobId, 'job.escalated_to_operator')).toEqual({ reason: 'no_match' });
    // The customer's booking and money are untouched while it waits on Ben.
    expect(await bookingOf(job.jobId)).toMatchObject({ days: [WED], slot: 'am', move_kind: 'handyman' });
    expect(await money(job)).toEqual(before);
  });

  it('goes back to Ben when the handyman it is offered to declines, and Ben then places it with its day', async () => {
    const job = await booked();
    const dave = await handyman('Dave Example');
    const before = await money(job);
    await moved(job.jobId, { to: 'handyman', reason: 'desk' });
    const offer = (await openOffer(job.jobId))!;
    // While it is in front of Dave, it cannot be moved again.
    const again = await move(job.jobId, { to: 'handyman', reason: 'desk' });
    expect([again.status, await again.json()]).toEqual([409, { error: 'offer_open' }]);

    await answer(offer.id, dave, 'declined');
    const [card] = await cardsOf(job.jobId);
    expect(card).toMatchObject({ kind: 'unassigned' });
    expect(await leadOf(job.jobId)).toBeNull();

    // Ben places it by hand from his queue, as he places any unassigned job.
    const eve = await handyman('Eve Example');
    const placed = await app.request(
      `${API}${API_ROUTES.reassignException.path.replace(':exceptionId', encodeURIComponent(card!.id))}`,
      { method: 'POST', body: JSON.stringify({ contractorPartyId: eve }), headers: as('ben') },
    );
    expect(placed.status).toBe(200);
    expect(await bookingOf(job.jobId)).toMatchObject({
      contractor_party_id: eve,
      days: [WED],
      slot: 'am',
      move_kind: null,
    });
    expect((await leadOf(job.jobId))?.contractor_party_id).toBe(eve);
    expect(await cardsOf(job.jobId)).toEqual([]);
    expect(await money(job)).toEqual(before);
  });

  it('refuses all customer date-change operations while a handyman move is open', async () => {
    const job = await booked();
    await handyman('Dave Example');
    const held = await inside((scope) =>
      holdDateChange(
        scope,
        {
          jobId: job.jobId,
          day: THU,
          slot: 'am',
          by: TEST,
        },
        NOW,
      ),
    );
    await moved(job.jobId, { to: 'handyman', reason: 'desk' });
    await expect(inside((scope) => dateChangePicker(scope, job.jobId, NOW))).rejects.toBeInstanceOf(
      BookingNotConfirmedError,
    );
    await expect(
      inside((scope) =>
        holdDateChange(
          scope,
          {
            jobId: job.jobId,
            day: THU,
            slot: 'am',
            by: TEST,
          },
          NOW,
        ),
      ),
    ).rejects.toBeInstanceOf(BookingNotConfirmedError);
    await expect(
      inside((scope) =>
        confirmDateChange(
          scope,
          {
            jobId: job.jobId,
            changeId: held.changeId,
            acceptedFeePence: held.feePence,
            by: TEST,
          },
          NOW,
        ),
      ),
    ).rejects.toBeInstanceOf(BookingNotConfirmedError);
    expect(await bookingOf(job.jobId)).toMatchObject({ days: [WED], move_kind: 'handyman' });
  });

  it('refuses a handyman whose diary filled after he was offered it, and a job with no booking to move', async () => {
    const job = await booked();
    const dave = await handyman('Dave Example');
    await moved(job.jobId, { to: 'handyman', reason: 'desk' });
    const offer = (await openOffer(job.jobId))!;
    await inside((scope) =>
      setTypedDay(scope, { partyId: dave, day: WED, isAvailable: false, by: TEST }, NOW),
    );
    await expect(answer(offer.id, dave, 'accepted')).rejects.toThrow(/diary full/);
    expect(await bookingOf(job.jobId)).toMatchObject({ contractor_party_id: job.sam });

    // A quoted job nobody has booked has no place to move.
    const sam = await seedFixtureHandyman(t.db, seeded.first, 'Sam Second', NOW);
    const unbooked = await seedQuoteFixture(t.db, seeded.first, { handyman: sam });
    for (const to of ['handyman', 'day'] as const) {
      const refused = await move(unbooked.jobId, { to, reason: 'desk' });
      expect([refused.status, await refused.json()]).toEqual([409, { error: 'not_booked' }]);
    }
  });
});

// ---------------------------------------------------------------- another day

describe('to another day', () => {
  it('sends the customer the link, changes nothing until they pick, then moves with no fee and the deposit carried over', async () => {
    const job = await booked();
    await customerWrites();
    const before = await money(job);
    const beforeBooking = await bookingOf(job.jobId);
    // Left to herself, moving a visit 22 hours away costs the late fee.
    expect((await page(job.token)).dateChangeFeePence).toBe(1500);
    const seq = await lastSeq();

    expect(await moved(job.jobId, { to: 'day', reason: 'desk' })).toEqual({
      jobId: job.jobId,
      to: 'day',
      outcome: 'link_sent',
    });

    // One message, through the gate, with the link to the date picker on her quote page.
    const url = `${API}${quoteLinkPath(job.token)}#change-date`;
    expect(toHer().map((wire) => wire.body)).toEqual([dayMoveWords(url)]);
    expect(toHer()[0]!.body).toContain('there is no fee');
    expect(toHer()[0]).toMatchObject({ channel: 'whatsapp' });

    // Nothing has changed: the same booking, the same handyman, the same money.
    expect(await bookingOf(job.jobId)).toEqual({ ...beforeBooking, move_kind: 'day', move_reason: 'desk' });
    expect((await leadOf(job.jobId))?.contractor_party_id).toBe(job.sam);
    expect(await money(job)).toEqual(before);
    expect(await eventTypes(job.jobId, seq)).toEqual(expect.arrayContaining(['booking.move_requested']));
    expect(await eventTypes(job.jobId, seq)).not.toContain('booking.moved');

    // Her page says we asked, and the fee is gone though the visit is still 22 hours away.
    const asked = await page(job.token);
    expect(asked).toMatchObject({ dateChangeFeePence: 0, dateChangeAsked: true });
    expect(asked.dates.map((date) => date.day)).toContain(THU);

    const hold = await customerPost('holdDateChange', job.token, { day: THU, slot: 'am' });
    expect(hold.status).toBe(200);
    const held = (await hold.json()) as { changeId: string; feePence: number };
    expect(held.feePence).toBe(0);
    // Still nothing changed: a held choice is not a move.
    expect((await bookingOf(job.jobId)).days).toEqual([WED]);

    const confirmed = await customerPost('confirmDateChange', job.token, {
      changeId: held.changeId,
      acceptedFeePence: 0,
    });
    expect(confirmed.status).toBe(200);
    const after = QuotePageView.parse(await confirmed.json());
    expect(after.booking).toMatchObject({
      days: [THU],
      paidPence: before.paidPence,
      balancePence: before.balancePence,
    });
    expect(after.dateChangeAsked).toBeUndefined();

    // The same booking row moved; the same handyman; the price, its lock and the deposit carried over.
    expect(await bookingOf(job.jobId)).toEqual({
      ...beforeBooking,
      days: [THU],
      move_kind: null,
      move_reason: null,
    });
    expect((await leadOf(job.jobId))?.contractor_party_id).toBe(job.sam);
    expect(await money(job)).toEqual(before);
    // No late-change fee line was added to her invoice.
    expect(
      await t.admin(`select 1 from invoices where job_id = $1 and lines::text like '%reschedule_fee%'`, [
        job.jobId,
      ]),
    ).toEqual([]);
    expect(await payloadOf(job.jobId, 'booking.move_closed')).toEqual({
      kind: 'day',
      outcome: 'day_changed',
      feePence: 0,
    });
    expect(await eventTypes(job.jobId, seq)).toEqual(
      expect.arrayContaining([
        'booking.move_requested',
        'booking.held',
        'booking.moved',
        'booking.move_closed',
      ]),
    );
    // Sam is told his customer's day changed, as for any change of date.
    expect(
      await t.admin(
        `select 1 from queue.jobs where type = 'handyman.notify' and payload->>'kind' = 'date_change' and payload->>'jobId' = $1`,
        [job.jobId],
      ),
    ).toHaveLength(1);
    // The waiver ended with the move: a change she starts herself follows the usual rule again.
    expect((await page(job.token)).dateChangeAsked).toBeUndefined();
  });

  it('holds the link for Ben when her window is shut: no template stands in, and the booking stands', async () => {
    const job = await booked();
    const beforeBooking = await bookingOf(job.jobId);
    expect(await moved(job.jobId, { to: 'day', reason: 'handyman_notice' })).toMatchObject({
      outcome: 'link_held',
    });
    expect(toHer()).toEqual([]);
    expect(await cardsOf(job.jobId)).toEqual([
      expect.objectContaining({ kind: 'message_unsent', reason: 'day_move_link_window_shut' }),
    ]);
    // The asking is on record, so the picker has no fee whenever she reaches it.
    expect(await bookingOf(job.jobId)).toEqual({
      ...beforeBooking,
      move_kind: 'day',
      move_reason: 'handyman_notice',
    });
    expect((await page(job.token)).dateChangeFeePence).toBe(0);

    // Once she has written, Ben sends it again from the job and it goes.
    await customerWrites();
    expect(await moved(job.jobId, { to: 'day', reason: 'handyman_notice' })).toMatchObject({
      outcome: 'link_sent',
    });
    expect(toHer()).toHaveLength(1);
  });

  it('shows the desk the booking and its open move on the job sheet, and only Ben may move it', async () => {
    const job = await booked();
    const sheet = async () => {
      const response = await app.request(`${API}${API_ROUTES.jobSheet.path.replace(':jobId', job.jobId)}`, {
        headers: as('ben'),
      });
      expect(response.status).toBe(200);
      return JobSheet.parse(await response.json());
    };
    expect((await sheet()).booking).toEqual({
      days: [WED],
      slot: 'am',
      movable: true,
      dayMovable: true,
      move: null,
    });
    await customerWrites();
    await moved(job.jobId, { to: 'day', reason: 'desk' });
    expect((await sheet()).booking).toMatchObject({
      days: [WED],
      move: { kind: 'day', reason: 'desk', requestedAt: NOW.toISOString() },
    });

    // A handyman may not move a job, and the body is held to the contract.
    const dave = await handyman('Dave Example');
    await inside((scope) =>
      linkLogin(scope, { partyId: dave, provider: 'clerk', subject: 'user_dave_example', by: TEST }),
    );
    expect((await move(job.jobId, { to: 'day', reason: 'desk' }, 'dave')).status).toBe(403);
    const invalid = await app.request(`${API}${API_ROUTES.deskMoveJob.path.replace(':jobId', job.jobId)}`, {
      method: 'POST',
      body: JSON.stringify({ to: 'week', reason: 'desk' }),
      headers: as('ben'),
    });
    expect(invalid.status).toBe(400);
  });

  it('cannot ask for another day while the job is being passed to another handyman', async () => {
    const job = await booked();
    await handyman('Dave Example');
    await moved(job.jobId, { to: 'handyman', reason: 'desk' });
    const refused = await move(job.jobId, { to: 'day', reason: 'desk' });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'offer_open' }]);
    // And her own picker is closed meanwhile: its days would come from a diary that is no longer the job's.
    expect((await page(job.token)).dateChangeFeePence).toBeUndefined();
  });
});

describe('a booked date that cannot stand sends the date picker by itself (ruling 252, the founder’s decision of 18 Nov 2026)', () => {
  /** She writes on WhatsApp: her window opens, and the words are hers to act on. */
  const sheWrites = async (body: string) => {
    const arrived = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: HER_PHONE,
        to: seeded.first.businessPhone,
        body,
        providerMessageId: `SM${randomUUID()}`,
      },
      { now: () => NOW },
    );
    if (arrived.outcome !== 'recorded') throw new Error(arrived.outcome);
    return arrived.turnId;
  };
  /** The queued work of a type for the job: what the worker would run. */
  const queuedFor = (type: string, jobId: string) =>
    t.admin<{ payload: Record<string, string> }>(
      `select payload from queue.jobs where type = $1 and payload->>'jobId' = $2`,
      [type, jobId],
    );
  const dayMove = (payload: Record<string, string>) =>
    runDayMove(
      t.db,
      seeded.first,
      payload as { jobId: string; reason: 'date_clash' | 'booking_change'; subjectId: string },
      { gate: { providers }, webBaseUrl: API, now: NOW },
    );

  it('his day off under a booked visit: the customer is sent the picker, he is told, and Ben has no card', async () => {
    const job = await booked();
    await sheWrites('Morning, just checking you still have me down.');
    // Ben shuts Sam's Wednesday and chooses to move the work, as the diary screen asks.
    const shut = await app.request(
      `${API}${API_ROUTES.setHandymanAvailability.path.replace(':partyId', job.sam)}`,
      {
        method: 'POST',
        body: JSON.stringify({ days: [{ day: WED, isAvailable: false }], clashes: 'move' }),
        headers: as('ben'),
      },
    );
    expect(shut.status).toBe(200);
    expect(await cardsOf(job.jobId)).toEqual([]);
    const [work] = await queuedFor('booking.day_move', job.jobId);
    expect(work?.payload).toEqual({ jobId: job.jobId, reason: 'date_clash', subjectId: job.bookingId });

    expect(await dayMove(work!.payload)).toMatchObject({ outcome: 'sent' });
    const url = `${API}${quoteLinkPath(job.token)}#change-date`;
    expect(toHer().map((wire) => wire.body)).toEqual([dayMoveWords(url)]);
    // The move is asked for, so her picker has no fee; the booking stands until she picks.
    expect(await bookingOf(job.jobId)).toMatchObject({ days: [WED], move_kind: 'day' });
    expect(await page(job.token)).toMatchObject({ dateChangeFeePence: 0, dateChangeAsked: true });
    expect(
      (await queuedFor('handyman.notify', job.jobId)).filter((row) => row.payload.kind === 'day_move_sent'),
    ).toEqual([{ payload: expect.objectContaining({ contractorPartyId: job.sam, kind: 'day_move_sent' }) }]);
    expect(await cardsOf(job.jobId)).toEqual([]);

    // Run again, as a retried job would be: nothing more goes to her or to him.
    await dayMove(work!.payload);
    expect(toHer()).toHaveLength(1);
    expect(
      (await queuedFor('handyman.notify', job.jobId)).filter((row) => row.payload.kind === 'day_move_sent'),
    ).toHaveLength(1);
  });

  it('cards Ben only when the link cannot go: her window is shut', async () => {
    const job = await booked();
    expect(await dayMove({ jobId: job.jobId, reason: 'date_clash', subjectId: job.bookingId })).toMatchObject(
      { outcome: 'not_sent' },
    );
    expect(toHer()).toEqual([]);
    expect(await cardsOf(job.jobId)).toEqual([
      expect.objectContaining({ kind: 'message_unsent', reason: 'day_move_link_window_shut' }),
    ]);
    expect(
      (await queuedFor('handyman.notify', job.jobId)).filter((row) => row.payload.kind === 'day_move_sent'),
    ).toEqual([]);
  });

  it('her own ask to move the date: she is sent her picker with its fee, he is told, and Ben has no card', async () => {
    const job = await booked();
    const asked = await sheWrites('Can we move the booking to another day?');
    expect(await dayMove({ jobId: job.jobId, reason: 'booking_change', subjectId: asked })).toMatchObject({
      outcome: 'sent',
    });
    const url = `${API}${quoteLinkPath(job.token)}#change-date`;
    expect(toHer().map((wire) => wire.body)).toEqual([dateChangeWords(url)]);
    // Her move, not ours: the late fee still applies 22 hours out, and nothing is asked on our side.
    expect(await bookingOf(job.jobId)).toMatchObject({ days: [WED], move_kind: null });
    expect((await page(job.token)).dateChangeFeePence).toBe(1500);
    expect(
      (await queuedFor('handyman.notify', job.jobId)).filter((row) => row.payload.kind === 'day_move_sent'),
    ).toHaveLength(1);
    expect(await cardsOf(job.jobId)).toEqual([]);
  });
});
