/**
 * A homeowner's page in Handy Home, driven through the real routes as the customer, the payment
 * provider and the outbound gate drive it. Intent: the approved homeowner-portal plan. After paying,
 * the booked page offers one tap that keeps the job (the account, the customer role, a 30-day private
 * link texted to the number it was booked with); the link opens a page of their own on Handy Home's
 * own session, and only that page; asking for a link by number reopens it and answers the same for every
 * number; leaving ends it; and words about getting in are theirs only while they wrote them. Invented
 * people, an embedded Postgres, the fake payment provider and the fake gate.
 */
import {
  API_ROUTES,
  HANDY_HOME_SEND_LINK_API_PATH,
  HANDY_HOME_SESSION_API_PATH,
  LANDLORD_SESSION_API_PATH,
  MAINTENANCE_REMINDER_TEMPLATE,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  partyActor,
  systemActor,
  type ApiResponse,
  type QuoteCheckoutRequest,
} from '@handy-os/contracts';
import { setApprovedTemplates, startBookAgain } from '@handy-os/comms';
import { createFakeProviders, type FakeProviders } from '@handy-os/comms/testing';
import { decideReminder } from '@handy-os/quoting';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import {
  addIdentifier,
  addLandlord,
  createStubAuthProvider,
  issueLandlordLink,
  liftOptOut,
  loadPrincipal,
  recordMarketingConsent,
  setAccessNotes,
} from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
  newInvoicePdfToken,
  type FakePaymentProvider,
} from '@handy-os/money';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { jobSheet } from './views/sheet';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
const SECRET = 'whsec_portal_test_only';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const MORNING: QuoteCheckoutRequest = {
  day: '2026-10-08',
  slot: 'am',
  paymentOption: 'deposit_then_balance',
};
const OFFICE = systemActor('portal-test');
const HOUR = 3_600_000;
/** The seeded customer's number, as the seed holds it. */
const HER_WORDS = { accessNotes: 'Side gate is open', parkingNotes: 'Park on the drive' };

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let store: ReturnType<typeof memoryObjectStore>;
let pdfs: ReturnType<typeof createFakeDocumentStore>;
let providers: FakeProviders;
let payments: FakePaymentProvider;
let app: ReturnType<typeof createApp>;
let clock = NOW;
const sending: Promise<void>[] = [];

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
}, 120_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  clock = NOW;
  store = memoryObjectStore();
  pdfs = createFakeDocumentStore();
  toHear.length = 0;
  providers = createFakeProviders();
  payments = createFakePaymentProvider({ now: () => clock });
  app = createApp({
    auth: {
      db: t.db,
      now: () => clock,
      clerkWebhookSigningSecret: null,
      provider: createStubAuthProvider({}),
    },
    photos: store,
    providers,
    delivery: { providers, publicSiteOrigin: WEB },
    notices: { providers, now: () => clock },
    businessId: seeded.first.businessId,
    background: (work) => void sending.push(work),
    quotePage: {
      payments,
      documents: pdfs,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    },
  });
});

const quotePath = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (to: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.request(`${API}${to}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const page = async (token: string) =>
  QuotePageView.parse(await (await app.request(`${API}${quotePath('view', token)}`)).json());

/**
 * Jobs whose customer messages in once the quote is paid: an inbound message after the
 * quote's version makes checkout refuse it as changed, so the turn is recorded after payment.
 */
const toHear: string[] = [];

async function pay(token: string) {
  const started = await post(quotePath('checkout', token), MORNING);
  expect(started.status, JSON.stringify(await started.clone().json())).toBe(200);
  const reference = QuoteCheckoutStarted.parse(await started.json())
    .payUrl.split('/')
    .at(-1)!;
  payments.settlePayment(reference, clock);
  const delivery = payments.webhookFor(reference, SECRET, clock);
  const paid = await app.request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(await paid.json()).toEqual({ ok: true, outcome: 'booked' });
  for (const jobId of toHear.splice(0)) await heardFrom(jobId, await customerNumber());
}

/** A quoted job of the seeded customer, led by its handyman, at the seeded home. */
/** A message about this job that came in from a number on the customer's record, as the channel names it. */
async function heardFrom(
  jobId: string,
  value: string,
  channel: 'whatsapp' | 'sms' | 'form' | 'call' = 'whatsapp',
) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    const [original] = await scope.tx
      .select({ conversationId: schema.turns.conversationId })
      .from(schema.turns)
      .where(and(eq(schema.turns.businessId, scope.businessId), eq(schema.turns.jobId, seeded.first.jobId)))
      .limit(1);
    const [identifier] = await scope.tx
      .select({ id: schema.partyIdentifiers.id })
      .from(schema.partyIdentifiers)
      .where(
        and(
          eq(schema.partyIdentifiers.businessId, scope.businessId),
          eq(schema.partyIdentifiers.value, value),
        ),
      );
    const id = randomUUID();
    await scope.tx.insert(schema.turns).values({
      id,
      businessId: scope.businessId,
      conversationId: original!.conversationId,
      direction: 'inbound',
      channel,
      partyIdentifierId: identifier!.id,
      jobId,
      // Before the quote was made, as the enquiry it answered; a later message would change the quote.
      occurredAt: new Date(NOW.getTime() - 30 * 24 * HOUR),
      body: 'Can you fix the tap?',
      status: 'received',
      retentionClass: 'conversation',
    });
    await appendEvent(scope, {
      type: 'turn.recorded',
      actor: OFFICE,
      subjectId: id,
      payload: { conversationId: original!.conversationId, direction: 'inbound', channel, jobId },
      idempotencyKey: `portal-test-turn:${id}`,
    });
  });
}

/** The seeded customer's number on record, as the seed holds it. */
const customerNumber = async () =>
  (
    await t.admin<{ value: string }>(
      `select value from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
      [seeded.first.businessId, seeded.first.parties.customer],
    )
  )[0]!.value;

/** A quote the customer has been messaging about from their own number, as most jobs are. */
async function quoted({ heard = true }: { heard?: boolean } = {}) {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman });
  if (heard) toHear.push(fixture.jobId);
  return { ...fixture, handyman };
}

const sentToHer = () => providers.messaging.sent.filter((message) => message.body.includes('/handy-home/'));
const linkIn = (body: string) => /\/handy-home\/([A-Za-z0-9_-]+)/.exec(body)![1]!;

/** The link opened in a browser: the cookie it is given for what follows. */
async function opened(token: string) {
  const answered = await post(HANDY_HOME_SESSION_API_PATH, { token });
  expect(answered.status).toBe(200);
  return { cookie: answered.headers.get('set-cookie')!.split(';')[0]!, body: await answered.json() };
}
const getWith = (path: string, cookie: string) => app.request(`${API}${path}`, { headers: { cookie } });
const myPage = async (cookie: string) =>
  (await (await getWith(API_ROUTES.myPortal.path, cookie)).json()) as ApiResponse<'myPortal'>;

async function keptAndOpened() {
  const job = await quoted();
  await pay(job.token);
  const kept = await post(quotePath('portal', job.token));
  expect(kept.status).toBe(200);
  const [message] = sentToHer();
  return { ...job, ...(await opened(linkIn(message!.body))), link: linkIn(message!.body) };
}

describe('keeping a paid job from the booked page', () => {
  it('offers it only once the job is paid for, then records the account and texts one private link', async () => {
    const { token } = await quoted();
    expect(await page(token)).not.toHaveProperty('portal');
    const early = await post(quotePath('portal', token));
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'not_available' });

    await pay(token);
    expect((await page(token)).portal).toEqual({ state: 'offer' });
    const kept = await post(quotePath('portal', token));
    expect(kept.status).toBe(200);
    expect(QuotePageView.parse(await kept.json()).portal).toEqual({
      state: 'kept',
      delivery: 'sent',
      joined: true,
    });
    expect((await page(token)).portal).toEqual({ state: 'kept' });

    const texts = sentToHer();
    expect(texts).toHaveLength(1);
    expect(texts[0]!.body).toContain('30 days');
    expect(texts[0]!.body).toContain(`${WEB}/handy-home/`);

    const principal = await withBusiness(t.db, seeded.first, (scope) =>
      loadPrincipal(scope, seeded.first.parties.customer),
    );
    expect(principal?.roles).toEqual(['customer']);
    const events = await t.admin(
      `select type from events where business_id = $1 and type like 'portal.%' order by seq`,
      [seeded.first.businessId],
    );
    expect(events.map((row) => row.type).slice(-2)).toEqual(['portal.joined', 'portal.link_issued']);

    // A second tap makes nothing and sends nothing.
    expect((await post(quotePath('portal', token))).status).toBe(200);
    expect(sentToHer()).toHaveLength(1);
  });

  it('is not offered to a landlord, whose pages have their own door', async () => {
    const { token } = await quoted();
    await pay(token);
    const value = await customerNumber();
    await withBusiness(t.db, seeded.first, (scope) =>
      addLandlord(scope, {
        name: 'Pat Landlord',
        phone: value,
        kind: 'landlord',
        by: OFFICE,
        createdFrom: 'staff',
      }),
    );
    expect(await page(token)).not.toHaveProperty('portal');
    expect((await post(quotePath('portal', token))).status).toBe(409);
    expect(sentToHer()).toHaveLength(0);
  });
});

describe('the homeowner’s own page', () => {
  it('opens on the link with their jobs, their next visit and their home, and no other route', async () => {
    const { jobId, token, cookie, body } = await keptAndOpened();
    expect(body).toEqual({ ok: true });

    const mine = await myPage(cookie);
    expect(mine.jobs.map((job) => job.jobId)).toEqual([jobId]);
    expect(mine.jobs[0]).toMatchObject({ state: 'booked', day: '2026-10-08', quotePath: `/quote/${token}` });
    expect(mine.next).toMatchObject({ jobId, day: '2026-10-08' });
    expect(mine.homes).toHaveLength(1);
    expect(mine.next?.handyman).toBe('Sam');

    // Every landlord route is closed to the customer role, and the cookie reaches nothing else.
    for (const route of Object.values(API_ROUTES)) {
      if (!route.path.startsWith('/v1/landlord') || route.path.startsWith('/v1/handy-home/portal')) continue;
      const answered = await app.request(
        `${API}${route.path.replace(/:\w+/g, '00000000-0000-4000-8000-000000000000')}`,
        {
          method: 'method' in route ? route.method : 'GET',
          headers: { cookie, 'content-type': 'application/json' },
          ...('method' in route && route.method === 'POST' ? { body: '{}' } : {}),
        },
      );
      expect(answered.status, route.path).toBe(401);
    }
    expect((await getWith(API_ROUTES.me.path, cookie)).status).toBe(401);
  });

  it('offers the booked page’s words for confirmation, writes the home only when confirmed, and never shows or replaces the office’s', async () => {
    const { cookie, handyman, jobId, token } = await keptAndOpened();
    const propertyId = (await myPage(cookie)).homes[0]!.propertyId;
    const url = API_ROUTES.myPortalAccess.path.replace(':propertyId', propertyId);
    const homeRow = () =>
      t.admin(`select access_notes, parking_notes from properties where business_id = $1 and id = $2`, [
        seeded.first.businessId,
        propertyId,
      ]);
    // Booked page: for that visit only.
    expect((await post(quotePath('access', token), HER_WORDS)).status).toBe(200);
    expect(await homeRow()).toEqual([{ access_notes: null, parking_notes: null }]);
    const offered = (await myPage(cookie)).homes[0]!;
    expect(offered).toMatchObject({ accessNotes: null, parkingNotes: null, fromBooking: HER_WORDS });
    // Confirmed in the private session: the home keeps them and nothing is left to confirm.
    const saved = await post(url, HER_WORDS, { cookie });
    expect(saved.status).toBe(200);
    expect((await saved.json()) as ApiResponse<'myPortalAccess'>).toMatchObject({
      ...HER_WORDS,
      editable: true,
      fromBooking: null,
    });
    expect(await homeRow()).toEqual([
      { access_notes: HER_WORDS.accessNotes, parking_notes: HER_WORDS.parkingNotes },
    ]);
    const sheet = await withBusiness(t.db, seeded.first, async (scope) =>
      jobSheet(scope, (await loadPrincipal(scope, handyman))!, jobId, NOW),
    );
    expect(sheet!.visit).toMatchObject(HER_WORDS);

    await withBusiness(t.db, seeded.first, (scope) =>
      setAccessNotes(scope, {
        propertyId,
        accessNotes: 'Alarm code with the office.',
        parkingNotes: '',
        by: OFFICE,
      }),
    );
    const after = (await myPage(cookie)).homes[0]!;
    expect(after).toMatchObject({ accessNotes: null, parkingNotes: null, editable: false });
    expect(JSON.stringify(after)).not.toContain('Alarm');
    expect((await post(url, { accessNotes: 'Mine again', parkingNotes: '' }, { cookie })).status).toBe(409);
  });

  it('reads a home of another business as nothing', async () => {
    const { cookie } = await keptAndOpened();
    const url = API_ROUTES.myPortalAccess.path.replace(':propertyId', seeded.second.propertyId);
    expect((await post(url, HER_WORDS, { cookie })).status).toBe(404);
    const row = await t.admin(`select access_notes from properties where id = $1`, [
      seeded.second.propertyId,
    ]);
    expect(row[0]!.access_notes).toBeNull();
  });
});

describe('asking for a link by number', () => {
  it('answers the same for every number, sends only to an open account, and renews no more than hourly', async () => {
    const { link, cookie } = await keptAndOpened();
    const before = providers.messaging.sent.length;
    const known = '07700 900200';
    // The seeded customer's own number, as the seed holds it.
    const value = await customerNumber();
    void known;
    const stranger = await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: '07700 900999' });
    const asked = await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: value });
    expect(await stranger.json()).toEqual(await asked.json());
    await Promise.all(sending);
    // Within the hour of the first link: nothing new is made, and the first still opens.
    expect(providers.messaging.sent).toHaveLength(before);
    expect((await getWith(API_ROUTES.myPortal.path, cookie)).status).toBe(200);

    clock = new Date(NOW.getTime() + 2 * HOUR);
    await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: value });
    await Promise.all(sending);
    const fresh = sentToHer().at(-1)!;
    expect(linkIn(fresh.body)).not.toBe(link);
    expect((await post(HANDY_HOME_SESSION_API_PATH, { token: link })).status).toBe(404);
    expect((await opened(linkIn(fresh.body))).body).toEqual({ ok: true });
  });
});

describe('leaving', () => {
  it('ends the link and the customer role, and leaves the job and its own link as they were', async () => {
    const { cookie, link, token, jobId } = await keptAndOpened();
    const left = await post(API_ROUTES.myPortalLeave.path, undefined, { cookie });
    expect(await left.json()).toEqual({ ok: true });
    expect((await getWith(API_ROUTES.myPortal.path, cookie)).status).toBe(401);
    expect((await post(HANDY_HOME_SESSION_API_PATH, { token: link })).status).toBe(404);
    const principal = await withBusiness(t.db, seeded.first, (scope) =>
      loadPrincipal(scope, seeded.first.parties.customer),
    );
    expect(principal?.roles).toEqual([]);
    expect((await page(token)).portal).toEqual({ state: 'offer' });
    const [job] = await withBusiness(t.db, seeded.first, (scope) =>
      scope.tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId))),
    );
    expect(job?.id).toBe(jobId);
  });
});

/** A job of the seeded customer at a home of its own, at the stage given. */
async function jobAtAnotherHome(
  stage: 'accepted' | 'quoted' | 'cancelled' | 'done',
  tenant = false,
  customerParty = seeded.first.parties.customer,
) {
  return withBusiness(t.db, seeded.first, async (scope) => {
    const by = systemActor('portal-test');
    const propertyId = randomUUID();
    const objectiveId = randomUUID();
    const jobId = randomUUID();
    const customer = customerParty;
    await scope.tx.insert(schema.properties).values({
      id: propertyId,
      businessId: scope.businessId,
      address: { line1: '9 Other Street', town: 'Nottingham' },
      postcode: 'NG1 1AB',
      dedupeKey: `portal-other-${propertyId}`,
      ownerPartyId: customer,
    });
    await appendEvent(scope, {
      type: 'property.created',
      actor: by,
      subjectId: propertyId,
      payload: {},
      idempotencyKey: `property.created:${propertyId}`,
    });
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Re-hang the kitchen door',
      requestedByPartyId: customer,
      propertyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: by,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `objective.created:${objectiveId}`,
    });
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId,
      customerPartyId: customer,
      stage,
      ...(tenant ? { tenantPartyId: seeded.first.parties.operator } : {}),
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: by,
      subjectId: jobId,
      payload: { objectiveId, stage },
      idempotencyKey: `job.created:${jobId}`,
      jobId,
    });
    return { jobId, propertyId };
  });
}

describe('delivery of the private link', () => {
  const customerPhone = async () =>
    (
      await t.admin<{ value: string }>(
        `select value from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
        [seeded.first.businessId, seeded.first.parties.customer],
      )
    )[0]!.value;

  it('goes by text when the WhatsApp window has shut, which the gate allows for this copy', async () => {
    const { token } = await quoted();
    await pay(token);
    clock = new Date(NOW.getTime() + 120 * 24 * HOUR);
    expect((await post(quotePath('portal', token))).status).toBe(200);
    const texts = providers.messaging.sent.filter((message) => message.body.includes('/handy-home/'));
    expect(texts.map((message) => message.channel)).toEqual(['sms']);
  });

  it('says so, and keeps nothing, when the text did not go; the next tap makes the link without a second join', async () => {
    const { token } = await quoted();
    await pay(token);
    clock = new Date(NOW.getTime() + 120 * 24 * HOUR);
    providers.messaging.failNext('sms', await customerPhone(), null);
    const failed = QuotePageView.parse(await (await post(quotePath('portal', token))).json());
    // The account is opened (counted once) but nothing was delivered, so no link is kept.
    expect(failed.portal).toEqual({ state: 'offer', delivery: 'failed', joined: true });
    expect((await page(token)).portal).toEqual({ state: 'offer' });
    const hash = () =>
      t.admin<{ link_token_hash: string | null }>(
        `select link_token_hash from portal_accounts where business_id = $1 and party_id = $2`,
        [seeded.first.businessId, seeded.first.parties.customer],
      );
    expect((await hash())[0]!.link_token_hash).toBeNull();

    providers.messaging.recover('sms', await customerPhone());
    const again = QuotePageView.parse(await (await post(quotePath('portal', token))).json());
    expect(again.portal).toEqual({ state: 'kept', delivery: 'sent' });
    expect((await hash())[0]!.link_token_hash).not.toBeNull();
    const joins = await t.admin(
      `select 1 from events where business_id = $1 and type = 'portal.joined' and idempotency_key not like 'seed:%'`,
      [seeded.first.businessId],
    );
    expect(joins).toHaveLength(1);
  });

  it('keeps the link and says it is not confirmed when the provider timed out, and never sends again on the next tap', async () => {
    const { token } = await quoted();
    await pay(token);
    const number = await customerPhone();
    for (const channel of ['whatsapp', 'sms'] as const) providers.messaging.loseNext(channel, number);
    const answered = QuotePageView.parse(await (await post(quotePath('portal', token))).json());
    expect(answered.portal).toEqual({ state: 'kept', delivery: 'unconfirmed', joined: true });
    expect((await page(token)).portal).toEqual({ state: 'kept' });
    const hash = await t.admin<{ link_token_hash: string | null }>(
      `select link_token_hash from portal_accounts where business_id = $1 and party_id = $2`,
      [seeded.first.businessId, seeded.first.parties.customer],
    );
    expect(hash[0]!.link_token_hash).not.toBeNull();
    const tried = providers.messaging.sent.length;
    const again = QuotePageView.parse(await (await post(quotePath('portal', token))).json());
    expect(again.portal?.delivery).toBe('unconfirmed');
    expect(providers.messaging.sent).toHaveLength(tried);
  });

  const addNumber = (value: string) =>
    withBusiness(t.db, seeded.first, (scope) =>
      addIdentifier(scope, {
        partyId: seeded.first.parties.customer,
        address: { kind: 'phone_e164', value },
        source: 'test',
        by: OFFICE,
      }),
    );

  it('sends the first link to the number the job’s own messages came from, though another is on file', async () => {
    const other = '+447700900878';
    await addNumber(other);
    const { token } = await quoted();
    await pay(token);
    const answered = QuotePageView.parse(await (await post(quotePath('portal', token))).json());
    expect(answered.portal).toEqual({ state: 'kept', delivery: 'sent', joined: true });
    const [message] = sentToHer();
    expect(message!.to.replace('whatsapp:', '')).toBe(await customerNumber());
    expect(providers.messaging.sent.filter((each) => each.to.includes(other))).toHaveLength(0);
  });

  it('sends nothing to a sole number nothing ties to the job, and a form’s typed number is not evidence', async () => {
    for (const heard of [false, true]) {
      await reset();
      const { token, jobId } = await quoted({ heard: false });
      await pay(token);
      if (heard) await heardFrom(jobId, await customerNumber(), 'form');
      const answered = QuotePageView.parse(await (await post(quotePath('portal', token))).json());
      expect(answered.portal).toEqual({ state: 'offer', delivery: 'no_number', joined: true });
      expect(sentToHer()).toHaveLength(0);
    }
  });

  it('does not take a call turn as the job’s number, since the bridge fills it from the record; a text from the number does', async () => {
    for (const channel of ['call', 'whatsapp'] as const) {
      await reset();
      const { token, jobId } = await quoted({ heard: false });
      await pay(token);
      await heardFrom(jobId, await customerNumber(), channel);
      const answered = QuotePageView.parse(await (await post(quotePath('portal', token))).json());
      expect(answered.portal).toEqual(
        channel === 'call'
          ? { state: 'offer', delivery: 'no_number', joined: true }
          : { state: 'kept', delivery: 'sent', joined: true },
      );
      expect(sentToHer()).toHaveLength(channel === 'call' ? 0 : 1);
    }
  });

  it('sends nothing when the job was messaged from two of the customer’s numbers, since neither is certain', async () => {
    const { token, jobId } = await quoted({ heard: false });
    await pay(token);
    const second = '+447700900866';
    await withBusiness(t.db, seeded.first, (scope) =>
      addIdentifier(scope, {
        partyId: seeded.first.parties.customer,
        address: { kind: 'phone_e164', value: second },
        source: 'test',
        by: OFFICE,
      }),
    );
    await heardFrom(jobId, await customerNumber());
    await heardFrom(jobId, second, 'sms');
    const answered = QuotePageView.parse(await (await post(quotePath('portal', token))).json());
    expect(answered.portal).toEqual({ state: 'offer', delivery: 'no_number', joined: true });
    expect(sentToHer()).toHaveLength(0);
  });

  it('leaves recovery by number open at once when no link was made, and the by-number text then goes', async () => {
    const { token } = await quoted({ heard: false });
    await pay(token);
    await post(quotePath('portal', token));
    const issued = await t.admin<{ link_token_hash: string | null; link_issued_at: Date | null }>(
      `select link_token_hash, link_issued_at from portal_accounts where business_id = $1 and party_id = $2`,
      [seeded.first.businessId, seeded.first.parties.customer],
    );
    expect(issued).toEqual([{ link_token_hash: null, link_issued_at: null }]);
    await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: await customerNumber() });
    await Promise.all(sending);
    expect(sentToHer()).toHaveLength(1);
  });

  it('keeps the credential that opens after a timed-out recovery text, and sends nothing again at once', async () => {
    const { cookie, link } = await keptAndOpened();
    clock = new Date(NOW.getTime() + 2 * HOUR);
    const number = await customerNumber();
    const hashOf = async () =>
      (
        await t.admin<{ link_token_hash: string | null }>(
          `select link_token_hash from portal_accounts where business_id = $1 and party_id = $2`,
          [seeded.first.businessId, seeded.first.parties.customer],
        )
      )[0]!.link_token_hash;
    const before = await hashOf();
    for (const channel of ['whatsapp', 'sms'] as const) providers.messaging.loseNext(channel, number);
    const accepted = () =>
      providers.messaging.sent.filter((each) => each.body.includes('/handy-home/')).length;
    const acceptedBefore = accepted();
    const attemptedBefore = providers.messaging.attempted.length;
    await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: number });
    await Promise.all(sending);
    // The send was tried and timed out: the provider accepted no receipt, so its outcome is unknown, not refused.
    expect(providers.messaging.attempted.length).toBeGreaterThan(attemptedBefore);
    expect(accepted()).toBe(acceptedBefore);
    // The link in the lost text: the provider may have taken it, so it must open.
    const attempt = providers.messaging.attempted.filter((each) => /\/handy-home\//.test(each.body));
    expect(attempt.length).toBeGreaterThan(0);
    const lostLink = linkIn(attempt.at(-1)!.body);
    const attempts = providers.messaging.attempted.length;
    await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: number });
    await Promise.all(sending);
    expect(providers.messaging.attempted).toHaveLength(attempts);
    expect((await post(HANDY_HOME_SESSION_API_PATH, { token: lostLink })).status).toBe(200);
    const held = await hashOf();
    expect(held).not.toBeNull();
    expect(held).not.toBe(before);
    // On an unknown outcome the earlier link is not restored (a known refusal restores it, as the test above shows).
    expect((await getWith(API_ROUTES.myPortal.path, cookie)).status).toBe(401);
    expect(link).toBeTruthy();
  });

  it('sends a recovery link only to the number it was asked from', async () => {
    const { link } = await keptAndOpened();
    const second = '+447700900877';
    await withBusiness(t.db, seeded.first, (scope) =>
      addIdentifier(scope, {
        partyId: seeded.first.parties.customer,
        address: { kind: 'phone_e164', value: second },
        source: 'test',
        by: OFFICE,
      }),
    );
    clock = new Date(NOW.getTime() + 2 * HOUR);
    await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: '07700 900877' });
    await Promise.all(sending);
    const fresh = sentToHer().at(-1)!;
    expect(fresh.to.replace('whatsapp:', '')).toBe(second);
    expect(fresh.channel).toBe('sms');
    expect(linkIn(fresh.body)).not.toBe(link);
  });

  it('keeps the link they had when the asked-for text could not be sent', async () => {
    const { link, cookie } = await keptAndOpened();
    clock = new Date(NOW.getTime() + 2 * HOUR);
    const number = await customerPhone();
    for (const to of [number, `whatsapp:${number}`]) {
      providers.messaging.failNext('sms', to, null);
      providers.messaging.failNext('whatsapp', to, null);
    }
    await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: number });
    await Promise.all(sending);
    // The attempt used up the hour: asking again at once makes no new link and tries no send.
    const tried = providers.messaging.sent.length;
    await post(HANDY_HOME_SEND_LINK_API_PATH, { mobile: number });
    await Promise.all(sending);
    expect(providers.messaging.sent).toHaveLength(tried);
    expect((await post(HANDY_HOME_SESSION_API_PATH, { token: link })).status).toBe(200);
    expect((await getWith(API_ROUTES.myPortal.path, cookie)).status).toBe(200);
    const restored = await t.admin(
      `select type from events where business_id = $1 and type = 'portal.link_restored'`,
      [seeded.first.businessId],
    );
    expect(restored).toHaveLength(1);
  });
});

describe('what the page shows and what may be changed', () => {
  it('keeps a paid job Handy cancelled in history, with no booking on it', async () => {
    const { cookie } = await keptAndOpened();
    const second = await quoted();
    await pay(second.token);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'cancelled' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, second.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: OFFICE,
        subjectId: second.jobId,
        payload: { from: 'accepted', to: 'cancelled' },
        idempotencyKey: `job.stage_changed:${second.jobId}:cancelled`,
        jobId: second.jobId,
      });
    });
    const history = (await myPage(cookie)).jobs;
    expect(history).toHaveLength(2);
    expect(history.find((job) => job.jobId === second.jobId)).toMatchObject({
      state: 'cancelled',
      day: null,
      handyman: null,
      quotePath: `/quote/${second.token}`,
    });
  });

  it('never shows a visit that has passed as the next one', async () => {
    const { cookie } = await keptAndOpened();
    clock = new Date('2026-10-12T10:00:00Z');
    expect((await myPage(cookie)).next).toBeNull();
  });

  it('lets a homeowner change the getting-in words only of the homes the page shows', async () => {
    const { cookie } = await keptAndOpened();
    const unbooked = await jobAtAnotherHome('quoted');
    const tenants = await jobAtAnotherHome('accepted', true);
    const cancelled = await jobAtAnotherHome('cancelled');
    const shown = (await myPage(cookie)).homes.map((home) => home.propertyId);
    for (const other of [unbooked, tenants, cancelled]) {
      expect(shown).not.toContain(other.propertyId);
      const url = API_ROUTES.myPortalAccess.path.replace(':propertyId', other.propertyId);
      expect((await post(url, HER_WORDS, { cookie })).status).toBe(404);
    }
  });
});

describe('the standard half of the tailoring test', () => {
  it('keeps today’s booked page: neither prompt is offered, and neither route works', async () => {
    const { token } = await quoted();
    await pay(token);
    const [conversation] = await t.admin<{ id: string }>(
      `select id from conversations where business_id = $1 and party_id = $2 limit 1`,
      [seeded.first.businessId, seeded.first.parties.customer],
    );
    expect(conversation).toBeDefined();
    await withBusiness(t.db, seeded.first, async (scope) => {
      const caseFileId = randomUUID();
      await scope.tx.insert(schema.caseFiles).values({
        id: caseFileId,
        businessId: scope.businessId,
        conversationId: conversation!.id,
        partyId: seeded.first.parties.customer,
        stage: 'quoted',
        openedAt: NOW,
        record: { tailoring: { version: 'standard', at: NOW.toISOString() } },
      });
      await appendEvent(scope, {
        type: 'casefile.opened',
        actor: OFFICE,
        subjectId: caseFileId,
        payload: { conversationId: conversation!.id, partyId: seeded.first.parties.customer },
        idempotencyKey: `casefile.opened:${caseFileId}`,
      });
    });
    const view = await page(token);
    expect(view).not.toHaveProperty('portal');
    expect(view).not.toHaveProperty('access');
    expect((await post(quotePath('portal', token))).status).toBe(409);
    expect((await post(quotePath('access', token), HER_WORDS)).status).toBe(409);
    const row = await t.admin(`select access_notes from properties where business_id = $1 and id = $2`, [
      seeded.first.businessId,
      seeded.first.propertyId,
    ]);
    expect(row[0]!.access_notes).toBeNull();
  });
});

describe('who may read and change what', () => {
  it('lets a homeowner change only a home they have paid for, not one that merely reached a booked stage', async () => {
    const { cookie } = await keptAndOpened();
    const reached = await jobAtAnotherHome('accepted');
    expect((await myPage(cookie)).homes.map((home) => home.propertyId)).not.toContain(reached.propertyId);
    const url = API_ROUTES.myPortalAccess.path.replace(':propertyId', reached.propertyId);
    expect((await post(url, HER_WORDS, { cookie })).status).toBe(404);
  });

  it('shows one customer nothing of another customer of the same business', async () => {
    const { cookie } = await keptAndOpened();
    const theirs = await jobAtAnotherHome('accepted', false, seeded.first.parties.operator);
    const mine = await myPage(cookie);
    expect(mine.jobs.map((job) => job.jobId)).not.toContain(theirs.jobId);
    expect(mine.homes.map((home) => home.propertyId)).not.toContain(theirs.propertyId);
    const url = API_ROUTES.myPortalAccess.path.replace(':propertyId', theirs.propertyId);
    expect((await post(url, HER_WORDS, { cookie })).status).toBe(404);
  });

  it('keeps a landlord’s session out of Handy Home, and the homeowner’s out of the landlords’ pages', async () => {
    const { cookie: homeowner, link } = await keptAndOpened();
    const landlord = await withBusiness(t.db, seeded.first, async (scope) => {
      const added = await addLandlord(scope, {
        name: 'Pat Landlord',
        phone: '+447700900871',
        kind: 'landlord',
        by: OFFICE,
        createdFrom: 'staff',
      });
      return issueLandlordLink(scope, { landlordId: added.landlordId, by: OFFICE, now: NOW });
    });
    // Each link opens only its own door.
    expect((await post(HANDY_HOME_SESSION_API_PATH, { token: landlord.token })).status).toBe(404);
    expect((await post(LANDLORD_SESSION_API_PATH, { token: link })).status).toBe(404);
    const landlordOpened = await post(LANDLORD_SESSION_API_PATH, { token: landlord.token });
    expect(landlordOpened.status).toBe(200);
    expect(landlordOpened.headers.get('set-cookie')).not.toContain('handy_home');
    expect(landlordOpened.headers.get('set-cookie')).toContain('Path=/v1/landlord');
    // The homeowner's cookie is scoped to Handy Home's own routes.
    expect(homeowner).toMatch(/^handy_home=/);
    const cookie = landlordOpened.headers.get('set-cookie')!.split(';')[0]!;
    const one = API_ROUTES.myPortalAccess.path.replace(':propertyId', seeded.first.propertyId);
    expect((await getWith(API_ROUTES.myPortal.path, cookie)).status).toBe(401);
    expect((await post(one, HER_WORDS, { cookie })).status).toBe(401);
    expect((await post(API_ROUTES.myPortalLeave.path, {}, { cookie })).status).toBe(401);
    expect((await getWith(API_ROUTES.myLandlord.path, homeowner)).status).toBe(401);
    // Handy Home's cookie is set for its own path only.
    const home = await post(HANDY_HOME_SESSION_API_PATH, { token: link });
    expect(home.headers.get('set-cookie')).toContain('Path=/v1/handy-home');
  });
});

describe('the booked page’s own getting-in write', () => {
  it('saves the words for that visit only: the handyman reads them, the home and the office’s words stay as they were', async () => {
    const { token, handyman, jobId } = await quoted().then(async (job) => (await pay(job.token), job));
    await withBusiness(t.db, seeded.first, (scope) =>
      setAccessNotes(scope, {
        propertyId: seeded.first.propertyId,
        accessNotes: 'Alarm code with the office.',
        parkingNotes: '',
        by: OFFICE,
      }),
    );
    const saved = await post(quotePath('access', token), HER_WORDS);
    expect(saved.status).toBe(200);
    expect(QuotePageView.parse(await saved.json()).access).toEqual(HER_WORDS);
    const sheet = await withBusiness(t.db, seeded.first, async (scope) =>
      jobSheet(scope, (await loadPrincipal(scope, handyman))!, jobId, NOW),
    );
    expect(sheet!.visit).toMatchObject(HER_WORDS);
    const home = await t.admin(`select access_notes from properties where business_id = $1 and id = $2`, [
      seeded.first.businessId,
      seeded.first.propertyId,
    ]);
    expect(home[0]!.access_notes).toBe('Alarm code with the office.');
    // The page never reads the home's words back.
    expect(JSON.stringify(await page(token))).not.toContain('Alarm');
  });
});

describe('a homeowner with more than one job', () => {
  it('keeps every paid job in history: one cancelled, one finished with its invoice and photo, one still to come', async () => {
    const first = await keptAndOpened();
    const second = await quoted();
    await pay(second.token);
    const third = await quoted();
    await pay(third.token);
    const stage = (jobId: string, from: string, to: string) =>
      withBusiness(t.db, seeded.first, async (scope) => {
        await scope.tx
          .update(schema.jobs)
          .set({ stage: to as 'done' })
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: OFFICE,
          subjectId: jobId,
          payload: { from: from as 'accepted', to: to as 'done' },
          idempotencyKey: `job.stage_changed:${jobId}:${to}`,
          jobId,
        });
      });
    await stage(second.jobId, 'accepted', 'cancelled');
    await stage(first.jobId, 'accepted', 'done');
    await withBusiness(t.db, seeded.first, async (scope) => {
      const photoId = randomUUID();
      await store.put(`${scope.businessId}/portal/${photoId}.jpg`, Uint8Array.from([1, 2, 3]), 'image/jpeg');
      await scope.tx.insert(schema.documents).values({
        id: photoId,
        businessId: scope.businessId,
        kind: 'after',
        storageKey: `${scope.businessId}/portal/${photoId}.jpg`,
        durability: 'local_only',
        retentionClass: 'job_record',
        jobId: first.jobId,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: OFFICE,
        subjectId: photoId,
        payload: { kind: 'after' },
        idempotencyKey: `document.recorded:${photoId}`,
        jobId: first.jobId,
      });
    });
    // The balance has been presented: its PDF is kept under a token of this business.
    const pdfBytes = Uint8Array.from([37, 80, 68, 70]);
    await withBusiness(t.db, seeded.first, async (scope) => {
      const token = newInvoicePdfToken(scope.businessId);
      const storageKey = `invoice-pdf/${token}.pdf`;
      await pdfs.put(storageKey, pdfBytes, 'application/pdf');
      const documentId = randomUUID();
      await scope.tx.insert(schema.documents).values({
        id: documentId,
        businessId: scope.businessId,
        kind: 'invoice_pdf',
        storageKey,
        durability: 'local_only',
        retentionClass: 'financial_record',
        jobId: first.jobId,
      });
      await appendEvent(scope, {
        type: 'document.recorded',
        actor: OFFICE,
        subjectId: documentId,
        payload: { kind: 'invoice_pdf' },
        idempotencyKey: `document.recorded:${documentId}`,
        jobId: first.jobId,
      });
    });
    const [invoice] = await t.admin<{ number: number; total_gross_pence: number }>(
      `select number, total_gross_pence from invoices where business_id = $1 and job_id = $2`,
      [seeded.first.businessId, first.jobId],
    );
    expect(invoice).toBeDefined();
    const history = await myPage(first.cookie);
    const byJob = new Map(history.jobs.map((job) => [job.jobId, job]));
    expect(byJob.get(second.jobId)).toMatchObject({ state: 'cancelled', day: null });
    expect(byJob.get(first.jobId)).toMatchObject({
      state: 'done',
      invoice: { number: invoice!.number, totalPence: invoice!.total_gross_pence },
    });
    expect(byJob.get(first.jobId)).toMatchObject({ photoCount: 1 });
    expect(byJob.get(second.jobId)).toMatchObject({ photoCount: 0 });
    // The page signs nothing; the job's own read serves its photos, and only to the customer it is for.
    expect(history.jobs.every((job) => !('photos' in job))).toBe(true);
    const photoUrl = (jobId: string, cookie: string) =>
      getWith(API_ROUTES.myPortalPhotos.path.replace(':jobId', jobId), cookie);
    const served = await photoUrl(first.jobId, first.cookie);
    expect(served.status).toBe(200);
    const photos = ((await served.json()) as ApiResponse<'myPortalPhotos'>).photos;
    expect(photos).toHaveLength(1);
    // The addresses the page hands out open: the photo, and the invoice's PDF.
    const photo = await app.request(new URL(photos[0]!.url).pathname + new URL(photos[0]!.url).search);
    expect(photo.status).toBe(200);
    expect([...new Uint8Array(await photo.arrayBuffer())]).toEqual([1, 2, 3]);
    const pdf = byJob.get(first.jobId)!.invoice!.url!;
    const opened = await app.request(new URL(pdf).pathname);
    expect(opened.status).toBe(200);
    expect([...new Uint8Array(await opened.arrayBuffer())]).toEqual([...pdfBytes]);
    expect(byJob.get(second.jobId)!.invoice).toBeNull();
    expect((await photoUrl(second.jobId, first.cookie)).status).toBe(404);
    const theirs = await jobAtAnotherHome('done', false, seeded.first.parties.operator);
    expect((await photoUrl(theirs.jobId, first.cookie)).status).toBe(404);
    expect(history.next).toMatchObject({ jobId: third.jobId });
    expect(history.jobs.map((job) => job.jobId).sort()).toEqual(
      [first.jobId, second.jobId, third.jobId].sort(),
    );
  });
});

// Intent: the approved perks answer, "Book again in one tap from Handy Home, address and access notes
// filled in", where "the desk prices each new job through the one price writer as now": the tap writes
// no payment, quote, price or card of its own.
describe('booking a finished job again from Handy Home', () => {
  const finish = (jobId: string) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: OFFICE,
        subjectId: jobId,
        payload: { from: 'accepted', to: 'done' },
        idempotencyKey: `job.stage_changed:${jobId}:done`,
        jobId,
      });
    });
  const tap = (jobId: string, cookie: string, body?: unknown) =>
    post(API_ROUTES.myPortalBookAgain.path.replace(':jobId', jobId), body, { cookie });
  const counts = async () =>
    (
      await t.admin<{ table: string; n: string }>(
        `select 'payments' as "table", count(*) n from payments where business_id = $1
         union all select 'quotes', count(*) from quotes where business_id = $1
         union all select 'quote_lines', count(*) from quote_lines where business_id = $1
         union all select 'postings', count(*) from ledger_postings where business_id = $1`,
        [seeded.first.businessId],
      )
    ).map((row) => `${row.table}:${row.n}`);

  it('opens one repeat job at the same home with the words on the desk, writes nothing about money, and answers a second tap with the same job', async () => {
    const { jobId, cookie, handyman } = await keptAndOpened();
    expect((await myPage(cookie)).jobs[0]!.bookAgain).toBeNull();
    await finish(jobId);
    const propertyId = (await myPage(cookie)).homes[0]!.propertyId;
    await withBusiness(t.db, seeded.first, (scope) =>
      setAccessNotes(scope, { propertyId, by: partyActor(seeded.first.parties.customer), ...HER_WORDS }),
    );
    const before = await myPage(cookie);
    expect(before.jobs[0]!.bookAgain).toEqual({
      propertyId,
      handyman: 'Sam',
      started: false,
      accessNotes: HER_WORDS.accessNotes,
      parkingNotes: HER_WORDS.parkingNotes,
    });
    expect(handyman).toBeDefined();
    const money = await counts();

    const first = await tap(jobId, cookie, { note: 'Now the bathroom tap too' });
    expect(first.status).toBe(200);
    const started = (await first.json()) as ApiResponse<'myPortalBookAgain'>;
    expect(started.created).toBe(true);
    expect(started.jobId).not.toBe(jobId);

    const [row] = await t.admin<{ scope: Record<string, unknown>; property_id: string; stage: string }>(
      `select scope, property_id, stage from jobs where business_id = $1 and id = $2`,
      [seeded.first.businessId, started.jobId],
    );
    expect(row!.scope).toMatchObject({ repeatJobId: jobId, startedAtDesk: true });
    expect(row!.property_id).toBe((await myPage(cookie)).homes[0]!.propertyId);
    const turns = await t.admin<{ body: string; channel: string }>(
      `select body, channel from turns where business_id = $1 and delivery_id = $2`,
      [seeded.first.businessId, `book-again:${started.jobId}`],
    );
    expect(turns).toHaveLength(1);
    expect(turns[0]!.channel).toBe('form');
    expect(turns[0]!.body).toContain('Now the bathroom tap too');
    expect(turns[0]!.body).toContain(HER_WORDS.accessNotes);
    expect(await counts()).toEqual(money);

    const second = await tap(jobId, cookie, {});
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ jobId: started.jobId, created: false });
    expect((await myPage(cookie)).jobs.find((job) => job.jobId === jobId)!.bookAgain?.started).toBe(true);
    expect(
      await t.admin(
        `select id from jobs where business_id = $1 and scope @> '{"repeatJobId":"${jobId}"}'::jsonb`,
        [seeded.first.businessId],
      ),
    ).toHaveLength(1);
  });

  it('starts nothing for a job that is not finished, another customer’s job, or a closed account', async () => {
    const { jobId, cookie } = await keptAndOpened();
    const unfinished = await tap(jobId, cookie);
    expect(unfinished.status).toBe(404);
    const theirs = await jobAtAnotherHome('done', false, seeded.first.parties.operator);
    expect((await tap(theirs.jobId, cookie)).status).toBe(404);
    expect((await tap('not-a-job', cookie)).status).toBe(404);
    expect((await tap(jobId, cookie, { note: 5 })).status).toBe(400);

    await finish(jobId);
    expect((await post(API_ROUTES.myPortalLeave.path, {}, { cookie })).status).toBe(200);
    expect((await tap(jobId, cookie)).status).toBe(401);
    expect(
      await t.admin(`select id from jobs where business_id = $1 and scope ? 'repeatJobId'`, [
        seeded.first.businessId,
      ]),
    ).toHaveLength(0);
  });
});

// Intent: the approved perks answer's one-tap booking is a homeowner's own job: the command itself, not
// only the offer or enrolment, refuses a tenant's repair and a landlord's account.
describe('what the book-again command refuses', () => {
  const ask = (fromJobId: string) =>
    withBusiness(t.db, seeded.first, (scope) =>
      startBookAgain(scope, {
        partyId: seeded.first.parties.customer,
        fromJobId,
        now: NOW,
      }),
    );
  const repeats = () =>
    t.admin(`select id from jobs where business_id = $1 and scope ? 'repeatJobId'`, [
      seeded.first.businessId,
    ]);

  it('refuses a finished, paid job that is a tenant’s repair, though the account and number are theirs', async () => {
    const { jobId, cookie } = await keptAndOpened();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done', tenantPartyId: seeded.first.parties.operator })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: OFFICE,
        subjectId: jobId,
        payload: { from: 'accepted', to: 'done' },
        idempotencyKey: `job.stage_changed:${jobId}:tenant-done`,
        jobId,
      });
    });
    expect((await myPage(cookie)).jobs.find((job) => job.jobId === jobId)?.bookAgain ?? null).toBeNull();
    expect(await ask(jobId)).toEqual({ outcome: 'refused', reason: 'not_available' });
    expect(await repeats()).toHaveLength(0);
  });

  it('refuses a landlord’s account, though the job is finished and paid', async () => {
    const { jobId } = await keptAndOpened();
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: OFFICE,
        subjectId: jobId,
        payload: { from: 'accepted', to: 'done' },
        idempotencyKey: `job.stage_changed:${jobId}:landlord-done`,
        jobId,
      });
    });
    const value = await customerNumber();
    await withBusiness(t.db, seeded.first, (scope) =>
      addLandlord(scope, {
        name: 'Pat Landlord',
        phone: value,
        kind: 'landlord',
        by: OFFICE,
        createdFrom: 'staff',
      }),
    );
    expect(await ask(jobId)).toEqual({ outcome: 'refused', reason: 'not_available' });
    expect(await repeats()).toHaveLength(0);
  });
});

// Intent: the approved perks answer, "Book again from the job's link", with the review's finding that
// the link alone proves no account: the job link carries no book-again route or field of its own, and
// the tap it offers is the account's own, which refuses anyone else's session.
describe('booking again from the job’s own link', () => {
  const finish = (jobId: string) =>
    withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: OFFICE,
        subjectId: jobId,
        payload: { from: 'accepted', to: 'done' },
        idempotencyKey: `job.stage_changed:${jobId}:done`,
        jobId,
      });
    });
  const repeats = () =>
    t.admin(`select id from jobs where business_id = $1 and scope ? 'repeatJobId'`, [
      seeded.first.businessId,
    ]);

  it('answers a finished job’s link with no book-again of its own, and a bare link starts nothing', async () => {
    const { jobId, token } = await keptAndOpened();
    await finish(jobId);
    expect(await page(token)).not.toHaveProperty('portal.bookAgain');
    const bare = await post(`/public/v1/quotes/${token}/book-again`, {});
    expect(bare.status).toBe(404);
    expect(await repeats()).toHaveLength(0);
  });

  it('finds the link’s job in the account’s own list, with the tap offered, and refuses another account’s session', async () => {
    const { jobId, token, cookie } = await keptAndOpened();
    await finish(jobId);
    const mine = (await myPage(cookie)).jobs.find((job) => job.jobId === jobId)!;
    expect(mine.quotePath).toBe(`/quote/${token}`);
    expect(mine.bookAgain).not.toBeNull();
    // Another customer's finished, paid job: only the account's own customer check refuses it.
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Stu Stranger', NOW);
    const theirs = await seedQuoteFixture(t.db, seeded.first, {
      handyman,
      customer: seeded.first.parties.operator,
    });
    await pay(theirs.token);
    await finish(theirs.jobId);
    // Her number has written about it too, so her contact is no reason to refuse.
    await heardFrom(theirs.jobId, await customerNumber());
    expect(
      (await post(API_ROUTES.myPortalBookAgain.path.replace(':jobId', theirs.jobId), {}, { cookie })).status,
    ).toBe(404);
    expect(await repeats()).toHaveLength(0);
  });

  it('reads the offer of the link’s own job for the matching account alone, and for no other link or session', async () => {
    const { jobId, token, cookie } = await keptAndOpened();
    await finish(jobId);
    const offerPath = (link: string) => API_ROUTES.myPortalBookAgainOffer.path.replace(':token', link);
    const read = async (link: string, cookieOf?: string) => {
      const response = await app.request(
        `${API}${offerPath(link)}`,
        cookieOf ? { headers: { cookie: cookieOf } } : {},
      );
      return { status: response.status, body: response.status === 200 ? await response.json() : null };
    };
    expect(await read(token, cookie)).toEqual({
      status: 200,
      body: { offer: { jobId, handyman: expect.anything(), started: false } },
    });
    // No session, and a link no job of theirs sits behind, offer nothing.
    expect((await read(token)).status).toBe(401);
    expect(await read('x'.repeat(40), cookie)).toEqual({ status: 200, body: { offer: null } });
  });
});

// Intent: the approved perks answer, seasonal reminders "only to people whose offers consent is
// recorded", and the review's finding that an account must not read as live while nothing can go.
describe('the seasonal reminders perk on Home', () => {
  const reminders = async (cookie: string) => (await myPage(cookie)).perks.reminders;

  it('is off without their yes to offers, waiting with it until a reminder is approved and the template set up, then on', async () => {
    const { cookie } = await keptAndOpened();
    expect(await reminders(cookie)).toBe('off');

    const identifier = (
      await t.admin<{ id: string }>(
        `select id from party_identifiers where business_id = $1 and party_id = $2 and kind = 'phone_e164'`,
        [seeded.first.businessId, seeded.first.parties.customer],
      )
    )[0]!.id;
    await withBusiness(t.db, seeded.first, async (scope) => {
      await liftOptOut(scope, { consentId: seeded.first.consentId, by: OFFICE });
      await recordMarketingConsent(scope, {
        identifierId: identifier,
        partyId: seeded.first.parties.customer,
        by: OFFICE,
      });
    });
    expect(await reminders(cookie)).toBe('waiting');

    await withBusiness(t.db, seeded.first, async (scope) => {
      await decideReminder(scope, { key: 'autumn-draughts', decision: 'approve', by: OFFICE, now: NOW });
    });
    expect(await reminders(cookie)).toBe('waiting');

    await withBusiness(t.db, seeded.first, (scope) =>
      setApprovedTemplates(
        scope,
        { [MAINTENANCE_REMINDER_TEMPLATE]: { id: `HX${'0123456789abcdef'.repeat(2)}`, approved: true } },
        OFFICE,
      ),
    );
    expect(await reminders(cookie)).toBe('on');
  });
});
