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
import { createHash } from 'node:crypto';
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

/** Stable OTel identifiers for each exported trial. The human run name stays in metadata. */
const hex = (value: string, length: number) =>
  createHash('sha256').update(value).digest('hex').slice(0, length);
const trialKey = (run: string, fixture: string, trial: number) => `${run}-${fixture}-${trial}`;
export const evalTraceId = (run: string, fixture: string, trial: number) =>
  hex(trialKey(run, fixture, trial), 32);
const observationId = (run: string, fixture: string, trial: number) =>
  hex(`${trialKey(run, fixture, trial)}/root`, 16);

/** Score events remain supported after the legacy trace-ingestion cutover. */
export function eventsFor(report: SuiteReport, runName: string, c: SuiteReport['cases'][number]) {
  return c.trials.flatMap((t) => {
    const key = trialKey(runName, c.id, t.trial);
    return Object.entries({ pass: { pass: t.pass, reasons: [] as string[] }, ...t.graders }).map(
      ([name, g]) => ({
        id: `${key}-score-${name}`,
        type: 'score-create',
        timestamp: report.ranAt,
        body: {
          id: `${key}-${name}`,
          traceId: evalTraceId(runName, c.id, t.trial),
          observationId: observationId(runName, c.id, t.trial),
          name,
          value: g.pass ? 1 : 0,
          dataType: 'BOOLEAN',
          ...(name === 'pass' ? {} : { comment: g.reasons.join('; ').slice(0, 1000) }),
        },
      }),
    );
  });
}

const attribute = (key: string, value: string | number | string[]) => ({
  key,
  value: Array.isArray(value)
    ? { arrayValue: { values: value.map((v) => ({ stringValue: v })) } }
    : typeof value === 'number'
      ? Number.isInteger(value)
        ? { intValue: String(value) }
        : { doubleValue: value }
      : { stringValue: value },
});

/** One root observation per trial, including the experiment link formerly written separately. */
export function evalOtlp(
  report: SuiteReport,
  runName: string,
  c: SuiteReport['cases'][number],
  datasetId: string,
  itemId: string,
) {
  const at = `${BigInt(Date.parse(report.ranAt)) * 1_000_000n}`;
  return {
    resourceSpans: [
      {
        resource: { attributes: [attribute('service.name', 'handy-os-evals')] },
        scopeSpans: [
          {
            scope: { name: 'handy-os-evals' },
            spans: c.trials.map((t) => ({
              traceId: evalTraceId(runName, c.id, t.trial),
              spanId: observationId(runName, c.id, t.trial),
              name: `${report.suite}/${c.id}`,
              kind: 1,
              startTimeUnixNano: at,
              endTimeUnixNano: at,
              attributes: [
                attribute('langfuse.trace.name', `${report.suite}/${c.id}`),
                attribute('langfuse.trace.tags', [report.suite, c.source, c.membership, c.category, t.mode]),
                attribute(
                  'langfuse.observation.input',
                  JSON.stringify({ fixtureId: c.id, category: c.category }),
                ),
                attribute('langfuse.observation.output', JSON.stringify({ pass: t.pass })),
                ...Object.entries({
                  runName,
                  fixtureId: c.id,
                  trial: t.trial,
                  k: report.k,
                  expectedCases: report.stopped ? null : report.cases.length,
                  error: t.error ?? null,
                  spentPence: t.spentPence,
                }).map(([key, value]) => attribute(`langfuse.observation.metadata.${key}`, value ?? 'null')),
                attribute('langfuse.experiment.id', hex(runName, 32)),
                attribute('langfuse.experiment.name', runName),
                attribute('langfuse.experiment.dataset.id', datasetId),
                attribute(
                  'langfuse.experiment.description',
                  `${report.suite} ${report.mode} run, pass^${report.k}`,
                ),
                attribute('langfuse.experiment.metadata.unbound', JSON.stringify(report.unbound)),
                attribute('langfuse.experiment.metadata.stopped', JSON.stringify(report.stopped)),
                attribute('langfuse.experiment.item.id', itemId),
                attribute(
                  'langfuse.experiment.item.root_observation_id',
                  observationId(runName, c.id, t.trial),
                ),
                attribute(
                  'langfuse.experiment.item.expected_output',
                  JSON.stringify(c.expected ?? { pass: true }),
                ),
              ],
            })),
          },
        ],
      },
    ],
  };
}

export async function exportToLangfuse(
  report: SuiteReport,
  config: LangfuseConfig,
  fetchImpl: Fetch = fetch as unknown as Fetch,
): Promise<ExportResult> {
  const auth = `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`;
  const call = async (path: string, body: unknown): Promise<Record<string, unknown>> => {
    const res = await fetchImpl(`${config.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: auth,
        'Content-Type': 'application/json',
        'x-langfuse-ingestion-version': '4',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Langfuse ${path} answered ${res.status}; the body is not kept`);
    const result = JSON.parse(await res.text()) as Record<string, unknown>;
    if (Array.isArray(result.errors) && result.errors.length)
      throw new Error(`Langfuse ${path} refused ${result.errors.length} events; the body is not kept`);
    const rejected = (result.partialSuccess as { rejectedSpans?: string | number } | undefined)
      ?.rejectedSpans;
    if (rejected && Number(rejected) > 0)
      throw new Error(`Langfuse ${path} refused ${rejected} spans; the body is not kept`);
    return result;
  };
  const datasetName = datasetNameFor(report.suite);
  const runName = runNameFor(report);
  const dataset = await call('/api/public/v2/datasets', {
    name: datasetName,
    description: `Handy OS ${report.suite} suite fixtures, by id. Fixture bodies stay in the repository.`,
  });
  if (typeof dataset.id !== 'string') throw new Error('Langfuse dataset response is missing its id');
  let traces = 0;
  let scores = 0;
  for (const c of report.cases) {
    const item = await call('/api/public/dataset-items', {
      datasetName,
      id: `${datasetName}-${c.id}`,
      input: { fixtureId: c.id, category: c.category },
      expectedOutput: c.expected ?? { pass: true },
      metadata: { source: c.source, membership: c.membership, pr_gate: c.pr_gate },
    });
    if (typeof item.id !== 'string') throw new Error('Langfuse item response is missing its id');
    await call('/api/public/otel/v1/traces', evalOtlp(report, runName, c, dataset.id, item.id));
    const events = eventsFor(report, runName, c);
    for (let i = 0; i < events.length; i += 100)
      await call('/api/public/ingestion', { batch: events.slice(i, i + 100) });
    traces += c.trials.length;
    scores += events.filter((e) => e.type === 'score-create').length;
  }
  return { datasetName, runName, items: report.cases.length, traces, scores };
}
