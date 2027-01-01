/**
 * A landlord's or property manager's own job opens the landlord's page, and Approve books the day they
 * pick. The intent is the follow-up to the landlord plan's piece 2 (tenant repairs): the price link
 * opens the landlord approval page on a landlord's or manager's own job, with a day choice for Approve,
 * since no tenant gives days there. Approving charges the deposit once, on the card on their plan, and
 * books that day; a day that has gone charges nothing. At a home they let, the day can instead be left
 * to the tenant, as on a tenant's repair (part 3 of the approved landlord-chat plan): the tenant is sent
 * a link with no price and picks a weekday on it.
 *
 * Everything goes through the real public quote routes and the payment webhook. Fake providers, an
 * embedded Postgres, no model; everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { notifyCustomerOfHandyman, receiveMessage, sendPicksCustomerNotice } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
  TenantPickView,
  TREE_WORK_ACCREDITATION,
  TREE_WORK_SCOPE_KEY,
  systemActor,
  type PicksCustomerNoticeKind,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addHome,
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  loadPrincipal,
  payerNameLockOf,
} from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
  type PaymentProvider,
} from '@handy-os/money';
import { joinedPlan } from '@handy-os/money/testing';
import {
  approveWithSavedCard,
  assignByOperator,
  memoryObjectStore,
  placeVisit,
  recordTenantPicksChosen,
  sendTenantPickLink,
  vetHandyman,
  runDayMove,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { changeHandymanAvailability } from './availability';
import { createQuoteLink, draftAgentQuote, judgeInstantPrice, landlordQuoteOf } from '@handy-os/quoting';
import { retryBookingConfirmation, ukDateWords } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
const SECRET = 'whsec_landlord_own_job_test_only';
/** Friday 4 December 2026, 10:00 in the UK. */
const NOW = new Date('2026-12-04T10:00:00Z');
const BY = systemActor('landlord-own-job');
const writing = { by: BY, createdFrom: 'staff' as const };
const HOME = { latitude: 52.9254, longitude: -1.2155 };

let t: TestDatabase;
let business: SeededBusiness;
let providers: FakeProviders;
let payments: FakePaymentProvider;
let app: ReturnType<typeof createApp>;

const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  payments = createFakePaymentProvider({ now: () => new Date() });

  const handyman = await addTestHandyman(t.db, business, {
    skills: ['door_fitting'],
    accreditations: [TREE_WORK_ACCREDITATION],
    base: HOME,
    radiusMiles: 10,
    days: [0, 1, 2, 3, 4, 5, 6],
    now: NOW,
    displayName: 'Sam Lowe',
  });
  await scoped(async (scope) => {
    await vetHandyman(scope, { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW);
    await addIdentifier(scope, {
      partyId: handyman,
      address: { kind: 'phone_e164', value: '+447700900799' },
      source: 'test',
      by: BY,
    });
  });
  app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({}),
      clerkWebhookSigningSecret: null,
      now: () => new Date(),
    },
    photos: memoryObjectStore(),
    notices: { providers, now: () => new Date() },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: `${API}/`,
      webBaseUrl: WEB,
    },
  } as Parameters<typeof createApp>[0]);
}, 300_000);
afterAll(async () => {
  await t?.close();
  vi.useRealTimers();
});

/**
 * A job a landlord or a property manager asked for themselves, priced by Handy, with its price link.
 * No tenant reported it. `at: 'theirs'` puts it at a home on their record, joined to their plan unless
 * `plan` is false; `at: 'elsewhere'` leaves it at an address they do not keep.
 */
async function anOwnJob(
  n: number,
  options: {
    kind?: 'landlord' | 'manager';
    at?: 'theirs' | 'elsewhere';
    plan?: boolean;
    /** The home is let: somebody lives in it and rents it from them. */
    let?: boolean;
    /** Tree work: only Ben places it, with a tree team, once it is paid for. */
    tree?: boolean;
    /** Another job for a landlord an earlier call made, at the same home. */
    again?: Awaited<ReturnType<typeof anOwnJob>>;
  } = {},
): Promise<{
  jobId: string;
  token: string;
  phone: string;
  tenantPhone: string;
  address: string;
  keeper: { partyId: string; landlordId: string; propertyId: string };
}> {
  const phone = options.again?.phone ?? `+4477009007${String(n).padStart(2, '0')}`;
  const kind = options.kind ?? 'landlord';
  const address = `${n} Test Road, Beeston, NG9 2AB`;
  const tenantPhone = `+4477009008${String(n).padStart(2, '0')}`;
  const keeper =
    options.again?.keeper ??
    (await scoped(async (scope) => {
      const landlord = await addLandlord(scope, { ...writing, name: 'Robin Example', phone, kind });
      const { propertyId } = await addHome(scope, {
        ...writing,
        landlordId: landlord.landlordId,
        address,
        ...(kind === 'manager' ? { ownerName: 'Ola Example' } : {}),
        tenants: options.let ? [{ name: 'Sam Example', phone: tenantPhone }] : [],
      });
      return { ...landlord, propertyId };
    }));
  const arrived = await receiveMessage(
    t.db,
    business,
    {
      channel: 'whatsapp',
      from: phone,
      to: business.businessPhone,
      body: "The back door at my flat won't close.",
      providerMessageId: `SM${randomUUID()}`,
    },
    { now: () => new Date() },
  );
  expect(arrived.outcome).toBe('recorded');

  const jobId = await addTestJob(t.db, business, {
    customerPartyId: keeper.partyId,
    postcode: 'NG9 2AB',
    skills: ['door_fitting'],
    location: HOME,
    locationSource: 'postcode',
    ...(options.tree ? { scope: { [TREE_WORK_SCOPE_KEY]: true } } : {}),
  });
  if ((options.at ?? 'theirs') === 'theirs')
    await scoped(async (scope) => {
      if (!options.again) {
        await scope.tx
          .update(schema.properties)
          .set({ latitude: HOME.latitude, longitude: HOME.longitude, locationSource: 'postcode' })
          .where(
            and(
              eq(schema.properties.businessId, scope.businessId),
              eq(schema.properties.id, keeper.propertyId),
            ),
          );
        await appendEvent(scope, {
          type: 'property.address_recorded',
          actor: BY,
          subjectId: keeper.propertyId,
          payload: {},
          idempotencyKey: `own-job:property:${keeper.propertyId}`,
        });
      }
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: keeper.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: BY,
        subjectId: jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `own-job:moved:${jobId}`,
        jobId,
      });
    });

  const drafted = await draftAgentQuote(
    t.db,
    business,
    {
      jobId,
      pricedForPartyId: null,
      lines: [
        {
          lineKey: 'line_1',
          description: 'Rehang the back door',
          category: 'door_fitting',
          minutes: 90,
          materials: [],
          confidence: 0.95,
          assumptions: [],
        },
      ],
      openQuestions: [],
      explanation: 'Rehang the back door',
      flexDays: {},
      attemptKey: `own-job:${jobId}`,
    },
    new Date(),
  );
  await scoped((scope) =>
    judgeInstantPrice(scope, {
      quoteId: drafted.quoteId,
      jobId,
      scopeVersion: 1,
      modelConfident: true,
      note: null,
      lineConfidences: [0.95],
      openQuestionImpacts: [],
      by: BY,
      attemptKey: `own-job:${jobId}`,
      now: new Date(),
    }),
  );
  const { token } = await scoped((scope) => createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY }));
  if (!options.again && (options.at ?? 'theirs') === 'theirs' && (options.plan ?? true))
    await joinedPlan(t.db, business, {
      landlordId: keeper.landlordId,
      propertyIds: [keeper.propertyId],
      at: new Date(),
      provider: payments,
    });
  return { jobId, token, phone, tenantPhone, address, keeper };
}

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, link: string) =>
  `${API}${QUOTE_PAGE_ROUTES[route].replace(':token', link)}`;
const post = (route: keyof typeof QUOTE_PAGE_ROUTES, link: string, body: unknown = {}) =>
  app.request(path(route, link), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const pageOf = async (link: string) =>
  QuotePageView.parse(await (await app.request(path('view', link))).json());
const openedView = async (link: string) => QuotePageView.parse(await (await post('open', link)).json());
const picksOf = async (link: string) =>
  QuotePicksView.parse(await (await app.request(path('picks', link))).json());
const chargesFor = (jobId: string) =>
  payments.cardCharges().filter((charge) => 'jobId' in charge.about && charge.about.jobId === jobId);
const confirmedBookings = (jobId: string) =>
  t.admin<{ day: string; slot: string }>(
    `select to_char(first_day, 'YYYY-MM-DD') as day, slot from bookings
      where business_id = $1 and job_id = $2 and status = 'confirmed' and not offer_hold`,
    [business.businessId, jobId],
  );
const checkoutsOf = (jobId: string) =>
  t.admin<{ status: string }>('select status from checkouts where business_id = $1 and job_id = $2', [
    business.businessId,
    jobId,
  ]);
const sentTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body);

const tenantOn = (jobId: string) =>
  t.admin<{ tenant: string | null }>(
    'select tenant_party_id as tenant from jobs where business_id = $1 and id = $2',
    [business.businessId, jobId],
  );

/** The worker's turn on a booked day that has to move. */
const dayMove = (jobId: string, reason: 'date_clash' | 'booking_change', subjectId: string) =>
  runDayMove(
    t.db,
    business,
    { jobId, reason, subjectId },
    { gate: { providers }, webBaseUrl: WEB, now: new Date() },
  );
const bookingIdOf = async (jobId: string) =>
  (
    await t.admin<{ id: string }>(
      `select id from bookings where business_id = $1 and job_id = $2 and status = 'confirmed'`,
      [business.businessId, jobId],
    )
  )[0]!.id;

/** The worker's turn on what booking queues, as the worker runs it. */
async function runQueue() {
  const ran = new Set<string>();
  for (let round = 0; round < 4; round += 1) {
    const due = await t.admin<{ id: string; type: string; payload: Record<string, string> }>(
      'select id, type, payload from queue.jobs where business_id = $1 and run_at <= $2 order by run_at, created_at',
      [business.businessId, new Date()],
    );
    for (const work of due.filter((each) => !ran.has(each.id))) {
      ran.add(work.id);
      const deps = { providers, now: () => new Date() };
      const p = work.payload;
      if (work.type === 'picks.tell_customer')
        await sendPicksCustomerNotice(
          t.db,
          business,
          { jobId: p.jobId!, kind: p.kind as PicksCustomerNoticeKind, subjectId: p.subjectId! },
          deps,
        );
      if (work.type === 'customer.handyman_assigned')
        await notifyCustomerOfHandyman(t.db, business, p.assignmentId!, deps);
      if (work.type === 'booking.confirm_notice')
        await retryBookingConfirmation(t.db, business, p.bookingId!, deps, p.moveId);
      if (work.type === 'tenant_picks.link_notice')
        await sendTenantPickLink(t.db, business, { jobId: p.jobId! }, { ...deps, publicSiteOrigin: WEB });
    }
  }
}

describe("a landlord's own job on its price link", () => {
  it('opens the landlord page with no tenant days and no date tiers, and joins no page test', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(1);
    const opened = await openedView(job.token);
    expect(opened.repairHome).toContain('1 Test Road');
    expect(opened.landlord).toMatchObject({
      ownJob: true,
      savedCard: { last4: expect.stringMatching(/^\d{4}$/) },
      tenantDays: [],
      bookedUnderLimit: false,
    });
    expect(opened.quote!.dateTiers).toEqual([]);
    // The homeowner's page carries its page test's variation; the landlord's page carries none.
    expect(opened.express).toBeUndefined();

    const picks = await picksOf(job.token);
    expect(picks.instant!.days.length).toBeGreaterThan(0);
    expect(picks.instant!.flexible).toBeNull();
    expect(picks.instant!.priority).toBeNull();

    expect((await post('interaction', job.token, { name: 'quote_opened' })).status).toBe(200);
    const kept = await t.admin<{ n: string }>(
      `select count(*)::text as n from events
        where business_id = $1 and type = 'quote_page.interaction' and subject_id = $2`,
      [business.businessId, opened.quote!.versionId],
    );
    expect(kept).toEqual([{ n: '0' }]);
  });

  it('asks for a day before Approve, then books the day picked and charges the deposit once', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(2);
    const opened = await openedView(job.token);
    const versionId = opened.quote!.versionId!;

    const unpicked = await post('approveSavedCard', job.token, { versionId });
    expect(unpicked.status).toBe(409);
    expect(await unpicked.json()).toEqual({ error: 'pick_a_day' });
    expect(chargesFor(job.jobId)).toEqual([]);

    // Not the first day offered: the landlord's pick, not the soonest, is what is booked.
    const offered = (await picksOf(job.token)).instant!.days;
    const day = offered.at(-1)!.day;
    const slot = offered.at(-1)!.slots[0]!;
    expect(offered[0]!.day).not.toBe(day);
    expect((await post('approveSavedCard', job.token, { versionId, day, slot })).status).toBe(200);
    // Pressed again once it is booked: the same page, nothing more charged.
    expect((await post('approveSavedCard', job.token, { versionId, day, slot })).status).toBe(200);

    expect(chargesFor(job.jobId)).toEqual([
      expect.objectContaining({ amountPence: opened.quote!.deposit.duePence }),
    ]);
    expect(await confirmedBookings(job.jobId)).toEqual([{ day, slot }]);
    const page = await pageOf(job.token);
    expect(page.state).toBe('accepted');
    expect(page.booking).toMatchObject({ days: [day], slot });
    expect(page.landlord?.ownJob).toBe(true);

    await runQueue();
    const told = sentTo(job.phone).join('\n');
    expect(told).toContain("you're booked with Sam on");
    expect(told).not.toMatch(/tenant/i);
  });

  it('charges nothing and books nothing for a day no handyman can do', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(3);
    const opened = await openedView(job.token);
    const offered = (await picksOf(job.token)).instant!.days.map((date) => date.day);
    // Today is never offered: a handyman needs notice.
    expect(offered).not.toContain('2026-12-04');

    const gone = await post('approveSavedCard', job.token, {
      versionId: opened.quote!.versionId!,
      day: '2026-12-04',
      slot: 'pm',
    });
    expect(gone.status).toBe(409);
    expect(await gone.json()).toEqual({ error: 'slot_unavailable' });
    expect(chargesFor(job.jobId)).toEqual([]);
    expect(await checkoutsOf(job.jobId)).toEqual([]);
    expect(await confirmedBookings(job.jobId)).toEqual([]);
    expect((await pageOf(job.token)).state).toBe('open');
  });

  it('books the day picked on a second press after the first was cut short, and charges once', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(8);
    const opened = await openedView(job.token);
    const versionId = opened.quote!.versionId!;
    const offered = (await picksOf(job.token)).instant!.days;
    const first = { day: offered[1]!.day, slot: offered[1]!.slots[0]! };
    const second = { day: offered[3]!.day, slot: offered[3]!.slots[0]! };
    // The provider takes the charge and its answer is lost on the way back.
    const lostReply: PaymentProvider = {
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async (request) => {
          await payments.cards!.charge(request);
          throw new Error('the connection dropped before the card answered');
        },
      },
    };
    // Intent: HAO-1774 part effect-keys, an unknown outcome is held and read back, never charged again:
    // the first press books nothing, and the second finds the charge the provider already has.
    expect(
      await approveWithSavedCard(
        { db: t.db, context: business, provider: lostReply },
        { jobId: job.jobId, versionId, place: first },
        new Date(),
      ),
    ).toBe('waiting');
    expect(await confirmedBookings(job.jobId)).toEqual([]);

    // They press again a minute later, on another day.
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    expect((await post('approveSavedCard', job.token, { versionId, ...second })).status).toBe(200);
    expect(await confirmedBookings(job.jobId)).toEqual([second]);
    expect(await checkoutsOf(job.jobId)).toEqual([{ status: 'paid' }]);
    expect(chargesFor(job.jobId)).toEqual([
      expect.objectContaining({ amountPence: opened.quote!.deposit.duePence }),
    ]);
  });

  it('refuses leaving the day to a tenant there is not', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(4);
    const opened = await openedView(job.token);
    const refused = await post('approveSavedCard', job.token, {
      versionId: opened.quote!.versionId!,
      tenantPicks: true,
    });
    expect(refused.status).toBe(422);
    expect(chargesFor(job.jobId)).toEqual([]);
  });

  it('at a home they let, leaves the day to the tenant, who picks a weekday and sees no price', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(11, { let: true });
    const opened = await openedView(job.token);
    expect(opened.landlord).toMatchObject({ ownJob: true, tenantAtHome: true });
    // The tenant is brought in only by the landlord leaving the day to them.
    expect(await tenantOn(job.jobId)).toEqual([{ tenant: null }]);

    const pressed = await post('approveSavedCard', job.token, {
      versionId: opened.quote!.versionId!,
      tenantPicks: true,
    });
    expect(pressed.status).toBe(200);
    expect(chargesFor(job.jobId)).toEqual([
      expect.objectContaining({ amountPence: opened.quote!.deposit.duePence }),
    ]);
    // Friday 4 December: three days ahead is Monday the 7th at the earliest.
    const named = (await pageOf(job.token)).booking!.days[0]!;
    expect(named >= '2026-12-07').toBe(true);
    expect([0, 6]).not.toContain(new Date(`${named}T12:00:00Z`).getUTCDay());
    expect((await tenantOn(job.jobId))[0]!.tenant).not.toBeNull();

    await runQueue();
    const told = sentTo(job.tenantPhone).join('\n');
    const link = new RegExp(`${WEB}/pick-a-day/([A-Za-z0-9_-]+)`).exec(told)?.[1];
    expect(link).toBeDefined();
    expect(told).not.toMatch(/£/);
    expect(sentTo(job.phone).join('\n')).not.toContain('/pick-a-day/');

    const shown = TenantPickView.parse(
      await (await app.request(`${API}/public/v1/tenant-pick/${link}`)).json(),
    );
    expect(shown.state).toBe('open');
    expect(JSON.stringify(shown)).not.toMatch(/£|pence|price|total/i);
    const other = shown.dates.find((date) => date.day !== named)!;
    const picked = await app.request(`${API}/public/v1/tenant-pick/${link}/day`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ day: other.day, slot: other.slots[0] }),
    });
    expect(picked.status).toBe(200);
    expect(await confirmedBookings(job.jobId)).toEqual([{ day: other.day, slot: other.slots[0] }]);
    // Their own pick is not sent back to them.
    await runQueue();
    expect(sentTo(job.tenantPhone).join('\n')).toBe(told);
    // The tenant on the job does not turn the landlord's page into a tenant's repair.
    expect((await pageOf(job.token)).landlord?.ownJob).toBe(true);
    // The day is the tenant's, so a shut one is Ben's to arrange.
    expect(await dayMove(job.jobId, 'date_clash', await bookingIdOf(job.jobId))).toEqual({
      outcome: 'carded',
      reason: 'tenants_repair',
    });
  });

  // Intent: HAO-1716, tree work is placed by Ben with a tree team; a landlord who paid to leave the day to the tenant still gets the tenant's picker.
  describe('on tree work they paid for', () => {
    const paidLeavingDayToTenant = async (n: number) => {
      vi.setSystemTime(NOW);
      const job = await anOwnJob(n, { let: true, tree: true });
      const opened = await openedView(job.token);
      const pressed = await post('approveSavedCard', job.token, {
        versionId: opened.quote!.versionId!,
        tenantPicks: true,
      });
      expect(pressed.status).toBe(200);
      await runQueue();
      expect(await confirmedBookings(job.jobId)).toEqual([]);
      expect(sentTo(job.tenantPhone).join('\n')).not.toContain('/pick-a-day/');
      return job;
    };
    const teamMember = async () =>
      (
        await t.admin<{ id: string }>(
          `select party_id as id from contractor_profiles where business_id = $1 and $2 = any(accreditations)`,
          [business.businessId, TREE_WORK_ACCREDITATION],
        )
      )[0]!.id;

    const placeFromCard = async (jobId: string) => {
      const member = await teamMember();
      await scoped(async (scope) => {
        const operator = (await loadPrincipal(scope, business.parties.operator))!;
        await assignByOperator(scope, { jobId, contractorPartyId: member, by: operator }, new Date());
      });
      await runQueue();
    };
    const linksTo = (phone: string) => sentTo(phone).filter((body) => body.includes('/pick-a-day/')).length;

    // Intent: HAO-1716, a charge still pending when the landlord left the day to the tenant keeps that choice through the provider's notice to the placing, and sends one price-free link.
    it('sends one link after a pending card charge settles by the provider’s notice and Ben places the team', async () => {
      vi.setSystemTime(NOW);
      const job = await anOwnJob(33, { let: true, tree: true });
      const opened = await openedView(job.token);
      let reference = '';
      const pending: PaymentProvider = {
        ...payments,
        cards: {
          ...payments.cards!,
          charge: async (request) => {
            const taken = await payments.cards!.charge(request);
            if (taken.status !== 'succeeded') throw new Error('the fake card charge did not succeed');
            reference = taken.reference;
            return { status: 'pending', reference };
          },
        },
      };
      await expect(
        approveWithSavedCard(
          { db: t.db, context: business, provider: pending },
          { jobId: job.jobId, versionId: opened.quote!.versionId!, tenantPicks: true },
          new Date(),
        ),
      ).resolves.toBe('waiting');
      const delivery = payments.webhookFor(reference, SECRET, new Date());
      const paid = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      });
      expect(await paid.json()).toMatchObject({ outcome: 'booked' });
      await runQueue();
      expect(linksTo(job.tenantPhone)).toBe(0);

      await placeFromCard(job.jobId);
      expect(linksTo(job.tenantPhone)).toBe(1);
      expect(sentTo(job.tenantPhone).join('\n')).not.toMatch(/£/);
      expect(linksTo(job.phone)).toBe(0);
    }, 300_000);

    // Intent: HAO-1716, when a paid tree job loses its held day before its payment settles, Ben placing the team still makes the tenant the job's contact and sends the one price-free link, on a day at least three weekdays out, with nothing asked of the landlord.
    it('notes the tenant and keeps their three-day window when Ben places a job whose day was lost before settlement', async () => {
      vi.setSystemTime(NOW);
      const job = await anOwnJob(36, { let: true, tree: true });
      const opened = await openedView(job.token);
      let reference = '';
      const pending: PaymentProvider = {
        ...payments,
        cards: {
          ...payments.cards!,
          charge: async (request) => {
            const taken = await payments.cards!.charge(request);
            if (taken.status !== 'succeeded') throw new Error('the fake card charge did not succeed');
            reference = taken.reference;
            return { status: 'pending', reference };
          },
        },
      };
      await expect(
        approveWithSavedCard(
          { db: t.db, context: business, provider: pending },
          { jobId: job.jobId, versionId: opened.quote!.versionId!, tenantPicks: true },
          new Date(),
        ),
      ).resolves.toBe('waiting');
      const [held] = await t.admin<{ day: string }>(
        `select to_char(first_day, 'YYYY-MM-DD') as day from bookings where business_id = $1 and job_id = $2`,
        [business.businessId, job.jobId],
      );
      const operator = await scoped((scope) => loadPrincipal(scope, business.parties.operator));
      const people = await t.admin<{ id: string }>(
        `select party_id as id from contractor_profiles where business_id = $1`,
        [business.businessId],
      );
      for (const { id } of people)
        await scoped((scope) =>
          changeHandymanAvailability(
            scope,
            operator!,
            id,
            { days: [{ day: held!.day, isAvailable: false }], clashes: 'move' },
            new Date(),
          ),
        );
      const delivery = payments.webhookFor(reference, SECRET, new Date());
      await app.request(`${API}/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      });
      await runQueue();
      expect((await tenantOn(job.jobId))[0]!.tenant).toBeNull();
      expect(linksTo(job.tenantPhone)).toBe(0);

      // A Tuesday, so a day two days out is an open weekday the three-day window must still skip.
      const today = new Date('2026-12-08T10:00:00.000Z');
      vi.setSystemTime(today);
      await placeFromCard(job.jobId);
      const [tenant] = await tenantOn(job.jobId);
      expect(tenant!.tenant).not.toBeNull();
      const threads = await t.admin<{ control: string }>(
        `select control from conversations where business_id = $1 and party_id = $2`,
        [business.businessId, tenant!.tenant],
      );
      expect(threads).toEqual([{ control: 'handyman' }]);
      const placed = await confirmedBookings(job.jobId);
      expect(placed).toHaveLength(1);
      const earliest = new Date(today.getTime() + 3 * 86_400_000).toISOString().slice(0, 10);
      expect(placed[0]!.day >= earliest).toBe(true);
      expect(linksTo(job.tenantPhone)).toBe(1);
      expect(sentTo(job.tenantPhone).join('\n')).not.toMatch(/£/);
      expect(linksTo(job.phone)).toBe(0);
    }, 300_000);

    // Intent: HAO-1716, a day still held for a tenant who was left to pick has come inside their window by the time Ben places the team: the team is booked on a later weekday, and a nearer day named on a visit move is refused.
    it('keeps the tenant’s three-day window when Ben places a still-held day that has come too soon', async () => {
      const job = await paidLeavingDayToTenant(37);
      const [held] = await t.admin<{ day: string }>(
        `select day::text as day from job_claims where business_id = $1 and job_id = $2 and status = 'open'`,
        [business.businessId, job.jobId],
      );
      const dayBefore = new Date(`${held!.day}T10:00:00.000Z`);
      dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
      vi.setSystemTime(dayBefore);
      const today = dayBefore.toISOString().slice(0, 10);
      const earliest = new Date(dayBefore.getTime() + 3 * 86_400_000).toISOString().slice(0, 10);
      const member = await teamMember();
      await expect(
        scoped((scope) =>
          placeVisit(
            scope,
            { jobId: job.jobId, contractorPartyId: member, day: today, by: BY, tellCustomer: false },
            new Date(),
          ),
        ),
      ).rejects.toMatchObject({ reason: 'tenant_window' });
      expect(await confirmedBookings(job.jobId)).toEqual([]);

      await placeFromCard(job.jobId);
      const placed = await confirmedBookings(job.jobId);
      expect(placed).toHaveLength(1);
      expect(placed[0]!.day >= earliest).toBe(true);
      expect(linksTo(job.tenantPhone)).toBe(1);
    }, 300_000);

    // Intent: HAO-1716, saving the same team on the same day through a visit move leaves the tenant's open link and its free move alone.
    it('keeps the tenant’s open day move when Ben saves the same team on the same day', async () => {
      const job = await paidLeavingDayToTenant(38);
      await placeFromCard(job.jobId);
      const [placed] = await confirmedBookings(job.jobId);
      const member = await teamMember();
      const openMove = () =>
        t.admin<{ reason: string | null }>(
          `select move_reason as reason from bookings where business_id = $1 and job_id = $2 and status = 'confirmed' and not offer_hold`,
          [business.businessId, job.jobId],
        );
      expect(await openMove()).toEqual([{ reason: 'tenant_picks' }]);

      await scoped((scope) =>
        placeVisit(
          scope,
          { jobId: job.jobId, contractorPartyId: member, day: placed!.day, by: BY, tellCustomer: false },
          new Date(),
        ),
      );
      expect(await openMove()).toEqual([{ reason: 'tenant_picks' }]);
      expect(linksTo(job.tenantPhone)).toBe(1);
    }, 300_000);

    // Intent: HAO-1716, a choice made on a checkout that was not the one paid sends no link: the replacement's own payment decides.
    it('sends no link when the choice was recorded on another checkout than the one paid', async () => {
      vi.setSystemTime(NOW);
      const job = await anOwnJob(34, { let: true, tree: true });
      await scoped((scope) =>
        recordTenantPicksChosen(scope, { jobId: job.jobId, checkoutId: randomUUID(), by: BY }, new Date()),
      );
      const opened = await openedView(job.token);
      const [first] = (await picksOf(job.token)).instant!.days;
      expect(
        (
          await post('approveSavedCard', job.token, {
            versionId: opened.quote!.versionId!,
            day: first!.day,
            slot: first!.slots[0]!,
          })
        ).status,
      ).toBe(200);
      await runQueue();
      await placeFromCard(job.jobId);
      expect(await confirmedBookings(job.jobId)).toHaveLength(1);
      expect(linksTo(job.tenantPhone)).toBe(0);
    }, 300_000);

    // Intent: HAO-1716, a landlord who left the day to the tenant still gets their price-free link when the held day is
    // lost and Ben books the team afterwards, with nothing more asked of the landlord.
    it('sends one link after the held day was lost and Ben books the team on a day of theirs', async () => {
      const job = await paidLeavingDayToTenant(35);
      const [held] = await t.admin<{ day: string }>(
        `select day::text as day from job_claims where business_id = $1 and job_id = $2 and status = 'open'`,
        [business.businessId, job.jobId],
      );
      const people = await t.admin<{ id: string }>(
        `select party_id as id from contractor_profiles where business_id = $1`,
        [business.businessId],
      );
      const operator = await scoped((scope) => loadPrincipal(scope, business.parties.operator));
      for (const { id } of people)
        await scoped((scope) =>
          changeHandymanAvailability(
            scope,
            operator!,
            id,
            { days: [{ day: held!.day, isAvailable: false }], clashes: 'move' },
            new Date(),
          ),
        );
      await runQueue();
      const open = await t.admin<{ kind: string }>(
        `select kind from exceptions where business_id = $1 and job_id = $2 and resolved_at is null`,
        [business.businessId, job.jobId],
      );
      expect(open.map((row) => row.kind)).toContain('unassigned');
      expect(open.map((row) => row.kind)).not.toContain('paid_without_date');
      expect(linksTo(job.tenantPhone)).toBe(0);

      await placeFromCard(job.jobId);
      expect(await confirmedBookings(job.jobId)).toHaveLength(1);
      expect(linksTo(job.tenantPhone)).toBe(1);
      expect(sentTo(job.tenantPhone).join('\n')).not.toMatch(/£/);
      expect(linksTo(job.phone)).toBe(0);
    }, 300_000);

    it('sends the tenant their link once Ben places the tree team from his card', async () => {
      const job = await paidLeavingDayToTenant(31);
      const member = await teamMember();
      await scoped(async (scope) => {
        const operator = (await loadPrincipal(scope, business.parties.operator))!;
        await assignByOperator(
          scope,
          { jobId: job.jobId, contractorPartyId: member, by: operator },
          new Date(),
        );
      });
      await runQueue();
      expect(await confirmedBookings(job.jobId)).toHaveLength(1);
      expect(sentTo(job.tenantPhone).join('\n')).toMatch(new RegExp(`${WEB}/pick-a-day/`));
      expect(sentTo(job.phone).join('\n')).not.toContain('/pick-a-day/');
    }, 300_000);

    it('sends the tenant their link once Ben books the team a day', async () => {
      const job = await paidLeavingDayToTenant(32);
      const member = await teamMember();
      await scoped((scope) =>
        placeVisit(
          scope,
          { jobId: job.jobId, contractorPartyId: member, day: '2026-12-09', by: BY, tellCustomer: false },
          new Date(),
        ),
      );
      await runQueue();
      expect(sentTo(job.tenantPhone).join('\n')).toMatch(new RegExp(`${WEB}/pick-a-day/`));
    }, 300_000);
  });

  it('at a home they let, books the day they pick themselves and tells the tenant the day and arrival', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(12, { let: true });
    const versionId = (await openedView(job.token)).quote!.versionId!;
    const [first] = (await picksOf(job.token)).instant!.days;
    const pick = { day: first!.day, slot: first!.slots[0]! };

    const both = await post('approveSavedCard', job.token, { versionId, ...pick, tenantPicks: true });
    expect(both.status).toBe(422);
    expect((await post('approveSavedCard', job.token, { versionId, ...pick })).status).toBe(200);
    expect(await confirmedBookings(job.jobId)).toEqual([pick]);

    expect((await tenantOn(job.jobId))[0]!.tenant).not.toBeNull();
    expect((await pageOf(job.token)).landlord?.ownJob).toBe(true);

    await runQueue();
    const told = sentTo(job.tenantPhone).join('\n');
    expect(told).toContain("It's booked with Sam on");
    expect(told).toContain('arriving between');
    expect(told).not.toMatch(/£|pick-a-day|quote\//);

    // The tenant asking to move it is not sent the landlord's page.
    const asked = await receiveMessage(
      t.db,
      business,
      {
        channel: 'whatsapp',
        from: `whatsapp:${job.tenantPhone}`,
        to: `whatsapp:${business.businessPhone}`,
        body: 'Can we move it to another day?',
        providerMessageId: `SM${randomUUID().replaceAll('-', '')}`,
      },
      { now: () => new Date() },
    );
    if (asked.outcome !== 'recorded') throw new Error(`the message was ${asked.outcome}`);
    expect(await dayMove(job.jobId, 'booking_change', asked.turnId)).toEqual({
      outcome: 'carded',
      reason: 'tenants_repair',
    });
    // The handyman's diary shutting the day the landlord picked sends the landlord the picker.
    expect(await dayMove(job.jobId, 'date_clash', await bookingIdOf(job.jobId))).toMatchObject({
      outcome: 'sent',
    });
    expect(sentTo(job.phone).at(-1)).toContain('#change-date');
    expect(sentTo(job.tenantPhone).join('\n')).not.toContain('#change-date');

    // The landlord's new day is the tenant's to hear, with no price and no link.
    const heard = sentTo(job.tenantPhone).length;
    const other = (await pageOf(job.token)).dates.find((date) => date.day !== pick.day)!;
    const held = await post('holdDateChange', job.token, { day: other.day, slot: other.slots[0] });
    const { changeId, feePence } = (await held.json()) as { changeId: string; feePence: number };
    const moved = await post('confirmDateChange', job.token, { changeId, acceptedFeePence: feePence });
    expect(moved.status).toBe(200);
    await runQueue();
    const news = sentTo(job.tenantPhone).slice(heard);
    expect(news).toHaveLength(1);
    expect(news[0]).toContain(`It's booked with Sam on ${ukDateWords(other.day)}, arriving between`);
    expect(news[0]).not.toMatch(/£|https?:|quote\//);
  });

  it("opens the landlord page on a property manager's own job at a home they manage", async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(5, { kind: 'manager' });
    const opened = await openedView(job.token);
    expect(opened.repairHome).toContain('5 Test Road');
    expect(opened.landlord).toMatchObject({ ownJob: true, tenantDays: [] });
  });

  it('leaves a landlord’s job at a home not on their record on the homeowner page', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(6, { at: 'elsewhere' });
    const opened = await openedView(job.token);
    expect(opened.landlord).toBeUndefined();
    expect(opened.repairHome).toBeUndefined();
    expect(opened.express).toBeDefined();
  });

  it('offers no saved card for a home not on a plan, and books the day paid for on the pay sheet', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(7, { plan: false });
    const opened = await openedView(job.token);
    expect(opened.landlord).toMatchObject({ ownJob: true, savedCard: null });

    const [first] = (await picksOf(job.token)).instant!.days;
    const started = await post('bookInstant', job.token, {
      day: first!.day,
      slot: first!.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(started.status).toBe(200);
    const reference = QuoteCheckoutStarted.parse(await started.json())
      .payUrl.split('/')
      .at(-1)!;
    payments.settlePayment(reference, new Date());
    const delivery = payments.webhookFor(reference, SECRET, new Date());
    const paid = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    expect(await paid.json()).toMatchObject({ outcome: 'booked' });
    expect(await confirmedBookings(job.jobId)).toEqual([{ day: first!.day, slot: first!.slots[0] }]);
  });

  it('at a home they let, tells the tenant a day paid for on the pay sheet', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(13, { let: true, plan: false });
    const [first] = (await picksOf(job.token)).instant!.days;
    const started = await post('bookInstant', job.token, {
      day: first!.day,
      slot: first!.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    const reference = QuoteCheckoutStarted.parse(await started.json())
      .payUrl.split('/')
      .at(-1)!;
    payments.settlePayment(reference, new Date());
    const delivery = payments.webhookFor(reference, SECRET, new Date());
    const paid = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    expect(await paid.json()).toMatchObject({ outcome: 'booked' });

    expect((await tenantOn(job.jobId))[0]!.tenant).not.toBeNull();
    const page = await pageOf(job.token);
    expect(page.landlord?.ownJob).toBe(true);
    // No tenant gave days, so the landlord can still move the visit to any open day.
    expect(page.dates.length).toBeGreaterThan(0);
    // A later price on it goes out as their own, not as their tenant's report, and takes a name for the invoice.
    expect(await scoped((scope) => landlordQuoteOf(scope, job.jobId))).toBeNull();
    expect(await scoped((scope) => payerNameLockOf(scope, job.jobId))).not.toBe('tenant_repair');
    await runQueue();
    const told = sentTo(job.tenantPhone).join('\n');
    expect(told).toContain("It's booked with Sam on");
    expect(told).toContain('arriving between');
    expect(told).not.toMatch(/£|pick-a-day|quote\//);
  });

  /** The pay sheet's booking of Handy's price with the extras given, settled by the provider's notice. */
  async function paidOnSheet(token: string, extras: Record<string, unknown>) {
    const { started, day } = await startedOnSheet(token, extras);
    if (started.status !== 200) return { started, outcome: null, day };
    return { started, day, ...(await settled(started)) };
  }
  /** Opens the checkout on the first place that still fits the extras, leaving it unpaid. */
  async function startedOnSheet(token: string, extras: Record<string, unknown>) {
    // The extra adds a quarter of an hour, so the first place offered may no longer fit it.
    let started!: Response;
    let day!: { day: string; slot: string };
    places: for (const offered of (await picksOf(token)).instant!.days)
      for (const slot of offered.slots) {
        day = { day: offered.day, slot };
        started = await post('bookInstant', token, {
          day: offered.day,
          slot,
          paymentOption: 'deposit_then_balance',
          ...extras,
        });
        if (
          started.status === 200 ||
          ((await started.clone().json()) as { error?: string }).error !== 'slot_unavailable'
        )
          break places;
      }
    return { started, day };
  }
  async function settled(started: Response) {
    const reference = QuoteCheckoutStarted.parse(await started.json())
      .payUrl.split('/')
      .at(-1)!;
    payments.settlePayment(reference, new Date());
    const delivery = payments.webhookFor(reference, SECRET, new Date());
    const paid = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    return { outcome: (await paid.json()) as { outcome: string } };
  }
  const pickerOf = (view: QuotePageView) => view.serviceOptions?.find((o) => o.option === 'tenant_liaison');
  const factorOf = (jobId: string) =>
    t.admin<{ options: Array<{ option: string; free?: string }> }>(
      `select f->'inputs'->'options' as options
         from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id,
              jsonb_array_elements(v.pricing->'factors') f
        where v.business_id = $1 and q.job_id = $2 and f->>'name' = 'service_option'`,
      [business.businessId, jobId],
    );
  const linePence = (jobId: string) =>
    t.admin<{ labour_pence: number }>(
      `select l.labour_pence from quote_lines l join quote_versions v
         on v.business_id = l.business_id and v.id = l.quote_version_id
         join quotes q on q.business_id = v.business_id and q.id = v.quote_id
        where l.business_id = $1 and q.job_id = $2 and l.line_key = 'service_option:tenant_liaison'`,
      [business.businessId, jobId],
    );

  it("sells the tenant's day picker free on a landlord's first job, then at £25, and sends the tenant the link", async () => {
    vi.setSystemTime(NOW);
    const first = await anOwnJob(21, { let: true, plan: false });
    expect(pickerOf(await openedView(first.token))).toMatchObject({
      label: 'Your tenant picks the day',
      fixedPence: 0,
      free: 'first_job',
    });
    const paid = await paidOnSheet(first.token, { options: ['tenant_liaison'] });
    expect(paid.outcome).toMatchObject({ outcome: 'booked' });
    expect(await linePence(first.jobId)).toEqual([{ labour_pence: 0 }]);
    expect((await factorOf(first.jobId))[0]!.options).toEqual([
      expect.objectContaining({ option: 'tenant_liaison', fixedPence: 0, free: 'first_job' }),
    ]);
    await runQueue();
    const told = sentTo(first.tenantPhone).join('\n');
    expect(told).toMatch(new RegExp(`${WEB}/pick-a-day/[A-Za-z0-9_-]+`));
    expect(told).not.toMatch(/£/);

    // The trial is used: the landlord's next job at the home asks the extra's own price.
    const next = await anOwnJob(21, { let: true, again: first });
    expect(pickerOf(await openedView(next.token))).toMatchObject({ fixedPence: 2_500 });
    expect(pickerOf(await openedView(next.token))?.free).toBeUndefined();
  });

  it('keeps the trial for a landlord whose first choice was never paid', async () => {
    vi.setSystemTime(NOW);
    const first = await anOwnJob(22, { let: true, plan: false });
    // The checkout is opened and left unpaid.
    const { started } = await startedOnSheet(first.token, { options: ['tenant_liaison'] });
    expect(started.status).toBe(200);
    const next = await anOwnJob(22, { let: true, again: first });
    expect(pickerOf(await openedView(next.token))).toMatchObject({ free: 'first_job' });
  });

  it('includes the day picker on a home of their plan, whatever jobs came before', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(23, { let: true });
    expect(pickerOf(await openedView(job.token))).toMatchObject({ fixedPence: 0, free: 'plan' });
  });

  it('records the tenant a landlord names when the home has none, and sends them the link', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(24, { plan: false });
    expect((await openedView(job.token)).landlord?.tenantAtHome).toBeUndefined();
    const tenantMobile = '+447700900881';
    const paid = await paidOnSheet(job.token, {
      options: ['tenant_liaison'],
      tenant: { firstName: 'Priya', mobile: tenantMobile },
    });
    expect(paid.outcome).toMatchObject({ outcome: 'booked' });
    const tenancies = await t.admin<{ given_name: string }>(
      'select given_name from tenancies where business_id = $1 and property_id = $2 and ended_at is null',
      [
        business.businessId,
        (await scoped((s) => s.tx.select().from(schema.jobs).where(eq(schema.jobs.id, job.jobId))))[0]!
          .propertyId,
      ],
    );
    expect(tenancies).toEqual([{ given_name: 'Priya' }]);
    await runQueue();
    expect(sentTo(tenantMobile).join('\n')).toMatch(/\/pick-a-day\//);
  });

  it('refuses the day picker where no tenant is on record and none is named, before anything is held', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(25, { plan: false });
    const none = await paidOnSheet(job.token, { options: ['tenant_liaison'] });
    expect(none.started.status).toBe(409);
    expect(await none.started.json()).toEqual({ error: 'tenant_invalid' });
    const bad = await paidOnSheet(job.token, {
      options: ['tenant_liaison'],
      tenant: { firstName: 'Priya', mobile: 'not a number' },
    });
    expect(bad.started.status).toBe(409);
    expect(await checkoutsOf(job.jobId)).toEqual([]);
  });

  it('does not offer the day picker on a job that is not a landlord’s own', async () => {
    vi.setSystemTime(NOW);
    const job = await anOwnJob(26, { at: 'elsewhere' });
    expect(pickerOf(await pageOf(job.token))).toBeUndefined();
  });
});
