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
import { join, resolve } from 'node:path';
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
import { guardedClient, type CallRecord } from '../spend';
import { PERSONAS } from './personas';
import { judgeInto, playPersona, type PersonaResult } from './play';
import { summarise } from './summary';

export const SWEEP_KIND = 'messaging-sweep';
/**
 * The captain's messaging budget (£55 in all from 23 Oct 2026, raised from the £25 in ../spend.ts),
 * counted over every run that draws on it, and the sweeps' own cap across all their batches: £11 for
 * the first sweep and £11 for its rerun after the first batch of fixes (firstmate, 26 Oct 2026).
 */
export const SWEEP_BUDGET = {
  pence: 5500,
  since: '2026-10-23T00:00:00Z',
  kinds: ['golden-conversations', 'local-messaging-bench', SWEEP_KIND],
  sweepPence: 2200,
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

function loadCredentials(path: string): void {
  if ((statSync(path).mode & 0o777) !== 0o600) throw new Error('the credentials file must have mode 0600');
  const env = parseEnv(readFileSync(path, 'utf8'));
  for (const name of ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'])
    if (env[name]) process.env[name] = env[name];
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
    else throw new Error(`Unknown argument ${k}`);
  }
  const runId = `sweep-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`;
  out ??= join(process.cwd(), 'eval-results', runId);
  const personaDir = join(out, 'personas');
  mkdirSync(personaDir, { recursive: true });
  const rebuild = () => {
    const results = readdirSync(personaDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(personaDir, f), 'utf8')) as PersonaResult);
    const { markdown, json } = summarise(results);
    writeFileSync(join(out!, 'summary.md'), markdown);
    writeFileSync(join(out!, 'summary.json'), JSON.stringify(json, null, 2) + '\n');
    return results.length;
  };
  if (summariseOnly) {
    log(`summarised ${rebuild()} personas: ${join(out, 'summary.md')}`);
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
  const scripted = fake ? scriptedClient() : null;
  let inner: ModelClient;
  if (scripted) inner = scripted.client;
  else {
    if (credentials) loadCredentials(credentials);
    if (!hasModelKey(process.env)) {
      log(`REFUSED: no model credential configured (${modelKeyEnv(process.env)})`);
      return 1;
    }
    inner = modelLayer();
  }
  const guard = beginGuard({
    runId,
    kind: SWEEP_KIND,
    projectedPence: fake
      ? 0
      : Math.min(capPence, chosen.length * (rejudge ? 1 : PROJECTED_PENCE_PER_PERSONA)),
    flags,
    dir: privateDir ?? undefined,
    log,
  });
  if (!guard) return EXIT_SPEND;
  enableSpendMeter();
  const calls: (CallRecord & { persona: string | null })[] = [];
  let persona: string | null = null;
  const client = guardedClient(inner, guard, (record) => calls.push({ persona, ...record }));
  let open: Play | null = null;
  const stop = (signal: string) => {
    guard.finish(`interrupted (${signal})`);
    void (open?.close() ?? Promise.resolve()).finally(() => process.exit(130));
  };
  const onInt = () => stop('SIGINT');
  const onTerm = () => stop('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  let played = 0;
  try {
    for (const p of chosen) {
      if (client.stopped()) {
        log(`stopping: ${client.stopped()}`);
        break;
      }
      // A conversation cut off by the cap is not kept, so one that would not fit is not started.
      if (!fake && guard.spentPence + (rejudge ? 1 : PROJECTED_PENCE_PER_PERSONA) > capPence) {
        log(
          `stopping: ${gbp(guard.spentPence)} spent leaves less than one conversation under the ${gbp(capPence)} cap`,
        );
        break;
      }
      persona = p.id;
      const kept = unjudged.find((r) => r.id === p.id);
      if (kept) {
        const before = guard.spentPence;
        const faults = kept.faults.filter((f) => f.by === 'check');
        await judgeInto(kept, faults, client);
        kept.faults = faults;
        kept.spentPence.judge += guard.spentPence - before;
        kept.spentPence.total += guard.spentPence - before;
        writeFileSync(join(personaDir, `${p.id}.json`), JSON.stringify(kept, null, 2) + '\n');
        log(
          `${p.id}: rejudged; ${kept.faults.length} faults${kept.judgeError ? `; ${kept.judgeError}` : ''}`,
        );
        continue;
      }
      const result = await playPersona(p, {
        client,
        spentPence: () => guard.spentPence,
        fake,
        beforeTurn: scripted?.beforeTurn,
        onPlay: (play) => (open = play),
        maxTurns,
        log,
      });
      if (result.outcome === 'error' && /spend stopped/.test(result.outcomeDetail ?? '')) {
        log(`${p.id}: stopped by the spend guard; not kept`);
        break;
      }
      writeFileSync(join(personaDir, `${p.id}.json`), JSON.stringify(result, null, 2) + '\n');
      writeFileSync(join(out, `calls-${runId}.json`), JSON.stringify(calls, null, 2) + '\n');
      played += 1;
      log(
        `${p.id}: ${result.outcome}${result.outcomeDetail ? ` (${result.outcomeDetail})` : ''}; ${result.turns.length} turns; ${result.faults.length} faults; ${gbp(result.spentPence.total)} (customer ${gbp(result.spentPence.customer)}, judge ${gbp(result.spentPence.judge)}); ${Math.round(result.durationMs / 1000)}s`,
      );
    }
  } finally {
    guard.finish(client.stopped() ? 'spend_stopped' : 'done');
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
    if (privateDir) rmSync(privateDir, { recursive: true, force: true });
  }
  const total = rebuild();
  log(`played ${played} this batch for ${gbp(guard.spentPence)}; ${total} personas in ${out}`);
  log(`Summary: ${join(out, 'summary.md')}`);
  return client.stopped() ? EXIT_SPEND : 0;
}

if (process.argv[1]?.endsWith('/sweep/cli.ts'))
  sweepMain().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.stack : String(error));
      process.exit(1);
    },
  );
