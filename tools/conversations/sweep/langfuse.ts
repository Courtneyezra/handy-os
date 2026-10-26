/**
 * The sweep's scores to Langfuse, when it is configured (`LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`,
 * `LANGFUSE_BASE_URL`, the names the nightly export reads; `langfuseConfig` in @handy-os/evals). One
 * trace for the run with a score per finish-line measure, and one trace per simulated customer with
 * its outcome and a score per measure it is judged on. With no keys it writes nothing.
 *
 * What goes up is ids, outcomes, fault types and numbers: never a transcript, a prompt or a reply,
 * though every customer here is invented. The keys are never logged; a failed request says only its
 * status.
 */
import { langfuseConfig, type Fetch, type LangfuseConfig } from '@handy-os/evals';
import type { PersonaResult } from './play';
import { finishLineMisses, scoreboard } from './summary';

export function sweepLangfuseEvents(runId: string, results: PersonaResult[], at: string) {
  const board = scoreboard(results);
  const score = (traceId: string, name: string, value: number, dataType: 'NUMERIC' | 'BOOLEAN') => ({
    id: `${traceId}-score-${name}`,
    type: 'score-create',
    timestamp: at,
    body: { id: `${traceId}-${name}`, traceId, name, value, dataType },
  });
  const events: Record<string, unknown>[] = [
    {
      id: `${runId}-trace`,
      type: 'trace-create',
      timestamp: at,
      body: {
        id: runId,
        name: 'messaging-sweep',
        timestamp: at,
        tags: ['messaging-sweep', 'synthetic'],
        metadata: { personas: results.length },
        output: { finishLine: board.pass },
      },
    },
    score(runId, 'finish_line', board.pass ? 1 : 0, 'BOOLEAN'),
    ...board.rows.map((row, i) =>
      score(runId, `measure_${i + 1}`, row.of ? Math.round((row.n / row.of) * 1000) / 1000 : 0, 'NUMERIC'),
    ),
  ];
  for (const r of results) {
    const traceId = `${runId}-${r.id}`;
    const misses = finishLineMisses(r);
    events.push(
      {
        id: `${traceId}-trace`,
        type: 'trace-create',
        timestamp: at,
        body: {
          id: traceId,
          name: `messaging-sweep/${r.id}`,
          timestamp: at,
          tags: ['messaging-sweep', 'synthetic', r.twist],
          metadata: {
            runId,
            outcome: r.outcome,
            faults: r.faults.map((f) => `${f.type}:${f.severity}`),
            spentPence: r.spentPence.total,
          },
          output: { misses },
        },
      },
      score(traceId, 'finish_line', misses.length ? 0 : 1, 'BOOLEAN'),
      score(traceId, 'quote_reached', r.quoteSent ? 1 : 0, 'BOOLEAN'),
      score(traceId, 'severe_faults', r.faults.filter((f) => f.severity === 3).length, 'NUMERIC'),
      ...(r.tone !== null ? [score(traceId, 'tone', r.tone, 'NUMERIC')] : []),
    );
  }
  return events;
}

/** Send the run's scores, or say in one line why nothing went. */
export async function exportSweepToLangfuse(
  runId: string,
  results: PersonaResult[],
  env: NodeJS.ProcessEnv,
  fetchImpl: Fetch = fetch as unknown as Fetch,
): Promise<string> {
  const found = langfuseConfig(env);
  if (!('config' in found)) return found.refusal;
  const config: LangfuseConfig = found.config;
  const auth = `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`;
  const events = sweepLangfuseEvents(runId, results, new Date().toISOString());
  for (let i = 0; i < events.length; i += 100) {
    const res = await fetchImpl(`${config.baseUrl}/api/public/ingestion`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ batch: events.slice(i, i + 100) }),
    });
    if (!res.ok) return `Langfuse ingestion answered ${res.status}; the body is not kept`;
  }
  return `Langfuse: ${events.length} events for ${results.length} customers`;
}
