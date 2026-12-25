/**
 * The quote agent's draft through the one price writer (WP5): priced at the handyman's rate card,
 * the date tiers' prices from config, a redraft's diff, the per-line status through the handyman's
 * approval and the customer's answer, a rate-card edit, and no send without an approver. An embedded
 * Postgres; no model is called here (the agent's own tests are in @handy-os/agents).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeProviders } from '@handy-os/comms/testing';
import { holdPriceForBen } from './testing';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type SeededBusinesses,
  type TestDatabase,
} from '@handy-os/db/testing';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { openException } from '@handy-os/desk';
import { PermissionDeniedError } from '@handy-os/identity';
import {
  contributionSales,
  JOB_CATEGORY_LINE,
  loadVatAccounting,
  pricedLine,
  pricedLinesOfQuote,
} from '@handy-os/money';
import { replayPriceFactors, type PriceFactorBasis } from '@handy-os/domain';
import { setTypedDay } from '@handy-os/scheduling';
import { materialsCatalogue, priorAttempt, similarPastQuotes } from './agent-reads';
import { deliverApprovedQuote } from './deliver-quote';
import { QUOTE_LINK_RETRY_DELAY_MS } from './price-writer';
import type { FlexOptions } from './flex-options';
import {
  approveOrEditQuote,
  decideHeldQuote,
  draftAgentQuote,
  reissueQuote,
  retainQuoteFlexDays,
  setQuoteFlexDays,
  QuoteEditRejectedError,
  PICKS_APPROVER,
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
import { recordQuoteOpened } from './quote-links';
import { holdAsBefore } from './testing';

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

  it('is priced at his rate card, carries its open questions and each tier’s price and days, and goes to the customer', async () => {
    const jobId = await newJob(seeded.first);
    const drafted = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    expect(drafted).toMatchObject({ versionNo: 1, created: true });
    const version = (await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, drafted.versionId),
    ))!;
    // 1.5 hours at plumbing's £77 and a £8.99 cartridge at 27%: £115.50 + £11.42, to the pound.
    expect(version).toMatchObject({
      status: 'approved',
      approvedBy: PICKS_APPROVER,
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
      // Priority: 30% of the £115.50 labour is £34.65, under its £35 least, so £35 more. Its days
      // are the diary's when the customer looks, not the route's.
      ['priority', 16200, 0, 0],
      ['pick_a_day', 12700, 0, 1],
      // The discount is on the £115.50 of labour only, at the published depths whatever the diary
      // (the tier-capacity hook is off by default): Flex 10% and Relax 15%, £11.55 and £17.33 off,
      // to the pound.
      ['flex', 11500, 1200, 1],
      ['relax', 11000, 1700, 1],
    ]);
    expect(flex.tiers[0]).toMatchObject({ premiumPence: 3500, premiumLabel: '+30% on labour' });
    expect(flex.tiers[2]).toMatchObject({
      label: 'Flex',
      chooser: 'up_to_dates',
      maxDates: 3,
      windowDays: 14,
    });
    expect(flex.tiers[2]!.days[0]!.routeReason).toMatch(/adds about 6 minutes' drive/);
    // The captain, 3 Dec 2026: only Handy's AI or Ben prices, so a held job's price goes as any other.
    const queued = await t.admin<{ dedupe_key: string }>(
      'select dedupe_key from queue.jobs where business_id = $1',
      [seeded.first.businessId],
    );
    expect(queued.map((q) => q.dedupe_key)).toContain(`quote.send_link:${drafted.versionId}`);
    // HAO-746 faults 2 and 3: the desk turn's own reply goes first, so the queued send waits.
    const [send] = await t.admin<{ wait_ms: string }>(
      `select (extract(epoch from run_at - created_at) * 1000)::text as wait_ms from queue.jobs
       where business_id = $1 and dedupe_key = $2`,
      [seeded.first.businessId, `quote.send_link:${drafted.versionId}`],
    );
    expect(Number(send!.wait_ms)).toBeGreaterThanOrEqual(QUOTE_LINK_RETRY_DELAY_MS - 5_000);

    // The same attempt again writes nothing.
    const again = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
    expect(again).toEqual({ ...drafted, created: false });
  });

  // The price-first test (HAO-846): another answer's line is priced like an either-or option, in its pair's
  // place, and written nowhere.
  it('prices a test alternative in its pair’s place without writing it into the quote', async () => {
    const jobId = await newJob(seeded.first);
    const input = draftInput(jobId);
    const heavier = {
      lineKey: 'price-first-1',
      insteadOf: 'line-1',
      description: 'Replace the kitchen tap cartridge and the valves',
      category: 'plumbing_minor' as const,
      minutes: 180,
      materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
      confidence: 0.5,
      assumptions: [],
    };
    const plain = await draftAgentQuote(t.db, seeded.first, input);
    const measured = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, {
        attemptKey: `test:${jobId}:2`,
        sourceVersionId: plain.versionId,
        testAlternatives: [
          heavier,
          { ...heavier, lineKey: 'price-first-2', materials: [{ ref: 'sku:NOT-ON-THE-LIST', quantity: 1 }] },
          { ...heavier, lineKey: 'price-first-3', insteadOf: 'no-such-line' },
        ],
      }),
    );
    expect(measured.priceFirst).toHaveLength(1);
    const [first] = measured.priceFirst!;
    expect(first!.lineKey).toBe('price-first-1');
    // 90 more minutes of labour: the quote's total with the other answer is higher than its own.
    expect(first!.otherTotalPence).toBeGreaterThan(first!.quoteTotalPence);
    const stored = await withBusiness(t.db, seeded.first, (scope) =>
      loadQuoteVersion(scope, measured.versionId),
    );
    expect(stored!.lines.map((l) => l.lineKey)).toEqual(['line-1']);
    expect(stored!.alternatives ?? []).toEqual([]);
    expect(stored!.totalPence).toBe(first!.quoteTotalPence);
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

  // The sub-categories are meant to decide who is offered the job once matching reads them, so the stored line holds them through an edit.
  it('stores a line’s sub-categories and keeps them through his change of time and a redraft', async () => {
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
            description: 'Replace one ceiling light fitting',
            category: 'electrical_minor',
            subcategories: ['light_fittings'],
            minutes: 60,
            materials: [],
            confidence: 0.9,
            assumptions: [],
          },
        ],
        openQuestions: [],
      }),
    );
    const stored = () =>
      withBusiness(t.db, business, (scope) =>
        scope.tx
          .select({ category: schema.quoteLines.category, subcategories: schema.quoteLines.subcategories })
          .from(schema.quoteLines)
          .where(
            and(
              eq(schema.quoteLines.businessId, scope.businessId),
              eq(schema.quoteLines.quoteVersionId, draft.versionId),
            ),
          ),
      );
    expect(await stored()).toEqual([{ category: 'electrical_minor', subcategories: ['light_fittings'] }]);
    const approved = await approveOrEditQuote(t.db, business, {
      versionId: draft.versionId,
      byPartyId: business.parties.operator,
      edit: { lines: [{ lineKey: 'line-1', minutes: 75 }] },
    });
    const prior = await withBusiness(t.db, business, (scope) => priorAttempt(scope, jobId));
    expect(prior?.lines[0]).toMatchObject({
      category: 'electrical_minor',
      subcategories: ['light_fittings'],
    });
    const edited = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, approved.versionId));
    expect(edited?.lines.map((line) => line.subcategories)).toEqual([['light_fittings']]);
  });

  it('reads the moved-over mark on a line only from a cutover quote, so a model flag cannot change its tax basis', async () => {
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
            description: 'Replace a kitchen tap',
            category: 'plumbing_minor',
            minutes: 60,
            materials: [],
            confidence: 0.9,
            assumptions: [],
          },
        ],
        openQuestions: [],
      }),
    );
    // A flag written by anything but the cutover import (a model's free-form flag, say) sits on the stored line.
    await withBusiness(t.db, business, async (scope) => {
      const [line] = await scope.tx
        .select({ id: schema.quoteLines.id })
        .from(schema.quoteLines)
        .where(
          and(
            eq(schema.quoteLines.businessId, scope.businessId),
            eq(schema.quoteLines.quoteVersionId, draft.versionId),
          ),
        );
      await scope.tx.execute(
        sql`update quote_lines set flags = array['imported'] where business_id = ${scope.businessId} and id = ${line!.id}`,
      );
      await appendEvent(scope, {
        type: 'quote.line_refiled',
        actor: systemActor('test-fixture'),
        subjectId: line!.id,
        payload: {
          quoteVersionId: draft.versionId,
          lineKey: 'line-1',
          fromCategory: 'plumbing_minor',
          category: 'plumbing_minor',
          subcategories: [],
        },
        idempotencyKey: `test:flag:${line!.id}`,
      });
    });
    const view = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, draft.versionId));
    expect(view!.lines[0]!.flags).toEqual([]);
    expect(pricedLinesOfQuote(view!.lines).map((line) => line.category)).toEqual([
      JOB_CATEGORY_LINE.plumbing_minor,
    ]);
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
      byPartyId: business.parties.operator,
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
      byPartyId: business.parties.operator,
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

  it('keeps the price of a held extra-work offer after reassignment, and moves his pay', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setHandymanRateCard(scope, {
        partyId: seeded.first.parties.vatContractor,
        hourlyPence: 2000,
        minimumChargePence: 6000,
        materialsMarkupBps: 2000,
        by: TEST,
      }),
    );
    {
      const jobId = await newJob(seeded.first);
      const draft = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
      const held = await approveOrEditQuote(t.db, seeded.first, {
        versionId: draft.versionId,
        byPartyId: seeded.first.parties.contractor,
        kind: 'extra_work',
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
      expect(version.status).toBe('offered');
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
      expect(standing.status).toBe('approved');
    }
  });

  it('refreshes edited Flex days when a half-day job becomes a full-day job', async () => {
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
          byPartyId: seeded.first.parties.operator,
          edit: { lines: [{ lineKey: 'line-1', minutes }] },
        },
        now,
      );
      expect(decision.status).toBe('approved');
      const edited = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, decision.versionId),
      ))!;
      const days = (edited.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'flex')!.days;
      expect(days.some((d) => d.date === '2026-11-05')).toBe(false);
      expect(days).toContainEqual(expect.objectContaining({ date: '2026-11-06', slot: 'full_day' }));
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
        byPartyId: seeded.first.parties.operator,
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

  it('marks every line approved when Ben approves a price held for them', async () => {
    const jobId = await newJob(seeded.first);
    await withBusiness(t.db, seeded.first, (scope) => holdPriceForBen(scope, jobId));
    const drafted = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, {
        awaitingAnswers: true,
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
    await holdAsBefore(t.db, seeded.first, drafted.versionId);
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
      byPartyId: seeded.first.parties.operator,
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
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
      },
      now,
    );
    expect(approved.status).toBe('approved');
    const reserve = (reserveBps: number) =>
      withBusiness(t.db, seeded.first, (scope) =>
        setCostAssumptions(scope, { ...DEFAULT_COST_ASSUMPTIONS, reserveBps }, TEST),
      );
    // With the whole price reserved the longer edit falls short of its costs, so it is held.
    await reserve(10_000);
    const held = await approveOrEditQuote(
      t.db,
      seeded.first,
      {
        versionId: approved.versionId,
        byPartyId: seeded.first.parties.operator,
        edit: { lines: [{ lineKey: 'line-1', minutes: 180 }] },
      },
      now,
    );
    await reserve(DEFAULT_COST_ASSUMPTIONS.reserveBps);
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
        byPartyId: seeded.first.parties.operator,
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
      byPartyId: seeded.first.parties.operator,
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

// The captain, 3 Dec 2026: only Handy's AI or Ben prices.
describe('a change to the work on a quote a handyman once approved', () => {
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

  /** A version's row as an earlier release left it, written with the event every change carries. */
  async function asRecorded(versionId: string, columns: SQL) {
    await inScope(async (scope) => {
      const view = (await loadQuoteVersion(scope, versionId))!;
      await scope.tx.execute(
        sql`update quote_versions set ${columns} where business_id = ${scope.businessId} and id = ${versionId}`,
      );
      await appendEvent(scope, {
        type: 'quote.clarified',
        actor: TEST,
        subjectId: versionId,
        jobId: view.jobId,
        payload: { quoteId: view.quoteId, versionNo: view.versionNo },
        idempotencyKey: `test:recorded:${versionId}:${randomUUID()}`,
      });
    });
  }

  /** A price its job's handyman approved while handymen still priced, as the record keeps it. */
  async function approvedQuote() {
    const jobId = await newJob(business());
    const drafted = await draftAgentQuote(t.db, business(), draftInput(jobId, { openQuestions: [] }));
    await asRecorded(drafted.versionId, sql`approved_by = ${partyActor(business().parties.contractor)}`);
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

  it('is re-priced by Handy, and the new price goes to the customer with no handyman asked', async () => {
    const { jobId, approvedId } = await approvedQuote();

    const next = await draftAgentQuote(t.db, business(), withHandle(jobId, approvedId, 'change-1'));

    expect(await statusesOf(jobId)).toEqual([
      [approvedId, 'superseded'],
      [next.versionId, 'approved'],
    ]);
    const version = (await inScope((scope) => loadQuoteVersion(scope, next.versionId)))!;
    expect(version.approvedBy).toBe(PICKS_APPROVER);
    expect(version.diff).toMatchObject({
      added: [{ lineKey: 'line-2', description: 'Fit the back door handle' }],
    });
    expect(
      await t.admin('select dedupe_key from queue.jobs where dedupe_key = $1', [
        `quote.send_link:${next.versionId}`,
      ]),
    ).toHaveLength(1);
  });

  it('is Ben’s to approve where it was left waiting beside that price, and the handyman is refused', async () => {
    const { jobId, approvedId } = await approvedQuote();
    // The two versions as the record held them while a handyman was still to decide the change: it was
    // written beside the approved price, which it had not replaced.
    await asRecorded(approvedId, sql`status = 'superseded'`);
    // Nor had it been approved: held here for Ben's check, so nothing approves it as it is written.
    await withBusiness(t.db, business(), (scope) => holdPriceForBen(scope, jobId));
    const left = await draftAgentQuote(t.db, business(), {
      ...withHandle(jobId, approvedId, 'change-1'),
      sourceVersionId: undefined,
      awaitingAnswers: true,
    });
    await holdAsBefore(t.db, business(), left.versionId);
    await asRecorded(left.versionId, sql`status = 'revision', approved_by = null, approved_at = null`);
    await asRecorded(approvedId, sql`status = 'approved'`);

    await expect(
      approveOrEditQuote(t.db, business(), {
        versionId: left.versionId,
        byPartyId: business().parties.contractor,
      }),
    ).rejects.toBeInstanceOf(PermissionDeniedError);
    const decision = await approveOrEditQuote(t.db, business(), {
      versionId: left.versionId,
      byPartyId: business().parties.operator,
    });

    expect(decision.status).toBe('approved');
    expect(await statusesOf(jobId)).toEqual([
      [approvedId, 'superseded'],
      [left.versionId, 'approved'],
    ]);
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

  // A bug: the database refused this read, which failed the whole draft.
  it.each([null, 'curtain_poles'])(
    'reads the whole price list in code order when the job’s category is %s',
    async (category) => {
      const catalogue = await withBusiness(t.db, seeded.first, (scope) =>
        materialsCatalogue(scope, category),
      );
      expect(catalogue.map((item) => item.ref)).toEqual([
        'sku:MAT-EMULSION-25',
        'sku:MAT-HINGE-75',
        'sku:MAT-PLUGS-BROWN',
        'sku:MAT-PTFE',
        'sku:MAT-SHELF-BRKT',
        'sku:MAT-SILICONE-WHT',
        'sku:MAT-TAP-CART-35',
        'sku:MAT-TV-BRACKET-55',
      ]);
    },
  );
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
      expect(before.status).toBe('draft');
      expect(before.pricing).toMatchObject({
        marginCheckPassed: false,
        economics: { base: { passed: false, assumptions: DEFAULT_COST_ASSUMPTIONS } },
      });
      const held = await approveOrEditQuote(t.db, seeded.first, {
        versionId: draft.versionId,
        byPartyId: seeded.first.parties.operator,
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

  // STRATEGY.md: no quote goes out below the contribution floor, on a job held or not.
  it('keeps a draft under the floor unsent on a job nobody holds, with its card for Ben', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setCostAssumptions(scope, { ...DEFAULT_COST_ASSUMPTIONS, providerFixedPence: 100_000 }, TEST),
    );
    try {
      const jobId = await newJob(seeded.first, false);
      const draft = await draftAgentQuote(t.db, seeded.first, draftInput(jobId));
      const version = (await withBusiness(t.db, seeded.first, (scope) =>
        loadQuoteVersion(scope, draft.versionId),
      ))!;
      expect(version).toMatchObject({ status: 'draft', approvedBy: null });
      expect(version.pricing).toMatchObject({ marginCheckPassed: false });
      expect(
        await t.admin('select 1 from queue.jobs where dedupe_key = $1', [
          `quote.send_link:${draft.versionId}`,
        ]),
      ).toEqual([]);
      expect(
        await withBusiness(t.db, seeded.first, (scope) =>
          openException(scope, `quote_economics:${draft.versionId}`),
        ),
      ).toMatchObject({ reason: 'quote_economics' });
    } finally {
      await withBusiness(t.db, seeded.first, (scope) =>
        setCostAssumptions(scope, DEFAULT_COST_ASSUMPTIONS, TEST),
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
    // A viable price goes out as the draft lands.
    expect(version.status).toBe('approved');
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
  const original = (await withBusiness(t.db, seeded.first, (scope) =>
    loadQuoteVersion(scope, draft.versionId),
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
      versionId: draft.versionId,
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
      loadQuoteVersion(scope, draft.versionId),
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
