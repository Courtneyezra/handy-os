import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { deskJobMoney } from './job-money.js';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { raiseException, raiseMessageUnsent, resolveException } from '@handy-os/desk';
import { addIdentifier, createStubAuthProvider, linkLogin, type AuthIdentity } from '@handy-os/identity';
import {
  completeJob as presentBalance,
  createFakePaymentProvider,
  createFakeDocumentStore,
} from '@handy-os/money';
import {
  prepareJobFile,
  confirmJobFile,
  memoryObjectStore,
  revalidateCustomerCompletion,
  completionBackstop,
  confirmCustomerCompletion,
  releaseLead,
  recordEarlyStartRequest,
} from '@handy-os/orchestration';
import { completionWords, deliveryUnknownDue, notifyHandyman, receiveMessage } from '@handy-os/comms';
import { and, eq } from 'drizzle-orm';
import {
  acceptContractorAgreement,
  setMoneySetting,
  jobStatementFor,
  liveAgreedPayOf,
  setContractorTaxProfile,
} from '@handy-os/money';
import { createApp } from './app';
import { seedFixtureHandyman, seedQuoteFixture } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const NOW = new Date('2026-10-06T10:00:00Z');
const API = 'https://api.example.invalid';
const SECRET = 'completion-test-secret';
const TEST = systemActor('test');
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);
let t: TestDatabase;
let businesses: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  businesses = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function fixture() {
  const business = businesses.first;
  const handyman = await seedFixtureHandyman(t.db, business, 'Completion Handyman', NOW);
  const quoted = await seedQuoteFixture(t.db, business, { handyman });
  const photos = memoryObjectStore();
  const fake = createFakePaymentProvider({ now: () => NOW });
  /** Each return address the provider was asked to send the customer back to, in order. */
  const returnUrls: Array<string | undefined> = [];
  const payments: typeof fake = {
    ...fake,
    requestPayment: (request) => {
      returnUrls.push(request.returnUrl);
      return fake.requestPayment(request);
    },
  };
  const documents = createFakeDocumentStore();
  const providers = createFakeProviders(quoted.jobId);
  const notices = { providers, now: () => NOW };
  const identities: Record<string, AuthIdentity> = {};
  identities.handyman = {
    provider: 'clerk',
    subject: `completion:${quoted.jobId}:handyman`,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
  };
  await withBusiness(t.db, business, (scope) =>
    linkLogin(scope, {
      partyId: handyman,
      provider: 'clerk',
      subject: identities.handyman!.subject,
      by: TEST,
    }),
  );
  identities.operator = {
    provider: 'clerk',
    subject: business.operatorLogin.subject,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
  };
  const app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider(identities),
      clerkWebhookSigningSecret: null,
      now: () => NOW,
    },
    photos,
    notices,
    payments,
    quotePage: {
      payments,
      documents,
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: API,
      webBaseUrl: 'https://app.example.invalid',
    },
  });
  const post = (path: string, body: unknown, as?: string) =>
    app.request(`${API}${path}`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: {
        'content-type': 'application/json',
        ...(as ? { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: business.businessId } : {}),
      },
    });
  const publicPost = (route: keyof typeof QUOTE_PAGE_ROUTES, body: unknown) =>
    post(QUOTE_PAGE_ROUTES[route].replace(':token', quoted.token), body);
  const command = (route: keyof typeof API_ROUTES, body: unknown) =>
    post(API_ROUTES[route].path.replace(':jobId', quoted.jobId), body, 'handyman');
  const webhook = async (reference: string) => {
    const delivery = payments.webhookFor(reference, SECRET, NOW);
    return app.request(`${API}/webhooks/payments/${business.businessId}`, {
      method: 'POST',
      body: delivery.rawBody,
      headers: { [PAYMENT_SIGNATURE_HEADER]: delivery.signature },
    });
  };
  const opened = await publicPost('checkout', {
    day: '2026-10-07',
    slot: 'am',
    paymentOption: 'deposit_then_balance',
  });
  expect(opened.status).toBe(200);
  const checkout = QuoteCheckoutStarted.parse(await opened.json());
  const reference = checkout.payUrl.split('/').at(-1)!;
  payments.settlePayment(reference, NOW);
  expect((await webhook(reference)).status).toBe(200);
  // The visit is inside the 14 days: the customer's yes is on record before he starts (the door ask holds him otherwise).
  await withBusiness(t.db, business, (scope) =>
    recordEarlyStartRequest(
      scope,
      { jobId: quoted.jobId, how: 'message', wording: 'Yes, start as booked.', by: systemActor('test') },
      NOW,
    ),
  );
  for (const step of ['on_my_way', 'arrived'])
    expect((await command('jobProgress', { step })).status).toBe(200);
  const taskRows = await withBusiness(t.db, business, (scope) =>
    scope.tx
      .select({ id: schema.tasks.id })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.businessId, business.businessId), eq(schema.tasks.jobId, quoted.jobId))),
  );
  for (const task of taskRows)
    for (const kind of ['before', 'after'] as const) {
      const input = {
        jobId: quoted.jobId,
        byPartyId: handyman,
        taskId: task.id,
        kind,
        contentType: 'image/png',
        byteLength: PNG.length,
        sha256: createHash('sha256').update(PNG).digest('hex'),
      };
      const upload = await prepareJobFile(t.db, business, input, photos);
      if (!('durability' in upload))
        expect(await photos.receive(upload.url.slice('/object-uploads/'.length), PNG, 'image/png')).toBe(
          true,
        );
      await confirmJobFile(t.db, business, { ...input, documentId: upload.documentId }, photos);
    }
  return {
    ...quoted,
    business,
    handyman,
    photos,
    payments,
    returnUrls,
    documents,
    notices,
    providers,
    command,
    post,
    get: (path: string, as: string, businessId = business.businessId) =>
      app.request(path, {
        headers: { authorization: `Bearer ${as}`, [BUSINESS_HEADER]: businessId },
      }),
    publicPost,
    /** The public quote page as the customer reads it. */
    pageOf: async () =>
      QuotePageView.parse(
        await (await app.request(`${API}${QUOTE_PAGE_ROUTES.view.replace(':token', quoted.token)}`)).json(),
      ),
    webhook,
  };
}

it('requires independent customer confirmation, sends the invoice without Ben and collects its balance once', async () => {
  const f = await fixture();
  expect((await f.publicPost('completion', { verdict: 'happy' })).status).toBe(422);
  expect((await f.command('jobComplete', { nothingToReport: true })).status).toBe(200);
  const rows = async () =>
    withBusiness(t.db, f.business, (scope) =>
      scope.tx
        .select()
        .from(schema.invoices)
        .where(
          and(eq(schema.invoices.businessId, f.business.businessId), eq(schema.invoices.jobId, f.jobId)),
        ),
    );
  expect((await rows())[0]?.balancePayUrl).toBeNull();
  expect(
    await t.admin("select id from events where job_id = $1 and type = 'job.completed'", [f.jobId]),
  ).toHaveLength(0);
  await expect(
    presentBalance(
      t.db,
      f.business,
      { jobId: f.jobId, by: TEST },
      { provider: f.payments, pdf: { documents: f.documents, publicBaseUrl: API }, deliver: async () => {} },
    ),
  ).rejects.toThrow('both completion sign-offs');
  const response = await f.publicPost('completion', { verdict: 'happy' });
  expect(response.status).toBe(200);
  const page = QuotePageView.parse(await response.json());
  expect(page.completion).toEqual({ status: 'passed', customerSigned: true, verdict: 'happy' });
  expect(page.booking?.invoiceUrl).toBeTruthy();
  expect(page.booking?.balancePayUrl).toBeTruthy();
  // Paid, she comes back to her own quote page, as from the deposit.
  expect(f.returnUrls.at(-1)).toBe(`https://app.example.invalid/quote/${f.token}?paid=1`);
  const sent = f.providers.email.sent.length;
  expect((await f.publicPost('completion', { verdict: 'happy' })).status).toBe(200);
  expect(f.providers.email.sent.length).toBe(sent);
  const balanceRef = page.booking!.balancePayUrl!.split('/').at(-1)!;
  f.payments.settlePayment(balanceRef, NOW);
  expect((await f.webhook(balanceRef)).status).toBe(200);
  expect((await f.webhook(balanceRef)).status).toBe(200);
  expect((await rows())[0]?.status).toBe('paid');
  expect(await t.admin('select id from payments where provider_reference = $1', [balanceRef])).toHaveLength(
    1,
  );
  expect(await t.admin('select id from payouts where job_id = $1', [f.jobId])).toHaveLength(0);
  expect(await t.admin('select id from exceptions where job_id = $1', [f.jobId])).toHaveLength(0);
  expect(
    await t.admin(
      "select type from events where job_id = $1 and type in ('job.handyman_signed_off', 'job.customer_signed_off', 'job.completion_validated')",
      [f.jobId],
    ),
  ).toHaveLength(3);
});

type Fixture = Awaited<ReturnType<typeof fixture>>;

const cardId = (f: Fixture) => `completion_validation:${f.jobId}`;

const openCompletionCards = (f: Fixture) =>
  t.admin(
    "select id from exceptions where job_id = $1 and resolved_at is null and reason = 'completion_validation_failed'",
    [f.jobId],
  );

const queuedRechecks = (f: Fixture) =>
  t.admin(
    "select id from queue.jobs where dedupe_key like 'invoice.present:completion_recheck:%' and payload->>'jobId' = $1",
    [f.jobId],
  );

const queuedInvoices = (f: Fixture) =>
  t.admin('select id from queue.jobs where dedupe_key = $1', [`invoice.present:${f.jobId}`]);

const invoicePdfs = (f: Fixture) =>
  t.admin("select id from documents where job_id = $1 and kind = 'invoice_pdf'", [f.jobId]);

const act = async (f: Fixture, body: unknown) => {
  const response = await f.post(
    API_ROUTES.deskCompletionAction.path.replace(':exceptionId', encodeURIComponent(cardId(f))),
    body,
    'operator',
  );
  return { status: response.status, body: (await response.json()) as unknown };
};

const closeByHand = (f: Fixture) =>
  f.post(
    API_ROUTES.resolveException.path.replace(':exceptionId', encodeURIComponent(cardId(f))),
    { resolution: 'cleared', note: 'Spoke to the customer, all agreed.' },
    'operator',
  );

const deskCardOf = async (f: Fixture) => {
  const response = await f.get(API_ROUTES.deskExceptions.path, 'operator');
  const view = API_ROUTES.deskExceptions.response.parse(await response.json());
  const item = view.items.find((one) => one.id === cardId(f));
  return item?.kind === 'held' ? item : undefined;
};

const sheetFor = async (f: Fixture) => {
  const response = await f.get(API_ROUTES.jobSheet.path.replace(':jobId', f.jobId), 'handyman');
  return API_ROUTES.jobSheet.response.parse(await response.json());
};

const holdWithAnotherCard = (f: Fixture) =>
  withBusiness(t.db, f.business, (scope) =>
    raiseException(scope, {
      kind: 'held',
      reason: 'test_issue',
      key: `test_issue:${f.jobId}`,
      context: {},
      jobId: f.jobId,
      by: TEST,
    }),
  );

const unhappy = { verdict: 'not_happy', reason: 'One shelf is not level.' } as const;

// Plan change 5: the card has no close, and the check runs again when the last other card clears.
it('holds a happy sign-off behind another card, refuses a close, and passes by itself once that card is settled', async () => {
  const f = await fixture();
  await holdWithAnotherCard(f);
  expect((await f.command('jobComplete', { nothingToReport: true, verdict: 'happy' })).status).toBe(200);
  // His own verdict is not the customer's answer, so the public page does not carry it.
  expect((await f.pageOf()).completion).toMatchObject({ customerSigned: false, verdict: null });
  const response = await f.publicPost('completion', { verdict: 'happy' });
  expect(response.status).toBe(200);
  const page = QuotePageView.parse(await response.json());
  expect(page.completion).toMatchObject({ status: 'failed', customerSigned: true, verdict: 'happy' });
  expect(page.booking?.balancePayUrl).toBeNull();
  expect(page.booking?.invoiceUrl).toBeNull();
  expect((await deskCardOf(f))?.completion?.otherCard).toEqual({
    id: `test_issue:${f.jobId}`,
    kind: 'held',
    reason: 'test_issue',
  });
  expect((await closeByHand(f)).status).toBe(400);
  expect(await openCompletionCards(f)).toHaveLength(1);
  expect(await queuedRechecks(f)).toHaveLength(0);
  await withBusiness(t.db, f.business, (scope) =>
    resolveException(scope, { key: `test_issue:${f.jobId}`, resolution: 'cleared', by: TEST }),
  );
  expect(await queuedRechecks(f)).toHaveLength(1);
  await revalidateCustomerCompletion(t.db, f.business, f.jobId, f.photos);
  expect(await openCompletionCards(f)).toHaveLength(0);
  expect(await queuedInvoices(f)).toHaveLength(1);
});

// Plan change 5, and the bug that a cleared card came straight back: Ben asks the handyman, the card
// stays gone until the customer answers again, and an unhappy answer sends no invoice.
it('asks the handyman to put an unhappy job right, and raises the card again only on a new answer', async () => {
  const f = await fixture();
  await f.command('jobComplete', { nothingToReport: true });
  expect((await f.publicPost('completion', unhappy)).status).toBe(200);
  expect((await f.pageOf()).completion).toMatchObject({ customerSigned: true, verdict: 'not_happy' });
  const card = await deskCardOf(f);
  expect(card?.completion).toMatchObject({
    doneBy: { name: 'Completion Handyman' },
    handyman: { partyId: f.handyman, name: 'Completion Handyman' },
  });
  expect(card?.completion?.otherCard).toBeUndefined();
  expect((await sheetFor(f)).putRight).toBeUndefined();
  expect((await closeByHand(f)).status).toBe(400);

  expect(await act(f, { action: 'ask_handyman' })).toEqual({ status: 200, body: { outcome: 'asked' } });
  expect(
    await t.admin('select id from exceptions where job_id = $1 and resolved_at is null', [f.jobId]),
  ).toEqual([]);
  expect((await sheetFor(f)).putRight).toEqual({ words: unhappy.reason });
  expect(
    await t.admin(
      "select payload->>'contractorPartyId' as to, payload->>'about' as about from queue.jobs where type = 'handyman.notify' and payload->>'kind' = 'complaint' and payload->>'jobId' = $1",
      [f.jobId],
    ),
  ).toEqual([{ to: f.handyman, about: 'completion' }]);

  await revalidateCustomerCompletion(t.db, f.business, f.jobId, f.photos);
  expect(await completionBackstop(t.db, f.business, f.jobId, f.photos)).toBe('skipped');
  expect(await completionBackstop(t.db, f.business, f.jobId, null)).toBe('skipped');
  expect(await openCompletionCards(f)).toHaveLength(0);
  expect(await queuedInvoices(f)).toHaveLength(0);
  expect(await invoicePdfs(f)).toHaveLength(0);

  expect((await f.publicPost('completion', unhappy)).status).toBe(200);
  expect(await openCompletionCards(f)).toHaveLength(1);
  expect(await invoicePdfs(f)).toHaveLength(0);
});

// Plan change 5: the handyman is told the fix is free and sent to the job, where the words are.
it('tells the handyman that putting it right is free and links the job, not its messages', async () => {
  const f = await fixture();
  const phone = '+447700900616';
  await withBusiness(t.db, f.business, (scope) =>
    addIdentifier(scope, {
      partyId: f.handyman,
      address: { kind: 'phone_e164', value: phone },
      source: 'staff',
      by: TEST,
    }),
  );
  await receiveMessage(
    t.db,
    f.business,
    {
      channel: 'whatsapp',
      from: `whatsapp:${phone}`,
      to: `whatsapp:${f.business.businessPhone}`,
      body: 'Ready for job updates.',
      providerMessageId: `SMputright-${f.jobId}`,
    },
    { now: () => NOW },
  );
  await notifyHandyman(
    t.db,
    f.business,
    {
      jobId: f.jobId,
      contractorPartyId: f.handyman,
      kind: 'complaint',
      about: 'completion',
      idempotencyKey: `handyman.complaint:${f.jobId}`,
    },
    f.notices,
  );
  const [message] = f.providers.messaging.sent.filter((one) => one.to === phone);
  expect(message?.body).toContain('Putting it right is free to them.');
  expect(message?.body).toContain(`/jobs/${f.jobId}`);
  expect(message?.body).not.toContain(`/jobs/${f.jobId}/messages`);
});

// The bug: the check counted its own card, so confirming corrected work still failed.
it('sends one invoice when the customer confirms corrected work with the card still open', async () => {
  const f = await fixture();
  await f.command('jobComplete', { nothingToReport: true });
  await f.publicPost('completion', unhappy);
  expect(await openCompletionCards(f)).toHaveLength(1);
  for (let press = 0; press < 2; press += 1) {
    const response = await f.publicPost('completion', { verdict: 'happy' });
    expect(response.status).toBe(200);
    const page = QuotePageView.parse(await response.json());
    expect(page.completion?.status).toBe('passed');
    expect(page.booking?.balancePayUrl).toBeTruthy();
  }
  expect(await openCompletionCards(f)).toHaveLength(0);
  expect(await invoicePdfs(f)).toHaveLength(1);
});

// Plan change 5: a refund returns money paid; the invoice is unchanged and still waits.
it('refunds from an unhappy card without changing what is still to pay or sending the invoice', async () => {
  const f = await fixture();
  await f.command('jobComplete', { nothingToReport: true });
  const before = QuotePageView.parse(await (await f.publicPost('completion', unhappy)).json()).booking!;
  const refundable = (await deskCardOf(f))!.completion!.refundablePence;
  expect(refundable).toBe(before.paidPence);
  expect((await deskCardOf(f))!.completion!.invoiceDuePence).toBe(before.balancePence);

  expect((await act(f, { action: 'refund', amountPence: refundable + 1, reason: 'quality' })).status).toBe(
    400,
  );
  expect(await t.admin("select id from exceptions where job_id = $1 and kind = 'refund'", [f.jobId])).toEqual(
    [],
  );

  expect(await act(f, { action: 'refund', amountPence: 1000, reason: 'quality' })).toEqual({
    status: 200,
    body: { outcome: 'refunded' },
  });
  const after = await deskCardOf(f);
  expect(after?.completion).toMatchObject({
    invoiceDuePence: before.balancePence,
    refundablePence: refundable - 1000,
  });
  await revalidateCustomerCompletion(t.db, f.business, f.jobId, f.photos);
  expect(await openCompletionCards(f)).toHaveLength(1);
  expect(await invoicePdfs(f)).toHaveLength(0);
});

// Plan change 5: with nobody on the job, Ben gives it to a handyman, who is then told.
it('gives an unhappy job nobody holds to the handyman Ben picks', async () => {
  const f = await fixture();
  await f.command('jobComplete', { nothingToReport: true });
  await f.publicPost('completion', unhappy);
  await withBusiness(t.db, f.business, (scope) => releaseLead(scope, f.jobId, TEST, NOW, 'reassigned'));
  const card = await deskCardOf(f);
  expect(card?.completion?.handyman).toBeNull();
  expect(card?.handymen?.map((person) => person.partyId)).toContain(f.handyman);
  expect((await act(f, { action: 'ask_handyman' })).status).toBe(400);
  expect((await act(f, { action: 'ask_handyman', contractorPartyId: f.handyman })).status).toBe(200);
  expect((await sheetFor(f)).lead?.partyId).toBe(f.handyman);
  expect((await sheetFor(f)).putRight).toEqual({ words: unhappy.reason });
  expect(await openCompletionCards(f)).toHaveLength(0);
});

// Plan change 5: "Check it again" answers on the card, and a photo arriving runs the check by itself.
it('checks an unproven finish again on request and when a missing photo arrives', async () => {
  const f = await fixture();
  expect((await f.command('jobComplete', { nothingToReport: true })).status).toBe(200);
  const pictures = await withBusiness(t.db, f.business, (scope) =>
    scope.tx
      .select()
      .from(schema.documents)
      .where(
        and(eq(schema.documents.businessId, f.business.businessId), eq(schema.documents.jobId, f.jobId)),
      ),
  );
  const after = pictures.find((picture) => picture.kind === 'after')!;
  await f.photos.put(after.storageKey, new Uint8Array([1]), 'image/png');
  await f.publicPost('completion', { verdict: 'happy' });
  expect(await completionBackstop(t.db, f.business, f.jobId, f.photos)).toBe('raised');

  const checked = await act(f, { action: 'check' });
  expect(checked).toEqual({
    status: 200,
    body: { outcome: 'checked', failures: [`photo_after:${after.taskId}`] },
  });
  expect(await openCompletionCards(f)).toHaveLength(1);
  expect(await queuedRechecks(f)).toHaveLength(0);

  await f.photos.put(after.storageKey, PNG, 'image/png');
  await confirmJobFile(
    t.db,
    f.business,
    { jobId: f.jobId, byPartyId: f.handyman, documentId: after.id },
    f.photos,
  );
  expect(await queuedRechecks(f)).toHaveLength(1);
  await revalidateCustomerCompletion(t.db, f.business, f.jobId, f.photos);
  expect(await openCompletionCards(f)).toHaveLength(0);
  expect(await queuedInvoices(f)).toHaveLength(1);
});

it('routes a customer rejection to Ben and keeps personal words off the audit event', async () => {
  const f = await fixture();
  await f.command('jobComplete', { nothingToReport: true });
  expect((await f.publicPost('completion', { verdict: 'not_happy' })).status).toBe(422);
  const response = await f.publicPost('completion', {
    verdict: 'not_happy',
    reason: 'The invented shelf is loose.',
  });
  expect(response.status).toBe(200);
  expect(QuotePageView.parse(await response.json()).completion?.status).toBe('failed');
  const [audit] = await t.admin<{ payload: unknown }>(
    "select payload from events where job_id = $1 and type = 'job.customer_signed_off'",
    [f.jobId],
  );
  expect(audit?.payload).toEqual({ jobId: f.jobId, verdict: 'not_happy' });
});

it('fails the thin check when photo bytes no longer match the filed evidence', async () => {
  const f = await fixture();
  expect((await f.command('jobComplete', { nothingToReport: true })).status).toBe(200);
  const pictures = await withBusiness(t.db, f.business, (scope) =>
    scope.tx
      .select()
      .from(schema.documents)
      .where(
        and(eq(schema.documents.businessId, f.business.businessId), eq(schema.documents.jobId, f.jobId)),
      ),
  );
  for (const picture of pictures)
    if (picture.kind === 'after') await f.photos.put(picture.storageKey, new Uint8Array([1]), 'image/png');
  const response = await f.publicPost('completion', { verdict: 'happy' });
  expect(response.status).toBe(200);
  expect(QuotePageView.parse(await response.json()).completion?.status).toBe('failed');
  expect(
    await t.admin("select id from documents where job_id = $1 and kind = 'invoice_pdf'", [f.jobId]),
  ).toHaveLength(0);
  const [audit] = await t.admin<{ payload: { failures: string[] } }>(
    "select payload from events where job_id = $1 and type = 'job.completion_validated'",
    [f.jobId],
  );
  expect(audit?.payload.failures.some((failure) => failure.startsWith('photo_after:'))).toBe(true);
});

it.each(['done', 'closed'] as const)(
  'confirms an older %s job without duplicating its done event or reopening it',
  async (stage) => {
    const f = await fixture();
    await f.command('jobComplete', { nothingToReport: true });
    await withBusiness(t.db, f.business, async (scope) => {
      await scope.tx
        .update(schema.jobs)
        .set({ stage, ...(stage === 'closed' ? { closedAt: new Date() } : {}) })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, f.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: TEST,
        subjectId: f.jobId,
        payload: { from: 'verifying', to: 'done' },
        idempotencyKey: `job.stage_changed:${f.jobId}:done`,
        jobId: f.jobId,
      });
      if (stage === 'closed')
        await appendEvent(scope, {
          type: 'job.stage_changed',
          actor: TEST,
          subjectId: f.jobId,
          payload: { from: 'done', to: 'closed' },
          idempotencyKey: `job.stage_changed:${f.jobId}:closed`,
          jobId: f.jobId,
        });
    });
    const response = await f.publicPost('completion', { verdict: 'happy' });
    expect(response.status).toBe(200);
    expect(QuotePageView.parse(await response.json()).completion?.status).toBe('passed');
    expect(await t.admin('select stage from jobs where id = $1', [f.jobId])).toEqual([{ stage }]);
    expect(
      await t.admin(
        "select id from events where job_id = $1 and type = 'job.stage_changed' and payload->>'to' = 'done'",
        [f.jobId],
      ),
    ).toHaveLength(1);
  },
);

it('rechecks the current rejection without signing again and shows Ben current failures and reason', async () => {
  const f = await fixture();
  await f.command('jobComplete', { nothingToReport: true });
  await withBusiness(t.db, f.business, (scope) =>
    raiseException(scope, {
      kind: 'held',
      reason: 'test_issue',
      key: `test_issue:${f.jobId}`,
      context: {},
      jobId: f.jobId,
      by: TEST,
    }),
  );
  await f.publicPost('completion', { verdict: 'happy' });
  const reason = 'The invented shelf is loose.';
  await f.publicPost('completion', { verdict: 'not_happy', reason });
  const signatures = () =>
    t.admin(
      'select customer_signed_at, customer_signed_by, verdict, reason from job_completions where job_id=$1',
      [f.jobId],
    );
  const before = await signatures();
  await revalidateCustomerCompletion(t.db, f.business, f.jobId, f.photos);
  expect(await signatures()).toEqual(before);
  const path = API_ROUTES.deskExceptions.path;
  const response = await f.get(path, 'operator');
  expect(response.status).toBe(200);
  const view = API_ROUTES.deskExceptions.response.parse(await response.json());
  expect(view.items.find((item) => item.id === `completion_validation:${f.jobId}`)).toMatchObject({
    completionReason: reason,
    completionFailures: expect.arrayContaining(['customer_not_happy']),
  });
  expect((await f.get(path, 'handyman')).status).toBe(403);
  const otherBusiness = await f.get(path, 'operator', businesses.second.businessId);
  expect(otherBusiness.status).toBe(200);
  const otherView = API_ROUTES.deskExceptions.response.parse(await otherBusiness.json());
  expect(otherView.items.some((item) => item.id === `completion_validation:${f.jobId}`)).toBe(false);
});

it('cannot replay a stale happy signature after a rejection between worker transactions', async () => {
  const f = await fixture();
  await f.command('jobComplete', { nothingToReport: true });
  await withBusiness(t.db, f.business, (scope) =>
    raiseException(scope, {
      kind: 'held',
      reason: 'test_issue',
      key: `test_issue:${f.jobId}`,
      context: {},
      jobId: f.jobId,
      by: TEST,
    }),
  );
  await f.publicPost('completion', { verdict: 'happy' });
  let transactions = 0;
  const db = new Proxy(t.db, {
    get(target, property, receiver) {
      if (property !== 'transaction') return Reflect.get(target, property, receiver);
      return async (...args: Parameters<typeof t.db.transaction>) => {
        const result = await target.transaction(...args);
        if (++transactions === 1)
          await f.publicPost('completion', {
            verdict: 'not_happy',
            reason: 'The invented shelf is loose.',
          });
        return result;
      };
    },
  });
  await revalidateCustomerCompletion(db, f.business, f.jobId, f.photos);
  expect(await t.admin('select verdict, reason from job_completions where job_id=$1', [f.jobId])).toEqual([
    { verdict: 'not_happy', reason: 'The invented shelf is loose.' },
  ]);
  expect(
    await t.admin("select id from events where job_id=$1 and type='job.customer_signed_off'", [f.jobId]),
  ).toHaveLength(2);
});

it('keeps a business pricing pullback notice from holding customer completion', async () => {
  const f = await fixture();
  await f.command('jobComplete', { nothingToReport: true });
  await withBusiness(t.db, f.business, (scope) =>
    raiseException(scope, {
      kind: 'held',
      reason: 'commercial_acceptance_pullback',
      key: `pricing_notice:${f.jobId}`,
      jobId: f.jobId,
      by: TEST,
      context: {
        commercialPullback: {
          factor: 'demand',
          scaleBps: 5000,
          treatmentViewed: 100,
          treatmentPaid: 36,
          controlViewed: 20,
          controlPaid: 8,
        },
      },
    }),
  );
  const response = await f.publicPost('completion', { verdict: 'happy' });
  expect(response.status).toBe(200);
  expect(QuotePageView.parse(await response.json()).completion?.status).toBe('passed');
});

// The bug: a notice to the handyman that did not reach him failed the customer's sign-off of done work.
it.each([
  ['was refused', 'handyman_notice_no_address'],
  ['failed', 'handyman_notice_not_on_whatsapp'],
  ['has no known outcome', 'communication_delivery_unknown'],
] as const)(
  'passes a completion and asks for the balance when the notice to the handyman %s, and keeps its card for Ben',
  async (outcome, reason) => {
    const f = await fixture();
    // Refused: he has no number to send it to.
    if (outcome !== 'was refused') {
      const phone = outcome === 'failed' ? '+447700900614' : '+447700900615';
      await withBusiness(t.db, f.business, (scope) =>
        addIdentifier(scope, {
          partyId: f.handyman,
          address: { kind: 'phone_e164', value: phone },
          source: 'staff',
          by: TEST,
        }),
      );
      await receiveMessage(
        t.db,
        f.business,
        {
          channel: 'whatsapp',
          from: `whatsapp:${phone}`,
          to: `whatsapp:${f.business.businessPhone}`,
          body: 'Ready for job updates.',
          providerMessageId: `SMcompletion-${f.jobId}`,
        },
        { now: () => NOW },
      );
      if (outcome === 'failed') f.providers.messaging.failNext('whatsapp', phone, 63005);
      else
        f.providers.messaging.sendWhatsApp = async () => {
          throw new Error('the provider did not answer');
        };
    }
    const result = await notifyHandyman(
      t.db,
      f.business,
      {
        jobId: f.jobId,
        contractorPartyId: f.handyman,
        kind: 'booked',
        idempotencyKey: `handyman.booked:${f.jobId}`,
      },
      f.notices,
    );
    if (result.outcome === 'unknown')
      await withBusiness(t.db, f.business, (scope) =>
        deliveryUnknownDue(scope, result.turnId, systemActor('outbound_gate'), NOW),
      );
    const bensCards = async () => {
      const response = await f.get(API_ROUTES.deskExceptions.path, 'operator');
      return API_ROUTES.deskExceptions.response
        .parse(await response.json())
        .items.filter(
          // A number not on WhatsApp has the handyman's own card, which holds no job (the owner's
          // approved change to Ben's cards).
          (item) =>
            item.job?.jobId === f.jobId ||
            (item.kind === 'message_unsent' && item.handymanPartyId === f.handyman),
        )
        .map((item) => 'reason' in item && item.reason);
    };
    expect(await bensCards()).toEqual([reason]);
    await f.command('jobComplete', { nothingToReport: true });
    const response = await f.publicPost('completion', { verdict: 'happy' });
    expect(response.status).toBe(200);
    const page = QuotePageView.parse(await response.json());
    expect(page.completion?.status).toBe('passed');
    expect(page.booking?.balancePayUrl).toBeTruthy();
    expect(await bensCards()).toEqual([reason]);
  },
);

it('holds a completion while a message to the customer is unsent', async () => {
  const f = await fixture();
  await withBusiness(t.db, f.business, (scope) =>
    raiseMessageUnsent(scope, {
      jobId: f.jobId,
      key: `customer_message:${f.jobId}`,
      refusal: 'delivery_failed',
      by: systemActor('outbound_gate'),
    }),
  );
  await f.command('jobComplete', { nothingToReport: true });
  const response = await f.publicPost('completion', { verdict: 'happy' });
  expect(response.status).toBe(200);
  expect(QuotePageView.parse(await response.json()).completion?.status).toBe('failed');
});

it('returns a completion that fails only on his evidence to the handyman first, and cards Ben only at the backstop', async () => {
  const f = await fixture();
  expect((await f.command('jobComplete', { nothingToReport: true })).status).toBe(200);
  const [{ customer } = { customer: '' }] = await t.admin<{ customer: string }>(
    'select customer_party_id as customer from jobs where id = $1',
    [f.jobId],
  );
  // The evidence store no longer has his photos: every failure is his to put right.
  const empty = memoryObjectStore();
  const checkedAt = Date.now();
  expect(
    await confirmCustomerCompletion(
      t.db,
      f.business,
      { jobId: f.jobId, byPartyId: customer, verdict: 'happy' },
      empty,
    ),
  ).toEqual({ status: 'failed' });
  const open = () =>
    t.admin<{ reason: string }>('select reason from exceptions where job_id = $1 and resolved_at is null', [
      f.jobId,
    ]);
  expect(await open()).toEqual([]);
  const queued = await t.admin<{ type: string; kind: string | null; reason: string | null; run_at: Date }>(
    "select type, payload->>'kind' as kind, payload->>'reason' as reason, run_at from queue.jobs where payload->>'jobId' = $1 and (type = 'handyman.backstop' or (type = 'handyman.notify' and payload->>'kind' = 'completion_returned')) order by type",
    [f.jobId],
  );
  expect(queued.map(({ type, kind, reason }) => ({ type, kind, reason }))).toEqual([
    { type: 'handyman.backstop', kind: null, reason: 'completion_validation_failed' },
    { type: 'handyman.notify', kind: 'completion_returned', reason: null },
  ]);
  // Two working hours on the offer clock (08:00 to 20:00 UK) from the check, which runs on the
  // real clock: never sooner than two hours.
  expect(new Date(queued[0]!.run_at).getTime() - checkedAt).toBeGreaterThanOrEqual(120 * 60_000);
  // His notice lists what is missing, read from the completion and its tasks.
  const [completion] = await t.admin<{ failures: string[] }>(
    'select validation_failures as failures from job_completions where job_id = $1',
    [f.jobId],
  );
  const titles = await t.admin<{ id: string; title: string }>(
    'select id, title from tasks where job_id = $1',
    [f.jobId],
  );
  const words = completionWords(completion!.failures, new Map(titles.map((task) => [task.id, task.title])));
  expect(words).toMatch(/^a before photo for .+, an after photo for /);
  expect(words).not.toMatch(/£/);
  // Still failing at the backstop: Ben has the card.
  expect(
    await completionBackstop(t.db, f.business, f.jobId, empty, new Date(NOW.getTime() + 120 * 60_000)),
  ).toBe('raised');
  expect(await open()).toEqual([{ reason: 'completion_validation_failed' }]);
});

it('completes the job at the backstop when his evidence is there by then, with no card', async () => {
  const f = await fixture();
  expect((await f.command('jobComplete', { nothingToReport: true })).status).toBe(200);
  const [{ customer } = { customer: '' }] = await t.admin<{ customer: string }>(
    'select customer_party_id as customer from jobs where id = $1',
    [f.jobId],
  );
  await confirmCustomerCompletion(
    t.db,
    f.business,
    { jobId: f.jobId, byPartyId: customer, verdict: 'happy' },
    memoryObjectStore(),
  );
  expect(
    await completionBackstop(t.db, f.business, f.jobId, f.photos, new Date(NOW.getTime() + 120 * 60_000)),
  ).toBe('passed');
  expect(
    await t.admin('select id from exceptions where job_id = $1 and resolved_at is null', [f.jobId]),
  ).toEqual([]);
  expect(
    await t.admin("select id from queue.jobs where type = 'invoice.present' and payload->>'jobId' = $1", [
      f.jobId,
    ]),
  ).toHaveLength(1);
});

// Intent: HAO-1274, a job he put right after the customer disputed it pays the agreed amount, recorded once
// when the job reached him, through sign-off, the recorded payout and the statement he is sent.
it('pays the agreed labour on the statement of a job the customer disputed and the handyman put right', async () => {
  const f = await fixture();
  const agreed = await withBusiness(t.db, f.business, (scope) => liveAgreedPayOf(scope, f.jobId));
  // £88 of labour at the quote's approved share, the figure on the job's Work and Day before any dispute.
  expect(agreed).toMatchObject({ contractorPartyId: f.handyman, labourPence: 8_800, totalPence: 8_800 });
  await f.command('jobComplete', { nothingToReport: true });
  expect((await f.publicPost('completion', unhappy)).status).toBe(200);
  // The dispute moves nothing: no payout, and the same row.
  expect(await t.admin('select id from payouts where job_id = $1', [f.jobId])).toEqual([]);
  expect(await withBusiness(t.db, f.business, (scope) => liveAgreedPayOf(scope, f.jobId))).toEqual(agreed);
  expect(await act(f, { action: 'ask_handyman' })).toEqual({ status: 200, body: { outcome: 'asked' } });
  // The request reached the handyman who holds the job, about the completion.
  expect(
    await t.admin(
      "select payload->>'contractorPartyId' as to, payload->>'about' as about from queue.jobs where type = 'handyman.notify' and payload->>'kind' = 'complaint' and payload->>'jobId' = $1",
      [f.jobId],
    ),
  ).toEqual([{ to: f.handyman, about: 'completion' }]);
  // His own job sheet carries the customer's words for him to put right.
  expect((await sheetFor(f)).putRight).toEqual({ words: unhappy.reason });
  // His papers, as Ben holds them before any payout: a verified tax standing and the signed agreement.
  await withBusiness(t.db, f.business, async (scope) => {
    await setContractorTaxProfile(scope, {
      partyId: f.handyman,
      legalName: 'Completion Handyman',
      address: { line1: '3 Test Street', town: 'Nottingham', postcode: 'NG5 2BB' },
      cisStatus: 'registered_net',
      utr: '1234567890',
      cisVerificationReference: 'V0000000001',
      cisVerifiedAt: NOW,
      by: TEST,
    });
    await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', TEST);
    await acceptContractorAgreement(scope, {
      partyId: f.handyman,
      acceptedAt: NOW,
      by: partyActor(f.handyman),
    });
  });
  // While the completion is rejected no payout is signed off, even with his papers in order; the balance is still unpaid at this point.
  const refused = await f.post(API_ROUTES.signOffJob.path.replace(':jobId', f.jobId), {}, 'operator');
  expect(refused.status).toBe(422);
  expect(await withBusiness(t.db, f.business, (scope) => deskJobMoney(scope, f.jobId))).toMatchObject({
    blockers: expect.arrayContaining(['completion_not_validated']),
  });
  expect(await t.admin('select id from payouts where job_id = $1', [f.jobId])).toEqual([]);
  expect((await f.publicPost('completion', { verdict: 'happy' })).status).toBe(200);
  // With the completion confirmed it no longer blocks; the unpaid balance still does, and sign-off is refused again.
  const money = await withBusiness(t.db, f.business, (scope) => deskJobMoney(scope, f.jobId));
  expect(money.blockers).toContain('balance_unpaid');
  expect(money.blockers).not.toContain('completion_not_validated');
  expect((await f.post(API_ROUTES.signOffJob.path.replace(':jobId', f.jobId), {}, 'operator')).status).toBe(
    422,
  );
  expect(await t.admin('select id from payouts where job_id = $1', [f.jobId])).toEqual([]);
  const page = QuotePageView.parse(await (await f.publicPost('completion', { verdict: 'happy' })).json());
  const balanceRef = page.booking!.balancePayUrl!.split('/').at(-1)!;
  f.payments.settlePayment(balanceRef, NOW);
  expect((await f.webhook(balanceRef)).status).toBe(200);

  const signed = await f.post(API_ROUTES.signOffJob.path.replace(':jobId', f.jobId), {}, 'operator');
  expect(signed.status).toBe(200);
  const [payout] = await t.admin<{ id: string; labour: number; contractor: string }>(
    'select id, labour_pence as labour, contractor_party_id as contractor from payouts where job_id = $1',
    [f.jobId],
  );
  expect(payout).toMatchObject({ contractor: f.handyman, labour: 8_800 });
  const statement = await withBusiness(t.db, f.business, (scope) => jobStatementFor(scope, payout!.id));
  expect(statement.labourPence).toBe(8_800);
  // Ben's recorded bank transfer of exactly what was approved does not move the agreement or the statement.
  const [owed] = await t.admin<{ net: number }>('select net_pence as net from payouts where id = $1', [
    payout!.id,
  ]);
  // £88 less the scheme's 20% (£17.60) is what he is owed.
  expect(owed!.net).toBe(7_040);
  const transfer = await f.post(
    API_ROUTES.recordManualPayout.path.replace(':jobId', f.jobId),
    { reference: 'TEST-TRANSFER-1', paidOn: '2026-10-06', amountPence: owed!.net, verified: true },
    'operator',
  );
  expect(transfer.status).toBe(200);
  expect(await t.admin('select status from payouts where id = $1', [payout!.id])).toEqual([
    { status: 'paid' },
  ]);
  expect(
    (await withBusiness(t.db, f.business, (scope) => jobStatementFor(scope, payout!.id))).labourPence,
  ).toBe(8_800);
  // Still the one row, the amount he agreed to.
  expect(await withBusiness(t.db, f.business, (scope) => liveAgreedPayOf(scope, f.jobId))).toEqual(agreed);
});
