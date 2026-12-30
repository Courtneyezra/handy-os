/**
 * A harness run's scores to Langfuse, when it is configured (`LANGFUSE_PUBLIC_KEY`,
 * `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`; `langfuseConfig` in @handy-os/evals). Langfuse's own
 * paths since its v3 APIs were retired (they are refused to an organisation made after 16 Sep 2026,
 * and shut for every other on 16 Nov 2026):
 *
 *   the run      one OpenTelemetry trace (`/api/public/otel/v1/traces`, OTLP/HTTP JSON), its id
 *                derived from the run id: a root span named `EVAL_HARNESS_TRACE`, tagged with the
 *                tier, its output the scoreboard (what the founder's scoreboard page reads back
 *                through the v2 observations API), and, for a live run, a child span per golden
 *                scenario, sweep customer and scoping fixture with its outcome
 *   its scores   score events on the ingestion API, which keeps them past the cutover: on the run,
 *                its pass, the finish line, each measure's rate and each set's pass rate; for a live
 *                run, on each item's span, its pass, and a sweep customer's quote, severe faults and
 *                tone
 *
 * A gate run sends the run alone (`publishesItems`).
 *
 * No full transcript; only a failure's short synthetic detail (at most 240 characters) for the
 * scoreboard accompanies ids, outcomes and numbers.
 * The keys are never logged; a failed request says only its status.
 */
import { createHash } from 'node:crypto';
import { EVAL_HARNESS_TRACE, type EvalScoreboard } from '@handy-os/contracts';
import { langfuseConfig, type CaseReport, type Fetch, type LangfuseConfig } from '@handy-os/evals';
import type { ScenarioResult } from '../conversations/run';
import { outsideGate } from '../conversations/run';
import type { PersonaResult } from '../conversations/sweep/play';
import { finishLineMisses } from '../conversations/sweep/summary';

type Event = Record<string, unknown>;

const hex = (text: string, length: number) =>
  createHash('sha256').update(text).digest('hex').slice(0, length);
/** The run's OpenTelemetry trace id: the same run id gives the same trace. */
export const harnessTraceId = (runId: string) => hex(runId, 32);
const spanId = (runId: string, key: string) => hex(`${runId}/${key}`, 16);

export interface HarnessItems {
  golden: ScenarioResult[];
  sweep: PersonaResult[];
  scoping: CaseReport[];
}

/** One span: its name, output and metadata. */
interface Span {
  key: string;
  name: string;
  output: unknown;
  metadata: Record<string, string | number | boolean | null>;
}

type Attribute = { key: string; value: Record<string, unknown> };
const attribute = (key: string, value: string | string[]): Attribute => ({
  key,
  value: Array.isArray(value)
    ? { arrayValue: { values: value.map((v) => ({ stringValue: v })) } }
    : { stringValue: value },
});
const nanos = (iso: string) => `${BigInt(Date.parse(iso)) * 1_000_000n}`;

/**
 * Whether a run's items go to Langfuse as well as the run. CI sends a gate run on every push to
 * main, about ten a day. Its items' results are already in the scoreboard the run's span carries and
 * in the CI artifact, while sending each item and its scores spent about 1,100 of the Langfuse
 * organisation's units a push: most of an allowance production's traces share, which ran out and
 * stopped those traces in December 2026. A live run is dispatched by hand and keeps its items.
 */
export const publishesItems = (board: EvalScoreboard): boolean => board.tier === 'live';

/** A span per golden scenario inside the gate, sweep customer and scoping fixture, with its outcome. */
function itemSpans(items: HarnessItems): Span[] {
  const children: Span[] = [];
  for (const s of items.golden) {
    if (outsideGate(s.status)) continue;
    children.push({
      key: `golden/${s.id}`,
      name: `${EVAL_HARNESS_TRACE}/golden/${s.id}`,
      output: { status: s.status, checks: s.checks },
      metadata: { set: 'golden' },
    });
  }
  for (const r of items.sweep)
    children.push({
      key: `sweep/${r.id}`,
      name: `${EVAL_HARNESS_TRACE}/sweep/${r.id}`,
      output: { misses: finishLineMisses(r) },
      metadata: {
        set: 'sweep',
        twist: r.twist,
        outcome: r.outcome,
        faults: r.faults.map((f) => `${f.type}:${f.severity}`).join(' '),
        spent_pence: r.spentPence.total,
      },
    });
  for (const c of items.scoping)
    children.push({
      key: `scoping/${c.id}`,
      name: `${EVAL_HARNESS_TRACE}/scoping/${c.id}`,
      output: { pass: c.pass },
      metadata: { set: 'scoping' },
    });
  return children;
}

/** The run, and a live run's items, as one trace, in OTLP/HTTP's JSON encoding. */
export function harnessOtlp(board: EvalScoreboard, items: HarnessItems): Record<string, unknown> {
  const run = board.runId;
  const tags = [EVAL_HARNESS_TRACE, board.tier, 'synthetic'];
  const children: Span[] = publishesItems(board) ? itemSpans(items) : [];
  const traceId = harnessTraceId(run);
  const root = spanId(run, 'run');
  const span = (s: Span, parent: string | null) => ({
    traceId,
    spanId: parent ? spanId(run, s.key) : root,
    ...(parent ? { parentSpanId: parent } : {}),
    name: s.name,
    kind: 1,
    startTimeUnixNano: nanos(board.startedAt),
    endTimeUnixNano: nanos(board.endedAt),
    attributes: [
      attribute('langfuse.trace.name', EVAL_HARNESS_TRACE),
      attribute('langfuse.trace.tags', tags),
      attribute('langfuse.trace.metadata.run_id', run),
      attribute('langfuse.observation.output', JSON.stringify(s.output)),
      ...Object.entries(s.metadata).map(([k, v]) =>
        attribute(`langfuse.observation.metadata.${k}`, String(v)),
      ),
    ],
  });
  const runSpan: Span = {
    key: 'run',
    name: EVAL_HARNESS_TRACE,
    output: board,
    metadata: { tier: board.tier, commit: board.commit, pass: board.pass, failures: board.failureCount },
  };
  return {
    resourceSpans: [
      {
        resource: { attributes: [attribute('service.name', 'handy-os-eval-harness')] },
        scopeSpans: [
          {
            scope: { name: EVAL_HARNESS_TRACE },
            spans: [span(runSpan, null), ...children.map((c) => span(c, root))],
          },
        ],
      },
    ],
  };
}

/** The run's scores, and a live run's items' scores, as ingestion score events on the run's trace. */
export function harnessScoreEvents(board: EvalScoreboard, items: HarnessItems): Event[] {
  const at = board.endedAt;
  const run = board.runId;
  const traceId = harnessTraceId(run);
  const score = (key: string, name: string, value: number, dataType: 'NUMERIC' | 'BOOLEAN'): Event => {
    const id = `${run}-${key}-${name}`;
    return {
      id: `${id}-event`,
      type: 'score-create',
      timestamp: at,
      body: {
        id,
        traceId,
        ...(key === 'run' ? {} : { observationId: spanId(run, key) }),
        name,
        value,
        dataType,
      },
    };
  };
  const events: Event[] = [
    score('run', 'pass', board.pass ? 1 : 0, 'BOOLEAN'),
    score('run', 'finish_line', board.finishLine.pass ? 1 : 0, 'BOOLEAN'),
    ...board.finishLine.rows.map((r) => score('run', r.measure, r.rate ?? 0, 'NUMERIC')),
    ...board.sets
      .filter((s) => s.status !== 'skipped')
      .map((s) =>
        score(
          'run',
          `${s.set}_pass_rate`,
          s.items - s.outside ? Math.round((s.passed / (s.items - s.outside)) * 1000) / 1000 : 0,
          'NUMERIC',
        ),
      ),
  ];
  if (!publishesItems(board)) return events;
  for (const s of items.golden) {
    if (outsideGate(s.status)) continue;
    const key = `golden/${s.id}`;
    events.push(
      score(key, 'pass', s.status === 'passed' ? 1 : 0, 'BOOLEAN'),
      score(key, 'checks', s.checks.total ? s.checks.passed / s.checks.total : 0, 'NUMERIC'),
      ...(s.judge.mean !== null ? [score(key, 'tone', s.judge.mean, 'NUMERIC')] : []),
    );
  }
  for (const r of items.sweep) {
    const key = `sweep/${r.id}`;
    events.push(
      score(key, 'pass', finishLineMisses(r).length ? 0 : 1, 'BOOLEAN'),
      score(key, 'quote_reached', r.quoteSent ? 1 : 0, 'BOOLEAN'),
      score(key, 'severe_faults', r.faults.filter((f) => f.severity === 3).length, 'NUMERIC'),
      ...(r.tone !== null ? [score(key, 'tone', r.tone, 'NUMERIC')] : []),
    );
  }
  for (const c of items.scoping) events.push(score(`scoping/${c.id}`, 'pass', c.pass ? 1 : 0, 'BOOLEAN'));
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
  const headers = {
    Authorization: `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`,
    'Content-Type': 'application/json',
  };
  const otlp = harnessOtlp(board, items);
  const trace = await fetchImpl(`${config.baseUrl}/api/public/otel/v1/traces`, {
    method: 'POST',
    headers,
    body: JSON.stringify(otlp),
  });
  if (!trace.ok) return `Langfuse: the trace was answered ${trace.status}; the body is not kept`;
  const events = harnessScoreEvents(board, items);
  let rejected = 0;
  for (let i = 0; i < events.length; i += 100) {
    const res = await fetchImpl(`${config.baseUrl}/api/public/ingestion`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ batch: events.slice(i, i + 100) }),
    });
    if (!res.ok) return `Langfuse: scores answered ${res.status}; the body is not kept`;
    // A batch is answered 207 with an error per event it refused; only their count is kept.
    rejected += ingestionErrors(await res.text());
  }
  const spans = 1 + (publishesItems(board) ? itemSpans(items).length : 0);
  const trailer = `run ${board.runId} (trace ${harnessTraceId(board.runId)}) at ${config.baseUrl}`;
  const spanCount = `${spans} span${spans === 1 ? '' : 's'}`;
  if (rejected)
    return `Langfuse: ${spanCount}; ${rejected} of ${events.length} scores refused for ${trailer}`;
  return `Langfuse: ${spanCount} and ${events.length} scores for ${trailer}`;
}
