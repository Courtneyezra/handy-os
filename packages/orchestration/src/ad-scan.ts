/**
 * The monthly rival-ad scan for the growth skill (HAO-2130, part ad-scan-brief). The queue's
 * `growth.ad_scan` asks, through the one treg caller (`treg.ts`), Meta's Ad Library for UK ads matching
 * `AD_SCAN_META_TERMS` (free) and Google's Ads Transparency Center ($0.004 a call) for the websites of the
 * Maps rivals the weekly rank check kept, and keeps one row a month in `ad_scan_runs`: each ad's advertiser,
 * words, first and last day seen, platforms and library link. No picture is copied.
 *
 * A month's paid spend is at most `AD_SCAN_MAX_GOOGLE_SITES` calls, about $0.04, and every call is under the
 * caller's monthly cap. A stop (the cap, a refusal, a lost answer) keeps what was answered before it and is
 * told once by the caller's own record; a provider failure throws so the queue tries again under the same
 * keys. If Meta's library returns no UK ads, the run keeps Google's alone and the panel says so once
 * (`takeAdScanMetaEmpty`). With no treg caller (no token, or staging) nothing is sent.
 */
import {
  AD_SCAN_GOOGLE_CALL_USD,
  AD_SCAN_ADS_PER_CALL,
  AD_SCAN_MAX_ADS,
  AD_SCAN_MAX_GOOGLE_SITES,
  AD_SCAN_META_CEILING_USD,
  AD_SCAN_META_TERMS,
  MAPS_RIVALS_KEPT,
  googleAdsFrom,
  metaAdsFrom,
  parseAdScanAds,
  parseMapsRivals,
  systemActor,
  type AdScanAd,
  type GrowthAdScan,
} from '@handy-os/contracts';
import { appendEvent, schema, withBusiness, type BusinessScope, type Database } from '@handy-os/db';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { TregProviderError, type TregCaller } from './treg';

const { adScanRuns, mapsRankRuns } = schema;

const READER = systemActor('ad_scan');
export const AD_SCAN_JOB = 'growth.ad_scan';
const META_TOOL = 'meta-ad-library.meta-ads.library.search';
const GOOGLE_TOOL = 'searchapi.google.ads.transparency';
const META_FIELDS =
  'id,page_name,ad_creative_bodies,ad_creative_link_titles,ad_delivery_start_time,ad_delivery_stop_time,publisher_platforms';

const metaPath = (term: string) =>
  `${META_TOOL}?${new URLSearchParams({
    search_terms: term,
    ad_reached_countries: JSON.stringify(['GB']),
    ad_active_status: 'ALL',
    fields: META_FIELDS,
    limit: String(AD_SCAN_ADS_PER_CALL),
  })}`;

const googlePath = (domain: string) =>
  `${GOOGLE_TOOL}?${new URLSearchParams({
    engine: 'google_ads_transparency_center',
    domain,
    region: 'GB',
    num: String(AD_SCAN_ADS_PER_CALL),
  })}`;

/**
 * The rivals' websites to look up: those in the latest Maps read's top lists, the ones that rank highest in
 * the most searches first, without the business's own. Rivals kept before websites were kept have none.
 */
export async function rivalSites(
  scope: BusinessScope,
  own: readonly string[] = [],
  limit = AD_SCAN_MAX_GOOGLE_SITES,
): Promise<string[]> {
  const [latest] = await scope.tx
    .select({ rivals: mapsRankRuns.rivals })
    .from(mapsRankRuns)
    .where(and(eq(mapsRankRuns.businessId, scope.businessId), eq(mapsRankRuns.state, 'read')))
    .orderBy(desc(mapsRankRuns.runOn))
    .limit(1);
  const skip = new Set(own.map((host) => host.toLowerCase().replace(/^www\./, '')));
  const score = new Map<string, number>();
  for (const search of parseMapsRivals(latest?.rivals))
    for (const [index, rival] of search.top.entries())
      if (rival.domain && !skip.has(rival.domain))
        score.set(rival.domain, (score.get(rival.domain) ?? 0) + (MAPS_RIVALS_KEPT - index));
  return [...score]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([domain]) => domain);
}

export type AdScanResult =
  | { outcome: 'read'; ads: number; metaEmpty: boolean }
  | { outcome: 'done' }
  | { outcome: 'stopped'; reason: 'cap' | 'refused' | 'uncertain' };

export async function runAdScan(
  db: Database,
  business: { businessId: string },
  options: {
    treg: TregCaller;
    now: Date;
    runOn: string;
    /** The business's own website hosts, left out of the rivals. */
    ownSites?: readonly string[];
    assertCurrent?: (scope: BusinessScope) => Promise<void>;
  },
): Promise<AdScanResult> {
  const { treg, now, runOn } = options;
  const { done, sites } = await withBusiness(db, business, async (scope) => {
    const [existing] = await scope.tx
      .select({ id: adScanRuns.id })
      .from(adScanRuns)
      .where(and(eq(adScanRuns.businessId, scope.businessId), eq(adScanRuns.runOn, runOn)));
    return { done: existing !== undefined, sites: existing ? [] : await rivalSites(scope, options.ownSites) };
  });
  if (done) return { outcome: 'done' };

  const kept: AdScanAd[] = [];
  let metaAnswered = 0;
  const state: { stop: 'cap' | 'refused' | 'uncertain' | null } = { stop: null };
  const ask = async (request: string, tool: string, path: string, maxCostUsd: number) => {
    try {
      const result = await treg.call(db, business, {
        job: AD_SCAN_JOB,
        runOn,
        request,
        tool,
        path,
        maxCostUsd,
        ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
      });
      if (result.kind === 'stopped') state.stop = result.reason;
      return result.kind === 'ok' ? result.json : null;
    } catch (error) {
      // A provider failure is tried again by the queue under the same key; anything else is this call's own
      // and leaves the rest of the scan alone.
      if (error instanceof TregProviderError) throw error;
      return null;
    }
  };

  for (const term of AD_SCAN_META_TERMS) {
    if (state.stop) break;
    const json = await ask(`meta:${term}`, META_TOOL, metaPath(term), AD_SCAN_META_CEILING_USD);
    if (json === null) continue;
    metaAnswered += 1;
    kept.push(...metaAdsFrom(json));
  }
  const metaAds = kept.length;
  for (const site of sites) {
    if (state.stop) break;
    const json = await ask(`google:${site}`, GOOGLE_TOOL, googlePath(site), AD_SCAN_GOOGLE_CALL_USD);
    if (json !== null) kept.push(...googleAdsFrom(json, runOn));
  }

  const links = new Set<string>();
  const ads = kept.filter((ad) => !links.has(ad.link) && links.add(ad.link)).slice(0, AD_SCAN_MAX_ADS);
  if (state.stop && ads.length === 0 && metaAnswered === 0) return { outcome: 'stopped', reason: state.stop };
  // A stop before Meta answered leaves no say on whether it had UK ads.
  const metaEmpty = metaAds === 0 && metaAnswered > 0;

  return withBusiness(db, business, async (scope) => {
    await options.assertCurrent?.(scope);
    const [run] = await scope.tx
      .insert(adScanRuns)
      .values({ businessId: scope.businessId, runOn, metaEmpty, ads, createdAt: now })
      .onConflictDoNothing()
      .returning({ id: adScanRuns.id });
    if (!run) return { outcome: 'done' as const };
    await appendEvent(scope, {
      type: 'ad_scan.run',
      actor: READER,
      subjectId: run.id,
      payload: { ads: ads.length, metaEmpty },
      idempotencyKey: `ad_scan.run:${runOn}`,
      occurredAt: now,
    });
    return { outcome: 'read' as const, ads: ads.length, metaEmpty };
  });
}

/** The latest scan, as the skill and the panel read it; null until one has been kept. */
export async function latestAdScan(scope: BusinessScope): Promise<GrowthAdScan | null> {
  const [latest] = await scope.tx
    .select({ runOn: adScanRuns.runOn, metaEmpty: adScanRuns.metaEmpty, ads: adScanRuns.ads })
    .from(adScanRuns)
    .where(eq(adScanRuns.businessId, scope.businessId))
    .orderBy(desc(adScanRuns.runOn))
    .limit(1);
  return latest
    ? { runOn: latest.runOn, metaEmpty: latest.metaEmpty, ads: parseAdScanAds(latest.ads) }
    : null;
}

/**
 * Whether Meta's library had no UK ads in the latest scan and the founder has not been told: returns when,
 * and marks it told in the same transaction. A run after one already told that Meta had none is marked
 * without telling again, until a scan with Meta's ads has come between.
 */
export async function takeAdScanMetaEmpty(
  scope: BusinessScope,
  by: Parameters<typeof appendEvent>[1]['actor'],
  now: Date,
): Promise<{ at: string } | null> {
  const runs = await scope.tx
    .select({
      id: adScanRuns.id,
      metaEmpty: adScanRuns.metaEmpty,
      shownAt: adScanRuns.shownAt,
      createdAt: adScanRuns.createdAt,
    })
    .from(adScanRuns)
    .where(eq(adScanRuns.businessId, scope.businessId))
    .orderBy(desc(adScanRuns.runOn));
  const latest = runs[0];
  if (!latest?.metaEmpty || latest.shownAt !== null) return null;
  const earlier = runs.slice(1);
  const lastGood = earlier.findIndex((run) => !run.metaEmpty);
  const told = (lastGood === -1 ? earlier : earlier.slice(0, lastGood)).some((run) => run.shownAt !== null);
  const marked = await scope.tx
    .update(adScanRuns)
    .set({ shownAt: now })
    .where(
      and(
        eq(adScanRuns.businessId, scope.businessId),
        eq(adScanRuns.id, latest.id),
        isNull(adScanRuns.shownAt),
      ),
    )
    .returning({ id: adScanRuns.id });
  if (!marked.length) return null;
  await appendEvent(scope, {
    type: 'ad_scan.meta_empty_shown',
    actor: by,
    subjectId: latest.id,
    payload: { told: !told },
    idempotencyKey: `ad_scan.meta_empty_shown:${latest.id}`,
    occurredAt: now,
  });
  return told ? null : { at: latest.createdAt.toISOString() };
}
