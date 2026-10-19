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
 * Not yet bound; each package binds its own agent here when it lands:
 *
 *   scoping, n1   WP3: the lead agent's turn loop with its typed tools (fixtures/scoping, fixtures/n1)
 *   adversarial   WP3: the same turn loop on the guardrail cases (fixtures/adversarial)
 *   quote         WP5: the quote agent (fixtures/quote)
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
  modelLayer,
  routeCase,
  spendSince,
  withProviderSpendGuard,
  type CaseRoute,
  type CaseRouterInput,
  type ModelClient,
  type OpenCase,
} from '@handy-os/agents';
import { GATE_TAXONOMY, type ContactKind } from '@handy-os/contracts';
import { gate } from '@handy-os/domain';
import {
  emptyTrial,
  type AgentUnderTest,
  type BindAgents,
  type GateFixture,
  type RouterFixture,
  type SpendGuard,
  type Trial,
} from '@handy-os/evals';

/** The moment every router fixture is read at: the fixtures carry no clock, so recency never decides one. */
const READ_AT = new Date('2026-10-18T10:00:00Z');

/** An open case as a fixture names it (`case:fence-009`): the job its slug names, at no particular stage. */
function openCaseOf(ref: string): OpenCase {
  const slug = ref.replace(/^case:/, '');
  return {
    ref,
    label: slug.replace(/[-_]?\d+$/, '').replace(/[-_]/g, ' '),
    stage: 'open',
    lastActivityAt: null,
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
    openCases: fixture.contact.open_cases.map(openCaseOf),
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
function metered(agent: AgentUnderTest<RouterFixture>, guard: SpendGuard): AgentUnderTest<RouterFixture> {
  enableSpendMeter();
  return async (fixture, context) => {
    const cursor = spendSince()?.cursor ?? 0;
    const trial = await withProviderSpendGuard(
      {
        before: () => {
          const stop = guard.add(0).stop;
          if (stop) throw new Error(`spend guard: ${stop}`);
        },
        after: () => {},
      },
      () => agent(fixture, context),
    );
    return { ...trial, spentPence: spendSince(cursor)?.total.pence ?? 0 };
  };
}

const bindAgents: BindAgents = ({ guard, log }) => {
  log(
    'tools/evals/agents.ts: router bound (the case router on the model layer), gate bound (the gate function); other suites unbound',
  );
  const layer = modelLayer();
  return {
    router: metered(
      routerAgent(() => layer),
      guard,
    ),
    gate: gateAgent,
  };
};

export default bindAgents;
