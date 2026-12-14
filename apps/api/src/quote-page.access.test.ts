/**
 * The getting-in ask on a paid job, driven as the customer, the payment provider, the office and the
 * booked handyman drive it. Intent: the approved quote page redesign's last part. After booking, the
 * price-first page asks how to get in and where to park, and saves the answer on the home's record
 * that the handyman's job sheet already reads.
 *
 * A link proves only that someone holds it and a home's words are shared by everyone who works
 * there, so the link shows and changes them only while they are that customer's own. Invented
 * people, an embedded Postgres, the fake payment provider.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  partyActor,
  QUOTE_ACCESS_NOTE_MAX,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  systemActor,
  type QuoteCheckoutRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  snapshotTestDatabase,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadPrincipal, setAccessNotes } from '@handy-os/identity';
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  type FakePaymentProvider,
} from '@handy-os/money';
import { DEFAULT_QUOTE_PAGE, setQuotingSetting } from '@handy-os/quoting';
import { and, eq } from 'drizzle-orm';
import {
  givePostcodeOnly,
  seedFixtureCustomer,
  seedFixtureHandyman,
  seedQuoteFixture,
} from './quote-fixtures';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { jobSheet } from './views/sheet';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_access_after_booking_test_only';
const THU = '2026-10-08';
const MORNING: QuoteCheckoutRequest = { day: THU, slot: 'am', paymentOption: 'deposit_then_balance' };
const AFTERNOON: QuoteCheckoutRequest = { ...MORNING, slot: 'pm' };
const OFFICE = systemActor('access-test');
const NOTHING_YET = { accessNotes: null, parkingNotes: null };
const HER_WORDS = { accessNotes: 'Side gate is open', parkingNotes: 'Park on the drive' };

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let payments: FakePaymentProvider;
let routes: (request: Request) => Promise<Response>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
}, 120_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  payments = createFakePaymentProvider({ now: () => NOW });
  routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    paymentWebhookSecretFor: () => SECRET,
    publicBaseUrl: API,
    webBaseUrl: WEB,
    now: () => NOW,
    onError: (error) => console.error(error),
  });
});

const scoped = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, seeded.first, work);
const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (to: string, body: unknown, contentType = 'application/json') =>
  routes(
    new Request(`${API}${to}`, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
const page = async (token: string) =>
  QuotePageView.parse(await (await routes(new Request(`${API}${path('view', token)}`))).json());
const say = (token: string, words: object) => post(path('access', token), words);

async function pay(token: string, choice: QuoteCheckoutRequest = MORNING) {
  const response = await post(path('checkout', token), choice);
  expect(response.status).toBe(200);
  const reference = QuoteCheckoutStarted.parse(await response.json())
    .payUrl.split('/')
    .at(-1)!;
  payments.settlePayment(reference, NOW);
  const delivery = payments.webhookFor(reference, SECRET, NOW);
  const paid = await routes(
    new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
  expect(await paid.json()).toEqual({ ok: true, outcome: 'booked' });
}

/** A quoted job at the seeded home, which has its address and no door notes, led by its handyman. */
async function quoted(customer?: string) {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman, ...(customer ? { customer } : {}) });
  return { ...fixture, handyman };
}

/** The home's door notes as its row holds them. */
const onTheHome = (propertyId = seeded.first.propertyId) =>
  scoped(async (scope) => {
    const [home] = await scope.tx
      .select({
        accessNotes: schema.properties.accessNotes,
        parkingNotes: schema.properties.parkingNotes,
      })
      .from(schema.properties)
      .where(and(eq(schema.properties.businessId, scope.businessId), eq(schema.properties.id, propertyId)));
    return home!;
  });
const officeWrites = (accessNotes: string) =>
  scoped((scope) =>
    setAccessNotes(scope, {
      propertyId: seeded.first.propertyId,
      accessNotes,
      parkingNotes: '',
      by: OFFICE,
    }),
  );
const refused = async (response: Response) => {
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'not_available' });
};

describe('the getting-in ask after booking', () => {
  it('asks once the job is paid for, keeps her words on the home, and the booked handyman’s sheet reads them', async () => {
    const { token, jobId, handyman } = await quoted();
    expect(await page(token)).not.toHaveProperty('access');
    await pay(token);
    expect((await page(token)).access).toEqual(NOTHING_YET);

    const saved = await say(token, {
      accessNotes: '  Side gate is open ',
      parkingNotes: 'Park on the drive',
    });
    expect(saved.status).toBe(200);
    expect(QuotePageView.parse(await saved.json()).access).toEqual(HER_WORDS);
    expect((await page(token)).access).toEqual(HER_WORDS);
    expect(await onTheHome()).toEqual(HER_WORDS);

    const sheet = await scoped(async (scope) =>
      jobSheet(scope, (await loadPrincipal(scope, handyman))!, jobId, NOW),
    );
    expect(sheet!.visit).toMatchObject(HER_WORDS);
    // The event names her and the home; the words stay on the row, which erasure can reach.
    expect(
      await t.admin(
        `select actor, payload from events where business_id = $1 and type = 'property.access_noted'
         and subject_id = $2`,
        [seeded.first.businessId, seeded.first.propertyId],
      ),
    ).toEqual([{ actor: partyActor(seeded.first.parties.customer), payload: {} }]);
  });

  it('lets her change her words and clear them, and asks again once they are cleared', async () => {
    const { token } = await quoted();
    await pay(token);
    await say(token, HER_WORDS);
    const changed = await say(token, { accessNotes: 'Key safe by the door', parkingNotes: '' });
    expect(QuotePageView.parse(await changed.json()).access).toEqual({
      accessNotes: 'Key safe by the door',
      parkingNotes: null,
    });
    const cleared = await say(token, { accessNotes: '', parkingNotes: '' });
    expect(QuotePageView.parse(await cleared.json()).access).toEqual(NOTHING_YET);
    expect(await onTheHome()).toEqual(NOTHING_YET);
  });

  it('keeps two notes of the full length, whatever letters they are written in', async () => {
    const { token } = await quoted();
    await pay(token);
    const long = {
      accessNotes: 'é'.repeat(QUOTE_ACCESS_NOTE_MAX),
      parkingNotes: '門'.repeat(QUOTE_ACCESS_NOTE_MAX),
    };
    expect((await say(token, long)).status).toBe(200);
    expect(await onTheHome()).toEqual(long);
  });

  it('never shows or replaces words the office wrote', async () => {
    const { token } = await quoted();
    await pay(token);
    await officeWrites('Alarm code is with the office.');
    const booked = await page(token);
    expect(booked).not.toHaveProperty('access');
    expect(JSON.stringify(booked)).not.toContain('Alarm code');
    await refused(await say(token, HER_WORDS));
    expect(await onTheHome()).toEqual({ accessNotes: 'Alarm code is with the office.', parkingNotes: null });
  });

  it('stops showing her own words once the office changes them', async () => {
    const { token } = await quoted();
    await pay(token);
    await say(token, HER_WORDS);
    await officeWrites('Side gate is open. Dog in the garden.');
    expect(await page(token)).not.toHaveProperty('access');
    await refused(await say(token, { accessNotes: 'Mine again', parkingNotes: '' }));
    expect((await onTheHome()).accessNotes).toBe('Side gate is open. Dog in the garden.');
  });

  it('stops showing her words once anything else is recorded on the home after them', async () => {
    const { token } = await quoted();
    await pay(token);
    await say(token, HER_WORDS);
    await scoped((scope) =>
      appendEvent(scope, {
        type: 'property.address_recorded',
        actor: OFFICE,
        subjectId: seeded.first.propertyId,
        payload: {},
        idempotencyKey: `access-test:address:${seeded.first.propertyId}`,
      }),
    );
    expect(await page(token)).not.toHaveProperty('access');
    await refused(await say(token, { accessNotes: 'Mine again', parkingNotes: '' }));
    expect(await onTheHome()).toEqual(HER_WORDS);
  });

  it('shows another customer with a job at the same home none of her words, and takes none of theirs', async () => {
    const hers = await quoted();
    await pay(hers.token);
    await say(hers.token, HER_WORDS);
    const other = await quoted(await seedFixtureCustomer(t.db, seeded.first));
    await pay(other.token, AFTERNOON);
    const theirs = await page(other.token);
    expect(theirs.state).toBe('accepted');
    expect(theirs).not.toHaveProperty('access');
    expect(JSON.stringify(theirs)).not.toContain('Side gate');
    await refused(await say(other.token, { accessNotes: 'Round the back', parkingNotes: '' }));
    expect(await onTheHome()).toEqual(HER_WORDS);
    expect((await page(hers.token)).access).toEqual(HER_WORDS);
  });

  it('asks only after the address is on record', async () => {
    const { token, jobId } = await quoted();
    await givePostcodeOnly(t.db, seeded.first, jobId, 'NG1 1AA');
    await pay(token);
    const booked = await page(token);
    expect(booked.serviceAddress).toEqual({ needed: true, postcode: 'NG1 1AA' });
    expect(booked).not.toHaveProperty('access');
    await refused(await say(token, HER_WORDS));

    const address = await post(path('serviceAddress', token), {
      line1: '7 Fiction Row',
      town: 'Nottingham',
      postcode: 'NG1 1AA',
    });
    expect(QuotePageView.parse(await address.json()).access).toEqual(NOTHING_YET);
    expect((await say(token, HER_WORDS)).status).toBe(200);
    // The seeded home, which the job left for the postcode-only one, holds none of it.
    expect(await onTheHome()).toEqual(NOTHING_YET);
  });

  it('is not asked on the Express page, before paying, or on a finished job', async () => {
    const { token, jobId } = await quoted();
    await refused(await say(token, HER_WORDS));
    await pay(token);
    expect((await page(token)).access).toEqual(NOTHING_YET);

    await scoped((scope) =>
      setQuotingSetting(
        scope,
        'quoting.quote_page',
        { ...DEFAULT_QUOTE_PAGE, standardPage: 'express' },
        OFFICE,
      ),
    );
    expect(await page(token)).not.toHaveProperty('access');
    await refused(await say(token, HER_WORDS));
    await scoped((scope) => setQuotingSetting(scope, 'quoting.quote_page', DEFAULT_QUOTE_PAGE, OFFICE));
    expect((await page(token)).access).toEqual(NOTHING_YET);

    await scoped(async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'done' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: OFFICE,
        subjectId: jobId,
        payload: { from: 'scheduled', to: 'done' },
        idempotencyKey: `access-test:done:${jobId}`,
        jobId,
      });
    });
    expect(await page(token)).not.toHaveProperty('access');
    await refused(await say(token, HER_WORDS));
    expect(await onTheHome()).toEqual(NOTHING_YET);
  });

  it('refuses words that are not the two notes, too long, or not JSON, and a link it does not know', async () => {
    const { token } = await quoted();
    await pay(token);
    const invalid = async (response: Response, status: number) => {
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error: 'invalid' });
    };
    await invalid(await say(token, { accessNotes: 'Side gate is open' }), 422);
    await invalid(await say(token, { ...HER_WORDS, alarmCode: '0000' }), 422);
    await invalid(
      await say(token, { accessNotes: 'x'.repeat(QUOTE_ACCESS_NOTE_MAX + 1), parkingNotes: '' }),
      422,
    );
    await invalid(await post(path('access', token), '{not json'), 400);
    expect((await post(path('access', token), JSON.stringify(HER_WORDS), 'text/plain')).status).toBe(415);
    expect((await say('no-such-link', HER_WORDS)).status).toBe(404);
    expect(await onTheHome()).toEqual(NOTHING_YET);
  });
});
