/**
 * Every model call the conversations make, booked on the run's spend guard before the next can
 * start: the structured calls, each round of the lead agent's tool loop (`step`) and a linked
 * product's web search (`search`). Unlike the
 * quality runner's `guardedClient`, an unusable answer does not stop the run: a router reading cut
 * short is product behaviour a scenario must be able to see. A spent cap, an unpriced call or a
 * missing meter does stop it, and every call after that is refused before it is made.
 *
 * What the messaging runs have spent is counted here too, off the machine's guard ledger.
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
import { readLedger, type SpendGuard } from '@handy-os/evals';

/** The guard ledger's kind for a conversation run. */
export const CONVERSATIONS_KIND = 'golden-conversations';

/**
 * The messaging runs, and the day their spend is counted from: these conversations, the local
 * messaging bench, the sweep and the evaluation harness, from 23 Oct 2026. The captain removed the
 * total budget they once drew on (£140 in all by 28 Oct 2026) on 29 Oct 2026 ("remove budget and
 * proceed"): what they spend is still counted and logged, and each run keeps its own run and day caps.
 */
export const MESSAGING_BUDGET = {
  since: '2026-10-23T00:00:00Z',
  // The evaluation harness's live runs (tools/harness, `pnpm evals --tier live`) draw on it too.
  kinds: [CONVERSATIONS_KIND, 'local-messaging-bench', 'messaging-sweep', 'eval-harness'],
} as const;

/** What the messaging runs have booked on the machine's ledger since the count began. */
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

/**
 * What the paid messaging runs may spend in a calendar month: £250 (the captain, 18 Dec 2026, "the
 * weekly run, and a small run on every desk change"). It is a ceiling on what the machine's ledger
 * holds, counted over the same runs as `MESSAGING_BUDGET`; the per-run and daily caps of the guard
 * still apply beneath it. `weeklyRunPence` and `changeRunPence` are the caps those two kinds of run are
 * given, so that a month of both fits: five weekly runs and a run for each of thirty desk changes.
 */
export const MONTHLY_BUDGET = {
  pence: 25_000,
  weeklyRunPence: 3000,
  changeRunPence: 300,
  weeklyRunsPerMonth: 5,
  changeRunsPerMonth: 30,
} as const;

/** What the messaging runs booked in the calendar month (UTC) `now` falls in. */
export function messagingSpentInMonthPence(
  dir: string,
  now: Date = new Date(),
  budget: typeof MESSAGING_BUDGET = MESSAGING_BUDGET,
): number {
  const lines = readLedger(dir);
  const runs = new Set(
    lines
      .filter((l) => l.t === 'start' && (budget.kinds as readonly string[]).includes(l.kind))
      .map((l) => l.runId),
  );
  const from = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const to = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  return lines.reduce((sum, l) => {
    if (l.t !== 'spend' || !runs.has(l.runId) || !Number.isFinite(l.pence)) return sum;
    const at = Date.parse(l.at);
    return at >= from && at < to ? sum + l.pence : sum;
  }, 0);
}

/**
 * Why a paid run capped at `capPence` may not start: this month's messaging spend and the cap would
 * pass the monthly budget. Null when it fits.
 */
export function monthlyBudgetRefusal(
  dir: string,
  capPence: number,
  now: Date = new Date(),
  budget: number = MONTHLY_BUDGET.pence,
): string | null {
  const spent = messagingSpentInMonthPence(dir, now);
  if (spent + capPence <= budget) return null;
  const left = Math.max(0, budget - spent);
  const gbp = (pence: number) => `£${(pence / 100).toFixed(2)}`;
  return `the month's messaging budget of ${gbp(budget)} has ${gbp(left)} left after ${gbp(spent)} spent, and this run's cap is ${gbp(capPence)}`;
}

export interface CallRecord {
  at: string;
  role: string;
  model: string;
  costPence?: number | null;
  /** How long the provider request took, in milliseconds; absent on a call that failed before one ended. */
  ms?: number;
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
    let requestStart = Date.now();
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
            requestStart = Date.now();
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
              ms: Date.now() - requestStart,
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
