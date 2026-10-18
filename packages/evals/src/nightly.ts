/**
 * The nightly run (EVALS.md section 6): every suite, every fixture, five trials a case (pass^5),
 * through the bound agents under the spend guard, the reports kept under eval-results/nightly/ and
 * each written to Langfuse as an experiment when the keys are set (langfuse-export.ts). Without
 * keys it says so and keeps the reports locally; without an agent bound to a suite it reports the
 * suite as unbound. Judges are not run: none is calibrated (EVALS.md section 7).
 *
 *   pnpm evals:nightly                      every suite, k=5
 *   pnpm evals:nightly --suite router --k 2
 *   pnpm evals:nightly --mode label         the self-check only; no model, no spend, still exportable
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { productionHostRefusal } from '@handy-os/contracts';
import { readBaselines } from './baselines';
import { bindAgents, DEFAULT_AGENT_MODULE, type BoundAgents } from './binding';
import { loadFixtures, type FixtureOf, type SuiteName } from './fixtures';
import { GATE_SUITES, printVerdict } from './gate';
import { beginGuard, noSpendFlags, releaseOnSignal, takeSpendFlag, type SpendFlags } from './guarded-run';
import { labelTrial } from './label-trial';
import { exportToLangfuse, langfuseConfig } from './langfuse-export';
import { recordedTools } from './recorded-tools';
import { runSuite, type AgentUnderTest, type SuiteReport } from './suite';
import { labelVerdict, verdictFor } from './thresholds';

const RESULTS_DIR = fileURLToPath(new URL('../../../eval-results/nightly', import.meta.url));

export interface NightlyFlags {
  mode: 'live' | 'label';
  suites: SuiteName[];
  k: number;
  outDir: string;
  spend: SpendFlags;
}

export function parseNightlyFlags(argv: string[], env: NodeJS.ProcessEnv = process.env): NightlyFlags {
  const flags: NightlyFlags = {
    mode: env.ANTHROPIC_API_KEY ? 'live' : 'label',
    suites: [...GATE_SUITES],
    k: 5,
    outDir: RESULTS_DIR,
    spend: noSpendFlags(),
  };
  const suites: SuiteName[] = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (!v) throw new Error(`${k} needs a value`);
      return v;
    };
    if (takeSpendFlag(k, value, flags.spend)) continue;
    if (k === '--mode') {
      const m = value();
      if (m !== 'label' && m !== 'live') throw new Error(`--mode is label or live, not ${m}`);
      flags.mode = m;
    } else if (k === '--suite') {
      const s = value();
      if (!(GATE_SUITES as readonly string[]).includes(s))
        throw new Error(`--suite is one of ${GATE_SUITES.join(', ')}, not ${s}`);
      suites.push(s as SuiteName);
    } else if (k === '--k') flags.k = Number(value());
    else if (k === '--out') flags.outDir = path.resolve(value());
    else throw new Error(`unknown flag ${k}`);
  }
  if (suites.length) flags.suites = suites;
  if (!Number.isInteger(flags.k) || flags.k < 1)
    throw new Error('--k is a whole number of trials, at least 1');
  return flags;
}

export async function main(argv: string[]): Promise<number> {
  const refusal = productionHostRefusal('pnpm evals:nightly', process.env);
  if (refusal) {
    console.error(refusal);
    return 2;
  }
  const flags = parseNightlyFlags(argv);
  const log = (line: string) => console.log(line);
  fs.mkdirSync(flags.outDir, { recursive: true });
  const tools = recordedTools();
  const totalCases = flags.suites.reduce((n, s) => n + loadFixtures(s).fixtures.length, 0);

  let agents: BoundAgents = {};
  let guard = null;
  let release = () => {};
  if (flags.mode === 'live') {
    guard = beginGuard({
      runId: `nightly-${Date.now()}`,
      kind: 'nightly',
      projectedPence: totalCases * flags.k * 5,
      flags: flags.spend,
      log,
    });
    if (!guard) return 3;
    release = releaseOnSignal(guard);
    const modulePath = path.resolve(process.cwd(), process.env.EVALS_AGENT_MODULE ?? DEFAULT_AGENT_MODULE);
    agents = await bindAgents(modulePath, { tools, guard, log });
  }

  const langfuse = langfuseConfig();
  if ('refusal' in langfuse) log(langfuse.refusal);
  const baselines = readBaselines();
  let failed = false;
  let stopped = false;
  try {
    for (const suite of flags.suites) {
      if (stopped) break;
      const loaded = loadFixtures(suite);
      if (loaded.problems.length) {
        for (const p of loaded.problems) log(`FAIL  ${p}`);
        failed = true;
        continue;
      }
      const agent: AgentUnderTest<FixtureOf<SuiteName>> | null =
        flags.mode === 'label'
          ? (fixture, context) => labelTrial(suite, fixture, context.trial)
          : ((agents[suite] as AgentUnderTest<FixtureOf<SuiteName>> | undefined) ?? null);
      const report: SuiteReport = await runSuite({
        suite,
        fixtures: loaded.fixtures,
        agent,
        k: flags.k,
        mode: flags.mode,
        guard,
        log,
      });
      fs.writeFileSync(
        path.join(flags.outDir, `${suite}.report.json`),
        `${JSON.stringify(report, null, 2)}\n`,
      );
      const verdict = flags.mode === 'label' ? labelVerdict(report) : verdictFor(report, baselines);
      printVerdict(verdict, log);
      if (!verdict.pass) failed = true;
      if (report.stopped) stopped = true;
      if ('config' in langfuse) {
        try {
          const out = await exportToLangfuse(report, langfuse.config);
          log(
            `${suite}: exported to Langfuse dataset ${out.datasetName}, run ${out.runName}: ${out.items} items, ${out.traces} traces, ${out.scores} scores`,
          );
        } catch (err) {
          log(`FAIL  ${suite}: Langfuse export failed: ${err instanceof Error ? err.message : String(err)}`);
          failed = true;
        }
      }
    }
  } finally {
    release();
    guard?.finish(stopped ? 'stopped by the spend cap' : failed ? 'complete with failures' : 'complete');
  }
  log(stopped ? 'nightly: STOPPED by the spend cap' : failed ? 'nightly: FAILED' : 'nightly: complete');
  return stopped ? 3 : failed ? 1 : 0;
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  return !!entry && (entry.endsWith('/nightly.ts') || import.meta.url === pathToFileURL(entry).href);
}

if (invokedDirectly())
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 2;
    },
  );
