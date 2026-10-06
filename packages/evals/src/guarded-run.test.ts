/**
 * What the eval scripts share for the spend cap (guarded-run.ts): the flags, the refusal said in
 * words before anything is driven, and the lock given back when the process is interrupted.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginGuard, noSpendFlags, releaseOnSignal, takeSpendFlag, type SpendFlags } from './guarded-run';
import { readLedger } from './spend-guard';

/** A runner's argument loop, as every eval script writes it: each flag is offered to `takeSpendFlag` with a way to read its value. */
function parseArgs(argv: string[]): { spend: SpendFlags } {
  const spend = noSpendFlags();
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${k} needs a value`);
      return v;
    };
    if (!takeSpendFlag(k, value, spend)) throw new Error(`unknown argument ${k}`);
  }
  return { spend };
}

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guarded-run-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the spend flags', () => {
  it('are read by a runner, in pounds', () => {
    expect(parseArgs(['--max-run-gbp', '25', '--max-day-gbp', '30.5', '--allow-parallel']).spend).toEqual({
      maxRunGbp: 25,
      maxDayGbp: 30.5,
      allowParallel: true,
    });
    expect(parseArgs(['--max-run-gbp', '8']).spend).toEqual({
      maxRunGbp: 8,
      maxDayGbp: null,
      allowParallel: false,
    });
    expect(parseArgs([]).spend).toEqual(noSpendFlags());
  });

  it('refuse an amount that is not one, and leave any other argument alone', () => {
    expect(() => parseArgs(['--max-run-gbp', 'lots'])).toThrow(
      /--max-run-gbp needs an amount in pounds above 0/,
    );
    expect(() => parseArgs(['--max-day-gbp', '0'])).toThrow(/--max-day-gbp needs an amount/);
    expect(() => parseArgs(['--max-run-gbp'])).toThrow(/--max-run-gbp needs a value/);
    expect(takeSpendFlag('--trials', () => '3', noSpendFlags())).toBe(false);
  });
});

describe('beginGuard', () => {
  it('says what the run is held to, and answers null with the reason when it is refused', () => {
    const said: string[] = [];
    const guard = beginGuard({
      runId: 'r1',
      kind: 'checklist',
      projectedPence: 93,
      flags: noSpendFlags(),
      log: (l) => said.push(l),
      dir,
    });
    expect(said[0]).toBe(
      'spend: projected about £0.93; cap £5.00 for this run and £20.00 for 24 hours on this machine (£0.00 spent in the last 24 hours)',
    );
    expect(
      beginGuard({
        runId: 'r2',
        kind: 'journeys',
        projectedPence: 10,
        flags: noSpendFlags(),
        log: (l) => said.push(l),
        dir,
      }),
    ).toBeNull();
    expect(said[1]).toMatch(/^REFUSED: another eval run is going on this machine: checklist run r1/);
    guard!.finish('finished');
    expect(
      beginGuard({
        runId: 'r3',
        kind: 'checklist',
        projectedPence: 2108,
        flags: noSpendFlags(),
        log: (l) => said.push(l),
        dir,
      }),
    ).toBeNull();
    expect(said[2]).toMatch(
      /^REFUSED: this run is projected to cost about £21\.08, over the £5\.00 cap for one run/,
    );
    // The same run with the cap raised by its flags starts.
    const raised = beginGuard({
      runId: 'r4',
      kind: 'checklist',
      projectedPence: 2108,
      flags: { ...noSpendFlags(), maxRunGbp: 25, maxDayGbp: 30 },
      log: (l) => said.push(l),
      dir,
    });
    expect(raised?.caps).toMatchObject({ runPence: 2500, dayPence: 3000 });
    raised!.finish('finished');
  });
});

describe('releaseOnSignal', () => {
  it('gives the lock back and closes the ledger entry when the process is told to end, and takes its handlers off when the run ends by itself', () => {
    const handlers = new Map<string, () => void>();
    vi.spyOn(process, 'once').mockImplementation(((signal: string, handler: () => void) => {
      handlers.set(signal, handler);
      return process;
    }) as never);
    const removed: string[] = [];
    vi.spyOn(process, 'removeListener').mockImplementation(((signal: string) => {
      removed.push(signal);
      return process;
    }) as never);
    const guard = beginGuard({
      runId: 'r1',
      kind: 'journeys',
      projectedPence: 10,
      flags: noSpendFlags(),
      log: () => {},
      dir,
    })!;
    guard.add(42);
    const exits: number[] = [];
    const off = releaseOnSignal(guard, (code) => exits.push(code));
    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
    handlers.get('SIGTERM')!();
    expect(exits).toEqual([130]);
    expect(fs.existsSync(path.join(dir, 'run.lock'))).toBe(false);
    expect(readLedger(dir).at(-1)).toMatchObject({ t: 'end', outcome: 'interrupted (SIGTERM)', pence: 42 });
    off();
    expect(removed.sort()).toEqual(['SIGINT', 'SIGTERM']);
  });
});
