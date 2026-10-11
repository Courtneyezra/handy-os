/** One fresh enquiry, no seeded job/property/quote and no money-service shortcuts. */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp, PAYMENT_SIGNATURE_HEADER } from '@handy-os/api';
import { createFakeProviders, signTwilio } from '@handy-os/comms/testing';
import {
  API_ROUTES,
  QUOTE_PAGE_ROUTES,
  BUSINESS_HEADER,
  QuotePageView,
  QuoteCheckoutStarted,
  JobPayView,
  DeskJobMoneyView,
  partyActor,
  systemActor,
} from '@handy-os/contracts';
import { withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusiness,
} from '@handy-os/db/testing';
import { loadV1Journeys, JOURNEY_MEDIA_DIR } from '@handy-os/evals';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import {
  acceptContractorAgreement,
  setContractorTaxProfile,
  setMoneySetting,
  createFakePaymentProvider,
  createFakeDocumentStore,
  jobsRecordedOnProperty,
} from '@handy-os/money';
import { memoryObjectStore } from '@handy-os/orchestration';
import { createV1Door } from '@handy-os/worker/testing';

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  t = await createTestDatabase();
  business = (await seedTestBusinesses(t.db)).first;
});
afterAll(() => t.close());

it('takes a fresh enquiry through worker intake and production routes to a paid handyman and property record', async () => {
  const now = new Date();
  const journey = loadV1Journeys().journeys.find((j) => j.id === 'fresh-enquiry-job-pack')!;
  const webhookProviders = createFakeProviders(randomUUID());
  const origin = 'https://api.example.invalid';
  const inboundApp = createApp({
    auth: { db: t.db, provider: createStubAuthProvider({}), clerkWebhookSigningSecret: null, now: () => now },
    channels: {
      publicBaseUrl: origin,
      secretsFor: () => ({ twilioAuthToken: 'fixture-token' }),
      providersFor: () => webhookProviders,
      now: () => now,
    },
  });
  const door = createV1Door(t.db, business, t.admin, {
    receive: async (_db, context, input) => {
      const path = `/webhooks/twilio/${context.businessId}/messages`;
      const body = new URLSearchParams({
        From: input.from,
        To: input.to,
        Body: input.body,
        MessageSid: input.providerMessageId,
        NumMedia: '0',
      }).toString();
      const request = {
        method: 'POST',
        body,
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-twilio-signature': signTwilio('fixture-token', `${origin}${path}`, body),
        },
      };
      const res = await inboundApp.request(`${origin}${path}`, request);
      expect(res.status).toBe(200);
      // Provider retries enter the same route; only one inbound turn/outbox record survives.
      expect((await inboundApp.request(`${origin}${path}`, request)).status).toBe(200);
      const rows = await t.admin<{ id: string; conversation_id: string; party_id: string }>(
        'select t.id, t.conversation_id, c.party_id from turns t join conversations c on c.business_id=t.business_id and c.id=t.conversation_id where t.business_id=$1 and t.delivery_id=$2',
        [context.businessId, input.providerMessageId],
      );
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      return {
        outcome: 'recorded',
        turnId: row.id,
        partyId: row.party_id,
        conversationId: row.conversation_id,
        newParty: true,
        optOut: null,
        documents: 0,
        mediaSkipped: 0,
      };
    },
  });
  await door.prepare(journey);
  for (const beat of journey.stages[0]!.beats.slice(0, 3)) {
    const seen = await door.play(beat, journey);
    if (beat.do === 'run') expect(seen.offerPackReady).toBe(true);
  }
  const [offer] = await t.admin<{ id: string; job_id: string; contractor_party_id: string }>(
    'select id, job_id, contractor_party_id from offers where business_id=$1 and response is null',
    [business.businessId],
  );
  expect(offer).toBeDefined();
  const jobId = offer!.job_id;
  const handyman = offer!.contractor_party_id;
  const [job] = await t.admin<{ property_id: string; customer_party_id: string }>(
    'select property_id, customer_party_id from jobs where business_id=$1 and id=$2',
    [business.businessId, jobId],
  );
  expect(job!.property_id).toBeTruthy();
  expect(job!.property_id).not.toBe(business.propertyId);
  const providers = createFakeProviders(randomUUID());
  const payments = createFakePaymentProvider({ now: () => now });
  const photos = memoryObjectStore();
  await withBusiness(t.db, business, async (scope) => {
    await linkLogin(scope, {
      partyId: handyman,
      provider: 'clerk',
      subject: handyman,
      by: systemActor('v1-checks'),
    });
    await setContractorTaxProfile(scope, {
      partyId: handyman,
      legalName: 'Sam Example',
      address: { line1: '1 Fiction Lane', town: 'Nottingham', postcode: 'NG1 1AA' },
      cisStatus: 'registered_net',
      cisVerificationReference: 'V0000000000',
      cisVerifiedAt: now,
      utr: '0000000000',
      by: systemActor('v1-checks'),
    });
    await acceptContractorAgreement(scope, { partyId: handyman, by: partyActor(handyman), acceptedAt: now });
    await setMoneySetting(scope, 'cis.employer_reference', '000/XX00000', systemActor('v1-checks'));
  });
  const app = createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        handyman: { provider: 'clerk', subject: handyman, expiresAt: new Date(now.getTime() + 3600000) },
        operator: {
          provider: 'clerk',
          subject: 'user_seedoperator',
          expiresAt: new Date(now.getTime() + 3600000),
        },
      }),
      clerkWebhookSigningSecret: null,
      now: () => now,
    },
    photos,
    notices: { providers, now: () => now },
    delivery: { publicSiteOrigin: 'https://quotes.example.invalid', providers },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      paymentWebhookSecretFor: () => 'v1-secret',
      publicBaseUrl: 'https://api.example.invalid',
      webBaseUrl: 'https://web.example.invalid',
    },
  });
  const api = async (key: keyof typeof API_ROUTES, as = 'handyman', body?: unknown, documentId?: string) => {
    const path = API_ROUTES[key].path
      .replace(':jobId', jobId)
      .replace(':offerId', offer!.id)
      .replace(':documentId', documentId ?? '');
    const res = await app.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${as}`,
        [BUSINESS_HEADER]: business.businessId,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    expect(res.status, `${key}: ${await res.clone().text()}`).toBe(200);
    return res.json();
  };
  await api('offerRespond', 'handyman', { response: 'accepted' });
  const quote = await api('handymanQuote');
  expect(JSON.stringify(quote)).not.toMatch(/totalPence|labourPence|unitPricePence/);
  const [version] = await t.admin<{ id: string }>(
    'select v.id from quote_versions v join quotes q on q.business_id=v.business_id and q.id=v.quote_id where q.business_id=$1 and q.job_id=$2 order by v.created_at desc limit 1',
    [business.businessId, jobId],
  );
  const approval = await api('handymanQuoteDecision', 'handyman', { versionId: version!.id });
  expect(approval).toMatchObject({ status: 'approved', sent: true });
  const message = providers.messaging.sent.find((m) => m.body.includes('/q/'));
  expect(message).toBeDefined();
  const token = message!.body.match(/\/q\/([A-Za-z0-9_-]+)/)![1];
  const page = async () => {
    const r = await app.request(QUOTE_PAGE_ROUTES.view.replace(':token', token!));
    expect(r.status).toBe(200);
    return QuotePageView.parse(await r.json());
  };
  const view = await page();
  const day = view.dates[0]!;
  const checkout = await app.request(QUOTE_PAGE_ROUTES.checkout.replace(':token', token!), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ day: day.day, slot: day.slots[0], paymentOption: 'deposit_then_balance' }),
  });
  expect(checkout.status).toBe(200);
  const started = QuoteCheckoutStarted.parse(await checkout.json());
  const settle = async (ref: string) => {
    payments.settlePayment(ref, now);
    const webhook = payments.webhookFor(ref, 'v1-secret', now);
    for (let retry = 0; retry < 2; retry++) {
      const res = await app.request(`/webhooks/payments/${business.businessId}`, {
        method: 'POST',
        body: webhook.rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
      });
      expect(res.status).toBe(200);
    }
  };
  await settle(started.payUrl.split('/').at(-1)!);
  expect((await page()).booking).not.toBeNull();
  await api('jobProgress', 'handyman', { step: 'on_my_way' });
  await api('jobProgress', 'handyman', { step: 'arrived' });
  const tasks = await t.admin<{ id: string }>('select id from tasks where business_id=$1 and job_id=$2', [
    business.businessId,
    jobId,
  ]);
  expect(tasks.length).toBeGreaterThan(0);
  const bytes = readFileSync(`${JOURNEY_MEDIA_DIR}/dripping-tap.jpg`);
  for (const task of tasks)
    for (const kind of ['before', 'after']) {
      const upload = API_ROUTES.jobFileUpload.response.parse(
        await api('jobFileUpload', 'handyman', {
          kind,
          taskId: task.id,
          contentType: 'image/jpeg',
          byteLength: bytes.byteLength,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        }),
      );
      if (!('uploadUrl' in upload)) throw new Error('Expected new photo upload');
      expect(
        await photos.receive(new URL(upload.uploadUrl).pathname.split('/').at(-1)!, bytes, 'image/jpeg'),
      ).toBe(true);
      await api('jobFileStored', 'handyman', {}, upload.documentId);
    }
  const complete = { verdict: 'happy', nothingToReport: true };
  await api('jobComplete', 'handyman', complete);
  const sent = providers.messaging.sent.length;
  await api('jobComplete', 'handyman', complete);
  expect(providers.messaging.sent).toHaveLength(sent);
  expect((await page()).booking?.balancePayUrl).toBeNull();
  const customerSigned = await app.request(QUOTE_PAGE_ROUTES.completion.replace(':token', token!), {
    method: 'POST',
    body: JSON.stringify({ verdict: 'happy' }),
    headers: { 'content-type': 'application/json' },
  });
  expect(customerSigned.status).toBe(200);
  expect(QuotePageView.parse(await customerSigned.json()).completion?.status).toBe('passed');
  expect(await t.admin('select id from payouts where job_id=$1', [jobId])).toHaveLength(0);
  const [invoice] = await t.admin<{ balance_provider_reference: string }>(
    'select balance_provider_reference from invoices where business_id=$1 and job_id=$2',
    [business.businessId, jobId],
  );
  expect(invoice!.balance_provider_reference).toBeTruthy();
  await settle(invoice!.balance_provider_reference);
  const signed = DeskJobMoneyView.parse(await api('signOffJob', 'operator', {}));
  expect(signed.owedPence).toBeGreaterThan(0);
  const transfer = {
    reference: 'EXAMPLE-FRESH-PAID',
    paidOn: now.toISOString().slice(0, 10),
    amountPence: signed.owedPence,
    verified: true,
  };
  await api('recordManualPayout', 'operator', transfer);
  await api('recordManualPayout', 'operator', transfer);
  expect(JobPayView.parse(await api('jobPay'))).toMatchObject({
    status: 'paid',
    owedPence: 0,
    paidPence: signed.owedPence,
  });
  const posted = await t.admin(
    "select id from ledger_entries where business_id=$1 and job_id=$2 and kind='contractor_payout_paid'",
    [business.businessId, jobId],
  );
  expect(posted).toHaveLength(1);
  const history = await withBusiness(t.db, business, (scope) =>
    jobsRecordedOnProperty(scope, job!.property_id),
  );
  expect(history.map((j) => j.jobId)).toContain(jobId);
}, 120000);
