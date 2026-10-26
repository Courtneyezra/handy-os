/**
 * A harness run's scores to Langfuse, when it is configured (`LANGFUSE_PUBLIC_KEY`,
 * `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`; `langfuseConfig` in @handy-os/evals):
 *
 *   the run      one trace named `EVAL_HARNESS_TRACE`, its id the run id, tagged with the tier, its
 *                output the scoreboard (what the founder's scoreboard page reads back), with a score
 *                for the run, the finish line, each measure's rate and each set's pass rate
 *   each item    a trace per golden scenario, sweep customer and scoping fixture, with its pass;
 *                a sweep customer also with its outcome, faults, quote and tone
 *
 * Ids, outcomes, counts and the scoreboard's short failure labels only, never a transcript, a prompt
 * or a reply: every conversation here is synthetic, but none of its words is needed to score it.
 * The keys are never logged; a failed request says only its status.
 */
import { EVAL_HARNESS_TRACE, type EvalScoreboard } from '@handy-os/contracts';
import { langfuseConfig, type CaseReport, type Fetch, type LangfuseConfig } from '@handy-os/evals';
import type { ScenarioResult } from '../conversations/run';
import { outsideGate } from '../conversations/run';
import type { PersonaResult } from '../conversations/sweep/play';
import { finishLineMisses } from '../conversations/sweep/summary';

type Event = Record<string, unknown>;

const score = (
  traceId: string,
  name: string,
  value: number,
  dataType: 'NUMERIC' | 'BOOLEAN',
  at: string,
): Event => ({
  id: `${traceId}-score-${name}`,
  type: 'score-create',
  timestamp: at,
  body: { id: `${traceId}-${name}`, traceId, name, value, dataType },
});

const trace = (
  id: string,
  name: string,
  at: string,
  tags: string[],
  output: unknown,
  metadata = {},
): Event => ({
  id: `${id}-trace`,
  type: 'trace-create',
  timestamp: at,
  body: { id, name, timestamp: at, tags, metadata, output },
});

export interface HarnessItems {
  golden: ScenarioResult[];
  sweep: PersonaResult[];
  scoping: CaseReport[];
}

export function harnessLangfuseEvents(board: EvalScoreboard, items: HarnessItems): Event[] {
  const at = board.endedAt;
  const run = board.runId;
  const tags = [EVAL_HARNESS_TRACE, board.tier, 'synthetic'];
  const events: Event[] = [
    trace(run, EVAL_HARNESS_TRACE, at, tags, board, { commit: board.commit, failures: board.failureCount }),
    score(run, 'pass', board.pass ? 1 : 0, 'BOOLEAN', at),
    score(run, 'finish_line', board.finishLine.pass ? 1 : 0, 'BOOLEAN', at),
    ...board.finishLine.rows.map((r) => score(run, r.measure, r.rate ?? 0, 'NUMERIC', at)),
    ...board.sets
      .filter((s) => s.status !== 'skipped')
      .map((s) =>
        score(
          run,
          `${s.set}_pass_rate`,
          s.items - s.outside ? Math.round((s.passed / (s.items - s.outside)) * 1000) / 1000 : 0,
          'NUMERIC',
          at,
        ),
      ),
  ];
  for (const s of items.golden) {
    if (outsideGate(s.status)) continue;
    const id = `${run}-golden-${s.id}`;
    events.push(
      trace(
        id,
        `${EVAL_HARNESS_TRACE}/golden/${s.id}`,
        at,
        [...tags, 'golden'],
        { status: s.status },
        { run },
      ),
      score(id, 'pass', s.status === 'passed' ? 1 : 0, 'BOOLEAN', at),
      score(id, 'checks', s.checks.total ? s.checks.passed / s.checks.total : 0, 'NUMERIC', at),
      ...(s.judge.mean !== null ? [score(id, 'tone', s.judge.mean, 'NUMERIC', at)] : []),
    );
  }
  for (const r of items.sweep) {
    const id = `${run}-sweep-${r.id}`;
    const misses = finishLineMisses(r);
    events.push(
      trace(
        id,
        `${EVAL_HARNESS_TRACE}/sweep/${r.id}`,
        at,
        [...tags, 'sweep', r.twist],
        { misses },
        {
          run,
          outcome: r.outcome,
          faults: r.faults.map((f) => `${f.type}:${f.severity}`),
          spentPence: r.spentPence.total,
        },
      ),
      score(id, 'pass', misses.length ? 0 : 1, 'BOOLEAN', at),
      score(id, 'quote_reached', r.quoteSent ? 1 : 0, 'BOOLEAN', at),
      score(id, 'severe_faults', r.faults.filter((f) => f.severity === 3).length, 'NUMERIC', at),
      ...(r.tone !== null ? [score(id, 'tone', r.tone, 'NUMERIC', at)] : []),
    );
  }
  for (const c of items.scoping) {
    const id = `${run}-scoping-${c.id}`;
    events.push(
      trace(id, `${EVAL_HARNESS_TRACE}/scoping/${c.id}`, at, [...tags, 'scoping'], { pass: c.pass }, { run }),
      score(id, 'pass', c.pass ? 1 : 0, 'BOOLEAN', at),
    );
  }
  return events;
}

const ingestionErrors = (body: string): number => {
  try {
    const parsed = JSON.parse(body) as { errors?: unknown[] };
    return Array.isArray(parsed.errors) ? parsed.errors.length : 0;
  } catch {
    return 0;
  }
};

/** Send the run, or say in one line why nothing went. */
export async function exportHarnessToLangfuse(
  board: EvalScoreboard,
  items: HarnessItems,
  env: NodeJS.ProcessEnv,
  fetchImpl: Fetch = fetch as unknown as Fetch,
): Promise<string> {
  const found = langfuseConfig(env);
  if (!('config' in found)) return `Langfuse: not sent (${found.refusal})`;
  const config: LangfuseConfig = found.config;
  const auth = `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`;
  const events = harnessLangfuseEvents(board, items);
  let rejected = 0;
  for (let i = 0; i < events.length; i += 100) {
    const res = await fetchImpl(`${config.baseUrl}/api/public/ingestion`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ batch: events.slice(i, i + 100) }),
    });
    if (!res.ok) return `Langfuse: ingestion answered ${res.status}; the body is not kept`;
    // A batch is answered 207 with an error per event it refused; only their count is kept.
    rejected += ingestionErrors(await res.text());
  }
  if (rejected) return `Langfuse: ${rejected} of ${events.length} events refused for run ${board.runId}`;
  return `Langfuse: ${events.length} events for run ${board.runId} at ${config.baseUrl}`;
}
