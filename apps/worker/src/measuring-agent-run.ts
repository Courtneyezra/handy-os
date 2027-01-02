/**
 * The measuring agent's weekly run on the queue. The clock is the queue row: a `measuring_agent.weekly`
 * job named for its Monday, which puts the next Monday's on the queue before it reads. A week where the run fails
 * is retried by the queue and, past its attempts, the next Monday's run reads the same links. Once the run is
 * on the record it queues the growth skill's `growth.weekly` for the same Monday, so growth always follows it.
 */
import { enqueueJob, withBusiness, type Database } from '@handy-os/db';
import { growthDraftingOn } from '@handy-os/orchestration';
import { runCustomerPrice, runMeasuringAgent } from '@handy-os/quoting';

const RUN_HOUR_UTC = 6;
const DAY_MS = 86_400_000;
/** The Search Console read goes on the clock this long before the Monday it feeds, so it is on the record first. */
const SEARCH_CONSOLE_LEAD_MS = 12 * 3_600_000;
/** The indexing check starts this long after the Search Console read it reports on. */
const PAGE_INDEXING_DELAY_MS = 15 * 60_000;

/** The Monday, at six in the morning UTC, that follows `now`: as a date, and the instant. */
export function nextAgentRun(now: Date): { runOn: string; at: Date } {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), RUN_HOUR_UTC));
  let at = day;
  while (at.getUTCDay() !== 1 || at.getTime() <= now.getTime()) at = new Date(at.getTime() + DAY_MS);
  return { runOn: at.toISOString().slice(0, 10), at };
}

export const GROWTH_WEEKLY_DEDUPE = (runOn: string) => `growth.weekly:${runOn}`;
export const SEARCH_CONSOLE_DEDUPE = (runOn: string) => `growth.search_console:${runOn}`;
export const MAPS_RANK_DEDUPE = (runOn: string) => `growth.maps_rank:${runOn}`;
/** The month's rival-ad scan starts this long after the week's Maps read, which it takes its rivals from. */
const AD_SCAN_DELAY_MS = 60 * 60_000;
export const AD_SCAN_DEDUPE = (runOn: string) => `growth.ad_scan:${runOn.slice(0, 7)}`;
export const PAGE_INDEXING_DEDUPE = (runOn: string) => `growth.page_indexing:${runOn}`;
export const MEASURING_AGENT_DEDUPE = (runOn: string) => `measuring_agent.weekly:${runOn}`;

export async function scheduleMeasuringAgent(db: Database, business: { businessId: string }, now: Date) {
  return withBusiness(db, business, async (scope) => {
    const { runOn, at } = nextAgentRun(now);
    const { enqueued } = await enqueueJob(
      scope,
      {
        type: 'measuring_agent.weekly',
        payload: { runOn },
        dedupeKey: MEASURING_AGENT_DEDUPE(runOn),
        runAt: at,
      },
      now,
    );
    // Read-only and kept whether or not the founder has drafting on, so the first week after switching it on has figures.
    await enqueueJob(
      scope,
      {
        type: 'growth.search_console',
        payload: { runOn },
        dedupeKey: SEARCH_CONSOLE_DEDUPE(runOn),
        runAt: new Date(Math.max(now.getTime(), at.getTime() - SEARCH_CONSOLE_LEAD_MS)),
      },
      now,
    );
    // Its own job, so DataForSEO being slow or down never holds the Search Console read.
    await enqueueJob(
      scope,
      {
        type: 'growth.maps_rank',
        payload: { runOn },
        dedupeKey: MAPS_RANK_DEDUPE(runOn),
        runAt: new Date(Math.max(now.getTime(), at.getTime() - SEARCH_CONSOLE_LEAD_MS)),
      },
      now,
    );
    // Once a month, on the first Monday, as its own job so a slow provider never holds the week's reads.
    if (Number(runOn.slice(8, 10)) <= 7)
      await enqueueJob(
        scope,
        {
          type: 'growth.ad_scan',
          payload: { runOn },
          dedupeKey: AD_SCAN_DEDUPE(runOn),
          runAt: new Date(Math.max(now.getTime(), at.getTime() - SEARCH_CONSOLE_LEAD_MS) + AD_SCAN_DELAY_MS),
        },
        now,
      );
    // A quarter of an hour after the read, as its own job: the read it reports on is on the record first.
    await enqueueJob(
      scope,
      {
        type: 'growth.page_indexing',
        payload: { runOn },
        dedupeKey: PAGE_INDEXING_DEDUPE(runOn),
        runAt: new Date(
          Math.max(now.getTime(), at.getTime() - SEARCH_CONSOLE_LEAD_MS) + PAGE_INDEXING_DELAY_MS,
        ),
      },
      now,
    );
    return { runOn, enqueued };
  });
}

/** The handler: put the next Monday on the clock, then run this week's, which a second delivery does not repeat. */
export async function weeklyMeasuringAgent(
  db: Database,
  business: { businessId: string },
  now: Date,
  runOn: string,
) {
  // The next Monday goes on the clock first, so a run that fails past its attempts does not stop the weeks after it.
  const { runOn: next } = await scheduleMeasuringAgent(db, business, now);
  const report = await withBusiness(db, business, (scope) => runMeasuringAgent(scope, now, runOn));
  // Its own transaction: a failed price run is retried with the queue's delivery, and the page-test
  // run above is already on record and answers itself the second time.
  const customerPrice = await withBusiness(db, business, (scope) => runCustomerPrice(scope, now, runOn));
  // The growth skill wakes after the measuring agent's run is on the record, and only while the founder has it on.
  await withBusiness(db, business, async (scope) => {
    if (await growthDraftingOn(scope))
      await enqueueJob(
        scope,
        { type: 'growth.weekly', payload: { runOn }, dedupeKey: GROWTH_WEEKLY_DEDUPE(runOn), runAt: now },
        now,
      );
  });
  return { report, customerPrice, next };
}
