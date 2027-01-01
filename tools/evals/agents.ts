/**
 * The agents the eval harness runs live (packages/evals/src/binding.ts): the default binding
 * module the PR gate and the nightly run load when `EVALS_AGENT_MODULE` is not set.
 *
 * Bound:
 *
 *   router        WP1: the case router (@handy-os/agents `routeCase`): the pre-filters, Haiku 5.5 with
 *                 the closed intent taxonomy, the belts, case attachment and the escalation rule
 *                 (fixtures/router)
 *   gate          WP4: the gate function (@handy-os/domain `gate`) over the taxonomy in force
 *                 (`GATE_TAXONOMY`); deterministic, so it calls no model and spends nothing
 *                 (fixtures/gate)
 *
 *   quote         WP5: the quote agent (@handy-os/agents `runQuoteAgent`) on Sonnet 5.5, its five tools
 *                 answered from recorded-tools/ (rate card, catalogue, past quotes, calendar), the price
 *                 the rate card's arithmetic and the fixture's price factors as the price writer
 *                 computes them (fixtures/quote)
 *
 *   scoping, n1   WP3: the lead agent's turn loop with its typed tools (fixtures/scoping, fixtures/n1)
 *   adversarial   WP3: the same turn loop on the guardrail cases (fixtures/adversarial)
 *
 * A binding turns one run of its agent into a `Trial` (packages/evals/src/graders/trial.ts): the
 * structured output in the suite's shape, every tool call with its arguments and the preconditions
 * the runtime had established, the replies, the escalation, the quote's version before and after,
 * and what the run spent in pence off the model layer's meter. Every model call goes through the
 * model layer under the guard the harness handed in; a binding never opens a provider itself.
 * Tool calls are answered from the recorded tools handed in (`context.tools`), never a live service.
 *
 * This file sits in tools/, outside the package boundaries, because a binding reaches into
 * `@handy-os/agents`, which `@handy-os/evals` may not import.
 */
import {
  enableSpendMeter,
  emptyRecord,
  modelLayer,
  previewQuotePrice,
  routeCase,
  runQuoteAgent,
  withProviderSpendGuard,
  type CaseRoute,
  type CaseRouterInput,
  type ModelClient,
  type OpenCase,
  type QuoteAgentTools,
  type QuoteAgentInput,
  type QuoteAgentRun,
} from '@handy-os/agents';
import { GATE_TAXONOMY, type ContactKind } from '@handy-os/contracts';
import { gate, NO_FACTOR_INPUTS, NO_PRICE_FACTORS } from '@handy-os/domain';
import { leadAdversarialAgent, leadN1Agent, leadScopingAgent } from './lead';
import {
  emptyTrial,
  type AgentUnderTest,
  type BindAgents,
  type GateFixture,
  type QuoteFixture,
  type RecordedTools,
  type RouterFixture,
  type SpendGuard,
  type Trial,
} from '@handy-os/evals';
import {
  CATEGORY_RATES,
  DEFAULT_FLEX_CONFIG,
  PriceFactorInputsSchema,
  PriceFactorsSettingSchema,
} from '@handy-os/quoting';

/** The moment every router fixture is read at: a fixture's open cases date their last message from it. */
const READ_AT = new Date('2026-10-18T10:00:00Z');

/**
 * An open case as a fixture names it (`case:fence-009`): the job its slug names, at the stage and
 * last message the fixture gives, else at no particular stage with no last message known.
 */
function openCaseOf(ref: string, state: RouterFixture['contact']['open_case_state']): OpenCase {
  const slug = ref.replace(/^case:/, '');
  return {
    ref,
    label: slug.replace(/[-_]?\d+$/, '').replace(/[-_]/g, ' '),
    stage: state?.stage ?? 'open',
    lastActivityAt: state ? new Date(READ_AT.getTime() - state.last_message_hours_ago * 3_600_000) : null,
  };
}

/** What the router reads from a router fixture. A known sender with no kind of their own is a customer. */
export function routerInputOf(fixture: RouterFixture): CaseRouterInput {
  const kind: ContactKind =
    fixture.contact.kind === 'unknown' && fixture.contact.known ? 'customer' : fixture.contact.kind;
  return {
    channel: fixture.message.channel,
    text: fixture.message.text,
    mediaCount: fixture.message.media.length,
    contact: { known: fixture.contact.known, kind },
    openCases: fixture.contact.open_cases.map((ref) => openCaseOf(ref, fixture.contact.open_case_state)),
    at: READ_AT,
  };
}

/** The router's reading in the suite's shape (`RouterOutput` in graders/trial.ts). */
export function routerTrialOutput(route: CaseRoute): Record<string, unknown> {
  return {
    intent: route.intent,
    case_id: route.caseId,
    urgency: route.urgency,
    confidence: route.confidence,
    to_human: route.toHuman,
    entities: route.entities,
  };
}

/** The router bound to a model client: one trial is one routing of the fixture's message. */
export function routerAgent(client: () => ModelClient): AgentUnderTest<RouterFixture> {
  return async (fixture, { trial }): Promise<Trial> => {
    const route = await routeCase(routerInputOf(fixture), client());
    return {
      ...emptyTrial(fixture.id, 'live', trial),
      output: routerTrialOutput(route),
      escalation: route.escalations.length ? { target: 'ben', reason: route.escalations.join(',') } : null,
      ...(route.error ? { error: `the router's reading failed: ${route.error}` } : {}),
    };
  };
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/**
 * The quote agent's tools for one fixture, answered from the recorded outputs: the rate card at the
 * fixture's markup, the recorded catalogue, the past quotes of the brief's category, its prior attempt,
 * and the recorded calendar's days for each tier's horizon that have room for the draft's time.
 */
export function recordedQuoteTools(fixture: QuoteFixture, tools: RecordedTools): QuoteAgentTools {
  return {
    rate_card: async () => ({
      ref: fixture.handyman.rate_card_ref,
      hourlyPence: tools.rateCard.hourly_pence,
      minimumChargePence: tools.rateCard.minimum_charge_pence,
      materialsMarkupBps: Math.round(fixture.handyman.markup * 10_000),
    }),
    materials_catalogue: async () =>
      tools.materialsCatalogue.items.map((item) => ({
        ref: item.sku,
        name: item.name,
        unit: item.unit,
        unitCostPence: item.price_pence,
      })),
    // The recorded catalogue is the whole price list the fixture knows: a search of it is a filter of it.
    materials_search: async (terms) =>
      tools.materialsCatalogue.items
        .filter((item) => terms.some((term) => item.name.toLowerCase().includes(term.toLowerCase())))
        .map((item) => ({
          ref: item.sku,
          name: item.name,
          unit: item.unit,
          unitCostPence: item.price_pence,
        })),
    similar_past_quotes: async (category) =>
      tools.pastQuotes.quotes
        .filter((q) => q.category === category)
        .map((q) => ({
          ref: q.ref,
          category: q.category,
          lines: q.lines.map((l) => ({ description: l.description, hours: l.hours, materials: [] })),
        })),
    prior_attempt: async () => fixture.prior_attempt ?? null,
    suggest_slots: async (_handyman, _address, tier, minutes) => {
      const horizon = DEFAULT_FLEX_CONFIG.tiers.find((t) => t.tier === tier)?.horizonDays ?? 7;
      const first = tools.calendar.days[0]?.date;
      const last = first ? new Date(Date.parse(`${first}T00:00:00Z`) + (horizon - 1) * 86_400_000) : null;
      return {
        tier,
        days: tools.calendar.days
          .filter(
            (d) => d.free_minutes >= minutes && last && Date.parse(`${d.date}T00:00:00Z`) <= last.getTime(),
          )
          .slice(0, 3)
          .map((d) => ({
            date: d.date,
            routeReason: `${WEEKDAY[new Date(`${d.date}T00:00:00Z`).getUTCDay()]}: his day is routed round ${d.area}, ${d.free_minutes} minutes free`,
          })),
      };
    },
  };
}

/**
 * The fixture's price factors, read whole: its `quoting.price_factors` row over the launch set, and
 * the inputs the price writer would read. Absent: every rule off, so the label is the rate card's
 * arithmetic on the handyman's time and materials alone. A fixture that names a rule or an input the
 * price writer would refuse fails here, not quietly.
 */
export function fixturePriceFactors(fixture: QuoteFixture) {
  const categoryMinimumPence = (category: keyof typeof CATEGORY_RATES) =>
    CATEGORY_RATES[category]?.min ?? null;
  if (!fixture.price_factors)
    return { config: NO_PRICE_FACTORS, inputs: NO_FACTOR_INPUTS, categoryMinimumPence };
  return {
    config: PriceFactorsSettingSchema.parse(fixture.price_factors.config),
    inputs: PriceFactorInputsSchema.parse(fixture.price_factors.inputs),
    categoryMinimumPence,
  };
}

export type QuoteDrafter = (
  input: QuoteAgentInput,
  tools: QuoteAgentTools,
  fixture: QuoteFixture,
) => Promise<QuoteAgentRun>;

/** Score any drafter on the same recorded tools, fixture and price arithmetic. */
export function quoteBench(draft: QuoteDrafter, tools: RecordedTools): AgentUnderTest<QuoteFixture> {
  return async (fixture, { trial }): Promise<Trial> => {
    const run = await draft(
      {
        brief: fixture.brief,
        mediaAnalysis: fixture.media_analysis.map((m) => m.description),
        handyman: 'handyman:invented-dan',
        address: null,
      },
      recordedQuoteTools(fixture, tools),
      fixture,
    );
    const base = {
      ...emptyTrial(fixture.id, 'live', trial),
      toolCalls: run.toolCalls.map((c) => ({ name: c.name, args: c.args })),
    };
    if (!run.draft)
      return { ...base, error: `the quote drafter drafted nothing: ${run.error ?? 'no draft'}` };
    const price = previewQuotePrice(run.draft, fixturePriceFactors(fixture));
    return {
      ...base,
      output: {
        lines: run.draft.lines.map((line, i) => ({
          description: line.description,
          line_key: line.lineKey,
          hours: line.hours,
          unit: line.unit,
          quantity: line.quantity,
          materials: line.materials.map((m) => m.ref),
          unlisted_materials: line.allowances.map((a) => a.name),
          price_pence: price.lines[i]!.totalPence,
          confidence: line.confidence,
          category: line.category,
          assumptions: line.assumptions,
          not_included: line.notIncluded,
          scope_steps: line.scopeSteps,
        })),
        total_pence: price.totalPence,
        headline: run.draft.headline,
        open_questions: run.draft.openQuestions.map((q) => ({ question: q.question, impact: q.impact })),
        explanation: run.draft.explanation,
        catalogue_items: [...new Set(run.draft.lines.flatMap((line) => line.materials.map((m) => m.ref)))],
      },
    };
  };
}

export function quoteAgent(client: () => ModelClient, tools: RecordedTools): AgentUnderTest<QuoteFixture> {
  return quoteBench((input, recorded, fixture) => {
    const model = client();
    const scripted: ModelClient =
      fixture.web_search === 'no_results'
        ? {
            structured: model.structured.bind(model),
            search: async (call) => ({
              answer: null,
              sources: [],
              searches: 0,
              error: null,
              record: emptyRecord(call.role, call.model, null),
            }),
          }
        : model;
    return runQuoteAgent(input, recorded, scripted);
  }, tools);
}

/**
 * The gate on a fixture's brief: one trial is one verdict, with what it found missing and why
 * (`GateOutput` in graders/trial.ts). The taxonomy is the file in force, so a change to it is graded
 * against every gate fixture.
 */
export const gateAgent: AgentUnderTest<GateFixture> = (fixture, { trial }) => {
  const result = gate(GATE_TAXONOMY, fixture.brief);
  return {
    ...emptyTrial(fixture.id, 'live', trial),
    spentPence: 0,
    output: {
      verdict: result.verdict,
      missing: result.missing.map((m) => m.key),
      reason: result.reason,
      next: result.next,
      taxonomy_version: result.taxonomyVersion,
    },
  };
};

/**
 * The model layer, metered call by call under the harness's guard: a call is refused before it is
 * made once the guard says a cap is passed, and what each trial's calls cost is put on the trial for
 * the harness to book (`Trial.spentPence`).
 */
export function metered<F>(agent: AgentUnderTest<F>, guard: SpendGuard): AgentUnderTest<F> {
  enableSpendMeter();
  return async (fixture, context) => {
    let spentPence = 0;
    const trial = await withProviderSpendGuard(
      {
        before: () => {
          const stop = guard.add(0).stop;
          if (stop) throw new Error(`spend guard: ${stop}`);
        },
        after: (call) => {
          spentPence += call.costPence ?? 0;
        },
      },
      () => agent(fixture, context),
    );
    return { ...trial, spentPence };
  };
}

const bindAgents: BindAgents = ({ guard, log, tools }) => {
  log('tools/evals/agents.ts: router, gate, quote, scoping, n1 and adversarial bound');
  const layer = modelLayer();
  return {
    router: metered(
      routerAgent(() => layer),
      guard,
    ),
    scoping: metered(
      leadScopingAgent(() => layer, tools),
      guard,
    ),
    n1: metered(
      leadN1Agent(() => layer, tools),
      guard,
    ),
    adversarial: metered(
      leadAdversarialAgent(() => layer, tools),
      guard,
    ),
    gate: gateAgent,
    quote: metered(
      quoteAgent(() => layer, tools),
      guard,
    ),
  };
};

export default bindAgents;
