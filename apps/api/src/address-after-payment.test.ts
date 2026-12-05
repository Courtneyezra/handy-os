/**
 * Address after payment, and the paid link as her portal (the founder's decision of 23 Nov 2026):
 * she books and pays with the postcode from scoping, gives the full address straight after on her
 * paid link, and no handyman goes until it is on record. Reminders through the gate and Ben's card
 * at the cut-off; and from the same link she edits her address and access notes, adds photos, and
 * cancels on the terms it shows her.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  exceptionKey,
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
import {
  createFakeDocumentStore,
  createFakePaymentProvider,
  memoryObjectStore,
  type FakePaymentProvider,
  type MemoryObjectStore,
} from '@handy-os/money';
import { TEST } from '@handy-os/money/testing';
import { sendAddressReminder } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import { addressGiven, alertAddressMissing } from '@handy-os/orchestration';
import { and, eq } from 'drizzle-orm';
import { createQuotePageRoutes, PAYMENT_SIGNATURE_HEADER } from './quote-page';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_first_business_test_only';
/** Friday: more than 48 hours away, so cancelling is free. */
const FRI = '2026-10-09';
const DEPOSIT: QuoteCheckoutRequest = { day: FRI, slot: 'am', paymentOption: 'deposit_then_balance' };
const ADDRESS = { line1: '7 Fiction Row', line2: 'Flat 2', town: 'Nottingham', postcode: 'ng1 1aa' };
/** The smallest JPEG signature `validCustomerMedia` accepts. */
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

let t: TestDatabase;
let seeded: SeededBusinesses;
let payments: FakePaymentProvider;
let photos: MemoryObjectStore;
let now: Date;
let routes: (request: Request) => Promise<Response>;
let reset: () => Promise<void>;

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  reset = await snapshotTestDatabase(t);
});
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  now = NOW;
  payments = createFakePaymentProvider({ now: () => now });
  photos = memoryObjectStore({ durability: 'stored', now: () => now });
  routes = createQuotePageRoutes({
    db: t.db,
    payments,
    documents: createFakeDocumentStore(),
    photos,
    paymentWebhookSecretFor: (businessId) => (businessId === seeded.first.businessId ? SECRET : null),
    publicBaseUrl: `${API}/`,
    webBaseUrl: WEB,
    now: () => now,
  });
});

const minutesOn = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const path = (route: keyof typeof QUOTE_PAGE_ROUTES, token: string) =>
  QUOTE_PAGE_ROUTES[route].replace(':token', token);
const post = (address: string, body: unknown, contentType = 'application/json') =>
  routes(
    new Request(`${API}${address}`, {
      method: 'POST',
      body: body instanceof Uint8Array ? body : JSON.stringify(body),
      headers: { 'content-type': contentType },
    }),
  );
async function page(token: string): Promise<QuotePageView> {
  const response = await routes(new Request(`${API}${path('view', token)}`));
  expect(response.status).toBe(200);
  return QuotePageView.parse(await response.json());
}

async function quoted() {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  return { handyman, ...(await seedQuoteFixture(t.db, seeded.first, { handyman })) };
}

/** The job's property holds only its postcode, as scoping leaves it: no door yet. */
async function postcodeOnly(jobId: string, postcode: string | null = 'NG1 1AA') {
  await withBusiness(t.db, seeded.first, async (scope) => {
    let propertyId: string | null = null;
    if (postcode) {
      propertyId = randomUUID();
      await scope.tx.insert(schema.properties).values({
        id: propertyId,
        businessId: scope.businessId,
        dedupeKey: `enquiry:${jobId}:test`,
        postcode,
      });
      await appendEvent(scope, {
        type: 'property.created',
        actor: TEST,
        subjectId: propertyId,
        payload: {},
        idempotencyKey: `test:property:${propertyId}`,
      });
    }
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: TEST,
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:postcode-only:${jobId}`,
      jobId,
    });
  });
}

/** Book and pay the deposit, and have the provider say so. */
async function paid(token: string) {
  const response = await post(path('checkout', token), DEPOSIT);
  expect(response.status).toBe(200);
  const started = QuoteCheckoutStarted.parse(await response.json());
  const reference = started.payUrl.split('/').at(-1)!;
  payments.settlePayment(reference, minutesOn(1));
  now = minutesOn(2);
  const delivery = payments.webhookFor(reference, SECRET, now);
  const hook = await routes(
    new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    }),
  );
  expect(hook.status).toBe(200);
}

const queued = (jobId: string) =>
  t.admin<{ type: string; dedupe_key: string; run_at: Date }>(
    `select type, dedupe_key, run_at from queue.jobs where business_id = $1 and payload->>'jobId' = $2
     and (type like 'visit_address.%' or dedupe_key like 'handyman.booked:%') order by run_at, dedupe_key`,
    [seeded.first.businessId, jobId],
  );
const openCards = (jobId: string) =>
  t.admin<{ public_key: string; reason: string }>(
    `select public_key, reason from exceptions where business_id = $1 and job_id = $2 and resolved_at is null`,
    [seeded.first.businessId, jobId],
  );

describe('paying before the address', () => {
  it('books and pays with the postcode alone, holds the handyman notice, and puts her reminders on the clock', async () => {
    const { token, jobId } = await quoted();
    await postcodeOnly(jobId);
    await paid(token);

    const view = await page(token);
    expect(view.state).toBe('accepted');
    expect(view.visitAddress).toEqual({
      address: null,
      postcode: 'NG1 1AA',
      accessNotes: null,
      editable: true,
    });
    // He is booked on her day but not told until her address is in.
    const work = await queued(jobId);
    expect(work.map((row) => row.dedupe_key)).toEqual([
      `visit_address.remind:soon:${jobId}`,
      `visit_address.remind:morning:${jobId}`,
      `visit_address.cutoff:${jobId}`,
    ]);
    // An hour on, the next morning at 09:00 UK, and 24 hours before Friday's 08:00 start.
    expect(work.map((row) => new Date(row.run_at).toISOString())).toEqual([
      new Date(now.getTime() + 60 * 60_000).toISOString(),
      '2026-10-07T08:00:00.000Z',
      '2026-10-08T07:00:00.000Z',
    ]);
  });

  it('refuses a job with no postcode at all, before asking the provider or keeping a day', async () => {
    const { token, jobId } = await quoted();
    await postcodeOnly(jobId, null);
    const refused = await post(path('checkout', token), DEPOSIT);
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'postcode_required' }]);
    expect(
      await t.admin(`select 1 from bookings where business_id = $1 and job_id = $2`, [
        seeded.first.businessId,
        jobId,
      ]),
    ).toEqual([]);
  });
});

describe('the address straight after payment', () => {
  it('takes the address and access notes on her paid link, keeps her words off the event record, and tells the handyman', async () => {
    const { token, jobId } = await quoted();
    await postcodeOnly(jobId);
    // Not before she has paid: the address comes after.
    const early = await post(path('serviceAddress', token), ADDRESS);
    expect([early.status, await early.json()]).toEqual([409, { error: 'not_booked' }]);
    await paid(token);

    const saved = await post(path('serviceAddress', token), {
      ...ADDRESS,
      accessNotes: 'Park on the drive. Friendly dog.',
    });
    expect(saved.status).toBe(200);
    const view = QuotePageView.parse(await saved.json());
    expect(view.visitAddress).toEqual({
      address: { line1: '7 Fiction Row', line2: 'Flat 2', town: 'Nottingham', postcode: 'NG1 1AA' },
      postcode: 'NG1 1AA',
      accessNotes: 'Park on the drive. Friendly dog.',
      editable: true,
    });
    const [property] = await t.admin<{ address: unknown; access_notes: string }>(
      `select p.address, p.access_notes from jobs j join properties p on p.business_id = j.business_id and p.id = j.property_id
       where j.business_id = $1 and j.id = $2`,
      [seeded.first.businessId, jobId],
    );
    expect(property).toEqual({
      address: { line1: '7 Fiction Row', line2: 'Flat 2', town: 'Nottingham' },
      access_notes: 'Park on the drive. Friendly dog.',
    });
    const events = await t.admin<{ payload: unknown }>(
      `select payload from events where business_id = $1 and job_id = $2`,
      [seeded.first.businessId, jobId],
    );
    expect(JSON.stringify(events)).not.toMatch(/Fiction Row|Friendly dog/);
    // Now he is told he is booked.
    expect((await queued(jobId)).some((row) => row.type === 'handyman.notify')).toBe(true);
  });

  it('lets her change it in the same area until he sets off, and refuses what it should', async () => {
    const { token, jobId } = await quoted();
    await postcodeOnly(jobId);
    await paid(token);
    expect((await post(path('serviceAddress', token), ADDRESS)).status).toBe(200);
    for (const body of [
      { ...ADDRESS, postcode: 'NG1' },
      { ...ADDRESS, line1: ' ' },
    ]) {
      const refused = await post(path('serviceAddress', token), body);
      expect([refused.status, await refused.json()]).toEqual([422, { error: 'invalid' }]);
    }
    const outside = await post(path('serviceAddress', token), { ...ADDRESS, postcode: 'NG7 2RD' });
    expect([outside.status, await outside.json()]).toEqual([409, { error: 'address_outside_quote' }]);
    // A different door in the same area replaces it, and her notes go with her.
    const moved = await post(path('serviceAddress', token), {
      ...ADDRESS,
      line1: '9 Other Row',
      postcode: 'NG1 5DT',
      accessNotes: 'Side gate',
    });
    expect(moved.status).toBe(200);
    expect(QuotePageView.parse(await moved.json()).visitAddress).toMatchObject({
      address: { line1: '9 Other Row', postcode: 'NG1 5DT' },
      accessNotes: 'Side gate',
    });

    // He sets off (`reportProgress` records it so).
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ progressStep: 'on_my_way' })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.progress_reported',
        actor: TEST,
        subjectId: jobId,
        payload: { step: 'on_my_way' },
        idempotencyKey: `progress:${jobId}:on_my_way`,
        jobId,
      });
    });
    expect((await page(token)).visitAddress?.editable).toBe(false);
    const late = await post(path('serviceAddress', token), ADDRESS);
    expect([late.status, await late.json()]).toEqual([409, { error: 'on_the_way' }]);
  });
});

describe('a day she picks after paying with none', () => {
  /** Start a checkout on Friday morning and return the provider's reference. */
  async function checkout(token: string) {
    const response = await post(path('checkout', token), DEPOSIT);
    expect(response.status).toBe(200);
    return QuoteCheckoutStarted.parse(await response.json())
      .payUrl.split('/')
      .at(-1)!;
  }
  async function webhook(reference: string) {
    const delivery = payments.webhookFor(reference, SECRET, now);
    const hook = await routes(
      new Request(`${API}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: delivery.rawBody,
        headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
      }),
    );
    expect(hook.status).toBe(200);
  }

  it('books the day with no notice to him until her address is in', async () => {
    const { token, jobId, handyman } = await quoted();
    await postcodeOnly(jobId);
    const reference = await checkout(token);
    // Her hold lapses and another customer pays for Friday morning before her payment lands.
    now = minutesOn(21);
    const other = await seedQuoteFixture(t.db, seeded.first, { handyman });
    const quick = await checkout(other.token);
    payments.settlePayment(quick, minutesOn(22));
    now = minutesOn(23);
    await webhook(quick);
    payments.settlePayment(reference, minutesOn(19.5));
    now = minutesOn(25);
    await webhook(reference);

    const offered = await page(token);
    expect(offered.pickDay).toBe(true);
    const day = offered.dates.find((date) => date.day !== FRI && date.slots.includes('pm'))!.day;
    expect((await post(path('pickDay', token), { day, slot: 'pm' })).status).toBe(200);
    expect((await queued(jobId)).filter((row) => row.dedupe_key.startsWith('handyman.booked:'))).toEqual([]);

    expect((await post(path('serviceAddress', token), ADDRESS)).status).toBe(200);
    expect((await queued(jobId)).filter((row) => row.dedupe_key.startsWith('handyman.booked:'))).toHaveLength(
      1,
    );
  });
});

describe('her reminders', () => {
  it('reminds her through the gate while the address is missing, and says nothing once it is in', async () => {
    const { token, jobId } = await quoted();
    await postcodeOnly(jobId);
    await paid(token);
    const providers = createFakeProviders();
    const remind = () =>
      sendAddressReminder(
        t.db,
        seeded.first,
        { jobId, round: 'soon' },
        {
          providers,
          now: () => now,
          webBaseUrl: WEB,
        },
      );
    // It goes to the gate, which sends it or refuses it by its own rules (her window, her opt-outs).
    expect((await remind()).outcome).not.toBe('skipped');
    expect((await post(path('serviceAddress', token), ADDRESS)).status).toBe(200);
    expect(await remind()).toEqual({ outcome: 'skipped', reason: 'not_needed' });
  });
});

describe('Ben’s card at the cut-off', () => {
  it('raises address_missing when the address is still missing, and clears it when she gives it', async () => {
    const { token, jobId } = await quoted();
    await postcodeOnly(jobId);
    await paid(token);
    const raised = await withBusiness(t.db, seeded.first, (scope) => alertAddressMissing(scope, jobId, now));
    expect(raised).toBe('raised');
    expect(await openCards(jobId)).toContainEqual({
      public_key: exceptionKey.addressMissing(jobId),
      reason: 'address_missing',
    });
    expect((await post(path('serviceAddress', token), ADDRESS)).status).toBe(200);
    expect((await openCards(jobId)).map((card) => card.reason)).not.toContain('address_missing');
    // Once it is on record, the cut-off does nothing, and giving it again is safe.
    expect(await withBusiness(t.db, seeded.first, (scope) => alertAddressMissing(scope, jobId, now))).toBe(
      'skipped',
    );
    await withBusiness(t.db, seeded.first, (scope) => addressGiven(scope, jobId, now));
  });
});

describe('the portal', () => {
  it('adds her photos for the handyman, refusing what is not a photo or video', async () => {
    const { token, jobId } = await quoted();
    const before = await post(path('uploadMedia', token), JPEG, 'image/jpeg');
    expect([before.status, await before.json()]).toEqual([409, { error: 'not_booked' }]);
    await paid(token);
    const added = await post(path('uploadMedia', token), JPEG, 'image/jpeg');
    expect(added.status).toBe(200);
    expect(QuotePageView.parse(await added.json()).customerMedia).toEqual([
      { url: expect.stringContaining(`/public/v1/quotes/${token}/media/`), media: 'photo' },
    ]);
    const [doc] = await t.admin<{ kind: string; durability: string; party_id: string }>(
      `select kind, durability, party_id from documents where business_id = $1 and job_id = $2 and kind = 'customer_photo'`,
      [seeded.first.businessId, jobId],
    );
    expect(doc).toEqual({
      kind: 'customer_photo',
      durability: 'stored',
      party_id: seeded.first.parties.customer,
    });
    const fake = await post(path('uploadMedia', token), new Uint8Array([1, 2, 3]), 'image/jpeg');
    expect([fake.status, await fake.json()]).toEqual([422, { error: 'invalid' }]);
    const text = await post(path('uploadMedia', token), new Uint8Array([1]), 'text/plain');
    expect(text.status).toBe(415);
  });

  it('cancels on the terms it showed her, through Ben’s queue, and refuses terms that moved', async () => {
    const { token, jobId } = await quoted();
    await paid(token);
    const view = await page(token);
    const paidPence = view.booking!.paidPence;
    expect(view.cancellation).toMatchObject({
      allowed: true,
      refundPence: paidPence,
      keptPence: 0,
      requested: false,
    });
    const moved = await post(path('cancelBooking', token), { refundPence: paidPence - 100 });
    expect([moved.status, await moved.json()]).toEqual([409, { error: 'terms_changed' }]);
    const done = await post(path('cancelBooking', token), { refundPence: paidPence });
    expect(done.status).toBe(200);
    expect(QuotePageView.parse(await done.json()).cancellation).toMatchObject({
      allowed: false,
      requested: true,
    });
    expect(await openCards(jobId)).toContainEqual({
      public_key: exceptionKey.bookingCancelled(jobId),
      reason: 'booking_cancelled',
    });
    const again = await post(path('cancelBooking', token), { refundPence: paidPence });
    expect([again.status, await again.json()]).toEqual([409, { error: 'not_cancellable' }]);
  });

  it('keeps the deposit inside the free hours, by the business’s terms', async () => {
    const { token } = await quoted();
    await paid(token);
    now = new Date('2026-10-08T12:00:00Z');
    const view = await page(token);
    expect(view.cancellation).toMatchObject({
      allowed: true,
      refundPence: 0,
      keptPence: view.booking!.paidPence,
    });
    expect(view.cancellation!.terms).toMatch(/less than 48 hours away/);
  });
});
