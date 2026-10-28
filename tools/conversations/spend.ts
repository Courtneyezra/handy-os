/**
 * Every model call the conversations make, booked on the run's spend guard before the next can
 * start: the structured calls, each round of the lead agent's tool loop (`step`) and a linked
 * product's web search (`search`). Unlike the
 * quality runner's `guardedClient`, an unusable answer does not stop the run: a router reading cut
 * short is product behaviour a scenario must be able to see. A spent cap, an unpriced call or a
 * missing meter does stop it, and every call after that is refused before it is made.
 *
 * The messaging budget the captain approved is counted here too, off the machine's guard ledger.
 */
import {
  spendSince,
  withProviderSpendGuard,
  type AgentStepCall,
  type AgentStepResult,
  type ModelClient,
  type StructuredCall,
  type StructuredResult,
  type SearchCall,
  type SearchResult,
} from '@handy-os/agents';
import { readLedger, rollingSpendPence, type SpendFlags, type SpendGuard } from '@handy-os/evals';

/** The guard ledger's kind for a conversation run. */
export const CONVERSATIONS_KIND = 'golden-conversations';

/**
 * The live-model budget for messaging iteration the captain approved, and the runs that draw on it:
 * these conversations and the local messaging bench, from 23 Oct 2026. £25 on 23 Oct 2026 (replacing
 * the £10 left of the earlier one), raised to £35, then topped up by £20 on 26 Oct 2026 ("yes i
 * topped up by 20 pounds"): £55; raised to £100 in all later on 26 Oct 2026 ("we can bump budget up
 * to 100 as we are focusing on speed"); raised by £20 to £120 in all on 27 Oct 2026 ("add more budgert"),
 * for a confirmation scoreboard run; raised to £140 in all on 28 Oct 2026 ("raise budget to 140"), for a
 * final confirming scoreboard. Messaging runs use the remaining budget as their daily allowance.
 */
export const MESSAGING_BUDGET = {
  pence: 14000,
  since: '2026-10-23T00:00:00Z',
  // The evaluation harness's live runs (tools/harness, `pnpm evals --tier live`) draw on it too.
  kinds: [CONVERSATIONS_KIND, 'local-messaging-bench', 'messaging-sweep', 'eval-harness'],
} as const;

/** What the runs that draw on the messaging budget have booked on the machine's ledger since it began. */
export function messagingSpentPence(dir: string, budget: typeof MESSAGING_BUDGET = MESSAGING_BUDGET): number {
  const lines = readLedger(dir);
  const runs = new Set(
    lines
      .filter((l) => l.t === 'start' && (budget.kinds as readonly string[]).includes(l.kind))
      .map((l) => l.runId),
  );
  const from = Date.parse(budget.since);
  return lines.reduce(
    (sum, l) =>
      l.t === 'spend' && runs.has(l.runId) && Date.parse(l.at) >= from && Number.isFinite(l.pence)
        ? sum + l.pence
        : sum,
    0,
  );
}

export function messagingSpendFlags(flags: SpendFlags, dir: string, now = new Date()): SpendFlags {
  return {
    ...flags,
    maxDayGbp:
      flags.maxDayGbp ??
      (rollingSpendPence(dir, now) + Math.max(0, MESSAGING_BUDGET.pence - messagingSpentPence(dir))) / 100,
  };
}

export interface CallRecord {
  at: string;
  role: string;
  model: string;
  costPence?: number | null;
  error?: string | null;
  /** A lead round: the refusals its previous tools got, the tools it asked for, and its closing answer. */
  trace?: { refused: string[]; tools: { name: string; input: unknown }[]; output: unknown };
}

/** What one round of the lead agent's loop did, for reading a turn back: no model's reasoning, no system prompt. */
function traceOf(
  call: AgentStepCall<unknown>,
  result: AgentStepResult<unknown>,
): NonNullable<CallRecord['trace']> {
  const last = call.messages.at(-1);
  return {
    refused: last?.role === 'tool_results' ? last.results.filter((r) => r.isError).map((r) => r.content) : [],
    tools: result.toolUses.map((use) => ({ name: use.name, input: use.input })),
    output: result.output,
  };
}

/**
 * The gateway answered a request with an HTTP error of its own (`gatewayPost`, its "the gateway
 * answered 402: ..."): it generated nothing, so nothing was billed, though nothing was metered either.
 */
const REFUSED_BY_GATEWAY = /\bthe gateway answered [45]\d\d\b/;

/**
 * A client for one conversation, booked on the run's guard. `stopped`: why its calls are refused, its
 * own or the guard's. `haltsRun`: whether that stops the whole run, as a spent cap or an unpriced call
 * that did run does; a call the gateway refused, billing nothing (the live scoreboard's 402s when the
 * account ran out of credit, 26 Oct 2026), stops this conversation alone.
 */
export function guardedClient(
  inner: ModelClient,
  guard: SpendGuard,
  keep: (record: CallRecord) => void,
): ModelClient & { stopped: () => string | null; haltsRun: () => boolean } {
  let failed: string | null = null;
  let ownOnly = false;
  const stopped = () => failed ?? guard.add(0).stop;
  const haltsRun = () => !!guard.add(0).stop || (!!failed && !ownOnly);
  const guarded = async <R extends { error: string | null }>(
    call: { role: string; model: string },
    run: () => Promise<R>,
  ): Promise<R> => {
    const refuse = stopped();
    if (refuse) throw new Error(`conversation spend stopped: ${refuse}`);
    const cursor = spendSince()?.cursor ?? 0;
    let pending = false;
    // A provider request that ended with no meter reading, before another began or the call ended.
    let unaccounted = false;
    let callError: string | null = null;
    try {
      const result = await withProviderSpendGuard(
        {
          before: () => {
            if (pending) unaccounted = true;
            const stop = stopped();
            if (stop) throw new Error(`conversation spend stopped: ${stop}`);
            pending = true;
          },
          after: (measured) => {
            pending = false;
            guard.add(measured.costPence ?? 0);
            if (measured.costPence === null) failed ??= 'an unpriced model call';
            keep({
              at: new Date().toISOString(),
              role: call.role,
              model: measured.model,
              costPence: measured.costPence,
            });
          },
        },
        run,
      );
      if (result.error) {
        callError = result.error;
        keep({ at: new Date().toISOString(), role: call.role, model: call.model, error: result.error });
      }
      return result;
    } catch (error) {
      callError = String(error);
      keep({ at: new Date().toISOString(), role: call.role, model: call.model, error: String(error) });
      throw error;
    } finally {
      const measured = spendSince(cursor);
      if (!measured) failed ??= 'no spend meter';
      else if (measured.total.unpricedCalls) failed ??= 'an unpriced model call';
      else if (pending || unaccounted) {
        // Every request unmetered was one the gateway refused: this conversation stops, the run goes on.
        const refused = !!callError && REFUSED_BY_GATEWAY.test(callError);
        if (!failed && refused) ownOnly = true;
        failed ??= refused ? 'a model call the gateway refused' : 'an unpriced model call';
      }
    }
  };
  return {
    stopped,
    haltsRun,
    structured: <T>(call: StructuredCall<T>): Promise<StructuredResult<T>> =>
      guarded(call, () => inner.structured(call)),
    ...(inner.step
      ? {
          step: async <T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> => {
            const result = await guarded(call, () => inner.step!(call));
            keep({
              at: new Date().toISOString(),
              role: 'lead.trace',
              model: call.model,
              trace: traceOf(call as AgentStepCall<unknown>, result as AgentStepResult<unknown>),
            });
            return result;
          },
        }
      : {}),
    // A linked product's web search (agents `turn/product-pages.ts`) is booked like any other call.
    ...(inner.search
      ? {
          search: (call: SearchCall): Promise<SearchResult> =>
            guarded({ ...call, role: 'search' }, () => inner.search!(call)),
        }
      : {}),
  };
}
