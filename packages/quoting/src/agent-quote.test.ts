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
  QuoteEditRejectedError,
  recordQuoteClarification,
  StaleQuoteVersionError,
  type AgentDraftInput,
} from './price-writer';
import { DEFAULT_FLEX_CONFIG, setQuotingSetting } from './quote-agent-settings';
import { loadQuoteVersion } from './quotes';
import { rateCardFor, setHandymanRateCard } from './rate-cards';
import { payOf } from './pay';
import { recordQuoteOpened } from './quote-links';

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
    // A medium question: the draft is his to approve. A high one is not (see 'refuses to let him send').
    openQuestions: [
      { question: 'Is the tap a mixer or two separate taps?', impact: 'medium', field: 'tap_kind' },
    ],
    explanation: 'We will replace the worn cartridge in your kitchen tap.',
    flexDays: DAYS,
    attemptKey: `test:${jobId}:1`,
    ...overrides,
  };
}

const HIGH_QUESTION = {
  question: 'Is there an isolation valve under the sink?',
  impact: 'high' as const,
  field: 'isolation_valve',
};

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
    const drafted = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, { openQuestions: [HIGH_QUESTION] }),
    );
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
    expect(version.openQuestions).toEqual([HIGH_QUESTION]);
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

  it('refuses to let him send a draft with an unanswered high-impact question; the operator may, and so may he after the redraft', async () => {
    const jobId = await newJob(seeded.first);
    const v1 = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, { openQuestions: [HIGH_QUESTION] }),
    );
    // Approving as it stands, and approving an edit, are both refused on the server, whatever the editor shows.
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId: v1.versionId,
        byPartyId: seeded.first.parties.contractor,
      }),
    ).rejects.toThrow(/a question the customer needs to answer/);
    await expect(
      approveOrEditQuote(t.db, seeded.first, {
        versionId: v1.versionId,
        byPartyId: seeded.first.parties.contractor,
        edit: { lines: [{ lineKey: 'line-1', minutes: 105 }] },
      }),
    ).rejects.toBeInstanceOf(QuoteEditRejectedError);
    const still = (await withBusiness(t.db, seeded.first, (scope) => loadQuoteVersion(scope, v1.versionId)))!;
    expect(still.status).toBe('draft');
    // A medium question does not hold him.
    const easy = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(await newJob(seeded.first), { attemptKey: `test:${randomUUID()}:medium` }),
    );
    expect(
      (
        await approveOrEditQuote(t.db, seeded.first, {
          versionId: easy.versionId,
          byPartyId: seeded.first.parties.contractor,
        })
      ).status,
    ).toBe('approved');
    // He answers it; the redraft that follows carries no high question, and that one is his to approve.
    await recordQuoteClarification(t.db, seeded.first, {
      versionId: v1.versionId,
      byPartyId: seeded.first.parties.contractor,
      text: 'No valve under the sink.',
    });
    const v2 = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, { sourceVersionId: v1.versionId, attemptKey: `test:${jobId}:2`, openQuestions: [] }),
    );
    expect(
      (
        await approveOrEditQuote(t.db, seeded.first, {
          versionId: v2.versionId,
          byPartyId: seeded.first.parties.contractor,
        })
      ).status,
    ).toBe('approved');
    // The operator decides any draft from his queue, questions or not.
    const other = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(await newJob(seeded.first), {
        openQuestions: [HIGH_QUESTION],
        attemptKey: `test:${randomUUID()}:op`,
      }),
    );
    expect(
      (
        await approveOrEditQuote(t.db, seeded.first, {
          versionId: other.versionId,
          byPartyId: seeded.first.parties.operator,
        })
      ).status,
    ).toBe('approved');
  });

  it('redrafts after his clarification as a new version carrying a diff against the first', async () => {
    const jobId = await newJob(seeded.first);
    const v1 = await draftAgentQuote(
      t.db,
      seeded.first,
      draftInput(jobId, { openQuestions: [HIGH_QUESTION] }),
    );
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
      totalPence: { from: 7784, to: second!.totalPence },
    });
    expect(second!.openQuestions).toEqual([]);
  });

  it('reprices an unchanged approval and its preview for the actual assignee', async () => {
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
        hourlyPence: 6000,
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
      expect(version.totalPence).toBe(9000 + 1079);
      expect(version.pricedFor).toBe(partyActor(seeded.first.parties.contractor));
      expect((version.pricing as { rateCard: { hourlyPence: number } }).rateCard.hourlyPence).toBe(6000);
      expect(preview.status).toBe('approved');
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
          hourlyPence: 4500,
          minimumChargePence: 6000,
          materialsMarkupBps: 1500,
          by: TEST,
        }),
      );
    }
  });

  it('reprices held approvals and extra-work offers after reassignment', async () => {
    await withBusiness(t.db, seeded.first, (scope) =>
      setHandymanRateCard(scope, {
        partyId: seeded.first.parties.vatContractor,
        hourlyPence: 6000,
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
      expect(version.totalPence).toBe(12000 + 1079);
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
      expect(options.tiers.map((o) => o.days)).toEqual([surviving, surviving, surviving]);
      expect(options.tiers.find((o) => o.tier === 'pick_a_day')!.totalPence).toBe(version.totalPence);
      expect(options.tiers.find((o) => o.tier === 'flex')!.totalPence).toBe(
        Math.round((version.totalPence * 0.9) / 100) * 100,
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
    // 1.75 hours at £45 and the same cartridge.
    expect(edited.totalPence).toBe(7875 + 1034);
    expect(edited.lines[0]).toMatchObject({ status: 'approved_by_handyman', priceBasis: 'rate_card' });
    expect(edited.diff).toMatchObject({ changed: [{ lineKey: 'line-1', minutes: { from: 90, to: 105 } }] });
    const flex = edited.flexOptions as FlexOptions;
    expect(flex.baseTotalPence).toBe(8909);
    expect(flex.tiers.find((o) => o.tier === 'flex')!.days).toEqual(ranked);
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
