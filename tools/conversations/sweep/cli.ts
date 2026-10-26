/**
 * `pnpm tsx tools/conversations/sweep/cli.ts`: the messaging sweep. Simulated customers (./personas.ts)
 * through the production desk path, each judged, written one file per persona so a run can be
 * resumed or extended, and summed up in `summary.md`. See ./README.md.
 *
 *   --fake                 scripted models: no spend, no lock (tests the runner only)
 *   --only s001,s002       personas by id prefix; --from N --limit N slice the ordered list
 *   --out <dir>            the sweep's directory (default eval-results/sweep-<time>); reruns skip done personas
 *   --max-run-gbp 1        this batch's cap; --max-turns 12
 *   --credentials <file>   a 0600 env file the model keys are read from
 *   --concurrency N        customers played at once (default 1); each keeps its own database, and
 *                          the batch holds one run lock and one spend guard
 *   --only-failed <summary.json>  only the customers that run missed the finish line on
 *   --fault t1,t2          with --only-failed, only those whose faults include one of these types
 *   --langfuse-credentials <file>  a 0600 env file with the LANGFUSE_* keys: the run's scores go
 *                          to Langfuse (ids and numbers only); no file, nothing is sent
 *   --summarise            only rebuild summary.md from the personas already in --out
 */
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
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { enableSpendMeter, modelLayer, type ModelClient } from '@handy-os/agents';
import { hasModelKey, modelKeyEnv } from '@handy-os/contracts';
import {
  beginGuard,
  EXIT_SPEND,
  gbp,
  noSpendFlags,
  readLedger,
  spendDir,
  takeSpendFlag,
  type SpendFlags,
} from '@handy-os/evals';
import { scriptedClient } from '../fake';
import type { Play } from '../harness';
import { guardedClient, MESSAGING_BUDGET, messagingSpendFlags, type CallRecord } from '../spend';
import { PERSONAS } from './personas';
import { judgeInto, playPersona, type PersonaResult } from './play';
import { exportSweepToLangfuse } from './langfuse';
import { finishLineMisses, summarise } from './summary';

export const SWEEP_KIND = 'messaging-sweep';
/**
 * The captain's messaging budget (`MESSAGING_BUDGET` in ../spend.ts: £100 in all from 23 Oct 2026),
 * counted over every run that draws on it, the sweep included, and the sweeps' own cap across all
 * their batches: £11 for the first sweep, £17 for its rerun after the first batch of fixes
 * (firstmate, 26 Oct 2026: £11, raised to £17 when the fixes found mid-rerun needed re-plays), and
 * £2 for targeted re-plays of single customers within the messaging budget (firstmate, same day).
 */
export const SWEEP_BUDGET = {
  pence: MESSAGING_BUDGET.pence,
  since: '2026-10-23T00:00:00Z',
  kinds: MESSAGING_BUDGET.kinds,
  sweepPence: 3000,
} as const;
/** Measured in the pilot and used to refuse a batch projected over its cap. */
const PROJECTED_PENCE_PER_PERSONA = 25;

function spentBy(dir: string, kinds: readonly string[]): number {
  const lines = readLedger(dir);
  const runs = new Set(lines.filter((l) => l.t === 'start' && kinds.includes(l.kind)).map((l) => l.runId));
  const from = Date.parse(SWEEP_BUDGET.since);
  return lines.reduce(
    (s, l) =>
      l.t === 'spend' && runs.has(l.runId) && Date.parse(l.at) >= from && Number.isFinite(l.pence)
        ? s + l.pence
        : s,
    0,
  );
}

function loadCredentials(path: string, names: readonly string[]): NodeJS.ProcessEnv {
  if ((statSync(path).mode & 0o777) !== 0o600) throw new Error('the credentials file must have mode 0600');
  const env = parseEnv(readFileSync(path, 'utf8'));
  return Object.fromEntries(names.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));
}

const readResults = (dir: string): PersonaResult[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as PersonaResult)
    : [];

/**
 * The customers an earlier run left short of the finish line, read from the personas beside its
 * summary.json (`finishLineMisses`); with fault types named, only those whose faults include one.
 */
export function failedIn(summaryPath: string, faults: readonly string[] = []): string[] {
  const results = readResults(join(dirname(resolve(summaryPath)), 'personas'));
  if (!results.length) throw new Error(`no personas beside ${summaryPath}`);
  return results
    .filter((r) => finishLineMisses(r).length > 0)
    .filter((r) => !faults.length || r.faults.some((f) => faults.includes(f.type)))
    .map((r) => r.id);
}

export async function sweepMain(args = process.argv.slice(2), log = console.log): Promise<number> {
  const flags: SpendFlags = { ...noSpendFlags(), maxRunGbp: 1 };
  let only: string[] = [];
  let from = 0;
  let limit = PERSONAS.length;
  let fake = false;
  let credentials: string | null = null;
  let out: string | null = null;
  let maxTurns = 12;
  let summariseOnly = false;
  let rejudge = false;
  let concurrency = 1;
  let onlyFailed: string | null = null;
  let faults: string[] = [];
  let langfuseCredentials: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const k = args[i]!;
    const value = () => {
      const v = args[++i];
      if (v === undefined) throw new Error(`${k} needs a value`);
      return v;
    };
    if ((k === '--max-run-gbp' || k === '--max-day-gbp') && takeSpendFlag(k, value, flags)) continue;
    if (k === '--only')
      only = value()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    else if (k === '--from') from = Number(value());
    else if (k === '--limit') limit = Number(value());
    else if (k === '--fake') fake = true;
    else if (k === '--credentials') credentials = value();
    else if (k === '--out') out = resolve(value());
    else if (k === '--max-turns') maxTurns = Number(value());
    else if (k === '--summarise') summariseOnly = true;
    else if (k === '--rejudge') rejudge = true;
    else if (k === '--concurrency') concurrency = Number(value());
    else if (k === '--only-failed') onlyFailed = value();
    else if (k === '--fault')
      faults = value()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    else if (k === '--langfuse-credentials') langfuseCredentials = value();
    else throw new Error(`Unknown argument ${k}`);
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16)
    throw new Error('--concurrency is a whole number from 1 to 16');
  if (faults.length && !onlyFailed) throw new Error('--fault filters --only-failed');
  if (onlyFailed) {
    const failed = failedIn(onlyFailed, faults);
    only = only.length ? only.filter((o) => failed.some((id) => id.startsWith(o))) : failed;
    log(`--only-failed: ${failed.length} customers missed the finish line in ${onlyFailed}`);
    if (!only.length) {
      log('nothing to play');
      return 0;
    }
  }
  const runId = `sweep-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
  out ??= join(process.cwd(), 'eval-results', runId);
  const personaDir = join(out, 'personas');
  mkdirSync(personaDir, { recursive: true });
  const rebuild = () => {
    const results = readResults(personaDir);
    const { markdown, json } = summarise(results);
    writeFileSync(join(out!, 'summary.md'), markdown);
    writeFileSync(join(out!, 'summary.json'), JSON.stringify(json, null, 2) + '\n');
    return results;
  };
  const toLangfuse = async (results: PersonaResult[]) => {
    if (!langfuseCredentials) return;
    try {
      const env = loadCredentials(langfuseCredentials, [
        'LANGFUSE_PUBLIC_KEY',
        'LANGFUSE_SECRET_KEY',
        'LANGFUSE_BASE_URL',
      ]);
      log(await exportSweepToLangfuse(runId, results, env));
    } catch (error) {
      log(`Langfuse: not sent (${error instanceof Error ? error.message : String(error)})`);
    }
  };
  if (summariseOnly) {
    const results = rebuild();
    log(`summarised ${results.length} personas: ${join(out, 'summary.md')}`);
    await toLangfuse(results);
    return 0;
  }

  const unjudged = rejudge
    ? readdirSync(personaDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(join(personaDir, f), 'utf8')) as PersonaResult)
        .filter((r) => r.judgeError && r.transcript.length)
    : [];
  const chosen = rejudge
    ? PERSONAS.filter((p) => unjudged.some((r) => r.id === p.id))
    : PERSONAS.filter((p) => !only.length || only.some((o) => p.id.startsWith(o)))
        .slice(from, from + limit)
        .filter((p) => !existsSync(join(personaDir, `${p.id}.json`)));
  if (!chosen.length) {
    log(`nothing left to play in ${out}`);
    rebuild();
    return 0;
  }
  const capPence = Math.round(flags.maxRunGbp! * 100);
  const ledger = spendDir();
  if (!fake) {
    const all = spentBy(ledger, SWEEP_BUDGET.kinds);
    const mine = spentBy(ledger, [SWEEP_KIND]);
    log(
      `messaging budget: ${gbp(all)} of ${gbp(SWEEP_BUDGET.pence)} spent; this sweep so far ${gbp(mine)} of ${gbp(SWEEP_BUDGET.sweepPence)}`,
    );
    if (all + capPence > SWEEP_BUDGET.pence || mine + capPence > SWEEP_BUDGET.sweepPence) {
      log('REFUSED: this batch cap would pass the messaging budget or the sweep cap. Nothing was driven.');
      return EXIT_SPEND;
    }
  }
  const privateDir = fake ? mkdtempSync(join(tmpdir(), 'sweep-fake-')) : null;
  let inner: ModelClient | null = null;
  if (!fake) {
    if (credentials)
      Object.assign(process.env, loadCredentials(credentials, ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY']));
    if (!hasModelKey(process.env)) {
      log(`REFUSED: no model credential configured (${modelKeyEnv(process.env)})`);
      return 1;
    }
    inner = modelLayer();
  }
  const perPersona = rejudge ? 1 : PROJECTED_PENCE_PER_PERSONA;
  const guard = beginGuard({
    runId,
    kind: SWEEP_KIND,
    projectedPence: fake ? 0 : Math.min(capPence, chosen.length * perPersona),
    flags: fake ? flags : messagingSpendFlags(flags, ledger),
    dir: privateDir ?? undefined,
    log,
  });
  if (!guard) return EXIT_SPEND;
  enableSpendMeter();
  const calls: (CallRecord & { persona: string | null })[] = [];
  // Each customer has its own client over the one guard, so what it spent and the calls it made are
  // its own however many play at once; the scripted models keep their per-turn script per customer.
  const clientFor = (id: string) => {
    const scripted = fake ? scriptedClient() : null;
    let spent = 0;
    const client = guardedClient(scripted?.client ?? inner!, guard, (record) => {
      spent += record.costPence ?? 0;
      calls.push({ persona: id, ...record });
    });
    return { client, spent: () => spent, beforeTurn: scripted?.beforeTurn };
  };
  const stopped = () => guard.add(0).stop;
  const open = new Set<Play>();
  const stop = (signal: string) => {
    guard.finish(`interrupted (${signal})`);
    void Promise.allSettled([...open].map((play) => play.close())).finally(() => process.exit(130));
  };
  const onInt = () => stop('SIGINT');
  const onTerm = () => stop('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  let played = 0;
  let inFlight = 0;
  let halted: string | null = null;
  const queue = [...chosen];
  const playOne = async (p: (typeof chosen)[number]) => {
    const { client, spent, beforeTurn } = clientFor(p.id);
    const kept = unjudged.find((r) => r.id === p.id);
    if (kept) {
      const before = spent();
      const faults = kept.faults.filter((f) => f.by === 'check');
      await judgeInto(kept, faults, client);
      kept.faults = faults;
      kept.spentPence.judge += spent() - before;
      kept.spentPence.total += spent() - before;
      writeFileSync(join(personaDir, `${p.id}.json`), JSON.stringify(kept, null, 2) + '\n');
      log(`${p.id}: rejudged; ${kept.faults.length} faults${kept.judgeError ? `; ${kept.judgeError}` : ''}`);
      return;
    }
    let mine: Play | null = null;
    const result = await playPersona(p, {
      client,
      spentPence: spent,
      fake,
      beforeTurn,
      onPlay: (play) => {
        if (mine) open.delete(mine);
        mine = play;
        if (play) open.add(play);
      },
      maxTurns,
      log,
    });
    if (result.outcome === 'error' && /spend stopped/.test(result.outcomeDetail ?? '')) {
      halted ??= `${p.id}: stopped by the spend guard; not kept`;
      return;
    }
    writeFileSync(join(personaDir, `${p.id}.json`), JSON.stringify(result, null, 2) + '\n');
    writeFileSync(join(out, `calls-${runId}.json`), JSON.stringify(calls, null, 2) + '\n');
    played += 1;
    log(
      `${p.id}: ${result.outcome}${result.outcomeDetail ? ` (${result.outcomeDetail})` : ''}; ${result.turns.length} turns; ${result.faults.length} faults; ${gbp(result.spentPence.total)} (customer ${gbp(result.spentPence.customer)}, judge ${gbp(result.spentPence.judge)}); ${Math.round(result.durationMs / 1000)}s`,
    );
  };
  const lane = async () => {
    for (;;) {
      if (halted || stopped()) return;
      // A conversation cut off by the cap is not kept, so one that would not fit beside those
      // already playing is not started: each in flight is held at the projected cost of one.
      if (!fake && guard.spentPence + (inFlight + 1) * perPersona > capPence) {
        halted ??= `${gbp(guard.spentPence)} spent leaves less than one more conversation under the ${gbp(capPence)} cap`;
        return;
      }
      const p = queue.shift();
      if (!p) return;
      inFlight += 1;
      try {
        await playOne(p);
      } finally {
        inFlight -= 1;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, chosen.length) }, lane));
    if (halted ?? stopped()) log(`stopping: ${halted ?? stopped()}`);
  } finally {
    guard.finish(stopped() ? 'spend_stopped' : 'done');
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
    if (privateDir) rmSync(privateDir, { recursive: true, force: true });
  }
  const results = rebuild();
  log(`played ${played} this batch for ${gbp(guard.spentPence)}; ${results.length} personas in ${out}`);
  log(`Summary: ${join(out, 'summary.md')}`);
  await toLangfuse(results);
  return stopped() ? EXIT_SPEND : 0;
}

if (process.argv[1]?.endsWith('/sweep/cli.ts'))
  sweepMain().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.stack : String(error));
      process.exit(1);
    },
  );
