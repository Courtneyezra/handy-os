/**
 * The eval runners' spend cap and run lock.
 *
 * The captain's ask, 1 Oct 2026, after ten eval runs at once spent about £30 on the test account in
 * a quarter of an hour: "a spend cap so this cannot happen again". Three rules, all kept here:
 *
 *   a cap per run        £5 unless raised. A run whose projected cost is over it does not start, and
 *                        a run that passes it stops, keeping what it has.
 *   a cap per 24 hours   £20 unless raised, over every eval run on this machine, whichever checkout
 *                        or scratch directory it ran from. A run that would take the day over it
 *                        does not start, and one that takes it over stops.
 *   one run at a time    a lock, so a second run on this machine is refused while one is going,
 *                        unless it is told to run beside it. The day's cap still counts both.
 *
 * What makes the day's cap possible is the ledger: one file for the machine, outside any checkout
 * (`EVAL_SPEND_DIR`, else `~/.handy-evals`), that every run appends to as it spends, a line per
 * step. A run that is killed has lost nothing it had spent.
 *
 * Nothing here calls a model, opens a database or names a provider: files and arithmetic only. A
 * runner reads what a step spent off the model layer's meter and books it here with `add`.
 *
 * Lifted from handyservices-app (server/evals/spend-guard.ts at edbcea0) with its rules unchanged.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_RUN_CAP_PENCE = 500;
export const DEFAULT_DAY_CAP_PENCE = 2000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export const SPEND_DIR_ENV = 'EVAL_SPEND_DIR';

const LEDGER_FILE = 'spend.jsonl';
const LOCK_FILE = 'run.lock';

export interface SpendCaps {
  runPence: number;
  dayPence: number;
  allowParallel: boolean;
}

/** Where this machine's eval ledger and lock live. One place for every checkout, so the day's cap and the lock hold across them. */
export function spendDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env[SPEND_DIR_ENV];
  return configured ? path.resolve(configured) : path.join(os.homedir(), '.handy-evals');
}

/** A cap in pounds as pence; refuses anything that is not a positive amount, so a typo never reads as no cap. */
export function gbpToPence(value: string | number, name: string): number {
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n <= 0)
    throw new Error(
      `${name} needs an amount in pounds above 0 (for example 5 or 7.50), not ${JSON.stringify(value)}`,
    );
  return Math.round(n * 100);
}

/**
 * The caps a run is held to: the run's own flag, else the defaults. Only a flag on the run raises a
 * cap or lifts the lock, so nothing left standing in a shell or an environment loosens a later run.
 */
export function capsFrom(flags: {
  maxRunGbp?: number | null;
  maxDayGbp?: number | null;
  allowParallel?: boolean;
}): SpendCaps {
  return {
    runPence: flags.maxRunGbp != null ? gbpToPence(flags.maxRunGbp, '--max-run-gbp') : DEFAULT_RUN_CAP_PENCE,
    dayPence: flags.maxDayGbp != null ? gbpToPence(flags.maxDayGbp, '--max-day-gbp') : DEFAULT_DAY_CAP_PENCE,
    allowParallel: flags.allowParallel === true,
  };
}

export const gbp = (pence: number): string => `£${(pence / 100).toFixed(2)}`;

// ---------------------------------------------------------------- the ledger

export type LedgerLine =
  | {
      t: 'start';
      runId: string;
      at: string;
      kind: string;
      projectedPence: number;
      runCapPence: number;
      dayCapPence: number;
      cwd: string;
    }
  | { t: 'spend'; runId: string; at: string; pence: number }
  | { t: 'end'; runId: string; at: string; outcome: string; pence: number };

function append(dir: string, line: LedgerLine): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, LEDGER_FILE), `${JSON.stringify(line)}\n`);
}

/** Every line of the ledger that reads as one. A line cut short by a killed process is passed over: it is one step of one run. */
export function readLedger(dir: string): LedgerLine[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, LEDGER_FILE), 'utf8');
  } catch {
    return [];
  }
  const out: LedgerLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    try {
      const line = JSON.parse(raw);
      if (
        line &&
        typeof line.t === 'string' &&
        typeof line.runId === 'string' &&
        Number.isFinite(Date.parse(line.at))
      )
        out.push(line as LedgerLine);
    } catch {
      /* a line that was never finished */
    }
  }
  return out;
}

/** What every eval run on this machine spent in the window ending at `now`: the last 24 hours unless told. */
export function rollingSpendPence(dir: string, now: Date, windowMs: number = DAY_MS): number {
  const from = now.getTime() - windowMs;
  let pence = 0;
  for (const line of readLedger(dir))
    if (line.t === 'spend' && Date.parse(line.at) > from && Number.isFinite(line.pence)) pence += line.pence;
  return pence;
}

// ---------------------------------------------------------------- the lock

export interface LockHolder {
  pid: number;
  runId: string;
  kind: string;
  startedAt: string;
  cwd: string;
}

/** The code of a filesystem or process error (`EEXIST`, `EPERM`), when what was thrown carries one. */
const codeOf = (err: unknown): unknown =>
  err && typeof err === 'object' && 'code' in err ? err.code : undefined;

/** Whether a process is still there. A signal of 0 sends nothing; EPERM means it exists and is not ours. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return codeOf(err) === 'EPERM';
  }
}

function readRaw(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function parseHolder(raw: string | null): LockHolder | null {
  try {
    const h = raw === null ? null : JSON.parse(raw);
    return h && Number.isInteger(h.pid) && typeof h.runId === 'string' ? (h as LockHolder) : null;
  } catch {
    return null;
  }
}

const readLock = (file: string): LockHolder | null => parseHolder(readRaw(file));

export type LockResult =
  | { ok: true; held: boolean; beside: LockHolder | null; release(): void }
  | { ok: false; holder: LockHolder | null };

/**
 * Take the machine's one eval-run lock. The holder is written whole under a name of its own and
 * linked into place, which fails if the lock exists, so two runs starting together cannot both
 * hold it and no run ever reads a lock that has no holder in it yet. A lock whose process has gone (a killed run) is taken over: it is
 * moved aside first and removed only if what was moved is the lock that was judged dead, so two
 * runs taking over the same dead lock cannot remove each other's. Refused while a live run holds
 * it, or when it could not be taken at all, unless `allowParallel`: then the run goes on beside the
 * holder without the lock, and says which run it is beside.
 */
export function acquireRunLock(
  dir: string,
  me: LockHolder,
  opts: { allowParallel?: boolean; alive?: (pid: number) => boolean } = {},
): LockResult {
  const alive = opts.alive ?? processAlive;
  const file = path.join(dir, LOCK_FILE);
  const fresh = `${file}.${process.pid}.${me.runId}.new`;
  fs.mkdirSync(dir, { recursive: true });
  const release = () => {
    try {
      if (readLock(file)?.runId === me.runId) fs.unlinkSync(file);
    } catch {
      /* already gone */
    }
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.writeFileSync(fresh, JSON.stringify(me));
      fs.linkSync(fresh, file);
      return { ok: true, held: true, beside: null, release };
    } catch (err) {
      if (codeOf(err) !== 'EEXIST') throw err;
    } finally {
      try {
        fs.unlinkSync(fresh);
      } catch {
        /* never written */
      }
    }
    const raw = readRaw(file);
    if (raw === null) continue;
    const holder = parseHolder(raw);
    if (holder && alive(holder.pid)) {
      return opts.allowParallel
        ? { ok: true, held: false, beside: holder, release: () => {} }
        : { ok: false, holder };
    }
    // Left by a run that was killed, or unreadable: nobody holds it.
    const aside = `${file}.${process.pid}.${me.runId}.stale`;
    try {
      fs.renameSync(file, aside);
    } catch {
      continue;
    }
    if (readRaw(aside) !== raw) {
      // Another run took the dead lock over first and this moved its fresh one: it goes back.
      try {
        fs.linkSync(aside, file);
      } catch {
        /* a third run holds it now */
      }
    }
    try {
      fs.unlinkSync(aside);
    } catch {
      /* already gone */
    }
  }
  const holder = readLock(file);
  return opts.allowParallel
    ? { ok: true, held: false, beside: holder, release: () => {} }
    : { ok: false, holder };
}

// ---------------------------------------------------------------- one run's guard

export class SpendRefusal extends Error {
  constructor(
    public readonly reason: 'run_cap' | 'day_cap' | 'locked',
    message: string,
  ) {
    super(message);
    this.name = 'SpendRefusal';
  }
}

export interface SpendVerdict {
  /** What this run has spent so far, in pence. */
  spentPence: number;
  /** What every run on this machine has spent in the last 24 hours, this one included. */
  dayPence: number;
  /** Why the run must stop now, or null while it may go on. */
  stop: string | null;
}

export interface GuardOptions {
  runId: string;
  /** `checklist`, `journeys` or `replay`: for the ledger and the lock's message. */
  kind: string;
  /** What the run is expected to cost, in pence. */
  projectedPence: number;
  caps: SpendCaps;
  dir?: string;
  now?: () => Date;
  cwd?: string;
  pid?: number;
  alive?: (pid: number) => boolean;
}

/**
 * One run's hold on the caps. `begin` refuses the run or takes the lock and opens its ledger entry;
 * `add` books what a step spent and says whether the run may go on; `finish` closes the entry and
 * gives the lock back, and is safe to call twice.
 */
export class SpendGuard {
  private spent = 0;
  private finished = false;

  private constructor(
    private readonly opts: Required<Pick<GuardOptions, 'runId' | 'kind' | 'projectedPence' | 'caps'>> & {
      dir: string;
      now: () => Date;
    },
    private readonly lock: Extract<LockResult, { ok: true }>,
    readonly dayBeforePence: number,
  ) {}

  /** The run beside which this one was let through, when it was told to run in parallel. */
  get beside(): LockHolder | null {
    return this.lock.beside;
  }
  get caps(): SpendCaps {
    return this.opts.caps;
  }
  get projectedPence(): number {
    return this.opts.projectedPence;
  }
  get spentPence(): number {
    return this.spent;
  }

  static begin(o: GuardOptions): SpendGuard {
    const dir = o.dir ?? spendDir();
    const now = o.now ?? (() => new Date());
    const { caps } = o;
    const projected = Math.max(0, o.projectedPence);
    if (projected > caps.runPence) {
      throw new SpendRefusal(
        'run_cap',
        `this run is projected to cost about ${gbp(projected)}, over the ${gbp(caps.runPence)} cap for one run. Narrow it (--only, --stage, --tag, --trials, --limit) or raise the cap for this run with --max-run-gbp. Nothing was driven.`,
      );
    }
    const day = rollingSpendPence(dir, now());
    if (day + projected > caps.dayPence) {
      throw new SpendRefusal(
        'day_cap',
        `eval runs on this machine have spent ${gbp(day)} in the last 24 hours and this run is projected at about ${gbp(projected)}, which would pass the ${gbp(caps.dayPence)} cap for 24 hours. Wait, narrow the run, or raise the cap with --max-day-gbp. Nothing was driven.`,
      );
    }
    const lock = acquireRunLock(
      dir,
      {
        pid: o.pid ?? process.pid,
        runId: o.runId,
        kind: o.kind,
        startedAt: now().toISOString(),
        cwd: o.cwd ?? process.cwd(),
      },
      { allowParallel: caps.allowParallel, alive: o.alive },
    );
    if (!lock.ok) {
      const h = lock.holder;
      const who = h
        ? `${h.kind} run ${h.runId}, process ${h.pid}, started ${h.startedAt} in ${h.cwd}`
        : `the run lock in ${dir} could not be taken`;
      throw new SpendRefusal(
        'locked',
        `another eval run is going on this machine: ${who}. One run at a time: wait for it, or pass --allow-parallel to run beside it (the 24-hour cap still counts both). Nothing was driven.`,
      );
    }
    append(dir, {
      t: 'start',
      runId: o.runId,
      at: now().toISOString(),
      kind: o.kind,
      projectedPence: projected,
      runCapPence: caps.runPence,
      dayCapPence: caps.dayPence,
      cwd: o.cwd ?? process.cwd(),
    });
    return new SpendGuard(
      { runId: o.runId, kind: o.kind, projectedPence: projected, caps, dir, now },
      lock,
      day,
    );
  }

  /** Book what was spent since the last call, and say whether a cap has now been passed. */
  add(pence: number): SpendVerdict {
    const { dir, now, caps, runId } = this.opts;
    if (Number.isFinite(pence) && pence > 0) {
      this.spent += pence;
      append(dir, { t: 'spend', runId, at: now().toISOString(), pence });
    }
    const dayPence = rollingSpendPence(dir, now());
    let stop: string | null = null;
    if (this.spent >= caps.runPence)
      stop = `this run has spent ${gbp(this.spent)}, which passes its ${gbp(caps.runPence)} cap (--max-run-gbp)`;
    else if (dayPence >= caps.dayPence)
      stop = `eval runs on this machine have spent ${gbp(dayPence)} in the last 24 hours, which passes the ${gbp(caps.dayPence)} cap (--max-day-gbp)`;
    return { spentPence: this.spent, dayPence, stop };
  }

  finish(outcome: string): void {
    if (this.finished) return;
    this.finished = true;
    try {
      append(this.opts.dir, {
        t: 'end',
        runId: this.opts.runId,
        at: this.opts.now().toISOString(),
        outcome,
        pence: this.spent,
      });
    } catch {
      /* the lock is still given back */
    }
    this.lock.release();
  }
}
