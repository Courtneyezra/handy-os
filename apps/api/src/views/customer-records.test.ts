/**
 * The quotes and money the desk keeps on a customer's record and job card, read through the API.
 * Intent, the captain's report: "We also cannot see anyof the quotes that went out or was accepted.
 * This needs to be built into the cutomers records and also the handyman whos allocated.", and the
 * plan accepted for it, which names each rule below. The captain chose that quotes moved over from
 * the old app sit on the record and job card, off the Pipeline.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { receiveMessage } from '@handy-os/comms';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  DESK_INVOICE_PDF_PATH,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  systemActor,
  type ApiResponse,
  type ApiRouteKey,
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
  addIdentifier,
  createStubAuthProvider,
  liftOptOut,
  linkLogin,
  recordOptOut,
  type AuthIdentity,
} from '@handy-os/identity';
import {
  completeJob,
  createFakeDocumentStore,
  createFakePaymentProvider,
  type DocumentStore,
  type FakePaymentProvider,
} from '@handy-os/money';
import { addCompletionPhoto, addValidatedCompletion, TEST } from '@handy-os/money/testing';
import { reportProgress } from '@handy-os/orchestration';
import {
  approveOrEditQuote,
  deliverQuoteNow,
  loadQuoteVersion,
  recordImportedQuote,
} from '@handy-os/quoting';
import { createApp } from '../app';
import type { Auth } from '../auth';
import { seedFixtureCustomer, seedFixtureHandyman, seedQuoteFixture } from '../quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from '../quote-page';

const API = 'https://api.handy.example.invalid';
const WEB = 'https://app.handy.example.invalid';
/** Tuesday 6 October 2026, 11:00 in the UK. */
const NOW = new Date('2026-10-06T10:00:00Z');
const SECRET = 'whsec_customer_records_test_only';
const PHONE = '+447700900940';

const PEOPLE = { operator: 'user_seedoperator', handyman: 'user_testhandyman' } as const;

let t: TestDatabase;
let seeded: SeededBusinesses;
let reset: () => Promise<void>;
let auth: Auth;
let payments: FakePaymentProvider;
let documents: DocumentStore;
/** One per test, so no two messages come back from the provider under one id. */
let providers: ReturnType<typeof createFakeProviders>;

const identity = (subject: string): AuthIdentity => ({
  provider: 'clerk',
  subject,
  expiresAt: new Date(NOW.getTime() + 3_600_000),
});

beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
  for (const business of [seeded.first, seeded.second])
    await withBusiness(t.db, business, async (scope) => {
      const by = systemActor('test');
      for (const [partyId, subject] of [
        [business.parties.operator, PEOPLE.operator],
        [business.parties.contractor, PEOPLE.handyman],
      ] as const)
        await linkLogin(scope, { partyId, provider: 'clerk', subject, by });
    });
  auth = {
    db: t.db,
    provider: createStubAuthProvider({
      operator: identity(PEOPLE.operator),
      handyman: identity(PEOPLE.handyman),
    }),
    clerkWebhookSigningSecret: null,
    now: () => NOW,
  };
  reset = await snapshotTestDatabase(t);
}, 180_000);
afterAll(() => t.close());
beforeEach(async () => {
  await reset();
  payments = createFakePaymentProvider({ now: () => NOW });
  documents = createFakeDocumentStore();
  providers = createFakeProviders();
});

const ask = (path: string, as: keyof typeof PEOPLE | null, init: RequestInit = {}, business = seeded.first) =>
  createApp({
    auth,
    quotePage: {
      payments,
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: WEB,
    },
  }).request(`${API}${path}`, {
    ...init,
    headers: {
      ...(as ? { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: business.businessId } : {}),
      ...init.headers,
    },
  });

async function read<K extends ApiRouteKey>(key: K, id: string): Promise<ApiResponse<K>> {
  const response = await ask(API_ROUTES[key].path.replace(/:\w+/, id), 'operator');
  expect(response.status).toBe(200);
  return API_ROUTES[key].response.parse(await response.json()) as ApiResponse<K>;
}
const customer = (partyId: string) => read('deskCustomer', partyId);
const home = async () => {
  const response = await ask(API_ROUTES.deskHome.path, 'operator');
  return API_ROUTES.deskHome.response.parse(await response.json());
};
const jobSheet = (jobId: string) => read('jobSheet', jobId);

async function customerWithPhone(name = 'Nia Newcomer', phone = PHONE) {
  const partyId = await seedFixtureCustomer(t.db, seeded.first, name);
  await withBusiness(t.db, seeded.first, (scope) =>
    addIdentifier(scope, {
      partyId,
      address: { kind: 'phone_e164', value: phone },
      source: 'cutover',
      by: systemActor('test'),
    }),
  );
  return partyId;
}

async function quoted(partyId: string, title = 'Fix the tap and put up shelves') {
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const fixture = await seedQuoteFixture(t.db, seeded.first, { handyman, customer: partyId, title });
  return { ...fixture, handyman };
}

async function send(quote: { jobId: string; quoteId: string; versionId: string }) {
  const sent = await deliverQuoteNow(t.db, seeded.first, {
    providers,
    publicSiteOrigin: WEB,
    now: NOW,
    quoteId: quote.quoteId,
    versionId: quote.versionId,
    jobId: quote.jobId,
  });
  expect(sent.outcome).toBe('sent');
}

async function payDeposit(token: string) {
  const started = await ask(QUOTE_PAGE_ROUTES.checkout.replace(':token', token), null, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      day: '2026-10-08',
      slot: 'am',
      paymentOption: 'deposit_then_balance',
      startWithinCancellationPeriod: true,
    }),
  });
  expect(started.status).toBe(200);
  const reference = QuoteCheckoutStarted.parse(await started.json())
    .payUrl.split('/')
    .at(-1)!;
  payments.settlePayment(reference, NOW);
  const delivery = payments.webhookFor(reference, SECRET, NOW);
  const paid = await ask(`/webhooks/payments/${seeded.first.businessId}`, null, {
    method: 'POST',
    body: delivery.rawBody,
    headers: { 'content-type': 'application/json', [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
  });
  expect(await paid.json()).toEqual({ ok: true, outcome: 'booked' });
}

/** A job whose price was agreed in the old app, as the cutover writes it. */
async function movedOver(
  partyId: string,
  standing: 'approved' | 'draft' = 'approved',
  title = 'Hang a gate',
) {
  const business = seeded.first;
  return withBusiness(t.db, business, async (scope) => {
    const by = systemActor('cutover');
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title,
      requestedByPartyId: partyId,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: by,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      propertyId: business.propertyId,
      customerPartyId: partyId,
      stage: 'quoted',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: by,
      subjectId: jobId,
      payload: { objectiveId, stage: 'quoted' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    await recordImportedQuote(scope, {
      jobId,
      sourceKey: jobId,
      standing,
      approvedByPartyId: business.parties.operator,
      agreedLabourSharePercent: 60,
      lines: [
        {
          description: 'Hang a gate',
          category: 'other',
          minutes: 60,
          labourPence: 32_000,
          materialsPence: 0,
        },
      ],
      depositPence: 0,
      by,
    });
    return jobId;
  });
}

/** What the old app was still owed, as the cutover writes it. */
async function openingBalance(partyId: string, jobId: string, pence: number) {
  await withBusiness(t.db, seeded.first, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.invoices).values({
      id,
      businessId: scope.businessId,
      jobId,
      customerPartyId: partyId,
      number: 900,
      lines: [
        { category: 'general_repairs', kind: 'labour', grossPence: pence, vatRate: 'zero', vatRateBps: 0 },
      ],
      paymentOption: 'deposit_then_balance',
      totalGrossPence: pence,
      vatPence: 0,
      dueOnAcceptancePence: 0,
      cisInScope: false,
      balanceDueOn: '2026-10-20',
      balancePresentedAt: NOW,
    });
    await appendEvent(scope, {
      type: 'invoice.issued',
      actor: systemActor('cutover'),
      subjectId: id,
      payload: {
        jobId,
        paymentOption: 'deposit_then_balance',
        totalGrossPence: pence,
        vatPence: 0,
        dueOnAcceptancePence: 0,
        cisInScope: false,
      },
      idempotencyKey: `cutover:invoices:${id}`,
      jobId,
    });
  });
}

describe('a quote that went out', () => {
  it('lists with its price, send time and channel, and a draft never sent is not listed', async () => {
    const partyId = await customerWithPhone();
    const sent = await quoted(partyId);
    await send(sent);
    await quoted(partyId, 'Paint the shed');

    const view = await customer(partyId);
    const version = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, sent.versionId),
    );
    expect(view.quotes).toMatchObject([
      {
        jobId: sent.jobId,
        title: 'Fix the tap and put up shelves',
        versionNo: 1,
        state: 'not_opened',
        fromOldApp: false,
        totalPence: version!.totalPence,
        sentAt: NOW.toISOString(),
        channel: 'whatsapp',
        handyman: 'Sam Sample',
        paid: null,
      },
    ]);
    expect(view.timeline.filter((line) => line.type === 'quote.link_created')).toEqual([
      expect.objectContaining({ jobId: sent.jobId, versionNo: 1, amountPence: version!.totalPence }),
    ]);
  });

  it('keeps the earlier version marked replaced once a new one goes', async () => {
    const partyId = await customerWithPhone();
    const quote = await quoted(partyId);
    await send(quote);
    const edited = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId: quote.versionId,
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [{ lineKey: 'line_2', minutes: 120 }] },
      },
      NOW,
    );
    await send({ ...quote, versionId: edited.versionId });

    const view = await customer(partyId);
    expect(view.quotes.map((row) => [row.versionNo, row.state])).toEqual([
      [2, 'not_opened'],
      [1, 'replaced'],
    ]);
    expect(
      view.timeline.filter((line) => line.type === 'quote.link_created').map((line) => line.versionNo),
    ).toEqual(expect.arrayContaining([1, 2]));
  });

  it('shows paid, with the invoice, each payment, what is left and the sum owed', async () => {
    const partyId = await customerWithPhone();
    const quote = await quoted(partyId);
    await send(quote);
    await payDeposit(quote.token);

    const view = await customer(partyId);
    const [row] = view.quotes;
    const [invoice] = view.invoices;
    const deposit = row!.paid!.amountPence;
    expect(row).toMatchObject({ state: 'paid', paid: { at: NOW.toISOString() } });
    expect(invoice).toMatchObject({
      number: row!.invoice!.number,
      openingBalance: false,
      status: 'open',
      payments: [{ amountPence: deposit, receivedAt: NOW.toISOString() }],
      paidPence: deposit,
      refundedPence: 0,
      pdfPath: null,
    });
    expect(invoice!.leftPence).toBe(invoice!.totalPence - deposit);
    expect(view.money).toEqual({ owedPence: invoice!.leftPence, paidPence: deposit });
    expect(view.jobs).toMatchObject([
      {
        address: expect.any(String),
        bookedDay: '2026-10-08',
        handyman: 'Sam Sample',
        propertyId: seeded.first.propertyId,
        acceptedPence: invoice!.totalPence,
      },
    ]);
    expect(view.timeline.filter((line) => line.type === 'payment.received')).toEqual([
      expect.objectContaining({ amountPence: deposit, invoiceNumber: invoice!.number }),
    ]);

    // After payment the job card still holds the accepted price and who has the job.
    const { desk } = await jobSheet(quote.jobId);
    expect(desk!.versions).toEqual([row]);
  });

  it('opens the invoice PDF for the desk and refuses a handyman', async () => {
    const partyId = await customerWithPhone();
    const quote = await quoted(partyId);
    await payDeposit(quote.token);
    for (const step of ['on_my_way', 'arrived'] as const)
      await reportProgress(
        t.db,
        seeded.first,
        { jobId: quote.jobId, byPartyId: quote.handyman, step },
        { providers, now: () => NOW },
      );
    await withBusiness(t.db, seeded.first, async (scope) => {
      await addCompletionPhoto(scope, quote.jobId);
      await addValidatedCompletion(scope, quote.jobId);
    });
    await completeJob(
      t.db,
      seeded.first,
      { jobId: quote.jobId, by: TEST },
      { provider: payments, pdf: { documents, publicBaseUrl: API }, deliver: async () => {}, at: NOW },
    );

    const [invoice] = (await customer(partyId)).invoices;
    expect(invoice!.pdfPath).toBe(DESK_INVOICE_PDF_PATH.replace(':invoiceId', invoice!.invoiceId));
    const pdf = await ask(invoice!.pdfPath!, 'operator');
    expect(pdf.status).toBe(200);
    expect((await pdf.text()).startsWith('%PDF')).toBe(true);
    expect((await ask(invoice!.pdfPath!, 'handyman')).status).toBe(403);
    expect((await ask(invoice!.pdfPath!, 'operator', {}, seeded.second)).status).toBe(404);
  });

  it('is previewed for the desk without starting the price lock or writing anything', async () => {
    const partyId = await customerWithPhone();
    const quote = await quoted(partyId);
    await send(quote);
    const written = () =>
      t.admin(
        `select (select count(*) from events) as events, (select count(*) from quote_price_locks) as locks,
                (select count(*) from queue.jobs) as queued, (select count(*) from bookings) as bookings`,
      );
    const before = await written();

    const view = await read('deskQuotePreview', quote.jobId);
    expect(view.jobTitle).toBe('Fix the tap and put up shelves');
    expect(await written()).toEqual(before);
    expect((await customer(partyId)).quotes).toMatchObject([{ openedAt: null, priceHeldUntil: null }]);
    expect(
      (await ask(API_ROUTES.deskQuotePreview.path.replace(':jobId', quote.jobId), 'handyman')).status,
    ).toBe(403);

    // The customer's own open does start it, so the preview above had something to avoid.
    await ask(QUOTE_PAGE_ROUTES.open.replace(':token', quote.token), null, { method: 'POST' });
    expect((await customer(partyId)).quotes).toMatchObject([
      { state: 'opened', openedAt: NOW.toISOString() },
    ]);
  });

  it('shows a tenant no price, and another business nothing', async () => {
    const partyId = await customerWithPhone();
    const tenant = await customerWithPhone('Tess Tenant', '+447700900941');
    const quote = await quoted(partyId);
    await send(quote);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ tenantPartyId: tenant })
        .where(eq(schema.jobs.id, quote.jobId));
      await appendEvent(scope, {
        type: 'job.tenant_days_recorded',
        actor: systemActor('test'),
        subjectId: quote.jobId,
        payload: {},
        idempotencyKey: `test:tenant:${quote.jobId}`,
        jobId: quote.jobId,
      });
    });

    const theirs = await customer(tenant);
    expect(theirs.jobs).toMatchObject([{ jobId: quote.jobId, acceptedPence: null }]);
    expect(theirs.quotes).toEqual([]);
    expect(theirs.invoices).toEqual([]);
    expect(theirs.timeline.filter((line) => line.amountPence !== undefined)).toEqual([]);

    for (const path of [
      API_ROUTES.deskCustomer.path.replace(':partyId', partyId),
      API_ROUTES.deskQuotePreview.path.replace(':jobId', quote.jobId),
    ])
      expect((await ask(path, 'operator', {}, seeded.second)).status).toBe(404);
  });
});

describe('what moved over from the old app', () => {
  it('is marked on the record and job card, and an unsent draft is not listed', async () => {
    const partyId = await customerWithPhone();
    const jobId = await movedOver(partyId);
    await movedOver(partyId, 'draft', 'Mend a fence');

    const view = await customer(partyId);
    expect(view.quotes).toMatchObject([
      { jobId, state: 'from_old_app', fromOldApp: true, totalPence: 32_000, sentAt: null },
    ]);
    expect((await jobSheet(jobId)).desk!.quote).toMatchObject({ fromOldApp: true });
  });

  it('stays off the Pipeline until the customer is heard from', async () => {
    const partyId = await customerWithPhone();
    const jobId = await movedOver(partyId);
    const onBoard = async () => {
      const view = await home();
      return {
        pipeline: view.pipeline.filter((card) => card.jobId === jobId).map((card) => card.place),
        flow: view.flow
          .filter((segment) => segment.jobs.some((job) => job.jobId === jobId))
          .map((s) => s.stage),
      };
    };
    expect(await onBoard()).toEqual({ pipeline: [], flow: [] });

    const got = await receiveMessage(
      t.db,
      seeded.first,
      {
        channel: 'whatsapp',
        from: `whatsapp:${PHONE}`,
        to: `whatsapp:${seeded.first.businessPhone}`,
        body: 'Is the gate still booked in?',
        providerMessageId: randomUUID(),
      },
      { now: () => NOW },
    );
    if (got.outcome !== 'recorded') throw new Error(got.outcome);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await scope.tx.update(schema.turns).set({ jobId }).where(eq(schema.turns.id, got.turnId));
      await appendEvent(scope, {
        type: 'turn.hold_done',
        actor: systemActor('test'),
        subjectId: got.turnId,
        payload: {},
        idempotencyKey: `test:job-of:${got.turnId}`,
        jobId,
      });
    });

    const after = await onBoard();
    expect(after.pipeline).toHaveLength(1);
    expect(after.flow).toEqual(['chatting']);
  });

  it('says an opening balance came from the old app and adds it to what is owed', async () => {
    const partyId = await customerWithPhone();
    const jobId = await movedOver(partyId);
    await openingBalance(partyId, jobId, 32_000);

    const view = await customer(partyId);
    expect(view.invoices).toMatchObject([{ number: 900, openingBalance: true, leftPence: 32_000 }]);
    expect(view.money).toEqual({ owedPence: 32_000, paidPence: 0 });
  });
});

describe('the stop-contact line', () => {
  it('shows while an opt-out stands and goes once it is lifted', async () => {
    const partyId = await customerWithPhone();
    const { consentId } = await withBusiness(t.db, seeded.first, async (scope) => {
      const identifier = (await scope.tx.select().from(schema.partyIdentifiers)).find(
        (row) => row.partyId === partyId,
      )!;
      return recordOptOut(scope, {
        partyId,
        identifierId: identifier.id,
        scope: 'all',
        by: systemActor('test'),
        recordedAt: NOW,
      });
    });
    expect((await customer(partyId)).stopContact).toEqual({ since: NOW.toISOString(), scopes: ['all'] });

    await withBusiness(t.db, seeded.first, (scope) =>
      liftOptOut(scope, { consentId, by: systemActor('test') }),
    );
    expect((await customer(partyId)).stopContact).toBeNull();
  });
});
