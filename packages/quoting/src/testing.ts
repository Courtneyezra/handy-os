/**
 * Fakes for tests: a model client and an agent runner that answer from a script, and the fixture
 * price list as a lookup. The quote fixture helper also drafts through the price writer in the
 * supplied test database scope. No live model or network is called; nothing here is for production.
 */
import { randomUUID } from 'node:crypto';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { refuseProductionHost, systemActor, type JobCategory } from '@handy-os/contracts';
import { FIXTURE_SKUS, type SeededBusiness, type SkuFixture } from '@handy-os/db/testing';
import { and, eq } from 'drizzle-orm';
import type { AgentRunner, AgentRunRequest, AgentTool, ModelClient, StructuredRequest } from './model';
import { estimateOrFallback, type IntakeLine } from './estimator';
import { draftQuoteInTestScope, holdForReview } from './price-writer';
import { loadPricingSettings } from './settings';
import { loadSkuLookup } from './sku';
import { loadQuoteVersion } from './quotes';
import { quoteReviewReasons } from './review';
import { createSkuLookupFrom, type SkuLookup } from './sku';

/**
 * A draft held for the operator's check as one was before AI approval sent them: for the reasons it
 * reads now, or `over_money_line` (the £500 check, kept in the vocabulary so such a hold still reads)
 * when it reads none. Draft it with `awaitingAnswers`, so it has not gone.
 */
export async function holdAsBefore(
  db: Database,
  business: { businessId: string },
  versionId: string,
  now: Date = new Date(),
): Promise<void> {
  await withBusiness(db, business, async (scope) => {
    const version = (await loadQuoteVersion(scope, versionId))!;
    const reasons = await quoteReviewReasons(scope, version);
    await holdForReview(scope, version, reasons.length ? reasons : ['over_money_line'], now);
  });
}

/** An estimate's draft, stored and not taken to AI approval, so it stands as a draft. */
export const draftEstimateUnsent = (
  db: Database,
  business: { businessId: string },
  input: Parameters<typeof draftQuoteInTestScope>[1],
  deps: Parameters<typeof draftQuoteInTestScope>[2],
) => withBusiness(db, business, (scope) => draftQuoteInTestScope(scope, input, deps));

/** The engine's draft from intake, stored and not taken to AI approval, so it stands as a draft. */
export async function draftUnsent(
  db: Database,
  business: { businessId: string },
  input: { jobId: string; intakeLines: IntakeLine[] },
  deps: { llm: ModelClient; runner: AgentRunner },
) {
  const { skuLookup, allowance } = await withBusiness(db, business, async (scope) => {
    const { settings } = await loadPricingSettings(scope);
    return {
      skuLookup: await loadSkuLookup(scope),
      allowance: { setupMinutes: settings.setupMinutes, cleanupMinutes: settings.cleanupMinutes },
    };
  });
  const estimate = await estimateOrFallback(input.intakeLines, {
    runner: deps.runner,
    skuLookup,
    allowance,
  });
  const drafted = await draftEstimateUnsent(
    db,
    business,
    { jobId: input.jobId, estimate },
    { llm: deps.llm, retryDelayMs: 0 },
  );
  return { ...drafted, estimatorFailed: estimate.status === 'failed' ? (estimate.error ?? 'failed') : null };
}

/** The pricing calls' actual output contracts, for provider-boundary regression checks. */
export { PriceLinesAnswer, PolishAnswer, ProposalSummaryAnswer } from './pricing-model';

/** The lines a `price_lines` request asked about, read back out of its system prompt. */
export function linesInPrompt(request: StructuredRequest): Array<{ lineId: string; referencePence: number }> {
  return [...request.system.matchAll(/Line "([^"]+)" \([a-z_]+\): Reference £[\d.]+ \((\d+)p\)/g)].map(
    (m) => ({
      lineId: m[1] ?? '',
      referencePence: Number(m[2]),
    }),
  );
}

export interface FakeModelScript {
  /**
   * What the model suggests for a line, in pence. The default is one and a half times the line's
   * reference. Return a non-positive number to answer with a price the engine must refuse.
   */
  priceFor?: (lineId: string, referencePence: number) => number;
  /** Fields to add to or replace in the `price_lines` answer. */
  answer?: Record<string, unknown>;
  /** Replace the whole `price_lines` behaviour: the n-th call (from 1) resolves or rejects as this does. */
  priceLines?: (request: StructuredRequest, call: number) => unknown;
  /** The polished description; the default returns the text unchanged. */
  polish?: (description: string) => string;
  /** The retried summary; the default is a usable one. */
  summary?: (request: StructuredRequest) => unknown;
}

export interface FakeModel extends ModelClient {
  /** Every request made, in order. */
  calls: StructuredRequest[];
  callsFor(task: StructuredRequest['task']): StructuredRequest[];
}

export const FAKE_SUMMARY =
  "We'll take care of everything on the list in a single visit, working tidily through each task in turn. We'll leave it spotless.";

/** A model client that answers from a script and records what it was asked. */
export function createFakeModel(script: FakeModelScript = {}): FakeModel {
  refuseProductionHost('the fake quoting model');
  const calls: StructuredRequest[] = [];
  let priceCalls = 0;
  const priceFor = script.priceFor ?? ((_id: string, reference: number) => Math.round(reference * 1.5));
  return {
    calls,
    callsFor: (task) => calls.filter((c) => c.task === task),
    async structured(request) {
      calls.push(request);
      if (request.task === 'polish_description')
        return { description: script.polish ? script.polish(request.user) : request.user };
      if (request.task === 'proposal_summary')
        return script.summary ? script.summary(request) : { proposalSummary: FAKE_SUMMARY };
      priceCalls += 1;
      if (script.priceLines) return script.priceLines(request, priceCalls);
      const lines = linesInPrompt(request);
      return {
        lineItems: lines.map((l) => ({
          lineId: l.lineId,
          suggestedPricePence: priceFor(l.lineId, l.referencePence),
          reasoning: 'scripted',
          adjustmentFactors: [],
        })),
        batchDiscountPercent: lines.length >= 3 ? 10 : lines.length === 2 ? 8 : 0,
        batchDiscountReasoning: 'Several jobs in one visit saves setup time',
        confidence: 'high',
        contextualHeadline: 'Taps Fixed, Shelves Up',
        contextualMessage: 'We can get this done in one visit, fixed price so no surprises.',
        jobTopLine: 'Everything on your list, in one visit',
        valueBullets: ['Fixed price — no surprises', 'Photo report on completion', 'Full cleanup included'],
        whatsappValueLines: ['Fixed price — no surprises', 'Photo report on completion'],
        whatsappClosing: "Just tap the link when you're ready and pick your day.",
        proposalSummary: FAKE_SUMMARY,
        ...script.answer,
      };
    },
  };
}

export type ToolCaller = (name: string, input: unknown) => Promise<unknown>;

/**
 * An agent runner that plays a script against the tools it is handed. The script calls tools the
 * way a model would; a tool's refusal comes back as a rejection for the script to react to.
 */
export function createFakeRunner(
  script: (call: ToolCaller, request: AgentRunRequest, attempt: number) => Promise<void>,
): AgentRunner & { requests: AgentRunRequest[] } {
  refuseProductionHost('the fake agent runner');
  const requests: AgentRunRequest[] = [];
  return {
    requests,
    async run(request) {
      requests.push(request);
      const tools = new Map<string, AgentTool>(request.tools.map((t) => [t.name, t]));
      let turns = 0;
      await script(
        async (name, input) => {
          turns += 1;
          const tool = tools.get(name);
          if (!tool) throw new Error(`no tool named ${name}`);
          return tool.run(input);
        },
        request,
        requests.length,
      );
      return { finalText: 'done', turns, model: 'fake-model' };
    },
  };
}

/** The fixture catalogue (or the SKUs given) as a price list the engine can read. */
export function createFixtureSkuLookup(fixtures: readonly SkuFixture[] = FIXTURE_SKUS): SkuLookup {
  refuseProductionHost('the fixture sku lookup');
  const businessId = randomUUID();
  return createSkuLookupFrom(
    fixtures.map((sku) => ({
      id: randomUUID(),
      businessId,
      code: sku.code,
      kind: sku.kind,
      name: sku.name,
      category: sku.category,
      customerDescription: sku.customerDescription ?? null,
      unitLabel: sku.unitLabel ?? null,
      shape: sku.shape ?? null,
      pricePence: sku.pricePence ?? null,
      scheduleMinutes: sku.scheduleMinutes ?? null,
      pricePerUnitPence: sku.pricePerUnitPence ?? null,
      minimumUnits: sku.minimumUnits ?? null,
      minutesPerUnit: sku.minutesPerUnit ?? null,
      setupMinutes: sku.setupMinutes ?? null,
      tiers: sku.tiers ?? null,
      offPeakWeekendPremiumPence: sku.offPeakWeekendPremiumPence ?? 0,
      unitCostPence: sku.unitCostPence ?? null,
      supplier: sku.supplier ?? null,
      supplierItemNumber: sku.supplierItemNumber ?? null,
      materialGroup: null,
      supplierCategory: null,
      brand: null,
      supplierUrl: null,
      imageUrl: null,
      priceIncVatPence: null,
      priceCapturedAt: null,
      isActive: sku.isActive ?? true,
      createdAt: new Date(0),
    })),
  );
}

/**
 * The seed's handyman, who does plumbing, also does these trades, so a job of them that names no
 * place has someone vetted to take it and Handy's price goes out (`eligibleForJob` in
 * @handy-os/scheduling).
 */
export async function addSeedHandymanTrades(
  db: Database,
  business: SeededBusiness,
  trades: readonly JobCategory[],
): Promise<void> {
  await withBusiness(db, business, async (scope) => {
    const [profile] = await scope.tx
      .update(schema.contractorProfiles)
      .set({ skills: ['plumbing', ...trades] })
      .where(
        and(
          eq(schema.contractorProfiles.businessId, scope.businessId),
          eq(schema.contractorProfiles.partyId, business.parties.contractor),
        ),
      )
      .returning({ id: schema.contractorProfiles.id });
    await appendEvent(scope, {
      type: 'contractor.profile_set',
      actor: systemActor('test'),
      subjectId: profile!.id,
      payload: { partyId: business.parties.contractor },
      idempotencyKey: `test:profile:${profile!.id}:trades`,
      partyId: business.parties.contractor,
    });
  });
}

/** Price an invented fixture through the engine and the one writer, before making an offer. */
export async function priceTestJob(
  scope: BusinessScope,
  jobId: string,
  minutes = 60,
  category: JobCategory = 'general_fixing',
  subcategories: string[] = [],
): Promise<void> {
  await draftQuoteInTestScope(
    scope,
    {
      jobId,
      estimate: {
        status: 'complete',
        confidence: 'high',
        model: 'fake',
        job: { setupMinutes: 0, cleanupMinutes: 0, accessNotes: [] },
        lines: [
          {
            lineId: 'fixture',
            title: 'Synthetic repair',
            category,
            subcategories,
            minutesLow: minutes,
            minutesHigh: minutes,
            minutesPoint: minutes,
            materials: [],
            flags: [],
            confidence: 'high',
            reasoning: 'invented fixture',
            timeSource: 'model',
            unresolved: null,
            procedure: [],
            assumptions: [],
            notIncluded: [],
            modelMinutes: minutes,
            addedFromThread: false,
          },
        ],
      },
    },
    { llm: createFakeModel(), retryDelayMs: 0 },
  );
}

/** One invented line of a fixture quote: its words, its category and the price it should come to. */
export interface TestQuoteLine {
  title: string;
  category: JobCategory;
  /** What the line should come to, the customer's price for it. */
  pricePence: number;
  /** Working time; by default the time at which the engine can come to the price is searched for. */
  minutes?: number;
  assumptions?: string[];
  notIncluded?: string[];
}

/**
 * Draft an invented quote, through the engine and the one writer, at the prices given: a quote the
 * customer already had before a test conversation begins. The engine sets every selling price, so
 * each line's working time and suggested price are searched with the engine itself until the line
 * comes to its price; where nothing reaches it exactly, the nearest is drafted. Answers the version drafted and
 * what each line came to.
 */
export async function draftTestQuote(
  scope: BusinessScope,
  jobId: string,
  lines: readonly TestQuoteLine[],
  at?: Date,
): Promise<{ quoteId: string; versionId: string; amountsPence: number[] }> {
  const { priceEstimate } = await import('./estimate-pricing');
  const { loadPricingSettings } = await import('./settings');
  const { loadSkuLookup } = await import('./sku');
  const estimateLine = (line: TestQuoteLine, lineId: string, minutes: number) => ({
    lineId,
    title: line.title,
    category: line.category,
    minutesLow: minutes,
    minutesHigh: minutes,
    minutesPoint: minutes,
    materials: [],
    flags: [],
    confidence: 'high' as const,
    reasoning: 'invented fixture',
    timeSource: 'model' as const,
    unresolved: null,
    procedure: [],
    assumptions: line.assumptions ?? [],
    notIncluded: line.notIncluded ?? [],
    modelMinutes: minutes,
    addedFromThread: false,
  });
  const estimate = (estimated: ReturnType<typeof estimateLine>[]) => ({
    status: 'complete' as const,
    confidence: 'high' as const,
    model: 'fake',
    job: { setupMinutes: 0, cleanupMinutes: 0, accessNotes: [] },
    lines: estimated,
  });
  const { settings } = await loadPricingSettings(scope);
  const skuLookup = await loadSkuLookup(scope);
  const comesTo = async (line: TestQuoteLine, minutes: number, suggested: number) =>
    (
      await priceEstimate(
        { estimate: estimate([estimateLine(line, 'line_1', minutes)]) },
        { settings, skuLookup, llm: createFakeModel({ priceFor: () => suggested }), retryDelayMs: 0 },
      )
    ).totals.totalPence;
  /** The suggestion at this working time that comes nearest the price, by halving. */
  const nearest = async (line: TestQuoteLine, minutes: number) => {
    let [low, high] = [1, line.pricePence * 4];
    let best = { minutes, suggested: line.pricePence, miss: Infinity };
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const amount = await comesTo(line, minutes, mid);
      if (Math.abs(amount - line.pricePence) < best.miss)
        best = { minutes, suggested: mid, miss: Math.abs(amount - line.pricePence) };
      if (amount === line.pricePence) break;
      if (amount < line.pricePence) low = mid + 1;
      else high = mid - 1;
    }
    return best;
  };
  const searchAll = async (targets: number[]) => {
    const chosen: { minutes: number; suggested: number }[] = [];
    for (const [i, line] of lines.entries()) {
      const aim = { ...line, pricePence: targets[i]! };
      const times = line.minutes ? [line.minutes] : Array.from({ length: 48 }, (_, k) => (k + 1) * 15);
      let best = { minutes: times[0]!, suggested: aim.pricePence, miss: Infinity };
      for (const minutes of times) {
        const found = await nearest(aim, minutes);
        if (found.miss < best.miss) best = found;
        if (best.miss === 0) break;
      }
      chosen.push(best);
    }
    return chosen;
  };
  // Several lines share a batch discount: aim each line above its price by the discount, and again.
  let targets = lines.map((line) => line.pricePence);
  let chosen = await searchAll(targets);
  for (let round = 0; round < 3 && lines.length > 1; round++) {
    const whole = await priceEstimate(
      { estimate: estimate(lines.map((line, i) => estimateLine(line, `line_${i + 1}`, chosen[i]!.minutes))) },
      {
        settings,
        skuLookup,
        llm: createFakeModel({ priceFor: (lineId) => chosen[Number(lineId.slice(5)) - 1]?.suggested ?? 1 }),
        retryDelayMs: 0,
      },
    );
    const { discountPence, totalPence } = whole.totals;
    const kept = totalPence / (totalPence + discountPence);
    const next = lines.map((line) => Math.round(line.pricePence / kept));
    if (next.every((t, i) => t === targets[i])) break;
    targets = next;
    chosen = await searchAll(targets);
  }
  const drafted = await draftQuoteInTestScope(
    scope,
    {
      jobId,
      estimate: estimate(lines.map((line, i) => estimateLine(line, `line_${i + 1}`, chosen[i]!.minutes))),
    },
    {
      llm: createFakeModel({ priceFor: (lineId) => chosen[Number(lineId.slice(5)) - 1]?.suggested ?? 1 }),
      retryDelayMs: 0,
    },
    at,
  );
  const { loadQuoteVersion } = await import('./quotes');
  const view = await loadQuoteVersion(scope, drafted.versionId);
  return {
    quoteId: drafted.quoteId,
    versionId: drafted.versionId,
    amountsPence: (view?.lines ?? []).map((l) => l.labourPence + l.materialsPence + l.adjustmentPence),
  };
}

/** Production-blocked fixture writers for historical charge-boundary snapshots, a stored draft's words and a version's date tiers. */
export { setTestFlexOptions, setTestQuoteMessaging, setTestQuotePricing } from './price-writer';

/**
 * Makes the job one a person checks before its price goes: five separate jobs asked for, the
 * reason `many_jobs` gives (`reviewReasons` in @handy-os/domain). Its scope version stays as it is,
 * so a draft already or yet to be made still matches it.
 */
export async function holdPriceForBen(scope: BusinessScope, jobId: string): Promise<void> {
  await scope.tx
    .update(schema.jobs)
    .set({ scope: { lines: Array.from({ length: 5 }, (_, i) => ({ lineId: `held_${i + 1}` })) } })
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  const [job] = await scope.tx
    .select({ scopeVersion: schema.jobs.scopeVersion })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  await appendEvent(scope, {
    type: 'job.enquiry_projected',
    actor: systemActor('test'),
    subjectId: jobId,
    payload: { scopeVersion: job!.scopeVersion },
    jobId,
    idempotencyKey: `test:hold-for-ben:${jobId}:${randomUUID()}`,
  });
}

/** Takes the hold `holdPriceForBen` put on a job back off, so a later price of it goes out at once. */
export async function letPriceGo(scope: BusinessScope, jobId: string): Promise<void> {
  await scope.tx
    .update(schema.jobs)
    .set({ scope: {} })
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  const [job] = await scope.tx
    .select({ scopeVersion: schema.jobs.scopeVersion })
    .from(schema.jobs)
    .where(and(eq(schema.jobs.businessId, scope.businessId), eq(schema.jobs.id, jobId)));
  await appendEvent(scope, {
    type: 'job.enquiry_projected',
    actor: systemActor('test'),
    subjectId: jobId,
    payload: { scopeVersion: job!.scopeVersion },
    jobId,
    idempotencyKey: `test:let-price-go:${jobId}:${randomUUID()}`,
  });
}
