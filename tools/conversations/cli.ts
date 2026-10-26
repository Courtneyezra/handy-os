/**
 * `pnpm conversations`: play the golden conversations through the production desk path and check
 * each reply. See ./README.md.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { enableSpendMeter, modelLayer, type ModelClient } from '@handy-os/agents';
import { hasModelKey, modelKeyEnv } from '@handy-os/contracts';
import {
  beginGuard,
  EXIT_SPEND,
  gbp,
  noSpendFlags,
  spendDir,
  takeSpendFlag,
  type SpendFlags,
} from '@handy-os/evals';
import { scriptedClient } from './fake';
import { unbuildable } from './history';
import type { Play } from './harness';
import { markdown, runTiers, summaryTable, type RunReport } from './report';
import { outsideGate, runScenario, pathsOf, tally } from './run';
import {
  loadScenarios,
  notRunnable,
  parseSettingsFlag,
  SCENARIOS_DIR,
  underSettings,
  type Scenario,
  type Turn,
} from './scenario';
import {
  CONVERSATIONS_KIND,
  guardedClient,
  MESSAGING_BUDGET,
  messagingSpentPence,
  messagingSpendFlags,
  type CallRecord,
} from './spend';

/** The default hard cap on one run, in pounds. */
export const DEFAULT_RUN_CAP_GBP = 1.5;
/**
 * The estimate a live run is refused on before it starts, per turn played (a branch's replayed turns
 * included): scenario 01's live runs measured under 2p a turn, the judge's call with it.
 */
export const PROJECTED_PENCE_PER_TURN = 3;
const CREDENTIAL_KEYS = ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'];

/** Load only the model keys from a 0600 env file; nothing else in it enters the process. */
function loadCredentials(path: string): void {
  if ((statSync(path).mode & 0o777) !== 0o600) throw new Error('the credentials file must have mode 0600');
  const env = parseEnv(readFileSync(path, 'utf8'));
  for (const name of CREDENTIAL_KEYS) if (env[name]) process.env[name] = env[name];
}

/** For the runner's own tests: scripted models in place of the scripted --fake ones, and private directories. */
export interface ConversationsRuntime {
  client?: ModelClient;
  beforeTurn?: (turn: Turn) => void;
  guardDir?: string;
  ledgerDir?: string;
  outputRoot?: string;
  log?: (line: string) => void;
}

export const USAGE = `pnpm conversations [--only 01,02] [--dir <scenarios>] [--fake] [--max-run-gbp 1.5] [--max-day-gbp <n>] [--credentials <0600 env file>] [--settings key=value,...]`;

export async function conversationsMain(
  args = process.argv.slice(2),
  runtime: ConversationsRuntime = {},
): Promise<number> {
  const log = runtime.log ?? console.log;
  const flags: SpendFlags = { ...noSpendFlags(), maxRunGbp: DEFAULT_RUN_CAP_GBP };
  let only: string[] = [];
  let dir = SCENARIOS_DIR;
  let fake = false;
  let credentials: string | null = null;
  let settings: ReturnType<typeof parseSettingsFlag> | null = null;
  for (let i = 0; i < args.length; i++) {
    const k = args[i]!;
    const value = () => {
      const v = args[++i];
      if (v === undefined) throw new Error(`${k} needs a value. ${USAGE}`);
      return v;
    };
    if ((k === '--max-run-gbp' || k === '--max-day-gbp') && takeSpendFlag(k, value, flags)) continue;
    if (k === '--only')
      only = value()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    else if (k === '--dir') dir = resolve(value());
    else if (k === '--fake') fake = true;
    else if (k === '--credentials') credentials = value();
    else if (k === '--settings') settings = parseSettingsFlag(value());
    else throw new Error(`Unknown argument ${k}. ${USAGE}`);
  }
  // A settings change replays the scenarios that depend on what changed, under the new values.
  const read = loadScenarios(dir, only);
  const loaded = settings
    ? [
        ...read.filter((s) => 'invalid' in s),
        ...underSettings(
          read.filter((s): s is Scenario => !('invalid' in s)),
          settings,
        ),
      ]
    : read;
  const scenarios = loaded.filter((s): s is Scenario => !('invalid' in s));
  if (!loaded.length) {
    log(
      `No scenario in ${dir}${only.length ? ` matches --only ${only.join(',')}` : ''}${settings ? ' depends on those settings' : ''}.`,
    );
    return 1;
  }
  const capPence = Math.round(flags.maxRunGbp! * 100);
  const runId = `conversations-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
  const out = join(runtime.outputRoot ?? join(process.cwd(), 'eval-results'), runId);
  mkdirSync(out, { recursive: true });
  const report: RunReport = {
    runId,
    mode: fake ? 'fake' : 'live',
    startedAt: new Date().toISOString(),
    endedAt: null,
    status: 'running',
    error: null,
    capPence,
    spentPence: 0,
    scenarios: [],
  };
  const calls: (CallRecord & { scenario: string | null })[] = [];
  const save = () => {
    writeFileSync(
      join(out, 'report.json'),
      JSON.stringify({ ...report, tiers: runTiers(report) }, null, 2) + '\n',
    );
    writeFileSync(join(out, 'report.md'), markdown(report));
    writeFileSync(join(out, 'calls.json'), JSON.stringify(calls, null, 2) + '\n');
  };
  const refuse = (why: string, code: number) => {
    report.status = 'refused';
    report.error = why;
    report.endedAt = new Date().toISOString();
    save();
    log(`REFUSED: ${why}`);
    return code;
  };

  // A fake run books nothing on the machine: its guard keeps a private ledger and lock.
  const privateDir = fake && !runtime.guardDir ? mkdtempSync(join(tmpdir(), 'conversations-fake-')) : null;
  const scripted = fake && !runtime.client ? scriptedClient() : null;
  let inner: ModelClient;
  if (runtime.client) inner = runtime.client;
  else if (scripted) inner = scripted.client;
  else {
    if (credentials) loadCredentials(credentials);
    if (!hasModelKey(process.env))
      return refuse(`no model credential configured (${modelKeyEnv(process.env)}); no model was called`, 1);
    inner = modelLayer();
  }
  const budgetRefusal = () => {
    if (fake) return null;
    const spent = messagingSpentPence(runtime.ledgerDir ?? spendDir());
    if (spent + capPence > MESSAGING_BUDGET.pence)
      return `the messaging budget has ${gbp(MESSAGING_BUDGET.pence - spent)} left of ${gbp(MESSAGING_BUDGET.pence)} (since ${MESSAGING_BUDGET.since}), less than this run's ${gbp(capPence)} cap; lower --max-run-gbp or ask for more budget. Nothing was driven.`;
    log(
      `messaging budget: ${gbp(spent)} of ${gbp(MESSAGING_BUDGET.pence)} spent since ${MESSAGING_BUDGET.since}`,
    );
    return null;
  };
  const beforeLock = budgetRefusal();
  if (beforeLock) return refuse(beforeLock, EXIT_SPEND);
  const turns = scenarios
    .filter((s) => !s.pending_captain && !notRunnable(s, unbuildable))
    .flatMap(pathsOf)
    .reduce((n, path) => n + path.turns.length, 0);
  const guard = beginGuard({
    runId,
    kind: CONVERSATIONS_KIND,
    projectedPence: fake ? 0 : turns * PROJECTED_PENCE_PER_TURN,
    flags: fake ? flags : messagingSpendFlags(flags, runtime.ledgerDir ?? spendDir()),
    dir: runtime.guardDir ?? privateDir ?? undefined,
    log,
  });
  if (!guard) return refuse('the spend guard refused the run (see above)', EXIT_SPEND);

  const afterLock = budgetRefusal();
  if (afterLock) {
    guard.finish('refused');
    return refuse(afterLock, EXIT_SPEND);
  }

  enableSpendMeter();
  let scenario: string | null = null;
  const client = guardedClient(inner, guard, (record) => calls.push({ scenario, ...record }));
  let open: Play | null = null;
  const interrupted = (signal: string) => {
    report.status = 'interrupted';
    report.error = `interrupted (${signal})`;
    report.spentPence = guard.spentPence;
    report.endedAt = new Date().toISOString();
    save();
    guard.finish(report.status);
    void (open?.close() ?? Promise.resolve()).finally(() => process.exit(130));
  };
  const onInt = () => interrupted('SIGINT');
  const onTerm = () => interrupted('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  save();
  try {
    for (const s of loaded) {
      if ('invalid' in s) {
        report.scenarios.push({
          id: s.id,
          title: s.id,
          status: 'invalid',
          reason: s.invalid,
          paths: [],
          checks: { passed: 0, total: 0 },
          tiers: tally([]),
          judge: { mean: null, min: null },
          spentPence: 0,
        });
        continue;
      }
      scenario = s.id;
      const result = await runScenario(s, {
        client,
        spentPence: () => guard.spentPence,
        beforeTurn: runtime.beforeTurn ?? scripted?.beforeTurn,
        onPlay: (play) => (open = play),
        log,
      });
      report.scenarios.push(result);
      report.spentPence = guard.spentPence;
      save();
      if (result.status === 'spend_stopped') break;
    }
    report.status = client.stopped()
      ? 'spend_stopped'
      : report.scenarios.every((s) => s.status === 'passed' || outsideGate(s.status))
        ? 'passed'
        : 'failed';
  } catch (error) {
    report.status = 'failed';
    report.error = error instanceof Error ? error.message : String(error);
  } finally {
    report.spentPence = guard.spentPence;
    report.endedAt = new Date().toISOString();
    save();
    guard.finish(report.status);
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
    if (privateDir) rmSync(privateDir, { recursive: true, force: true });
  }
  log('');
  log(summaryTable(report));
  log(`Report: ${join(out, 'report.md')}`);
  return report.status === 'passed' ? 0 : report.status === 'spend_stopped' ? EXIT_SPEND : 1;
}

// Exit explicitly: embedded-postgres's exit hook would otherwise end the process with 0.
if (process.argv[1]?.endsWith('/conversations/cli.ts'))
  conversationsMain().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
