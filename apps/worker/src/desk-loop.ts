/**
 * The desk's clock in production: one pass at a time, every interval, until stopped. Stopping
 * waits for the pass already running, so the database is never closed under a customer's turn.
 */
export interface DeskLoop {
  /** No new pass starts; resolves once the pass already running has finished. */
  stop(): Promise<void>;
}

export function startDeskLoop(pass: () => Promise<void>, intervalMs = 1_000): DeskLoop {
  let running: Promise<void> | null = null;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped || running) return;
    running = pass().finally(() => {
      running = null;
    });
  }, intervalMs);
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
