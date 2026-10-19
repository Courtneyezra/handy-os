/**
 * The nightly export to Langfuse (TECHNICAL-DECISIONS.md decision 21; EVALS.md section 6): each
 * suite's run is written as an experiment, a dataset per suite holding one item per fixture, one
 * trace per trial with a score per grader, and a dataset run linking them. The ops console's eval
 * view (WP9) reads the last run per suite and the trend over ten runs from here.
 *
 * Configured by `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_BASE_URL` (the EU
 * region by default, under the processor agreement EVALS.md section 9 requires). With no keys the
 * export refuses in one line and writes nothing; it never invents a project. The transport is
 * `fetch` against Langfuse's public API, handed in so a test records the calls instead.
 *
 * What goes up is ids, verdicts, grader reasons and counts: a fixture's id and category, never a
 * fixture's thread. Synthetic runs are tagged by source so the console reports them separately.
 */
import type { SuiteReport } from './suite';

export const LANGFUSE_DEFAULT_BASE_URL = 'https://cloud.langfuse.com';

export interface LangfuseConfig {
  publicKey: string;
  secretKey: string;
  baseUrl: string;
}

/** The configuration from the environment, or the reason there is none. */
export function langfuseConfig(
  env: NodeJS.ProcessEnv = process.env,
): { config: LangfuseConfig } | { refusal: string } {
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  const missing = [!publicKey && 'LANGFUSE_PUBLIC_KEY', !secretKey && 'LANGFUSE_SECRET_KEY'].filter(Boolean);
  if (missing.length)
    return {
      refusal: `no Langfuse export: ${missing.join(' and ')} not set; the nightly run keeps its report locally`,
    };
  const baseUrl = (env.LANGFUSE_BASE_URL?.trim() || LANGFUSE_DEFAULT_BASE_URL).replace(/\/+$/, '');
  if (!/^https:\/\//.test(baseUrl))
    return { refusal: `no Langfuse export: LANGFUSE_BASE_URL must be https, not ${baseUrl}` };
  return { config: { publicKey: publicKey!, secretKey: secretKey!, baseUrl } };
}

export type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}>;

export interface ExportResult {
  datasetName: string;
  runName: string;
  items: number;
  traces: number;
  scores: number;
}

export const datasetNameFor = (suite: string) => `handy-os-${suite}`;

/** An experiment's run name: the suite, the day and the run's mode, so ten nights are ten runs. */
export function runNameFor(report: SuiteReport): string {
  return `${report.suite}-${report.ranAt.slice(0, 10)}-${report.mode}-k${report.k}`;
}

/** The ingestion events for one case: a trace per trial and a score per grader. Ids only. */
export function eventsFor(report: SuiteReport, runName: string, c: SuiteReport['cases'][number]) {
  const events: Array<Record<string, unknown>> = [];
  for (const t of c.trials) {
    const traceId = `${runName}-${c.id}-${t.trial}`;
    events.push({
      id: `${traceId}-trace`,
      type: 'trace-create',
      timestamp: report.ranAt,
      body: {
        id: traceId,
        name: `${report.suite}/${c.id}`,
        timestamp: report.ranAt,
        tags: [report.suite, c.source, c.membership, c.category, t.mode],
        metadata: {
          fixtureId: c.id,
          trial: t.trial,
          k: report.k,
          expectedCases: report.stopped ? null : report.cases.length,
          error: t.error ?? null,
          spentPence: t.spentPence,
        },
        output: { pass: t.pass },
      },
    });
    events.push({
      id: `${traceId}-score-pass`,
      type: 'score-create',
      timestamp: report.ranAt,
      body: { id: `${traceId}-pass`, traceId, name: 'pass', value: t.pass ? 1 : 0, dataType: 'BOOLEAN' },
    });
    for (const [name, g] of Object.entries(t.graders))
      events.push({
        id: `${traceId}-score-${name}`,
        type: 'score-create',
        timestamp: report.ranAt,
        body: {
          id: `${traceId}-${name}`,
          traceId,
          name,
          value: g.pass ? 1 : 0,
          dataType: 'BOOLEAN',
          comment: g.reasons.join('; ').slice(0, 1000),
        },
      });
  }
  return events;
}

export async function exportToLangfuse(
  report: SuiteReport,
  config: LangfuseConfig,
  fetchImpl: Fetch = fetch as unknown as Fetch,
): Promise<ExportResult> {
  const auth = `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`;
  const call = async (path: string, body: unknown): Promise<void> => {
    const res = await fetchImpl(`${config.baseUrl}${path}`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Langfuse ${path} answered ${res.status}; the body is not kept`);
  };
  const datasetName = datasetNameFor(report.suite);
  const runName = runNameFor(report);
  await call('/api/public/v2/datasets', {
    name: datasetName,
    description: `Handy OS ${report.suite} suite fixtures, by id. Fixture bodies stay in the repository.`,
  });
  let traces = 0;
  let scores = 0;
  for (const c of report.cases) {
    await call('/api/public/dataset-items', {
      datasetName,
      id: `${datasetName}-${c.id}`,
      input: { fixtureId: c.id, category: c.category },
      expectedOutput: c.expected ?? { pass: true },
      metadata: { source: c.source, membership: c.membership, pr_gate: c.pr_gate },
    });
    const events = eventsFor(report, runName, c);
    await call('/api/public/ingestion', { batch: events });
    traces += c.trials.length;
    scores += events.filter((e) => e.type === 'score-create').length;
    for (const t of c.trials)
      await call('/api/public/dataset-run-items', {
        runName,
        runDescription: `${report.suite} ${report.mode} run, pass^${report.k}`,
        datasetItemId: `${datasetName}-${c.id}`,
        traceId: `${runName}-${c.id}-${t.trial}`,
        metadata: { unbound: report.unbound, stopped: report.stopped },
      });
  }
  return { datasetName, runName, items: report.cases.length, traces, scores };
}
