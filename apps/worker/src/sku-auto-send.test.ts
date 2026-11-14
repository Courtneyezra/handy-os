import { queueHandlers } from './handlers';
import { createFakeNotifier } from '@handy-os/orchestration/testing';
import {
  quoteWaitFor,
  respondToOffer,
  reviewAcceptedAssignment,
  reportProgress,
  proposeExtraWork,
  acceptExtraWork,
  pendingExtraWork,
} from '@handy-os/orchestration';
import { createFakePaymentProvider } from '@handy-os/money';
import { loadPrincipal } from '@handy-os/identity';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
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
  caseFileOfJob,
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
import {
  authorizeSkuAutoSend,
  approveOrEditQuote,
  draftQuote,
  previewQuoteEdit,
  reissueQuote,
  recordQuoteOpened,
  loadQuoteForJob,
} from '@handy-os/quoting';
import { createFakeModel } from '@handy-os/quoting/testing';
import { loadQuoteVersion } from '@handy-os/quoting';
import { deliverApprovedQuote } from '@handy-os/quoting';
import { createFakeProviders } from '@handy-os/comms/testing';
import { holdSlot, confirmBooking } from '@handy-os/scheduling';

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

it.each(['approved', 'edited'] as const)(
  'defaults off and records an ordinary initial quote as %s',
  async (verdict) => {
    const q = await draft({ assigned: true });
    expect(await within((scope) => authorizeSkuAutoSend(scope, q.versionId, at))).toBe(false);
    expect((await within((scope) => loadQuoteVersion(scope, q.versionId)))?.status).toBe('draft');
    await approveOrEditQuote(db.db, seed.first, {
      versionId: q.versionId,
      byPartyId: seed.first.parties.contractor,
      ...(verdict === 'edited' ? { edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] } } : {}),
    });
    const evidence = await within(readLadderDecisions);
    expect(
      evidence.filter((d) => d.caseId === evidence.at(-1)!.caseId && d.action === SKU_AUTO_SEND_ACTION).at(-1)
        ?.verdict,
    ).toBe(verdict);
    const events = await within((scope) => readJobEvents(scope, q.jobId));
    expect(events!.events.some((e) => e.type === 'quote.auto_send_decided')).toBe(true);
  },
);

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
  // A catalogue draft that did not earn the instant send waits on a handyman like any other.
  expect(
    await within((scope) =>
      quoteWaitFor(scope, { jobId: q.jobId, versionId: q.versionId, covered: true }, at),
    ),
  ).toMatchObject({ promise: 'within_the_hour' });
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

it.each([
  { pricePence: 29_000, refreshedPence: 30_500, enabled: true, eligible: false, reason: 'over_cap' },
  { pricePence: 28_000, refreshedPence: 29_400, enabled: true, eligible: true, reason: null },
  { pricePence: 28_000, refreshedPence: 29_400, enabled: false, eligible: false, reason: 'disabled' },
])(
  'reassesses a $pricePence quote on refresh with enabled=$enabled',
  async ({ pricePence, refreshedPence, enabled, eligible, reason }) => {
    const tiers = await within(async (scope) => {
      const [sku] = await scope.tx
        .select()
        .from(schema.skus)
        .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.id, skuId)));
      await scope.tx
        .update(schema.skus)
        .set({
          tiers: sku!.tiers!.map((tier) => (tier.label === 'Full van load' ? { ...tier, pricePence } : tier)),
        })
        .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.id, skuId)));
      await appendEvent(scope, {
        type: 'sku.added',
        actor: by,
        subjectId: skuId,
        payload: { code: sku!.code, kind: sku!.kind, category: sku!.category },
        idempotencyKey: `test:sku-price:${randomUUID()}`,
      });
      return sku!.tiers;
    });
    try {
      await within((scope) => setSkuAutoSendPolicy(scope, policy, ben()));
      const q = await draft();
      const original = await within((scope) => loadQuoteVersion(scope, q.versionId));
      expect(original).toMatchObject({
        totalPence: pricePence,
        status: 'approved',
        approvedBy: 'agent:sku-auto-send',
      });
      const lock = await within((scope) => recordQuoteOpened(scope, original!, at));
      await within((scope) => setSkuAutoSendPolicy(scope, { ...policy, enabled }, ben()));
      const later = new Date(lock.lockedUntil!.getTime() + 1);
      const refreshed = await reissueQuote(
        db.db,
        seed.first,
        { versionId: q.versionId, by: partyActor(seed.first.parties.customer) },
        later,
      );
      expect(refreshed.totalPence).toBe(refreshedPence);
      const current = await within((scope) => loadQuoteVersion(scope, refreshed.versionId));
      expect(current).toMatchObject({
        status: eligible ? 'approved' : 'draft',
        approvedBy: eligible ? 'agent:sku-auto-send' : null,
      });
      expect((await within((scope) => loadQuoteVersion(scope, q.versionId)))?.status).toBe('superseded');
      const events = await within((scope) => readJobEvents(scope, q.jobId));
      const assessment = events!.events.filter(
        (e) => e.type === 'quote.auto_send_decided' && e.subjectId === refreshed.versionId,
      );
      expect(assessment).toHaveLength(1);
      expect(assessment[0]!.decision).toMatchObject({ eligible, reviewSample: eligible });
      if (reason) expect(assessment[0]!.decision?.reasons).toContain(reason);
      const decisions = await within((scope) =>
        scope.tx
          .select({ payload: schema.events.payload })
          .from(schema.events)
          .where(
            and(
              eq(schema.events.businessId, scope.businessId),
              eq(schema.events.jobId, q.jobId),
              eq(schema.events.type, 'agent.decided'),
            ),
          ),
      );
      expect(decisions.map((row) => row.payload)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: SKU_AUTO_SEND_ACTION,
            autonomy: eligible ? 'auto' : 'approve',
            arguments: expect.objectContaining({ versionId: refreshed.versionId, reviewSample: eligible }),
          }),
        ]),
      );
      const queued = await db.admin(
        "select payload from queue.jobs where business_id=$1 and type='offer.start' and payload->>'versionId'=$2",
        [seed.first.businessId, refreshed.versionId],
      );
      expect(queued).toHaveLength(1);
      if (!eligible)
        expect(
          await deliverApprovedQuote(db.db, seed.first, {
            providers: createFakeProviders(),
            now: later,
            publicSiteOrigin: 'https://handy.example.invalid',
            jobId: q.jobId,
            quoteId: q.quoteId,
            versionId: refreshed.versionId,
          }),
        ).toBe(false);
    } finally {
      await within(async (scope) => {
        await scope.tx
          .update(schema.skus)
          .set({ tiers })
          .where(and(eq(schema.skus.businessId, scope.businessId), eq(schema.skus.id, skuId)));
        await appendEvent(scope, {
          type: 'sku.added',
          actor: by,
          subjectId: skuId,
          payload: { code: 'WASTE-LOAD-01', kind: 'service', category: 'waste_removal' },
          idempotencyKey: `test:sku-restore:${randomUUID()}`,
        });
      });
      await within((scope) => setSkuAutoSendPolicy(scope, policy, ben()));
    }
  },
);

it('auto-sends, accepts fixed work, books, accepts on-site extra work, and demotes on review', async () => {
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
  // The instant path is unchanged by the quote wait: the quote goes straight out, the customer is
  // told nothing about an hour, and nothing is put on the wait's clocks.
  expect(
    await within((scope) =>
      quoteWaitFor(scope, { jobId: q.jobId, versionId: q.versionId, covered: true }, at),
    ),
  ).toBeNull();
  const wire = providers.messaging.sent.map((message) => message.body);
  expect(wire).toHaveLength(1);
  expect(wire[0]).toMatch(/^Your quote is ready: https:\/\/handy\.example\.invalid\//);
  expect(wire[0]).not.toMatch(/within the hour|as soon as it's ready/);
  expect(
    await db.admin(
      "select id from queue.jobs where business_id=$1 and type like 'quote.wait_%' and payload->>'jobId'=$2",
      [seed.first.businessId, q.jobId],
    ),
  ).toEqual([]);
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
  const accepted = await within(async (scope) => {
    const principal = await loadPrincipal(scope, seed.first.parties.contractor);
    const result = await respondToOffer(
      scope,
      { offerId: offer.id, response: 'accepted', by: principal! },
      at,
    );
    expect(result).toMatchObject({ response: 'accepted', changed: true });
    if (result.response !== 'accepted') throw new Error('offer not accepted');
    return result;
  });
  expect(
    await within((scope) =>
      reviewAcceptedAssignment(scope, accepted.assignmentId, new Date('2026-11-04T12:00:00Z')),
    ),
  ).toBe('skipped');
  expect(await deliverApprovedQuote(db.db, seed.first, delivery)).toBe(true);
  await expect(
    approveOrEditQuote(db.db, seed.first, {
      versionId: q.versionId,
      byPartyId: seed.first.parties.contractor,
      edit: { lines: [{ lineKey: 'line_1', minutes: 75 }] },
    }),
  ).rejects.toThrow('fixed-scope');
  const originalCaseId = (await within((scope) => caseFileOfJob(scope, q.jobId)))!.file.id;
  const originalEvidence = (await within(readLadderDecisions)).filter(
    (d) => d.action === SKU_AUTO_SEND_ACTION && d.segment === skuSegment(skuId),
  );
  expect(
    originalEvidence.find((d) => d.caseId === originalCaseId && d.autonomyLevel === 'auto')?.verdict,
  ).toBe('unreviewed');
  expect(await within((scope) => autonomyLevel(scope, SKU_AUTO_SEND_ACTION, skuSegment(skuId)))).toBe('auto');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
  try {
    const bookingId = await within(async (scope) => {
      const held = await holdSlot(
        scope,
        {
          jobId: q.jobId,
          contractorPartyId: seed.first.parties.contractor,
          day: '2026-11-09',
          slot: 'am',
          minutes: 90,
          by,
        },
        at,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by }, at);
      const [job] = await scope.tx
        .select({ stage: schema.jobs.stage })
        .from(schema.jobs)
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, q.jobId)));
      await scope.tx
        .update(schema.jobs)
        .set({ stage: 'scheduled', propertyId: seed.first.propertyId })
        .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, q.jobId)));
      await appendEvent(scope, {
        type: 'job.stage_changed',
        actor: by,
        subjectId: q.jobId,
        jobId: q.jobId,
        payload: { from: job!.stage, to: 'scheduled' },
        idempotencyKey: `test:scheduled:${q.jobId}`,
      });
      return held.bookingId;
    });
    const notices = {
      providers,
      now: () => at,
      quoteLinkUrl: (token: string) => `https://handy.example.invalid/q/${token}`,
    };
    const handyman = { jobId: q.jobId, byPartyId: seed.first.parties.contractor };
    await reportProgress(db.db, seed.first, { ...handyman, step: 'on_my_way' }, notices);
    await reportProgress(db.db, seed.first, { ...handyman, step: 'arrived' }, notices);
    const edit = {
      lines: [
        {
          lineKey: 'extra-preview',
          add: { title: 'Board over the hole', category: 'general_fixing' as const, minutes: 20 },
        },
      ],
    };
    await expect(
      previewQuoteEdit(db.db, seed.first, { versionId: q.versionId, byPartyId: handyman.byPartyId, edit }),
    ).rejects.toThrow('fixed-scope');
    expect(
      await previewQuoteEdit(db.db, seed.first, {
        versionId: q.versionId,
        byPartyId: handyman.byPartyId,
        kind: 'extra_work',
        edit,
      }),
    ).toMatchObject({ status: 'offered', payPence: expect.any(Number) });
    const proposed = await proposeExtraWork(
      db.db,
      seed.first,
      { ...handyman, line: { title: 'Board over the hole', category: 'general_fixing', minutes: 20 } },
      notices,
    );
    expect(proposed.status).toBe('proposed');
    expect(
      (await within(readLadderDecisions)).filter(
        (d) => d.action === SKU_AUTO_SEND_ACTION && d.segment === skuSegment(skuId),
      ),
    ).toEqual(originalEvidence);
    expect(await within((scope) => autonomyLevel(scope, SKU_AUTO_SEND_ACTION, skuSegment(skuId)))).toBe(
      'auto',
    );
    const pending = await within((scope) => loadQuoteForJob(scope, q.jobId));
    expect(pending?.current?.id).toBe(q.versionId);
    const offeredExtra = await within((scope) => pendingExtraWork(scope, q.jobId));
    expect(offeredExtra?.version.status).toBe('offered');
    const acceptedExtra = await acceptExtraWork(
      db.db,
      seed.first,
      { jobId: q.jobId, byPartyId: seed.first.parties.customer, extraWorkId: proposed.extraWorkId },
      notices,
    );
    expect(acceptedExtra).toMatchObject({ status: 'accepted', extraWorkId: proposed.extraWorkId });
    expect(
      (await within(readLadderDecisions)).filter(
        (d) => d.action === SKU_AUTO_SEND_ACTION && d.segment === skuSegment(skuId),
      ),
    ).toEqual(originalEvidence);
    expect(await within((scope) => autonomyLevel(scope, SKU_AUTO_SEND_ACTION, skuSegment(skuId)))).toBe(
      'auto',
    );
    const standing = await within((scope) => loadQuoteForJob(scope, q.jobId));
    expect(standing?.current).toMatchObject({ status: 'approved', id: offeredExtra?.version.id });
    expect(standing!.current!.totalPence).toBeGreaterThan(v!.totalPence);
    const [booking] = await within((scope) =>
      scope.tx
        .select()
        .from(schema.bookings)
        .where(and(eq(schema.bookings.businessId, scope.businessId), eq(schema.bookings.id, bookingId))),
    );
    expect(booking!.minutes).toBeGreaterThan(90);
    const tasks = await within((scope) =>
      scope.tx
        .select()
        .from(schema.tasks)
        .where(and(eq(schema.tasks.businessId, scope.businessId), eq(schema.tasks.jobId, q.jobId))),
    );
    expect(tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: acceptedExtra.taskId, title: 'Board over the hole' }),
      ]),
    );
  } finally {
    vi.useRealTimers();
  }
  const decision = (await within(readLadderDecisions)).find(
    (d) => d.caseId === originalCaseId && d.action === SKU_AUTO_SEND_ACTION && d.autonomyLevel === 'auto',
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
