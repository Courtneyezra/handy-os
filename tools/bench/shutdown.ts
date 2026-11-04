import type { BenchAccounting } from './model-client';

export async function drainBench(
  accounting: BenchAccounting,
  drains: (() => Promise<unknown>)[],
  finish: () => void,
): Promise<void> {
  accounting.stopping = true;
  await Promise.allSettled(drains.map(async (drain) => drain()));
  finish();
}

export async function startBenchDatabase<T>(start: () => Promise<T>): Promise<T> {
  const signals = ['SIGINT', 'SIGTERM'] as const;
  const previous = new Map(signals.map((signal) => [signal, process.listeners(signal)]));
  try {
    return await start();
  } finally {
    for (const signal of signals)
      for (const listener of process.listeners(signal))
        if (!previous.get(signal)!.includes(listener)) process.removeListener(signal, listener);
  }
}
