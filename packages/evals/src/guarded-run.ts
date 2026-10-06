/**
 * What the eval scripts share for the spend cap and the run lock (spend-guard.ts): the flags, the
 * refusal before anything is driven, and giving the lock back when the process is interrupted.
 * Every runner goes through it, so every kind of run is held to one rule.
 *
 * Lifted from handyservices-app (server/evals/comms-v2/guarded-run.ts at edbcea0) with its rules unchanged.
 */
import { capsFrom, gbp, SpendGuard, SpendRefusal } from './spend-guard';

export interface SpendFlags {
  maxRunGbp: number | null;
  maxDayGbp: number | null;
  allowParallel: boolean;
}

export const noSpendFlags = (): SpendFlags => ({ maxRunGbp: null, maxDayGbp: null, allowParallel: false });

/** The exit code of a run the spend cap or the run lock refused or stopped: neither a red line (1) nor a clean run (0). */
export const EXIT_SPEND = 3;

/** Reads `--max-run-gbp <n>`, `--max-day-gbp <n>` and `--allow-parallel` into `flags`; false for any other argument. */
export function takeSpendFlag(k: string, value: () => string, flags: SpendFlags): boolean {
  const amount = () => {
    const n = Number(value());
    if (!Number.isFinite(n) || n <= 0)
      throw new Error(`${k} needs an amount in pounds above 0, for example ${k} 8`);
    return n;
  };
  if (k === '--max-run-gbp') flags.maxRunGbp = amount();
  else if (k === '--max-day-gbp') flags.maxDayGbp = amount();
  else if (k === '--allow-parallel') flags.allowParallel = true;
  else return false;
  return true;
}

/**
 * Take the run's hold on the caps and the lock, before a door is opened or a word is driven. Null
 * when the run is refused, with the reason already said. `dir` and `now` are for tests.
 */
export function beginGuard(o: {
  runId: string;
  kind: string;
  projectedPence: number;
  flags: SpendFlags;
  log: (line: string) => void;
  dir?: string;
  now?: () => Date;
}): SpendGuard | null {
  const caps = capsFrom(o.flags);
  try {
    const guard = SpendGuard.begin({
      runId: o.runId,
      kind: o.kind,
      projectedPence: o.projectedPence,
      caps,
      dir: o.dir,
      now: o.now,
    });
    o.log(
      `spend: projected about ${gbp(o.projectedPence)}; cap ${gbp(caps.runPence)} for this run and ${gbp(caps.dayPence)} for 24 hours on this machine (${gbp(guard.dayBeforePence)} spent in the last 24 hours)`,
    );
    if (guard.beside)
      o.log(
        `spend: running beside ${guard.beside.kind} run ${guard.beside.runId} (process ${guard.beside.pid}) because it was told to; both count towards the 24-hour cap`,
      );
    return guard;
  } catch (err) {
    if (!(err instanceof SpendRefusal)) throw err;
    o.log(`REFUSED: ${err.message}`);
    return null;
  }
}

/**
 * Give the lock back and close the ledger entry if the process is interrupted or told to end, then
 * leave. Answers the function that takes the handlers off again once the run has ended by itself.
 */
export function releaseOnSignal(
  guard: SpendGuard,
  exit: (code: number) => void = (code) => process.exit(code),
): () => void {
  const handlers = (['SIGINT', 'SIGTERM'] as const).map((signal) => {
    const handler = () => {
      guard.finish(`interrupted (${signal})`);
      exit(130);
    };
    process.once(signal, handler);
    return [signal, handler] as const;
  });
  return () => {
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
  };
}
