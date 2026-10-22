/**
 * Fakes for tests: a model client and an agent runner that answer from a script, and the fixture
 * price list as a lookup. Nothing here calls a model, a network or a database, and nothing here is
 * for production.
 */
import { randomUUID } from 'node:crypto';
import type { BusinessScope } from '@handy-os/db';
import { refuseProductionHost } from '@handy-os/contracts';
import { FIXTURE_SKUS, type SkuFixture } from '@handy-os/db/testing';
import type { AgentRunner, AgentRunRequest, AgentTool, ModelClient, StructuredRequest } from './model';
import { createSkuLookupFrom, type SkuLookup } from './sku';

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
      priceIncVatPence: null,
      priceCapturedAt: null,
      isActive: sku.isActive ?? true,
      createdAt: new Date(0),
    })),
  );
}

/** Price an invented fixture through the engine and the one writer, before making an offer. */
export async function priceTestJob(scope: BusinessScope, jobId: string, minutes = 60): Promise<void> {
  const { draftQuoteInTestScope } = await import('./price-writer');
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
            category: 'general_fixing',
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
