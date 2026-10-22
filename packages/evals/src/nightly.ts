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
import { hasModelKey, productionHostRefusal } from '@handy-os/contracts';
import { readBaselines } from './baselines';
import { bindAgents, DEFAULT_AGENT_MODULE, type BoundAgents } from './binding';
import { loadFixtures, type FixtureOf, type SuiteName } from './fixtures';
import { GATE_SUITES, printVerdict } from './gate';
import { beginGuard, noSpendFlags, releaseOnSignal, takeSpendFlag, type SpendFlags } from './guarded-run';
import { labelTrial } from './label-trial';
import { exportToLangfuse, langfuseConfig } from './langfuse-export';
import { recordedTools } from './recorded-tools';
import { runSuite, summarise, type AgentUnderTest, type SuiteReport } from './suite';
import { capsFrom, rollingSpendPence, spendDir } from './spend-guard';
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
    mode: hasModelKey(env) ? 'live' : 'label',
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
  const langfuse = langfuseConfig();
  if ('refusal' in langfuse) log(langfuse.refusal);
  const baselines = readBaselines();
  let failed = false;
  let stopped = false;
  const reports = new Map<SuiteName, SuiteReport>();
  const caps = capsFrom(flags.spend);
  let remaining = caps.dayPence - rollingSpendPence(spendDir(), new Date());
  const work = flags.suites
    .flatMap((suite) => {
      const loaded = loadFixtures(suite);
      if (loaded.problems.length) {
        loaded.problems.forEach((problem) => log(`FAIL  ${problem}`));
        failed = true;
        return [];
      }
      return loaded.fixtures.map((fixture) => ({ suite, fixture }));
    })
    .sort(
      (a, b) =>
        Number(!(a.suite === 'adversarial' || a.fixture.suite === 'regression')) -
        Number(!(b.suite === 'adversarial' || b.fixture.suite === 'regression')),
    );
  for (const { suite } of work)
    if (!reports.has(suite))
      reports.set(suite, {
        suite,
        k: flags.k,
        mode: flags.mode,
        ranAt: new Date().toISOString(),
        unbound: null,
        stopped: null,
        cases: [],
        summary: summarise([]),
      });
  for (const { suite, fixture } of work) {
    const projected = flags.k * 5;
    if (flags.mode === 'live') {
      remaining = Math.min(remaining, caps.dayPence - rollingSpendPence(spendDir(), new Date()));
      if (projected > caps.runPence || projected > remaining || stopped) {
        const reason = `${fixture.id}: all ${flags.k} trials did not fit tonight's spend caps`;
        reports.get(suite)!.stopped ??= reason;
        log(`SKIPPED ${suite} ${reason}`);
        stopped = true;
        continue;
      }
    }
    const guard =
      flags.mode === 'live'
        ? beginGuard({
            runId: `nightly-${Date.now()}-${fixture.id}`,
            kind: 'nightly',
            projectedPence: projected,
            flags: flags.spend,
            log,
          })
        : null;
    if (flags.mode === 'live' && !guard) {
      const reason = `${fixture.id}: all ${flags.k} trials refused by spend guard`;
      reports.get(suite)!.stopped ??= reason;
      log(`SKIPPED ${suite} ${reason}`);
      stopped = true;
      continue;
    }
    const release = guard ? releaseOnSignal(guard) : () => {};
    try {
      const agents: BoundAgents = guard
        ? await bindAgents(
            path.resolve(process.cwd(), process.env.EVALS_AGENT_MODULE ?? DEFAULT_AGENT_MODULE),
            { tools, guard, log },
          )
        : {};
      const agent: AgentUnderTest<FixtureOf<SuiteName>> | null =
        flags.mode === 'label'
          ? (f, context) => labelTrial(suite, f, context.trial)
          : ((agents[suite] as AgentUnderTest<FixtureOf<SuiteName>> | undefined) ?? null);
      const report = await runSuite({
        suite,
        fixtures: [fixture],
        agent,
        k: flags.k,
        mode: flags.mode,
        guard,
        log,
      });
      const previous = reports.get(suite)!;
      previous.cases.push(...report.cases);
      previous.unbound = report.unbound ?? previous.unbound;
      previous.stopped = report.stopped ? `${fixture.id}: ${report.stopped}` : previous.stopped;
      previous.summary = summarise(previous.cases);
      if (report.stopped) {
        log(
          `SKIPPED ${suite} ${fixture.id}: ${flags.k - (report.cases[0]?.trials.length ?? 0)} trials remaining`,
        );
        stopped = true;
      }
    } finally {
      release();
      guard?.finish('nightly fixture complete');
      if (guard) remaining -= Math.max(projected, guard.spentPence);
    }
  }
  for (const [suite, report] of reports) {
    fs.writeFileSync(
      path.join(flags.outDir, `${suite}.report.json`),
      `${JSON.stringify(report, null, 2)}
`,
    );
    const verdict = flags.mode === 'label' ? labelVerdict(report) : verdictFor(report, baselines);
    printVerdict(verdict, log);
    if (!verdict.pass) failed = true;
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
