/**
 * The PR gate (EVALS.md section 6): each suite's Promptfoo config under promptfoo/ is run with
 * JSON and JUnit output, then the JSON report is held to the suite's threshold (thresholds.ts).
 *
 *   pnpm evals:gate                         label mode: every fixture's label through its graders; no model
 *   pnpm evals:gate --mode live             the bound agents under the spend guard, pass^3 on the PR subset
 *   pnpm evals:gate --suite router --k 5    one suite, five trials a case
 *   pnpm evals:gate --subset all            every fixture, not only the PR subset
 *   pnpm evals:gate --require-bound         an unbound suite fails rather than reporting
 *
 * The mode defaults to live when the model route's key is set (OPENROUTER_API_KEY, or
 * ANTHROPIC_API_KEY on a process that opted out of the gateway) and to label when it is not, so CI with
 * no credential still runs the gate deterministically and says so. Exit 1 when a suite's threshold
 * fails, 2 when Promptfoo could not run.
 *
 * Promptfoo 0.124 has no `--fail-on-error` flag: it exits 100 on a failed assertion and non-zero on
 * an error. The gate reads the report and decides for itself, so the exit code is set to 0 for failed
 * assertions and anything else is an error.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hasModelKey, productionHostRefusal } from '@handy-os/contracts';
import { readBaselines } from './baselines';
import {
  FIXTURES_DIR,
  loadFixtures,
  type FixtureHeader,
  type ScopingFixture,
  type SuiteName,
} from './fixtures';
import { emptyTrial, requiredFieldRecall, type GradeResult, type Trial, type TrialMode } from './graders';
import { caseReport, summarise, UNBOUND, type SuiteReport, type TrialReport } from './suite';
import { labelVerdict, verdictFor, type Verdict } from './thresholds';

export const PROMPTFOO_DIR = fileURLToPath(new URL('../promptfoo', import.meta.url));
export const GATE_SUITES: readonly SuiteName[] = ['router', 'scoping', 'n1', 'quote', 'gate', 'adversarial'];
const RESULTS_DIR = fileURLToPath(new URL('../../../eval-results/gate', import.meta.url));

export interface GateFlags {
  mode: TrialMode;
  suites: SuiteName[];
  k: number;
  subset: 'pr_gate' | 'all';
  requireBound: boolean;
  outDir: string;
}

export function parseFlags(argv: string[], env: NodeJS.ProcessEnv = process.env): GateFlags {
  const flags: GateFlags = {
    mode: hasModelKey(env) ? 'live' : 'label',
    suites: [...GATE_SUITES],
    k: 0,
    subset: 'pr_gate',
    requireBound: false,
    outDir: RESULTS_DIR,
  };
  const suites: SuiteName[] = [];
  let kGiven = false;
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (!v) throw new Error(`${k} needs a value`);
      return v;
    };
    if (k === '--mode') {
      const m = value();
      if (m !== 'label' && m !== 'live') throw new Error(`--mode is label or live, not ${m}`);
      flags.mode = m;
    } else if (k === '--suite') {
      const s = value();
      if (!(GATE_SUITES as readonly string[]).includes(s))
        throw new Error(`--suite is one of ${GATE_SUITES.join(', ')}, not ${s}`);
      suites.push(s as SuiteName);
    } else if (k === '--k') {
      flags.k = Number(value());
      kGiven = true;
    } else if (k === '--subset') {
      const s = value();
      if (s !== 'pr_gate' && s !== 'all') throw new Error(`--subset is pr_gate or all, not ${s}`);
      flags.subset = s;
    } else if (k === '--require-bound') flags.requireBound = true;
    else if (k === '--out') flags.outDir = path.resolve(value());
    else throw new Error(`unknown flag ${k}`);
  }
  if (suites.length) flags.suites = suites;
  if (!kGiven) flags.k = flags.mode === 'live' ? 3 : 1;
  if (!Number.isInteger(flags.k) || flags.k < 1)
    throw new Error('--k is a whole number of trials, at least 1');
  return flags;
}

// ---------------------------------------------------------------- reading Promptfoo's report

interface PromptfooResult {
  vars?: Record<string, unknown>;
  testCase?: { vars?: Record<string, unknown> };
  response?: { output?: unknown };
  error?: string | null;
  success?: boolean;
  gradingResult?: {
    pass?: boolean;
    reason?: string;
    componentResults?: Array<{ pass?: boolean; reason?: string }>;
  } | null;
}

interface PromptfooReport {
  results?: { results?: PromptfooResult[] } | PromptfooResult[];
}

/** The results array wherever this Promptfoo version put it. */
export function resultsOf(report: PromptfooReport): PromptfooResult[] {
  const r = report.results;
  if (Array.isArray(r)) return r;
  if (r && Array.isArray(r.results)) return r.results;
  return [];
}

/** The grade the assertion wrote as its reason, if the reason is one. */
function gradeIn(result: PromptfooResult): { pass: boolean; graders: Record<string, GradeResult> } | null {
  const reasons = [
    ...(result.gradingResult?.componentResults ?? []).map((c) => c.reason),
    result.gradingResult?.reason,
  ].filter((r): r is string => typeof r === 'string');
  for (const reason of reasons) {
    try {
      const parsed = JSON.parse(reason) as { pass?: unknown; graders?: unknown };
      if (typeof parsed.pass === 'boolean' && parsed.graders && typeof parsed.graders === 'object')
        return { pass: parsed.pass, graders: parsed.graders as Record<string, GradeResult> };
    } catch {
      /* not a grade */
    }
  }
  return null;
}

/** A suite report rebuilt from Promptfoo's JSON report and the suite's fixtures. */
export function reportFromPromptfoo(
  suite: SuiteName,
  report: PromptfooReport,
  o: { k: number; mode: TrialMode; fixturesDir?: string; ranAt?: string },
): SuiteReport {
  const loaded = loadFixtures(suite, o.fixturesDir ?? FIXTURES_DIR);
  const byId = new Map(loaded.fixtures.map((f) => [(f as FixtureHeader).id, f]));
  const trials = new Map<string, TrialReport[]>();
  let unbound: string | null = null;
  let stopped: string | null = null;
  for (const r of resultsOf(report)) {
    const vars = r.vars ?? r.testCase?.vars ?? {};
    const id = String(vars.fixtureId ?? '');
    const n = Number(vars.trial ?? 1);
    if (!byId.has(id)) continue;
    let output: Partial<Trial> = {};
    try {
      const raw = r.response?.output;
      output = (typeof raw === 'string' ? JSON.parse(raw) : raw) ?? {};
    } catch {
      /* no trial in the output */
    }
    const error = output.error ?? (r.error ? String(r.error) : undefined);
    if (error?.startsWith('unbound: ')) unbound = error.slice('unbound: '.length);
    if (error?.startsWith('stopped: ')) stopped = error.slice('stopped: '.length);
    const grade = gradeIn(r);
    const list = trials.get(id) ?? [];
    list.push({
      trial: n,
      mode: output.mode ?? o.mode,
      pass: grade ? grade.pass : r.success === true,
      graders: grade
        ? grade.graders
        : {
            promptfoo: {
              pass: r.success === true,
              reasons: [r.gradingResult?.reason ?? r.error ?? 'no grade recorded'],
            },
          },
      ...(error ? { error } : {}),
      spentPence: output.spentPence ?? 0,
      ...(suite === 'scoping'
        ? {
            requiredFieldRecall: requiredFieldRecall(byId.get(id)! as ScopingFixture, {
              ...emptyTrial(id, o.mode, n),
              ...output,
            }),
          }
        : {}),
    });
    trials.set(id, list);
  }
  const cases = [...trials.entries()].map(([id, list]) =>
    caseReport(
      suite,
      byId.get(id)!,
      list.sort((a, b) => a.trial - b.trial),
    ),
  );
  if (unbound === null && cases.length === 0) unbound = `no results; ${UNBOUND[suite]}`;
  return {
    suite,
    k: o.k,
    mode: o.mode,
    ranAt: o.ranAt ?? new Date().toISOString(),
    unbound,
    stopped,
    cases,
    summary: summarise(cases),
  };
}

// ---------------------------------------------------------------- running

export function promptfooEnv(flags: GateFlags, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...env,
    EVALS_GATE_MODE: flags.mode,
    EVALS_GATE_K: String(flags.k),
    EVALS_GATE_SUBSET: flags.subset,
    PROMPTFOO_DISABLE_TELEMETRY: '1',
    PROMPTFOO_DISABLE_UPDATE: '1',
    PROMPTFOO_DISABLE_SHARING: '1',
    PROMPTFOO_FAILED_TEST_EXIT_CODE: '0',
    PROMPTFOO_CONFIG_DIR: path.join(flags.outDir, '.promptfoo'),
  };
}

export function runPromptfoo(
  suite: SuiteName,
  flags: GateFlags,
  log: (line: string) => void,
): { json: string; junit: string; status: number } {
  fs.mkdirSync(flags.outDir, { recursive: true });
  const json = path.join(flags.outDir, `${suite}.json`);
  const junit = path.join(flags.outDir, `${suite}.junit.xml`);
  for (const f of [json, junit]) fs.rmSync(f, { force: true });
  const cases = loadFixtures(suite).fixtures.filter(
    (f) => flags.subset === 'all' || (f as FixtureHeader).pr_gate,
  ).length;
  const args = [
    'exec',
    'promptfoo',
    'eval',
    '-c',
    path.join(PROMPTFOO_DIR, `${suite}.yaml`),
    '-o',
    json,
    junit,
    '--no-cache',
    '--no-share',
    '--no-write',
    '--no-table',
    '--no-progress-bar',
    // Independent trials share one suite guard; turns inside each trial remain sequential.
    '-j',
    '3',
  ];
  log(`${suite}: ${cases} cases × ${flags.k} trials, ${flags.mode} mode`);
  const res = spawnSync('pnpm', args, {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...promptfooEnv(flags), EVALS_GATE_CASES: String(cases) },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  if (res.status !== 0) log(`${suite}: promptfoo exited ${res.status}\n${res.stderr.slice(-2000)}`);
  return { json, junit, status: res.status ?? 1 };
}

export function printVerdict(v: Verdict, log: (line: string) => void): void {
  for (const f of v.findings) log(`${f.level === 'fail' ? 'FAIL' : 'note'}  ${f.text}`);
}

export async function main(argv: string[]): Promise<number> {
  const refusal = productionHostRefusal('pnpm evals:gate', process.env);
  if (refusal) {
    console.error(refusal);
    return 2;
  }
  const flags = parseFlags(argv);
  const log = (line: string) => console.log(line);
  log(`PR gate: ${flags.mode} mode, k=${flags.k}, subset=${flags.subset}, suites ${flags.suites.join(', ')}`);
  if (flags.mode === 'label')
    log("label mode: every fixture's label through its graders; no model is called and nothing is spent");
  const baselines = readBaselines();
  let failed = false;
  for (const suite of flags.suites) {
    const run = runPromptfoo(suite, flags, log);
    if (run.status !== 0 || !fs.existsSync(run.json)) {
      log(`FAIL  ${suite}: promptfoo did not produce a report`);
      failed = true;
      continue;
    }
    const report = reportFromPromptfoo(suite, JSON.parse(fs.readFileSync(run.json, 'utf8')), {
      k: flags.k,
      mode: flags.mode,
    });
    fs.writeFileSync(path.join(flags.outDir, `${suite}.report.json`), `${JSON.stringify(report, null, 2)}\n`);
    const verdict = flags.mode === 'label' ? labelVerdict(report) : verdictFor(report, baselines);
    if (report.unbound && flags.requireBound) {
      verdict.findings.push({ level: 'fail', text: `${suite}: no agent bound and --require-bound is set` });
      verdict.pass = false;
    }
    printVerdict(verdict, log);
    if (!verdict.pass) failed = true;
  }
  log(failed ? 'PR gate: FAILED' : 'PR gate: passed');
  return failed ? 1 : 0;
}

function invokedDirectly(): boolean {
  const entry = process.argv[1];
  return !!entry && (entry.endsWith('/gate.ts') || import.meta.url === pathToFileURL(entry).href);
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
