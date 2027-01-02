/**
 * Google Search Console for the growth skill (HAO-1300, part growth-search-console). The queue's
 * `growth.search_console` reads the live website's search queries and pages for the last 28 days with a
 * read-only key, once a week before the skill's wake, and keeps clicks, impressions and average position
 * by website page and query in `search_console_reads` (figures only; see `parseSearchAnalytics`).
 * `readGrowth` returns the latest read.
 *
 * The key is a Google service account that has the Search Console property's restricted (read-only)
 * permission, held by the worker alone (`SEARCH_CONSOLE_SERVICE_ACCOUNT`, with the property in
 * `SEARCH_CONSOLE_SITE`). Google refusing it is kept, not thrown: the founder's panel says so once
 * (`takeSearchConsoleRefusal`). Any other failure throws, so the queue tries again.
 */
import { createSign } from 'node:crypto';
import {
  parseInspection,
  parseSearchAnalytics,
  SEARCH_CONSOLE_DAYS,
  SEARCH_CONSOLE_LAG_DAYS,
  SEARCH_CONSOLE_MAX_ROWS,
  SearchConsoleFigures,
  systemActor,
  type GrowthSearchConsole,
  type SearchConsoleRow,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { addDays, ukDay } from '@handy-os/scheduling';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { SearchConsoleRefusedError } from './search-console-refused';

const { searchConsoleReads } = schema;

export { SearchConsoleRefusedError };

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const INSPECT_URL = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
const API_URL = 'https://www.googleapis.com/webmasters/v3/sites';
const READ_ONLY_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const READER = systemActor('search_console');

export interface SearchConsole {
  /** The page-and-query figures for `startDate` to `endDate`, both inclusive. */
  query(window: { startDate: string; endDate: string }): Promise<SearchConsoleRow[]>;
  /** What Google's URL Inspection says of one address of the property (`parseInspection`). */
  inspect(url: string, signal?: AbortSignal): Promise<ReturnType<typeof parseInspection>>;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/** A short-lived read-only token for the service account: a signed assertion, exchanged at Google's token endpoint. */
async function accessToken(
  account: ServiceAccount,
  fetchImpl: typeof fetch,
  now: Date,
  signal?: AbortSignal,
): Promise<string> {
  const issued = Math.floor(now.getTime() / 1000);
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: READ_ONLY_SCOPE,
      aud: TOKEN_URL,
      iat: issued,
      exp: issued + 3000,
    }),
  );
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${claims}`;
  let signature: Buffer;
  try {
    signature = createSign('RSA-SHA256').update(unsigned).sign(account.private_key);
  } catch {
    // A key that cannot sign is a bad key, whoever pasted it.
    throw new SearchConsoleRefusedError(400);
  }
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    ...(signal ? { signal } : {}),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature.toString('base64url')}`,
    }),
  });
  if ([400, 401, 403].includes(response.status)) throw new SearchConsoleRefusedError(response.status);
  if (!response.ok) throw new Error(`Google's token endpoint answered ${response.status}`);
  const answer = (await response.json()) as { access_token?: unknown };
  if (typeof answer.access_token !== 'string') throw new Error('Google gave no access token');
  return answer.access_token;
}

/**
 * The Search Console client, or null when the key or the property is not set: the read is then off.
 * The key never leaves this file: it is not logged, stored or put in an error.
 */
export function searchConsoleFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
  clock: () => Date = () => new Date(),
): SearchConsole | null {
  const raw = env.SEARCH_CONSOLE_SERVICE_ACCOUNT?.trim();
  const site = env.SEARCH_CONSOLE_SITE?.trim();
  if (!raw || !site) return null;
  let cached: { token: string; at: number } | null = null;
  const tokenFor = async (signal?: AbortSignal) => {
    const now = clock();
    // A token lasts under an hour; a run of hundreds of inspections reuses one.
    if (cached && now.getTime() - cached.at < 30 * 60_000) return cached.token;
    let account: ServiceAccount;
    try {
      account = JSON.parse(raw) as ServiceAccount;
      if (typeof account.client_email !== 'string' || typeof account.private_key !== 'string')
        throw new Error('not a service account');
    } catch {
      throw new SearchConsoleRefusedError(400);
    }
    const token = await accessToken(account, fetchImpl, now, signal);
    cached = { token, at: now.getTime() };
    return token;
  };
  return {
    async query(window) {
      const token = await tokenFor();
      const response = await fetchImpl(`${API_URL}/${encodeURIComponent(site)}/searchAnalytics/query`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...window,
          dimensions: ['page', 'query'],
          type: 'web',
          rowLimit: SEARCH_CONSOLE_MAX_ROWS * 4,
        }),
      });
      if ([401, 403].includes(response.status)) throw new SearchConsoleRefusedError(response.status);
      if (!response.ok) throw new Error(`Search Console answered ${response.status}`);
      return parseSearchAnalytics(await response.json());
    },
    async inspect(url, signal) {
      signal?.throwIfAborted();
      const token = await tokenFor(signal);
      // The token may have taken the whole of the time left: nothing is asked of Google after the cutoff.
      signal?.throwIfAborted();
      const response = await fetchImpl(INSPECT_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ inspectionUrl: url, siteUrl: site }),
        signal: signal ? AbortSignal.any([AbortSignal.timeout(30_000), signal]) : AbortSignal.timeout(30_000),
      });
      if ([401, 403].includes(response.status)) throw new SearchConsoleRefusedError(response.status);
      if (!response.ok) throw new Error(`URL Inspection answered ${response.status}`);
      return parseInspection(await response.json());
    },
  };
}

/** The 28 days a read covers when it runs on `now`: ending a few days back, where Search Console has settled. */
export function searchConsoleWindow(now: Date): { startDate: string; endDate: string } {
  const endDate = addDays(ukDay(now), -SEARCH_CONSOLE_LAG_DAYS);
  return { startDate: addDays(endDate, -(SEARCH_CONSOLE_DAYS - 1)), endDate };
}

export type SearchConsoleRun =
  { outcome: 'read'; rows: number } | { outcome: 'refused' } | { outcome: 'done' };

/**
 * One week's read. A week already on the record is not read again, so a replay or a second delivery costs
 * Google nothing. The call to Google is made outside any transaction.
 */
export async function runSearchConsoleRead(
  db: Database,
  business: { businessId: string },
  options: {
    client: SearchConsole;
    now: Date;
    runOn: string;
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
  },
): Promise<SearchConsoleRun> {
  const { client, now, runOn } = options;
  const done = await withBusiness(db, business, async (scope) => {
    const [row] = await scope.tx
      .select({ id: searchConsoleReads.id })
      .from(searchConsoleReads)
      .where(and(eq(searchConsoleReads.businessId, scope.businessId), eq(searchConsoleReads.runOn, runOn)));
    return row !== undefined;
  });
  if (done) return { outcome: 'done' };
  const window = searchConsoleWindow(now);
  let figures: SearchConsoleRow[] = [];
  let refused = false;
  try {
    figures = SearchConsoleFigures.parse(await client.query(window));
  } catch (error) {
    if (!(error instanceof SearchConsoleRefusedError)) throw error;
    refused = true;
  }
  return withBusiness(db, business, async (scope) => {
    await options.assertCurrent?.(scope);
    // A key Google keeps refusing is told once: only the first refusal after a good read waits to be shown.
    const [last] = await scope.tx
      .select({ state: searchConsoleReads.state })
      .from(searchConsoleReads)
      .where(eq(searchConsoleReads.businessId, scope.businessId))
      .orderBy(desc(searchConsoleReads.runOn))
      .limit(1);
    const inserted = await scope.tx
      .insert(searchConsoleReads)
      .values({
        businessId: scope.businessId,
        runOn,
        windowStart: window.startDate,
        windowEnd: window.endDate,
        state: refused ? 'refused' : 'read',
        figures,
        shownAt: refused && last?.state === 'refused' ? now : null,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: searchConsoleReads.id });
    const [row] = inserted;
    if (!row) return { outcome: 'done' as const };
    await appendEvent(scope, {
      type: 'search_console.read',
      actor: READER,
      subjectId: row.id,
      payload: { state: refused ? 'refused' : 'read', rows: figures.length },
      idempotencyKey: `search_console.read:${runOn}`,
      occurredAt: now,
    });
    return refused ? { outcome: 'refused' as const } : { outcome: 'read' as const, rows: figures.length };
  });
}

/** The latest good read, as `read_growth` returns it; null when none has been read. */
export async function latestSearchConsole(scope: BusinessScope): Promise<GrowthSearchConsole | null> {
  const [row] = await scope.tx
    .select({
      windowStart: searchConsoleReads.windowStart,
      windowEnd: searchConsoleReads.windowEnd,
      figures: searchConsoleReads.figures,
    })
    .from(searchConsoleReads)
    .where(and(eq(searchConsoleReads.businessId, scope.businessId), eq(searchConsoleReads.state, 'read')))
    .orderBy(desc(searchConsoleReads.runOn))
    .limit(1);
  return row
    ? {
        windowStart: row.windowStart,
        windowEnd: row.windowEnd,
        rows: SearchConsoleFigures.parse(row.figures),
      }
    : null;
}

/**
 * Whether Google refused the key and the founder has not been told: returns when it was, and marks it
 * told in the same transaction, so a second look finds nothing.
 */
export async function takeSearchConsoleRefusal(
  scope: BusinessScope,
  by: Parameters<typeof appendEvent>[1]['actor'],
  now: Date,
): Promise<{ at: string } | null> {
  const [latest] = await scope.tx
    .select({ state: searchConsoleReads.state })
    .from(searchConsoleReads)
    .where(eq(searchConsoleReads.businessId, scope.businessId))
    .orderBy(desc(searchConsoleReads.runOn))
    .limit(1);
  // A good read since the refusal means the key works again: there is nothing to tell.
  if (latest?.state !== 'refused') return null;
  const rows = await scope.tx
    .update(searchConsoleReads)
    .set({ shownAt: now })
    .where(
      and(
        eq(searchConsoleReads.businessId, scope.businessId),
        eq(searchConsoleReads.state, 'refused'),
        isNull(searchConsoleReads.shownAt),
      ),
    )
    .returning({ id: searchConsoleReads.id, at: searchConsoleReads.createdAt });
  for (const row of rows)
    await appendEvent(scope, {
      type: 'search_console.refusal_shown',
      actor: by,
      subjectId: row.id,
      payload: {},
      idempotencyKey: `search_console.refusal_shown:${row.id}`,
      occurredAt: now,
    });
  const newest = rows.map((row) => row.at.getTime()).sort((a, b) => b - a)[0];
  return newest === undefined ? null : { at: new Date(newest).toISOString() };
}
