import { queueHandlers } from './handlers';
import { createFakeNotifier } from '@handy-os/orchestration/testing';
import { respondToOffer } from '@handy-os/orchestration';
import { createFakePaymentProvider } from '@handy-os/money';
import { loadPrincipal } from '@handy-os/identity';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type TestDatabase,
  type SeededBusinesses,
} from '@handy-os/db/testing';
import {
  createCaseFile,
  openEnquiryJob,
  recordAgentDecision,
  recordReview,
  promoteAction,
  autonomyLevel,
  DEFAULT_SKU_AUTO_SEND_POLICY,
  setSkuAutoSendPolicy,
  readLadderDecisions,
  readReviewSample,
  readJobEvents,
} from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { SKU_AUTO_SEND_ACTION, skuSegment } from '@handy-os/domain';
import { and, eq } from 'drizzle-orm';
import { authorizeSkuAutoSend, approveOrEditQuote, draftQuote } from '@handy-os/quoting';
import { createFakeModel } from '@handy-os/quoting/testing';
import { loadQuoteVersion } from '@handy-os/quoting';
import { deliverApprovedQuote } from '@handy-os/quoting';
import { createFakeProviders } from '@handy-os/comms/testing';
import { matchCatalogueIntake } from '@handy-os/quoting';

let db: TestDatabase;
let seed: SeededBusinesses;
let skuId: string;
const by = systemActor('test');
const at = new Date('2026-11-04T10:00:00Z');
const within = <T>(fn: (scope: BusinessScope) => Promise<T>) => withBusiness(db.db, seed.first, fn);
const ben = () => partyActor(seed.first.parties.operator);
const policy = { ...DEFAULT_SKU_AUTO_SEND_POLICY, enabled: true, reviewEvery: 1 };

beforeAll(async () => {
  db = await createTestDatabase();
  seed = await seedTestBusinesses(db.db);
  skuId = await within(async (scope) => {
    const [sku] = await scope.tx
      .select()
      .from(schema.skus)
      .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.code, 'WASTE-LOAD-01')));
    const segment = skuSegment(sku!.id);
    // Distinct historical jobs/cases: repeated reviews of one case must never earn promotion.
    for (let i = 0; i < 50; i++) {
      const { file } = openConversation(
        { personId: seed.first.parties.customer, text: 'Take away rubbish' },
        { newId: () => randomUUID() },
      );
      await createCaseFile(scope, {
        file,
        conversationId: seed.first.conversationId,
        jobId: null,
        partyId: seed.first.parties.customer,
        by,
      });
      const decision = await recordAgentDecision(scope, {
        caseFileId: file.id,
        agent: 'quote',
        action: SKU_AUTO_SEND_ACTION,
        arguments: { category: segment },
        rationale: 'Catalogue scope reviewed.',
        autonomy: 'approve',
        idempotencyKey: `history:${i}`,
        at: new Date(at.getTime() - (100 - i) * 60_000),
      });
      await recordReview(scope, {
        decisionEventId: decision.id,
        verdict: 'approved',
        by: ben(),
        at: new Date(at.getTime() - (99 - i) * 60_000),
      });
    }
    await promoteAction(scope, {
      action: SKU_AUTO_SEND_ACTION,
      segment,
      by: partyActor(seed.first.parties.owner),
      at,
    });
    return sku!.id;
  });
}, 180_000);
afterAll(() => db.close());

async function draft(options: { media?: boolean; assigned?: boolean; title?: string } = {}) {
  const jobId = await within(async (scope) => {
    const { jobId } = await openEnquiryJob(scope, { customerPartyId: seed.first.parties.customer, by });
    const mediaId = randomUUID();
    const { file, turn } = openConversation(
      {
        personId: seed.first.parties.customer,
        text: 'Take away rubbish',
        media:
          options.media === false
            ? []
            : [
                {
                  id: mediaId,
                  kind: 'image',
                  mime: 'image/jpeg',
                  path: null,
                  url: 'https://media.example.invalid/rubbish.jpg',
                  stored: 'durable',
                  description: {
                    kind: 'image',
                    description: 'A full van load of rubbish.',
                    confidence: 'high',
                    model: 'fixture',
                    at: at.toISOString(),
                  },
                },
              ],
      },
      { newId: () => randomUUID() },
    );
    if (options.media !== false)
      file.facts.push({
        id: randomUUID(),
        key: 'job_type',
        value: `${options.title ?? 'Take away rubbish'}: Full van load`,
        source: { kind: 'media_description', turnId: turn.id, mediaId },
        confidence: 0.95,
        at: at.toISOString(),
        by: 'fixture',
      });
    await createCaseFile(scope, {
      file,
      conversationId: seed.first.conversationId,
      jobId,
      partyId: seed.first.parties.customer,
      by,
    });
    if (options.assigned) {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: seed.first.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: by,
        subjectId: id,
        payload: { jobId, contractorPartyId: seed.first.parties.contractor, role: 'lead' },
        idempotencyKey: `assigned:${id}`,
        jobId,
      });
    }
    return jobId;
  });
  const quote = await draftQuote(
    db.db,
    seed.first,
    {
      jobId,
      estimate: {
        status: 'complete',
        confidence: 'high',
        model: 'fixture',
        lines: [
          {
            lineId: 'line_1',
            title: options.title ?? 'Take away rubbish',
            category: 'waste_removal',
            minutesLow: 90,
            minutesHigh: 90,
            minutesPoint: 90,
            materials: [],
            flags: [],
            confidence: 'high',
            reasoning: 'Known catalogue scope',
            timeSource: 'model',
            unresolved: null,
            procedure: [],
            assumptions: [],
            notIncluded: [],
            modelMinutes: 90,
            addedFromThread: false,
            sku: { code: 'WASTE-LOAD-01', selectedTier: 'Full van load' },
          },
        ],
        job: { setupMinutes: 0, cleanupMinutes: 0, accessNotes: [] },
      },
    },
    { llm: createFakeModel() },
  );
  return { ...quote, jobId };
}

it('defaults off, records the refusal, and leaves the ordinary approval path working', async () => {
  const q = await draft({ assigned: true });
  expect(await within((scope) => authorizeSkuAutoSend(scope, q.versionId, at))).toBe(false);
  expect((await within((scope) => loadQuoteVersion(scope, q.versionId)))?.status).toBe('draft');
  await approveOrEditQuote(db.db, seed.first, {
    versionId: q.versionId,
    byPartyId: seed.first.parties.contractor,
  });
  const evidence = await within(readLadderDecisions);
  expect(
    evidence.filter((d) => d.caseId === evidence.at(-1)!.caseId && d.action === SKU_AUTO_SEND_ACTION).at(-1)
      ?.verdict,
  ).toBe('approved');
  const events = await within((scope) => readJobEvents(scope, q.jobId));
  expect(events!.events.some((e) => e.type === 'quote.auto_send_decided')).toBe(true);
});

it('keeps a new draft on an assigned job handyman-checked with auto enabled', async () => {
  await within((scope) => setSkuAutoSendPolicy(scope, policy, ben()));
  const q = await draft({ assigned: true });
  expect(await within((scope) => authorizeSkuAutoSend(scope, q.versionId, at))).toBe(false);
  const providers = createFakeProviders();
  const handlers = queueHandlers({
    db: db.db,
    providers,
    notifier: createFakeNotifier(),
    payments: createFakePaymentProvider(),
    webBaseUrl: 'https://handy.example.invalid',
  });
  await handlers['offer.start'](
    {
      id: randomUUID(),
      businessId: seed.first.businessId,
      type: 'offer.start',
      payload: { jobId: q.jobId, versionId: q.versionId },
      attempt: 1,
    },
    at,
  );
  expect((await within((scope) => loadQuoteVersion(scope, q.versionId)))?.status).toBe('draft');
  expect(providers.messaging.sent).toEqual([]);
  expect(providers.email.sent).toEqual([]);
  const events = await within((scope) => readJobEvents(scope, q.jobId));
  expect(events!.events.find((e) => e.type === 'quote.auto_send_decided')?.decision).toMatchObject({
    eligible: false,
    reasons: expect.arrayContaining(['flagged']),
  });
  await approveOrEditQuote(db.db, seed.first, {
    versionId: q.versionId,
    byPartyId: seed.first.parties.contractor,
  });
  expect((await within((scope) => loadQuoteVersion(scope, q.versionId)))?.status).toBe('approved');
});

it('requires media about the actual scope even after the SKU earned auto', async () => {
  await within((scope) => setSkuAutoSendPolicy(scope, policy, ben()));
  const q = await draft({ media: false });
  expect(await within((scope) => authorizeSkuAutoSend(scope, q.versionId, at))).toBe(false);
  const [decision] = await within((scope) =>
    scope.tx
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'quote.auto_send_decided'),
          eq(schema.events.subjectId, q.versionId),
        ),
      ),
  );
  expect(decision!.payload).toMatchObject({ reasons: expect.arrayContaining(['unsupported_scope']) });
});

it('refuses a supplied catalogue SKU that does not match the described scope', async () => {
  const q = await draft({ title: 'Replace a damaged fence' });
  expect(await within((scope) => authorizeSkuAutoSend(scope, q.versionId, at))).toBe(false);
  const [decision] = await within((scope) =>
    scope.tx
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(
          eq(schema.events.businessId, scope.businessId),
          eq(schema.events.type, 'quote.auto_send_decided'),
          eq(schema.events.subjectId, q.versionId),
        ),
      ),
  );
  expect(decision!.payload).toMatchObject({ reasons: expect.arrayContaining(['low_confidence']) });
});

it('authorizes once, sends through the outbound gate, samples beyond the first 50, and demotes on review', async () => {
  const q = await draft();
  const providers = createFakeProviders();
  await within((scope) => setSkuAutoSendPolicy(scope, { ...policy, enabled: false }, ben()));
  expect(
    await deliverApprovedQuote(db.db, seed.first, {
      providers,
      publicSiteOrigin: 'https://handy.example.invalid',
      now: at,
      jobId: q.jobId,
      quoteId: q.quoteId,
      versionId: q.versionId,
    }),
  ).toBe(false);
  await within((scope) => setSkuAutoSendPolicy(scope, policy, ben()));
  const handlers = queueHandlers({
    db: db.db,
    providers,
    webBaseUrl: 'https://handy.example.invalid',
    notifier: createFakeNotifier(),
    payments: createFakePaymentProvider(),
    offerChain: {
      match: async () => [
        {
          contractorPartyId: seed.first.parties.contractor,
          skills: ['waste_removal'],
          distanceMiles: 1,
          firstFreeDay: '2026-11-05',
          freeDays: 10,
        },
      ],
    },
  });
  const work = {
    id: randomUUID(),
    businessId: seed.first.businessId,
    type: 'offer.start' as const,
    payload: { jobId: q.jobId, versionId: q.versionId },
    attempt: 1,
  };
  await handlers['offer.start'](work, at);
  await handlers['offer.start'](work, at);
  expect(await within((scope) => authorizeSkuAutoSend(scope, q.versionId, at))).toBe(true);
  const v = await within((scope) => loadQuoteVersion(scope, q.versionId));
  expect(v).toMatchObject({
    status: 'approved',
    approvedBy: 'agent:sku-auto-send',
    pricing: { autoSend: true },
  });
  expect(v!.lines.every((line) => line.status === 'proposed')).toBe(true);
  const offer = await within(async (scope) => {
    const assignments = await scope.tx
      .select()
      .from(schema.assignments)
      .where(and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.jobId, q.jobId)));
    const bookings = await scope.tx
      .select()
      .from(schema.bookings)
      .where(and(eq(schema.bookings.businessId, scope.businessId), eq(schema.bookings.jobId, q.jobId)));
    expect(assignments).toHaveLength(0);
    expect(bookings).toHaveLength(0);
    const offers = await scope.tx
      .select()
      .from(schema.offers)
      .where(and(eq(schema.offers.businessId, scope.businessId), eq(schema.offers.jobId, q.jobId)));
    expect(offers).toHaveLength(1);
    expect(offers[0]!.response).toBeNull();
    return offers[0]!;
  });
  const delivery = {
    providers,
    publicSiteOrigin: 'https://handy.example.invalid',
    now: at,
    jobId: q.jobId,
    quoteId: q.quoteId,
    versionId: q.versionId,
  };
  expect(await deliverApprovedQuote(db.db, seed.first, delivery)).toBe(true);
  await within(async (scope) => {
    const principal = await loadPrincipal(scope, seed.first.parties.contractor);
    expect(
      await respondToOffer(scope, { offerId: offer.id, response: 'accepted', by: principal! }, at),
    ).toMatchObject({ response: 'accepted', changed: true });
  });
  expect(await deliverApprovedQuote(db.db, seed.first, delivery)).toBe(true);
  await expect(
    approveOrEditQuote(db.db, seed.first, {
      versionId: q.versionId,
      byPartyId: seed.first.parties.contractor,
      edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] },
    }),
  ).rejects.toThrow('fixed-scope');
  const decision = (await within(readLadderDecisions)).find(
    (d) => d.action === SKU_AUTO_SEND_ACTION && d.autonomyLevel === 'auto',
  )!;
  expect(decision.reviewSample).toBe(true);
  expect((await within(readReviewSample)).some((t) => t.caseFileId === decision.caseId)).toBe(true);
  const reviewed = await within((scope) =>
    recordReview(scope, {
      decisionEventId: decision.eventId,
      verdict: 'edited',
      highSeverity: true,
      by: ben(),
    }),
  );
  expect(reviewed.demoted).toBe(true);
  expect(await within((scope) => autonomyLevel(scope, SKU_AUTO_SEND_ACTION, skuSegment(skuId)))).toBe(
    'approve',
  );
  expect(await withBusiness(db.db, seed.second, (scope) => authorizeSkuAutoSend(scope, q.versionId))).toBe(
    false,
  );
});

it('matches only a unique, unqualified active catalogue service name', async () => {
  const matched = await within((scope) =>
    matchCatalogueIntake(scope, [
      { lineId: 'exact', title: 'Replace a tap cartridge' },
      { lineId: 'qualified', title: 'Replace a tap cartridge', detail: 'Also replace the basin' },
      { lineId: 'fuzzy', title: 'Fix a tap' },
    ]),
  );
  expect(matched[0]!.sku?.code).toBe('TAP-CARTRIDGE-01');
  expect(matched[1]!.sku).toBeUndefined();
  expect(matched[2]!.sku).toBeUndefined();
});
