/**
 * Ben moves a booked job (the captain's rule, Handy Street round 2):
 *
 *   another handyman, the same day   the job goes back up on the Feed, urgent, on its booked day, and
 *                                    Ben has the card; the price and the day stay; whoever claims it
 *                                    is given the booking as it stands, and the customer is told
 *                                    "Your handyman is now {name}"
 *   another day                      the customer must agree, so they get a link with new day options;
 *                                    the price lock and the deposit carry over; no fee
 *   pay                              the first handyman's pay for the job is released, no penalty
 *
 * And a handyman running late (the accepted plan for late jobs: no customer waits without knowing):
 * a later visit that no longer fits his day gets the same picker by itself, free.
 *
 * And extra work given a later visit of its own: a visit nobody's list may leave out.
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
  DeskBriefView,
  DeskHomeView,
  HandymanWorkView,
  JobEventTimeline,
  JobSheet,
  MoveJobResult,
  QUOTE_PAGE_ROUTES,
  quoteLinkPath,
  QuoteCheckoutStarted,
  QuotePageView,
  TREE_WORK_SCOPE_KEY,
  systemActor,
  type MoveJobRequest,
  type QueueJobPayload,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { addIdentifier, createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  NotAssignedError,
  previewPayout,
  type FakePaymentProvider,
} from '@handy-os/money';
import {
  assignLead,
  claimJob,
  PicksRefusal,
  proposeExtraWork,
  reportProgress,
  runDayMove,
  sendLateNotice,
  vetHandyman,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob, customerSaidYes, TEST_CENTRE } from '@handy-os/orchestration/testing';
import { setQuotingSetting } from '@handy-os/quoting';
import {
  BookingNotConfirmedError,
  confirmDateChange,
  dateChangePicker,
  holdDateChange,
  recordImportedBooking,
  setTypedDay,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import { parseOperatorArgs, runOperator } from './operator-commands';
import { handymanWork } from './views/handyman';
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
/** The API's clock: NOW unless a test moves on to the day of the visit. */
let clock = NOW;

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
  clock = NOW;
  payments = createFakePaymentProvider({ now: () => NOW });
  providers = createFakeProviders();
  app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        ben: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date(NOW.getTime() + 60 * 24 * 3_600_000),
        },
        dave: {
          provider: 'clerk',
          subject: 'user_dave_example',
          expiresAt: new Date(NOW.getTime() + 60 * 24 * 3_600_000),
        },
      }),
      clerkWebhookSigningSecret: null,
      now: () => clock,
    },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    },
    notices: { providers, now: () => clock },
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

/** Ben vets a handyman for picks: approved and insured, so he may claim a job on the Feed. */
const vetted = async (partyId: string) => {
  await inside((scope) =>
    vetHandyman(scope, { partyId, approved: true, insuredUntil: '2027-11-01', by: TEST }, NOW),
  );
  return partyId;
};
/** Another handyman who can do the job: both skills, based in the middle of town, weekdays nine to six, vetted. */
const handyman = async (displayName: string, skills: readonly string[] = SKILLS) =>
  vetted(await addTestHandyman(t.db, seeded.first, { skills, now: NOW, displayName }));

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
  options: { declined?: string[]; gift?: boolean; rateCard?: boolean; slot?: 'am' | 'pm' } = {},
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
    slot: multiDay ? 'full_day' : (options.slot ?? 'am'),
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
const openClaim = async (jobId: string) =>
  (
    await t.admin<{ id: string; day: string; slot: string; urgent: boolean }>(
      `select id, day::text as day, slot, urgent from job_claims where job_id = $1 and status = 'open'`,
      [jobId],
    )
  )[0] ?? null;
const claim = (jobId: string, contractorPartyId: string) =>
  inside((scope) => claimJob(scope, { jobId, contractorPartyId }, NOW));

// ---------------------------------------------------------------- another handyman, the same day

describe('to another handyman, the same day', () => {
  it.each([false, true])(
    'passes the booked gift on with the same pay to whoever claims it (rate card: %s)',
    async (rateCard) => {
      const job = await booked(false, { gift: true, rateCard });
      const beforePay = await inside((scope) => jobPay(scope, job.sam, job.jobId));
      const [checkout] = await t.admin<{ gift: { label: string; minutes: number } }>(
        `select welcome_gift as gift from checkouts where job_id = $1 and status = 'paid'`,
        [job.jobId],
      );
      expect(checkout!.gift).not.toBeNull();
      const dave = await handyman('Dave Example', [...SKILLS, 'door_fitting']);
      expect(await moved(job.jobId, { to: 'handyman', reason: 'desk' })).toMatchObject({
        outcome: 'offered',
      });
      expect(await openClaim(job.jobId)).toMatchObject({ urgent: true });
      await claim(job.jobId, dave);
      expect(await inside((scope) => jobPay(scope, dave, job.jobId))).toEqual(beforePay);
    },
  );

  it('puts every booked day up across a gap in the original diary, and hands them all over', async () => {
    const job = await booked(true);
    const dave = await handyman('Dave Example');
    const days = [WED, '2026-10-09'];
    expect(await bookingOf(job.jobId)).toMatchObject({ days, slot: 'full_day' });
    expect(await moved(job.jobId, { to: 'handyman', reason: 'desk' })).toMatchObject({ outcome: 'offered' });
    expect(await openClaim(job.jobId)).toMatchObject({ day: WED, slot: 'full_day', urgent: true });
    await claim(job.jobId, dave);
    expect(await bookingOf(job.jobId)).toMatchObject({
      contractor_party_id: dave,
      days,
      slot: 'full_day',
    });
  });

  it('releases the first handyman and his pay, puts it back on the Feed urgent for the booked day, and hands the booking over as it stands', async () => {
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

    // It is back up on the Feed, urgent, for the day the customer booked, and Ben has the card.
    expect(await openClaim(job.jobId)).toMatchObject({ day: WED, slot: 'am', urgent: true });
    expect(await cardsOf(job.jobId)).toEqual([expect.objectContaining({ kind: 'unassigned' })]);

    await claim(job.jobId, dave);
    expect(await openClaim(job.jobId)).toBeNull();
    expect(await cardsOf(job.jobId)).toEqual([]);

    // The place is his: the same day and the same part of it.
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
        'job_claim.opened',
        'assignment.made',
        'booking.handyman_changed',
        'task.assignee_changed',
      ]),
    );
    const record = await app.request(`${API}${API_ROUTES.deskJobEvents.path.replace(':jobId', job.jobId)}`, {
      headers: as('ben'),
    });
    expect(record.status).toBe(200);
    const recorded = JobEventTimeline.parse(await record.json()).events.map((event) => event.type);
    for (const type of ['booking.move_requested', 'assignment.pay_released', 'booking.handyman_changed'])
      expect(recorded).toContain(type);
  });

  it('tells the customer "Your handyman is now {name}" through the gate, once, while her window is open', async () => {
    const job = await booked();
    const dave = await handyman('Dave Example');
    await moved(job.jobId, { to: 'handyman', reason: 'handyman_notice' });
    await claim(job.jobId, dave);
    const lead = (await leadOf(job.jobId))!;
    expect(await payloadOf(job.jobId, 'assignment.pay_released')).toMatchObject({
      reason: 'handyman_notice',
      penaltyPence: 0,
    });
    // The claim queued the customer's notice with the assignment, as it does for any assignment.
    expect(
      await t.admin(
        `select 1 from queue.jobs where type = 'customer.handyman_assigned' and payload->>'assignmentId' = $1`,
        [lead.id],
      ),
    ).toHaveLength(1);

    await customerWrites();
    const tell = () => notifyCustomerOfHandyman(t.db, seeded.first, lead.id, { providers, now: () => NOW });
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
    await claim(job.jobId, dave);
    const lead = (await leadOf(job.jobId))!;

    const result = await notifyCustomerOfHandyman(t.db, seeded.first, lead.id, {
      providers,
      now: () => NOW,
    });
    expect(result).toMatchObject({ outcome: 'refused', reason: 'window_shut' });
    expect(toHer()).toEqual([]);
    expect(await cardsOf(job.jobId)).toEqual([
      expect.objectContaining({ kind: 'message_unsent', reason: 'handyman_changed_window_shut' }),
    ]);
  });

  it('goes up on the Feed even when nobody is free on the booked day, with Ben carded and the money untouched', async () => {
    const job = await booked();
    // Dave could do the work, but not on Wednesday.
    const dave = await handyman('Dave Example');
    await inside((scope) =>
      setTypedDay(scope, { partyId: dave, day: WED, isAvailable: false, by: TEST }, NOW),
    );
    const before = await money(job);

    expect(await moved(job.jobId, { to: 'handyman', reason: 'desk' })).toMatchObject({
      outcome: 'offered',
    });
    expect(await openClaim(job.jobId)).toMatchObject({ day: WED, urgent: true });
    expect(await cardsOf(job.jobId)).toEqual([expect.objectContaining({ kind: 'unassigned' })]);
    // The customer's booking and money are untouched while it waits for a claim.
    expect(await bookingOf(job.jobId)).toMatchObject({ days: [WED], slot: 'am', move_kind: 'handyman' });
    expect(await money(job)).toEqual(before);
  });

  it('is refused a second move while it is up on the Feed; Ben can still place it by hand with its day, which takes the claim', async () => {
    const job = await booked();
    await handyman('Dave Example');
    const before = await money(job);
    await moved(job.jobId, { to: 'handyman', reason: 'desk' });
    const up = (await openClaim(job.jobId))!;
    const again = await move(job.jobId, { to: 'handyman', reason: 'desk' });
    expect([again.status, await again.json()]).toEqual([409, { error: 'offer_open' }]);
    expect(
      await t.admin(`select id from job_claims where job_id = $1 and status = 'open'`, [job.jobId]),
    ).toEqual([{ id: up.id }]);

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
    // The claim is his: nobody else can claim it from the Feed now.
    expect(
      await t.admin(`select status, contractor_party_id from job_claims where id = $1`, [up.id]),
    ).toEqual([{ status: 'claimed', contractor_party_id: eve }]);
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

  it('refuses a claim from a handyman whose diary filled after it went up, and a job with no booking to move', async () => {
    const job = await booked();
    const dave = await handyman('Dave Example');
    await moved(job.jobId, { to: 'handyman', reason: 'desk' });
    await inside((scope) =>
      setTypedDay(scope, { partyId: dave, day: WED, isAvailable: false, by: TEST }, NOW),
    );
    await expect(claim(job.jobId, dave)).rejects.toBeInstanceOf(PicksRefusal);
    expect(await bookingOf(job.jobId)).toMatchObject({ contractor_party_id: job.sam });
    expect(await openClaim(job.jobId)).not.toBeNull();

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

// ---------------------------------------------------------------- running late

/** 9am and 3pm in the UK on the Wednesday. */
const WED_NINE = new Date('2026-10-07T08:00:00Z');
const WED_THREE = new Date('2026-10-07T14:00:00Z');

/** Sam's own morning that day, ahead of the customer's paid afternoon, and his sign-in. */
async function morningBefore(sam: string): Promise<string> {
  const jobId = await addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    postcode: 'NG1 1AA',
    skills: [],
  });
  await inside(async (scope) => {
    await recordImportedBooking(
      scope,
      { jobId, contractorPartyId: sam, days: [WED], slot: 'am', minutes: 240, by: TEST },
      NOW,
    );
    await assignLead(scope, { jobId, contractorPartyId: sam, by: TEST }, NOW);
    await scope.tx
      .update(schema.jobs)
      .set({ stage: 'scheduled' })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.stage_changed',
      actor: TEST,
      subjectId: jobId,
      payload: { from: 'scoping', to: 'scheduled' },
      idempotencyKey: `test:scheduled:${jobId}`,
      jobId,
    });
    await linkLogin(scope, { partyId: sam, provider: 'clerk', subject: 'user_dave_example', by: TEST });
  });
  return jobId;
}

const asSam = (route: 'jobRunningLate' | 'jobProgress', jobId: string, body: unknown) =>
  app.request(`${API}${API_ROUTES[route].path.replace(':jobId', jobId)}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: as('dave'),
  });

/** The worker's turn: every running-late notice waiting on the queue is sent. */
async function sendQueued(): Promise<void> {
  const queued = await t.admin<{ payload: QueueJobPayload<'booking.late_notice'> }>(
    `select payload from queue.jobs where type = 'booking.late_notice' order by id`,
  );
  for (const { payload } of queued)
    await sendLateNotice(t.db, seeded.first, payload, { gate: { providers }, webBaseUrl: WEB, now: clock });
}

describe('running three hours late with a paid afternoon to follow', () => {
  /** Sam, on his four-hour morning, says he is three hours late: the three-hour afternoon cannot end by 6pm. */
  async function threeHoursLate() {
    const later = await booked(false, { slot: 'pm' });
    const morning = await morningBefore(later.sam);
    clock = WED_NINE;
    const tapped = await asSam('jobRunningLate', morning, { minutes: 180 });
    expect([tapped.status, await tapped.json()]).toEqual([200, { told: 1, toMove: 1 }]);
    await sendQueued();
    return later;
  }

  it('texts the later customer the free date picker, which still works after the booked hour', async () => {
    const job = await threeHoursLate();
    const paid = await money(job);
    const asked = toHer().map((wire) => wire.body);
    expect(asked).toEqual([
      expect.stringMatching(
        /^Sam is running about 3 hours late today and your visit no longer fits the rest of the day\. Please choose another day here: https:\/\/app\.handy\.example\.invalid\/\S+#change-date\n\nYour price and your deposit stay the same, and there is no fee\./,
      ),
    ]);
    await sendQueued();
    expect(toHer()).toHaveLength(1);
    expect(await bookingOf(job.jobId)).toMatchObject({
      days: [WED],
      move_kind: 'day',
      move_reason: 'running_late',
    });

    clock = WED_THREE;
    const view = await page(job.token);
    expect(view).toMatchObject({ dateChangeAsked: true, dateChangeFeePence: 0 });
    const hold = await customerPost('holdDateChange', job.token, { day: THU, slot: 'pm' });
    expect(hold.status).toBe(200);
    const held = (await hold.json()) as { changeId: string; feePence: number };
    expect(held.feePence).toBe(0);
    const confirmed = await customerPost('confirmDateChange', job.token, {
      changeId: held.changeId,
      acceptedFeePence: 0,
    });
    expect(confirmed.status).toBe(200);
    expect(await bookingOf(job.jobId)).toMatchObject({ days: [THU], slot: 'pm', move_kind: null });
    expect((await money(job)).invoices).toEqual(paid.invoices);
  });

  it('withdraws the ask when he sets off for that visit after all', async () => {
    const job = await threeHoursLate();
    const setOff = await asSam('jobProgress', job.jobId, { step: 'on_my_way' });
    expect(setOff.status).toBe(200);
    expect(await bookingOf(job.jobId)).toMatchObject({ days: [WED], move_kind: null });
    expect(await payloadOf(job.jobId, 'booking.move_closed')).toMatchObject({ outcome: 'visit_kept' });
  });

  it('does not let the desk move a visit as if its handyman were late', async () => {
    const job = await booked();
    const response = await app.request(`${API}${API_ROUTES.deskMoveJob.path.replace(':jobId', job.jobId)}`, {
      method: 'POST',
      body: JSON.stringify({ to: 'day', reason: 'running_late' }),
      headers: as('ben'),
    });
    expect(response.status).toBe(400);
  });
});

describe('extra work given a later visit', () => {
  const read = async (path: string, who: 'ben' | 'dave') => {
    const response = await app.request(`${API}${path}`, { headers: as(who) });
    expect(response.status).toBe(200);
    return response.json();
  };

  // The accepted plan: only the extra work gets a later day, with the same handyman.
  it('is on the handyman’s Work list, Ben’s home and the 8am count as well as in the diary', async () => {
    const job = await booked();
    await inside((scope) =>
      linkLogin(scope, { partyId: job.sam, provider: 'clerk', subject: 'user_dave_example', by: TEST }),
    );
    clock = WED_NINE;
    const notices = { providers, now: () => clock };
    await customerSaidYes(t.db, seeded.first, job.jobId, new Date('2026-10-06T10:00:00Z'));
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(t.db, seeded.first, { jobId: job.jobId, byPartyId: job.sam, step }, notices);
    await proposeExtraWork(
      t.db,
      seeded.first,
      {
        jobId: job.jobId,
        byPartyId: job.sam,
        line: { title: 'Rehang the shed door', category: 'general_fixing', minutes: 360 },
      },
      { ...notices, quoteLinkUrl: () => `${WEB}${quoteLinkPath(job.token)}` },
    );
    const shown = (await page(job.token)).extraWork!;
    const accepted = await customerPost('acceptExtraWork', job.token, {
      extraWorkId: shown.extraWorkId,
      later: shown.later,
    });
    expect(accepted.status).toBe(200);
    const later = shown.later!;
    expect(later.day > WED).toBe(true);

    // 9am on the later day, the booked Wednesday behind him.
    clock = new Date(`${later.day}T09:00:00Z`);
    const work = HandymanWorkView.parse(await read(API_ROUTES.handymanWork.path, 'dave'));
    expect(work.booked.find((card) => card.jobId === job.jobId)?.extraVisits).toEqual([
      { days: [later.day], slot: later.slot },
    ]);
    const home = DeskHomeView.parse(await read(API_ROUTES.deskHome.path, 'ben'));
    const rows = home.team.find((card) => card.partyId === job.sam)!.customers;
    expect(rows.find((row) => row.jobId === job.jobId)?.bookedDay).toBe(later.day);
    const brief = DeskBriefView.parse(await read(API_ROUTES.deskBrief.path, 'ben'));
    expect(brief.lines).toContain('1 job is on today, and every one has a handyman.');
  });
});

// ---------------------------------------------------------------- agreed outside the app

/**
 * The captain's ask (Dec 2026): a visit rescheduled by phone is moved onto the day of another job
 * and given to a new handyman as accepted, and a job taken offline is added to the same day, with no
 * word to either customer. Driven as the operator drives it, through the program's own commands.
 */
describe('the operator moves a visit and books an offline job', () => {
  /** Thursday 8 October, 13:00 in the UK: Wednesday's visit has gone by and today's morning cut-off has passed. */
  const LATER = new Date('2026-10-08T12:00:00Z');
  const TODAY = THU;

  async function operate(args: string[]) {
    const lines: string[] = [];
    const business = ['--business', seeded.first.businessId];
    await runOperator(
      t.db,
      {
        businessId: seeded.first.businessId,
        businessTradingName: 'Invented Services',
        staging: false,
        twilioFromNumber: '+441632960000',
        resendFromEmail: 'desk@example.invalid',
      },
      parseOperatorArgs([...args, ...business]),
      (line) => lines.push(line),
      { now: LATER },
    );
    return lines.join('\n');
  }
  /** Anything queued that would write to a customer. */
  const customerMessagesQueued = async () =>
    (
      await t.admin<{ n: number }>(
        `select count(*)::int as n from queue.jobs
         where type in ('customer.handyman_assigned', 'booking.confirm_notice')`,
      )
    )[0]!.n;
  const workOf = (partyId: string) => inside((scope) => handymanWork(scope, partyId, null, null, LATER));
  const offline = (handyman: string, day: string) => [
    'offline-job',
    '--handyman',
    handyman,
    '--customer',
    'Odette Offline',
    '--address',
    '3 Invented Row, Nottingham, NG1 1AA',
    '--work',
    'Hang two doors',
    '--day',
    day,
    '--slot',
    'full_day',
    '--minutes',
    '300',
    '--phone',
    '07700 900642',
  ];

  it('moves a past visit waiting on the Feed to today for the new handyman, with a full-day job beside it, telling no customer', async () => {
    const job = await booked();
    const keiron = await handyman('Kei Example');
    // Today is already taken by a full-day job of his.
    await operate([...offline(keiron, TODAY), '--confirm']);
    // Wednesday's visit is moved off its handyman, as the desk does, and its day goes by unclaimed.
    await moved(job.jobId, { to: 'handyman', reason: 'desk' });
    const queued = await customerMessagesQueued();
    const events = await lastSeq();
    const args = ['visit-move', '--job', job.jobId, '--handyman', keiron, '--day', TODAY, '--slot', 'pm'];

    const preview = await operate(args);
    expect(preview).toContain(`then: ${TODAY} pm, Kei Example, accepted`);
    expect(await lastSeq()).toBe(events);

    expect(await operate([...args, '--confirm'])).toContain('the customer is sent nothing now');
    expect(await bookingOf(job.jobId)).toMatchObject({
      id: job.bookingId,
      contractor_party_id: keiron,
      days: [TODAY],
      slot: 'pm',
      move_kind: null,
    });
    expect((await leadOf(job.jobId))?.contractor_party_id).toBe(keiron);
    expect(await openClaim(job.jobId)).toBeNull();
    expect(await eventTypes(job.jobId, events)).toEqual(
      expect.arrayContaining(['booking.moved', 'booking.handyman_changed', 'assignment.made']),
    );
    const work = await workOf(keiron);
    expect(work.booked.map((card) => [card.customerName, card.bookingDay, card.bookingSlot]).sort()).toEqual([
      ['Cara Customer', TODAY, 'pm'],
      ['Odette Offline', TODAY, 'full_day'],
    ]);
    expect(await customerMessagesQueued()).toBe(queued);
    expect(toHer()).toEqual([]);

    // Run again, it changes nothing.
    const after = await lastSeq();
    expect(await operate([...args, '--confirm'])).toContain('Nothing to change.');
    expect(await lastSeq()).toBe(after);
  });

  it('takes the job from the handyman holding it, and tells the customer only when asked', async () => {
    const job = await booked();
    const keiron = await handyman('Kei Example');
    const queued = await customerMessagesQueued();
    await operate([
      'visit-move',
      '--job',
      job.jobId,
      '--handyman',
      keiron,
      '--day',
      '2026-10-09',
      '--tell-customer',
      '--confirm',
    ]);
    expect(await bookingOf(job.jobId)).toMatchObject({
      contractor_party_id: keiron,
      days: ['2026-10-09'],
      slot: 'am',
    });
    expect(await inside((scope) => jobPay(scope, job.sam, job.jobId))).toBeNull();
    expect(await payloadOf(job.jobId, 'assignment.pay_released')).toMatchObject({ penaltyPence: 0 });
    expect(await customerMessagesQueued()).toBe(queued + 1);
  });

  it('records an offline job with nothing that could message the customer, once', async () => {
    const keiron = await handyman('Kei Example');
    const queued = await customerMessagesQueued();
    await operate([...offline(keiron, TODAY), '--confirm']);
    const [card] = (await workOf(keiron)).booked;
    expect(card).toMatchObject({ customerName: 'Odette Offline', bookingDay: TODAY });
    expect(
      await t.admin(
        `select count(*)::int as n from party_identifiers i join parties p on p.id = i.party_id
         where p.display_name = 'Odette Offline'`,
      ),
    ).toEqual([{ n: 0 }]);
    expect(
      await t.admin(
        `select p.access_notes from properties p join jobs j on j.property_id = p.id where j.id = $1`,
        [card!.jobId],
      ),
    ).toEqual([{ access_notes: "Customer's phone: +447700900642" }]);
    expect(await t.admin(`select count(*)::int as n from quotes where job_id = $1`, [card!.jobId])).toEqual([
      { n: 0 },
    ]);
    expect(await customerMessagesQueued()).toBe(queued);
    await expect(operate([...offline(keiron, TODAY), '--confirm'])).rejects.toThrow(/already/);
  });

  /** Intent: tree work is placed only with the tree team, on a visit move too (HAO-1716). */
  it('refuses to move a tree job to a handyman without the tree surgery accreditation, leaving its booking alone', async () => {
    const job = await booked();
    await inside(async (scope) => {
      const mine = and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, job.jobId));
      const [row] = await scope.tx
        .select({ scope: schema.jobs.scope, scopeVersion: schema.jobs.scopeVersion })
        .from(schema.jobs)
        .where(mine);
      await scope.tx
        .update(schema.jobs)
        .set({ scope: { ...(row!.scope as object), [TREE_WORK_SCOPE_KEY]: true } })
        .where(mine);
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: systemActor('test'),
        subjectId: job.jobId,
        payload: { scopeVersion: row!.scopeVersion },
        idempotencyKey: `test:tree-marked:${job.jobId}`,
        jobId: job.jobId,
      });
    });
    const keiron = await handyman('Kei Example');
    const before = await bookingOf(job.jobId);
    const events = await lastSeq();

    await expect(
      operate(['visit-move', '--job', job.jobId, '--handyman', keiron, '--day', '2026-10-09', '--confirm']),
    ).rejects.toThrow(/tree surgery/);

    expect(await bookingOf(job.jobId)).toEqual(before);
    expect((await leadOf(job.jobId))?.contractor_party_id).toBe(job.sam);
    expect(await lastSeq()).toBe(events);
  });

  it('refuses a day gone by', async () => {
    const job = await booked();
    await expect(
      operate(['visit-move', '--job', job.jobId, '--handyman', job.sam, '--day', '2026-10-07']),
    ).rejects.toThrow(/has passed/);
  });
});
