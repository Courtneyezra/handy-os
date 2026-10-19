/**
 * The eval view's history (WP9; EVALS.md section 6, nightly): the last nightly run per suite, its
 * pass rate, and the trend over the last ten runs, the launch gate's signal (PRD.md section 10).
 *
 * The source is a seam, `EvalRunSource`, so the ops console names no vendor:
 *
 *   langfuseEvalRuns   reads the traces the nightly export wrote (langfuse-export.ts), one page at a
 *                      time through Langfuse's public API, configured by `LANGFUSE_*`
 *   reportEvalRuns     reads the suite reports the nightly run keeps locally (`*.report.json`), the
 *                      same trial records before they are exported
 *
 * Both read one record per trial, in the export's own format (`eventsFor`): the trace id is the run
 * name, the fixture and the trial; the tags are the suite, the source, the membership, the category
 * and the mode; the output is the verdict. A case passes only when every one of its k trials passed
 * (pass^k). Production fixtures are the reported pass rate; invented and simulated ones are counted
 * apart and never contribute to it (EVALS.md section 9). Ids, verdicts and counts only: no fixture's
 * thread is read.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { EvalRunView, EvalSuiteView } from '@handy-os/contracts';
import { SUITE_NAMES } from './fixtures';
import { eventsFor, langfuseConfig, runNameFor, type Fetch, type LangfuseConfig } from './langfuse-export';
import type { SuiteReport } from './suite';

/** How many runs the trend shows. */
export const TREND_RUNS = 10;

/** One trial, as the export wrote it. */
export interface EvalTrialRecord {
  suite: string;
  runName: string;
  fixtureId: string;
  trial: number;
  k: number;
  mode: string;
  source: string;
  pass: boolean;
  ranAt: string;
}

/** Where the eval view's runs come from. */
export interface EvalRunSource {
  readonly kind: 'langfuse' | 'reports';
  /** Every suite's runs, oldest first, with the last ten in the trend. */
  history(suites?: readonly string[]): Promise<EvalSuiteView[]>;
}

/** A trace body as the export writes it and Langfuse's traces API hands it back. */
export interface ExportedTrace {
  id: string;
  timestamp: string;
  tags?: string[] | null;
  metadata?: { fixtureId?: unknown; trial?: unknown; k?: unknown } | null;
  output?: { pass?: unknown } | null;
}

/**
 * One exported trace as a trial record, or null when it is not one of the export's: its id must be
 * `<run name>-<fixture id>-<trial>` and its tags must start with the suite.
 */
export function trialOf(trace: ExportedTrace): EvalTrialRecord | null {
  const fixtureId = trace.metadata?.fixtureId;
  const trial = trace.metadata?.trial;
  const k = trace.metadata?.k;
  const [suite, source, , , mode] = trace.tags ?? [];
  if (typeof fixtureId !== 'string' || typeof trial !== 'number' || typeof k !== 'number' || !suite)
    return null;
  const suffix = `-${fixtureId}-${trial}`;
  if (!trace.id.endsWith(suffix)) return null;
  const runName = trace.id.slice(0, -suffix.length);
  if (!runName.startsWith(`${suite}-`)) return null;
  return {
    suite,
    runName,
    fixtureId,
    trial,
    k,
    mode: mode ?? 'live',
    source: source ?? 'invented',
    pass: trace.output?.pass === true,
    ranAt: new Date(trace.timestamp).toISOString(),
  };
}

const SYNTHETIC = new Set(['invented', 'simulated']);

const tally = (cases: ReadonlyArray<{ pass: boolean }>) => ({
  cases: cases.length,
  passed: cases.filter((c) => c.pass).length,
  passRate: cases.length ? cases.filter((c) => c.pass).length / cases.length : null,
});

/** The runs of each suite, from their trial records: pass^k per case, reported apart from synthetic. */
export function summariseRuns(
  records: readonly EvalTrialRecord[],
  suites: readonly string[] = SUITE_NAMES,
): EvalSuiteView[] {
  return suites.map((suite) => {
    const runs = new Map<string, EvalTrialRecord[]>();
    for (const r of records)
      if (r.suite === suite) {
        const list = runs.get(r.runName);
        if (list) list.push(r);
        else runs.set(r.runName, [r]);
      }
    const views: EvalRunView[] = [...runs].map(([runName, trials]) => {
      const cases = new Map<string, { pass: boolean; source: string }>();
      for (const t of trials) {
        const c = cases.get(t.fixtureId);
        cases.set(t.fixtureId, { pass: (c?.pass ?? true) && t.pass, source: t.source });
      }
      const all = [...cases.values()];
      return {
        runName,
        ranAt: trials.map((t) => t.ranAt).sort()[0]!,
        mode: trials[0]!.mode,
        k: trials[0]!.k,
        reported: tally(all.filter((c) => !SYNTHETIC.has(c.source))),
        synthetic: tally(all.filter((c) => SYNTHETIC.has(c.source))),
      };
    });
    views.sort((a, b) => a.ranAt.localeCompare(b.ranAt) || a.runName.localeCompare(b.runName));
    const trend = views.slice(-TREND_RUNS);
    return { suite, lastRun: trend.at(-1) ?? null, trend };
  });
}

/** The trial records of a suite report, through the export's own format. */
export function trialsOfReport(report: SuiteReport): EvalTrialRecord[] {
  const runName = runNameFor(report);
  return report.cases.flatMap((c) =>
    eventsFor(report, runName, c)
      .filter((e) => e.type === 'trace-create')
      .map((e) => trialOf(e.body as ExportedTrace))
      .filter((t): t is EvalTrialRecord => t !== null),
  );
}

/** The runs in suite reports already read. */
export function reportEvalRuns(reports: readonly SuiteReport[]): EvalRunSource {
  return {
    kind: 'reports',
    history: async (suites) => summariseRuns(reports.flatMap(trialsOfReport), suites),
  };
}

/** The suite reports in a directory (`<suite>.report.json`, as the nightly run writes them). */
export function readReportsDir(dir: string): SuiteReport[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.report.json'))
    .sort()
    .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as SuiteReport);
}

export interface LangfuseReadOptions {
  /** How far back to read; thirty days when not given. Ten nightly runs fit in it. */
  since?: Date;
  /** The most pages read per suite, so a large project cannot hold the console up. */
  maxPages?: number;
  now?: () => Date;
}

interface TracesPage {
  data?: ExportedTrace[];
  meta?: { page?: number; totalPages?: number };
}

/** The runs the nightly export wrote to Langfuse, read through its public traces API. GET only. */
export function langfuseEvalRuns(
  config: LangfuseConfig,
  fetchImpl: Fetch = fetch as unknown as Fetch,
  options: LangfuseReadOptions = {},
): EvalRunSource {
  const auth = `Basic ${Buffer.from(`${config.publicKey}:${config.secretKey}`).toString('base64')}`;
  const maxPages = options.maxPages ?? 50;
  const read = async (suite: string): Promise<EvalTrialRecord[]> => {
    const now = options.now?.() ?? new Date();
    const since = options.since ?? new Date(now.getTime() - 30 * 24 * 60 * 60_000);
    const out: EvalTrialRecord[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const query = new URLSearchParams({
        tags: suite,
        page: String(page),
        limit: '100',
        fromTimestamp: since.toISOString(),
      });
      const res = await fetchImpl(`${config.baseUrl}/api/public/traces?${query}`, {
        method: 'GET',
        headers: { Authorization: auth },
      });
      if (!res.ok) throw new Error(`Langfuse traces answered ${res.status}; the body is not kept`);
      const body = JSON.parse(await res.text()) as TracesPage;
      for (const trace of body.data ?? []) {
        const trial = trialOf(trace);
        if (trial && trial.suite === suite) out.push(trial);
      }
      if (!body.data?.length || page >= (body.meta?.totalPages ?? page)) break;
    }
    return out;
  };
  return {
    kind: 'langfuse',
    history: async (suites = SUITE_NAMES) => {
      const records: EvalTrialRecord[] = [];
      for (const suite of suites) records.push(...(await read(suite)));
      return summariseRuns(records, suites);
    },
  };
}

/**
 * The source the environment configures: Langfuse when its keys are set, the local reports when
 * `EVAL_REPORTS_DIR` names a directory, otherwise none and the reason.
 */
export function evalRunsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: Fetch,
): { source: EvalRunSource } | { reason: string } {
  const langfuse = langfuseConfig(env);
  if ('config' in langfuse) return { source: langfuseEvalRuns(langfuse.config, fetchImpl) };
  const dir = env.EVAL_REPORTS_DIR?.trim();
  if (dir) return { source: reportEvalRuns(readReportsDir(dir)) };
  return { reason: `${langfuse.refusal}; EVAL_REPORTS_DIR is not set either` };
}
