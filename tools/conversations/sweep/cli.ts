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
 *   --mix [file]           the weighted mix (default ./mix.json) instead of the fixed rotation: --mix-count N
 *                          customers (default 100) drawn by weight, the same ones for the same --seed
 *   --seed N               the mix draw's seed (default 1)
 *   --approve a,b,c        the knowledge-base answers Ben has approved (default: production's insurance, free_quote and area_covered)
 *   --rejudge              judge saved results with judge errors, without replaying conversations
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
import type { Play } from '../harness';
import { MESSAGING_BUDGET, MONTHLY_BUDGET, monthlyBudgetRefusal, type CallRecord } from '../spend';
import { playBatch, PROJECTED_PENCE_PER_PERSONA, type BatchOutcome } from './batch';
import { MIX_FILE, pickByMix, readMix } from './mix';
import { MIX_PERSONAS } from './mix-personas';
import { PERSONAS } from './personas';
import { currentRunMeta, writeRunMeta } from './run-meta';
import { PRODUCTION_APPROVED, type PersonaResult } from './play';
import { finishLineMisses, summarise } from './summary';

export const SWEEP_KIND = 'messaging-sweep';
/**
 * The messaging runs' spend (`MESSAGING_BUDGET` in ../spend.ts, which has had no total since
 * 29 Oct 2026), logged over every messaging run, the sweep included, and the sweeps' own cap across all
 * their batches: £11 for the first sweep, £17 for its rerun after the first batch of fixes
 * (firstmate, 26 Oct 2026: £11, raised to £17 when the fixes found mid-rerun needed re-plays), and
 * £2 for targeted re-plays of single customers (firstmate, same day).
 */
export const SWEEP_BUDGET = {
  since: '2026-10-23T00:00:00Z',
  kinds: MESSAGING_BUDGET.kinds,
  /**
   * The sweeps' own cumulative cap, which stopped a batch once the sweeps had spent £30 in all. It no
   * longer refuses anything: the monthly budget (`MONTHLY_BUDGET`, £250 from 18 Dec 2026) holds every
   * paid messaging run, the weighted run included, and a cap that never reset would refuse it for good.
   */
  sweepPence: 3000,
} as const;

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
  let mixFile: string | null = null;
  let mixCount = 100;
  let seed = 1;
  let approve: string[] | undefined;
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
    else if (k === '--mix')
      mixFile = args[i + 1] && !args[i + 1]!.startsWith('--') ? resolve(args[++i]!) : MIX_FILE;
    else if (k === '--mix-count') mixCount = Number(value());
    else if (k === '--seed') seed = Number(value());
    else if (k === '--approve')
      approve = value()
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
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
    else throw new Error(`Unknown argument ${k}`);
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16)
    throw new Error('--concurrency is a whole number from 1 to 16');
  if (!Number.isInteger(mixCount) || mixCount < 1) throw new Error('--mix-count is a whole number from 1');
  if (!Number.isInteger(seed)) throw new Error('--seed is a whole number');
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
  if (summariseOnly) {
    const results = rebuild();
    log(`summarised ${results.length} personas: ${join(out, 'summary.md')}`);
    return 0;
  }

  const unjudged = rejudge
    ? readdirSync(personaDir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => JSON.parse(readFileSync(join(personaDir, f), 'utf8')) as PersonaResult)
        .filter((r) => r.judgeError)
    : [];
  // The fixed rotation, then the customers only the weighted run plays (./mix-personas.ts).
  const everyone = [...PERSONAS, ...MIX_PERSONAS];
  let drawn: ReturnType<typeof pickByMix> | null = null;
  if (mixFile && !rejudge) {
    drawn = pickByMix(everyone, readMix(mixFile), mixCount, seed);
    log(
      `--mix ${mixFile}: ${drawn.chosen.length} of ${mixCount} customers drawn, seed ${seed}${
        Object.keys(drawn.short).length
          ? `; short: ${Object.entries(drawn.short)
              .map(([g, n]) => `${g} by ${n}`)
              .join(', ')}`
          : ''
      }`,
    );
    writeFileSync(
      join(out, 'mix-draw.json'),
      JSON.stringify(
        {
          seed,
          count: mixCount,
          ...(drawn.counts && { counts: drawn.counts }),
          short: drawn.short,
          ids: drawn.chosen.map((p) => p.id),
        },
        null,
        2,
      ) + '\n',
    );
  }
  const chosen = rejudge
    ? everyone.filter((p) => unjudged.some((r) => r.id === p.id))
    : (drawn
        ? drawn.chosen.filter((p) => !only.length || only.some((o) => p.id.startsWith(o)))
        : everyone
            .filter((p) => !only.length || only.some((o) => p.id.startsWith(o)))
            .slice(from, from + limit)
      ).filter((p) => !existsSync(join(personaDir, `${p.id}.json`)));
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
      `messaging runs: ${gbp(all)} spent; this sweep so far ${gbp(mine)}; this month's budget is ${gbp(MONTHLY_BUDGET.pence)}`,
    );
    const overMonth = monthlyBudgetRefusal(ledger, capPence);
    if (overMonth) {
      log(`REFUSED: ${overMonth}. Nothing was driven.`);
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
  writeRunMeta(
    out,
    currentRunMeta({
      mix: !!mixFile,
      mixCount,
      seed,
      maxTurns,
      approve: approve ?? PRODUCTION_APPROVED,
    }),
  );
  const guard = beginGuard({
    runId,
    kind: SWEEP_KIND,
    projectedPence: fake ? 0 : Math.min(capPence, chosen.length * perPersona),
    flags,
    dir: privateDir ?? undefined,
    log,
  });
  if (!guard) return EXIT_SPEND;
  enableSpendMeter();
  const calls: (CallRecord & { persona: string | null })[] = [];
  const open = new Set<Play>();
  const stop = (signal: string) => {
    guard.finish(`interrupted (${signal})`);
    void Promise.allSettled([...open].map((play) => play.close())).finally(() => process.exit(130));
  };
  const onInt = () => stop('SIGINT');
  const onTerm = () => stop('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  let outcome: BatchOutcome;
  try {
    outcome = await playBatch({
      chosen,
      guard,
      inner,
      concurrency,
      maxTurns,
      approve,
      capPence,
      personaDir,
      calls,
      callsFile: join(out, `calls-${runId}.json`),
      rejudge: unjudged,
      open,
      log,
    });
    if (outcome.halted) log(`stopping: ${outcome.halted}`);
  } finally {
    guard.finish(guard.add(0).stop ? 'spend_stopped' : 'done');
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
    if (privateDir) rmSync(privateDir, { recursive: true, force: true });
  }
  const played = outcome.played;
  const results = rebuild();
  log(`played ${played} this batch for ${gbp(guard.spentPence)}; ${results.length} personas in ${out}`);
  log(`Summary: ${join(out, 'summary.md')}`);
  return guard.add(0).stop ? EXIT_SPEND : 0;
}

if (process.argv[1]?.endsWith('/sweep/cli.ts'))
  sweepMain().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.stack : String(error));
      process.exit(1);
    },
  );
