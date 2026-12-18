/**
 * What a sweep run was, written beside its results (`run-meta.json`) so another run can tell whether
 * it is the same run: the same code, customers and pinned models. A model trial reuses the week's
 * as-built run as its own as-built half only when the two are the same (`sameRun`), and never when
 * the working copy had edits the commit does not hold.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODEL_SETTINGS } from '@handy-os/contracts';
import { benchPin } from './pins';

export interface RunMeta {
  commit: string | null;
  /** Tracked files differed from the commit: the code is not what the commit names. */
  dirty: boolean;
  mix: boolean;
  mixCount: number;
  seed: number;
  maxTurns: number;
  approve: string[];
  judgeModel: string;
  customerModel: string;
  /** Every model setting this run had set, by name: none for the as-built agent. */
  settings: Record<string, string>;
}

type EnvLike = Record<string, string | undefined>;

export const RUN_META_FILE = 'run-meta.json';

function git(args: string[]): string | null {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function currentRunMeta(
  o: { mix: boolean; mixCount: number; seed: number; maxTurns: number; approve: readonly string[] },
  env: EnvLike = process.env,
): RunMeta {
  const status = git(['status', '--porcelain', '--untracked-files=no']);
  return {
    commit: git(['rev-parse', 'HEAD']),
    dirty: status === null || status.length > 0,
    mix: o.mix,
    mixCount: o.mixCount,
    seed: o.seed,
    maxTurns: o.maxTurns,
    approve: [...o.approve],
    judgeModel: benchPin('judge', env),
    customerModel: benchPin('customer', env),
    settings: Object.fromEntries(
      Object.values(MODEL_SETTINGS).flatMap((name) => (env[name]?.trim() ? [[name, env[name]!.trim()]] : [])),
    ),
  };
}

export function writeRunMeta(dir: string, meta: RunMeta): void {
  writeFileSync(join(dir, RUN_META_FILE), JSON.stringify(meta, null, 2) + '\n');
}

export function readRunMeta(dir: string): RunMeta | null {
  const file = join(dir, RUN_META_FILE);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as RunMeta) : null;
}

/** Why `saved` cannot stand in for the run `wanted` describes, or null when it is the same run, complete. */
export function notTheSameRun(saved: RunMeta | null, wanted: RunMeta, dir: string): string | null {
  if (!saved) return `${dir} has no ${RUN_META_FILE}, so what it ran is unknown`;
  if (!saved.commit || saved.dirty || !wanted.commit || wanted.dirty)
    return 'the code of one of the two runs had edits its commit does not hold';
  if (saved.commit !== wanted.commit)
    return `the saved run is of ${saved.commit.slice(0, 9)}, not ${wanted.commit.slice(0, 9)}`;
  for (const key of ['mix', 'mixCount', 'seed', 'maxTurns', 'judgeModel', 'customerModel'] as const)
    if (saved[key] !== wanted[key])
      return `the saved run's ${key} is ${String(saved[key])}, not ${String(wanted[key])}`;
  if (JSON.stringify(saved.approve) !== JSON.stringify(wanted.approve)) return 'the approved answers differ';
  if (JSON.stringify(saved.settings) !== JSON.stringify(wanted.settings))
    return 'the saved run had model settings the wanted run does not';
  const played = existsSync(join(dir, 'personas'))
    ? readdirSync(join(dir, 'personas')).filter((f) => f.endsWith('.json')).length
    : 0;
  if (played < wanted.mixCount) return `the saved run played ${played} of ${wanted.mixCount} customers`;
  return null;
}
