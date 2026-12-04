/**
 * The landlord approves a tenant's repair and the tenant's day is booked. The intent is change 2 of
 * the approved landlord plan (tenant repairs): the landlord approves the price and pays the deposit on
 * the quote page, which offers only the days the tenant gave, with arranging access and a photo report
 * included; paying books that day; the visit is arranged with the tenant, who never sees a price.
 *
 * Everything the landlord does goes through the real public quote routes and the payment webhook, and
 * what is sent through the queue's own work and the one gate. Fake providers, an embedded Postgres, no
 * model; everyone here is invented, on Ofcom's drama numbers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  customerInputSequence,
  notifyCustomerOfHandyman,
  receiveMessage,
  sendMessage,
  sendPicksCustomerNotice,
} from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import {
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  QuotePicksView,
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
  handRepairToLandlord,
  partyForTypedPhone,
} from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
} from '@handy-os/money';
import { memoryObjectStore, vetHandyman } from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import { createQuoteLink, draftAgentQuote, judgeInstantPrice, recordTenantDays } from '@handy-os/quoting';
import { retryBookingConfirmation } from '@handy-os/scheduling';
import { and, eq } from 'drizzle-orm';
import { createApp } from './app';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { loadJobs } from './views/jobs';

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

  const joiner = await addTestHandyman(t.db, business, {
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

  const home = await scoped(async (scope) => {
    const landlord = await addLandlord(scope, {
      ...writing,
      name: 'Robin Example',
      phone: LANDLORD_PHONE,
      kind: 'landlord',
    });
    const { propertyId } = await addHome(scope, {
      ...writing,
      landlordId: landlord.landlordId,
      address: '14 Test Road, Beeston, NG9 2AB',
      tenants: [{ name: 'Maya Example', phone: TENANT_PHONE }],
    });
    return { propertyId };
  });
  tenantPartyId = (
    await scoped((scope) =>
      partyForTypedPhone(scope, { ...writing, name: 'Maya Example', phone: TENANT_PHONE }),
    )
  ).partyId;
  // Both have written to us on WhatsApp, so both windows are open.
  for (const [from, body] of [
    [TENANT_PHONE, "The back door won't close."],
    [LANDLORD_PHONE, 'Hello, I have added my flat.'],
  ] as const) {
    const arrived = await receiveMessage(
      t.db,
      business,
      { channel: 'whatsapp', from, to: business.businessPhone, body, providerMessageId: `SM${randomUUID()}` },
      { now: () => NOW },
    );
    expect(arrived.outcome).toBe('recorded');
  }

  jobId = await addTestJob(t.db, business, {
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
    await recordTenantDays(scope, { jobId, days: [{ day: TENANT_DAY, slot: 'am' }], by: BY });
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
      attemptKey: `tenant-repair:${jobId}`,
    },
    NOW,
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
      now: NOW,
    }),
  );
  token = (await scoped((scope) => createQuoteLink(scope, { quoteId: drafted.quoteId, by: BY }))).token;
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

const path = (route: keyof typeof QUOTE_PAGE_ROUTES) =>
  `${API}${QUOTE_PAGE_ROUTES[route].replace(':token', token)}`;
const post = (route: keyof typeof QUOTE_PAGE_ROUTES, body: unknown = {}) =>
  app.request(path(route), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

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
    }
  }
}

describe("a tenant's repair on the landlord's quote page", () => {
  it('offers only the days the tenant gave, with access and a photo report included and no date tiers', async () => {
    await post('open');
    const view = QuotePageView.parse(await (await app.request(path('view'))).json());
    expect(view.quote!.included).toEqual(['photo_report', 'tenant_liaison']);
    expect(view.quote!.dateTiers).toEqual([]);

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

    const started = await post('bookInstant', {
      day: TENANT_DAY,
      slot: 'am',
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
    await runQueue();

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
  });

  it('never lets an automatic message take a price to the tenant', async () => {
    const preparedThrough = await scoped((scope) => customerInputSequence(scope, tenantPartyId));
    const refused = await sendMessage(
      t.db,
      business,
      {
        sender: 'system.notification',
        approver: BY,
        preparedThrough,
        toPartyId: tenantPartyId,
        channel: 'whatsapp',
        body: 'The price for your back door is £144.',
        jobId,
        idempotencyKey: `tenant-repair:price:${jobId}`,
      },
      { providers, now: () => new Date() },
    );
    expect(refused).toMatchObject({ outcome: 'refused', reason: 'not_permitted' });
  });
});
