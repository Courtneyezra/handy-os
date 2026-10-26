/**
 * `pnpm evals`: the evaluation harness. One command plays the golden conversations, the messaging
 * sweep and the scoping fixtures, in parallel, and holds them to one scoreboard against the finish
 * line. See ./README.md.
 *
 *   --tier gate            the scripted models: free, deterministic, no lock (the default; CI's gate)
 *   --tier live            the real models under one spend guard, the run lock and the messaging budget
 *   --sets golden,sweep,scoping   which sets to play (default all three)
 *   --only <ids>           ids or prefixes, across the sets (scenarios, personas, fixtures)
 *   --only-failed <scoreboard.json>  only what that run left failing
 *   --concurrency N        conversations played at once (default 8); each keeps its own database
 *   --sweep-limit N        the first N sweep customers (default every one at the gate, the first
 *                          round of 31 live, which carries every twist once)
 *   --max-turns N          a sweep customer's turn bound (default 12)
 *   --out <dir>            where the run goes (default eval-results/harness/<run id>)
 *   --credentials <file>   a 0600 env file the model keys are read from (live)
 *   --langfuse-credentials <file>  a 0600 env file with the LANGFUSE_* keys; the LANGFUSE_* variables
 *                          of the environment are used when it is not given
 *   --max-run-gbp N, --max-day-gbp N   the spend guard's caps (live)
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { enableSpendMeter, modelLayer, type ModelClient } from '@handy-os/agents';
import {
  EVAL_SETS,
  EvalFailure,
  hasModelKey,
  modelKeyEnv,
  type EvalSet,
  type EvalTier,
} from '@handy-os/contracts';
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
import { MESSAGING_BUDGET, messagingSpentPence } from '../conversations/spend';
import { playBatch, PROJECTED_PENCE_PER_PERSONA } from '../conversations/sweep/batch';
import { PERSONAS } from '../conversations/sweep/personas';
import type { PersonaResult } from '../conversations/sweep/play';
import { summarise } from '../conversations/sweep/summary';
import { goldenScenarios, playGolden } from './golden';
import { exportHarnessToLangfuse } from './langfuse';
import { scoreboardMarkdown, scoreRun, type SetRun } from './scoreboard';
import { playScoping, PROJECTED_PENCE_PER_FIXTURE, scopingFixtures } from './scoping';

/** The guard ledger's kind for a harness run; it draws on the captain's messaging budget. */
export const HARNESS_KIND = 'eval-harness';
/** A golden turn's projected cost (scenario 01's live runs measured under 2p a turn, the judge's with it). */
const PROJECTED_PENCE_PER_TURN = 3;
/** The sweep's first round: every twist once (../conversations/sweep/personas.ts). */
export const LIVE_SWEEP_DEFAULT = 31;
const DEFAULT_CONCURRENCY = 8;
const MODEL_KEYS = ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'] as const;
const LANGFUSE_KEYS = ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_BASE_URL'] as const;

export const USAGE =
  'pnpm evals [--tier gate|live] [--sets golden,sweep,scoping] [--only <ids>] [--only-failed <scoreboard.json>] [--concurrency 8] [--sweep-limit N] [--max-turns 12] [--out <dir>] [--credentials <0600 env file>] [--langfuse-credentials <0600 env file>] [--max-run-gbp N] [--max-day-gbp N]';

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
  sweepLimit: number | null;
  maxTurns: number;
  out: string | null;
  credentials: string | null;
  langfuseCredentials: string | null;
  spend: SpendFlags;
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
    sweepLimit: null,
    maxTurns: 12,
    out: null,
    credentials: null,
    langfuseCredentials: null,
    spend: noSpendFlags(),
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
    else if (k === '--sweep-limit') f.sweepLimit = whole('--sweep-limit', 1, 10_000);
    else if (k === '--max-turns') f.maxTurns = whole('--max-turns', 1, 30);
    else if (k === '--out') f.out = resolve(value());
    else if (k === '--credentials') f.credentials = value();
    else if (k === '--langfuse-credentials') f.langfuseCredentials = value();
    else throw new Error(`Unknown argument ${k}. ${USAGE}`);
  }
  if (f.tier === 'gate' && (f.credentials || f.spend.maxRunGbp))
    throw new Error('the gate tier calls no model: --credentials and --max-run-gbp are for --tier live');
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

export async function harnessMain(
  args = process.argv.slice(2),
  runtime: HarnessRuntime = {},
): Promise<number> {
  const log = runtime.log ?? console.log;
  const env = runtime.env ?? process.env;
  const flags = parseHarnessFlags(args);
  const live = flags.tier === 'live';
  const runId = `harness-${flags.tier}-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
  const out = flags.out ?? join(process.cwd(), 'eval-results', 'harness', runId);
  mkdirSync(out, { recursive: true });
  const startedAt = new Date().toISOString();
  const started = Date.now();

  // What to play: each set's ids, narrowed by --only and --only-failed.
  const failed = flags.onlyFailed ? failedIn(flags.onlyFailed) : null;
  const pick = (set: EvalSet, id: string) =>
    (!flags.only.length || flags.only.some((o) => id.startsWith(o))) && (!failed || failed[set].includes(id));
  const wants = (set: EvalSet) => flags.sets.includes(set) && (!failed || failed[set].length > 0);
  const scenarios = wants('golden') ? goldenScenarios([]).filter((s) => pick('golden', s.id)) : [];
  const personas = wants('sweep')
    ? PERSONAS.filter((p) => pick('sweep', p.id)).slice(
        0,
        flags.sweepLimit ?? (live ? LIVE_SWEEP_DEFAULT : PERSONAS.length),
      )
    : [];
  const fixtures = wants('scoping') ? scopingFixtures([]).fixtures.filter((f) => pick('scoping', f.id)) : [];
  if (!scenarios.length && !personas.length && !fixtures.length) {
    log('Nothing to play: no scenario, customer or fixture matches.');
    return failed ? 0 : 1;
  }

  // The models: scripted at the gate, the model layer live.
  let inner: ModelClient | null = null;
  if (live) {
    if (runtime.client) inner = runtime.client;
    else {
      if (flags.credentials) Object.assign(process.env, readKeys(flags.credentials, MODEL_KEYS));
      if (!hasModelKey(process.env)) {
        log(`REFUSED: no model credential configured (${modelKeyEnv(process.env)}); no model was called`);
        return 1;
      }
      inner = modelLayer();
    }
  }

  const turns = (scenarios.filter((s) => !('invalid' in s)) as Scenario[])
    .filter((s) => !s.pending_captain && !notRunnable(s, unbuildable))
    .flatMap(pathsOf)
    .reduce((n, path) => n + path.turns.length, 0);
  const projectedPence = live
    ? turns * PROJECTED_PENCE_PER_TURN +
      personas.length * PROJECTED_PENCE_PER_PERSONA +
      fixtures.length * PROJECTED_PENCE_PER_FIXTURE
    : 0;
  const spend: SpendFlags = { ...flags.spend, maxRunGbp: flags.spend.maxRunGbp ?? (live ? 5 : null) };
  const capPence = Math.round((spend.maxRunGbp ?? 5) * 100);
  if (live) {
    const spent = messagingSpentPence(runtime.ledgerDir ?? spendDir());
    log(
      `messaging budget: ${gbp(spent)} of ${gbp(MESSAGING_BUDGET.pence)} spent since ${MESSAGING_BUDGET.since}`,
    );
    if (spent + capPence > MESSAGING_BUDGET.pence) {
      log(
        `REFUSED: the messaging budget has ${gbp(MESSAGING_BUDGET.pence - spent)} left, less than this run's ${gbp(capPence)} cap. Nothing was driven.`,
      );
      return EXIT_SPEND;
    }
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
    `${runId}: ${flags.tier}; ${scenarios.length} scenarios, ${personas.length} customers, ${fixtures.length} fixtures; ${flags.concurrency} at once`,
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

  // The conversations share the concurrency between them; the scoping fixtures need no database.
  const goldenLanes = personas.length ? Math.max(1, Math.ceil(flags.concurrency / 2)) : flags.concurrency;
  const sweepLanes = scenarios.length ? Math.max(1, flags.concurrency - goldenLanes) : flags.concurrency;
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
          out: dir,
          capPence,
          open,
          log,
        }),
      );
      return {
        results: value.results,
        status: value.report.status === 'spend_stopped' ? 'spend_stopped' : undefined,
        note: value.report.error,
        spentPence: value.results.reduce((s, r) => s + r.spentPence, 0),
        durationMs,
      };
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
        status: guard.add(0).stop ? 'spend_stopped' : undefined,
        note: value.halted,
        spentPence: results.reduce((s, r) => s + r.spentPence.total, 0),
        durationMs,
      };
    } catch (error) {
      return { results: [], status: 'error', note: errored(error), spentPence: 0, durationMs: 0 };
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

  const { board, failures } = scoreRun({
    runId,
    tier: flags.tier,
    startedAt,
    endedAt: new Date().toISOString(),
    commit: commitOf(),
    golden,
    sweep,
    scoping,
    unplayable: FAKE_UNPLAYABLE,
  });
  writeFileSync(join(out, 'scoreboard.json'), JSON.stringify(board, null, 2) + '\n');
  writeFileSync(
    join(out, 'scoreboard.md'),
    scoreboardMarkdown(board, {
      golden: golden ? 'golden/report.md' : '',
      sweep: sweep ? 'sweep/summary.md' : '',
      scoping: scoping ? 'scoping/scoping.report.json' : '',
    }),
  );
  writeFileSync(join(out, 'failures.json'), JSON.stringify(failures, null, 2) + '\n');

  const langfuseEnv = flags.langfuseCredentials ? readKeys(flags.langfuseCredentials, LANGFUSE_KEYS) : env;
  if (langfuseEnv.LANGFUSE_PUBLIC_KEY)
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
      log(`Langfuse: not sent (${errored(error)})`);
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
