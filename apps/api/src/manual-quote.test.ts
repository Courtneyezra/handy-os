import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  API_ROUTES,
  BUSINESS_HEADER,
  ManualQuotePreview,
  QuoteCheckoutStarted,
  QuoteChoicePrice,
  QuotePageView,
  QuotePicksView,
  QUOTE_PAGE_ROUTES,
  systemActor,
  type ManualQuoteRequest,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, writeSetting } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { createStubAuthProvider, linkLogin } from '@handy-os/identity';
import { createFakeProviders } from '@handy-os/comms/testing';
import { loadV1Journeys, playJourney, type BeatObservation, type JourneyDoor } from '@handy-os/evals';
import { createFakeDocumentStore, createFakePaymentProvider } from '@handy-os/money';
import {
  memoryObjectStore,
  postJobToFeed,
  setContractorProfile,
  startPicksClocks,
  vetHandyman,
  reportProgress,
  proposeExtraWork,
  pendingExtraWork,
} from '@handy-os/orchestration';
import { addTestHandyman, addTestJob } from '@handy-os/orchestration/testing';
import {
  approveOrEditQuote,
  decideQuoteLines,
  decideHeldQuote,
  createQuoteLink,
  loadQuoteVersion,
  previewQuoteEdit,
  loadQuoteForJob,
  previewManualQuote,
  pricingSettingKey,
  retryApprovedQuoteLink,
  setQuotingSetting,
  startManualQuote,
} from '@handy-os/quoting';
import { createApp } from './app';
import { seedFixtureHandyman } from './quote-fixtures';
import { PAYMENT_SIGNATURE_HEADER } from './quote-page';

const NOW = new Date('2026-10-09T10:00:00Z');
const ORIGIN = 'https://api.example.invalid';
const SECRET = 'manual_quote_test_secret';
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
}, 120_000);
afterAll(() => t.close());
const inputs: ManualQuoteRequest = {
  lines: [
    {
      lineKey: 'shelves',
      add: { title: 'Put up shelves', category: 'shelving', minutes: 120 },
      materials: [{ skuCode: 'MAT-PLUGS-BROWN', quantity: 1 }],
    },
  ],
};
const newJob = () =>
  addTestJob(t.db, seeded.first, {
    customerPartyId: seeded.first.parties.customer,
    skills: ['general'],
    postcode: 'NG1 1AA',
  });
const files = memoryObjectStore({ durability: 'stored' });
function app(handyman?: string, extras: Partial<Parameters<typeof createApp>[0]> = {}, clock = () => NOW) {
  return createApp({
    auth: {
      db: t.db,
      provider: createStubAuthProvider({
        operator: {
          provider: 'clerk',
          subject: seeded.first.operatorLogin.subject,
          expiresAt: new Date('2099-01-01'),
        },
        handyman: { provider: 'clerk', subject: handyman ?? 'nobody', expiresAt: new Date('2099-01-01') },
      }),
      clerkWebhookSigningSecret: null,
      now: clock,
    },
    photos: files,
    ...extras,
  });
}
function request(
  key: 'deskManualQuote' | 'deskManualQuotePreview' | 'deskManualQuoteSend' | 'handymanQuoteDecision',
  jobId: string,
  body?: unknown,
  who = 'operator',
  businessId = seeded.first.businessId,
) {
  return new Request(ORIGIN + API_ROUTES[key].path.replace(':jobId', jobId), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${who}`,
      [BUSINESS_HEADER]: businessId,
      'content-type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

it('previews without writes, rejects selling prices and stale inputs, and retries a send once', async () => {
  // Ben has vetted a general handyman near the job, so the price he sends has someone to go to.
  const general = await addTestHandyman(t.db, seeded.first, { skills: ['general'], days: [], now: NOW });
  await withBusiness(t.db, seeded.first, (scope) =>
    vetHandyman(
      scope,
      { partyId: general, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    ),
  );
  const jobId = await newJob();
  const api = app();
  const before = await t.admin<{ count: number }>('select count(*)::int as count from events');
  const preview = await api.fetch(request('deskManualQuotePreview', jobId, inputs));
  expect(preview.status).toBe(200);
  const priced = ManualQuotePreview.parse(await preview.json());
  expect(priced.totalPence).toBeGreaterThan(priced.depositPence);
  expect(await t.admin('select count(*)::int as count from events')).toEqual(before);
  expect(
    (await api.fetch(request('deskManualQuotePreview', jobId, { ...inputs, totalPence: 100 }))).status,
  ).toBe(400);
  expect(
    (
      await api.fetch(
        request('deskManualQuotePreview', jobId, {
          lines: [{ ...inputs.lines[0], add: { ...inputs.lines[0]!.add, title: 'Shelves for £50' } }],
        }),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await api.fetch(
        request('deskManualQuoteSend', jobId, {
          lines: [
            { lineKey: 'shelves', add: { title: 'Put up shelves', category: 'shelving', minutes: 240 } },
          ],
          previewKey: priced.previewKey,
        }),
      )
    ).status,
  ).toBe(409);
  const send = { ...inputs, previewKey: priced.previewKey };
  const first = await api.fetch(request('deskManualQuoteSend', jobId, send));
  expect(first.status).toBe(200);
  const created = (await first.json()) as Record<string, unknown>;
  expect(await (await api.fetch(request('deskManualQuoteSend', jobId, send))).json()).toEqual({
    ...created,
    created: false,
  });
  expect((await api.fetch(request('deskManualQuotePreview', jobId, inputs))).status).toBe(409);
  const queue = await t.admin<{ count: number }>(
    "select count(*)::int as count from queue.jobs where payload->>'jobId' = $1 and type = 'quote.send_link'",
    [jobId],
  );
  expect(queue[0]?.count).toBe(1);
});

it('prices an emergency at the published attendance rate, never a multiplier, and keeps it through an edit', async () => {
  const jobId = await newJob();
  const api = app();
  const start = await api.fetch(request('deskManualQuote', jobId));
  expect((await start.json()) as Record<string, unknown>).toMatchObject({
    emergencyRate: null,
  });
  for (const route of ['deskManualQuotePreview', 'deskManualQuoteSend'] as const) {
    const response = await api.fetch(
      request(route, jobId, {
        ...inputs,
        emergency: true,
        ...(route === 'deskManualQuoteSend' ? { previewKey: 'a'.repeat(64) } : {}),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('Set the emergency attendance rate in settings first');
  }
  // The business publishes its own rate: £84 an hour, at least £120.
  await withBusiness(t.db, seeded.first, (scope) =>
    setQuotingSetting(
      scope,
      'quoting.emergency_rate',
      { version: 2, hourlyPence: 8400, minimumChargePence: 12_000 },
      systemActor('test'),
    ),
  );
  const leak: ManualQuoteRequest = {
    lines: [{ lineKey: 'leak', add: { title: 'Stop a leak', category: 'plumbing_minor', minutes: 120 } }],
  };
  const standard = ManualQuotePreview.parse(
    await (await api.fetch(request('deskManualQuotePreview', jobId, leak))).json(),
  );
  expect(standard.emergencyRate).toBeUndefined();
  const emergency = ManualQuotePreview.parse(
    await (await api.fetch(request('deskManualQuotePreview', jobId, { ...leak, emergency: true }))).json(),
  );
  // Two hours at £84: £168, over the least. Nothing else moves it.
  expect(emergency.emergencyRate).toEqual({ version: 2, hourlyPence: 8400, minimumChargePence: 12_000 });
  expect(emergency.lines[0]!.amountPence).toBe(16_800);
  expect(emergency.previewKey).not.toBe(standard.previewKey);
  // Half an hour is topped up to the least an emergency is charged.
  const short = ManualQuotePreview.parse(
    await (
      await api.fetch(
        request('deskManualQuotePreview', jobId, {
          lines: [
            { lineKey: 'leak', add: { title: 'Stop a leak', category: 'plumbing_minor', minutes: 30 } },
          ],
          emergency: true,
        }),
      )
    ).json(),
  );
  expect(short.totalPence).toBe(12_000);
  // A send must say emergency too: the preview it names was priced as one.
  expect(
    (await api.fetch(request('deskManualQuoteSend', jobId, { ...leak, previewKey: emergency.previewKey })))
      .status,
  ).toBe(409);
  const sent = await api.fetch(
    request('deskManualQuoteSend', jobId, { ...leak, emergency: true, previewKey: emergency.previewKey }),
  );
  expect(sent.status).toBe(200);
  const version = await withBusiness(
    t.db,
    seeded.first,
    async (scope) => (await loadQuoteForJob(scope, jobId))!.current!,
  );
  expect(version.totalPence).toBe(16_800);
  expect(version.pricing).toMatchObject({
    emergencyRate: { version: 2, hourlyPence: 8400 },
    signals: { urgency: 'emergency' },
  });
  expect(version.lines[0]).toMatchObject({ priceBasis: 'scaled', aiLabourPence: 16_800 });
  await approveOrEditQuote(t.db, seeded.first, {
    versionId: version.id,
    byPartyId: seeded.first.parties.operator,
    edit: {
      lines: [
        { lineKey: 'leak', minutes: 30 },
        { lineKey: 'extra', add: { title: 'Secure pipe', category: 'plumbing_minor', minutes: 30 } },
      ],
    },
  });
  const edited = await withBusiness(
    t.db,
    seeded.first,
    async (scope) => (await loadQuoteForJob(scope, jobId))!.current!,
  );
  expect(edited.totalPence).toBe(12_000);
  expect(edited.lines.map((line) => line.labourPence)).toEqual([4200, 4200]);
  expect(edited.lines.reduce((sum, line) => sum + line.adjustmentPence, 0)).toBe(3600);
});

it('checks operator permission at the route and writer and keeps jobs in their business', async () => {
  const jobId = await newJob();
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  await withBusiness(t.db, seeded.first, (scope) =>
    linkLogin(scope, { partyId: handyman, provider: 'clerk', subject: handyman, by: systemActor('test') }),
  );
  const api = app(handyman);
  for (const key of ['deskManualQuote', 'deskManualQuotePreview', 'deskManualQuoteSend'] as const)
    expect(
      (await api.fetch(request(key, jobId, key === 'deskManualQuote' ? undefined : inputs, 'handyman')))
        .status,
    ).toBe(403);
  await expect(
    previewManualQuote(t.db, seeded.first, { jobId, byPartyId: handyman, edit: inputs }),
  ).rejects.toThrow('approvals.decide');
  await expect(
    startManualQuote(t.db, seeded.first, {
      jobId,
      byPartyId: handyman,
      edit: inputs,
      previewKey: 'a'.repeat(64),
    }),
  ).rejects.toThrow('approvals.decide');
  for (const key of ['deskManualQuote', 'deskManualQuotePreview', 'deskManualQuoteSend'] as const)
    expect(
      (
        await api.fetch(
          request(
            key,
            jobId,
            key === 'deskManualQuote'
              ? undefined
              : key === 'deskManualQuoteSend'
                ? { ...inputs, previewKey: 'a'.repeat(64) }
                : inputs,
            'operator',
            seeded.second.businessId,
          ),
        )
      ).status,
    ).toBe(404);
});

it('refuses unknown or foreign materials and receipts and reprices when pricing settings change', async () => {
  const jobId = await newJob();
  const api = app();
  for (const material of [
    { skuCode: 'unknown', quantity: 1 },
    { name: 'Sealant', receiptDocumentId: randomUUID(), receiptUnitPence: 100, quantity: 1 },
  ]) {
    expect(
      (
        await api.fetch(
          request('deskManualQuotePreview', jobId, {
            lines: [{ ...inputs.lines[0], materials: [material] }],
          }),
        )
      ).status,
    ).toBe(400);
  }
  const priced = ManualQuotePreview.parse(
    await (await api.fetch(request('deskManualQuotePreview', jobId, inputs))).json(),
  );
  await withBusiness(t.db, seeded.first, async (scope) => {
    const key = pricingSettingKey('referenceContingencyPercent');
    await writeSetting(scope, { key, value: 10, by: systemActor('test') });
  });
  expect(
    (await api.fetch(request('deskManualQuoteSend', jobId, { ...inputs, previewKey: priced.previewKey })))
      .status,
  ).toBe(409);
});

it('uses existing job receipts, not foreign or pending ones, and notifies an assigned handyman', async () => {
  const jobId = await newJob();
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  const receiptId = randomUUID();
  await withBusiness(t.db, seeded.first, async (scope) => {
    const assignmentId = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id: assignmentId,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: handyman,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: systemActor('test'),
      subjectId: assignmentId,
      payload: { jobId, contractorPartyId: handyman, role: 'lead' },
      jobId,
      idempotencyKey: `test:assignment:${assignmentId}`,
    });
    await scope.tx.insert(schema.documents).values({
      id: receiptId,
      businessId: scope.businessId,
      jobId,
      kind: 'receipt',
      storageKey: `receipt/${receiptId}`,
      durability: 'stored',
      retentionClass: 'job_record',
    });
    await appendEvent(scope, {
      type: 'document.recorded',
      actor: systemActor('test'),
      subjectId: receiptId,
      payload: { kind: 'receipt' },
      jobId,
      idempotencyKey: `test:document:${receiptId}`,
    });
  });
  const api = app();
  const withReceipt = {
    lines: [
      {
        ...inputs.lines[0],
        materials: [{ name: 'Shop tape', quantity: 2, receiptUnitPence: 450, receiptDocumentId: receiptId }],
      },
    ],
  };
  const otherJob = await newJob();
  expect((await api.fetch(request('deskManualQuotePreview', otherJob, withReceipt))).status).toBe(400);
  const preview = ManualQuotePreview.parse(
    await (await api.fetch(request('deskManualQuotePreview', jobId, withReceipt))).json(),
  );
  const sent = await api.fetch(
    request('deskManualQuoteSend', jobId, { ...withReceipt, previewKey: preview.previewKey }),
  );
  expect(sent.status).toBe(200);
  const result = (await sent.json()) as { versionId: string };
  const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
  expect(quote?.current?.lines[0]).toMatchObject({
    timeSource: 'operator',
    aiMinutes: 120,
    materials: [{ receiptDocumentId: receiptId, unitCostPence: 450, quantity: 2 }],
  });
  const notices = await t.admin<{ count: number }>(
    "select count(*)::int as count from queue.jobs where type = 'handyman.notify' and payload->>'jobId' = $1",
    [jobId],
  );
  expect(notices[0]?.count).toBe(1);
  const edit = {
    versionId: result.versionId,
    byPartyId: handyman,
    edit: { lines: [{ lineKey: 'shelves', minutes: 150 }] },
  };
  expect(await previewQuoteEdit(t.db, seeded.first, edit)).toMatchObject({ status: 'approved' });
  // The time is his to set, however far from the estimate. A line he sends to Ben is held.
  const far = { ...edit, edit: { lines: [{ lineKey: 'shelves', minutes: 240 }] } };
  expect(await previewQuoteEdit(t.db, seeded.first, far)).toMatchObject({ status: 'approved' });
  expect(await previewQuoteEdit(t.db, seeded.first, { ...far, sentToOperator: ['shelves'] })).toMatchObject({
    status: 'held',
  });
  expect(
    await approveOrEditQuote(t.db, seeded.first, { versionId: result.versionId, byPartyId: handyman }),
  ).toMatchObject({ status: 'approved' });
  const exceptions = await t.admin<{ count: number }>(
    "select count(*)::int as count from exceptions where business_id = $1 and job_id = $2 and kind = 'receipt_to_check'",
    [seeded.first.businessId, jobId],
  );
  expect(exceptions[0]?.count).toBe(1);
});

it('plays the V1 manual quote journey under customer picks: Ben prices it, she books it, Sam claims it', async () => {
  const journey = loadV1Journeys().journeys.find((j) => j.id === 'ben-manual-quote-to-deposit');
  expect(journey).toBeDefined();
  const providers = createFakeProviders();
  const payments = createFakePaymentProvider({ now: () => NOW });
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await linkLogin(scope, {
      partyId: handyman,
      provider: 'clerk',
      subject: handyman,
      by: systemActor('test'),
    });
    // Sam is approved by Ben, insured and does the job's trades.
    const [property] = await scope.tx
      .select({ latitude: schema.properties.latitude, longitude: schema.properties.longitude })
      .from(schema.properties)
      .where(
        and(
          eq(schema.properties.businessId, scope.businessId),
          eq(schema.properties.id, seeded.first.propertyId),
        ),
      );
    await setContractorProfile(
      scope,
      {
        partyId: handyman,
        skills: ['plumbing', 'shelving', 'plumbing_minor', 'general'],
        radiusMiles: 10,
        base:
          property?.latitude != null && property.longitude != null
            ? { latitude: property.latitude, longitude: property.longitude }
            : null,
        by: systemActor('test'),
      },
      new Date(NOW.getTime() + 60_000),
    );
    await vetHandyman(
      scope,
      { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    );
  });
  const api = app(handyman, {
    delivery: { providers, publicSiteOrigin: ORIGIN, now: () => NOW },
    quotePage: {
      payments,
      documents: createFakeDocumentStore(),
      notices: { providers, now: () => NOW },
      paymentWebhookSecretFor: () => SECRET,
      publicBaseUrl: ORIGIN,
      webBaseUrl: 'https://app.example.invalid',
    },
  });
  const jobId = await newJob();
  // This journey books the visit, so use the seed's complete service address.
  await withBusiness(t.db, seeded.first, async (scope) => {
    await scope.tx
      .update(schema.jobs)
      .set({ propertyId: seeded.first.propertyId })
      .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
    await appendEvent(scope, {
      type: 'job.enquiry_projected',
      actor: systemActor('test'),
      subjectId: jobId,
      payload: { scopeVersion: 1 },
      idempotencyKey: `test:manual-quote-address:${jobId}`,
      jobId,
    });
  });
  let versionId = '';
  let token = '';
  let quoted = false;
  let booked = false;
  let quoteLines: BeatObservation['quoteLines'] = [];
  const page = async () => {
    const response = await api.fetch(new Request(ORIGIN + QUOTE_PAGE_ROUTES.view.replace(':token', token)));
    expect(response.status).toBe(200);
    return QuotePageView.parse(await response.json());
  };
  const door: JourneyDoor = {
    prepare: async () => {},
    play: async (beat) => {
      const sentBefore = providers.messaging.sent.length;
      if (beat.do === 'ben_manual_quote') {
        const previewResponse = await api.fetch(
          request('deskManualQuotePreview', jobId, { lines: beat.lines }),
        );
        expect(previewResponse.status).toBe(200);
        const preview = ManualQuotePreview.parse(await previewResponse.json());
        const sent = await api.fetch(
          request('deskManualQuoteSend', jobId, { lines: beat.lines, previewKey: preview.previewKey }),
        );
        expect(sent.status).toBe(200);
        versionId = ((await sent.json()) as { versionId: string }).versionId;
        // His price goes out as Handy's: the system approves it and the worker sends its link.
        const queued = await t.admin<{
          id: string;
          payload: { jobId: string; quoteId: string; versionId: string };
        }>(
          `select id, payload from queue.jobs where business_id = $1 and type = 'quote.send_link' and payload->>'versionId' = $2`,
          [seeded.first.businessId, versionId],
        );
        expect(queued).toHaveLength(1);
        await retryApprovedQuoteLink(t.db, seeded.first, {
          ...queued[0]!.payload,
          providers,
          now: NOW,
          publicSiteOrigin: ORIGIN,
        });
        const links = await t.admin<{ token: string }>(
          'select token from quote_links where business_id = $1 and quote_id = (select id from quotes where business_id = $1 and job_id = $2)',
          [seeded.first.businessId, jobId],
        );
        token = links[0]!.token;
        quoted = true;
        await withBusiness(t.db, seeded.first, async (scope) => {
          if ((await postJobToFeed(scope, jobId, NOW)) === 'posted')
            await startPicksClocks(scope, jobId, NOW);
        });
      } else if (beat.do === 'open_quote') {
        const view = await page();
        quoteLines = view.quote!.lines.map((l) => ({ label: l.description, amountPence: l.pricePence }));
        expect(view.quote!.totalPence).toBeGreaterThan(0);
      } else if (beat.do === 'book') {
        const picks = QuotePicksView.parse(
          await (
            await api.fetch(new Request(ORIGIN + QUOTE_PAGE_ROUTES.picks.replace(':token', token)))
          ).json(),
        );
        expect(picks.instant).not.toBeNull();
        const earliest = new Date(NOW.getTime() + (beat.daysAhead ?? 0) * 86_400_000)
          .toISOString()
          .slice(0, 10);
        const day = picks.instant!.days.find((d) => d.day >= earliest)!;
        expect(day).toBeDefined();
        const checkout = await api.fetch(
          new Request(ORIGIN + QUOTE_PAGE_ROUTES.bookInstant.replace(':token', token), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ day: day.day, slot: day.slots[0], paymentOption: 'deposit_then_balance' }),
          }),
        );
        expect([checkout.status, checkout.status === 200 ? null : await checkout.clone().text()]).toEqual([
          200,
          null,
        ]);
        const started = QuoteCheckoutStarted.parse(await checkout.json());
        const reference = started.payUrl.split('/').at(-1)!;
        payments.settlePayment(reference, NOW);
        const webhook = payments.webhookFor(reference, SECRET, NOW);
        const settled = await api.fetch(
          new Request(`${ORIGIN}/webhooks/payments/${seeded.first.businessId}`, {
            method: 'POST',
            body: webhook.rawBody,
            headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
          }),
        );
        expect(settled.status).toBe(200);
        const paid = await t.admin<{ amount: number }>(
          'select amount_pence as amount from payments where business_id = $1 and job_id = $2',
          [seeded.first.businessId, jobId],
        );
        expect(paid[0]?.amount).toBe(picks.instant!.depositPence);
        booked = true;
      } else if (beat.do === 'handyman_claim') {
        const [post] = await t.admin<{ id: string }>(
          'select id from feed_posts where business_id = $1 and job_id = $2',
          [seeded.first.businessId, jobId],
        );
        const claimed = await api.fetch(
          new Request(ORIGIN + API_ROUTES.feedClaim.path.replace(':postId', post!.id), {
            method: 'POST',
            headers: {
              authorization: 'Bearer handyman',
              [BUSINESS_HEADER]: seeded.first.businessId,
              'content-type': 'application/json',
            },
            body: '{}',
          }),
        );
        expect([claimed.status, claimed.status === 200 ? null : await claimed.clone().text()]).toEqual([
          200,
          null,
        ]);
      } else throw new Error(`unsupported manual quote beat ${beat.do}`);
      const messages = providers.messaging.sent
        .slice(sentBefore)
        .filter((m) => m.to.replace('whatsapp:', '') === seeded.first.customerPhone)
        .map((m) => m.body);
      const quote = await withBusiness(t.db, seeded.first, (scope) => loadQuoteForJob(scope, jobId));
      const shown = token
        ? QuotePicksView.parse(
            await (
              await api.fetch(new Request(ORIGIN + QUOTE_PAGE_ROUTES.picks.replace(':token', token)))
            ).json(),
          )
        : null;
      const [lead] = await t.admin<{ party: string }>(
        `select contractor_party_id as party from assignments where business_id = $1 and job_id = $2 and role = 'lead' and released_at is null`,
        [seeded.first.businessId, jobId],
      );
      const [approved] = await t.admin<{ own: boolean }>(
        `select (v.pricing ? 'ownPrice') as own from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id
            where q.business_id = $1 and q.job_id = $2 and v.status = 'approved' order by v.version_no desc limit 1`,
        [seeded.first.businessId, jobId],
      );
      return {
        ...(shown
          ? {
              pricePage: {
                offers: shown.instant
                  ? ('instant' as const)
                  : shown.mode === 'guide'
                    ? ('guide' as const)
                    : null,
                namedOffers: shown.offers.map((o) => o.handyman.firstName),
                shown: '',
              },
            }
          : {}),
        heldBy: lead ? (lead.party === handyman ? 'Sam' : 'someone else') : null,
        payShareOf: lead ? (approved?.own ? ('own_price' as const) : ('handy_price' as const)) : null,
        received: messages,
        channel: messages.length ? 'sms' : null,
        template: null,
        elapsedMs: 0,
        quote: booked ? 'accepted' : quoted ? 'sent' : quote ? 'draft' : 'none',
        booked,
        forBen: false,
        notices: [],
        quoteLines,
        quoteAmounts: [],
        hasQuoteLink: messages.some((m) => m.includes('/q/')),
        recordedOnJob: false,
      };
    },
  };
  expect(await playJourney(door, { ...journey!, pending: undefined })).toEqual({
    id: journey!.id,
    pending: null,
    failures: [],
  });
  expect(
    journey!.pending,
    'ben-manual-quote-to-deposit plays green: remove its pending mark',
  ).toBeUndefined();
});

it('keeps the emergency minimum once through time edits, added lines and accepted extra work', async () => {
  const jobId = await newJob();
  const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
  await withBusiness(t.db, seeded.first, async (scope) => {
    await setQuotingSetting(
      scope,
      'quoting.emergency_rate',
      { version: 3, hourlyPence: 9000, minimumChargePence: 9000 },
      systemActor('test'),
    );
    const id = randomUUID();
    await scope.tx
      .insert(schema.assignments)
      .values({ id, businessId: scope.businessId, jobId, contractorPartyId: handyman, role: 'lead' });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: systemActor('test'),
      subjectId: id,
      payload: { jobId, contractorPartyId: handyman, role: 'lead' },
      jobId,
      idempotencyKey: `test:assignment:${id}`,
    });
  });
  const edit = {
    lines: [{ lineKey: 'leak', add: { title: 'Stop a leak', category: 'plumbing_minor', minutes: 30 } }],
  };
  const preview = await previewManualQuote(t.db, seeded.first, {
    jobId,
    byPartyId: seeded.first.parties.operator,
    emergency: true,
    edit,
  });
  expect(preview.totalPence).toBe(9000);
  const sent = await startManualQuote(t.db, seeded.first, {
    jobId,
    byPartyId: seeded.first.parties.operator,
    emergency: true,
    edit,
    previewKey: preview.previewKey,
  });
  const changed = await approveOrEditQuote(t.db, seeded.first, {
    versionId: sent.versionId,
    byPartyId: handyman,
    edit: { lines: [{ lineKey: 'leak', minutes: 60 }] },
    sentToOperator: ['leak'],
  });
  expect(changed.status).toBe('held');
  const load = (id: string) => withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, id));
  expect((await load(changed.versionId))!.totalPence).toBe(9000);
  const approved = await decideHeldQuote(t.db, seeded.first, {
    versionId: changed.versionId,
    byPartyId: seeded.first.parties.operator,
    decision: 'approve',
  });
  const short = await approveOrEditQuote(t.db, seeded.first, {
    versionId: approved.versionId,
    byPartyId: seeded.first.parties.operator,
    edit: { lines: [{ lineKey: 'leak', minutes: 30 }] },
  });
  await withBusiness(t.db, seeded.first, (scope) =>
    decideQuoteLines(scope, { versionId: short.versionId, declined: [], by: systemActor('test') }),
  );
  const extra = await approveOrEditQuote(t.db, seeded.first, {
    versionId: short.versionId,
    byPartyId: seeded.first.parties.operator,
    kind: 'extra_work',
    edit: {
      lines: [{ lineKey: 'extra', add: { title: 'Secure pipe', category: 'plumbing_minor', minutes: 30 } }],
    },
  });
  const offered = (await load(extra.versionId))!;
  expect(offered.totalPence).toBe(9000);
  expect(offered.lines.map((line) => [line.labourPence, line.adjustmentPence])).toEqual([
    [4500, 4500],
    [4500, -4500],
  ]);
});

it.each([false, true, 'extra'] as const)(
  'preserves emergency adjustments through selection and checkout (reissue: %s)',
  async (reissue) => {
    const jobId = await newJob();
    const handyman = await seedFixtureHandyman(t.db, seeded.first, 'Sam Sample', NOW);
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setQuotingSetting(
        scope,
        'quoting.emergency_rate',
        { version: 4, hourlyPence: 9000, minimumChargePence: 9000 },
        systemActor('test'),
      );
      const id = randomUUID();
      await scope.tx
        .insert(schema.assignments)
        .values({ id, businessId: scope.businessId, jobId, contractorPartyId: handyman, role: 'lead' });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId: handyman, role: 'lead' },
        jobId,
        idempotencyKey: `test:assignment:${id}`,
      });
      await scope.tx
        .update(schema.jobs)
        .set({ propertyId: seeded.first.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
      await appendEvent(scope, {
        type: 'job.enquiry_projected',
        actor: systemActor('test'),
        subjectId: jobId,
        payload: { scopeVersion: 1 },
        idempotencyKey: `test:address:${jobId}`,
        jobId,
      });
    });
    const input = {
      jobId,
      byPartyId: seeded.first.parties.operator,
      emergency: true,
      edit: {
        lines: (reissue === 'extra' ? ['leak'] : ['leak', 'pipe']).map((lineKey) => ({
          lineKey,
          add: { title: 'Stop a leak', category: 'plumbing_minor', minutes: reissue === 'extra' ? 60 : 30 },
        })),
      },
    };
    const preview = await previewManualQuote(t.db, seeded.first, input);
    expect(preview.totalPence).toBe(9000);
    expect(preview.lines.map((line) => line.amountPence)).toEqual(
      reissue === 'extra' ? [9000] : [4500, 4500],
    );
    const sent = await startManualQuote(t.db, seeded.first, { ...input, previewKey: preview.previewKey });
    await approveOrEditQuote(t.db, seeded.first, { versionId: sent.versionId, byPartyId: handyman });
    const link = await withBusiness(t.db, seeded.first, (scope) =>
      createQuoteLink(scope, { quoteId: sent.quoteId, by: systemActor('test') }),
    );
    let testNow = NOW;
    const payments = createFakePaymentProvider({ now: () => testNow });
    const api = app(
      handyman,
      {
        quotePage: {
          payments,
          documents: createFakeDocumentStore(),
          notices: { providers: createFakeProviders(`${jobId}:checkout`), now: () => NOW },
          paymentWebhookSecretFor: () => SECRET,
          publicBaseUrl: ORIGIN,
          webBaseUrl: 'https://app.example.invalid',
        },
      },
      () => testNow,
    );
    const post = (route: keyof typeof QUOTE_PAGE_ROUTES, body: unknown) =>
      api.fetch(
        new Request(ORIGIN + QUOTE_PAGE_ROUTES[route].replace(':token', link.token), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    let expected = 9000;
    if (reissue) {
      await post('open', {});
      testNow = new Date(NOW.getTime() + 49 * 60 * 60 * 1000);
      const refreshed = await post('refresh', {});
      expect(refreshed.status).toBe(200);
      expect(QuotePageView.parse(await refreshed.json()).quote!.totalPence).toBe(9500);
      const version = await withBusiness(
        t.db,
        seeded.first,
        async (scope) => (await loadQuoteForJob(scope, jobId))!.current!,
      );
      expect(version.totalPence).toBe(9500);
      expect(version.lines.reduce((sum, line) => sum + line.linePence, 0)).toBe(9500);
      const full = QuoteChoicePrice.parse(await (await post('price', {})).json());
      expect(full.totalPence).toBe(9500);
      if (reissue === 'extra') expected = 9500;
      else expected += version.lines.find((line) => line.lineKey === 'leak')!.adjustmentPence;
    }
    const declined = reissue === 'extra' ? [] : ['pipe'];
    const pricedResponse = await post('price', { declined });
    expect(pricedResponse.status).toBe(200);
    const priced = QuoteChoicePrice.parse(await pricedResponse.json());
    expect(priced.totalPence).toBe(expected);
    const day = priced.dates![0]!;
    const checkout = await post('checkout', {
      declined,
      day: day.day,
      slot: day.slots[0],
      paymentOption: 'deposit_then_balance',
    });
    expect(checkout.status).toBe(200);
    const started = QuoteCheckoutStarted.parse(await checkout.json());
    expect(started.amountPence).toBe(priced.deposit.duePence);
    const reference = started.payUrl.split('/').at(-1)!;
    payments.settlePayment(reference, testNow);
    const webhook = payments.webhookFor(reference, SECRET, testNow);
    const settled = await api.fetch(
      new Request(`${ORIGIN}/webhooks/payments/${seeded.first.businessId}`, {
        method: 'POST',
        body: webhook.rawBody,
        headers: { [PAYMENT_SIGNATURE_HEADER]: webhook.signature },
      }),
    );
    expect(await settled.json()).toEqual({ ok: true, outcome: 'booked' });
    const invoices = await t.admin<{ total_gross_pence: number }>(
      'select total_gross_pence from invoices where job_id = $1',
      [jobId],
    );
    expect(invoices[0]!.total_gross_pence).toBe(expected);
    if (reissue === 'extra') {
      const notices = { providers: createFakeProviders(`${jobId}:progress`), now: () => testNow };
      for (const step of ['on_my_way', 'arrived'] as const)
        await reportProgress(t.db, seeded.first, { jobId, byPartyId: handyman, step }, notices);
      const proposed = await proposeExtraWork(
        t.db,
        seeded.first,
        {
          jobId,
          byPartyId: handyman,
          line: { title: 'Secure pipe', category: 'plumbing_minor', minutes: 30 },
        },
        { ...notices, quoteLinkUrl: () => 'https://app.example.invalid/quote' },
      );
      expect(proposed.status).toBe('proposed');
      const offered = await withBusiness(t.db, seeded.first, (scope) => pendingExtraWork(scope, jobId));
      expect(offered!.totalPence).toBe(14000);
      expect(offered!.pricePence).toBe(4500);
      expect(offered!.version.pricing).toMatchObject({
        emergencyMinimum: { leak: 0, [offered!.version.lines[1]!.lineKey]: 0 },
      });
    }
  },
);
