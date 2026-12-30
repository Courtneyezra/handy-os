/**
 * `pnpm evals`: the evaluation harness. One command plays the golden conversations, the messaging
 * sweep and the scoping fixtures, in parallel, and holds them to one scoreboard against the finish
 * line. See ./README.md.
 *
 *   --tier gate            the scripted models: free, deterministic, no lock (the default; CI's gate)
 *   --tier live            the real models under one spend guard and the run lock
 *   --sets golden,sweep,scoping   which sets to play (default all three)
 *   --only <ids>           ids or prefixes, across the sets (scenarios, personas, fixtures)
 *   --only-failed <scoreboard.json>  only what that run left failing
 *   --concurrency N        conversations played at once (default 8); each keeps its own database
 *   --repeat N             play each selected golden scenario N times (1 to 10, default 1); it
 *                          passes only when all N plays pass, and the scoreboard carries the count
 *   --sweep-limit N        the first N sweep customers (default every one at the gate, the first
 *                          round of 31 live, which carries every twist once)
 *   --max-turns N          a sweep customer's turn bound (default 12)
 *   --out <dir>            where the run goes (default eval-results/harness/<run id>)
 *   --credentials <file>   a 0600 env file the model keys are read from (live)
 *   --langfuse-credentials <file>  a 0600 env file with the LANGFUSE_* keys; the LANGFUSE_* variables
 *                          of the environment are used when it is not given
 *   --max-run-gbp N, --max-day-gbp N   the spend guard's caps (live)
 *   --shard K/N            the gate split across N jobs: this one plays the K-th part of each set,
 *                          and sends nothing to Langfuse (the merge does)
 *   --merge <dir>          one scoreboard from the shards' runs: <dir>/results.json, or each of its
 *                          subdirectories' (as CI downloads the shards' artifacts); every part of
 *                          the split must be there
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { enableSpendMeter, modelLayer, type ModelClient } from '@handy-os/agents';
import { EVAL_SETS, EvalFailure, type EvalSet, type EvalTier } from '@handy-os/contracts';
import {
  beginGuard,
  EXIT_SPEND,
  gbp,
  noSpendFlags,
  spendDir,
  takeSpendFlag,
  type CaseReport,
  type SpendFlags,
} from '@handy-os/evals';
import { z } from 'zod';
import { FAKE_UNPLAYABLE } from '../conversations/fake';
import type { Play } from '../conversations/harness';
import { unbuildable } from '../conversations/history';
import { pathsOf, type ScenarioResult } from '../conversations/run';
import { notRunnable, type Scenario } from '../conversations/scenario';
import { MESSAGING_BUDGET, messagingSpentPence, monthlyBudgetRefusal } from '../conversations/spend';
import { playBatch, PROJECTED_PENCE_PER_PERSONA } from '../conversations/sweep/batch';
import { PERSONAS } from '../conversations/sweep/personas';
import type { PersonaResult } from '../conversations/sweep/play';
import { summarise } from '../conversations/sweep/summary';
import { goldenScenarios, playGolden } from './golden';
import { exportHarnessToLangfuse } from './langfuse';
import { scoreboardMarkdown, scoreRun, type BoardInput, type SetRun } from './scoreboard';
import { playScoping, PROJECTED_PENCE_PER_FIXTURE, scopingFixtures } from './scoping';

/** The guard ledger's kind for a harness run, counted among the messaging runs. */
export const HARNESS_KIND = 'eval-harness';
/** A golden turn's projected cost (scenario 01's live runs measured under 2p a turn, the judge's with it). */
const PROJECTED_PENCE_PER_TURN = 3;
/** The sweep's first round: every twist once (../conversations/sweep/personas.ts). */
export const LIVE_SWEEP_DEFAULT = 31;
const DEFAULT_CONCURRENCY = 8;
/** How long a golden turn and a sweep customer take to play, measured at the gate; to share the lanes. */
const SECONDS_PER_TURN = 5;
const SECONDS_PER_CUSTOMER = 16;
const MODEL_KEYS = ['OPENROUTER_API_KEY'] as const;
const LANGFUSE_KEYS = ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_BASE_URL'] as const;

export const USAGE =
  'pnpm evals [--tier gate|live] [--sets golden,sweep,scoping] [--only <ids>] [--only-failed <scoreboard.json>] [--concurrency 8] [--repeat N] [--sweep-limit N] [--max-turns 12] [--out <dir>] [--credentials <0600 env file>] [--langfuse-credentials <0600 env file>] [--max-run-gbp N] [--max-day-gbp N] [--shard K/N] | pnpm evals --merge <dir> [--out <dir>] [--langfuse-credentials <0600 env file>]';
/** Each run's sets, as the merge reads them back. */
export const RESULTS_FILE = 'results.json';

/** Only the named keys from a 0600 env file; nothing else in it enters the process, and none is printed. */
function readKeys(path: string, names: readonly string[]): NodeJS.ProcessEnv {
  if ((statSync(path).mode & 0o777) !== 0o600) throw new Error(`${path} must have mode 0600`);
  const env = parseEnv(readFileSync(path, 'utf8'));
  return Object.fromEntries(names.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
}

export interface HarnessFlags {
  tier: EvalTier;
  sets: EvalSet[];
  only: string[];
  onlyFailed: string | null;
  concurrency: number;
  repeat: number;
  sweepLimit: number | null;
  maxTurns: number;
  out: string | null;
  credentials: string | null;
  langfuseCredentials: string | null;
  spend: SpendFlags;
  shard: Shard | null;
  merge: string | null;
}

/** One of the parts a gate run is split into, `k` of `n`, counted from 1. */
export interface Shard {
  k: number;
  n: number;
}

const list = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export function parseHarnessFlags(args: readonly string[]): HarnessFlags {
  const f: HarnessFlags = {
    tier: 'gate',
    sets: [...EVAL_SETS],
    only: [],
    onlyFailed: null,
    concurrency: DEFAULT_CONCURRENCY,
    repeat: 1,
    sweepLimit: null,
    maxTurns: 12,
    out: null,
    credentials: null,
    langfuseCredentials: null,
    spend: noSpendFlags(),
    shard: null,
    merge: null,
  };
  for (let i = 0; i < args.length; i++) {
    const k = args[i]!;
    const value = () => {
      const v = args[++i];
      if (v === undefined) throw new Error(`${k} needs a value. ${USAGE}`);
      return v;
    };
    const whole = (name: string, min: number, max: number) => {
      const n = Number(value());
      if (!Number.isInteger(n) || n < min || n > max)
        throw new Error(`${name} is a whole number from ${min} to ${max}`);
      return n;
    };
    if ((k === '--max-run-gbp' || k === '--max-day-gbp') && takeSpendFlag(k, value, f.spend)) continue;
    if (k === '--tier') {
      const t = value();
      if (t !== 'gate' && t !== 'live') throw new Error(`--tier is gate or live. ${USAGE}`);
      f.tier = t;
    } else if (k === '--sets') {
      const sets = list(value());
      const unknown = sets.filter((s) => !(EVAL_SETS as readonly string[]).includes(s));
      if (unknown.length || !sets.length) throw new Error(`--sets takes ${EVAL_SETS.join(', ')}`);
      f.sets = sets as EvalSet[];
    } else if (k === '--only') f.only = list(value());
    else if (k === '--only-failed') f.onlyFailed = value();
    else if (k === '--concurrency') f.concurrency = whole('--concurrency', 1, 16);
    else if (k === '--repeat') f.repeat = whole('--repeat', 1, 10);
    else if (k === '--sweep-limit') f.sweepLimit = whole('--sweep-limit', 1, 10_000);
    else if (k === '--max-turns') f.maxTurns = whole('--max-turns', 1, 30);
    else if (k === '--out') f.out = resolve(value());
    else if (k === '--credentials') f.credentials = value();
    else if (k === '--langfuse-credentials') f.langfuseCredentials = value();
    else if (k === '--shard') {
      const m = /^(\d+)\/(\d+)$/.exec(value());
      const [part, of] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
      if (!(of >= 1 && of <= 32 && part >= 1 && part <= of))
        throw new Error('--shard is K/N, a part K of N, from 1/1 to 32/32');
      f.shard = { k: part, n: of };
    } else if (k === '--merge') f.merge = resolve(value());
    else throw new Error(`Unknown argument ${k}. ${USAGE}`);
  }
  if (f.tier === 'gate' && (f.credentials || f.spend.maxRunGbp))
    throw new Error('the gate tier calls no model: --credentials and --max-run-gbp are for --tier live');
  // A live run is one spend guard and one lock; it is not split.
  if (f.shard && f.tier === 'live') throw new Error('--shard splits the gate; a live run is one guarded run');
  if (
    f.merge &&
    args.some((a) => a.startsWith('--') && !['--merge', '--out', '--langfuse-credentials'].includes(a))
  )
    throw new Error('--merge takes only --out and --langfuse-credentials beside it');
  return f;
}

/** What an earlier run left failing, by set: read from the `failures.json` beside its scoreboard. */
export function failedIn(scoreboardPath: string): Record<EvalSet, string[]> {
  const failures = z
    .array(EvalFailure)
    .parse(JSON.parse(readFileSync(join(resolve(scoreboardPath), '..', 'failures.json'), 'utf8')));
  return Object.fromEntries(
    EVAL_SETS.map((set) => [set, failures.filter((f) => f.set === set).map((f) => f.id)]),
  ) as Record<EvalSet, string[]>;
}

/**
 * The k-th of n parts of a list, balanced by weight (the heaviest first, each to the lightest part so
 * far), the same on every machine, so the n parts are the whole list once.
 */
export function shardOf<T>(items: readonly T[], weight: (item: T) => number, shard: Shard): T[] {
  const loads = Array.from({ length: shard.n }, () => 0);
  const mine = new Set<number>();
  const order = items.map((item, i) => ({ i, w: weight(item) })).sort((a, b) => b.w - a.w || a.i - b.i);
  for (const { i, w } of order) {
    const part = loads.indexOf(Math.min(...loads));
    loads[part]! += w;
    if (part === shard.k - 1) mine.add(i);
  }
  return items.filter((_, i) => mine.has(i));
}

/** A run's sets as it played them, written beside its scoreboard. */
export interface RunResults {
  version: 1;
  runId: string;
  tier: EvalTier;
  startedAt: string;
  endedAt: string;
  commit: string | null;
  shard: Shard | null;
  golden: SetRun<ScenarioResult> | null;
  sweep: SetRun<PersonaResult> | null;
  scoping: SetRun<CaseReport> | null;
}

const STATUS_WEIGHT = ['error', 'refused', 'spend_stopped'] as const;

function mergeSet<T extends { id: string }>(runs: (SetRun<T> | null)[]): SetRun<T> | null {
  const played = runs.filter((r): r is SetRun<T> => r !== null);
  if (!played.length) return null;
  const notes = played.flatMap((r) => (r.note ? [r.note] : []));
  return {
    results: played.flatMap((r) => r.results),
    selectedIds: played.flatMap((r) => r.selectedIds ?? r.results.map((item) => item.id)),
    status: STATUS_WEIGHT.find((w) => played.some((r) => r.status === w)),
    note: notes.length ? notes.join('; ') : null,
    spentPence: played.reduce((n, r) => n + r.spentPence, 0),
    durationMs: Math.max(...played.map((r) => r.durationMs)),
  };
}

/** The shards of one split run as one run; refused unless every part of the split is there once. */
export function mergeRuns(runs: RunResults[], runId: string, commit: string | null): BoardInput {
  if (!runs.length) throw new Error('nothing to merge: no results.json found');
  const tier = runs[0]!.tier;
  if (runs.some((r) => r.tier !== tier)) throw new Error('the runs to merge are not all one tier');
  const n = runs[0]!.shard?.n ?? 1;
  // A run that was not split is the one part of one.
  const parts = runs.map((r) => (r.shard ? (r.shard.n === n ? r.shard.k : 0) : 1)).sort((a, b) => a - b);
  if (parts.join() !== Array.from({ length: n }, (_, i) => i + 1).join())
    throw new Error(`the merge needs each of the ${n} parts once; it has ${parts.join(', ') || 'none'}`);
  return {
    runId,
    tier,
    startedAt: runs.map((r) => r.startedAt).sort()[0]!,
    endedAt: runs
      .map((r) => r.endedAt)
      .sort()
      .at(-1)!,
    commit: commit ?? runs[0]!.commit,
    golden: mergeSet(runs.map((r) => r.golden)),
    sweep: mergeSet(runs.map((r) => r.sweep)),
    scoping: mergeSet(runs.map((r) => r.scoping)),
    unplayable: FAKE_UNPLAYABLE,
  };
}

function readRuns(dir: string): RunResults[] {
  const own = join(dir, RESULTS_FILE);
  const files = existsSync(own)
    ? [own]
    : readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, RESULTS_FILE)))
        .map((d) => join(dir, d.name, RESULTS_FILE));
  return files.map((f) => {
    const run = JSON.parse(readFileSync(f, 'utf8')) as RunResults;
    if (run.version !== 1) throw new Error(`${f} is not a harness run's results`);
    return run;
  });
}

function commitOf(): string | null {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export interface HarnessRuntime {
  /** In place of the model layer, for the harness's own tests. */
  client?: ModelClient;
  guardDir?: string;
  ledgerDir?: string;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}

export function goldenSetRun(
  value: Awaited<ReturnType<typeof playGolden>>,
  selected: readonly { id: string }[],
  durationMs: number,
): SetRun<ScenarioResult> {
  const ids = new Set(value.results.map((r) => r.id));
  const missing = value.results.length !== selected.length || selected.some((s) => !ids.has(s.id));
  return {
    results: value.results,
    selectedIds: selected.map((s) => s.id),
    status:
      value.report.error !== null || missing
        ? 'error'
        : value.report.status === 'spend_stopped'
          ? 'spend_stopped'
          : undefined,
    note: value.report.error ?? (missing ? 'selected scenarios did not all produce results' : null),
    spentPence: value.report.spentPence,
    durationMs,
  };
}

export function harnessModelClient() {
  return modelLayer({}, { ...process.env, ANTHROPIC_API_KEY: undefined });
}

export async function harnessMain(
  args = process.argv.slice(2),
  runtime: HarnessRuntime = {},
): Promise<number> {
  const log = runtime.log ?? console.log;
  const env = runtime.env ?? process.env;
  const flags = parseHarnessFlags(args);
  const started = Date.now();
  const newRunId = (tier: EvalTier) =>
    `harness-${tier}-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;

  if (flags.merge) {
    const runs = readRuns(flags.merge);
    const input = mergeRuns(runs, newRunId(runs[0]?.tier ?? 'gate'), commitOf());
    log(`${input.runId}: ${runs.length} part${runs.length === 1 ? '' : 's'} merged from ${flags.merge}`);
    const out = flags.out ?? join(process.cwd(), 'eval-results', 'harness', input.runId);
    return finishRun(input, out, flags, env, log, started);
  }

  const live = flags.tier === 'live';
  if (live && (env.HANDY_MODELS_DIRECT || process.env.HANDY_MODELS_DIRECT)) {
    log('REFUSED: live harness requires OpenRouter; HANDY_MODELS_DIRECT is forbidden');
    return 1;
  }
  const runId = newRunId(flags.tier);
  const out = flags.out ?? join(process.cwd(), 'eval-results', 'harness', runId);
  mkdirSync(out, { recursive: true });
  const startedAt = new Date().toISOString();

  // What to play: each set's ids, narrowed by --only and --only-failed.
  const failed = flags.onlyFailed ? failedIn(flags.onlyFailed) : null;
  const pick = (set: EvalSet, id: string) =>
    (!flags.only.length || flags.only.some((o) => id.startsWith(o))) && (!failed || failed[set].includes(id));
  const wants = (set: EvalSet) => flags.sets.includes(set) && (!failed || failed[set].length > 0);
  const part = <T>(items: T[], weight: (item: T) => number) =>
    flags.shard ? shardOf(items, weight, flags.shard) : items;
  const scenarios = part(
    wants('golden') ? goldenScenarios([]).filter((s) => pick('golden', s.id)) : [],
    goldenWeight,
  );
  const personas = part(
    wants('sweep')
      ? PERSONAS.filter((p) => pick('sweep', p.id)).slice(
          0,
          flags.sweepLimit ?? (live ? LIVE_SWEEP_DEFAULT : PERSONAS.length),
        )
      : [],
    () => 1,
  );
  const fixtures = part(
    wants('scoping') ? scopingFixtures([]).fixtures.filter((f) => pick('scoping', f.id)) : [],
    () => 1,
  );
  if (!scenarios.length && !personas.length && !fixtures.length) {
    log('Nothing to play: no scenario, customer or fixture matches.');
    if (!flags.shard) return failed ? 0 : 1;
    // A part with nothing in it is still a part the merge counts.
    writeResults(out, {
      version: 1,
      runId,
      tier: flags.tier,
      startedAt,
      endedAt: new Date().toISOString(),
      commit: commitOf(),
      shard: flags.shard,
      golden: null,
      sweep: null,
      scoping: null,
    });
    return 0;
  }

  // The models: scripted at the gate, the model layer live.
  let inner: ModelClient | null = null;
  if (live) {
    if (runtime.client) inner = runtime.client;
    else {
      if (flags.credentials) Object.assign(process.env, readKeys(flags.credentials, MODEL_KEYS));
      if (!process.env.OPENROUTER_API_KEY) {
        log(`REFUSED: no model credential configured (OPENROUTER_API_KEY); no model was called`);
        return 1;
      }
      inner = harnessModelClient();
    }
  }

  const turns = (scenarios.filter((s) => !('invalid' in s)) as Scenario[])
    .filter((s) => !s.pending_captain && !notRunnable(s, unbuildable))
    .flatMap(pathsOf)
    .reduce((n, path) => n + path.turns.length, 0);
  const projectedPence = live
    ? turns * flags.repeat * PROJECTED_PENCE_PER_TURN +
      personas.length * PROJECTED_PENCE_PER_PERSONA +
      fixtures.length * PROJECTED_PENCE_PER_FIXTURE
    : 0;
  const spend: SpendFlags = { ...flags.spend, maxRunGbp: flags.spend.maxRunGbp ?? (live ? 5 : null) };
  const capPence = Math.round((spend.maxRunGbp ?? 5) * 100);
  // No total budget since 29 Oct 2026 (`MESSAGING_BUDGET`): what the messaging runs have spent is logged.
  if (live)
    log(
      `messaging runs: ${gbp(messagingSpentPence(runtime.ledgerDir ?? spendDir()))} spent since ${MESSAGING_BUDGET.since}`,
    );
  const overBudget = live ? monthlyBudgetRefusal(runtime.ledgerDir ?? spendDir(), capPence) : null;
  if (overBudget) {
    log(`REFUSED: ${overBudget}. Nothing was driven; lower --max-run-gbp or wait for next month.`);
    return EXIT_SPEND;
  }
  // The gate books nothing on the machine: its guard keeps a private ledger and lock.
  const privateDir = live || runtime.guardDir ? null : mkdtempSync(join(tmpdir(), 'harness-gate-'));
  const guard = beginGuard({
    runId,
    kind: HARNESS_KIND,
    projectedPence,
    flags: spend,
    dir: runtime.guardDir ?? privateDir ?? undefined,
    log,
  });
  if (!guard) {
    if (privateDir) rmSync(privateDir, { recursive: true, force: true });
    log('REFUSED: the spend guard refused the run (see above); narrow it with --only or --sweep-limit');
    return EXIT_SPEND;
  }
  enableSpendMeter();
  log(
    `${runId}: ${flags.tier}${flags.shard ? `, part ${flags.shard.k} of ${flags.shard.n}` : ''}; ${scenarios.length} scenarios, ${personas.length} customers, ${fixtures.length} fixtures; ${flags.concurrency} at once`,
  );

  const open = new Set<Play>();
  const stop = (signal: string) => {
    guard.finish(`interrupted (${signal})`);
    void Promise.allSettled([...open].map((play) => play.close())).finally(() => process.exit(130));
  };
  const onInt = () => stop('SIGINT');
  const onTerm = () => stop('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);

  // The conversations share the concurrency between them, by how long each set takes to play (at the
  // gate a golden turn takes about 5s, a sweep customer about 16s); the scoping fixtures need no
  // database.
  const goldenWork = turns * flags.repeat * SECONDS_PER_TURN;
  const sweepWork = personas.length * SECONDS_PER_CUSTOMER;
  const goldenLanes = !personas.length
    ? flags.concurrency
    : !scenarios.length
      ? 0
      : Math.min(
          Math.max(1, Math.round((flags.concurrency * goldenWork) / (goldenWork + sweepWork))),
          Math.max(1, flags.concurrency - 1),
        );
  const sweepLanes = Math.max(1, flags.concurrency - goldenLanes);
  const timed = async <T>(run: () => Promise<T>) => {
    const t = Date.now();
    const value = await run();
    return { value, durationMs: Date.now() - t };
  };
  const errored = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const goldenRun = async (): Promise<SetRun<ScenarioResult> | null> => {
    if (!scenarios.length) return null;
    const dir = join(out, 'golden');
    mkdirSync(dir, { recursive: true });
    try {
      const { value, durationMs } = await timed(() =>
        playGolden({
          runId: `${runId}-golden`,
          guard,
          inner,
          only: scenarios.map((s) => s.id),
          concurrency: goldenLanes,
          repeat: flags.repeat,
          out: dir,
          capPence,
          open,
          log,
        }),
      );
      return goldenSetRun(value, scenarios, durationMs);
    } catch (error) {
      return { results: [], status: 'error', note: errored(error), spentPence: 0, durationMs: 0 };
    }
  };
  const sweepRun = async (): Promise<SetRun<PersonaResult> | null> => {
    if (!personas.length) return null;
    const dir = join(out, 'sweep');
    const personaDir = join(dir, 'personas');
    mkdirSync(personaDir, { recursive: true });
    const calls: Parameters<typeof playBatch>[0]['calls'] = [];
    try {
      const { value, durationMs } = await timed(() =>
        playBatch({
          chosen: personas,
          guard,
          inner,
          concurrency: sweepLanes,
          maxTurns: flags.maxTurns,
          capPence,
          personaDir,
          calls,
          callsFile: join(dir, 'calls.json'),
          open,
          log,
        }),
      );
      const results = personas.flatMap((p) => {
        try {
          return [JSON.parse(readFileSync(join(personaDir, `${p.id}.json`), 'utf8')) as PersonaResult];
        } catch {
          return [];
        }
      });
      const summary = summarise(results);
      writeFileSync(join(dir, 'summary.md'), summary.markdown);
      writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary.json, null, 2) + '\n');
      return {
        results,
        status: value.halted ? 'spend_stopped' : results.length !== personas.length ? 'error' : undefined,
        note: value.halted,
        spentPence: calls.reduce((s, r) => s + (r.costPence ?? 0), 0),
        durationMs,
      };
    } catch (error) {
      return {
        results: [],
        status: 'error',
        note: errored(error),
        spentPence: calls.reduce((s, r) => s + (r.costPence ?? 0), 0),
        durationMs: 0,
      };
    }
  };
  const scopingRun = async (): Promise<SetRun<CaseReport> | null> => {
    if (!fixtures.length) return null;
    const dir = join(out, 'scoping');
    mkdirSync(dir, { recursive: true });
    try {
      const { value, durationMs } = await timed(() =>
        playScoping({ guard, inner, only: fixtures.map((f) => f.id), concurrency: 4, log }),
      );
      writeFileSync(join(dir, 'scoping.report.json'), JSON.stringify(value.cases, null, 2) + '\n');
      return {
        results: value.cases,
        status: value.stopped ? 'spend_stopped' : undefined,
        note: value.stopped,
        spentPence: value.cases.reduce((s, c) => s + c.trials.reduce((t, r) => t + r.spentPence, 0), 0),
        durationMs,
      };
    } catch (error) {
      return { results: [], status: 'error', note: errored(error), spentPence: 0, durationMs: 0 };
    }
  };

  let golden: SetRun<ScenarioResult> | null;
  let sweep: SetRun<PersonaResult> | null;
  let scoping: SetRun<CaseReport> | null;
  try {
    [golden, sweep, scoping] = await Promise.all([goldenRun(), sweepRun(), scopingRun()]);
  } finally {
    guard.finish(guard.add(0).stop ? 'spend_stopped' : 'done');
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
    if (privateDir) rmSync(privateDir, { recursive: true, force: true });
  }

  if (golden) golden.selectedIds = scenarios.map((s) => s.id);
  if (sweep) sweep.selectedIds = personas.map((p) => p.id);
  if (scoping) scoping.selectedIds = fixtures.map((f) => f.id);

  const results: RunResults = {
    version: 1,
    runId,
    tier: flags.tier,
    startedAt,
    endedAt: new Date().toISOString(),
    commit: commitOf(),
    shard: flags.shard,
    golden,
    sweep,
    scoping,
  };
  writeResults(out, results);
  return finishRun({ ...results, unplayable: FAKE_UNPLAYABLE }, out, flags, env, log, started);
}

/** A golden scenario's weight in a split: the turns of its paths, as playing them takes. */
const goldenWeight = (s: Scenario | { id: string; invalid: string }) =>
  'invalid' in s || s.pending_captain ? 1 : pathsOf(s).reduce((n, p) => n + p.turns.length, 0);

function writeResults(out: string, results: RunResults) {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, RESULTS_FILE), JSON.stringify(results) + '\n');
}

/** Score a run, write its scoreboard, send it to Langfuse (unless it is one part of a split) and say how it went. */
async function finishRun(
  input: BoardInput,
  out: string,
  flags: HarnessFlags,
  env: NodeJS.ProcessEnv,
  log: (line: string) => void,
  started: number,
): Promise<number> {
  mkdirSync(out, { recursive: true });
  const { board, failures } = scoreRun(input);
  const { golden, sweep, scoping } = input;
  writeFileSync(join(out, 'scoreboard.json'), JSON.stringify(board, null, 2) + '\n');
  writeFileSync(
    join(out, 'scoreboard.md'),
    scoreboardMarkdown(board, {
      golden: golden && !flags.merge ? 'golden/report.md' : '',
      sweep: sweep && !flags.merge ? 'sweep/summary.md' : '',
      scoping: scoping && !flags.merge ? 'scoping/scoping.report.json' : '',
    }),
  );
  writeFileSync(join(out, 'failures.json'), JSON.stringify(failures, null, 2) + '\n');

  const langfuseEnv = flags.langfuseCredentials ? readKeys(flags.langfuseCredentials, LANGFUSE_KEYS) : env;
  if (flags.shard) log('Langfuse: one part of a split run; the merged run is what is sent');
  else if (langfuseEnv.LANGFUSE_PUBLIC_KEY)
    try {
      log(
        await exportHarnessToLangfuse(
          board,
          {
            golden: golden?.results ?? [],
            sweep: sweep?.results ?? [],
            scoping: scoping?.results ?? [],
          },
          langfuseEnv,
        ),
      );
    } catch (error) {
      log(`Langfuse: not sent (${error instanceof Error ? error.message : String(error)})`);
    }
  else log('Langfuse: not configured; the scoreboard is kept locally');

  log('');
  log(scoreboardMarkdown(board));
  log(`Scoreboard: ${join(out, 'scoreboard.md')} (${Math.round((Date.now() - started) / 1000)}s)`);
  return board.sets.some((s) => s.status === 'spend_stopped' || s.status === 'refused')
    ? EXIT_SPEND
    : board.pass
      ? 0
      : 1;
}

// Exit explicitly: embedded-postgres's exit hook would otherwise end the process with 0.
if (process.argv[1]?.endsWith('/harness/cli.ts'))
  harnessMain().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
