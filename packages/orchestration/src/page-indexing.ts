/**
 * The weekly indexing check (HAO-725, the growth skill's report-only look at Google's listing). Its own
 * queue job, `growth.page_indexing`, a quarter of an hour after the Search Console read: which pages of the
 * website's own sitemap does Google have, and why not the rest. It asks Google's URL Inspection about every
 * sitemap page and its www twin and fetches each sitemap page itself for the site's own faults. It keeps
 * one row a page a week (`page_indexing_reads`), and the founder's panel is told only what changed. It
 * drives nothing else: no ranking, no draft. Figures and addresses only.
 *
 * `collectPageIndexing` never throws, stops at `PAGE_INDEXING_MAX_INSPECTIONS` addresses and within a time
 * budget, so the job never holds the queue's worker for long; one page that fails is left out of the week.
 */
import {
  PAGE_INDEXING_MAX_INSPECTIONS,
  PageIndexingNews,
  PageIndexingRow,
  pageIndexReasonKey,
  pageIndexReason,
  siteFaultOf,
  sitemapLocations,
  sitemapPagePath,
  systemActor,
  type Actor,
  type GrowthPageIndexing,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { and, desc, eq, isNull, lt } from 'drizzle-orm';
import type { SearchConsole } from './search-console';
import { SearchConsoleRefusedError } from './search-console-refused';

const { pageIndexingReads, pageIndexingWeeks } = schema;

const CONCURRENCY = 5;
const FETCH_MS = 15_000;
/** One run's time for Google and the website: the queue's claim on the job lasts five minutes. */
const INDEXING_BUDGET_MS = 120_000;
const READER = systemActor('search_console');

/**
 * The pages of the website's own flat sitemap, which is its public list. A redirect is not followed and
 * answers nothing: the request never leaves the configured website.
 */
async function sitemapPaths(origin: string, fetchImpl: typeof fetch, stop: AbortSignal): Promise<string[]> {
  const host = new URL(origin).host;
  const response = await fetchImpl(`${origin}/sitemap.xml`, {
    redirect: 'manual',
    signal: AbortSignal.any([AbortSignal.timeout(FETCH_MS), stop]),
  });
  if (response.status !== 200) throw new Error(`the sitemap answered ${response.status}`);
  const sitemap = await response.text();
  const paths = sitemapLocations(sitemap).flatMap((loc) => {
    const path = sitemapPagePath(loc, host);
    return path === null ? [] : [path];
  });
  return [...new Set(paths)];
}

/** What the page itself answers, as a fault; null when it is sound or could not be reached at all. */
async function siteFaultFor(url: string, fetchImpl: typeof fetch, stop: AbortSignal) {
  try {
    // Redirects are not followed: a page that sends visitors elsewhere is the fault.
    const response = await fetchImpl(url, {
      redirect: 'manual',
      signal: AbortSignal.any([AbortSignal.timeout(FETCH_MS), stop]),
      headers: { 'user-agent': 'handy-os-indexing-check' },
    });
    return siteFaultOf(
      {
        status: response.status,
        robotsHeader: response.headers.get('x-robots-tag'),
        html: response.status === 200 ? await response.text() : '',
      },
      url,
    );
  } catch {
    // An unreachable page says nothing about its own markup; Google's answer still stands.
    return null;
  }
}

/**
 * Every sitemap page and its www twin, inspected, at most `PAGE_INDEXING_MAX_INSPECTIONS` addresses, within
 * `budgetMs`. Never throws: no sitemap, Google refusing inspection or the budget running out is an empty or
 * shorter week. `complete` says every website address asked about answered: only then do the rows stand for
 * the whole sitemap.
 */
export async function collectPageIndexing(
  client: Pick<SearchConsole, 'inspect'>,
  options: { origin: string; fetchImpl: typeof fetch; budgetMs?: number; signal?: AbortSignal },
): Promise<{ rows: PageIndexingRow[]; complete: boolean }> {
  const { origin, fetchImpl } = options;
  const until = Date.now() + (options.budgetMs ?? INDEXING_BUDGET_MS);
  // One signal for the whole Google call, token included: the cutoff or the worker's shutdown ends it at once.
  const stop = AbortSignal.any([
    AbortSignal.timeout(Math.max(0, until - Date.now())),
    ...(options.signal ? [options.signal] : []),
  ]);
  let paths: string[];
  try {
    paths = await sitemapPaths(origin, fetchImpl, stop);
  } catch {
    return { rows: [], complete: false };
  }
  const base = new URL(origin);
  const twin = base.host.startsWith('www.') ? null : `${base.protocol}//www.${base.host}`;
  const addresses = paths.length * (twin ? 2 : 1);
  const work = paths
    .flatMap((path) => [
      { host: 'site' as const, path, url: `${origin}${path === '/' ? '/' : path}` },
      ...(twin ? [{ host: 'www' as const, path, url: `${twin}${path === '/' ? '/' : path}` }] : []),
    ])
    .slice(0, PAGE_INDEXING_MAX_INSPECTIONS);
  const rows = new Map<number, PageIndexingRow>();
  let refused = false;
  let next = 0;
  const worker = async () => {
    // The limit is checked before every inspection, so work that has not started never starts late.
    while (!refused && !stop.aborted && Date.now() < until) {
      const at = next++;
      const item = work[at];
      if (!item) return;
      try {
        const [inspected, siteFault] = await Promise.all([
          client.inspect(item.url, stop),
          item.host === 'site' ? siteFaultFor(item.url, fetchImpl, stop) : Promise.resolve(null),
        ]);
        rows.set(at, PageIndexingRow.parse({ host: item.host, path: item.path, ...inspected, siteFault }));
      } catch (error) {
        if (error instanceof SearchConsoleRefusedError) refused = true;
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const kept = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, row]) => row);
  const asked = work.filter((item) => item.host === 'site').length;
  return {
    rows: kept,
    // A sitemap larger than one run's cap is a sample: it is kept, but never told as the whole site.
    complete:
      asked > 0 &&
      addresses <= PAGE_INDEXING_MAX_INSPECTIONS &&
      kept.filter((row) => row.host === 'site').length === asked,
  };
}

const reasonOfRow = (row: {
  inGoogle: boolean;
  coverageState: string | null;
  siteFault: PageIndexingRow['siteFault'];
}) => pageIndexReason(row);

/**
 * Keeps the week's rows. When every website address answered (`complete`), it also works out what changed
 * since the last comparable read: a page that left the index, or one now out for a reason it was not out
 * for before (a page never seen before counts). The news and whether there is any is returned; a change in
 * how many pages Google has counts, and is told as the count. An incomplete week keeps its rows and tells
 * nothing, and the next complete week compares against the last complete one.
 */
export async function keepPageIndexing(
  scope: BusinessScope,
  input: { runOn: string; rows: PageIndexingRow[]; complete: boolean; now: Date; actor: Actor },
): Promise<{ news: PageIndexingNews; changed: boolean } | null> {
  const { runOn, rows, now } = input;
  for (const row of rows) {
    const [inserted] = await scope.tx
      .insert(pageIndexingReads)
      .values({
        businessId: scope.businessId,
        runOn,
        host: row.host,
        path: row.path,
        inGoogle: row.inGoogle,
        coverageState: row.coverageState,
        lastCrawlAt: row.lastCrawlAt ? new Date(row.lastCrawlAt) : null,
        siteFault: row.siteFault,
        createdAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: pageIndexingReads.id });
    if (!inserted) continue;
    // The key is the row's own id: a path is the website's and never belongs in the append-only record.
    await appendEvent(scope, {
      type: 'page_indexing.inspected',
      actor: input.actor,
      subjectId: inserted.id,
      payload: { host: row.host, inGoogle: row.inGoogle },
      idempotencyKey: `page_indexing.inspected:${inserted.id}`,
      occurredAt: now,
    });
  }
  if (!input.complete) return null;
  const [previous] = await scope.tx
    .select({ runOn: pageIndexingWeeks.runOn })
    .from(pageIndexingWeeks)
    .where(and(eq(pageIndexingWeeks.businessId, scope.businessId), lt(pageIndexingWeeks.runOn, runOn)))
    .orderBy(desc(pageIndexingWeeks.runOn))
    .limit(1);
  const before = new Map<string, { inGoogle: boolean; key: string | null }>();
  if (previous) {
    const earlier = await scope.tx
      .select()
      .from(pageIndexingReads)
      .where(
        and(
          eq(pageIndexingReads.businessId, scope.businessId),
          eq(pageIndexingReads.runOn, previous.runOn),
          eq(pageIndexingReads.host, 'site'),
        ),
      );
    for (const row of earlier) before.set(row.path, { inGoogle: row.inGoogle, key: pageIndexReasonKey(row) });
  }
  const listed = rows.filter((row) => row.host === 'site');
  const pages: PageIndexingNews['pages'] = [];
  for (const row of listed) {
    const reason = reasonOfRow(row);
    if (!reason) continue;
    const was = before.get(row.path);
    if (was?.inGoogle) pages.push({ path: row.path, change: 'left_index', reason });
    else if (!was || was.key !== pageIndexReasonKey(row))
      pages.push({ path: row.path, change: 'new_reason', reason });
  }
  const inGoogle = listed.filter((row) => row.inGoogle).length;
  const wasIn = [...before.values()].filter((page) => page.inGoogle).length;
  const changed = pages.length > 0 || !previous || before.size !== listed.length || wasIn !== inGoogle;
  const news = { listed: listed.length, inGoogle, pages };
  // A week of its own, not a column of the performance read: the notice must not wait for that row.
  const [week] = await scope.tx
    .insert(pageIndexingWeeks)
    .values({ businessId: scope.businessId, runOn, news, shownAt: changed ? null : now, createdAt: now })
    .onConflictDoNothing()
    .returning({ id: pageIndexingWeeks.id });
  if (week)
    await appendEvent(scope, {
      type: 'page_indexing.kept',
      actor: input.actor,
      subjectId: week.id,
      payload: { listed: news.listed, inGoogle: news.inGoogle },
      idempotencyKey: `page_indexing.kept:${week.id}`,
      occurredAt: now,
    });
  return { news, changed };
}

/**
 * What changed in the indexing check since the founder was last told, told once: the newest count and
 * every page named since that is still out of Google. The untold weeks are claimed by one update, and only
 * the weeks this call won are told, so two requests at once cannot both tell them.
 */
export async function takePageIndexingNews(
  scope: BusinessScope,
  by: Actor,
  now: Date,
): Promise<PageIndexingNews | null> {
  const won = await scope.tx
    .update(pageIndexingWeeks)
    .set({ shownAt: now })
    .where(and(eq(pageIndexingWeeks.businessId, scope.businessId), isNull(pageIndexingWeeks.shownAt)))
    .returning({
      id: pageIndexingWeeks.id,
      runOn: pageIndexingWeeks.runOn,
      news: pageIndexingWeeks.news,
    });
  const newest = won.sort((a, b) => b.runOn.localeCompare(a.runOn))[0];
  if (!newest) return null;
  const out = new Set(
    (
      await scope.tx
        .select({ path: pageIndexingReads.path, inGoogle: pageIndexingReads.inGoogle })
        .from(pageIndexingReads)
        .where(
          and(
            eq(pageIndexingReads.businessId, scope.businessId),
            eq(pageIndexingReads.runOn, newest.runOn),
            eq(pageIndexingReads.host, 'site'),
          ),
        )
    )
      .filter((row) => !row.inGoogle)
      .map((row) => row.path),
  );
  const named = new Map<string, PageIndexingNews['pages'][number]>();
  // Oldest first, so a later week's reason for a page replaces an earlier one.
  for (const week of [...won].sort((a, b) => a.runOn.localeCompare(b.runOn)))
    for (const page of PageIndexingNews.parse(week.news).pages)
      if (out.has(page.path)) named.set(page.path, page);
  for (const week of won)
    await appendEvent(scope, {
      type: 'page_indexing.news_shown',
      actor: by,
      subjectId: week.id,
      payload: {},
      idempotencyKey: `page_indexing.news_shown:${week.id}`,
      occurredAt: now,
    });
  const { listed, inGoogle } = PageIndexingNews.parse(newest.news);
  return { listed, inGoogle, pages: [...named.values()] };
}

/**
 * The job: the week's check for one business. A week already kept is not checked again, so a second
 * delivery costs Google nothing. Google or the website failing leaves the week unchecked; a week found and
 * not kept fails the job, which the queue delivers again.
 */
export async function runPageIndexing(
  db: Database,
  business: { businessId: string },
  options: {
    client: SearchConsole;
    now: Date;
    runOn: string;
    pages: { origin: string; fetchImpl?: typeof fetch };
    /** Fires when the worker is shutting down: the week's check stops at once. */
    signal?: AbortSignal;
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
  },
): Promise<{ outcome: 'done' | 'kept' | 'unchecked' }> {
  const { runOn, now } = options;
  const already = await withBusiness(db, business, async (scope) => {
    const [week] = await scope.tx
      .select({ id: pageIndexingReads.id })
      .from(pageIndexingReads)
      .where(and(eq(pageIndexingReads.businessId, scope.businessId), eq(pageIndexingReads.runOn, runOn)))
      .limit(1);
    return week !== undefined;
  });
  if (already) return { outcome: 'done' };
  let found: Awaited<ReturnType<typeof collectPageIndexing>>;
  try {
    found = await collectPageIndexing(options.client, {
      origin: options.pages.origin,
      fetchImpl: options.pages.fetchImpl ?? fetch,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    return { outcome: 'unchecked' };
  }
  if (found.rows.length === 0) return { outcome: 'unchecked' };
  await withBusiness(db, business, async (scope) => {
    await options.assertCurrent?.(scope);
    await keepPageIndexing(scope, {
      runOn,
      rows: found.rows,
      complete: found.complete,
      now,
      actor: READER,
    });
  });
  return { outcome: 'kept' };
}

/** The latest weekly check's pages as `read_growth` returns them; null when none has run. */
export async function latestPageIndexing(scope: BusinessScope): Promise<GrowthPageIndexing | null> {
  const [newest] = await scope.tx
    .select({ runOn: pageIndexingReads.runOn })
    .from(pageIndexingReads)
    .where(eq(pageIndexingReads.businessId, scope.businessId))
    .orderBy(desc(pageIndexingReads.runOn))
    .limit(1);
  if (!newest) return null;
  const rows = await scope.tx
    .select()
    .from(pageIndexingReads)
    .where(
      and(eq(pageIndexingReads.businessId, scope.businessId), eq(pageIndexingReads.runOn, newest.runOn)),
    );
  return {
    runOn: newest.runOn,
    pages: rows
      .sort((a, b) => a.path.localeCompare(b.path) || a.host.localeCompare(b.host))
      .map((row) => ({
        host: row.host,
        path: row.path,
        inGoogle: row.inGoogle,
        reason: reasonOfRow(row),
        lastCrawlAt: row.lastCrawlAt ? row.lastCrawlAt.toISOString() : null,
      })),
  };
}
