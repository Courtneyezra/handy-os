import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  QUOTE_PAGE_ROUTES,
  QuoteCheckoutStarted,
  QuotePageView,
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
} from '@handy-os/orchestration';
import { completionWords, deliveryUnknownDue, notifyHandyman, receiveMessage } from '@handy-os/comms';
import { and, eq } from 'drizzle-orm';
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
  expect(page.completion).toEqual({ status: 'passed', customerSigned: true });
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

it('holds an AI failure for Ben, sends no invoice, and resumes only after the exception is resolved', async () => {
  const f = await fixture();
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
  expect((await f.command('jobComplete', { nothingToReport: true, verdict: 'happy' })).status).toBe(200);
  const response = await f.publicPost('completion', { verdict: 'happy' });
  expect(response.status).toBe(200);
  const page = QuotePageView.parse(await response.json());
  expect(page.completion?.status).toBe('failed');
  expect(page.booking?.balancePayUrl).toBeNull();
  expect(page.booking?.invoiceUrl).toBeNull();
  const held = await t.admin<{ reason: string; assignee: string }>(
    'select reason, assignee from exceptions where job_id = $1 and resolved_at is null',
    [f.jobId],
  );
  expect(held).toContainEqual({ reason: 'completion_validation_failed', assignee: 'desk' });
  expect((await f.publicPost('completion', { verdict: 'happy' })).status).toBe(200);
  expect(
    await t.admin('select id from queue.jobs where dedupe_key = $1', [`invoice.present:${f.jobId}`]),
  ).toHaveLength(0);
  await withBusiness(t.db, f.business, async (scope) => {
    await resolveException(scope, { key: `test_issue:${f.jobId}`, resolution: 'cleared', by: TEST });
  });
  const resolved = await f.post(
    API_ROUTES.resolveException.path.replace(
      ':exceptionId',
      encodeURIComponent(`completion_validation:${f.jobId}`),
    ),
    { resolution: 'cleared', note: 'Invented issue resolved.' },
    'operator',
  );
  expect(resolved.status).toBe(200);
  expect(
    await t.admin("select id from queue.jobs where type = 'invoice.present' and payload->>'jobId' = $1", [
      f.jobId,
    ]),
  ).toHaveLength(1);
  const resumed = await f.publicPost('completion', { verdict: 'happy' });
  expect(resumed.status).toBe(200);
  expect(QuotePageView.parse(await resumed.json()).completion?.status).toBe('passed');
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
        .items.filter((item) => item.job?.jobId === f.jobId)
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
