/**
 * The eval runners' spend cap and run lock (server/evals/spend-guard.ts): the defaults, the two
 * caps before a run and during it, the 24-hour window, and one run at a time on a machine.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireRunLock,
  capsFrom,
  DEFAULT_DAY_CAP_PENCE,
  DEFAULT_RUN_CAP_PENCE,
  gbpToPence,
  readLedger,
  rollingSpendPence,
  spendDir,
  SpendGuard,
  SpendRefusal,
  type LockHolder,
  type SpendCaps,
} from './spend-guard';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-guard-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const CAPS: SpendCaps = { runPence: 500, dayPence: 2000, allowParallel: false };
const at = (iso: string) => () => new Date(iso);
const begin = (o: Partial<Parameters<typeof SpendGuard.begin>[0]> = {}) =>
  SpendGuard.begin({
    runId: 'run-a',
    kind: 'checklist',
    projectedPence: 100,
    caps: CAPS,
    dir,
    now: at('2026-10-02T12:00:00Z'),
    pid: 111,
    alive: () => true,
    ...o,
  });
const refusal = (fn: () => unknown): SpendRefusal => {
  try {
    fn();
  } catch (e) {
    if (e instanceof SpendRefusal) return e;
    throw e;
  }
  throw new Error('it was not refused');
};

describe('the caps', () => {
  it('are £5 a run and £20 in 24 hours unless raised, one run at a time', () => {
    expect(capsFrom({})).toEqual({ runPence: 500, dayPence: 2000, allowParallel: false });
    expect([DEFAULT_RUN_CAP_PENCE, DEFAULT_DAY_CAP_PENCE]).toEqual([500, 2000]);
  });

  it("are raised or lifted only by the run's own flags, never by anything left in the environment", () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { EVAL_MAX_RUN_GBP: '8', EVAL_MAX_DAY_GBP: '30', EVAL_ALLOW_PARALLEL: '1' });
      expect(capsFrom({})).toEqual({ runPence: 500, dayPence: 2000, allowParallel: false });
      expect(capsFrom({ maxRunGbp: 12.5, maxDayGbp: 40, allowParallel: true })).toEqual({
        runPence: 1250,
        dayPence: 4000,
        allowParallel: true,
      });
    } finally {
      process.env = saved;
    }
  });

  it('refuse an amount that is not one, so a typo never reads as no cap', () => {
    expect(() => capsFrom({ maxDayGbp: 0 })).toThrow(/--max-day-gbp needs an amount/);
    expect(() => gbpToPence(-1, '--max-run-gbp')).toThrow();
    expect(gbpToPence('7.50', 'x')).toBe(750);
  });

  it('keep the ledger in one place for the machine, outside any checkout, unless told where', () => {
    expect(spendDir({})).toBe(path.join(os.homedir(), '.handy-evals'));
    expect(spendDir({ EVAL_SPEND_DIR: '/var/tmp/evals' })).toBe('/var/tmp/evals');
  });
});

describe('before a run', () => {
  it('a run projected over the cap for one run is refused, and has taken no lock and written nothing', () => {
    const r = refusal(() => begin({ projectedPence: 2108 }));
    expect(r.reason).toBe('run_cap');
    expect(r.message).toMatch(/projected to cost about £21\.08, over the £5\.00 cap for one run/);
    expect(r.message).toMatch(/--max-run-gbp/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('a run that would take the last 24 hours over the cap is refused', () => {
    const earlier = begin({ runId: 'earlier', now: at('2026-10-02T03:00:00Z') });
    earlier.add(1950);
    earlier.finish('finished');
    const r = refusal(() => begin({ runId: 'next', projectedPence: 100 }));
    expect(r.reason).toBe('day_cap');
    expect(r.message).toMatch(
      /have spent £19\.50 in the last 24 hours and this run is projected at about £1\.00, which would pass the £20\.00 cap/,
    );
  });

  it('what was spent more than 24 hours ago no longer counts', () => {
    const old = begin({ runId: 'old', now: at('2026-10-01T11:00:00Z') });
    old.add(1950);
    old.finish('finished');
    expect(rollingSpendPence(dir, new Date('2026-10-02T12:00:00Z'))).toBe(0);
    expect(rollingSpendPence(dir, new Date('2026-10-02T10:59:00Z'))).toBe(1950);
    const g = begin({ runId: 'next' });
    expect(g.dayBeforePence).toBe(0);
    g.finish('finished');
  });

  it('raising the caps lets the full set through', () => {
    const g = begin({ projectedPence: 2108, caps: { runPence: 2500, dayPence: 3000, allowParallel: false } });
    expect(g.projectedPence).toBe(2108);
    g.finish('finished');
  });
});

describe('during a run', () => {
  it('books each step on the ledger and stops the run when it passes its own cap', () => {
    const g = begin();
    expect(g.add(200)).toMatchObject({ spentPence: 200, dayPence: 200, stop: null });
    expect(g.add(0).stop).toBeNull();
    expect(g.add(299.75)).toMatchObject({ spentPence: 499.75, stop: null });
    const over = g.add(40.25);
    expect(over.spentPence).toBeCloseTo(540, 6);
    expect(over.stop).toMatch(/this run has spent £5\.40, which passes its £5\.00 cap/);
    g.finish('stopped');
    const lines = readLedger(dir);
    expect(lines.map((l) => l.t)).toEqual(['start', 'spend', 'spend', 'spend', 'end']);
    expect(lines[lines.length - 1]).toMatchObject({ t: 'end', outcome: 'stopped', runId: 'run-a' });
  });

  it('stops a run that takes the machine over the cap for 24 hours, counting the runs before it', () => {
    const earlier = begin({ runId: 'earlier', now: at('2026-10-02T03:00:00Z') });
    earlier.add(1800);
    earlier.finish('finished');
    const g = begin({ runId: 'next', projectedPence: 100 });
    expect(g.dayBeforePence).toBe(1800);
    expect(g.add(150).stop).toBeNull();
    expect(g.add(60).stop).toMatch(/have spent £20\.10 in the last 24 hours, which passes the £20\.00 cap/);
    g.finish('stopped');
  });

  it('a run that was killed has still left what it spent: nothing is kept only in memory', () => {
    const g = begin();
    g.add(321);
    // No finish: the process is gone.
    expect(rollingSpendPence(dir, new Date('2026-10-02T12:30:00Z'))).toBe(321);
  });

  it('a line cut short by a killed process is passed over, and the rest still counts', () => {
    const g = begin();
    g.add(100);
    fs.appendFileSync(path.join(dir, 'spend.jsonl'), '{"t":"spend","runId":"run-a","at":"2026-10-02T12:0');
    expect(rollingSpendPence(dir, new Date('2026-10-02T12:30:00Z'))).toBe(100);
  });
});

describe('one run at a time', () => {
  const holder = (o: Partial<LockHolder> = {}): LockHolder => ({
    pid: 111,
    runId: 'run-a',
    kind: 'journeys',
    startedAt: '2026-10-02T12:00:00.000Z',
    cwd: '/work/a',
    ...o,
  });

  it('a second run is refused while the first is going, and told which run holds the machine', () => {
    const first = begin({ kind: 'journeys', cwd: '/work/a' });
    const r = refusal(() => begin({ runId: 'run-b', pid: 222 }));
    expect(r.reason).toBe('locked');
    expect(r.message).toMatch(/another eval run is going on this machine: journeys run run-a, process 111/);
    expect(r.message).toMatch(/--allow-parallel/);
    first.finish('finished');
    // The lock is given back, so the next run starts.
    begin({ runId: 'run-c', pid: 333 }).finish('finished');
  });

  it('told to, a run goes on beside the one holding the lock, and both count towards the day', () => {
    const first = begin();
    const second = begin({ runId: 'run-b', pid: 222, caps: { ...CAPS, allowParallel: true } });
    expect(second.beside).toMatchObject({ runId: 'run-a', pid: 111 });
    first.add(100);
    expect(second.add(50)).toMatchObject({ spentPence: 50, dayPence: 150 });
    // The run that never held the lock does not release the holder's.
    second.finish('finished');
    expect(refusal(() => begin({ runId: 'run-c', pid: 333 })).reason).toBe('locked');
    first.finish('finished');
  });

  it('a lock left by a run that was killed is taken over', () => {
    expect(acquireRunLock(dir, holder(), { alive: () => true }).ok).toBe(true);
    const next = acquireRunLock(dir, holder({ pid: 222, runId: 'run-b' }), { alive: (pid) => pid !== 111 });
    expect(next).toMatchObject({ ok: true, held: true });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'run.lock'), 'utf8')).runId).toBe('run-b');
  });

  it("two runs taking over the same dead lock cannot both hold it: the later one leaves the first one's lock alone", () => {
    expect(acquireRunLock(dir, holder(), { alive: () => true }).ok).toBe(true);
    let first: ReturnType<typeof acquireRunLock> | null = null;
    // Run B finds run-a dead; in that moment run C takes the dead lock over first.
    const second = acquireRunLock(dir, holder({ pid: 222, runId: 'run-b' }), {
      alive: (pid) => {
        if (pid === 111 && !first)
          first = acquireRunLock(dir, holder({ pid: 333, runId: 'run-c' }), { alive: (p) => p !== 111 });
        return pid !== 111;
      },
    });
    expect(first).toMatchObject({ ok: true, held: true });
    expect(second).toMatchObject({ ok: false, holder: { runId: 'run-c', pid: 333 } });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'run.lock'), 'utf8')).runId).toBe('run-c');
    expect(fs.readdirSync(dir)).toEqual(['run.lock']);
  });

  it('a run starting while another is still writing its lock never finds an empty lock to take over', () => {
    let second: ReturnType<typeof acquireRunLock> | null = null;
    let raced = false;
    // A file is created empty and written after, as the system does it; the second run starts in that gap.
    const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation(((
      file: fs.PathOrFileDescriptor,
      data: string,
      o?: { flag?: string },
    ) => {
      const fd = fs.openSync(file as fs.PathLike, o?.flag ?? 'w');
      if (!raced) {
        raced = true;
        second = acquireRunLock(dir, holder({ pid: 222, runId: 'run-b' }), { alive: () => true });
      }
      fs.writeSync(fd, data);
      fs.closeSync(fd);
    }) as typeof fs.writeFileSync);
    let first: ReturnType<typeof acquireRunLock>;
    try {
      first = acquireRunLock(dir, holder(), { alive: () => true });
    } finally {
      spy.mockRestore();
    }
    const held = [first, second!].filter((r) => r.ok && r.held);
    expect(held).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'run.lock'), 'utf8')).runId).toBe('run-b');
    expect(first).toMatchObject({ ok: false, holder: { runId: 'run-b' } });
    expect(fs.readdirSync(dir)).toEqual(['run.lock']);
  });

  it('a lock that cannot be taken at all refuses the run rather than letting it go on unlocked', () => {
    fs.mkdirSync(path.join(dir, 'run.lock'));
    const r = refusal(() => begin());
    expect(r.reason).toBe('locked');
    expect(r.message).toMatch(/the run lock in .* could not be taken/);
    expect(begin({ caps: { ...CAPS, allowParallel: true } }).beside).toBeNull();
  });

  it("a lock file nobody can read is nobody's", () => {
    fs.writeFileSync(path.join(dir, 'run.lock'), 'not json');
    expect(acquireRunLock(dir, holder(), { alive: () => true })).toMatchObject({ ok: true, held: true });
  });

  it('finishing twice is finishing once', () => {
    const g = begin();
    g.finish('finished');
    g.finish('finished');
    expect(readLedger(dir).filter((l) => l.t === 'end')).toHaveLength(1);
    expect(fs.existsSync(path.join(dir, 'run.lock'))).toBe(false);
  });
});
