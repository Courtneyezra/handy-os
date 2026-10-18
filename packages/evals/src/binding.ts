/**
 * The seam an agent is bound to the harness through. This package may import only contracts and
 * domain, so it never sees a model, a tool server or a table; the package that owns an agent (WP1
 * the router, WP3 the lead agent, WP4 the gate, WP5 the quote agent) binds it in a module outside
 * this package, which the gate and the nightly run load by path (`EVALS_AGENT_MODULE`, else
 * tools/evals/agents.ts). The module's default export is a `BindAgents`.
 *
 * Every model call a binding makes goes through the model layer under the spend guard the harness
 * began: the binding books what each trial spent on `Trial.spentPence`, and the harness stops the
 * run at the first cap passed. A binding that calls a model any other way is a rule broken, and the
 * review of the binding is where it is caught.
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FixtureOf, SuiteName } from './fixtures';
import type { RecordedTools } from './recorded-tools';
import type { SpendGuard } from './spend-guard';
import type { AgentUnderTest } from './suite';

export type BoundAgents = { [S in SuiteName]?: AgentUnderTest<FixtureOf<S>> };

export interface BindingContext {
  tools: RecordedTools;
  guard: SpendGuard;
  log: (line: string) => void;
}

export type BindAgents = (context: BindingContext) => Promise<BoundAgents> | BoundAgents;

export const DEFAULT_AGENT_MODULE = fileURLToPath(new URL('../../../tools/evals/agents.ts', import.meta.url));

/** Load the binding module and bind its agents. Throws when the module does not export a `BindAgents`. */
export async function bindAgents(modulePath: string, context: BindingContext): Promise<BoundAgents> {
  const mod = (await import(pathToFileURL(modulePath).href)) as { default?: unknown };
  const bind = mod.default;
  if (typeof bind !== 'function')
    throw new Error(`${modulePath} does not default-export a BindAgents function`);
  return (bind as BindAgents)(context);
}
