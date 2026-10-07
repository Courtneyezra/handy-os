/**
 * The desk's clock in production: one pass at a time, every interval, until stopped. Stopping
 * tells the pass in hand to take no further turn, and waits for the turn it is on, so the database
 * is never closed under a customer's turn and a stop waits for one turn, not a whole pass.
 */
export interface DeskLoop {
  /** No new pass or turn starts; resolves once the pass already running has finished. */
  stop(): Promise<void>;
}

export function startDeskLoop(
  pass: (draining: () => boolean) => Promise<void>,
  intervalMs = 1_000,
): DeskLoop {
  let running: Promise<void> | null = null;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped || running) return;
    running = pass(() => stopped).finally(() => {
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
