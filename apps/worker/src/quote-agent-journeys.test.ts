import { jobFieldKey, replayPriceFactors, type PriceFactorBasis } from '@handy-os/domain';
/**
 * The quote agent's drafts (WP5) on the production path: the desk's quoting lane
 * (`draftScopedQuote`) with the business switched to the quote agent, the queue's redraft, the
 * price writer. Scripted model answers and fakes only; the routing
 * sidecar answers from recorded vroom-express answers (`fixtures/vroom-quote-journeys.json`).
 */
import { createCaseFile, recordFact } from '@handy-os/desk';
import { openConversation } from '@handy-os/desk/testing';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeModelClient, type QuoteAgentOutput } from '@handy-os/agents';
import { createFakePaymentProvider } from '@handy-os/money';
import { partyActor, systemActor } from '@handy-os/contracts';
import { appendEvent, enqueueJob, schema, withBusiness } from '@handy-os/db';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { vetHandyman, vroomRouting, type VroomFetch } from '@handy-os/orchestration';
import {
  addTestHandyman as createTestHandyman,
  addTestJob,
  milesNorth,
} from '@handy-os/orchestration/testing';
import {
  approveOrEditQuote,
  draftAgentQuote,
  reviewQuoteScope,
  decideHeldQuote,
  loadQuoteVersion,
  loadPriceFactors,
  previewManualQuote,
  startManualQuote,
  setHandymanRateCard,
  setQuotingSetting,
  setCostAssumptions,
  DEFAULT_COST_ASSUMPTIONS,
  DEFAULT_REVIEW_LINE_PENCE,
  type FlexOptions,
} from '@handy-os/quoting';
import { createFakeModel, createFakeRunner } from '@handy-os/quoting/testing';
import recorded from './fixtures/vroom-quote-journeys.json' with { type: 'json' };
import { queueHandlers } from './handlers';
import { quoteAgentTools } from '@handy-os/orchestration';
import { draftWithQuoteAgent } from './quote-agent-lane';
import { holdSlot, confirmBooking } from '@handy-os/scheduling';
import { draftScopedQuote } from './quote-draft';
import { scopeReprice } from './quote-reprice';
import type { QueueWork } from './queue';

/** A draft that waits: Handy's price goes as its draft lands unless it is over the line Ben checks first. */
async function heldForBen<T>(db: TestDatabase['db'], business: SeededBusiness, drafting: () => Promise<T>) {
  const reviewLine = (pence: number) =>
    withBusiness(db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.review_line_pence', pence, systemActor('test')),
    );
  await reviewLine(10_000);
  try {
    return await drafting();
  } finally {
    await reviewLine(DEFAULT_REVIEW_LINE_PENCE);
  }
}

/**
 * A redraft queued while a handyman could still answer a draft: nothing queues one now, and one
 * already waiting is still run.
 */
async function queueRedraft(
  db: TestDatabase['db'],
  business: SeededBusiness,
  versionId: string,
  text: string,
) {
  await withBusiness(db, business, async (scope) => {
    const view = (await loadQuoteVersion(scope, versionId))!;
    await scope.tx.execute(
      sql`update quote_versions
          set clarification = ${text}, clarified_by = ${partyActor(business.parties.contractor)}
          where business_id = ${scope.businessId} and id = ${versionId}`,
    );
    await appendEvent(scope, {
      type: 'quote.clarified',
      actor: systemActor('test'),
      subjectId: versionId,
      jobId: view.jobId,
      payload: { quoteId: view.quoteId, versionNo: view.versionNo },
      idempotencyKey: `test:clarified:${versionId}`,
    });
    await enqueueJob(scope, {
      type: 'quote.redraft',
      payload: { jobId: view.jobId, versionId },
      dedupeKey: `quote.redraft:${versionId}`,
    });
  });
}

// These journeys exercise routing and diary changes with viable synthetic contractor costs.
const addTestHandyman: typeof createTestHandyman = async (db, business, input) => {
  const partyId = await createTestHandyman(db, business, input);
  await withBusiness(db, business, (scope) =>
    setHandymanRateCard(scope, {
      partyId,
      hourlyPence: 1200,
      minimumChargePence: 1200,
      materialsMarkupBps: 1500,
      by: systemActor('test'),
    }),
  );
  return partyId;
};

/** A Wednesday morning: the windows open on Thursday 5 November 2026. */
const NOW = new Date('2026-11-04T10:00:00Z');

/** The quote agent's first draft for the dripping mixer tap: time and catalogue items only. */
const FIRST: QuoteAgentOutput = {
  lines: [
    {
      line_key: null,
      description: 'Replace the kitchen mixer tap cartridge',
      hours: 1.5,
      materials: [{ ref: 'sku:MAT-TAP-CART-35', quantity: 1 }],
      confidence: 0.8,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: ['The isolation valve under the sink works'],
    },
  ],
  open_questions: [
    {
      question: 'Is there a working isolation valve under the sink?',
      impact: 'high',
      field: 'isolation_valve',
    },
  ],
  no_catalogue_match: [],
  explanation: 'We will replace the worn cartridge in your kitchen mixer tap so it stops dripping.',
};

/** The redraft after his answer: the same line, kept by its key, and the valve he says is needed. */
const REDRAFT: QuoteAgentOutput = {
  lines: [
    { ...FIRST.lines[0]!, line_key: 'line-1', hours: 1.75 },
    {
      line_key: null,
      description: 'Fit an isolation valve under the sink',
      hours: 0.5,
      materials: [{ ref: 'sku:MAT-PTFE', quantity: 1 }],
      confidence: 0.9,
      category: 'plumbing_minor',
      not_included: [],
      assumptions: [],
    },
  ],
  open_questions: [],
  no_catalogue_match: [],
  explanation: 'We will fit an isolation valve, then replace the worn cartridge in your kitchen mixer tap.',
};

/** The sidecar, answering only a problem it was recorded answering. */
function recordedVroom() {
  const asked: Array<{ vehicles: number; jobs: number }> = [];
  const fetch: VroomFetch = async (_url, init) => {
    const problem = JSON.parse(String(init?.body)) as { vehicles: unknown[]; jobs: unknown[] };
    asked.push({ vehicles: problem.vehicles.length, jobs: problem.jobs.length });
    const exchange = recorded.exchanges.find((e) => isDeepStrictEqual(e.request, problem));
    if (!exchange) throw new Error(`no recorded vroom-express answer for ${String(init?.body)}`);
    return new Response(JSON.stringify(exchange.response), { status: 200 });
  };
  return { vroom: vroomRouting('http://vroom.railway.internal:3000', fetch), asked };
}

let t: TestDatabase;
let business: SeededBusiness;
beforeAll(async () => {
  // The seed's WhatsApp history is outside the worker's 24-hour window, on every run date.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW.getTime() - 2 * 24 * 60 * 60_000));
  try {
    t = await createTestDatabase();
    business = (await seedTestBusinesses(t.db)).first;
  } finally {
    vi.useRealTimers();
  }
  // Fixture writes and queue defaults must share the quote agent and worker's clock.
  // Otherwise work queued after wall time passes NOW is never due in this door.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  // Ben has vetted a handyman for the mixed repairs below, so their drafts have someone to go to. He
  // keeps no working days, so the diaries the routing journeys read are unchanged.
  const mixed = await addTestHandyman(t.db, business, { skills: ['mixed-repair'], days: [], now: NOW });
  await withBusiness(t.db, business, (scope) =>
    vetHandyman(
      scope,
      { partyId: mixed, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
      NOW,
    ),
  );
}, 120_000);
afterAll(async () => {
  try {
    await t.close();
  } finally {
    vi.useRealTimers();
  }
});

/**
 * The seeded handyman holds the job: under customer picks a draft on a job nobody holds goes straight
 * to the customer, so a draft he clarifies before it is approved is a requote of his job.
 */
async function holdJob(jobId: string): Promise<void> {
  await withBusiness(t.db, business, async (scope) => {
    const id = randomUUID();
    await scope.tx.insert(schema.assignments).values({
      id,
      businessId: scope.businessId,
      jobId,
      contractorPartyId: business.parties.contractor,
      role: 'lead',
    });
    await appendEvent(scope, {
      type: 'assignment.made',
      actor: systemActor('test'),
      subjectId: id,
      payload: { jobId, contractorPartyId: business.parties.contractor, role: 'lead' },
      idempotencyKey: `test:assignment:${id}`,
      jobId,
    });
  });
}

describe('the WP5 journeys on the quote agent door', () => {
  it('recovers an infeasible bundle discount before storing a queued redraft and sending it', async () => {
    const proofDb = await createTestDatabase();
    try {
      const proofBusiness = (await seedTestBusinesses(proofDb.db)).first;
      const by = systemActor('test');
      const contractor = proofBusiness.parties.contractor;
      const factors = await withBusiness(proofDb.db, proofBusiness, loadPriceFactors);
      const setBundle = (enabled: boolean) =>
        withBusiness(proofDb.db, proofBusiness, (scope) =>
          setQuotingSetting(
            scope,
            'quoting.price_factors',
            {
              ...factors,
              time_block: { enabled, version: 1, maxPercent: 15, blocks: [{ minMinutes: 1, percent: 15 }] },
            },
            by,
          ),
        );
      await setBundle(false);
      const jobId = await addTestJob(proofDb.db, proofBusiness, {
        customerPartyId: proofBusiness.parties.customer,
        postcode: 'NG9 1AA',
        skills: ['general'],
        priced: false,
      });
      await withBusiness(proofDb.db, proofBusiness, async (scope) => {
        // His pay clears the floor at the standard price and not at 15% off.
        await setHandymanRateCard(scope, {
          partyId: contractor,
          hourlyPence: 3800,
          minimumChargePence: 6000,
          materialsMarkupBps: 2700,
          by,
        });
        const id = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: contractor,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: by,
          subjectId: id,
          payload: { jobId, contractorPartyId: contractor, role: 'lead' },
          idempotencyKey: `test:assignment:${id}`,
          jobId,
        });
      });
      const client = new FakeModelClient({
        specialist: () => ({
          lines: [
            {
              line_key: null,
              description: 'Invented two-hour fixing job',
              hours: 2,
              category: 'other',
              materials: [],
              confidence: 0.95,
              assumptions: [],
              not_included: [],
            },
          ],
          open_questions: [],
          no_catalogue_match: [],
          explanation: 'Complete the invented fixing work.',
        }),
      });
      const initial = await heldForBen(proofDb.db, proofBusiness, () =>
        draftWithQuoteAgent(proofDb.db, proofBusiness, { jobId }, { client, vroom: null, now: () => NOW }),
      );
      const sourceId = initial.drafted!.versionId;
      const load = (id: string) =>
        withBusiness(proofDb.db, proofBusiness, (scope) => loadQuoteVersion(scope, id));
      // Two hours of 'other' at Handy's £67.
      expect((await load(sourceId))!.totalPence).toBe(13_400);
      await setBundle(true);
      await queueRedraft(
        proofDb.db,
        proofBusiness,
        sourceId,
        'Please redraft this same invented two-hour scope.',
      );
      const queued = await proofDb.admin<{ id: string; payload: { jobId: string; versionId: string } }>(
        "select id,payload from queue.jobs where type='quote.redraft' and payload->>'versionId'=$1",
        [sourceId],
      );
      expect(queued).toHaveLength(1);
      const handler = queueHandlers({
        db: proofDb.db,
        payments: createFakePaymentProvider(),
        quoteAgent: { client, vroom: null },
      })['quote.redraft'];
      const result = (await handler(
        {
          id: queued[0]!.id,
          businessId: proofBusiness.businessId,
          type: 'quote.redraft',
          payload: queued[0]!.payload,
          attempt: 1,
        },
        NOW,
      )) as { versionId: string };
      const redraft = (await load(result.versionId))!;
      // The configured 15% discount rounds to £20 off, and £114 does not clear the floor at his pay:
      // the discount is withdrawn and the redraft stands at the standard £134.
      expect(redraft.totalPence).toBe(13_400);
      expect(redraft.pricing).toMatchObject({ marginCheckPassed: true, payRateCard: { hourlyPence: 3800 } });
      const basis = (redraft.pricing as { factorBasis: PriceFactorBasis }).factorBasis;
      expect(basis.adjustments).toContainEqual(
        expect.objectContaining({
          name: 'economics_discount_limit',
          amountPence: 2000,
        }),
      );
      expect(replayPriceFactors(basis).totalPence).toBe(redraft.totalPence);
      expect(await load(sourceId)).toMatchObject({ status: 'superseded', totalPence: 13_400 });
      // The viable redraft goes out as it lands.
      expect(redraft.status).toBe('approved');
    } finally {
      await proofDb.close();
    }
  });

  it.each([true, false])('uses stored questions on a replayed gate draft (held: %s)', async (held) => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    let replay = false;
    const questions = held ? FIRST.open_questions : [];
    const client = new FakeModelClient({
      specialist: () => ({
        ...FIRST,
        open_questions: replay ? (held ? [] : FIRST.open_questions) : questions,
      }),
    });
    const input = {
      jobId,
      lines: [{ lineId: 'tap', title: 'Repair the tap', category: 'plumbing_minor' as const }],
      gate: { redraftOf: null, answers: [] },
    };
    const deps = {
      llm: createFakeModel(),
      runner: createFakeRunner(async () => {}),
      quoteAgent: { client, now: () => NOW },
    };
    const first = await draftScopedQuote(t.db, business, input, deps);
    replay = true;
    const second = await draftScopedQuote(t.db, business, input, deps);
    expect(second.created).toBe(false);
    expect(second.versionId).toBe(first.versionId);
    expect(second.openQuestions).toEqual(first.openQuestions);
    expect(second.awaitingAnswers).toBe(held);
    expect(second.openQuestions?.some((q) => q.impact === 'high')).toBe(held);
    const stored = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, second.versionId));
    expect(stored?.openQuestions).toEqual(first.openQuestions);
  });

  // The golden conversation's live run (23 Oct 2026): each redraft asked one more high-impact question
  // (a fire door, then solid or hollow), so the draft never reached a handyman. Once the case has had
  // its reopen, the draft's questions are its assumptions and its price link goes (customer picks).
  it('writes a high-impact question as an assumption once the reopen is spent, and sends the draft', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    const drafted = await draftScopedQuote(
      t.db,
      business,
      {
        jobId,
        lines: [{ lineId: 'tap', title: 'Repair the tap', category: 'plumbing_minor' as const }],
        gate: { redraftOf: null, answers: [], reopenSpent: true },
      },
      {
        llm: createFakeModel(),
        runner: createFakeRunner(async () => {}),
        quoteAgent: { client: new FakeModelClient({ specialist: () => FIRST }), now: () => NOW },
      },
    );
    expect(drafted.awaitingAnswers).toBe(false);
    expect(drafted.openQuestions).toEqual([
      {
        question: 'Is there a working isolation valve under the sink?',
        impact: 'medium',
        field: 'isolation_valve',
      },
    ]);
    const stored = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, drafted.versionId));
    expect(stored!.lines[0]!.assumptions).toContain(
      'Still to confirm: Is there a working isolation valve under the sink? The handyman checks this on arrival.',
    );
    expect(
      await t.admin<{ type: string }>(
        "select type from queue.jobs where business_id = $1 and type = 'quote.send_link' and payload->>'versionId' = $2",
        [business.businessId, drafted.versionId],
      ),
    ).toEqual([{ type: 'quote.send_link' }]);
  });

  it.each([
    ['not_known', false],
    ['other', false],
    ['not_known', true],
    ['other', true],
  ] as const)(
    'sends a draft with an open wall type (%s, two jobs: %s) as an assumption',
    async (value, multiple) => {
      const wallKey = multiple ? jobFieldKey('wall_type', 'fit shelves') : 'wall_type';
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        postcode: 'NG9 1AA',
        skills: ['mixed-repair'],
        location: milesNorth(2),
        priced: false,
      });
      const { file, turn } = openConversation(
        {
          personId: business.parties.customer,
          text: 'Please put up shelves, I cannot tell the wall type',
          at: NOW.toISOString(),
        },
        { newId: () => randomUUID() },
      );
      for (const [key, factValue] of [
        ['category', multiple ? 'odd_jobs' : 'shelving'],
        ...(multiple ? [['job_type', 'fit shelves; fit door']] : []),
        [wallKey, value],
      ])
        expect(
          recordFact(file, {
            key: key!,
            value: factValue!,
            source: { kind: 'thread', turnId: turn.id },
            by: 'agent:lead',
            confidence: 0.95,
          }).ok,
        ).toBe(true);
      await withBusiness(t.db, business, (scope) =>
        createCaseFile(scope, {
          file,
          conversationId: business.conversationId,
          partyId: business.parties.customer,
          jobId,
          by: systemActor('test'),
        }),
      );
      await withBusiness(t.db, business, (scope) =>
        setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
      );
      const drafted = await draftScopedQuote(
        t.db,
        business,
        {
          jobId,
          caseFile: file,
          lines: [
            { lineId: 'shelves', title: 'Put up shelves', category: 'shelving' },
            ...(multiple ? [{ lineId: 'door', title: 'Fit door', category: 'door_fitting' as const }] : []),
          ],
          gate: { redraftOf: null, answers: [] },
        },
        {
          llm: createFakeModel(),
          runner: createFakeRunner(async () => {}),
          quoteAgent: {
            client: new FakeModelClient({
              specialist: (): QuoteAgentOutput => {
                const line = (line_key: string, description: string, category: string) => ({
                  line_key,
                  description,
                  hours: 1.5,
                  materials: [],
                  confidence: 0.7,
                  category,
                  not_included: [],
                  assumptions: [],
                });
                return {
                  lines: [
                    line('shelves', 'Put up shelves', 'shelving'),
                    ...(multiple ? [line('door', 'Fit door', 'door_fitting')] : []),
                  ],
                  open_questions: [
                    { question: 'What is the wall type?', impact: 'high', field: 'wall_type' },
                  ],
                  no_catalogue_match: [],
                  explanation: multiple
                    ? 'We will put up your shelves and fit your door.'
                    : 'We will put up your shelves.',
                };
              },
            }),
            now: () => NOW,
          },
        },
      );
      expect(drafted.awaitingAnswers).toBe(false);
      const versionId = drafted.versionId;
      const stored = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, versionId));
      expect(stored!.openQuestions).toEqual([expect.objectContaining({ impact: 'medium' })]);
      expect(stored!.lines[0]!.assumptions).toContain(
        'Still to confirm: What is the wall type? The handyman checks this on arrival.',
      );
      expect(
        await t.admin<{ type: string }>(
          "select type from queue.jobs where business_id = $1 and type = 'quote.send_link' and payload->>'versionId' = $2",
          [business.businessId, versionId],
        ),
      ).toEqual([{ type: 'quote.send_link' }]);
    },
  );

  // The local messaging bench, 5 Nov 2026 (the captain: "why was 2x quotes created?"): a curtain pole
  // case passed the gate, the quote agent's draft asked at high impact what the walls above the
  // windows were, filed under `assumptions`, so the draft waited, the customer was asked, and their
  // answer drafted a second version. The wall above a window is the quote's assumption (taxonomy
  // version 8): the first draft is offered, and it is the only version.
  it('sends a curtain pole draft that asks about the wall as it is: one version, the assumption stated', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    const { file, turn } = openConversation(
      {
        personId: business.parties.customer,
        text: 'I have moved into a new house and have 3 large windows I want curtain poles fitting on',
        at: NOW.toISOString(),
      },
      { newId: () => randomUUID() },
    );
    for (const [key, value] of [
      ['category', 'curtain_poles'],
      ['job_type', 'fit curtain poles'],
      ['pole_count', '3'],
      ['customer_supplies_poles', 'true'],
    ])
      expect(
        recordFact(file, {
          key: key!,
          value: value!,
          source: { kind: 'thread', turnId: turn.id },
          by: 'agent:lead',
          confidence: 0.95,
        }).ok,
      ).toBe(true);
    await withBusiness(t.db, business, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: business.conversationId,
        partyId: business.parties.customer,
        jobId,
        by: systemActor('test'),
      }),
    );
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    const wallQuestion = 'What are the walls above the windows made of?';
    const drafted = await draftScopedQuote(
      t.db,
      business,
      {
        jobId,
        caseFile: file,
        lines: [{ lineId: 'poles', title: 'Fit three curtain poles', category: 'curtain_blinds' }],
        gate: { redraftOf: null, answers: [] },
      },
      {
        llm: createFakeModel(),
        runner: createFakeRunner(async () => {}),
        quoteAgent: {
          client: new FakeModelClient({
            specialist: () => ({
              ...FIRST,
              lines: [
                {
                  ...FIRST.lines[0]!,
                  description: 'Fit three customer-supplied curtain poles',
                  category: 'curtain_blinds',
                  materials: [],
                  assumptions: ['Poles come with their brackets and fixings'],
                },
              ],
              open_questions: [{ question: wallQuestion, impact: 'high', field: 'assumptions' }],
            }),
          }),
          now: () => NOW,
        },
      },
    );
    // Not held for the customer's answer: it goes to the handyman.
    expect(drafted.awaitingAnswers).toBe(false);
    const versionId = drafted.versionId;
    const stored = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, versionId));
    expect(stored!.openQuestions).toEqual([
      expect.objectContaining({ question: wallQuestion, impact: 'medium' }),
    ]);
    expect(stored!.lines[0]!.assumptions).toContain('Assumes solid brick or block wall');
    expect(stored!.lines[0]!.assumptions).not.toContain(
      `Still to confirm: ${wallQuestion} The handyman checks this on arrival.`,
    );
    expect(
      await t.admin<{ type: string }>(
        "select type from queue.jobs where business_id = $1 and type = 'quote.send_link' and payload->>'versionId' = $2",
        [business.businessId, versionId],
      ),
    ).toEqual([{ type: 'quote.send_link' }]);
    expect(
      await t.admin<{ n: number }>(
        'select count(*)::int as n from quote_versions where business_id = $1 and quote_id = $2',
        [business.businessId, drafted.quoteId],
      ),
    ).toEqual([{ n: 1 }]);
  });

  it('keeps stored gate questions when a failed replay falls back to the engine', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    let replay = false;
    const client = new FakeModelClient({
      specialist: () => {
        if (replay) throw new Error('quote agent unavailable');
        return FIRST;
      },
    });
    const input = {
      jobId,
      lines: [{ lineId: 'tap', title: 'Repair the tap', category: 'plumbing_minor' as const }],
      gate: { redraftOf: null, answers: [] },
    };
    const deps = {
      llm: createFakeModel(),
      runner: createFakeRunner(async () => {}),
      quoteAgent: { client, now: () => NOW },
    };
    const first = await draftScopedQuote(t.db, business, input, deps);
    expect(first.awaitingAnswers).toBe(true);
    replay = true;
    const second = await draftScopedQuote(t.db, business, input, deps);
    expect(second.created).toBe(false);
    expect(second.versionId).toBe(first.versionId);
    expect(second.openQuestions).toEqual(first.openQuestions);
    expect(second.awaitingAnswers).toBe(true);
  });

  it.each(['withdrawal', 'pending', 'retry'] as const)(
    'fences queued redraft currentness while preserving receipts: %s',
    async (mode) => {
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        postcode: 'NG9 1AA',
        skills: ['plumbing_minor'],
        location: milesNorth(2),
        priced: false,
      });
      await holdJob(jobId);
      const first = await heldForBen(t.db, business, () =>
        draftAgentQuote(
          t.db,
          business,
          {
            jobId,
            pricedForPartyId: null,
            lines: [
              {
                lineKey: 'tap',
                description: 'Repair the tap',
                category: 'plumbing_minor',
                minutes: 90,
                materials: [],
                confidence: 0.9,
                assumptions: [],
              },
            ],
            openQuestions: [],
            explanation: 'Repair the tap',
            flexDays: {},
            attemptKey: randomUUID(),
          },
          NOW,
        ),
      );
      await queueRedraft(t.db, business, first.versionId, 'Valve confirmed.');
      const before = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, first.versionId));
      const newerInput = async () =>
        withBusiness(t.db, business, async (scope) => {
          const conversationId = randomUUID();
          await scope.tx.insert(schema.conversations).values({
            id: conversationId,
            businessId: scope.businessId,
            partyId: business.parties.customer,
            jobId,
          });
          await appendEvent(scope, {
            type: 'conversation.opened',
            actor: systemActor('test'),
            subjectId: conversationId,
            payload: { partyId: business.parties.customer },
            idempotencyKey: conversationId,
            jobId,
          });
          const turnId = randomUUID();
          await scope.tx.insert(schema.turns).values({
            id: turnId,
            businessId: scope.businessId,
            conversationId,
            direction: 'inbound',
            channel: 'whatsapp',
            partyIdentifierId: business.customerPhoneIdentifierId,
            status: 'received',
            body: 'Cancel all the work.',
            retentionClass: 'conversation',
            jobId,
          });
          await appendEvent(scope, {
            type: 'turn.recorded',
            actor: systemActor('test'),
            subjectId: turnId,
            payload: { conversationId, direction: 'inbound', channel: 'whatsapp', jobId },
            idempotencyKey: turnId,
            jobId,
          });
          if (mode !== 'pending') await reviewQuoteScope(scope, { jobId, turnId, by: systemActor('test') });
        });
      const captured: string[] = [];
      const client = new FakeModelClient({
        specialist: async ({ user }) => {
          captured.push(user);
          if (mode !== 'retry') await newerInput();
          return REDRAFT;
        },
      });
      const handler = queueHandlers({
        db: t.db,
        payments: createFakePaymentProvider(),
        quoteAgent: { client },
      })['quote.redraft'];
      const work: QueueWork<'quote.redraft'> = {
        id: randomUUID(),
        type: 'quote.redraft',
        businessId: business.businessId,
        payload: { jobId, versionId: first.versionId },
        attempt: 1,
      };
      if (mode === 'retry') {
        const result = await handler(work, NOW);
        await newerInput();
        expect(await handler({ ...work, attempt: 2 }, NOW)).toEqual({
          ...(result as object),
          created: false,
        });
      } else {
        await expect(handler(work, NOW)).rejects.toMatchObject({ name: 'StaleQuoteScopeError' });
        expect(
          await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, first.versionId)),
        ).toEqual(before);
      }
      expect(captured[0]).toContain('Valve confirmed.');
      const versions = await t.admin<{ scope_version: number }>(
        'select v.scope_version from quote_versions v join quotes q on q.business_id=v.business_id and q.id=v.quote_id where q.business_id=$1 and q.job_id=$2',
        [business.businessId, jobId],
      );
      expect(versions).toHaveLength(mode === 'retry' ? 2 : 1);
      expect(versions.every((v) => v.scope_version === before!.scopeVersion)).toBe(true);
      const jobs = await t.admin<{ scope_version: number }>(
        'select scope_version from jobs where business_id=$1 and id=$2',
        [business.businessId, jobId],
      );
      expect(jobs[0]!.scope_version).toBe(before!.scopeVersion + (mode === 'pending' ? 0 : 1));
    },
  );
  it('replays a queued redraft once and preserves each scoped line’s metadata', async () => {
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['mixed-repair'],
      location: milesNorth(2),
      priced: false,
    });
    await holdJob(jobId);
    await withBusiness(t.db, business, (scope) =>
      setQuotingSetting(scope, 'quoting.drafter', 'quote_agent', systemActor('test')),
    );
    const output: QuoteAgentOutput = {
      lines: [
        { ...FIRST.lines[0]!, line_key: 'tap', assumptions: [] },
        {
          ...FIRST.lines[0]!,
          line_key: 'shelf',
          description: 'Fit a customer-supplied shelf',
          materials: [],
          assumptions: [],
        },
      ],
      open_questions: [],
      no_catalogue_match: [],
      explanation: 'Repair the tap and fit the shelf.',
    };
    const client = new FakeModelClient({
      specialist: ({ user }) =>
        user.includes('Prior attempt')
          ? {
              ...output,
              lines: [
                {
                  ...output.lines[0]!,
                  assumptions: ['Isolation valve works'],
                  not_included: ['Pipe replacement'],
                },
                {
                  ...output.lines[1]!,
                  assumptions: ['Customer supplies the shelf'],
                  not_included: ['Painting'],
                },
              ],
            }
          : output,
    });
    const first = await heldForBen(t.db, business, () =>
      draftScopedQuote(
        t.db,
        business,
        {
          jobId,
          lines: [
            {
              lineId: 'tap',
              title: 'Repair the tap',
              category: 'plumbing_minor',
              assumptions: ['Isolation valve works'],
              notIncluded: ['Pipe replacement'],
            },
            {
              lineId: 'shelf',
              title: 'Fit a shelf',
              category: 'carpentry',
              assumptions: ['Customer supplies the shelf'],
              notIncluded: ['Painting'],
            },
          ],
        },
        {
          llm: createFakeModel(),
          runner: createFakeRunner(async () => {}),
          quoteAgent: { client, now: () => NOW },
        },
      ),
    );
    await queueRedraft(t.db, business, first.versionId, 'Both tasks are confirmed.');
    const handlers = queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
      quoteAgent: { client },
    });
    const work: QueueWork<'quote.redraft'> = {
      id: 'redraft-retry',
      type: 'quote.redraft',
      businessId: business.businessId,
      payload: { jobId, versionId: first.versionId },
      attempt: 1,
    };
    const second = await handlers['quote.redraft'](work, NOW);
    expect(second).toMatchObject({ created: true });
    expect(await handlers['quote.redraft']({ ...work, attempt: 2 }, NOW)).toEqual({
      ...(second as object),
      created: false,
    });
    const versions = await t.admin<{ id: string }>(
      'select v.id from quote_versions v join quotes q on q.business_id = v.business_id and q.id = v.quote_id where v.business_id = $1 and q.job_id = $2 order by v.version_no',
      [business.businessId, jobId],
    );
    expect(versions).toHaveLength(2);
    for (const row of versions) {
      const version = (await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, row.id)))!;
      expect(version.lines).toMatchObject([
        {
          lineKey: 'tap',
          category: 'plumbing_minor',
          assumptions: ['Isolation valve works'],
          notIncluded: ['Pipe replacement'],
        },
        {
          lineKey: 'shelf',
          category: 'carpentry',
          assumptions: ['Customer supplies the shelf'],
          notIncluded: ['Painting'],
        },
      ]);
    }
    expect(client.calls[0]!.user).toContain('Customer supplies the shelf');
    for (const call of client.calls.slice(1)) {
      expect(call.user).toContain('Both tasks are confirmed.');
      expect(call.user).toContain('Pipe replacement');
    }
  });
  // The founder, 4 Dec 2026: when the customer changes one job, Ben's price stays on the jobs the
  // change did not touch and Handy prices the rest.
  it('keeps the price Ben typed on a job a change left alone, through each re-price', async () => {
    const handyman = await addTestHandyman(t.db, business, {
      skills: ['kept-price'],
      base: milesNorth(2),
      now: NOW,
    });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(
        scope,
        { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
        NOW,
      ),
    );
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['kept-price'],
      location: milesNorth(2),
      priced: false,
    });
    const bens = (typedPricePence?: number) => ({
      jobId,
      byPartyId: business.parties.operator,
      request: {
        jobs: [
          {
            lineKey: 'shelves',
            title: 'Put up two shelves',
            category: 'carpentry' as const,
            minutes: 120,
            materials: [],
            steps: ['Fix both shelves level'],
            assumptions: [],
            notIncluded: [],
            ...(typedPricePence ? { typedPricePence } : {}),
          },
          {
            lineKey: 'tap',
            title: 'Replace the kitchen mixer tap cartridge',
            category: 'plumbing_minor' as const,
            minutes: 60,
            materials: [],
            steps: [],
            assumptions: [],
            notIncluded: [],
          },
        ],
      },
    });
    const handys = await previewManualQuote(t.db, business, bens());
    const typedPricePence = handys.jobs[0]!.amountPence + 1700;
    const checked = await previewManualQuote(t.db, business, bens(typedPricePence));
    const sent = await startManualQuote(t.db, business, {
      ...bens(typedPricePence),
      previewKey: checked.previewKey,
    });
    // The change is to the tap. Handy's reading of the shelves differs from Ben's time all the same.
    const redraft = (tapHours: number, shelvesUnchanged: boolean): QuoteAgentOutput => ({
      lines: [
        {
          ...FIRST.lines[0]!,
          line_key: 'shelves',
          description: 'Put up two shelves',
          category: 'carpentry',
          hours: 3,
          materials: [],
          assumptions: [],
          unchanged: shelvesUnchanged,
        },
        { ...FIRST.lines[0]!, line_key: 'tap', hours: tapHours, assumptions: [], unchanged: false },
      ],
      open_questions: [],
      no_catalogue_match: [],
      explanation: 'Two shelves put up and the tap repaired.',
    });
    const reprice = (sourceVersionId: string, output: QuoteAgentOutput) =>
      draftScopedQuote(
        t.db,
        business,
        {
          jobId,
          lines: [
            {
              lineId: 'line_1',
              title: 'Replace the tap too',
              category: 'plumbing_minor',
              assumptions: [],
              notIncluded: [],
            },
          ],
          reprice: { sourceVersionId },
        },
        {
          llm: createFakeModel(),
          runner: createFakeRunner(async () => {}),
          quoteAgent: { client: new FakeModelClient({ specialist: () => output }), now: () => NOW },
        },
      );
    const load = (id: string) => withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, id));

    const changed = await reprice(sent.versionId, redraft(2, true));
    expect(changed.versionId).not.toBe(sent.versionId);
    expect((await load(changed.versionId))!.lines).toMatchObject([
      {
        lineKey: 'shelves',
        minutes: 120,
        linePence: typedPricePence,
        scopeSteps: ['Fix both shelves level'],
      },
      { lineKey: 'tap', minutes: 120 },
    ]);
    // Nothing more changes: the quote stands as it is, Ben's price with it.
    const same = await reprice(changed.versionId, redraft(2, true));
    expect(same).toMatchObject({ versionId: changed.versionId, unchanged: true });
    // The shelves themselves change: Handy prices them.
    const shelves = await reprice(changed.versionId, redraft(2.25, false));
    const priced = (await load(shelves.versionId))!.lines[0]!;
    expect(priced.minutes).toBe(180);
    expect(priced.linePence).not.toBe(typedPricePence);
  });
  // The founder, 4 Dec 2026, on the jobs Handy's redraft would file or fold differently: a job Ben
  // added in his own words is General fixing, and he may quote a TV and its cables apart.
  it('keeps Ben’s price on untouched TV and floorboard jobs the redraft files differently', async () => {
    const handyman = await addTestHandyman(t.db, business, {
      skills: ['kept-added'],
      base: milesNorth(2),
      now: NOW,
    });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(
        scope,
        { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
        NOW,
      ),
    );
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['kept-added'],
      location: milesNorth(2),
      priced: false,
    });
    // Each job as Ben adds it, and the kind of work Handy's redraft files it under.
    const added = [
      ['tap', 'Replace the kitchen mixer tap cartridge', 'plumbing_minor', 60],
      ['floor', 'Fix a loose floorboard', 'carpentry', 30],
      ['tv', 'Mount a TV', 'tv_mounting', 60],
      ['cables', 'Hide the TV cables', 'general_fixing', 30],
    ] as const;
    const bens = (typed: ReadonlyArray<number | null> = []) => ({
      jobId,
      byPartyId: business.parties.operator,
      request: {
        jobs: added.map(([lineKey, title, category, minutes], i) => ({
          lineKey,
          title,
          category: lineKey === 'tap' ? category : ('general_fixing' as const),
          minutes,
          materials: [],
          steps: [],
          assumptions: [],
          notIncluded: [],
          ...(typed[i] ? { typedPricePence: typed[i]! } : {}),
        })),
      },
    });
    const handys = await previewManualQuote(t.db, business, bens());
    const typed = handys.jobs.map((job, i) => (i ? job.amountPence + 900 : null));
    const checked = await previewManualQuote(t.db, business, bens(typed));
    const sent = await startManualQuote(t.db, business, { ...bens(typed), previewKey: checked.previewKey });
    const { file, turn } = openConversation(
      { personId: business.parties.customer, text: 'The tap needs more doing to it', at: NOW.toISOString() },
      { newId: () => randomUUID() },
    );
    await withBusiness(t.db, business, (scope) =>
      createCaseFile(scope, {
        file,
        conversationId: business.conversationId,
        partyId: business.parties.customer,
        jobId,
        by: systemActor('test'),
      }),
    );
    await withBusiness(t.db, business, async (scope) => {
      await scope.tx.insert(schema.turns).values({
        id: turn.id,
        businessId: scope.businessId,
        conversationId: business.conversationId,
        direction: 'inbound',
        channel: 'whatsapp',
        partyIdentifierId: business.customerPhoneIdentifierId,
        status: 'received',
        body: turn.body,
        retentionClass: 'conversation',
        jobId,
      });
      await appendEvent(scope, {
        type: 'turn.recorded',
        actor: systemActor('test'),
        subjectId: turn.id,
        payload: {
          conversationId: business.conversationId,
          direction: 'inbound',
          channel: 'whatsapp',
          jobId,
        },
        idempotencyKey: turn.id,
        jobId,
      });
    });
    // A re-price is told every job on the quote: the thread here names only the tap.
    expect(
      await scopeReprice(t.db, business, { now: () => NOW, amendable: async () => true }).begin(file, turn),
    ).toEqual({
      sourceVersionId: sent.versionId,
      standing: added.map(([, title]) => title),
    });
    const redraft: QuoteAgentOutput = {
      lines: added.map(([key, description, category, minutes]) => ({
        ...FIRST.lines[0]!,
        line_key: key,
        description,
        category,
        // Only the tap changes.
        hours: key === 'tap' ? 2 : minutes / 60,
        materials: [],
        assumptions: [],
        unchanged: key !== 'tap',
      })),
      open_questions: [],
      no_catalogue_match: [],
      explanation: 'The tap, a floorboard and the TV.',
    };
    let asked: FakeModelClient['calls'] = [];
    const reprice = async (sourceVersionId: string, titles: string[], ...answers: QuoteAgentOutput[]) => {
      let asks = 0;
      const client = new FakeModelClient({
        specialist: () => answers[Math.min(asks++, answers.length - 1)]!,
      });
      asked = client.calls;
      const drafted = await draftScopedQuote(
        t.db,
        business,
        {
          jobId,
          lines: titles.map((title, i) => ({
            lineId: `line_${i + 1}`,
            title,
            category: 'plumbing_minor' as const,
            assumptions: [],
            notIncluded: [],
          })),
          reprice: { sourceVersionId },
        },
        {
          llm: createFakeModel(),
          runner: createFakeRunner(async () => {}),
          quoteAgent: { client, now: () => NOW },
        },
      );
      return withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, drafted.versionId));
    };
    // As a real drafter answered on 5 Dec 2026: the untouched cable work folded into the mount.
    const folded: QuoteAgentOutput = {
      ...redraft,
      lines: redraft.lines
        .filter((line) => line.line_key !== 'cables')
        .map((line) => ({ ...line, ...(line.line_key === 'tv' ? { hours: 1.5, unchanged: false } : {}) })),
    };
    const read = ['Replace the tap too', ...added.slice(1).map(([, title]) => title)];
    // Answering so twice stores nothing: the quote she has stands.
    await expect(reprice(sent.versionId, read, folded)).rejects.toThrow('without its own line');
    // The first ask already says the cables are quoted on their own: a real drafter that read them
    // in the mount's detail too folded them in, and folded them in again when asked once more.
    expect(asked[0]!.user).toMatch(/Quoted on their own: [^\n]*cables "Hide the TV cables"/);
    // Asked once more by name, it answers the cables apart.
    const version = await reprice(sent.versionId, read, folded, redraft);
    expect(version!.lines).toMatchObject([
      { lineKey: 'tap', minutes: 120 },
      ...added.slice(1).map(([lineKey, , , minutes], i) => ({
        lineKey,
        category: 'general_fixing',
        minutes,
        linePence: typed[i + 1],
      })),
    ]);
    // A second TV: the mount's count moves, its cable work is still as Ben quoted it.
    const twoTvs = await reprice(version!.id, ['Mount two TVs'], {
      ...redraft,
      lines: redraft.lines.map((line) => ({
        ...line,
        ...(line.line_key === 'tv' ? { description: 'Mount two TVs', hours: 2, unchanged: false } : {}),
        ...(line.line_key === 'tap' ? { unchanged: true } : {}),
      })),
    });
    expect(twoTvs!.lines).toMatchObject([
      { lineKey: 'tap' },
      { lineKey: 'floor', linePence: typed[1] },
      { lineKey: 'tv', minutes: 120 },
      { lineKey: 'cables', minutes: 30, linePence: typed[3] },
    ]);
    expect(twoTvs!.lines[2]!.linePence).not.toBe(typed[2]);
  });

  // The founder, 4 Dec 2026, with what a real drafter answered on 5 Dec 2026: it kept the names the
  // reading gave the jobs (line_1, line_2), not the keys they hold on the quote, and in a later run
  // copied back the job she had taken off from the earlier quote it was shown.
  it('keeps Ben’s price under the reading’s names for the jobs, and drops the one she took off', async () => {
    const handyman = await addTestHandyman(t.db, business, {
      skills: ['kept-named'],
      base: milesNorth(2),
      now: NOW,
    });
    await withBusiness(t.db, business, (scope) =>
      vetHandyman(
        scope,
        { partyId: handyman, approved: true, insuredUntil: '2027-11-01', by: systemActor('test') },
        NOW,
      ),
    );
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['kept-named'],
      location: milesNorth(2),
      priced: false,
    });
    const added = [
      ['4d6c0a52-6f1e-4f55-9a57-0c9d9a1b7e01', 'Replace the kitchen mixer tap cartridge', 60],
      ['4d6c0a52-6f1e-4f55-9a57-0c9d9a1b7e02', 'Fix a loose floorboard in the hall', 30],
      ['4d6c0a52-6f1e-4f55-9a57-0c9d9a1b7e03', 'Repair the side gate latch', 30],
    ] as const;
    const bens = (typed?: number) => ({
      jobId,
      byPartyId: business.parties.operator,
      request: {
        jobs: added.map(([lineKey, title, minutes], i) => ({
          lineKey,
          title,
          category: 'general_fixing' as const,
          minutes,
          materials: [],
          steps: [],
          assumptions: [],
          notIncluded: [],
          ...(i === 1 && typed ? { typedPricePence: typed } : {}),
        })),
      },
    });
    const handys = await previewManualQuote(t.db, business, bens());
    const typed = handys.jobs[1]!.amountPence + 900;
    const checked = await previewManualQuote(t.db, business, bens(typed));
    const sent = await startManualQuote(t.db, business, { ...bens(typed), previewKey: checked.previewKey });
    const answer: QuoteAgentOutput = {
      lines: [
        {
          ...FIRST.lines[0]!,
          line_key: 'line_1',
          description: 'Replace kitchen mixer tap',
          hours: 1.5,
          assumptions: [],
          unchanged: false,
        },
        {
          ...FIRST.lines[0]!,
          line_key: 'line_2',
          description: 'Refix one loose hall floorboard',
          category: 'carpentry',
          hours: 0.5,
          materials: [],
          assumptions: [],
          unchanged: true,
        },
      ],
      open_questions: [],
      no_catalogue_match: [],
      explanation: 'The tap replaced and the floorboard refixed.',
    };
    let keys: string[] = [];
    const drafted = await draftScopedQuote(
      t.db,
      business,
      {
        jobId,
        lines: [
          {
            lineId: 'line_1',
            title: 'Replace the kitchen mixer tap',
            category: 'plumbing_minor',
            assumptions: [],
            notIncluded: [],
          },
          {
            lineId: 'line_2',
            title: 'Fix a loose floorboard in the hall',
            category: 'carpentry',
            assumptions: [],
            notIncluded: [],
          },
        ],
        reprice: { sourceVersionId: sent.versionId, withdrawn: ['Repair the side gate latch'] },
      },
      {
        llm: createFakeModel(),
        runner: createFakeRunner(async () => {}),
        quoteAgent: {
          // A drafter that names each job by the key it is given for it, and copies back the gate
          // latch wherever the earlier quote shows it one.
          client: new FakeModelClient({
            specialist: ({ user }) => {
              keys = [...user.matchAll(/"lineKey":"([^"]+)","title"/g)].map((match) => match[1]!);
              const gate = user
                .split('\n')
                .filter((text) => text.startsWith('{"lineKey"'))
                .map((text) => JSON.parse(text) as { lineKey: string; description?: string })
                .find((line) => line.description === added[2][1]);
              const lines = answer.lines.map((line, i) => ({ ...line, line_key: keys[i]! }));
              return {
                ...answer,
                lines: gate
                  ? [...lines, { ...lines[1]!, line_key: gate.lineKey, description: added[2][1] }]
                  : lines,
              };
            },
          }),
          now: () => NOW,
        },
      },
    );
    const version = await withBusiness(t.db, business, (scope) => loadQuoteVersion(scope, drafted.versionId));
    expect(version!.lines.map((line) => line.lineKey)).toEqual(['line_1', added[1][0]]);
    expect(version!.lines[1]).toMatchObject({ description: added[1][1], minutes: 30, linePence: typed });
    expect(keys).toEqual(['line_1', added[1][0]]);
  });

  const refreshFixture = async (days: number[], inherited: FlexOptions['tiers'][number]['days']) => {
    const handyman = await addTestHandyman(t.db, business, { skills: ['retain-flex'], days, now: NOW });
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['retain-flex'],
      minutes: 60,
      postcode: 'NG9 1AA',
      location: milesNorth(1),
    });
    await withBusiness(t.db, business, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId,
        contractorPartyId: handyman,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId: handyman, role: 'lead' },
        idempotencyKey: `test:assignment:${id}`,
        jobId,
      });
    });
    const draft = await draftAgentQuote(
      t.db,
      business,
      {
        jobId,
        pricedForPartyId: handyman,
        lines: [
          {
            lineKey: 'tap',
            description: 'Repair tap',
            category: 'plumbing_minor',
            minutes: 60,
            materials: [],
            assumptions: [],
            confidence: 0.9,
          },
        ],
        openQuestions: [],
        explanation: 'Repair tap',
        flexDays: { flex: inherited },
        attemptKey: `retain:${jobId}`,
      },
      NOW,
    );
    return {
      handyman,
      async refresh() {
        const edited = await approveOrEditQuote(
          t.db,
          business,
          {
            versionId: draft.versionId,
            byPartyId: business.parties.operator,
            edit: { lines: [{ lineKey: 'tap', minutes: 75 }] },
          },
          NOW,
        );
        const handler = queueHandlers({
          db: t.db,
          payments: createFakePaymentProvider(),
        })['quote.flex_refresh'];
        expect(
          await handler(
            {
              id: randomUUID(),
              businessId: business.businessId,
              type: 'quote.flex_refresh',
              payload: { versionId: edited.versionId },
              attempt: 1,
            },
            NOW,
          ),
        ).toBe(true);
        const version = (await withBusiness(t.db, business, (scope) =>
          loadQuoteVersion(scope, edited.versionId),
        ))!;
        return (version.flexOptions as FlexOptions).tiers.find((tier) => tier.tier === 'flex')!.days;
      },
    };
  };

  it('retains feasible inherited days beyond the first three ranked suggestions', async () => {
    const inherited = [
      { date: '2026-11-10', slot: 'am', routeReason: 'Keep Tuesday first' },
      { date: '2026-11-09', slot: 'am', routeReason: 'Keep Monday second' },
    ];
    const fixture = await refreshFixture([1, 2, 3, 4, 5], inherited);
    expect(await fixture.refresh()).toEqual(inherited);
  });

  it('keeps the planner-verified half when an inherited morning becomes occupied', async () => {
    // Monday 9th: Thursday 5th and Friday 6th are Priority's, so the page shows no Flex day in them.
    const inherited = [{ date: '2026-11-09', slot: 'am', routeReason: 'Keep the inherited reason' }];
    const fixture = await refreshFixture([1, 2, 3, 4, 5], inherited);
    const bookedJob = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      skills: ['retain-flex'],
      minutes: 60,
      postcode: 'NG9 1AA',
      location: milesNorth(1),
    });
    await withBusiness(t.db, business, async (scope) => {
      const id = randomUUID();
      await scope.tx.insert(schema.assignments).values({
        id,
        businessId: scope.businessId,
        jobId: bookedJob,
        contractorPartyId: fixture.handyman,
        role: 'lead',
      });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId: bookedJob, contractorPartyId: fixture.handyman, role: 'lead' },
        idempotencyKey: `test:assignment:${id}`,
        jobId: bookedJob,
      });
      const held = await holdSlot(
        scope,
        {
          jobId: bookedJob,
          contractorPartyId: fixture.handyman,
          day: '2026-11-09',
          slot: 'am',
          minutes: 60,
          by: systemActor('test'),
        },
        NOW,
      );
      await confirmBooking(scope, { bookingId: held.bookingId, by: systemActor('test') }, NOW);
    });
    expect(await fixture.refresh()).toEqual([{ ...inherited[0], slot: 'pm' }]);
  });

  const checkPackedRefresh = async (minutes: number) => {
    // Monday to Wednesday: Monday 9th is his next working day, so Priority's; Flex starts on Tuesday.
    const handyman = await addTestHandyman(t.db, business, {
      skills: ['packed-flex'],
      days: [1, 2, 3],
      now: NOW,
    });
    const addLead = async (minutes: number, booked = false) => {
      const jobId = await addTestJob(t.db, business, {
        customerPartyId: business.parties.customer,
        skills: ['packed-flex'],
        minutes,
        postcode: 'NG9 1AA',
        location: milesNorth(1),
      });
      await withBusiness(t.db, business, async (scope) => {
        const id = randomUUID();
        await scope.tx.insert(schema.assignments).values({
          id,
          businessId: scope.businessId,
          jobId,
          contractorPartyId: handyman,
          role: 'lead',
        });
        await appendEvent(scope, {
          type: 'assignment.made',
          actor: systemActor('test'),
          subjectId: id,
          payload: { jobId, contractorPartyId: handyman, role: 'lead' },
          idempotencyKey: `test:assignment:${id}`,
          jobId,
        });
        if (booked) {
          const held = await holdSlot(
            scope,
            {
              jobId,
              contractorPartyId: handyman,
              day: '2026-11-10',
              slot: 'am',
              minutes,
              by: systemActor('test'),
            },
            NOW,
          );
          await confirmBooking(scope, { bookingId: held.bookingId, by: systemActor('test') }, NOW);
        }
      });
      return jobId;
    };
    await addLead(60, true);
    await addLead(180);
    const jobId = await addLead(60);
    const ranked = [
      { date: '2026-11-11', slot: 'am', routeReason: 'Keep this route reason' },
      { date: '2026-11-10', slot: 'pm', routeReason: 'Only sixty minutes remain' },
    ];
    const tools = quoteAgentTools(
      t.db,
      business,
      {
        jobId,
        postcode: 'NG9 1AA',
        ...milesNorth(1),
      },
      { now: NOW },
    );
    expect((await tools.suggest_slots(handyman, 'NG9 1AA', 'flex', 60)).days).toContainEqual(
      expect.objectContaining({ date: '2026-11-10', slot: 'pm' }),
    );
    const draft = await draftAgentQuote(
      t.db,
      business,
      {
        jobId,
        pricedForPartyId: handyman,
        lines: [
          {
            lineKey: 'tap',
            description: 'Repair tap',
            category: 'plumbing_minor',
            minutes: 60,
            materials: [],
            assumptions: [],
            confidence: 0.9,
          },
        ],
        openQuestions: [],
        explanation: 'Repair tap',
        flexDays: { pick_a_day: ranked, flex: ranked, relax: ranked },
        attemptKey: `packed:${jobId}`,
      },
      NOW,
    );
    const reserve = (reserveBps: number) =>
      withBusiness(t.db, business, (scope) =>
        setCostAssumptions(scope, { ...DEFAULT_COST_ASSUMPTIONS, reserveBps }, systemActor('test')),
      );
    // With the whole price reserved the longer edit falls short of its costs, so it is held.
    if (minutes === 180) await reserve(10_000);
    let edited = await approveOrEditQuote(
      t.db,
      business,
      {
        versionId: draft.versionId,
        byPartyId: business.parties.operator,
        edit: { lines: [{ lineKey: 'tap', minutes }] },
      },
      NOW,
    );
    if (minutes === 180) await reserve(DEFAULT_COST_ASSUMPTIONS.reserveBps);
    if (minutes === 180) {
      expect(edited.status).toBe('held');
      const handler = queueHandlers({
        db: t.db,
        payments: createFakePaymentProvider(),
      })['quote.flex_refresh'];
      expect(
        await handler(
          {
            id: randomUUID(),
            businessId: business.businessId,
            type: 'quote.flex_refresh',
            payload: { versionId: edited.versionId },
            attempt: 1,
          },
          NOW,
        ),
      ).toBe(false);
      await t.admin("update queue.jobs set status = 'done' where business_id = $1 and dedupe_key = $2", [
        business.businessId,
        `quote.flex_refresh:${edited.versionId}`,
      ]);
      await decideHeldQuote(t.db, business, {
        versionId: edited.versionId,
        byPartyId: business.parties.operator,
        decision: 'approve',
      });
      const approvalVersionId = edited.versionId;
      const pendingApproval = await t.admin<{ status: string }>(
        'select status from queue.jobs where business_id = $1 and dedupe_key = $2',
        [business.businessId, `quote.flex_refresh:${approvalVersionId}:approved`],
      );
      expect(pendingApproval).toEqual([{ status: 'pending' }]);
      edited = await approveOrEditQuote(
        t.db,
        business,
        {
          versionId: approvalVersionId,
          byPartyId: business.parties.operator,
          edit: { lines: [{ lineKey: 'tap', materials: [{ skuCode: 'MAT-PTFE', quantity: 1 }] }] },
        },
        NOW,
      );
      expect(edited.status).toBe('approved');
      expect(edited.versionId).not.toBe(approvalVersionId);
      expect(
        await handler(
          {
            id: randomUUID(),
            businessId: business.businessId,
            type: 'quote.flex_refresh',
            payload: { versionId: approvalVersionId },
            attempt: 1,
          },
          NOW,
        ),
      ).toBe(false);
    }
    const queued = await t.admin<{ id: string; payload: { versionId: string } }>(
      "select id, payload from queue.jobs where business_id = $1 and type = 'quote.flex_refresh' and payload->>'versionId' = $2",
      [business.businessId, edited.versionId],
    );
    expect(queued).toHaveLength(1);
    const handler = queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
    })['quote.flex_refresh'];
    const work: QueueWork<'quote.flex_refresh'> = {
      id: queued[0]!.id,
      businessId: business.businessId,
      type: 'quote.flex_refresh',
      payload: queued[0]!.payload,
      attempt: 1,
    };
    expect(await handler(work, NOW)).toBe(true);
    expect(await handler({ ...work, attempt: 2 }, NOW)).toBe(false);
    expect(await handler({ ...work, payload: { versionId: draft.versionId } }, NOW)).toBe(false);
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, edited.versionId),
    ))!;
    // Priority's days are the diary's when the customer looks: the route offers none.
    expect((version.flexOptions as FlexOptions).tiers.map((tier) => tier.days)).toEqual([
      [],
      [ranked[0]],
      [ranked[0]],
      [ranked[0]],
    ]);
    const events = await t.admin<{ type: string }>(
      'select type from events where business_id = $1 and subject_id = $2 and idempotency_key = $3',
      [business.businessId, edited.versionId, `quote.flex_refresh:${edited.versionId}`],
    );
    expect(events).toHaveLength(1);
  };
  it('filters inherited Flex days against packed work after a duration edit', async () => {
    await checkPackedRefresh(75);
  });
  it('passes a pending approval refresh to a material-only successor', async () => {
    await checkPackedRefresh(180);
  });
  it('regenerates an assignee’s Flex days through the worker routing tool once', async () => {
    const selected = await addTestHandyman(t.db, business, {
      skills: ['refresh-flex'],
      days: [2, 4],
      radiusMiles: 15,
      now: NOW,
    });
    const assigned = await addTestHandyman(t.db, business, {
      skills: ['refresh-flex'],
      days: [1, 3],
      radiusMiles: 15,
      now: NOW,
    });
    const jobId = await addTestJob(t.db, business, {
      customerPartyId: business.parties.customer,
      postcode: 'NG9 1AA',
      skills: ['refresh-flex'],
      priced: false,
      location: milesNorth(3),
    });
    await withBusiness(t.db, business, async (scope) => {
      const id = randomUUID();
      await scope.tx
        .insert(schema.assignments)
        .values({ id, businessId: scope.businessId, jobId, contractorPartyId: assigned, role: 'lead' });
      await appendEvent(scope, {
        type: 'assignment.made',
        actor: systemActor('test'),
        subjectId: id,
        payload: { jobId, contractorPartyId: assigned, role: 'lead' },
        idempotencyKey: `test:assignment:${id}`,
        jobId,
      });
    });
    const draft = await heldForBen(t.db, business, () =>
      draftAgentQuote(
        t.db,
        business,
        {
          jobId,
          pricedForPartyId: selected,
          lines: [
            {
              lineKey: 'tap',
              description: 'Repair the kitchen tap',
              category: 'plumbing_minor',
              minutes: 90,
              materials: [],
              assumptions: [],
              confidence: 0.9,
            },
          ],
          openQuestions: [],
          explanation: 'Repair the tap.',
          flexDays: { flex: [{ date: '2026-11-05', routeReason: 'The first handyman’s route' }] },
          attemptKey: `refresh:${jobId}`,
        },
        NOW,
      ),
    );
    const decision = await approveOrEditQuote(
      t.db,
      business,
      { versionId: draft.versionId, byPartyId: business.parties.operator },
      NOW,
    );
    const queued = await t.admin<{ id: string; payload: { versionId: string } }>(
      "select id, payload from queue.jobs where business_id = $1 and type = 'quote.refresh_flex' and payload->>'versionId' = $2",
      [business.businessId, decision.versionId],
    );
    expect(queued).toHaveLength(1);
    const { vroom, asked } = recordedVroom();
    const client = new FakeModelClient({});
    const handler = queueHandlers({
      db: t.db,
      payments: createFakePaymentProvider(),
      quoteAgent: { client, vroom },
    })['quote.refresh_flex'];
    const work: QueueWork<'quote.refresh_flex'> = {
      id: queued[0]!.id,
      businessId: business.businessId,
      type: 'quote.refresh_flex',
      payload: queued[0]!.payload,
      attempt: 1,
    };
    expect(await handler(work, NOW)).toBe(true);
    expect(await handler({ ...work, attempt: 2 }, NOW)).toBe(false);
    expect(await handler({ ...work, payload: { versionId: draft.versionId } }, NOW)).toBe(false);
    const version = (await withBusiness(t.db, business, (scope) =>
      loadQuoteVersion(scope, decision.versionId),
    ))!;
    expect(version.pricedFor).toBe(partyActor(assigned));
    const days = (version.flexOptions as FlexOptions).tiers.find((o) => o.tier === 'flex')!.days;
    // From Wednesday 4th, Priority's 48 hours are Thursday 5th and Friday 6th, a working day of the
    // week, so his Monday 9th is his next day at the ordinary price, not Priority's (date-tiers.ts).
    // Flex offers it first, then his Wednesday 11th and the next Monday.
    expect(days.map((d) => d.date)).toEqual(['2026-11-09', '2026-11-11', '2026-11-16']);
    expect(
      days.every(
        (d) =>
          (d.source === 'vroom' && d.routeReason.includes('drive')) ||
          (d.source === 'vroom' && d.routeReason.includes('base')),
      ),
    ).toBe(true);
    expect(asked.length).toBeGreaterThanOrEqual(3);
    expect(client.calls).toEqual([]);
    const events = await t.admin<{ type: string }>(
      "select type from events where business_id = $1 and subject_id = $2 and type = 'quote.flex_options_set'",
      [business.businessId, decision.versionId],
    );
    expect(events).toHaveLength(1);
  });
});
