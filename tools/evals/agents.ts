/**
 * The agents the eval harness runs live (packages/evals/src/binding.ts): the default binding
 * module the PR gate and the nightly run load when `EVALS_AGENT_MODULE` is not set.
 *
 * Nothing is bound yet. Each package binds its own agent here when it lands, against the
 * fixtures WP10 left for it:
 *
 *   router        WP1: the router on Haiku 5.5 with the closed intent taxonomy (fixtures/router)
 *   scoping, n1   WP3: the lead agent's turn loop with its typed tools (fixtures/scoping, fixtures/n1)
 *   adversarial   WP3: the same turn loop on the guardrail cases (fixtures/adversarial)
 *   gate          WP4: the gate function over the taxonomy (fixtures/gate)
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
import type { BindAgents } from '@handy-os/evals';

const bindAgents: BindAgents = ({ log }) => {
  log('tools/evals/agents.ts: no agent is bound yet; every suite reports unbound');
  return {};
};

export default bindAgents;
