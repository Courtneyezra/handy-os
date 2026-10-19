/**
 * The quote agent's draft through the one price writer (WP5): priced at the handyman's rate card,
 * the date tiers' prices from config, a redraft's diff, the per-line status through the handyman's
 * approval and the customer's answer, a rate-card edit, and no send without an approver. An embedded
 * Postgres; no model is called here (the agent's own tests are in @handy-os/agents).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import { materialsCatalogue, priorAttempt, similarPastQuotes } from './agent-reads';
import { deliverApprovedQuote } from './deliver-quote';
import type { FlexOptions } from './flex-options';
import {
  approveOrEditQuote,
  decideQuoteLines,
  draftAgentQuote,
  QuoteEditRejectedError,
  recordQuoteClarification,
  StaleQuoteVersionError,
  type AgentDraftInput,
} from './price-writer';
import { DEFAULT_FLEX_CONFIG, setQuotingSetting } from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';
import { rateCardFor, setHandymanRateCard } from './rate-cards';

const TEST = systemActor('test');
let t: TestDatabase;
let seeded: SeededBusinesses;
beforeAll(async () => {
  t = await createTestDatabase();
  seeded = await seedTestBusinesses(t.db);
});
afterAll(() => t.close());

async function newJob(business: SeededBusiness, assigned = true): Promise<string> {
  return withBusiness(t.db, business, async (scope) => {
    const objectiveId = randomUUID();
    await scope.tx.insert(schema.objectives).values({
      id: objectiveId,
      businessId: scope.businessId,
      title: 'Dripping tap',
      requestedByPartyId: business.parties.customer,
    });
    await appendEvent(scope, {
      type: 'objective.created',
      actor: TEST,
      subjectId: objectiveId,
      payload: {},
      idempotencyKey: `test:objective:${objectiveId}`,
    });
    const jobId = randomUUID();
    await scope.tx.insert(schema.jobs).values({
      id: jobId,
      businessId: scope.businessId,
      objectiveId,
      customerPartyId: business.parties.customer,
      stage: 'scoping',
    });
    await appendEvent(scope, {
      type: 'job.created',
      actor: TEST,
      subjectId: jobId,
      payload: { objectiveId, stage: 'scoping' },
      idempotencyKey: `test:job:${jobId}`,
      jobId,
    });
    if (assigned) {
      const assignmentId = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id: assignmentId,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: business.parties.contractor,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: TEST,
        subjectId: assignmentId,
        payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
        idempotencyKey: `test:assignment:${assignmentId}`,
        jobId,
      });
    }
    return jobId;
  });
}

const DAYS = {
  pick_a_day: [{ date: '2026-11-09', routeReason: 'Mon 9 Nov: a free day, about 12 minutes from his base' }],
  flex: [
    {
      date: '2026-11-10',
      routeReason: "Tue 10 Nov: 2 jobs already nearby in NG9, adds about 6 minutes' drive",
    },
  ],
  relax: [
    {
      date: '2026-11-12',
      routeReason: "Thu 12 Nov: 3 jobs already nearby in NG9, adds about 4 minutes' drive",
    },
  ],
};

function draftInput(jobId: string, overrides: Partial<AgentDraftInput> = {}): AgentDraftInput {
  return {
    jobId,
    pricedForPartyId: seeded.first.parties.contractor,
    lines: [
      {
        lineKey: 'line-1',
        description: 'Replace the kitchen tap cartridge',
        category: 'plumbing_minor',
        minutes: 90,
        materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
        confidence: 0.85,
        assumptions: ['The isolation valve works'],
      },
    ],
    openQuestions: [
      { question: 'Is there an isolation valve under the sink?', impact: 'high', field: 'isolation_valve' },
    ],
    explanation: 'We will replace the worn cartridge in your kitchen tap.',
    flexDays: DAYS,
    attemptKey: `test:${jobId}:1`,
    ...overrides,
  };
}

async function lineEvents(versionId: string) {
  return withBusiness(t.db, seeded.first, (scope) =>
    scope.tx
      .select({ payload: schema.events.payload })
      .from(schema.events)
      .where(
        and(eq(schema.events.businessId, scope.businessId), eq(schema.events.type, 'quote.line_status_set')),
      ),
  ).then((rows) =>
    rows.filter((r) => (r.payload as { quoteVersionId: string }).quoteVersionId === versionId),
  );
}

describe('the quote agent’s draft', () => {
  it('is priced at his rate card, carries its open questions and each tier’s price and days, and waits for him', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    expect(drafted).toMatchObject({ versionNo: 1, created: true });
    const version = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    ))!;
    // 1.5 hours at £45 and a £8.99 cartridge at 15%: £67.50 + £10.34.
    expect(version).toMatchObject({
      status: 'draft',
      totalPence: 7784,
      labourPence: 6750,
      materialsPence: 1034,
      createdBy: 'agent:quote-agent',
      pricedFor: partyActor(seeded.first.parties.contractor),
      explanation: 'We will replace the worn cartridge in your kitchen tap.',
      diff: null,
    });
    expect(version.openQuestions).toEqual([
      { question: 'Is there an isolation valve under the sink?', impact: 'high', field: 'isolation_valve' },
    ]);
    expect(version.lines.map((l) => [l.lineKey, l.status, l.priceBasis, l.minutes, l.aiMinutes])).toEqual([
      ['line-1', 'proposed', 'rate_card', 90, 90],
    ]);
    const flex = version.flexOptions as FlexOptions;
    expect(flex.tiers.map((o) => [o.tier, o.totalPence, o.discountPence, o.days.length])).toEqual([
      ['pick_a_day', 7784, 0, 1],
      ['flex', 7000, 784, 1],
      ['relax', 6600, 1184, 1],
    ]);
    expect(flex.tiers[1]).toMatchObject({
      label: 'Flex',
      chooser: 'up_to_dates',
      maxDates: 3,
      windowDays: 7,
    });
    expect(flex.tiers[1]!.days[0]!.routeReason).toMatch(/adds about 6 minutes' drive/);
    // He holds the job, so the draft goes to him to approve.
    const queued = await t.admin<{ dedupe_key: string }>(
      'select dedupe_key from queue.jobs where business_id = $1',
      [seeded.first.businessId],
    );
    expect(queued.map((q) => q.dedupe_key)).toContain(`handyman.quote_to_approve:${drafted.versionId}`);

    // The same attempt again writes nothing.
    const again = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    expect(again).toEqual({ ...drafted, created: false });
  });

  it('refuses an item that is not on the price list, and a draft with no lines', async () => {
    const jobId = await newJob(seeded.first);
    const invented = draftInput(jobId, {
      lines: [{ ...draftInput(jobId).lines[0]!, materials: [{ ref: 'sku:NOT-A-REAL-ITEM', quantity: 1 }] }],
    });
    await expect(draftAgentQuote(t.db, seeded.first, invented)).rejects.toBeInstanceOf(
      QuoteEditRejectedError,
    );
    await expect(
      draftAgentQuote(t.db, seeded.first, draftInput(jobId, { lines: [] })),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
  });

  it('tops a small job up to his minimum charge, and prices a handyman with no card at the business default', async () => {
    const jobId = await newJob(seeded.first, false);
    const small = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, {
        pricedForPartyId: null,
        lines: [{ ...draftInput(jobId).lines[0]!, minutes: 30, materials: [] }],
      }),
    );
    const version = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, small.versionId),
    ))!;
    expect(version.totalPence).toBe(6000);
    expect(version.pricedFor).toBeNull();
    expect(version.lines[0]!.adjustmentPence).toBe(3750);
  });

  it('redrafts after his clarification as a new version carrying a diff against the first', async () => {
    const jobId = await newJob(seeded.first);
    const v1 = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    // He answers the draft's question: the answer is kept on the draft and a redraft is queued.
    const other = randomUUID();
    await expect(
      recordQuoteClarification(t.db, seeded.first, { versionId: v1.versionId, byPartyId: other, text: 'No' }),
    ).rejects.toThrow();
    await recordQuoteClarification(t.db, seeded.first, {
      versionId: v1.versionId,
      byPartyId: seeded.first.parties.contractor,
      text: '  There is no isolation valve: fit one. ',
    });
    await expect(
      recordQuoteClarification(t.db, seeded.first, {
        versionId: v1.versionId,
        byPartyId: seeded.first.parties.contractor,
        text: 'Again',
      }),
    ).rejects.toThrow(/already been answered/);
    const queued = await t.admin<{ dedupe_key: string; payload: unknown }>(
      'select dedupe_key, payload from queue.jobs where business_id = $1 and type = $2',
      [seeded.first.businessId, 'quote.redraft'],
    );
    expect(queued.map((q) => q.dedupe_key)).toContain(`quote.redraft:${v1.versionId}`);
    const clarified = await t.admin<{ payload: unknown }>(
      "select payload from events where type = 'quote.clarified' and subject_id = $1",
      [v1.versionId],
    );
    expect(JSON.stringify(clarified)).not.toMatch(/isolation/);
    const prior = await withBusiness(t.db, seeded.first, (scope) => priorAttempt(scope, jobId));
    expect(prior).toMatchObject({
      versionNo: 1,
      clarification: 'There is no isolation valve: fit one.',
      lines: [{ lineKey: 'line-1', hours: 1.5, materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }] }],
    });
    const v2 = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, {
        redraft: true,
        attemptKey: `test:${jobId}:2`,
        lines: [
          { ...draftInput(jobId).lines[0]!, minutes: 105 },
          {
            lineKey: 'line-2',
            description: 'Fit an isolation valve under the sink',
            category: 'plumbing_minor',
            minutes: 15,
            materials: [{ ref: 'sku:MAT-PTFE', quantity: 1 }],
            confidence: 0.9,
            assumptions: [],
          },
        ],
        openQuestions: [],
      }),
    );
    expect(v2.versionNo).toBe(2);
    const [first, second] = await withBusiness(t.db, seeded.first, async (scope) => [
      await loadQuoteVersion(scope, v1.versionId),
      await loadQuoteVersion(scope, v2.versionId),
    ]);
    expect(first!.status).toBe('superseded');
    expect(second!.supersedesVersionId).toBe(v1.versionId);
    expect(second!.diff).toMatchObject({
      fromVersionNo: 1,
      toVersionNo: 2,
      added: [{ lineKey: 'line-2', description: 'Fit an isolation valve under the sink' }],
      removed: [],
      changed: [{ lineKey: 'line-1', minutes: { from: 90, to: 105 } }],
      totalPence: { from: 7784, to: second!.totalPence },
    });
    expect(second!.openQuestions).toEqual([]);
  });

  it('turns every line into his when he approves it, and the customer then answers each line', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, {
        lines: [
          draftInput(jobId).lines[0]!,
          {
            ...draftInput(jobId).lines[0]!,
            lineKey: 'line-2',
            description: 'Reseal round the sink',
            materials: [],
          },
        ],
      }),
    );
    await expect(
      decideQuoteLines(t.db, seeded.first, {
        versionId: drafted.versionId,
        decisions: { 'line-1': 'accepted' },
        by: TEST,
      }),
    ).rejects.toBeInstanceOf(StaleQuoteVersionError);
    // Nothing is sent for a version nobody approved.
    const providers = createFakeProviders();
    expect(
      await deliverApprovedQuote(t.db, seeded.first, {
        providers,
        publicSiteOrigin: 'https://quotes.example.invalid',
        quoteId: drafted.quoteId,
        versionId: drafted.versionId,
        jobId,
      }),
    ).toBe(false);

    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId: drafted.versionId,
      byPartyId: seeded.first.parties.contractor,
    });
    expect(decision.status).toBe('approved');
    const approved = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    ))!;
    expect(approved.lines.map((l) => l.status)).toEqual(['approved_by_handyman', 'approved_by_handyman']);
    expect(await lineEvents(drafted.versionId)).toHaveLength(2);

    const answered = await decideQuoteLines(t.db, seeded.first, {
      versionId: drafted.versionId,
      decisions: { 'line-1': 'accepted', 'line-2': 'declined' },
      by: partyActor(seeded.first.parties.customer),
    });
    expect(answered).toEqual({ accepted: ['line-1'], declined: ['line-2'] });
    expect(await lineEvents(drafted.versionId)).toHaveLength(4);
    await expect(
      decideQuoteLines(t.db, seeded.first, {
        versionId: drafted.versionId,
        decisions: { 'line-2': 'accepted' },
        by: TEST,
      }),
    ).rejects.toThrow(/already declined/);
    await expect(
      decideQuoteLines(t.db, seeded.first, {
        versionId: drafted.versionId,
        decisions: { 'line-9': 'accepted' },
        by: TEST,
      }),
    ).rejects.toThrow(/no line line-9/);
  });

  it('reprices his edit at the same rate card, keeps the tiers’ days and carries a diff', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    const decision = await approveOrEditQuote(t.db, seeded.first, {
      versionId: drafted.versionId,
      byPartyId: seeded.first.parties.contractor,
      edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
    });
    expect(decision.status).toBe('approved');
    const edited = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, decision.versionId),
    ))!;
    // 1.75 hours at £45 and the same cartridge.
    expect(edited.totalPence).toBe(7875 + 1034);
    expect(edited.lines[0]).toMatchObject({ status: 'approved_by_handyman', priceBasis: 'rate_card' });
    expect(edited.diff).toMatchObject({ changed: [{ lineKey: 'line-1', minutes: { from: 90, to: 105 } }] });
    const flex = edited.flexOptions as FlexOptions;
    expect(flex.baseTotalPence).toBe(8909);
    expect(flex.tiers.find((o) => o.tier === 'flex')!.days).toEqual(DAYS.flex);
    expect(edited.pricedFor).toBe(partyActor(seeded.first.parties.contractor));
  });
});

describe('the rate card, the tiers and the agent’s reads', () => {
  it('sets his rates once, records the change, and reads them back', async () => {
    const result = await withBusiness(t.db, seeded.second, async (scope) => {
      const before = await rateCardFor(scope, seeded.second.parties.contractor);
      const set = await setHandymanRateCard(scope, {
        partyId: seeded.second.parties.contractor,
        hourlyPence: 5000,
        minimumChargePence: 5000,
        materialsMarkupBps: 2000,
        by: TEST,
      });
      const same = await setHandymanRateCard(scope, {
        partyId: seeded.second.parties.contractor,
        hourlyPence: 5000,
        minimumChargePence: 5000,
        materialsMarkupBps: 2000,
        by: TEST,
      });
      return { before, set, same, after: await rateCardFor(scope, seeded.second.parties.contractor) };
    });
    expect(result.before.hourlyPence).toBe(4500);
    expect(result.set.changed).toBe(true);
    expect(result.same.changed).toBe(false);
    expect(result.after).toMatchObject({ hourlyPence: 5000, materialsMarkupBps: 2000 });
  });

  it('takes the tiers from the business setting over the repository file, and refuses a tier list without Pick a Day at full price', async () => {
    const jobId = await newJob(seeded.second);
    await withBusiness(t.db, seeded.second, (scope) =>
      setQuotingSetting(
        scope,
        'quoting.flex_tiers',
        {
          ...DEFAULT_FLEX_CONFIG,
          tiers: DEFAULT_FLEX_CONFIG.tiers.map((r) => (r.tier === 'flex' ? { ...r, discountBps: 500 } : r)),
        },
        TEST,
      ),
    );
    await expect(
      withBusiness(t.db, seeded.second, (scope) =>
        setQuotingSetting(
          scope,
          'quoting.flex_tiers',
          { ...DEFAULT_FLEX_CONFIG, tiers: DEFAULT_FLEX_CONFIG.tiers.filter((r) => r.tier !== 'pick_a_day') },
          TEST,
        ),
      ),
    ).rejects.toThrow(/Pick a Day/);
    const drafted = await draftAgentQuote(
      t.db,
      seeded.second,
      draftInput(jobId, {
        pricedForPartyId: seeded.second.parties.contractor,
        attemptKey: `test:${jobId}:s`,
      }),
    );
    const version = (await withBusiness(t.db, seeded.second, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    ))!;
    const flex = (version.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'flex')!;
    expect(flex.discountBps).toBe(500);
  });

  it('reads the price list’s materials and the approved quotes of the category, never another business’s', async () => {
    const [catalogue, past, other] = await withBusiness(t.db, seeded.first, async (scope) => [
      await materialsCatalogue(scope, 'plumbing_minor'),
      await similarPastQuotes(scope, 'plumbing_minor'),
      await similarPastQuotes(scope, 'tv_mounting'),
    ]);
    expect(catalogue[0]).toMatchObject({ ref: 'sku:MAT-PTFE', category: 'plumbing_minor' });
    expect(catalogue.some((c) => c.ref === 'sku:MAT-TAP-CART-35')).toBe(true);
    expect(past.length).toBeGreaterThan(0);
    expect(past[0]!.lines[0]).toMatchObject({ hours: expect.any(Number) });
    expect(JSON.stringify(past)).not.toMatch(/Pence/);
    expect(other).toEqual([]);
  });
});
