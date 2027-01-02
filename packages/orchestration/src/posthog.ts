/**
 * PostHog's visits for the growth skill (HAO-2145, part growth-posthog-read). The queue's `growth.posthog`
 * calls the saved Endpoint `handy_growth_visits` once a week before the skill's wake, with a read-only
 * personal API key, and keeps visitors and visits by landing page, campaign and page-test version
 * in `posthog_reads` (figures only; see `parsePostHogEndpoint`). `readGrowth` returns the latest read beside
 * the record's enquiries and paid jobs.
 *
 * The key is a PostHog personal API key with the `endpoint:read` scope alone (the Query read scope cannot
 * run an Endpoint), on Handy's project only, held by the worker alone (`POSTHOG_PERSONAL_API_KEY`, with
 * `POSTHOG_PROJECT_ID` and, for the cloud region, `POSTHOG_APP_HOST`). PostHog refusing it is kept, not
 * thrown: the week's growth report says so in one line (`postHogRefusedFor`). Any other failure throws, so the queue
 * tries again, and past its attempts the week simply has no read.
 */
import {
  paidPer100Visits,
  parsePostHogEndpoint,
  parseWebsiteVersionToken,
  POSTHOG_DAYS,
  POSTHOG_ENDPOINT,
  postHogCampaignKey,
  PostHogFigures,
  systemActor,
  type GrowthVisitGroup,
  type GrowthVisits,
  type PostHogRow,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { addDays, ukDay } from '@handy-os/scheduling';
import { and, desc, eq } from 'drizzle-orm';

const { pageRecords, posthogReads } = schema;

const READER = systemActor('posthog');
/** The one host the read key is ever sent to: Handy's PostHog project is on the EU cloud. */
export const POSTHOG_APP_HOST = 'https://eu.posthog.com';
/** How long one call may take, its body included: a hung connection must not hold the queue's attempt open. */
export const POSTHOG_TIMEOUT_MS = 30_000;

/** PostHog would not let the key run the Endpoint: wrong, revoked or without the endpoint scope. Not worth a retry. A missing Endpoint is not this: it is a fault to fix, so it throws and the queue tells nobody. */
export class PostHogRefusedError extends Error {
  constructor(readonly status: number) {
    super(`PostHog refused the read key (${status})`);
    this.name = 'PostHogRefusedError';
  }
}

export interface PostHog {
  /** The Endpoint's figures over `window`, both days inclusive, in UK days as the record's are. */
  visits(
    window: { startDate: string; endDate: string },
    /** The business's published page records' paths, which a landing page may be. */
    published?: ReadonlySet<string>,
  ): Promise<PostHogRow[]>;
}

/**
 * The PostHog client, or null when the key or the project is not set, or when `POSTHOG_APP_HOST` names any
 * host but the EU cloud's: the read is then off, so the bearer key is never sent anywhere else, and a
 * redirect is an error, so it is never forwarded. The key never leaves this file: it is not logged, stored
 * or put in an error.
 */
export function postHogFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = POSTHOG_TIMEOUT_MS,
): PostHog | null {
  const key = env.POSTHOG_PERSONAL_API_KEY?.trim();
  const project = env.POSTHOG_PROJECT_ID?.trim();
  if (!key || !project || !/^\d+$/.test(project)) return null;
  const host = (env.POSTHOG_APP_HOST?.trim() || POSTHOG_APP_HOST).replace(/\/+$/, '');
  if (host !== POSTHOG_APP_HOST) return null;
  return {
    async visits(window, published) {
      const response = await fetchImpl(`${host}/api/projects/${project}/endpoints/${POSTHOG_ENDPOINT}/run`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        // The Endpoint's query reads these two UK days, so its visits cover the days the record's jobs do.
        body: JSON.stringify({ variables: { date_from: window.startDate, date_to: window.endDate } }),
      });
      if ([401, 403].includes(response.status)) throw new PostHogRefusedError(response.status);
      if (!response.ok) throw new Error(`PostHog answered ${response.status}`);
      return parsePostHogEndpoint(await response.json(), { published });
    },
  };
}

/** The 28 UK days a read covers when it runs on `now`, ending the day before; the record's jobs are counted over the same days. */
export function postHogWindow(now: Date): { startDate: string; endDate: string } {
  const endDate = addDays(ukDay(now), -1);
  return { startDate: addDays(endDate, -(POSTHOG_DAYS - 1)), endDate };
}

export type PostHogRun = { outcome: 'read'; rows: number } | { outcome: 'refused' } | { outcome: 'done' };

/**
 * One week's read. A week already on the record is not read again, so a replay or a second delivery costs
 * PostHog nothing. The call to PostHog is made outside any transaction.
 */
export async function runPostHogRead(
  db: Database,
  business: { businessId: string },
  options: {
    client: PostHog;
    now: Date;
    runOn: string;
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
  },
): Promise<PostHogRun> {
  const { client, now, runOn } = options;
  const done = await withBusiness(db, business, async (scope) => {
    const [row] = await scope.tx
      .select({ id: posthogReads.id })
      .from(posthogReads)
      .where(and(eq(posthogReads.businessId, scope.businessId), eq(posthogReads.runOn, runOn)));
    return row !== undefined;
  });
  if (done) return { outcome: 'done' };
  const window = postHogWindow(now);
  const published = await withBusiness(db, business, (scope) => publishedPagePaths(scope));
  let figures: PostHogRow[] = [];
  let refused = false;
  try {
    figures = PostHogFigures.parse(await client.visits(window, published));
  } catch (error) {
    if (!(error instanceof PostHogRefusedError)) throw error;
    refused = true;
  }
  return withBusiness(db, business, async (scope) => {
    await options.assertCurrent?.(scope);
    const inserted = await scope.tx
      .insert(posthogReads)
      .values({
        businessId: scope.businessId,
        runOn,
        windowStart: window.startDate,
        windowEnd: window.endDate,
        state: refused ? 'refused' : 'read',
        figures,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: posthogReads.id });
    const [row] = inserted;
    if (!row) return { outcome: 'done' as const };
    await appendEvent(scope, {
      type: 'posthog.read',
      actor: READER,
      subjectId: row.id,
      payload: { state: refused ? 'refused' : 'read', rows: figures.length },
      idempotencyKey: `posthog.read:${runOn}`,
      occurredAt: now,
    });
    return refused ? { outcome: 'refused' as const } : { outcome: 'read' as const, rows: figures.length };
  });
}

/** What the record counted on one key over the read's window: enquiries (jobs begun) and paid jobs. */
export interface RecordCounts {
  enquiries: ReadonlyMap<string, number>;
  paid: ReadonlyMap<string, number>;
}

function groupVisits(
  rows: readonly PostHogRow[],
  key: (row: PostHogRow) => string | null,
  counts: RecordCounts,
): GrowthVisitGroup[] {
  const groups = new Map<string, { visitors: number; visits: number }>();
  for (const row of rows) {
    const name = key(row);
    if (name === null) continue;
    const sum = groups.get(name) ?? { visitors: 0, visits: 0 };
    // Visitors are added across the rows a key spans, so a visitor who came twice by two routes counts in both.
    sum.visitors += row.visitors;
    sum.visits += row.visits;
    groups.set(name, sum);
  }
  return [...groups]
    .map(([group, sum]) => {
      const paid = counts.paid.get(group) ?? 0;
      return {
        group,
        ...sum,
        taps: null,
        enquiries: counts.enquiries.get(group) ?? 0,
        paid,
        paidPer100Visits: paidPer100Visits(paid, sum.visits),
      };
    })
    .sort((a, b) => b.visits - a.visits || a.group.localeCompare(b.group));
}

/** The latest good read with the record's counts on the same keys, as `read_growth` returns it; null when none has been read. */
export async function latestVisits(
  scope: BusinessScope,
  countsOf: (window: { windowStart: string; windowEnd: string }) => Promise<{
    page: RecordCounts;
    campaign: RecordCounts;
    version: RecordCounts;
  }>,
): Promise<GrowthVisits | null> {
  const [row] = await scope.tx
    .select({
      runOn: posthogReads.runOn,
      windowStart: posthogReads.windowStart,
      windowEnd: posthogReads.windowEnd,
      figures: posthogReads.figures,
    })
    .from(posthogReads)
    .where(and(eq(posthogReads.businessId, scope.businessId), eq(posthogReads.state, 'read')))
    .orderBy(desc(posthogReads.runOn))
    .limit(1);
  if (!row) return null;
  const figures = PostHogFigures.parse(row.figures);
  const counts = await countsOf(row);
  return {
    runOn: row.runOn,
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    byPage: groupVisits(figures, (r) => r.page, counts.page),
    byCampaign: groupVisits(figures, postHogCampaignKey, counts.campaign),
    byVersion: groupVisits(figures, (r) => r.version, counts.version).flatMap((group) => {
      const parsed = parseWebsiteVersionToken(group.group);
      return parsed ? [{ ...group, test: parsed.test }] : [];
    }),
  };
}

/** The paths of the business's published page records, as a landing page or a job's first touch may name them. */
export async function publishedPagePaths(scope: BusinessScope): Promise<ReadonlySet<string>> {
  const rows = await scope.tx
    .select({ path: pageRecords.path })
    .from(pageRecords)
    .where(and(eq(pageRecords.businessId, scope.businessId), eq(pageRecords.state, 'published')));
  return new Set(rows.map((row) => row.path));
}

/**
 * Whether PostHog refused the key for the week's read, as the week's `posthog.read` event records it: the event
 * is the durable fact the growth report's one line reads, so the line never depends on a table a later change
 * could rewrite.
 */
export async function postHogRefusedFor(scope: BusinessScope, runOn: string): Promise<boolean> {
  const [row] = await scope.tx
    .select({ payload: schema.events.payload })
    .from(schema.events)
    .where(
      and(
        eq(schema.events.businessId, scope.businessId),
        eq(schema.events.type, 'posthog.read'),
        eq(schema.events.idempotencyKey, `posthog.read:${runOn}`),
      ),
    )
    .limit(1);
  return (row?.payload as { state?: string } | undefined)?.state === 'refused';
}
