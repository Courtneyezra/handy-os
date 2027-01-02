/**
 * The landlord approves a tenant's repair and the tenant's day is booked. The intent is change 2 of
 * the approved landlord plan (tenant repairs): the landlord approves the price and pays the deposit on
 * the quote page, which offers only the days the tenant gave, with arranging access and a photo report
 * included; paying books that day; the visit is arranged with the tenant, who never sees a price.
 *
 * Everything the landlord does goes through the real public quote routes and the payment webhook, and
 * what is sent through the queue's own work and the one gate. The same intent covers a repair that
 * cannot go as it stands: no day left, a tenant who has moved out, an erasure asked for, a tenant who
 * cannot be told. Once the handyman finishes, the landlord, who alone can confirm the work, is sent
 * their link, and the invoice follows their confirmation (the plan's "the landlord approves and pays").
 * Fake providers, an embedded Postgres, no model; everyone here is invented, on Ofcom's drama numbers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  customerInputSequence,
  notifyCustomerOfHandyman,
  readHandymanThread,
  readDeskWriting,
  receiveMessage,
  sendDeskMessage,
  sendMessage,
  sendPicksCustomerNotice,
} from '@handy-os/comms';
import { createFakeProviders, triedThroughSuspension, type FakeProviders } from '@handy-os/comms/testing';
import {
  QUOTE_PAGE_ROUTES,
  QUOTE_READY_TEMPLATE,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
  TenantPickView,
  queueMaxAttempts,
  systemActor,
  type PicksCustomerNoticeKind,
  type QueueJobPayload,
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
  endTenancy,
  handRepairToLandlord,
  liveTenanciesOf,
  partyForTypedPhone,
} from '@handy-os/identity';
import {
  completeJob as presentBalance,
  createFakeDocumentStore,
  createFakePaymentProvider,
  expireCheckout,
  type FakePaymentProvider,
  setPlanLimits,
  type PaymentProvider,
} from '@handy-os/money';
import { raiseException, resolveException } from '@handy-os/desk';
import { joinedPlan } from '@handy-os/money/testing';
import {
  approveWithSavedCard,
  assignLead,
  bookWithinLandlordLimit,
  closeUnsentQuote,
  completeJob,
  confirmJobFile,
  endTenantPicks,
  memoryObjectStore,
  prepareJobFile,
  reportProgress,
  revalidateCustomerCompletion,
  sendLandlordBookedNotice,
  sendLandlordFinishedNotice,
  sendTenantPickLink,
  vetHandyman,
  watchUnsentQuotes,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import {
  createQuoteLink,
  deliverApprovedQuote,
  draftAgentQuote,
  judgeInstantPrice,
  loadQuoteVersion,
  recordTenantDays,
} from '@handy-os/quoting';
import {
  dateChangePicker,
  holdDateChange,
  retryBookingConfirmation,
  SlotUnavailableError,
} from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { cancelDeskJob } from './actions/job-cancel';
import { createApp } from './app';
import { readyWords } from './desk-writing';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { deskJobCustomer } from './views/customer';
import { exceptionsQueue } from './views/desk';
import { deskHome } from './views/home';
import { myRepair } from './views/landlord-page';
import { loadJobs } from './views/jobs';
import { deskTeamFeedback } from './views/team';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
const SECRET = 'whsec_tenant_repair_test_only';
/** Friday 4 December 2026, 10:00 in the UK. */
const NOW = new Date('2026-12-04T10:00:00Z');
/** The Tuesday morning the tenant is in. */
const TENANT_DAY = '2026-12-08';
const BY = systemActor('tenant-repair-booking');
const writing = { by: BY, createdFrom: 'staff' as const };
const LANDLORD_PHONE = '+447700900961';
const TENANT_PHONE = '+447700900962';
const HOME = { latitude: 52.9254, longitude: -1.2155 };
const MONEY_OR_LINK = /£|https?:\/\/\S*\/q\//;

let t: TestDatabase;
let joiner: string;
const photos = memoryObjectStore();
let business: SeededBusiness;
let providers: FakeProviders;
let payments: FakePaymentProvider;
let app: ReturnType<typeof createApp>;
let jobId: string;
let token: string;
let tenantPartyId: string;

const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business, work);

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
  providers = createFakeProviders();
  payments = createFakePaymentProvider({ now: () => new Date() });

  joiner = await addTestHandyman(t.db, business, {
    skills: ['door_fitting'],
    base: HOME,
    radiusMiles: 10,
    days: [0, 1, 2, 3, 4, 5, 6],
    now: NOW,
    displayName: 'Sam Lowe',
  });
  await scoped(async (scope) => {
    await vetHandyman(scope, { partyId: joiner, approved: true, insuredUntil: '2027-11-01', by: BY }, NOW);
    await addIdentifier(scope, {
      partyId: joiner,
      address: { kind: 'phone_e164', value: '+447700900963' },
      source: 'test',
      by: BY,
    });
  });

  ({ jobId, token, tenantPartyId } = await aPricedRepair(
    { landlordPhone: LANDLORD_PHONE, tenantPhone: TENANT_PHONE, address: '14 Test Road, Beeston, NG9 2AB' },
    [{ day: TENANT_DAY, slot: 'am' }],
  ));
  app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({}),
      clerkWebhookSigningSecret: null,
      now: () => new Date(),
    },
    photos,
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
 * A repair a tenant reported at their landlord's home, handed to the landlord with the days the
 * tenant gave and priced by Handy. Both have written on WhatsApp, so both windows are open.
 */
async function aReportedRepair(
  who: { landlordPhone: string; tenantPhone: string; address: string },
  days: Array<{ day: string; slot: 'am' | 'pm' }>,
) {
  const home = await scoped(async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: who.landlordPhone,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: who.address,
      tenants: [{ name: 'Maya Example', phone: who.tenantPhone }],
    });
    return { propertyId, landlordPartyId: landlord.partyId };
  });
  const tenantPartyId = (
    await scoped((scope) =>
      partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: who.tenantPhone }),
    )
  ).partyId;
  for (const [from, body] of [
    [who.tenantPhone, "The back door won't close."],
    [who.landlordPhone, 'Hello, I have added my flat.'],
  ] as const) {
    const arrived = await receiveMessage(
      t.db,
      business,
      { channel: 'whatsapp', from, to: business.businessPhone, body, providerMessageId: `SM${randomUUID()}` },
      { now: () => new Date() },
    );
    expect(arrived.outcome).toBe('recorded');
  }

  const jobId = await addTestJob(t.db, business, {
    customerPartyId: tenantPartyId,
    postcode: 'NG9 2AB',
    skills: ['door_fitting'],
  });
  await scoped(async (scope) => {
    await scope.tx
      .update(schema.properties)
      .set({ latitude: HOME.latitude, longitude: HOME.longitude, locationSource: 'postcode' })
      .where(
        and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, home.propertyId)),
      );
    await appendEvent(scope, {
      type: 'property.address_recorded',
      actor: BY,
      subjectId: home.propertyId,
      payload: {},
      idempotencyKey: `tenant-repair:property:${home.propertyId}`,
    });
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: home.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: BY,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `tenant-repair:moved:${jobId}`,
      jobId,
    });
    expect(await handRepairToLandlord(scope, { jobId, by: BY })).toBe(true);
    await recordTenantDays(scope, { jobId, days, by: BY });
  });
  return { ...home, jobId, tenantPartyId };
}

/** A reported repair that Handy has priced and whose price has gone nowhere yet. */
async function aRepairPriceUnsent(
  who: Parameters<typeof aReportedRepair>[0],
  days: Parameters<typeof aReportedRepair>[1],
  minutes = 90,
) {
  const repair = await aReportedRepair(who, days);
  const { jobId } = repair;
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
          minutes,
          materials: [],
          confidence: 0.95,
          assumptions: [],
        },
      ],
      openQuestions: [],
      explanation: 'Rehang the back door',
      flexDays: {},
      attemptKey: `tenant-repair:${jobId}`,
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
      attemptKey: `tenant-repair:${jobId}`,
      now: new Date(),
    }),
  );
  return { ...repair, quoteId: drafted.quoteId, versionId: drafted.versionId };
}

/** A reported repair that Handy has priced, with the landlord's link to it. */
async function aPricedRepair(
  who: Parameters<typeof aReportedRepair>[0],
  days: Parameters<typeof aReportedRepair>[1],
  minutes?: number,
) {
  const repair = await aRepairPriceUnsent(who, days, minutes);
  const { token } = await scoped((scope) => createQuoteLink(scope, { quoteId: repair.quoteId, by: BY }));
  return { ...repair, token };
}

/** A second repair, at another home with its own landlord and tenant. */
const another = (n: number, day: string) =>
  aPricedRepair(
    {
      landlordPhone: `+4477009009${n}`,
      tenantPhone: `+4477009009${n + 1}`,
      address: `${n} Test Road, Beeston, NG9 2AB`,
    },
    [{ day, slot: 'am' }],
  );

const path = (route: keyof typeof QUOTE_PAGE_ROUTES, link = token) =>
  `${API}${QUOTE_PAGE_ROUTES[route].replace(':token', link)}`;
const post = (route: keyof typeof QUOTE_PAGE_ROUTES, body: unknown = {}, link = token) =>
  app.request(path(route, link), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const pageOf = async (link = token) =>
  QuotePageView.parse(await (await app.request(path('view', link))).json());

/**
 * The landlord takes a day on the page and the payment provider says the deposit is in. Returns
 * what the provider took.
 */
async function payFor(link: string, day: string, slot: 'am' | 'pm'): Promise<number> {
  const started = await post('bookInstant', { day, slot, paymentOption: 'deposit_then_balance' }, link);
  expect(started.status).toBe(200);
  const reference = QuoteCheckoutStarted.parse(await started.json())
    .payUrl.split('/')
    .at(-1)!;
  const taken = payments.settlePayment(reference, new Date()).amountPence;
  const delivery = payments.webhookFor(reference, SECRET, new Date());
  const paid = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(await paid.json()).toMatchObject({ outcome: 'booked' });
  await runQueue();
  return taken;
}

/** An automatic message to somebody on a job, through the one gate. */
const notify = async (
  toPartyId: string,
  forJob: string,
  words: { body: string; closedWindowTemplate?: { id: string; variables: Record<string, string> } },
) => {
  const preparedThrough = await scoped((scope) => customerInputSequence(scope, toPartyId));
  return sendMessage(
    t.db,
    business,
    {
      sender: 'system.notification',
      approver: systemActor('notification'),
      preparedThrough,
      toPartyId,
      channel: 'whatsapp',
      jobId: forJob,
      idempotencyKey: `tenant-repair:notify:${randomUUID()}`,
      ...words,
    },
    { providers, now: () => new Date() },
  );
};

const sentTo = (phone: string) =>
  providers.messaging.sent.filter((message) => message.to.endsWith(phone)).map((message) => message.body);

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
        await retryBookingConfirmation(t.db, business, p.bookingId!, deps);
      if (work.type === 'landlord_plan.booked_notice')
        await sendLandlordBookedNotice(
          t.db,
          business,
          { jobId: p.jobId!, depositPence: Number(p.depositPence) },
          { ...deps, publicSiteOrigin: WEB },
        );
      if (work.type === 'tenant_picks.link_notice')
        await sendTenantPickLink(t.db, business, { jobId: p.jobId! }, { ...deps, publicSiteOrigin: WEB });
      if (work.type === 'tenant_picks.window_end')
        await scoped((scope) => endTenantPicks(scope, p.jobId!, new Date()));
      if (work.type === 'landlord.finished_notice')
        await sendLandlordFinishedNotice(t.db, business, p.jobId!, { ...deps, publicSiteOrigin: WEB });
    }
  }
}

async function aPhotoFrom(partyId: string, forJob: string) {
  const documentId = randomUUID();
  await scoped(async (scope) => {
    await scope.tx.insert(schema.documents).values({
      id: documentId,
      businessId: scope.businessId,
      kind: 'customer_photo',
      storageKey: `tenant-repair/${documentId}`,
      durability: 'stored',
      retentionClass: 'conversation',
      jobId: forJob,
      partyId,
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: BY,
      subjectId: documentId,
      payload: { kind: 'customer_photo' },
      idempotencyKey: `tenant-repair:document:${documentId}`,
      jobId: forJob,
    });
  });
}

describe("a tenant's repair on the landlord's quote page", () => {
  it('offers only the days the tenant gave, with access and a photo report included and no date tiers', async () => {
    await aPhotoFrom(tenantPartyId, jobId);
    await post('open');
    const view = await pageOf();
    expect(view.repairHome).toContain('14 Test Road');
    expect(view.customerMedia).toHaveLength(1);
    expect(view.quote!.included).toEqual(['photo_report', 'tenant_liaison']);
    expect(view.quote!.dateTiers).toEqual([]);
    // Only the two included options are waived: the alarm check is still the landlord's to add.
    expect(view.serviceOptions?.map((o) => o.option)).toContain('alarm_check');
    expect(view.serviceOptions?.map((o) => o.option)).not.toContain('photo_report');
    expect(view.serviceOptions?.map((o) => o.option)).not.toContain('tenant_liaison');

    const picks = QuotePicksView.parse(await (await app.request(path('picks'))).json());
    expect(picks.instant!.days).toEqual([{ day: TENANT_DAY, slots: ['am'] }]);
    expect(picks.instant!.flexible).toBeNull();
    expect(picks.instant!.priority).toBeNull();
  });

  it('is refused for a day the tenant did not give, and paying for their day books it', async () => {
    const other = await post('bookInstant', {
      day: '2026-12-09',
      slot: 'am',
      paymentOption: 'deposit_then_balance',
    });
    expect([409, 422]).toContain(other.status);

    await payFor(token, TENANT_DAY, 'am');

    const booked = await t.admin<{ day: string; slot: string }>(
      `select to_char(first_day, 'YYYY-MM-DD') as day, slot from bookings
        where business_id = $1 and job_id = $2 and status = 'confirmed' and not offer_hold`,
      [business.businessId, jobId],
    );
    expect(booked).toEqual([{ day: TENANT_DAY, slot: 'am' }]);

    const toTenant = sentTo(TENANT_PHONE);
    expect(toTenant.join('\n')).toContain('booked with Sam on Tuesday 8 December 2026');
    expect(toTenant.filter((body) => MONEY_OR_LINK.test(body))).toEqual([]);
    expect(sentTo(LANDLORD_PHONE)).toEqual([
      'The repair your tenant reported is booked for Tuesday 8 December 2026, arriving between 9am and 1pm. We will arrange the visit with your tenant.',
    ]);
  });

  it('shows the handyman the tenant as the person the visit is with', async () => {
    const record = await scoped(async (scope) => (await loadJobs(scope, [jobId])).get(jobId)!);
    expect(JSON.stringify(record)).toContain('Maya Example');
    expect(JSON.stringify(record)).not.toContain('Robin Example');
    expect((await scoped((scope) => deskJobCustomer(scope, jobId, new Date())))?.name).toBe('Maya Example');
  });

  it('shows the handyman what was said to the tenant, and nothing sent to the landlord', async () => {
    const [job] = await t.admin<{ landlord: string }>(
      'select customer_party_id as landlord from jobs where business_id = $1 and id = $2',
      [business.businessId, jobId],
    );
    expect(await notify(job!.landlord, jobId, { body: `Here it is again: ${WEB}/q/${token}` })).toMatchObject(
      {
        outcome: 'sent',
      },
    );

    const thread = await scoped((scope) =>
      readHandymanThread(scope, { jobId, partyId: joiner, desk: false, now: new Date() }),
    );
    const words = thread!.messages.map((message) => message.body).join('\n');
    expect(words).toContain('booked with Sam on Tuesday 8 December 2026');
    expect(words).not.toContain('The repair your tenant reported is booked');
    expect(words).not.toContain('/q/');
  });

  it('never lets an automatic message take a price or the quote link to the tenant', async () => {
    // The same sender with neither goes, so what is refused below is refused for what it carries.
    expect(await notify(tenantPartyId, jobId, { body: 'We are looking at your back door.' })).toMatchObject({
      outcome: 'sent',
    });
    for (const words of [
      { body: 'The price for your back door is £144.' },
      { body: `Here it is: ${WEB}/q/${token}` },
      {
        body: 'Your quote is ready.',
        closedWindowTemplate: {
          id: QUOTE_READY_TEMPLATE,
          variables: { '1': 'Maya', '2': 'the door', '3': token },
        },
      },
    ])
      expect(await notify(tenantPartyId, jobId, words)).toMatchObject({
        outcome: 'refused',
        detail: "a tenant is never sent the price or the link of their landlord's repair",
      });
  });

  it('lets the booked day be moved only to another day the tenant gave', async () => {
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    await scoped((scope) =>
      recordTenantDays(scope, {
        jobId,
        days: [
          { day: TENANT_DAY, slot: 'am' },
          { day: '2026-12-10', slot: 'pm' },
        ],
        by: BY,
      }),
    );

    const picker = await scoped((scope) => dateChangePicker(scope, jobId, new Date()));
    expect(picker.dates).toEqual([{ day: '2026-12-10', slots: ['pm'] }]);
    await expect(
      scoped((scope) => holdDateChange(scope, { jobId, day: '2026-12-09', slot: 'am', by: BY }, new Date())),
    ).rejects.toThrow(SlotUnavailableError);
  });
});

const currentVersionOf = (jobId: string) =>
  scoped(async (scope) => {
    const [row] = await scope.tx
      .select({ id: schema.quoteVersions.id })
      .from(schema.quoteVersions)
      .innerJoin(
        schema.quotes,
        and(
          eq(schema.quotes.businessId, schema.quoteVersions.businessId),
          eq(schema.quotes.id, schema.quoteVersions.quoteId),
        ),
      )
      .where(
        and(
          eq(schema.quoteVersions.businessId, scope.businessId),
          eq(schema.quotes.jobId, jobId),
          eq(schema.quoteVersions.status, 'approved'),
        ),
      );
    return row!.id;
  });

async function sendThePrice(repair: { jobId: string }) {
  const versionId = await currentVersionOf(repair.jobId);
  const quote = await scoped((scope) => loadQuoteVersion(scope, versionId));
  return deliverApprovedQuote(t.db, business, {
    providers,
    publicSiteOrigin: WEB,
    now: new Date(),
    quoteId: quote!.quoteId,
    versionId,
    jobId: repair.jobId,
  });
}

describe("a tenant's repair that cannot go as it stands", () => {
  it("tells the landlord the day when the tenant's own message cannot go", async () => {
    const repair = await another(71, '2026-12-11');
    for (const channel of ['whatsapp', 'sms'] as const)
      for (const to of ['whatsapp:+447700900972', '+447700900972'])
        providers.messaging.failNext(channel, to, null);

    await post('open', {}, repair.token);
    await payFor(repair.token, '2026-12-11', 'am');

    expect(sentTo('+447700900971').join('\n')).toContain('booked for Friday 11 December 2026');
    expect(sentTo('+447700900972')).toEqual([]);
  });

  it('takes no money, shows no home or photos and carries no link once the tenant has moved out', async () => {
    const repair = await another(73, '2026-12-14');
    await aPhotoFrom(repair.tenantPartyId, repair.jobId);
    expect(await sendThePrice(repair)).toBe(true);
    await post('open', {}, repair.token);
    await scoped(async (scope) => {
      const [tenancy] = await liveTenanciesOf(scope, repair.tenantPartyId);
      await endTenancy(scope, { tenancyId: tenancy!.tenancyId, by: BY });
    });

    const view = await pageOf(repair.token);
    expect(view.repairHome).toBeUndefined();
    expect(view.customerMedia).toBeUndefined();
    const started = await post(
      'bookInstant',
      { day: '2026-12-14', slot: 'am', paymentOption: 'deposit_then_balance' },
      repair.token,
    );
    // Nothing about the quote changed, so the page must not say it did: our team will be in touch.
    expect([started.status, await started.json()]).toEqual([409, { error: 'needs_confirmation' }]);
    // And somebody will be: Ben has the card, and the watch that clears sent quotes leaves it.
    const cards = () =>
      scoped(async (scope) =>
        (await exceptionsQueue(scope, new Date())).items.filter(
          (item) =>
            item.job?.jobId === repair.jobId && item.kind === 'held' && item.reason === 'quote_not_sent',
        ),
      );
    await watchUnsentQuotes(t.db, business, { now: new Date() });
    const [card] = await cards();
    expect(card).toMatchObject({ unsentQuote: { state: 'sent_not_their_home' } });
    const versionId = await currentVersionOf(repair.jobId);
    expect(await closeUnsentQuote(t.db, business, { versionId, byPartyId: business.parties.operator })).toBe(
      'closed',
    );
    await watchUnsentQuotes(t.db, business, { now: new Date() });
    expect(await cards()).toEqual([]);
    expect(
      await notify(repair.landlordPartyId, repair.jobId, { body: `Your quote: ${WEB}/q/${repair.token}` }),
    ).toMatchObject({
      outcome: 'refused',
      detail: 'the tenant no longer rents this home from the landlord who would pay',
    });
  });

  it("takes no money once the tenant's erasure has been asked for", async () => {
    const repair = await another(75, '2026-12-15');
    await post('open', {}, repair.token);
    await scoped(async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.erasureRequests).values({
        id,
        businessId: scope.businessId,
        partyId: repair.tenantPartyId,
        requestedBy: BY,
        verifiedBy: 'call_back',
        requestedAt: new Date(),
      });
      await appendEvent(scope, {
        type: 'erasure.requested',
        actor: BY,
        subjectId: id,
        payload: { partyId: repair.tenantPartyId, verifiedBy: 'call_back' },
        idempotencyKey: `tenant-repair:erasure:${id}`,
        partyId: repair.tenantPartyId,
      });
    });

    const started = await post(
      'bookInstant',
      { day: '2026-12-15', slot: 'am', paymentOption: 'deposit_then_balance' },
      repair.token,
    );
    expect(started.status).not.toBe(200);
  });

  it('puts a repair with none of the tenant’s days left on Ben’s list as one for the tenant to answer', async () => {
    const repair = await another(77, '2026-12-16');
    vi.setSystemTime(new Date('2026-12-17T10:00:00Z'));
    await post('open', {}, repair.token);
    await pageOf(repair.token);

    const { items } = await scoped((scope) => exceptionsQueue(scope, new Date()));
    expect(items.filter((item) => item.job?.jobId === repair.jobId)).toContainEqual(
      expect.objectContaining({ reason: 'no_bookable_dates', tenantsRepair: true }),
    );
    vi.setSystemTime(NOW);
  });
});

describe('Ben writing from a tenant’s repair card', () => {
  const tenantsChat = async () =>
    (
      await t.admin<{ id: string }>('select id from conversations where business_id = $1 and party_id = $2', [
        business.businessId,
        tenantPartyId,
      ])
    )[0]!.id;

  it('sends his own words to the tenant', async () => {
    const conversationId = await tenantsChat();
    expect(
      await scoped((scope) =>
        readDeskWriting(scope, { conversationId, jobId }, business.parties.operator, new Date()),
      ),
    ).toEqual({ channel: 'whatsapp', blocked: null });
    expect(
      await sendDeskMessage(
        t.db,
        business,
        {
          conversationId,
          jobId,
          operatorPartyId: business.parties.operator,
          words: 'Morning Maya, is the side gate left open?',
          requestId: randomUUID(),
        },
        { providers, now: () => new Date() },
      ),
    ).toMatchObject({ outcome: 'sent' });
    expect(sentTo(TENANT_PHONE)).toContain('Morning Maya, is the side gate left open?');
  });

  it('puts no words about the price or its link ready in the tenant’s chat', async () => {
    const ready = (purpose: Parameters<typeof readyWords>[1]['purpose']) =>
      scoped((scope) =>
        readyWords(scope, { jobId, purpose, by: BY }, (link) => `${WEB}/q/${link}`, new Date()),
      );
    for (const purpose of ['pick_day', 'pay_again', 'confirm_work', 'price_late'] as const)
      expect(await ready(purpose)).toEqual({
        words: null,
        why: 'This chat is with the tenant, who is never sent the price or the link. Write to the landlord from their own chat.',
      });
    expect(await ready('cannot_do')).toEqual({
      words: 'Hi Maya, sorry, none of our handymen can take this job on.',
      why: null,
    });
  });
});

const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

/**
 * The handyman travels, arrives, photographs each task before and after, and finishes. `queue` is the
 * worker's turn after each tap.
 */
async function finishTheVisit(forJob: string, queue = runQueue) {
  const deps = { providers, now: () => new Date() };
  for (const step of ['on_my_way', 'arrived'] as const)
    await reportProgress(t.db, business, { jobId: forJob, byPartyId: joiner, step }, deps);
  const tasks = await t.admin<{ id: string }>(
    "select id from tasks where business_id = $1 and job_id = $2 and status <> 'cancelled'",
    [business.businessId, forJob],
  );
  for (const task of tasks)
    for (const kind of ['before', 'after'] as const) {
      const prepared = await prepareJobFile(
        t.db,
        business,
        {
          jobId: forJob,
          byPartyId: joiner,
          kind,
          taskId: task.id,
          contentType: 'image/png',
          byteLength: PNG.byteLength,
          sha256: createHash('sha256').update(PNG).digest('hex'),
        },
        photos,
      );
      if ('durability' in prepared) throw new Error('the photo was already there');
      await photos.receive(prepared.url.slice('/object-uploads/'.length), PNG, 'image/png');
      await confirmJobFile(
        t.db,
        business,
        { jobId: forJob, byPartyId: joiner, documentId: prepared.documentId },
        photos,
      );
    }
  const finish = () =>
    completeJob(
      t.db,
      business,
      {
        jobId: forJob,
        byPartyId: joiner,
        verdict: null,
        reason: null,
        signature: null,
        nothingToReport: true,
        snags: null,
        extras: null,
        accessNotes: null,
      },
      photos,
      deps,
    );
  await finish();
  await queue();
  // His phone sends the tap again, and the queue runs the work a second time.
  await finish();
  await queue();
}

describe("a tenant's repair once the handyman has finished", () => {
  it('asks the landlord once to confirm and pay, and sends the invoice to the landlord only', async () => {
    const [landlordPhone, tenantPhone] = ['+447700900979', '+447700900980'];
    const repair = await aPricedRepair(
      { landlordPhone, tenantPhone, address: '79 Test Road, Beeston, NG9 2AB' },
      [{ day: '2026-12-18', slot: 'am' }],
    );
    await post('open', {}, repair.token);
    await payFor(repair.token, '2026-12-18', 'am');
    const landlordHad = sentTo(landlordPhone).length;
    const tenantHad = sentTo(tenantPhone).length;
    // The visit is two weeks on, so the landlord's WhatsApp window has long shut.
    vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));

    await finishTheVisit(repair.jobId);

    expect(sentTo(landlordPhone).slice(landlordHad)).toEqual([
      `Hi Robin, the repair your tenant reported is finished. See the photos, confirm the work and pay anything left here: ${WEB}/q/${repair.token}`,
    ]);
    expect(
      providers.messaging.sent.filter((message) => message.body.includes('is finished.')).at(-1)?.channel,
    ).toBe('sms');
    const toTenant = sentTo(tenantPhone).slice(tenantHad);
    expect(toTenant).toContain('Sam Lowe has finished. Is everything working properly now?');
    expect(toTenant.filter((body) => MONEY_OR_LINK.test(body))).toEqual([]);

    const tenantBeforeConfirming = sentTo(tenantPhone);
    const confirmed = await post('completion', { verdict: 'happy' }, repair.token);
    expect(confirmed.status).toBe(200);

    expect(
      await t.admin<{ party: string }>(
        `select party_id as party from documents
          where business_id = $1 and job_id = $2 and kind = 'invoice_pdf'`,
        [business.businessId, repair.jobId],
      ),
    ).toEqual([{ party: repair.landlordPartyId }]);
    const asked = sentTo(landlordPhone).slice(landlordHad + 1);
    expect(asked.join('\n')).toContain('£');
    expect(sentTo(tenantPhone)).toEqual(tenantBeforeConfirming);
  });

  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('asks the landlord on the last try of its job while Twilio refuses every send before it', async () => {
    vi.setSystemTime(NOW);
    const [landlordPhone, tenantPhone] = ['+447700900959', '+447700900960'];
    const repair = await aPricedRepair(
      { landlordPhone, tenantPhone, address: '59 Test Road, Beeston, NG9 2AB' },
      [{ day: '2026-12-18', slot: 'am' }],
    );
    await post('open', {}, repair.token);
    await payFor(repair.token, '2026-12-18', 'am');
    vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));
    // The finished notice waits in the queue for the tries below.
    await finishTheVisit(repair.jobId, async () => {});

    const tries = queueMaxAttempts('landlord.finished_notice');
    const told = await triedThroughSuspension(tries, (suspended) =>
      sendLandlordFinishedNotice(t.db, business, repair.jobId, {
        providers: suspended,
        now: () => new Date(),
        publicSiteOrigin: WEB,
      }),
    );
    expect(told.outcomes).toEqual([
      ...Array<{ threw: string }>(tries - 1).fill({
        threw: 'the landlord has not been told the work is finished (retry)',
      }),
      'sent',
    ]);
    expect(told.sent).toEqual([
      expect.objectContaining({
        to: landlordPhone,
        body: `Hi Robin, the repair your tenant reported is finished. See the photos, confirm the work and pay anything left here: ${WEB}/q/${repair.token}`,
      }),
    ]);
  });
});

describe('Ben’s own views of a tenant’s repair', () => {
  it('reads where the job’s talk stands from the tenant’s chat', async () => {
    vi.setSystemTime(NOW);
    const repair = await aReportedRepair(
      {
        landlordPhone: '+447700900987',
        tenantPhone: '+447700900988',
        address: '87 Test Road, Beeston, NG9 2AB',
      },
      [{ day: '2026-12-23', slot: 'am' }],
    );
    expect(
      await notify(repair.tenantPartyId, repair.jobId, { body: 'Does the door still lock?' }),
    ).toMatchObject({ outcome: 'sent' });

    const home = await scoped((scope) => deskHome(scope, new Date()));
    expect(home.pipeline.find((card) => card.jobId === repair.jobId)).toMatchObject({
      place: 'chatting',
      standing: 'customer_turn',
    });
  });

  /** A paid repair, finished, whose landlord then says the work is not right. */
  async function anUnhappyFinish(who: Parameters<typeof aReportedRepair>[0], day: string) {
    vi.setSystemTime(NOW);
    const repair = await aPricedRepair(who, [{ day, slot: 'am' }]);
    await post('open', {}, repair.token);
    await payFor(repair.token, day, 'am');
    vi.setSystemTime(new Date(`${day}T10:00:00Z`));
    await finishTheVisit(repair.jobId);
    const answered = await post(
      'completion',
      { verdict: 'not_happy', reason: 'Maya Example says the door still sticks.' },
      repair.token,
    );
    expect(answered.status).toBe(200);
    return repair;
  }

  it('keeps the tenant’s name out of what the Team tab quotes', async () => {
    const repair = await anUnhappyFinish(
      {
        landlordPhone: '+447700900989',
        tenantPhone: '+447700900990',
        address: '89 Test Road, Beeston, NG9 2AB',
      },
      '2026-12-16',
    );

    const feedback = await scoped((scope) => deskTeamFeedback(scope, joiner, null));
    const words = feedback!.rows.find((row) => row.jobId === repair.jobId && row.kind === 'not_happy')!.words;
    expect(words).toContain('the door still sticks');
    expect(words).not.toContain('Maya');
  });

  it('names the landlord beside the tenant on the card of a finish the landlord is not happy with', async () => {
    const repair = await anUnhappyFinish(
      {
        landlordPhone: '+447700900991',
        tenantPhone: '+447700900992',
        address: '91 Test Road, Beeston, NG9 2AB',
      },
      '2026-12-17',
    );

    const { items } = await scoped((scope) => exceptionsQueue(scope, new Date()));
    expect(
      items.find((item) => item.job?.jobId === repair.jobId && 'completion' in item && item.completion),
    ).toMatchObject({ customerName: 'Maya Example', payerName: 'Robin Example' });
  });
});

/**
 * The agreement's words to a landlord on the plan: a repair within their limit is booked without
 * asking, and they are told straight away, whenever the saved card's payment arrives.
 */
describe("a plan landlord's saved card that is still taking the deposit", () => {
  it('books the repair when the payment notice arrives, and tells the landlord with the way to the price', async () => {
    const [landlordPhone, tenantPhone] = ['+447700900993', '+447700900994'];
    const repair = await aRepairPriceUnsent(
      { landlordPhone, tenantPhone, address: '93 Test Road, Beeston, NG9 2AB' },
      [{ day: '2026-12-23', slot: 'am' }],
    );
    const [landlord] = await scoped((scope) =>
      scope.tx
        .select({ id: schema.landlords.id })
        .from(schema.landlords)
        .where(
          and(
            eq(schema.landlords.businessId, scope.businessId),
            eq(schema.landlords.partyId, repair.landlordPartyId),
          ),
        ),
    );
    await joinedPlan(t.db, business, {
      landlordId: landlord!.id,
      propertyIds: [repair.propertyId],
      at: new Date(),
      provider: payments,
    });
    let reference = '';
    const stillTaking: PaymentProvider = {
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async (request) => {
          reference = (await payments.cards!.charge(request)).reference!;
          return { status: 'pending', reference };
        },
      },
    };
    expect(
      await bookWithinLandlordLimit(
        { db: t.db, context: business, provider: stillTaking },
        { jobId: repair.jobId, versionId: repair.versionId },
        new Date(),
      ),
    ).toBe('waiting');
    await runQueue();
    expect(sentTo(landlordPhone).join('\n')).not.toContain('we have booked it');

    const delivery = payments.webhookFor(reference, SECRET, new Date());
    const deliver = () =>
      app.request(`${API}/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      });
    expect(await (await deliver()).json()).toMatchObject({ outcome: 'booked' });
    expect(await (await deliver()).json()).toMatchObject({ outcome: 'already_settled' });
    // The notice settles the charge's effect too, so nothing is left asking after it (HAO-1774 part
    // effect-keys).
    expect(
      await t.admin<{ operation: string; state: string }>(
        'select operation, state from effect_intents where business_id = $1 and provider_reference = $2',
        [business.businessId, reference],
      ),
    ).toEqual([{ operation: 'charge_saved_card', state: 'confirmed' }]);
    await runQueue();

    const told = sentTo(landlordPhone).filter((body) => body.includes('we have booked it'));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('deposit from your saved card');
    const link = told[0]!.match(/\/q\/([^\s]+)/)![1]!;
    expect((await pageOf(link)).repairHome).toContain('93 Test Road');
    // The plan booked it under the limit, so the page says so.
    expect((await pageOf(link)).landlord?.bookedUnderLimit).toBe(true);
    expect(sentTo(tenantPhone).join('\n')).not.toMatch(MONEY_OR_LINK);
  });
});

describe('a plan landlord’s repair booked within their limit', () => {
  // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
  // refusing sends for longer than its first few tries left the later ones nothing to send with).
  it('tells the landlord on the last try of its job while Twilio refuses every send before it', async () => {
    vi.setSystemTime(NOW);
    const [landlordPhone, tenantPhone] = ['+447700900965', '+447700900966'];
    const repair = await aRepairPriceUnsent(
      { landlordPhone, tenantPhone, address: '65 Test Road, Beeston, NG9 2AB' },
      [{ day: '2026-12-16', slot: 'am' }],
    );
    const [landlord] = await scoped((scope) =>
      scope.tx
        .select({ id: schema.landlords.id })
        .from(schema.landlords)
        .where(
          and(
            eq(schema.landlords.businessId, scope.businessId),
            eq(schema.landlords.partyId, repair.landlordPartyId),
          ),
        ),
    );
    await joinedPlan(t.db, business, {
      landlordId: landlord!.id,
      propertyIds: [repair.propertyId],
      at: new Date(),
      provider: payments,
    });
    expect(
      await bookWithinLandlordLimit(
        { db: t.db, context: business, provider: payments },
        { jobId: repair.jobId, versionId: repair.versionId },
        new Date(),
      ),
    ).toBe('booked');
    const [queued] = await t.admin<{ payload: QueueJobPayload<'landlord_plan.booked_notice'> }>(
      `select payload from queue.jobs where business_id = $1 and type = 'landlord_plan.booked_notice' and payload->>'jobId' = $2`,
      [business.businessId, repair.jobId],
    );

    const tries = queueMaxAttempts('landlord_plan.booked_notice');
    const told = await triedThroughSuspension(tries, (suspended) =>
      sendLandlordBookedNotice(t.db, business, queued!.payload, {
        providers: suspended,
        now: () => new Date(),
        publicSiteOrigin: WEB,
      }),
    );
    expect(told.outcomes).toEqual([
      ...Array<{ threw: string }>(tries - 1).fill({
        threw: 'the landlord has not been told of their plan (retry)',
      }),
      'sent',
    ]);
    expect(told.sent).toEqual([
      expect.objectContaining({
        to: landlordPhone,
        body: expect.stringContaining(
          'Hi Robin, the repair your tenant reported was within your limit, so we have booked it',
        ),
      }),
    ]);
  });
});

/**
 * The £50 price step reaches the landlord's limit and their saved card: a £203 repair is shown,
 * and charged, as £199, so it is within a £200 limit its unstepped total is over.
 */
describe('a plan landlord’s repair priced £203, a £50 step', () => {
  it('is booked within the limit by the price shown, and the card is charged the deposit on it', async () => {
    const [landlordPhone, tenantPhone] = ['+447700900995', '+447700900996'];
    const repair = await aRepairPriceUnsent(
      { landlordPhone, tenantPhone, address: '95 Test Road, Beeston, NG9 2AB' },
      [{ day: '2026-12-23', slot: 'am' }],
      182,
    );
    const [version] = await t.admin<{ total_pence: number }>(
      'select total_pence from quote_versions where id = $1',
      [repair.versionId],
    );
    expect(version!.total_pence).toBe(20_300);
    const [landlord] = await scoped((scope) =>
      scope.tx
        .select({ id: schema.landlords.id })
        .from(schema.landlords)
        .where(
          and(
            eq(schema.landlords.businessId, scope.businessId),
            eq(schema.landlords.partyId, repair.landlordPartyId),
          ),
        ),
    );
    const { planId } = await joinedPlan(t.db, business, {
      landlordId: landlord!.id,
      propertyIds: [repair.propertyId],
      at: new Date(),
      provider: payments,
    });
    await scoped((scope) =>
      setPlanLimits(scope, {
        planId,
        spendingLimitPence: 20_000,
        emergencyLimitPence: 20_000,
        by: BY,
        now: new Date(),
      }),
    );
    expect(
      await bookWithinLandlordLimit(
        { db: t.db, context: business, provider: payments },
        { jobId: repair.jobId, versionId: repair.versionId },
        new Date(),
      ),
    ).toBe('booked');
    const charge = payments.cardCharges().find((c) => 'jobId' in c.about && c.about.jobId === repair.jobId);
    expect(charge?.amountPence).toBe(6_000);
  });
});

describe('the repairs page of a landlord whose repair is priced £203', () => {
  it('shows the price the quote page shows: £199, with the step taken', async () => {
    const repair = await aPricedRepair(
      {
        landlordPhone: '+447700900997',
        tenantPhone: '+447700900998',
        address: '97 Test Road, Beeston, NG9 2AB',
      },
      [{ day: '2026-12-23', slot: 'am' }],
      182,
    );
    const [version] = await t.admin<{ total_pence: number }>(
      'select total_pence from quote_versions where id = $1',
      [repair.versionId],
    );
    expect(version!.total_pence).toBe(20_300);
    expect(await sendThePrice(repair)).toBe(true);
    const detail = await scoped((scope) =>
      myRepair(
        scope,
        repair.landlordPartyId,
        repair.jobId,
        photos,
        'https://api.example.invalid/',
        new Date(),
      ),
    );
    expect(detail?.repair.price?.totalPence).toBe(19_900);
  });
});

describe('a paid tenant’s repair whose day was lost', () => {
  it('offers the landlord only the tenant’s days, in the lead handyman’s diary too, and tells both the one picked', async () => {
    vi.setSystemTime(NOW);
    const lost = await aPricedRepair(
      {
        landlordPhone: '+447700900981',
        tenantPhone: '+447700900982',
        address: '81 Test Road, Beeston, NG9 2AB',
      },
      [
        { day: '2026-12-21', slot: 'am' },
        { day: '2026-12-22', slot: 'pm' },
      ],
    );
    await scoped((scope) =>
      assignLead(scope, { jobId: lost.jobId, contractorPartyId: joiner, by: BY }, new Date()),
    );
    await post('open', {}, lost.token);
    const started = await post(
      'checkout',
      { day: '2026-12-21', slot: 'am', paymentOption: 'deposit_then_balance' },
      lost.token,
    );
    expect(started.status).toBe(200);
    const reference = QuoteCheckoutStarted.parse(await started.json())
      .payUrl.split('/')
      .at(-1)!;

    // The hold runs out, two more of his repairs fill that morning, and news of the payment lands after.
    vi.setSystemTime(new Date(NOW.getTime() + 21 * 60_000));
    for (const n of [83, 85]) {
      const quick = await another(n, '2026-12-21');
      await scoped((scope) =>
        assignLead(scope, { jobId: quick.jobId, contractorPartyId: joiner, by: BY }, new Date()),
      );
      await post('open', {}, quick.token);
      const taken = await post(
        'checkout',
        { day: '2026-12-21', slot: 'am', paymentOption: 'deposit_then_balance' },
        quick.token,
      );
      expect(taken.status).toBe(200);
      const quickReference = QuoteCheckoutStarted.parse(await taken.json())
        .payUrl.split('/')
        .at(-1)!;
      payments.settlePayment(quickReference, new Date());
      const news = payments.webhookFor(quickReference, SECRET, new Date());
      const booked = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: news.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: news.signature },
      });
      expect(await booked.json()).toMatchObject({ outcome: 'booked' });
    }
    payments.settlePayment(reference, new Date(NOW.getTime() + 19 * 60_000));
    const delivery = payments.webhookFor(reference, SECRET, new Date());
    const late = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    expect(await late.json()).toMatchObject({ outcome: 'paid_without_date' });

    const offered = await pageOf(lost.token);
    expect(offered.pickDay).toBe(true);
    expect(offered.dates).toEqual([{ day: '2026-12-22', slots: ['pm'] }]);
    const refused = await post('pickDay', { day: '2026-12-23', slot: 'am' }, lost.token);
    expect(refused.status).toBe(409);

    const picked = await post('pickDay', { day: '2026-12-22', slot: 'pm' }, lost.token);
    expect(picked.status).toBe(200);
    await runQueue();
    expect(sentTo('+447700900982').join('\n')).toContain('booked with Sam on Tuesday 22 December 2026');
    expect(sentTo('+447700900981').join('\n')).toContain(
      'The repair your tenant reported is booked for Tuesday 22 December 2026',
    );
  });
});

/**
 * HAO-568 piece 2: the landlord's price link approves with the card on their plan. One press books
 * the tenant's day and charges the deposit once, at any price; a lapsed or changed price charges
 * nothing; the tenant is told nothing of money.
 */
describe("a plan landlord approving their tenant's repair on the price link", () => {
  async function planned(
    n: number,
    options: {
      card?: boolean;
      onPlan?: boolean;
      limitPence?: number;
      day?: string;
      minutes?: number;
    } = {},
  ) {
    const [landlordPhone, tenantPhone] = [`+4477009009${n}`, `+4477009009${n + 1}`];
    const repair = await aPricedRepair(
      { landlordPhone, tenantPhone, address: `${n} Test Road, Beeston, NG9 2AB` },
      [{ day: options.day ?? '2026-12-09', slot: 'am' }],
      options.minutes,
    );
    const [landlord] = await scoped((scope) =>
      scope.tx
        .select({ id: schema.landlords.id })
        .from(schema.landlords)
        .where(
          and(
            eq(schema.landlords.businessId, scope.businessId),
            eq(schema.landlords.partyId, repair.landlordPartyId),
          ),
        ),
    );
    let planId: string | null = null;
    // A plan needs a home: one that is not the tenant's repair's, for the repair a plan does not cover.
    const elsewhere =
      options.onPlan === false
        ? (
            await scoped((scope) =>
              addHome(scope, {
                ...writing,
                landlordId: landlord!.id,
                address: `${n} Other Road, Beeston, NG9 2AB`,
                tenants: [{ name: 'Noor Example', phone: `+4477009009${n + 2}` }],
              }),
            )
          ).propertyId
        : null;
    if (options.card ?? true) {
      ({ planId } = await joinedPlan(t.db, business, {
        landlordId: landlord!.id,
        propertyIds: options.onPlan === false ? [elsewhere!] : [repair.propertyId],
        at: new Date(),
        provider: payments,
      }));
      if (options.limitPence !== undefined)
        await scoped((scope) =>
          setPlanLimits(scope, {
            planId: planId!,
            spendingLimitPence: options.limitPence!,
            emergencyLimitPence: options.limitPence!,
            by: BY,
            now: new Date(),
          }),
        );
    }
    return { ...repair, tenantPhone, landlordPhone };
  }
  const chargesFor = (jobId: string) =>
    payments.cardCharges().filter((charge) => 'jobId' in charge.about && charge.about.jobId === jobId);
  const openedView = async (token: string) =>
    QuotePageView.parse(await (await post('open', {}, token)).json());
  const approve = (token: string, versionId: string) => post('approveSavedCard', { versionId }, token);
  const checkoutsOf = (jobId: string) =>
    scoped((scope) =>
      scope.tx
        .select({ id: schema.checkouts.id })
        .from(schema.checkouts)
        .where(and(eq(schema.checkouts.businessId, scope.businessId), eq(schema.checkouts.jobId, jobId))),
    );

  it('shows the saved card on the landlord view, and books and charges the deposit once, over their limit', async () => {
    vi.setSystemTime(NOW);
    // A limit below the price: only the landlord's own press books it.
    const repair = await planned(31, { limitPence: 100 });
    const opened = await openedView(repair.token);
    expect(opened.landlord).toMatchObject({
      savedCard: { last4: expect.stringMatching(/^\d{4}$/) },
      limitPence: 100,
      withinLimit: false,
      tenantDays: [{ day: '2026-12-09', slot: 'am' }],
      bookedUnderLimit: false,
    });
    const deposit = opened.quote!.deposit.duePence;

    expect((await approve(repair.token, opened.quote!.versionId!)).status).toBe(200);
    // Pressed again, once it is booked: the same page, nothing more charged.
    expect((await approve(repair.token, opened.quote!.versionId!)).status).toBe(200);

    expect(chargesFor(repair.jobId)).toEqual([expect.objectContaining({ amountPence: deposit })]);
    expect(await checkoutsOf(repair.jobId)).toHaveLength(1);
    const page = await pageOf(repair.token);
    expect(page.state).toBe('accepted');
    expect(page.booking?.days).toEqual(['2026-12-09']);
    // The landlord pressed it: the plan did not book it under the limit.
    expect(page.landlord?.bookedUnderLimit).toBe(false);

    await runQueue();
    expect(sentTo(repair.tenantPhone).join('\n')).not.toMatch(MONEY_OR_LINK);
  });

  describe('when the landlord leaves the day to their tenant', () => {
    const tenantApi = (link: string, tail = '') => `${API}/public/v1/tenant-pick/${link}${tail}`;
    const tenantTokenOf = async (jobId: string) =>
      (
        await scoped((scope) =>
          scope.tx
            .select({ token: schema.jobs.tenantPickToken })
            .from(schema.jobs)
            .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId))),
        )
      )[0]!.token;
    const isWeekday = (day: string) => ![0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());

    it('books a named weekday three days ahead, sends the tenant a link with no price, and lets them move it free', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(51);
      const opened = await openedView(repair.token);
      const pressed = await post(
        'approveSavedCard',
        { versionId: opened.quote!.versionId!, tenantPicks: true },
        repair.token,
      );
      expect(pressed.status).toBe(200);
      const named = (await pageOf(repair.token)).booking!;
      // Friday 4 December: three days ahead is Monday the 7th at the earliest, and never a weekend.
      expect(named.days[0]! >= '2026-12-07').toBe(true);
      expect(isWeekday(named.days[0]!)).toBe(true);

      await runQueue();
      const link = await tenantTokenOf(repair.jobId);
      expect(link).toMatch(/^[A-Za-z0-9_-]{38}$/);
      const told = sentTo(repair.tenantPhone).join('\n');
      expect(told).toContain(`${WEB}/pick-a-day/${link}`);
      expect(told).toContain('pencilled in');
      expect(told).not.toMatch(/£/);
      expect(sentTo(repair.landlordPhone).join('\n')).not.toContain('/pick-a-day/');

      const shown = TenantPickView.parse(await (await app.request(tenantApi(link!))).json());
      expect(shown.state).toBe('open');
      expect(JSON.stringify(shown)).not.toMatch(/£|pence|price|total/i);
      expect(shown.dates.length).toBeGreaterThan(0);
      for (const date of shown.dates) expect(isWeekday(date.day)).toBe(true);

      const other = shown.dates.find((date) => date.day !== named.days[0])!;
      const picked = await app.request(tenantApi(link!, '/day'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ day: other.day, slot: other.slots[0] }),
      });
      expect(picked.status).toBe(200);
      expect((await pageOf(repair.token)).booking!.days[0]).toBe(other.day);
      // Moving costs the landlord nothing more than the one deposit.
      expect(chargesFor(repair.jobId)).toHaveLength(1);
      expect(TenantPickView.parse(await (await app.request(tenantApi(link!))).json()).state).toBe('booked');
    });

    // Intent (a reported defect: a queued send had fewer keys than its job has tries, so a provider
    // refusing sends for longer than its first few tries left the later ones nothing to send with).
    it('sends the tenant the link on the last try of its job while Twilio refuses every send before it', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(67);
      const opened = await openedView(repair.token);
      const pressed = await post(
        'approveSavedCard',
        { versionId: opened.quote!.versionId!, tenantPicks: true },
        repair.token,
      );
      expect(pressed.status).toBe(200);
      const link = await tenantTokenOf(repair.jobId);

      const tries = queueMaxAttempts('tenant_picks.link_notice');
      const told = await triedThroughSuspension(tries, (suspended) =>
        sendTenantPickLink(
          t.db,
          business,
          { jobId: repair.jobId },
          { providers: suspended, now: () => new Date(), publicSiteOrigin: WEB },
        ),
      );
      expect(told.outcomes).toEqual([...Array<string>(tries - 1).fill('retry'), 'sent']);
      expect(told.sent).toEqual([
        expect.objectContaining({
          to: repair.tenantPhone,
          body: expect.stringContaining(`${WEB}/pick-a-day/${link}`),
        }),
      ]);
    });

    it('refuses a weekend or a day nobody offered, and a link that is not theirs', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(53);
      const opened = await openedView(repair.token);
      await post(
        'approveSavedCard',
        { versionId: opened.quote!.versionId!, tenantPicks: true },
        repair.token,
      );
      const link = (await tenantTokenOf(repair.jobId))!;
      const choose = (body: unknown, at = link) =>
        app.request(tenantApi(at, '/day'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      // Saturday the 12th is never offered, and the landlord's own quote link opens no tenant page.
      expect((await choose({ day: '2026-12-12', slot: 'am' })).status).toBe(409);
      expect((await app.request(tenantApi(repair.token))).status).toBe(404);
    });

    // Intent (a reported defect: a still-issued day-pick link outlived the tenancy it was made for).
    it('refuses a former tenant their link on both read and write, reveals nothing and keeps the booked day', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(23);
      const opened = await openedView(repair.token);
      await post(
        'approveSavedCard',
        { versionId: opened.quote!.versionId!, tenantPicks: true },
        repair.token,
      );
      const link = (await tenantTokenOf(repair.jobId))!;
      const named = (await pageOf(repair.token)).booking!.days[0];
      const open = TenantPickView.parse(await (await app.request(tenantApi(link))).json());
      const other = open.dates.find((date) => date.day !== named)!;

      await scoped(async (scope) => {
        const [tenancy] = await liveTenanciesOf(scope, repair.tenantPartyId);
        await endTenancy(scope, { tenancyId: tenancy!.tenancyId, by: BY });
      });

      const read = await app.request(tenantApi(link));
      expect([read.status, await read.json()]).toEqual([404, { error: 'not_found' }]);
      const write = await app.request(tenantApi(link, '/day'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ day: other.day, slot: other.slots[0] }),
      });
      expect([write.status, await write.json()]).toEqual([404, { error: 'not_found' }]);
      expect((await pageOf(repair.token)).booking!.days[0]).toBe(named);
    });

    it('leaves the named day standing once the three days pass, and takes no later pick', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(55);
      const opened = await openedView(repair.token);
      await post(
        'approveSavedCard',
        { versionId: opened.quote!.versionId!, tenantPicks: true },
        repair.token,
      );
      const link = (await tenantTokenOf(repair.jobId))!;
      const named = (await pageOf(repair.token)).booking!.days[0];
      const later = new Date(NOW.getTime() + 3 * 24 * 60 * 60_000 + 60_000);
      vi.setSystemTime(later);
      try {
        await runQueue();
        const shown = await (await app.request(tenantApi(link))).json();
        expect(shown).toMatchObject({ state: 'booked', booked: { day: named } });
        const late = await app.request(tenantApi(link, '/day'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ day: '2026-12-15', slot: 'am' }),
        });
        expect(late.status).toBe(409);
        expect((await pageOf(repair.token)).booking!.days[0]).toBe(named);
      } finally {
        vi.setSystemTime(NOW);
      }
    });
  });

  it('tells the landlord a £203 repair is within a £200 limit, as the booking would judge it', async () => {
    vi.setSystemTime(NOW);
    // 182 minutes of door fitting is a £203 version: £199 shown, so within a £200 limit.
    const repair = await planned(49, { limitPence: 20_000, minutes: 182 });
    const opened = await openedView(repair.token);
    expect(opened.quote!.totalPence).toBe(19_900);
    expect(opened.landlord).toMatchObject({ limitPence: 20_000, withinLimit: true });
  });

  // The card was charged and the answer lost: the press is held as waiting, and the retry reads that
  // charge back under its key instead of charging again (HAO-1774 part effect-keys).
  it('charges once when the first press was cut short after the card was charged, and the retry finds that charge', async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(33);
    const opened = await openedView(repair.token);
    const cutShort: PaymentProvider = {
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async (request) => {
          await payments.cards!.charge(request);
          throw new Error('the connection dropped before the card answered');
        },
      },
    };
    await expect(
      approveWithSavedCard(
        { db: t.db, context: business, provider: cutShort },
        { jobId: repair.jobId, versionId: opened.quote!.versionId! },
        new Date(),
      ),
    ).resolves.toBe('waiting');
    expect(await checkoutsOf(repair.jobId)).toHaveLength(1);

    expect((await approve(repair.token, opened.quote!.versionId!)).status).toBe(200);
    expect(await checkoutsOf(repair.jobId)).toHaveLength(1);
    expect(chargesFor(repair.jobId)).toHaveLength(1);
    expect((await pageOf(repair.token)).state).toBe('accepted');
  });

  // HAO-1774 part effect-keys: a charge whose answer is not known, lost or still being taken, is asked
  // after under its own key first, whatever closed its checkout since. Neither the hold running out nor
  // the page's own pay sheet may lead to a second payment that takes the money again and ignores the first.
  describe('while a saved card’s charge for the job has no answer', () => {
    const chargeThenDrop = (): PaymentProvider => ({
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async (request) => {
          await payments.cards!.charge(request);
          throw new Error('the connection dropped before the card answered');
        },
      },
    });
    const dropBeforeCharging = (): PaymentProvider => ({
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async () => {
          throw new Error('the connection dropped before the card was reached');
        },
      },
    });
    const pressWithoutAnswer = async (
      repair: { jobId: string },
      versionId: string,
      provider: () => PaymentProvider,
    ) =>
      expect(
        await approveWithSavedCard(
          { db: t.db, context: business, provider: provider() },
          { jobId: repair.jobId, versionId },
          new Date(),
        ),
      ).toBe('waiting');
    const letHoldRunOut = async (jobId: string) => {
      const [held] = await t.admin<{ id: string; expires_at: Date }>(
        'select id, expires_at from checkouts where business_id = $1 and job_id = $2',
        [business.businessId, jobId],
      );
      vi.setSystemTime(new Date(new Date(held!.expires_at).getTime() + 60_000));
      expect(await scoped((scope) => expireCheckout(scope, held!.id, new Date()))).toBe(true);
    };

    it('books on the charge the card already took, and charges nothing more', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(25, { day: '2026-12-12' });
      const versionId = (await openedView(repair.token)).quote!.versionId!;
      await pressWithoutAnswer(repair, versionId, chargeThenDrop);
      await letHoldRunOut(repair.jobId);

      expect((await approve(repair.token, versionId)).status).toBe(200);
      expect(await checkoutsOf(repair.jobId)).toHaveLength(1);
      expect(chargesFor(repair.jobId)).toHaveLength(1);
      expect((await pageOf(repair.token)).state).toBe('accepted');
      vi.setSystemTime(NOW);
    });

    it('charges nothing while the provider has not said whether the first charge was taken', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(29, { day: '2026-12-13' });
      const versionId = (await openedView(repair.token)).quote!.versionId!;
      await pressWithoutAnswer(repair, versionId, dropBeforeCharging);
      await letHoldRunOut(repair.jobId);

      const refused = await approve(repair.token, versionId);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: 'payment_in_progress' });
      expect(await checkoutsOf(repair.jobId)).toHaveLength(1);
      expect(chargesFor(repair.jobId)).toEqual([]);
      vi.setSystemTime(NOW);
    });

    it('charges nothing again while a charge the provider named is still being taken after its hold ran out', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(69, { day: '2026-12-20' });
      const versionId = (await openedView(repair.token)).quote!.versionId!;
      const stillTaking = (): PaymentProvider => ({
        ...payments,
        cards: {
          ...payments.cards!,
          charge: async () => ({ status: 'pending' as const, reference: 'pi_still_taking_69' }),
        },
      });
      await pressWithoutAnswer(repair, versionId, stillTaking);
      await letHoldRunOut(repair.jobId);

      const refused = await approve(repair.token, versionId);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: 'payment_in_progress' });
      expect(await checkoutsOf(repair.jobId)).toHaveLength(1);
      expect(chargesFor(repair.jobId)).toEqual([]);
      expect((await pageOf(repair.token)).state).not.toBe('accepted');
      vi.setSystemTime(NOW);
    });

    it('refuses the page’s pay sheet and puts up no payment', async () => {
      vi.setSystemTime(NOW);
      const repair = await planned(19, { day: '2026-12-19' });
      const versionId = (await openedView(repair.token)).quote!.versionId!;
      await pressWithoutAnswer(repair, versionId, chargeThenDrop);

      const refused = await post(
        'bookInstant',
        { day: '2026-12-19', slot: 'am', paymentOption: 'deposit_then_balance' },
        repair.token,
      );
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: 'payment_in_progress' });
      expect(
        await t.admin<{ status: string; provider_reference: string | null }>(
          'select status, provider_reference from checkouts where business_id = $1 and job_id = $2',
          [business.businessId, repair.jobId],
        ),
      ).toEqual([{ status: 'open', provider_reference: null }]);
      expect(chargesFor(repair.jobId)).toHaveLength(1);
    });
  });

  // HAO-1774 part effect-keys: the provider's payment notice settles a charge whose answer was lost,
  // before its reference was saved, by the checkout the provider keeps with the payment.
  it('settles a charge that was cut short from the payment notice, and books it once', async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(27, { day: '2026-12-19' });
    const opened = await openedView(repair.token);
    const cutShort: PaymentProvider = {
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async (request) => {
          await payments.cards!.charge(request);
          throw new Error('the connection dropped before the card answered');
        },
      },
    };
    expect(
      await approveWithSavedCard(
        { db: t.db, context: business, provider: cutShort },
        { jobId: repair.jobId, versionId: opened.quote!.versionId! },
        new Date(),
      ),
    ).toBe('waiting');
    const [charge] = chargesFor(repair.jobId);
    const delivery = payments.webhookFor(charge!.reference, SECRET, new Date());
    const deliver = () =>
      app.request(`${API}/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      });

    expect(await (await deliver()).json()).toMatchObject({ outcome: 'booked' });
    expect(await (await deliver()).json()).toMatchObject({ outcome: 'already_settled' });
    const [checkout] = await checkoutsOf(repair.jobId);
    expect(
      await t.admin<{ state: string; provider_reference: string | null }>(
        'select state, provider_reference from effect_intents where business_id = $1 and effect_key = $2',
        [business.businessId, `charge:landlord-booking:${checkout!.id}`],
      ),
    ).toEqual([{ state: 'confirmed', provider_reference: charge!.reference }]);
    expect((await pageOf(repair.token)).state).toBe('accepted');
    expect(chargesFor(repair.jobId)).toHaveLength(1);
  });

  it('refuses a lapsed price and charges nothing', async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(35);
    const opened = await openedView(repair.token);
    vi.setSystemTime(new Date(NOW.getTime() + 10 * 24 * 60 * 60_000));
    const refused = await approve(repair.token, opened.quote!.versionId!);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'price_expired' });
    expect(chargesFor(repair.jobId)).toEqual([]);
    expect(await checkoutsOf(repair.jobId)).toEqual([]);
    vi.setSystemTime(NOW);
  });

  it('refuses a price other than the one that stands, and charges nothing', async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(37);
    await openedView(repair.token);
    const refused = await approve(repair.token, randomUUID());
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'quote_changed' });
    expect(chargesFor(repair.jobId)).toEqual([]);
  });

  it('refuses where no card is held, and shows no saved card on the view', async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(39, { card: false });
    const opened = await openedView(repair.token);
    expect(opened.landlord?.savedCard).toBeNull();
    const refused = await approve(repair.token, opened.quote!.versionId!);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'no_saved_card' });
    expect(chargesFor(repair.jobId)).toEqual([]);
  });

  it('says a payment is already being taken when the provider has one pending, and charges nothing more', async () => {
    vi.setSystemTime(NOW);
    // Another day: the diary's morning of the 9th is full by now.
    const repair = await planned(41, { day: '2026-12-10' });
    const opened = await openedView(repair.token);
    const pending: PaymentProvider = {
      ...payments,
      cards: {
        ...payments.cards!,
        charge: async (request) => {
          const taken = await payments.cards!.charge(request);
          return { status: 'pending' as const, reference: taken.reference ?? 'pending-charge' };
        },
      },
    };
    expect(
      await approveWithSavedCard(
        { db: t.db, context: business, provider: pending },
        { jobId: repair.jobId, versionId: opened.quote!.versionId! },
        new Date(),
      ),
    ).toBe('waiting');
    const refused = await approve(repair.token, opened.quote!.versionId!);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'payment_in_progress' });
    expect(await checkoutsOf(repair.jobId)).toHaveLength(1);
  });

  it('answers a declined card with card_declined, closes the checkout and books nothing', async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(47, { day: '2026-12-11' });
    const opened = await openedView(repair.token);
    payments.declineCards('insufficient_funds');
    try {
      const refused = await approve(repair.token, opened.quote!.versionId!);
      expect(refused.status).toBe(402);
      expect(await refused.json()).toEqual({ error: 'card_declined' });
    } finally {
      payments.declineCards(null);
    }
    const checkouts = await t.admin<{ status: string }>(
      'select status from checkouts where business_id = $1 and job_id = $2',
      [business.businessId, repair.jobId],
    );
    expect(checkouts).toEqual([{ status: 'abandoned' }]);
    expect(chargesFor(repair.jobId)).toEqual([]);
    const booked = await t.admin<{ n: string }>(
      "select count(*)::text as n from bookings where business_id = $1 and job_id = $2 and status = 'confirmed'",
      [business.businessId, repair.jobId],
    );
    expect(booked).toEqual([{ n: '0' }]);
    expect((await pageOf(repair.token)).state).toBe('open');
  });

  it('records no A/B reading for a landlord on a tenant repair', async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(45);
    const opened = await openedView(repair.token);
    const reading = await post('interaction', { name: 'quote_opened' }, repair.token);
    expect(reading.status).toBe(200);
    const kept = await t.admin<{ n: string; p: string | null }>(
      `select count(*)::text as n, min(payload::text) as p from events
        where business_id = $1 and type = 'quote_page.interaction' and subject_id = $2`,
      [business.businessId, opened.quote!.versionId],
    );
    expect(kept).toEqual([{ n: '0', p: null }]);
    expect(opened.landlord).toBeDefined();
  });

  it('offers no saved card for a home that is not on the plan, and refuses its approval', async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(43, { onPlan: false });
    const opened = await openedView(repair.token);
    expect(opened.landlord?.savedCard).toBeNull();
    expect(opened.express).toBeUndefined();
    const refused = await approve(repair.token, opened.quote!.versionId!);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'no_saved_card' });
    expect(chargesFor(repair.jobId)).toEqual([]);
  });

  it("refuses a day picked by the landlord: their tenant's repair is booked on a day the tenant gave", async () => {
    vi.setSystemTime(NOW);
    const repair = await planned(57);
    const opened = await openedView(repair.token);
    const refused = await post(
      'approveSavedCard',
      { versionId: opened.quote!.versionId!, day: '2026-12-10', slot: 'am' },
      repair.token,
    );
    expect(refused.status).toBe(422);
    expect(chargesFor(repair.jobId)).toEqual([]);
    expect((await pageOf(repair.token)).state).toBe('open');
  });
});

describe('a paid tenant’s repair Ben cancels before the visit', () => {
  it('tells the landlord everything paid is refunded, and the tenant only that the visit is off', async () => {
    vi.setSystemTime(NOW);
    const day = '2026-12-14';
    const repair = await aPricedRepair(
      {
        landlordPhone: '+447700900921',
        tenantPhone: '+447700900922',
        address: '21 Test Road, Beeston, NG9 2AB',
      },
      [{ day, slot: 'pm' }],
    );
    const paidPence = await payFor(repair.token, day, 'pm');
    const ben = {
      businessId: business.businessId,
      partyId: business.parties.operator,
      roles: ['operator'] as const,
    };

    const answer = await cancelDeskJob(t.db, ben, repair.jobId, new Date(), {
      notices: { providers, now: () => new Date() },
      payments,
    });

    expect(answer).toEqual({ jobId: repair.jobId, refund: 'refunded', refundPence: paidPence });
    // The Handy Guarantee's words go to the landlord, who paid; the tenant is never shown a price.
    expect(sentTo('+447700900921').at(-1)).toBe(
      `We're sorry: we have had to cancel your booking for Test job on Monday 14 December. As the Handy Guarantee promises, we are refunding everything you paid, £${(paidPence / 100).toFixed(2)}, to the card you paid with. It can take 5 to 10 working days to reach you.`,
    );
    expect(sentTo('+447700900922').at(-1)).toBe(
      "We're sorry: we have had to cancel the visit for Test job on Monday 14 December.",
    );
    expect(sentTo('+447700900922').filter((body) => MONEY_OR_LINK.test(body))).toEqual([]);
  });
});

describe("where a landlord's confirmed repair stands, on the quote page and in Your homes", () => {
  const homeOf = async (repair: { landlordPartyId: string; jobId: string }) =>
    (await scoped((scope) =>
      myRepair(
        scope,
        repair.landlordPartyId,
        repair.jobId,
        photos,
        'https://api.example.invalid/',
        new Date(),
      ),
    ))!;

  /** A repair the landlord has paid the deposit on and the handyman has finished. */
  async function finishedRepair(landlordPhone: string, tenantPhone: string, day: string, street: number) {
    vi.setSystemTime(NOW);
    const repair = await aPricedRepair(
      { landlordPhone, tenantPhone, address: `${street} Test Road, Beeston, NG9 2AB` },
      [{ day, slot: 'am' }],
    );
    await post('open', {}, repair.token);
    await payFor(repair.token, day, 'am');
    vi.setSystemTime(new Date(`${day}T10:00:00Z`));
    await finishTheVisit(repair.jobId);
    return repair;
  }

  it('is not done while another card holds the confirm, and is done once that card clears', async () => {
    const repair = await finishedRepair('+447700900851', '+447700900852', '2026-12-17', 141);
    expect((await homeOf(repair)).repair).toMatchObject({ toConfirm: true, signOff: 'none' });
    await scoped((scope) =>
      raiseException(scope, {
        kind: 'held',
        reason: 'test_issue',
        key: `test_issue:${repair.jobId}`,
        context: {},
        jobId: repair.jobId,
        by: BY,
      }),
    );

    const confirmed = await post('completion', { verdict: 'happy' }, repair.token);
    expect(confirmed.status).toBe(200);
    expect(QuotePageView.parse(await confirmed.json()).completion).toMatchObject({
      status: 'failed',
      customerSigned: true,
      verdict: 'happy',
    });
    expect((await pageOf(repair.token)).booking?.balancePayUrl).toBeNull();
    const held = (await homeOf(repair)).repair;
    expect(held).toMatchObject({
      state: 'booked',
      signOff: 'checking',
      toConfirm: false,
      invoicePence: null,
    });

    await scoped((scope) =>
      resolveException(scope, { key: `test_issue:${repair.jobId}`, resolution: 'cleared', by: BY }),
    );
    await revalidateCustomerCompletion(t.db, business, repair.jobId, photos);
    const passed = await pageOf(repair.token);
    expect(passed.completion).toMatchObject({ status: 'passed' });
    // The balance is presented by the worker afterwards: until then both pages owe it and link nothing.
    expect(passed.booking).toMatchObject({ balancePayUrl: null, invoiceUrl: null });
    expect((await homeOf(repair)).repair).toMatchObject({
      state: 'done',
      signOff: 'none',
      owedPence: passed.booking!.balancePence,
      payUrl: null,
    });
    expect(passed.booking!.balancePence).toBeGreaterThan(0);

    await presentBalance(
      t.db,
      business,
      { jobId: repair.jobId, by: BY },
      {
        provider: payments,
        pdf: { documents: createFakeDocumentStore(), publicBaseUrl: API },
        deliver: async () => {},
      },
    );
    const presented = await pageOf(repair.token);
    expect(presented.booking?.balancePayUrl).toBeTruthy();
    expect(presented.booking?.invoiceUrl).toBeTruthy();
    expect((await homeOf(repair)).repair).toMatchObject({
      owedPence: presented.booking!.balancePence,
      payUrl: presented.booking!.balancePayUrl,
    });
  });

  it('reads a dispute as asked, then a confirm of the corrected work shows what is owed with its link, then Paid', async () => {
    const repair = await finishedRepair('+447700900853', '+447700900854', '2026-12-22', 143);
    expect((await post('completion', { verdict: 'not_happy' }, repair.token)).status).toBeGreaterThanOrEqual(
      400,
    );
    expect((await homeOf(repair)).repair).toMatchObject({ toConfirm: true, signOff: 'none' });

    const disputed = await post(
      'completion',
      { verdict: 'not_happy', reason: 'The fan still rattles.' },
      repair.token,
    );
    expect(disputed.status).toBe(200);
    expect((await pageOf(repair.token)).completion).toMatchObject({
      customerSigned: true,
      verdict: 'not_happy',
    });
    expect((await homeOf(repair)).repair).toMatchObject({
      signOff: 'asked',
      confirmed: false,
      state: 'booked',
    });

    expect((await post('completion', { verdict: 'happy' }, repair.token)).status).toBe(200);
    const owing = await pageOf(repair.token);
    expect(owing.completion).toMatchObject({ status: 'passed' });
    expect(owing.booking?.balancePence).toBeGreaterThan(0);
    expect(owing.booking?.balancePayUrl).toBeTruthy();
    expect((await homeOf(repair)).repair).toMatchObject({
      state: 'done',
      signOff: 'none',
      owedPence: owing.booking!.balancePence,
      payUrl: owing.booking!.balancePayUrl,
    });

    const reference = owing.booking!.balancePayUrl!.split('/').at(-1)!;
    payments.settlePayment(reference, new Date());
    const delivery = payments.webhookFor(reference, SECRET, new Date());
    const received = await app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
    expect(received.status).toBe(200);
    const settled = await pageOf(repair.token);
    expect(settled.booking).toMatchObject({ balancePence: 0 });
    expect(settled.booking?.invoiceUrl).toBeTruthy();
    const home = await homeOf(repair);
    expect(home.repair).toMatchObject({ state: 'done', owedPence: 0, payUrl: null });
    expect(home.repair.invoicePence).toBeGreaterThan(0);
    expect(home.invoice).toMatchObject({ totalPence: home.repair.invoicePence });
  });
});
