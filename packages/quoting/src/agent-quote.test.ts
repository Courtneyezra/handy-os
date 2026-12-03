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
import { openException, resolveException, transitionJobStage } from '@handy-os/desk';
import { contributionSales, loadVatAccounting, pricedLine } from '@handy-os/money';
import { replayPriceFactors, type PriceFactorBasis } from '@handy-os/domain';
import { setTypedDay } from '@handy-os/scheduling';
import { materialsCatalogue, priorAttempt, similarPastQuotes } from './agent-reads';
import { deliverApprovedQuote } from './deliver-quote';
import type { FlexOptions } from './flex-options';
import {
  approveOrEditQuote,
  decideHeldQuote,
  previewQuoteEdit,
  draftAgentQuote,
  reissueQuote,
  retainQuoteFlexDays,
  setQuoteFlexDays,
  QuoteEditRejectedError,
  recordQuoteClarification,
  sendQuoteBack,
  flagVisitNeeded,
  revisableVersion,
  withdrawRevision,
  StaleQuoteVersionError,
  type AgentDraftInput,
} from './price-writer';
import {
  DEFAULT_FLEX_CONFIG,
  QuotingSettingError,
  setQuotingSetting,
  loadPriceFactors,
} from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';
import { rateCardFor, setHandymanRateCard } from './rate-cards';
import { payOf } from './pay';
import {
  DEFAULT_COST_ASSUMPTIONS,
  setCostAssumptions,
  loadCostAssumptions,
  QuoteEconomicsError,
  type PreparedEconomics,
} from './economics';
import { quoteLinkStandingOf, recordQuoteOpened } from './quote-links';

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
  it('rolls back a draft when its transactional receipt cannot be stored', async () => {
    const jobId = await newJob(seeded.first);
    const input = draftInput(jobId);
    await expect(
      draftAgentQuote(t.db, seeded.first, input, new Date(), undefined, async () => {
        throw new Error('receipt conflict');
      }),
    ).rejects.toThrow('receipt conflict');
    const { storedAgentDraft } = await import('./price-writer');
    expect(
      await withBusiness(t.db, seeded.first, (scope) =>
        storedAgentDraft(scope, { jobId, attemptKey: input.attemptKey }),
      ),
    ).toBeNull();
    const drafted = await draftAgentQuote(t.db, seeded.first, input);
    expect(drafted).toMatchObject({ created: true, versionNo: 1 });
  });

  it('is priced at his rate card, carries its open questions and each tier’s price and days, and waits for him', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    expect(drafted).toMatchObject({ versionNo: 1, created: true });
    const version = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    ))!;
    // 1.5 hours at plumbing's £77 and a £8.99 cartridge at 27%: £115.50 + £11.42, to the pound.
    expect(version).toMatchObject({
      status: 'draft',
      totalPence: 12700,
      labourPence: 11550,
      materialsPence: 1142,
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
      // Priority: 20% of the £115.50 labour, £23.10, within its £20 least and £60 most: £23 more,
      // to the pound. Its days are the diary's when the customer looks, not the route's.
      ['priority', 15000, 0, 0],
      ['pick_a_day', 12700, 0, 1],
      // The discount is on the £115.50 of labour only, at the published depths whatever the diary
      // (the tier-capacity hook is off by default): Flex 10% and Relax 15%, £11.55 and £17.33 off,
      // to the pound.
      ['flex', 11500, 1200, 1],
      ['relax', 11000, 1700, 1],
    ]);
    expect(flex.tiers[0]).toMatchObject({ premiumPence: 2300, premiumLabel: '+20% on labour' });
    expect(flex.tiers[2]).toMatchObject({
      label: 'Flex',
      chooser: 'up_to_dates',
      maxDates: 3,
      windowDays: 14,
    });
    expect(flex.tiers[2]!.days[0]!.routeReason).toMatch(/adds about 6 minutes' drive/);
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
    expect(version.totalPence).toBe(10200);
    expect(version.pricedFor).toBeNull();
    // Half an hour of plumbing is raised to plumbing's £102 minimum by the category floor first.
    expect(version.lines[0]!).toMatchObject({ labourPence: 10200, adjustmentPence: 0 });
    // With no card of his own, and none stored for the business, he is paid by EVE's tiers.
    expect((version.pricing as { payTiers?: { version: number } }).payTiers?.version).toBe(1);
    expect((version.pricing as { payRateCard?: unknown }).payRateCard).toBeUndefined();
  });

  it('sends a draft back in his words: what is wrong, on which line or the whole quote', async () => {
    const lineJob = await newJob(seeded.first);
    const onLine = await draftAgentQuote(t.db, seeded.first, draftInput(lineJob));
    const line = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, onLine.versionId),
    ))!.lines[0]!;
    await expect(
      sendQuoteBack(t.db, seeded.first, {
        versionId: onLine.versionId,
        byPartyId: seeded.first.parties.contractor,
        reason: 'missing_work',
        lineKey: 'not_a_line',
        note: 'The waste too.',
      }),
    ).rejects.toThrow(QuoteEditRejectedError);
    await sendQuoteBack(t.db, seeded.first, {
      versionId: onLine.versionId,
      byPartyId: seeded.first.parties.contractor,
      reason: 'missing_work',
      lineKey: line.lineKey,
      note: ' The waste needs resealing too. ',
    });
    const wholeJob = await newJob(seeded.first);
    const whole = await draftAgentQuote(t.db, seeded.first, draftInput(wholeJob));
    await sendQuoteBack(t.db, seeded.first, {
      versionId: whole.versionId,
      byPartyId: seeded.first.parties.contractor,
      reason: 'wrong_assumption',
      note: 'The wall is plasterboard.',
    });
    const notes = await t.admin<{ id: string; clarification: string }>(
      'select id, clarification from quote_versions where business_id = $1 and id = any($2)',
      [seeded.first.businessId, [onLine.versionId, whole.versionId]],
    );
    expect(Object.fromEntries(notes.map((row) => [row.id, row.clarification]))).toEqual({
      [onLine.versionId]: `Work is missing. Line "${line.description}": The waste needs resealing too.`,
      [whole.versionId]: 'An assumption is wrong. The whole quote: The wall is plasterboard.',
    });
  });

  it('puts a job he must see first on Ben’s queue, and his own decision waits for Ben', async () => {
    const jobId = await newJob(seeded.first);
    const draft = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    const lineKey = draftInput(jobId).lines[0]!.lineKey;
    const handyman = seeded.first.parties.contractor;
    await expect(
      flagVisitNeeded(t.db, seeded.first, {
        versionId: draft.versionId,
        byPartyId: handyman,
        why: 'needs_measuring',
        lineKey: 'not_a_line',
      }),
    ).rejects.toThrow(QuoteEditRejectedError);
    const flagged = await flagVisitNeeded(t.db, seeded.first, {
      versionId: draft.versionId,
      byPartyId: handyman,
      why: 'extent_unknown',
      lineKey,
    });
    expect(flagged).toEqual({ jobId, key: `visit_needed:${jobId}` });
    // The same job flagged again is the same card.
    await flagVisitNeeded(t.db, seeded.first, {
      versionId: draft.versionId,
      byPartyId: handyman,
      why: 'other',
    });
    const card = await withBusiness(t.db, seeded.first, (scope) => openException(scope, flagged.key));
    expect(card).toMatchObject({
      kind: 'held',
      reason: 'visit_needed',
      jobId,
      context: { visit: { quoteVersionId: draft.versionId, lineKey, why: 'extent_unknown' } },
    });
    const cards = await t.admin<{ n: number }>(
      'select count(*)::int as n from exceptions where business_id = $1 and public_key = $2',
      [seeded.first.businessId, flagged.key],
    );
    expect(cards[0]!.n).toBe(1);
    await expect(
      approveOrEditQuote(t.db, seeded.first, { versionId: draft.versionId, byPartyId: handyman }),
    ).rejects.toThrow(/visit/);
    await withBusiness(t.db, seeded.first, (scope) =>
      resolveException(scope, {
        key: flagged.key,
        resolution: 'cleared',
        by: partyActor(seeded.first.parties.operator),
        note: 'Rang the customer: quote it as it is.',
      }),
    );
    const approved = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draft.versionId,
      byPartyId: handyman,
    });
    expect(approved.status).toBe('approved');
    await expect(
      flagVisitNeeded(t.db, seeded.first, { versionId: draft.versionId, byPartyId: handyman, why: 'other' }),
    ).rejects.toThrow(StaleQuoteVersionError);
  });

  it('lets Ben decide a draft the handyman flagged for a visit', async () => {
    const jobId = await newJob(seeded.first);
    const draft = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    await flagVisitNeeded(t.db, seeded.first, {
      versionId: draft.versionId,
      byPartyId: seeded.first.parties.contractor,
      why: 'access_unknown',
    });
    const approved = await approveOrEditQuote(t.db, seeded.first, {
      versionId: draft.versionId,
      byPartyId: seeded.first.parties.operator,
    });
    expect(approved.status).toBe('approved');
  });

  // The captain's choice at review: a mount keeps its £120, its cable time is charged on top.
  it('keeps a mount’s extra time charged on top when he changes the line’s time', async () => {
    // The other business: a later test counts the first's approved TV quotes.
    const business = seeded.second;
    const jobId = await newJob(business);
    const draft = await draftAgentQuote(
      t.db,
      business,
      draftInput(jobId, {
        pricedForPartyId: business.parties.contractor,
        lines: [
          {
            lineKey: 'line-1',
            description: 'Wall mount a TV; hide the cables',
            category: 'tv_mounting',
            minutes: 90,
            extraMinutes: 30,
            materials: [],
            confidence: 0.9,
            assumptions: [],
          },
        ],
        openQuestions: [],
      }),
    );
    const first = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, draft.versionId));
    // £120 for the hour of mounting and £33.50 of cables, in whole pounds.
    expect(first?.totalPence).toBe(15_400);
    const approved = await approveOrEditQuote(t.db, business, {
      versionId: draft.versionId,
      byPartyId: business.parties.contractor,
      edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
    });
    // 75 minutes of mounting is £83.75, still held at £120; without the extras 105 minutes is £120.
    expect(approved.totalPence).toBe(15_400);
    const prior = await withBusiness(t.db, business, (scope) => priorAttempt(scope, jobId));
    expect(prior?.lines[0]).toMatchObject({ extraMinutes: 30 });
  });

  // The same choice where the quote offers two mounts, the customer keeping one (either-or lines).
  it('keeps an either-or mount’s extra time charged on top through his approval and a redraft', async () => {
    const business = seeded.second;
    const jobId = await newJob(business);
    const mount = (lineKey: string, description: string) => ({
      lineKey,
      description,
      category: 'tv_mounting' as const,
      minutes: 90,
      extraMinutes: 30,
      materials: [],
      confidence: 0.9,
      assumptions: [],
    });
    const draft = await draftAgentQuote(
      t.db,
      business,
      draftInput(jobId, {
        pricedForPartyId: business.parties.contractor,
        lines: [
          mount('line-1', 'Wall mount a TV; hide the cables'),
          {
            ...mount('line-2', 'Wall mount a TV on a tilting arm; hide the cables'),
            insteadOf: 'line-1',
          },
        ],
        openQuestions: [],
      }),
    );
    const read = () => withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, draft.versionId));
    // As above: £120 for the hour of mounting and £33.50 of cables, in whole pounds.
    expect((await read())?.alternatives.map((line) => line.linePence)).toEqual([15_400]);
    const approved = await approveOrEditQuote(t.db, business, {
      versionId: draft.versionId,
      byPartyId: business.parties.contractor,
      edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
    });
    const next = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, approved.versionId));
    expect(next?.alternatives.map((line) => line.linePence)).toEqual([15_400]);
    const prior = await withBusiness(t.db, business, (scope) => priorAttempt(scope, jobId));
    expect(prior?.lines.map((line) => [line.lineKey, line.extraMinutes])).toEqual([
      ['line-1', 30],
      ['line-2', 30],
    ]);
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
    for (const edit of [undefined, { lines: [{ lineKey: 'line-1', minutes: 105 }] }]) {
      const input = {
        versionId: v1.versionId,
        byPartyId: seeded.first.parties.contractor,
        edit,
      };
      await expect(previewQuoteEdit(t.db, seeded.first, input)).rejects.toThrow(QuoteEditRejectedError);
      await expect(approveOrEditQuote(t.db, seeded.first, input)).rejects.toThrow(QuoteEditRejectedError);
    }
    const pending = await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, v1.versionId));
    expect(pending?.status).toBe('draft');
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
        sourceVersionId: v1.versionId,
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
    const retry = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, {
        sourceVersionId: v1.versionId,
        attemptKey: `test:${jobId}:2`,
      }),
    );
    expect(retry).toEqual({ ...v2, created: false });
    await expect(
      draftAgentQuote(
        t.db,
        seeded.first,
        draftInput(jobId, {
          sourceVersionId: v1.versionId,
          attemptKey: `test:${jobId}:stale`,
        }),
      ),
    ).rejects.toBeInstanceOf(StaleQuoteVersionError);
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
      totalPence: { from: 12700, to: second!.totalPence },
    });
    expect(second!.openQuestions).toEqual([]);
  });

  it('keeps the price and pays the actual assignee at his own card on an unchanged approval', async () => {
    const jobId = await newJob(seeded.first);
    const now = new Date('2026-11-04T10:00:00Z');
    const drafted = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, {
        pricedForPartyId: seeded.first.parties.vatContractor,
        flexDays: { flex: [{ date: '2026-11-05', routeReason: 'The first handyman’s day' }] },
      }),
    );
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setTypedDay(
        scope,
        { partyId: seeded.first.parties.contractor, day: '2026-11-05', isAvailable: false, by: TEST },
        now,
      );
      await setTypedDay(
        scope,
        { partyId: seeded.first.parties.contractor, day: '2026-11-06', isAvailable: true, by: TEST },
        now,
      );
    });
    await withBusiness(t.db, seeded.first, (scope) =>
      setHandymanRateCard(scope, {
        partyId: seeded.first.parties.contractor,
        hourlyPence: 2000,
        minimumChargePence: 6000,
        materialsMarkupBps: 2000,
        by: TEST,
      }),
    );
    try {
      const input = { versionId: drafted.versionId, byPartyId: seeded.first.parties.contractor };
      const preview = await previewQuoteEdit(t.db, seeded.first, input);
      const decision = await approveOrEditQuote(t.db, seeded.first, input, new Date('2026-11-04T10:00:00Z'));
      const version = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, decision.versionId),
      ))!;
      expect(version.id).not.toBe(drafted.versionId);
      // The price is Handy's card, the same whoever does the work; his own card is his pay (C5a).
      expect(version.totalPence).toBe(12700);
      expect(version.pricedFor).toBe(partyActor(seeded.first.parties.contractor));
      expect((version.pricing as { payRateCard: { hourlyPence: number } }).payRateCard.hourlyPence).toBe(
        2000,
      );
      expect(preview.status).toBe('approved');
      // 90 minutes at his own £20 an hour; a viable pay basis independent of the customer price.
      expect(preview.payPence).toBe(3000);
      expect(preview.payPence).toBe(payOf(version, 0));
      const days = (version.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'flex')!.days;
      expect(days.some((d) => d.date === '2026-11-05')).toBe(false);
      expect(days).toEqual([]);
      const queued = await t.admin<{ payload: { versionId: string } }>(
        "select payload from queue.jobs where business_id = $1 and type = 'quote.refresh_flex' and payload->>'versionId' = $2",
        [seeded.first.businessId, version.id],
      );
      expect(queued).toEqual([{ payload: { versionId: version.id } }]);
    } finally {
      await withBusiness(t.db, seeded.first, (scope) =>
        setHandymanRateCard(scope, {
          partyId: seeded.first.parties.contractor,
          hourlyPence: 1000,
          minimumChargePence: 6000,
          materialsMarkupBps: 1500,
          by: TEST,
        }),
      );
    }
  });

  it('keeps the price of held approvals and extra-work offers after reassignment, and moves his pay', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setHandymanRateCard(scope, {
        partyId: seeded.first.parties.vatContractor,
        hourlyPence: 2000,
        minimumChargePence: 6000,
        materialsMarkupBps: 2000,
        by: TEST,
      }),
    );
    for (const extra of [false, true]) {
      const jobId = await newJob(seeded.first);
      const draft = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
      if (extra)
        await approveOrEditQuote(t.db, seeded.first, {
          versionId: draft.versionId,
          byPartyId: seeded.first.parties.contractor,
        });
      const held = await approveOrEditQuote(t.db, seeded.first, {
        versionId: draft.versionId,
        byPartyId: seeded.first.parties.contractor,
        ...(extra ? { kind: 'extra_work' as const } : {}),
        edit: { lines: [{ lineKey: 'line-1', minutes: 120 }] },
        sentToOperator: ['line-1'],
      });
      expect(held.status).toBe('held');
      await withBusiness(t.db, seeded.first, async (scope) => {
        const released = await scope.tx
          .update(schema.assignments)
          .set({ releasedAt: new Date(), releasedReason: 'Reassigned for the quote review' })
          .where(
            and(eq(schema.assignments.businessId, scope.businessId), eq(schema.assignments.jobId, jobId)),
          )
          .returning({ id: schema.assignments.id });
        for (const row of released)
          await appendEvent(scope, {
            type: 'assignment.released',
            actor: TEST,
            subjectId: row.id,
            payload: {},
            idempotencyKey: `test:release:${row.id}`,
            jobId,
          });
        const id = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: seeded.first.parties.vatContractor,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: TEST,
          subjectId: id,
          payload: { jobId, contractorPartyId: seeded.first.parties.vatContractor, role: 'lead' },
          idempotencyKey: `test:assignment:${id}`,
          jobId,
        });
      });
      const decision = await decideHeldQuote(t.db, seeded.first, {
        versionId: held.versionId,
        byPartyId: seeded.first.parties.operator,
        decision: 'approve',
      });
      const version = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, decision.versionId),
      ))!;
      expect(version.id).not.toBe(held.versionId);
      expect(version.status).toBe(extra ? 'offered' : 'approved');
      expect(version.pricedFor).toBe(partyActor(seeded.first.parties.vatContractor));
      // Two hours at Handy's £77 for plumbing and the cartridge at its 27%, £165.42, to the pound:
      // the new handyman's card is his pay only.
      expect(version.totalPence).toBe(16500);
      expect((version.pricing as { payRateCard: { hourlyPence: number } }).payRateCard.hourlyPence).toBe(
        2000,
      );
      const predecessor = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, held.versionId),
      ))!;
      expect(predecessor.status).toBe('superseded');
      const standing = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, draft.versionId),
      ))!;
      expect(standing.status).toBe(extra ? 'approved' : 'superseded');
    }
  });

  it('refreshes edited and held Flex days when a half-day job becomes a full-day job', async () => {
    const now = new Date('2026-11-04T10:01:00Z');
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setTypedDay(
        scope,
        {
          partyId: seeded.first.parties.contractor,
          day: '2026-11-05',
          isAvailable: true,
          startTime: '09:00',
          endTime: '13:00',
          by: TEST,
        },
        now,
      );
      await setTypedDay(
        scope,
        { partyId: seeded.first.parties.contractor, day: '2026-11-06', isAvailable: true, by: TEST },
        now,
      );
    });
    for (const minutes of [270, 360]) {
      const jobId = await newJob(seeded.first);
      const drafted = await draftAgentQuote(
        t.db,
        seeded.first,
        draftInput(jobId, {
          lines: [{ ...draftInput(jobId).lines[0]!, minutes: 240 }],
          flexDays: {
            flex: [
              { date: '2026-11-05', slot: 'am', routeReason: 'A free morning' },
              { date: '2026-11-06', slot: 'full_day', routeReason: 'A nearby route' },
            ],
          },
        }),
        now,
      );
      const decision = await approveOrEditQuote(
        t.db,
        seeded.first,
        {
          versionId: drafted.versionId,
          byPartyId: seeded.first.parties.contractor,
          edit: { lines: [{ lineKey: 'line-1', minutes }] },
          // The longer one he passes to Ben; the time alone would leave it his.
          ...(minutes === 360 ? { sentToOperator: ['line-1'] } : {}),
        },
        now,
      );
      expect(decision.status).toBe(minutes === 270 ? 'approved' : 'held');
      const edited = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, decision.versionId),
      ))!;
      const days = (edited.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'flex')!.days;
      expect(days.some((d) => d.date === '2026-11-05')).toBe(false);
      expect(days).toContainEqual(expect.objectContaining({ date: '2026-11-06', slot: 'full_day' }));
      if (decision.status === 'held') {
        const accepted = await decideHeldQuote(t.db, seeded.first, {
          versionId: decision.versionId,
          byPartyId: seeded.first.parties.operator,
          decision: 'approve',
        });
        const approved = (await withBusiness(t.db, seeded.first, (scope) =>
          loadQuoteVersion(scope, accepted.versionId),
        ))!;
        expect(approved.status).toBe('approved');
        const standingRefresh = await t.admin<{ payload: { versionId: string } }>(
          'select payload from queue.jobs where business_id = $1 and dedupe_key = $2',
          [seeded.first.businessId, `quote.flex_refresh:${approved.id}:approved`],
        );
        expect(standingRefresh).toEqual([{ payload: { versionId: approved.id } }]);
        expect((approved.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'flex')!.days).toEqual(
          days,
        );
      }
    }
  });

  it('preserves legacy tier prices on date refresh and the whole-price basis in successors', async () => {
    const now = new Date('2026-11-04T10:00:00Z');
    const jobId = await newJob(seeded.first);
    const draft = await draftAgentQuote(t.db, seeded.first, draftInput(jobId), now);
    const legacy = await withBusiness(t.db, seeded.first, async (scope) => {
      const version = (await loadQuoteVersion(scope, draft.versionId))!;
      const stored = version.flexOptions as FlexOptions;
      const options = {
        baseTotalPence: 106000,
        tiers: stored.tiers.map((tier) => {
          const rest: Partial<typeof tier> = { ...tier };
          delete rest.discountBasis;
          delete rest.discountLabel;
          const discountPence = Math.round((106000 * tier.discountBps) / 10000);
          const totalPence = discountPence ? Math.round((106000 - discountPence) / 100) * 100 : 106000;
          return {
            ...rest,
            totalPence,
            discountPence: 106000 - totalPence,
            depositPence: totalPence,
          };
        }),
      };
      return {
        options,
        minutes: version.lines.reduce((sum, line) => sum + line.minutes + line.allowanceMinutes, 0),
      };
    });
    // Admin fixture setup must run outside PGlite's active business transaction.
    await t.admin('SET session_replication_role = replica');
    try {
      await t.admin(
        `UPDATE quote_versions
         SET total_pence = 106000, labour_pence = 6000, materials_pence = 100000,
             flex_options = $3::jsonb
         WHERE business_id = $1 AND id = $2`,
        [seeded.first.businessId, draft.versionId, JSON.stringify(legacy.options)],
      );
    } finally {
      await t.admin('SET session_replication_role = origin');
    }
    const days = { flex: [{ date: '2026-11-10', slot: 'am', routeReason: 'Updated route' }] };
    await withBusiness(t.db, seeded.first, (scope) =>
      setTypedDay(
        scope,
        { partyId: seeded.first.parties.contractor, day: '2026-11-10', isAvailable: true, by: TEST },
        now,
      ),
    );
    const refresh = {
      versionId: draft.versionId,
      pricedFor: partyActor(seeded.first.parties.contractor),
      minutes: legacy.minutes,
      days,
    };
    expect(await setQuoteFlexDays(t.db, seeded.first, refresh, now)).toBe(true);
    expect(
      await retainQuoteFlexDays(
        t.db,
        seeded.first,
        { ...refresh, days: { flex: [{ ...days.flex[0]!, slot: 'pm' }] } },
        now,
      ),
    ).toBe(true);
    const refreshed = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, draft.versionId),
    ))!;
    const options = refreshed.flexOptions as FlexOptions;
    expect(options.tiers.map(({ days: _days, ...tier }) => tier)).toEqual(
      legacy.options.tiers.map(({ days: _days, ...tier }) => tier),
    );
    expect(options.baseTotalPence).toBe(106000);
    // The legacy price at the stored discount: Flex's published 10% of the whole £1,060.
    expect(options.tiers.find((tier) => tier.tier === 'flex')!.totalPence).toBe(95400);
    expect(options.tiers.find((tier) => tier.tier === 'flex')!.days).toEqual([
      { ...days.flex[0]!, slot: 'pm' },
    ]);
    const edited = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId: draft.versionId,
        byPartyId: seeded.first.parties.contractor,
        edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
      },
      now,
    );
    const successor = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, edited.versionId),
    ))!;
    const assertWholePrice = (version: typeof successor) => {
      const flex = (version.flexOptions as FlexOptions).tiers.find((tier) => tier.tier === 'flex')!;
      expect(flex.discountBasis).toBe('total');
      // On the whole price, at Flex's published 10%.
      expect(flex.discountLabel).toBe('−10%');
      expect(flex.totalPence).toBe(
        Math.round((version.totalPence - Math.round(version.totalPence * 0.1)) / 100) * 100,
      );
    };
    assertWholePrice(successor);
    const extra = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId: successor.id,
        byPartyId: seeded.first.parties.contractor,
        kind: 'extra_work',
        edit: {
          lines: [
            { lineKey: 'extra-shelf', add: { title: 'Fit a shelf', category: 'shelving', minutes: 30 } },
          ],
        },
      },
      now,
    );
    assertWholePrice(
      (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, extra.versionId)))!,
    );
    await withBusiness(t.db, seeded.first, (scope) => recordQuoteOpened(scope, successor, now));
    const reissued = await reissueQuote(
      t.db,
      seeded.first,
      { versionId: successor.id, by: TEST },
      new Date(now.getTime() + 49 * 3600000),
    );
    assertWholePrice(
      (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, reissued.versionId)))!,
    );
  });

  it('carries agent metadata and tier prices through first reissue and renewal', async () => {
    const jobId = await newJob(seeded.first);
    const offered = [
      { date: '2026-11-12', routeReason: 'Adds two minutes to the route' },
      { date: '2026-11-05', routeReason: 'The original nearby day' },
      { date: '2026-11-10', routeReason: 'Adds twenty minutes to the route' },
      { date: '2026-11-07', routeReason: 'A nearby weekend route' },
      { date: '2026-11-11', routeReason: 'A route that later becomes unavailable' },
    ];
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const day of offered)
        await setTypedDay(
          scope,
          {
            partyId: seeded.first.parties.contractor,
            day: day.date,
            isAvailable: true,
            by: TEST,
          },
          new Date('2026-11-04T10:03:00Z'),
        );
    });
    const draft = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, {
        flexDays: { pick_a_day: offered, flex: offered, relax: offered },
      }),
    );
    await approveOrEditQuote(t.db, seeded.first, {
      versionId: draft.versionId,
      byPartyId: seeded.first.parties.contractor,
    });
    let previous = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, draft.versionId),
    ))!;
    let opened = new Date('2026-11-04T10:00:00Z');
    for (const kind of ['uplift', 'renewal']) {
      await withBusiness(t.db, seeded.first, async (scope) => {
        await recordQuoteOpened(scope, previous, opened);
        if (kind === 'renewal')
          await setTypedDay(
            scope,
            {
              partyId: seeded.first.parties.contractor,
              day: '2026-11-11',
              isAvailable: false,
              by: TEST,
            },
            opened,
          );
      });
      const next = await reissueQuote(
        t.db,
        seeded.first,
        { versionId: previous.id, by: TEST },
        new Date(opened.getTime() + 49 * 3600000),
      );
      const version = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, next.versionId),
      ))!;
      const refresh = await t.admin<{ payload: { versionId: string } }>(
        "select payload from queue.jobs where business_id = $1 and type = 'quote.flex_refresh' and payload->>'versionId' = $2",
        [seeded.first.businessId, next.versionId],
      );
      expect(refresh).toEqual([{ payload: { versionId: next.versionId } }]);
      expect(next.kind).toBe(kind);
      expect(version).toMatchObject({
        openQuestions: previous.openQuestions,
        explanation: previous.explanation,
        pricedFor: previous.pricedFor,
      });
      expect(version.diff).toMatchObject({
        fromVersionNo: previous.versionNo,
        toVersionNo: version.versionNo,
        totalPence: { from: previous.totalPence, to: version.totalPence },
        added: [],
        removed: [],
      });
      const options = version.flexOptions as FlexOptions;
      expect(options.baseTotalPence).toBe(version.totalPence);
      const surviving =
        kind === 'uplift' ? [offered[0], offered[2], offered[3], offered[4]] : [offered[0], offered[2]];
      expect(options.tiers.map((o) => o.days)).toEqual([[], surviving, surviving, surviving]);
      expect(options.tiers.find((o) => o.tier === 'pick_a_day')!.totalPence).toBe(version.totalPence);
      // Flex is its published 10% off the labour only: the total less the materials.
      expect(options.tiers.find((o) => o.tier === 'flex')!.totalPence).toBe(
        Math.round(
          (version.totalPence - Math.round((version.totalPence - version.materialsPence) * 0.1)) / 100,
        ) * 100,
      );
      expect(version.lines.reduce((sum, l) => sum + l.linePence, 0)).toBe(version.totalPence);
      previous = version;
      opened = new Date(opened.getTime() + 50 * 3600000);
    }
  });

  it('marks every line approved when the handyman approves it', async () => {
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
  });

  it('refreshes the standing version after a newer held edit is declined', async () => {
    const now = new Date('2026-11-04T10:00:00Z');
    const jobId = await newJob(seeded.first);
    const inherited = [{ date: '2026-11-10', slot: 'am', routeReason: 'Standing route reason' }];
    const draft = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, { flexDays: { flex: inherited } }),
      now,
    );
    const approved = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId: draft.versionId,
        byPartyId: seeded.first.parties.contractor,
        edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
      },
      now,
    );
    expect(approved.status).toBe('approved');
    const held = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId: approved.versionId,
        byPartyId: seeded.first.parties.contractor,
        edit: { lines: [{ lineKey: 'line-1', minutes: 180 }] },
        sentToOperator: ['line-1'],
      },
      now,
    );
    expect(held.status).toBe('held');
    const refresh = (versionId: string, minutes: number) =>
      retainQuoteFlexDays(
        t.db,
        seeded.first,
        {
          versionId,
          pricedFor: partyActor(seeded.first.parties.contractor),
          minutes,
          days: { flex: [{ ...inherited[0]!, slot: 'pm' }] },
        },
        now,
      );
    expect(await refresh(held.versionId, 180)).toBe(false);
    await decideHeldQuote(t.db, seeded.first, {
      versionId: held.versionId,
      byPartyId: seeded.first.parties.operator,
      decision: 'decline',
    });
    expect(await refresh(approved.versionId, 105)).toBe(true);
    expect(await refresh(approved.versionId, 105)).toBe(false);
    expect(await refresh(held.versionId, 180)).toBe(false);
    const version = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, approved.versionId),
    ))!;
    expect((version.flexOptions as FlexOptions).tiers.find((tier) => tier.tier === 'flex')!.days).toEqual([
      { ...inherited[0], slot: 'pm' },
    ]);
  });

  it('keeps route-ranked days and reasons when an edited duration still fits', async () => {
    const now = new Date('2026-11-04T10:02:00Z');
    await withBusiness(t.db, seeded.first, async (scope) => {
      for (const day of ['2026-11-10', '2026-11-12'])
        await setTypedDay(
          scope,
          { partyId: seeded.first.parties.contractor, day, isAvailable: true, by: TEST },
          now,
        );
    });
    const ranked = [
      {
        date: '2026-11-12',
        slot: 'pm',
        routeReason: 'Adds two minutes to the route',
        source: 'vroom' as const,
      },
      {
        date: '2026-11-10',
        slot: 'am',
        routeReason: 'Adds twenty minutes to the route',
        source: 'vroom' as const,
      },
    ];
    const jobId = await newJob(seeded.first);
    const drafted = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, { flexDays: { flex: ranked } }),
      now,
    );
    const decision = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId: drafted.versionId,
        byPartyId: seeded.first.parties.contractor,
        edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
      },
      now,
    );
    expect(decision.status).toBe('approved');
    const edited = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, decision.versionId),
    ))!;
    // 1.75 hours at plumbing's £77 and the same cartridge: £134.75 + £11.42, to the pound.
    expect(edited.totalPence).toBe(14600);
    expect(edited.lines[0]).toMatchObject({ status: 'approved_by_handyman', priceBasis: 'rate_card' });
    expect(edited.diff).toMatchObject({ changed: [{ lineKey: 'line-1', minutes: { from: 90, to: 105 } }] });
    const flex = edited.flexOptions as FlexOptions;
    expect(flex.baseTotalPence).toBe(14600);
    expect(flex.tiers.find((o) => o.tier === 'flex')!.days).toEqual(ranked);
    expect(edited.pricedFor).toBe(partyActor(seeded.first.parties.contractor));
  });
});

// Intent (ruled 3 Dec 2026): every job with parts we supply, such as a tap, keeps diary time for a
// materials trip. The diary reads the mark on the line; what it books is proved in apps/api.
describe('the materials trip mark on a quote line', () => {
  // Built inside a test: the draft names the seeded handyman, who exists only once the suite runs.
  const tap = () => draftInput('unused').lines[0]!;
  const shelves = {
    lineKey: 'line-2',
    description: 'Put up two shelves',
    category: 'shelving' as const,
    minutes: 60,
    materials: [],
    confidence: 0.9,
    assumptions: [],
  };
  const basin = {
    ...shelves,
    lineKey: 'line-3',
    description: 'Fit the basin tap she has bought',
    category: 'plumbing_minor' as const,
    allowances: [{ name: 'Basin mixer tap', quantity: 1, unitCostPence: 0, customerSupplies: true }],
  };
  const marksOf = async (versionId: string) =>
    (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, versionId)))!.lines.map(
      (line) => line.requiresMaterialCollection,
    );
  const draft = async (lines: AgentDraftInput['lines']) =>
    draftAgentQuote(t.db, seeded.first, draftInput(await newJob(seeded.first), { lines }));
  const edit = (versionId: string, lines: unknown[]) =>
    approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.contractor,
      edit: { lines },
    });

  it('marks a line with a part we supply, and no line she supplies the parts for or that has none', async () => {
    const { versionId } = await draft([tap(), shelves, basin]);
    expect(await marksOf(versionId)).toEqual([true, false, false]);
  });

  it('keeps the mark through a change of time, and follows a change of materials', async () => {
    const { versionId } = await draft([tap(), shelves]);
    const timed = await edit(versionId, [{ lineKey: 'line-1', minutes: 105 }]);
    expect(await marksOf(timed.versionId)).toEqual([true, false]);
    const removed = await edit(timed.versionId, [{ lineKey: 'line-1', materials: [] }]);
    expect(await marksOf(removed.versionId)).toEqual([false, false]);
    const ours = await edit(removed.versionId, [
      { lineKey: 'line-2', materials: [{ skuCode: 'MAT-PTFE', quantity: 1 }] },
    ]);
    expect(await marksOf(ours.versionId)).toEqual([false, true]);
  });

  it('keeps the mark on a reissued quote', async () => {
    const { versionId } = await draft([tap(), shelves]);
    await edit(versionId, []);
    const opened = new Date('2026-11-04T10:00:00Z');
    await withBusiness(t.db, seeded.first, async (scope) =>
      recordQuoteOpened(scope, (await loadQuoteVersion(scope, versionId))!, opened),
    );
    const next = await reissueQuote(
      t.db,
      seeded.first,
      { versionId, by: TEST },
      new Date(opened.getTime() + 49 * 3600000),
    );
    expect(await marksOf(next.versionId)).toEqual([true, false]);
  });

  // Extra work is found on site, and its time is what the handyman sets: no trip is added for it.
  it('marks no line added as extra work, and leaves the standing lines as they were', async () => {
    const { versionId } = await draft([shelves]);
    await edit(versionId, []);
    const offered = await approveOrEditQuote(t.db, seeded.first, {
      versionId,
      byPartyId: seeded.first.parties.contractor,
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'extra-1',
            add: {
              title: 'Replace the leaking trap',
              category: 'plumbing_minor',
              minutes: 30,
            },
            materials: [{ skuCode: 'MAT-PTFE', quantity: 1 }],
          },
        ],
      },
    });
    expect(await marksOf(offered.versionId)).toEqual([false, false]);
  });
});

describe('a change to the work on a quote her handyman approved (the captain, 30 Nov 2026)', () => {
  const business = () => seeded.first;
  const statusesOf = async (jobId: string) =>
    (
      await t.admin<{ id: string; status: string }>(
        `select v.id, v.status from quote_versions v
           join quotes q on q.business_id = v.business_id and q.id = v.quote_id
          where q.job_id = $1 order by v.version_no`,
        [jobId],
      )
    ).map((v) => [v.id, v.status]);
  const inScope = <T>(work: Parameters<typeof withBusiness<T>>[2]) => withBusiness(t.db, business(), work);

  async function approvedQuote() {
    const jobId = await newJob(business());
    const drafted = await draftAgentQuote(t.db, business(), draftInput(jobId, { openQuestions: [] }));
    await approveOrEditQuote(t.db, business(), {
      versionId: drafted.versionId,
      byPartyId: business().parties.contractor,
    });
    return { jobId, approvedId: drafted.versionId };
  }

  /** The customer's change: a back door handle added to the same visit. */
  const withHandle = (jobId: string, sourceVersionId: string, attempt: string, minutes = 30) =>
    draftInput(jobId, {
      openQuestions: [],
      lines: [
        draftInput(jobId).lines[0]!,
        {
          lineKey: 'line-2',
          description: 'Fit the back door handle',
          category: 'door_fitting',
          minutes,
          materials: [],
          confidence: 0.9,
          assumptions: ['The customer has the handle'],
        },
      ],
      sourceVersionId,
      attemptKey: `test:${jobId}:${attempt}`,
      keepIfUnchanged: true,
    });

  it('is drafted beside his approved version, which stays the one she can book until he approves it', async () => {
    const { jobId, approvedId } = await approvedQuote();
    expect(await inScope((scope) => revisableVersion(scope, jobId))).toEqual({
      approvedVersionId: approvedId,
      revisionId: null,
    });

    const revision = await draftAgentQuote(t.db, business(), withHandle(jobId, approvedId, 'change-1'));

    expect(revision).toMatchObject({ created: true });
    const drafted = (await inScope((scope) => loadQuoteVersion(scope, revision.versionId)))!;
    expect(drafted).toMatchObject({ status: 'revision', supersedesVersionId: approvedId, approvedBy: null });
    expect(drafted.diff).toMatchObject({
      added: [{ lineKey: 'line-2', description: 'Fit the back door handle' }],
      removed: [],
    });
    expect(await statusesOf(jobId)).toEqual([
      [approvedId, 'approved'],
      [revision.versionId, 'revision'],
    ]);
    // Ruling 243: the old link stays payable until the new one goes.
    expect(await inScope((scope) => quoteLinkStandingOf(scope, jobId))).toEqual({
      standing: 'open',
      versionId: approvedId,
    });
    expect(await inScope((scope) => revisableVersion(scope, jobId))).toEqual({
      approvedVersionId: approvedId,
      revisionId: revision.versionId,
    });

    const decision = await approveOrEditQuote(t.db, business(), {
      versionId: revision.versionId,
      byPartyId: business().parties.contractor,
    });

    expect(decision.status).toBe('approved');
    expect(await statusesOf(jobId)).toEqual([
      [approvedId, 'superseded'],
      [revision.versionId, 'approved'],
    ]);
    expect(await inScope((scope) => quoteLinkStandingOf(scope, jobId))).toEqual({
      standing: 'open',
      versionId: revision.versionId,
    });
  });

  it('writes nothing when the change charges what his approved version charges', async () => {
    const { jobId, approvedId } = await approvedQuote();
    const input = draftInput(jobId, { openQuestions: [] });

    const again = await draftAgentQuote(t.db, business(), {
      ...input,
      lines: input.lines.map((line) => ({ ...line, description: `${line.description} (same tap)` })),
      sourceVersionId: approvedId,
      attemptKey: `test:${jobId}:same`,
      keepIfUnchanged: true,
    });

    expect(again).toMatchObject({ versionId: approvedId, created: false, unchanged: true });
    expect(await statusesOf(jobId)).toEqual([[approvedId, 'approved']]);
  });

  it('replaces only the revision already waiting when she changes the work again', async () => {
    const { jobId, approvedId } = await approvedQuote();
    const first = await draftAgentQuote(t.db, business(), withHandle(jobId, approvedId, 'change-1'));

    const second = await draftAgentQuote(
      t.db,
      business(),
      withHandle(jobId, first.versionId, 'change-2', 45),
    );

    expect(await statusesOf(jobId)).toEqual([
      [approvedId, 'approved'],
      [first.versionId, 'superseded'],
      [second.versionId, 'revision'],
    ]);
    // Its diff is against what he approved, not against the revision it replaced.
    expect(await inScope((scope) => loadQuoteVersion(scope, second.versionId))).toMatchObject({
      supersedesVersionId: approvedId,
    });
    await expect(
      draftAgentQuote(t.db, business(), withHandle(jobId, first.versionId, 'change-3', 60)),
    ).rejects.toBeInstanceOf(StaleQuoteVersionError);
  });

  it('cannot replace the price she booked: his approval is refused, and the revision is withdrawn', async () => {
    const { jobId, approvedId } = await approvedQuote();
    const revision = await draftAgentQuote(t.db, business(), withHandle(jobId, approvedId, 'change-1'));
    await inScope(async (scope) => {
      for (const to of ['quoted', 'accepted'] as const) {
        const [job] = await scope.tx
          .select({ stage: schema.jobs.stage })
          .from(schema.jobs)
          .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
        if (job!.stage !== to) await transitionJobStage(scope, { jobId, to, by: TEST, evidence: 'test' });
      }
    });

    await expect(
      approveOrEditQuote(t.db, business(), {
        versionId: revision.versionId,
        byPartyId: business().parties.contractor,
      }),
    ).rejects.toBeInstanceOf(StaleQuoteVersionError);
    expect(await statusesOf(jobId)).toEqual([
      [approvedId, 'approved'],
      [revision.versionId, 'revision'],
    ]);
    expect(await inScope((scope) => revisableVersion(scope, jobId))).toBeNull();

    await inScope((scope) => withdrawRevision(scope, { jobId, by: TEST, at: new Date() }));

    expect(await statusesOf(jobId)).toEqual([
      [approvedId, 'approved'],
      [revision.versionId, 'superseded'],
    ]);
  });

  it('names no version to revise before he has approved one, or for a job that is not hers', async () => {
    const jobId = await newJob(business());
    await draftAgentQuote(t.db, business(), draftInput(jobId, { openQuestions: [] }));
    expect(await inScope((scope) => revisableVersion(scope, jobId))).toBeNull();
    expect(await inScope((scope) => revisableVersion(scope, randomUUID()))).toBeNull();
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
    expect(result.before.hourlyPence).toBe(1000);
    expect(result.set.changed).toBe(true);
    expect(result.same.changed).toBe(false);
    expect(result.after).toMatchObject({ hourlyPence: 5000, materialsMarkupBps: 2000 });
    await withBusiness(t.db, seeded.second, (scope) =>
      setHandymanRateCard(scope, {
        partyId: seeded.second.parties.contractor,
        hourlyPence: 1000,
        minimumChargePence: 6000,
        materialsMarkupBps: 1500,
        by: TEST,
      }),
    );
  });

  it('takes the tiers from the business setting over the repository file, and refuses a tier list without Pick a Day at full price', async () => {
    const jobId = await newJob(seeded.second);
    // The tier-capacity hook off, so the business's own Flex discount stands whatever the diary.
    await withBusiness(t.db, seeded.second, (scope) =>
      setQuotingSetting(scope, 'quoting.price_factors', { tier_capacity: { enabled: false } }, TEST),
    );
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
    // Only Priority carries a premium, and it carries one: never a discount, never on another tier.
    const premium = { labourBps: 2000, minPence: 2000, maxPence: 6000 };
    for (const tiers of [
      DEFAULT_FLEX_CONFIG.tiers.map((r) => (r.tier === 'flex' ? { ...r, premium } : r)),
      DEFAULT_FLEX_CONFIG.tiers.map((r) => (r.tier === 'priority' ? { ...r, premium: undefined } : r)),
      DEFAULT_FLEX_CONFIG.tiers.map((r) => (r.tier === 'priority' ? { ...r, discountBps: 500 } : r)),
      DEFAULT_FLEX_CONFIG.tiers.map((r) =>
        r.tier === 'priority' ? { ...r, premium: { ...premium, minPence: 7000 } } : r,
      ),
    ])
      await expect(
        withBusiness(t.db, seeded.second, (scope) =>
          setQuotingSetting(scope, 'quoting.flex_tiers', { ...DEFAULT_FLEX_CONFIG, tiers }, TEST),
        ),
      ).rejects.toBeInstanceOf(QuotingSettingError);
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

describe('the final economic issue gate', () => {
  it('keeps an uneconomic configured base unsent, preserves its price/pay and commits the desk exception', async () => {
    // His own card pays more an hour than Handy's card charges for plumbing.
    await withBusiness(t.db, seeded.first, (scope) =>
      setHandymanRateCard(scope, {
        partyId: seeded.first.parties.contractor,
        hourlyPence: 8000,
        minimumChargePence: 6000,
        materialsMarkupBps: 2700,
        by: TEST,
      }),
    );
    try {
      const jobId = await newJob(seeded.first);
      const draft = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
      const before = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, draft.versionId),
      ))!;
      expect(before.pricing).toMatchObject({
        marginCheckPassed: false,
        economics: { base: { passed: false, assumptions: DEFAULT_COST_ASSUMPTIONS } },
      });
      const held = await approveOrEditQuote(t.db, seeded.first, {
        versionId: draft.versionId,
        byPartyId: seeded.first.parties.contractor,
      });
      expect(held.status).toBe('held');
      const unsent = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, held.versionId),
      ))!;
      expect(unsent.status).toBe('held');
      expect(unsent.totalPence).toBe(before.totalPence);
      const after = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, draft.versionId),
      ))!;
      expect(after.totalPence).toBe(before.totalPence);
      expect(after.status).toBe('draft');
      expect(payOf(after, 50)).toBe(payOf(before, 50));
      const exception = await withBusiness(t.db, seeded.first, (scope) =>
        openException(scope, `quote_economics:${draft.versionId}`),
      );
      expect(exception).toMatchObject({
        reason: 'quote_economics',
        context: {
          economics: { versionId: draft.versionId, accountingAssumptionVersion: expect.any(String) },
        },
      });
    } finally {
      await withBusiness(t.db, seeded.first, (scope) =>
        setHandymanRateCard(scope, {
          partyId: seeded.first.parties.contractor,
          hourlyPence: 1000,
          minimumChargePence: 6000,
          materialsMarkupBps: 2700,
          by: TEST,
        }),
      );
    }
  });

  it('versions cost settings by business and snapshots the exact assumptions used by each draft', async () => {
    const draft = await draftAgentQuote(t.db, seeded.first, draftInput(await newJob(seeded.first)));
    const before = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, draft.versionId),
    ))!;
    const changed = { ...DEFAULT_COST_ASSUMPTIONS, version: 2, providerFeeBps: 200, reserveBps: 100 };
    try {
      await withBusiness(t.db, seeded.first, (scope) => setCostAssumptions(scope, changed, TEST));
      expect(await withBusiness(t.db, seeded.second, loadCostAssumptions)).toEqual(DEFAULT_COST_ASSUMPTIONS);
      const next = await draftAgentQuote(t.db, seeded.first, draftInput(await newJob(seeded.first)));
      const after = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, next.versionId),
      ))!;
      expect(after.pricing).toMatchObject({ economics: { base: { assumptions: changed } } });
      const basisOf = (v: typeof after) =>
        (v.pricing as { economics: { base: { accountingAssumptionVersion: string } } }).economics.base;
      expect(basisOf(after).accountingAssumptionVersion).not.toBe(
        basisOf(before).accountingAssumptionVersion,
      );
      expect(
        (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, draft.versionId)))!
          .pricing,
      ).toEqual(before.pricing);
      await expect(
        withBusiness(t.db, seeded.first, (scope) =>
          setCostAssumptions(scope, { ...changed, reserveBps: -1 }, TEST),
        ),
      ).rejects.toThrow();
    } finally {
      await withBusiness(t.db, seeded.first, (scope) =>
        setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, TEST),
      );
    }
  });
});

it('falls back from an uneconomic draft bundle discount to its standard price and replays the movement', async () => {
  const beforeFactors = await withBusiness(t.db, seeded.first, loadPriceFactors);
  const netSales = await withBusiness(
    t.db,
    seeded.first,
    async (scope) =>
      contributionSales([pricedLine('general_repairs', 'labour', 13_000)], await loadVatAccounting(scope))
        .netSalesPence,
  );
  // The standard price clears the floor (£20 and 20% of net sales) with £2 to spare after its card
  // fees; 15% off the labour does not.
  const payRate = Math.floor((netSales - 235 - Math.max(2200, Math.ceil(netSales * 0.2) + 200)) / 200) * 100;
  try {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setHandymanRateCard(scope, {
        partyId: seeded.first.parties.contractor,
        hourlyPence: payRate,
        minimumChargePence: 6000,
        materialsMarkupBps: 2700,
        by: TEST,
      });
      await setQuotingSetting(
        scope,
        'quoting.price_factors',
        {
          ...beforeFactors,
          time_block: { enabled: true, version: 1, maxPercent: 15, blocks: [{ minMinutes: 1, percent: 15 }] },
        },
        TEST,
      );
    });
    const draft = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(await newJob(seeded.first), {
        lines: [
          {
            lineKey: 'bundle',
            description: 'Invented two-hour job',
            category: 'other',
            minutes: 120,
            materials: [],
            confidence: 0.9,
            assumptions: [],
          },
        ],
        flexDays: undefined,
      }),
    );
    const version = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, draft.versionId),
    ))!;
    // Two hours of 'other' at Handy's £67.
    expect(version.totalPence).toBe(13_400);
    expect(version.pricing).toMatchObject({ marginCheckPassed: true });
    const economics = (version.pricing as { economics: PreparedEconomics }).economics;
    expect(economics.outcomes.length).toBeGreaterThan(0);
    expect(economics.outcomes.every((outcome) => outcome.passed)).toBe(true);
    const basis = (version.pricing as { factorBasis: PriceFactorBasis }).factorBasis;
    expect(basis.adjustments?.some((a) => a.name === 'economics_discount_limit')).toBe(true);
    expect(replayPriceFactors(basis).totalPence).toBe(version.totalPence);
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId: draft.versionId,
        byPartyId: seeded.first.parties.contractor,
      }),
    ).resolves.toMatchObject({ status: 'approved' });
  } finally {
    await withBusiness(t.db, seeded.first, async (scope) => {
      await setQuotingSetting(scope, 'quoting.price_factors', beforeFactors, TEST);
      await setHandymanRateCard(scope, {
        partyId: seeded.first.parties.contractor,
        hourlyPence: 1000,
        minimumChargePence: 6000,
        materialsMarkupBps: 2700,
        by: TEST,
      });
    });
  }
});

it('holds a non-viable newly priced extra-work offer for the desk without replacing the agreed quote', async () => {
  const draft = await draftAgentQuote(t.db, seeded.first, draftInput(await newJob(seeded.first)));
  const approved = await approveOrEditQuote(t.db, seeded.first, {
    versionId: draft.versionId,
    byPartyId: seeded.first.parties.contractor,
  });
  const original = (await withBusiness(t.db, seeded.first, (scope) =>
    loadQuoteVersion(scope, approved.versionId),
  ))!;
  try {
    await withBusiness(t.db, seeded.first, (scope) =>
      setCostAssumptions(
        scope,
        { ...DEFAULT_COST_ASSUMPTIONS, version: 2, providerFixedPence: 100_000 },
        TEST,
      ),
    );
    const held = await approveOrEditQuote(t.db, seeded.first, {
      versionId: approved.versionId,
      byPartyId: seeded.first.parties.contractor,
      kind: 'extra_work',
      edit: {
        lines: [
          {
            lineKey: 'new-work',
            add: { title: 'Invented additional work', category: 'general_fixing', minutes: 60 },
          },
        ],
      },
    });
    expect(held.status).toBe('held');
    const candidate = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, held.versionId),
    ))!;
    expect(candidate.pricing).toMatchObject({
      marginCheckPassed: false,
      economics: { grandfathered: false },
    });
    await expect(
      decideHeldQuote(t.db, seeded.first, {
        versionId: held.versionId,
        byPartyId: seeded.first.parties.operator,
        decision: 'approve',
      }),
    ).rejects.toBeInstanceOf(QuoteEconomicsError);
    const stillAgreed = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, approved.versionId),
    ))!;
    expect(stillAgreed.status).toBe('approved');
    expect(stillAgreed.totalPence).toBe(original.totalPence);
    const notice = await withBusiness(t.db, seeded.first, (scope) =>
      openException(scope, `quote_economics:${held.versionId}`),
    );
    expect(notice).toMatchObject({ reason: 'quote_economics' });
  } finally {
    await withBusiness(t.db, seeded.first, (scope) =>
      setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, TEST),
    );
  }
});
