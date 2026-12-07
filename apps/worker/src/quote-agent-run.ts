/**
 * The measuring agent's weekly run on the queue. The clock is the queue row: a `quote_agent.weekly`
 * job named for its Monday, which, once run, enqueues the next Monday's. A week where the run fails
 * is retried by the queue and, past its attempts, the next Monday's run reads the same links.
 */
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';
import { runQuoteAgent } from '@handy-os/quoting';

const RUN_HOUR_UTC = 6;
const DAY_MS = 86_400_000;

/** The Monday, at six in the morning UTC, that follows `now`: as a date, and the instant. */
export function nextAgentRun(now: Date): { runOn: string; at: Date } {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), RUN_HOUR_UTC));
  let at = day;
  while (at.getUTCDay() !== 1 || at.getTime() <= now.getTime()) at = new Date(at.getTime() + DAY_MS);
  return { runOn: at.toISOString().slice(0, 10), at };
}

export const QUOTE_AGENT_DEDUPE = (runOn: string) => `quote_agent.weekly:${runOn}`;

export async function scheduleQuoteAgent(db: Database, business: { businessId: string }, now: Date) {
  return withBusiness(db, business, async (scope) => {
    const { runOn, at } = nextAgentRun(now);
    const { enqueued } = await enqueueJob(
      scope,
      {
        type: 'quote_agent.weekly',
        payload: { runOn },
        dedupeKey: QUOTE_AGENT_DEDUPE(runOn),
        runAt: at,
      },
      now,
    );
    return { runOn, enqueued };
  });
}

/** The handler: run the week, then put the next Monday on the clock. */
export async function weeklyQuoteAgent(db: Database, business: { businessId: string }, now: Date) {
  // The next Monday goes on the clock first, so a run that fails past its attempts does not stop the weeks after it.
  const { runOn: next } = await scheduleQuoteAgent(db, business, now);
  const report = await withBusiness(db, business, (scope) => runQuoteAgent(scope, now));
  return { report, next };
}
