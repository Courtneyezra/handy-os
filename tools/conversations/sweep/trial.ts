/**
 * `npx tsx tools/conversations/sweep/trial.ts --setting HANDY_MODEL_LEAD=<model> --credentials <file>`:
 * one model trial. It plays the weighted mix (./mix.json, the same seeded customers) on the as-built agent
 * and on the same agent with one model setting changed, then writes `report.md`, the per-skill comparison
 * of ./compare.ts. See ./README.md.
 *
 *   --setting NAME=model    the one change: any name in MODEL_SETTINGS and a model the gateway serves and prices
 *   --out <dir>             where the sides are played (default eval-results/trial-<name>-<time>)
 *   --runs N                runs of the changed side; a setting that changes the reply writer plays three and refuses fewer
 *   --as-built <dir>        a saved as-built run to reuse: used only when it is the same code, customers and pins
 *   --weekly a,b,c          the weekly as-built runs, whose spread the changed runs are read against
 *   --judge-model, --customer-model   pin the judge or the simulated customer to another model
 *   --mix-count --seed --max-turns --concurrency --credentials --approve --fake --allow-parallel
 *   --max-run-gbp N         the cap on each run (default: the projected cost of the run)
 *
 * Each side is its own sweep process, because the agent reads its model settings once, when it loads:
 * the as-built side runs with none set and the changed side with only the one named. The judge and the
 * simulated customer keep their own pins on both sides. A trial may run beside another (`--allow-parallel`
 * and a different --out); each compares its one change with the as-built agent.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_SETTINGS } from '@handy-os/contracts';
import { EXIT_SPEND, spendDir } from '@handy-os/evals';
import { MONTHLY_BUDGET, monthlyBudgetRefusal } from '../spend';
import { PROJECTED_PENCE_PER_PERSONA } from './batch';
import { PRODUCTION_APPROVED } from './play';
import { BENCH_PIN_SETTINGS } from './pins';
import { currentRunMeta, notTheSameRun, readRunMeta } from './run-meta';
import { parseTrial, REPLY_MODEL_RUNS, type ModelTrial } from './trial-spec';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Runs the sweep (or compare) script with this environment; its exit code. A test passes its own. */
export type RunScript = (script: string, args: string[], env: NodeJS.ProcessEnv) => Promise<number>;

const npxTsx: RunScript = (script, args, env) =>
  new Promise((resolveRun, reject) => {
    const child = spawn('npx', ['tsx', join(HERE, script), ...args], { env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code) => resolveRun(code ?? 1));
  });

export interface TrialPlan {
  trial: ModelTrial;
  out: string;
  runs: number;
  asBuiltDir: string | null;
  weekly: string[];
  mixCount: number;
  seed: number;
  maxTurns: number;
  concurrency: number;
  capGbp: number;
  credentials: string | null;
  approve: string[] | null;
  fake: boolean;
  allowParallel: boolean;
  pins: Partial<Record<'judge' | 'customer', string>>;
}

export function parseTrialArgs(args: string[], env: NodeJS.ProcessEnv = process.env): TrialPlan {
  let setting: string | null = null;
  let out: string | null = null;
  let runs: number | null = null;
  const plan = {
    asBuiltDir: null as string | null,
    weekly: [] as string[],
    mixCount: 100,
    seed: 1,
    maxTurns: 12,
    concurrency: 1,
    capGbp: null as number | null,
    credentials: null as string | null,
    approve: null as string[] | null,
    fake: false,
    allowParallel: false,
    pins: {} as TrialPlan['pins'],
  };
  const list = (v: string) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  for (let i = 0; i < args.length; i++) {
    const k = args[i]!;
    const value = () => {
      const v = args[++i];
      if (v === undefined) throw new Error(`${k} needs a value`);
      return v;
    };
    if (k === '--setting') setting = value();
    else if (k === '--out') out = resolve(value());
    else if (k === '--runs') runs = Number(value());
    else if (k === '--as-built') plan.asBuiltDir = resolve(value());
    else if (k === '--weekly') plan.weekly = list(value()).map((d) => resolve(d));
    else if (k === '--mix-count') plan.mixCount = Number(value());
    else if (k === '--seed') plan.seed = Number(value());
    else if (k === '--max-turns') plan.maxTurns = Number(value());
    else if (k === '--concurrency') plan.concurrency = Number(value());
    else if (k === '--max-run-gbp') plan.capGbp = Number(value());
    else if (k === '--credentials') plan.credentials = value();
    else if (k === '--approve') plan.approve = list(value());
    else if (k === '--judge-model') plan.pins.judge = value();
    else if (k === '--customer-model') plan.pins.customer = value();
    else if (k === '--fake') plan.fake = true;
    else if (k === '--allow-parallel') plan.allowParallel = true;
    else throw new Error(`Unknown argument ${k}`);
  }
  if (!setting) throw new Error('--setting NAME=model names the one change to try');
  // The pins this trial runs under are the ones its model is checked against.
  const pinned = {
    ...env,
    ...(plan.pins.judge ? { [BENCH_PIN_SETTINGS.judge]: plan.pins.judge } : {}),
    ...(plan.pins.customer ? { [BENCH_PIN_SETTINGS.customer]: plan.pins.customer } : {}),
  };
  const trial = parseTrial(setting, pinned);
  if (runs !== null && (!Number.isInteger(runs) || runs < 1))
    throw new Error('--runs is a whole number from 1');
  if (trial.changesReplyModel && runs !== null && runs < REPLY_MODEL_RUNS)
    throw new Error(
      `${trial.setting} changes the model writing customer replies: one run decides nothing, so it plays ${REPLY_MODEL_RUNS} runs or more`,
    );
  if (!Number.isInteger(plan.mixCount) || plan.mixCount < 1)
    throw new Error('--mix-count is a whole number from 1');
  const stamp = new Date().toISOString().replaceAll(':', '-');
  return {
    ...plan,
    trial,
    out: out ?? join(process.cwd(), 'eval-results', `trial-${trial.setting.toLowerCase()}-${stamp}`),
    runs: runs ?? (trial.changesReplyModel ? REPLY_MODEL_RUNS : 1),
    capGbp: plan.capGbp ?? (plan.mixCount * PROJECTED_PENCE_PER_PERSONA) / 100,
  };
}

/** The environment of one side: no model setting but the changed one, and the pins this trial was checked under. */
export function sideEnv(
  plan: TrialPlan,
  changed: boolean,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of Object.values(MODEL_SETTINGS)) delete env[name];
  if (plan.pins.judge) env[BENCH_PIN_SETTINGS.judge] = plan.pins.judge;
  if (plan.pins.customer) env[BENCH_PIN_SETTINGS.customer] = plan.pins.customer;
  if (changed) env[plan.trial.setting] = plan.trial.value;
  return env;
}

const sweepArgs = (plan: TrialPlan, dir: string): string[] => [
  '--mix',
  '--mix-count',
  String(plan.mixCount),
  '--seed',
  String(plan.seed),
  '--max-turns',
  String(plan.maxTurns),
  '--concurrency',
  String(plan.concurrency),
  '--out',
  dir,
  ...(plan.fake ? ['--fake'] : ['--max-run-gbp', String(plan.capGbp)]),
  ...(plan.credentials ? ['--credentials', plan.credentials] : []),
  ...(plan.approve ? ['--approve', plan.approve.join(',')] : []),
  ...(plan.allowParallel ? ['--allow-parallel'] : []),
];

/** Models the calls of a run's `calls-*.json` used, with how many calls each served. */
export function modelsCalled(dir: string): Map<string, number> {
  const used = new Map<string, number>();
  if (!existsSync(dir)) return used;
  for (const f of readdirSync(dir).filter((f) => f.startsWith('calls-') && f.endsWith('.json')))
    for (const c of JSON.parse(readFileSync(join(dir, f), 'utf8')) as { model?: string; error?: string }[])
      if (c.model && !c.error) used.set(c.model, (used.get(c.model) ?? 0) + 1);
  return used;
}

export async function trialMain(
  args = process.argv.slice(2),
  log = console.log,
  run: RunScript = npxTsx,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let plan: TrialPlan;
  try {
    plan = parseTrialArgs(args, env);
  } catch (e) {
    log(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const wanted = currentRunMeta(
    {
      mix: true,
      mixCount: plan.mixCount,
      seed: plan.seed,
      maxTurns: plan.maxTurns,
      approve: plan.approve ?? PRODUCTION_APPROVED,
    },
    sideEnv(plan, false, env),
  );
  let asBuilt = join(plan.out, 'as-built');
  let reuse = false;
  if (plan.asBuiltDir) {
    const why = notTheSameRun(readRunMeta(plan.asBuiltDir), wanted, plan.asBuiltDir);
    if (why) log(`not reusing ${plan.asBuiltDir}: ${why}; the as-built side is played again`);
    else {
      asBuilt = plan.asBuiltDir;
      reuse = true;
      log(`reusing ${asBuilt}: same code, customers and pins`);
    }
  }
  if (!plan.fake) {
    const planned = (reuse ? 0 : 1) + plan.runs;
    const refusal = monthlyBudgetRefusal(spendDir(), Math.round(planned * plan.capGbp * 100));
    if (refusal) {
      log(
        `REFUSED: ${refusal} (${planned} runs of up to £${plan.capGbp} each, of the £${MONTHLY_BUDGET.pence / 100} a month). Nothing was driven.`,
      );
      return EXIT_SPEND;
    }
  }
  mkdirSync(plan.out, { recursive: true });
  const play = async (dir: string, changed: boolean) => {
    log(`playing ${dir} (${changed ? `${plan.trial.setting}=${plan.trial.value}` : 'as built'})`);
    return run('cli.ts', sweepArgs(plan, dir), sideEnv(plan, changed, env));
  };
  const codes: number[] = [];
  if (!reuse) codes.push(await play(asBuilt, false));
  const changedDirs = Array.from({ length: plan.runs }, (_, i) => join(plan.out, `changed-${i + 1}`));
  // A spent cap on any side ends the trial: a half-played side compares nothing.
  for (const dir of changedDirs) {
    if (codes.some((c) => c !== 0)) break;
    codes.push(await play(dir, true));
  }
  if (codes.some((c) => c !== 0)) {
    log(
      `a run ended with code ${codes.find((c) => c !== 0)}; no report was written (runs are resumable in ${plan.out})`,
    );
    return codes.find((c) => c !== 0)!;
  }
  const compare = [
    asBuilt,
    changedDirs[0]!,
    ...(changedDirs.length > 1 ? ['--also', changedDirs.slice(1).join(',')] : []),
    ...(plan.weekly.length ? ['--weekly', plan.weekly.join(',')] : []),
    '--trial',
    `${plan.trial.setting}=${plan.trial.value}`,
  ];
  const report = join(plan.out, 'report.md');
  const code = await run('compare.ts', [...compare, '--write', report], env);
  if (!plan.fake) {
    const unseen = changedDirs.filter((d) => !modelsCalled(d).has(plan.trial.value));
    if (unseen.length) {
      const warning = `WARNING: no call in ${unseen.join(', ')} ran on ${plan.trial.value}: the setting did not take effect, and this is not a trial of it.`;
      log(warning);
      if (existsSync(report)) writeFileSync(report, `${warning}\n\n${readFileSync(report, 'utf8')}`);
      return 1;
    }
  }
  log(`Report: ${report}`);
  return code;
}

if (process.argv[1]?.endsWith('/sweep/trial.ts'))
  trialMain().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.stack : String(error));
      process.exit(1);
    },
  );
