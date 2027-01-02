/**
 * The monthly rival-ad scan for the growth skill (HAO-2130, part ad-scan-brief). Once a month the queue's
 * `growth.ad_scan` asks, through the one treg caller, Meta's Ad Library (free) for UK ads matching handyman
 * and property-maintenance words, and Google's Ads Transparency Center ($0.004 a call) for the websites of
 * the Maps rivals. It keeps, for each ad, the advertiser, the ad's words, the first and last day seen, the
 * platforms and the library link, and never copies a picture. The kept ads are public business advertising:
 * no person is named.
 *
 * Pure: the scan that calls treg is @handy-os/orchestration's `ad-scan.ts`.
 */
import { z } from 'zod';

/** The words searched in Meta's library for UK ads, each one free call. */
export const AD_SCAN_META_TERMS = ['handyman', 'property maintenance', 'odd jobs', 'home repairs'] as const;
/** The most rivals' websites sent to Google in a month: the scan's whole paid spend is this many calls. */
export const AD_SCAN_MAX_GOOGLE_SITES = 10;
/** Google's Ads Transparency Center costs this much a call through treg, in US dollars. */
export const AD_SCAN_GOOGLE_CALL_USD = 0.004;
/** The route ceiling sent with each call: a free Meta call may not become a paid one. */
export const AD_SCAN_META_CEILING_USD = 0;
/** Ads kept from one call, and from one month's scan. */
export const AD_SCAN_ADS_PER_CALL = 50;
export const AD_SCAN_MAX_ADS = 300;

export const AD_SCAN_SOURCES = ['meta', 'google'] as const;
export type AdScanSource = (typeof AD_SCAN_SOURCES)[number];

const day = z.iso.date();

/** One ad as it is kept: words and dates and a link, never a picture or a person. */
export const AdScanAd = z.strictObject({
  source: z.enum(AD_SCAN_SOURCES),
  advertiser: z.string().trim().min(1).max(120),
  /** What the ad says; empty when the library shows only a picture. */
  words: z.string().trim().max(400),
  firstSeen: day.nullable(),
  /** The day the ad stopped, or null when it was still running. */
  lastSeen: day.nullable(),
  platforms: z.array(z.string().min(1).max(30)).max(8),
  /** The ad's page in the library. */
  link: z.url().max(500),
});
export type AdScanAd = z.infer<typeof AdScanAd>;

/** A stored run's ads; a row that does not parse reads as none. */
export function parseAdScanAds(stored: unknown): AdScanAd[] {
  const parsed = z.array(AdScanAd).safeParse(stored);
  return parsed.success ? parsed.data : [];
}

// ---------------------------------------------------------------- the providers' answers

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const dayOf = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const parsed = /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0];
  return parsed && !Number.isNaN(Date.parse(parsed)) ? parsed : null;
};
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** treg hands a provider's answer back as it is, or inside `output` or `raw` for a routed tool. */
function within(json: unknown, key: string): unknown[] {
  for (const layer of [record(json), record(record(json)?.output), record(record(json)?.raw)]) {
    const found = layer?.[key];
    if (Array.isArray(found)) return found;
  }
  return [];
}

const PLATFORM_NAMES: Readonly<Record<string, string>> = {
  FACEBOOK: 'facebook',
  INSTAGRAM: 'instagram',
  AUDIENCE_NETWORK: 'audience network',
  MESSENGER: 'messenger',
  WHATSAPP: 'whatsapp',
  THREADS: 'threads',
};

/**
 * The ads in one answer of Meta's Ad Library (`ads_archive`: `data` rows). The library link is built from
 * the ad's id, because the snapshot link Meta returns carries the reader's access token.
 */
export function metaAdsFrom(json: unknown): AdScanAd[] {
  const ads: AdScanAd[] = [];
  for (const row of within(json, 'data')) {
    const ad = record(row);
    const bodies = Array.isArray(ad?.ad_creative_bodies) ? ad.ad_creative_bodies : [];
    const titles = Array.isArray(ad?.ad_creative_link_titles) ? ad.ad_creative_link_titles : [];
    const platforms = Array.isArray(ad?.publisher_platforms) ? ad.publisher_platforms : [];
    const id = typeof ad?.id === 'string' && /^\d{5,30}$/.test(ad.id) ? ad.id : null;
    const parsed = AdScanAd.safeParse({
      source: 'meta',
      advertiser: text(ad?.page_name, 120),
      words: [text(titles[0], 150), text(bodies[0], 250)].filter(Boolean).join(' - ').slice(0, 400),
      firstSeen: dayOf(ad?.ad_delivery_start_time),
      lastSeen: dayOf(ad?.ad_delivery_stop_time),
      platforms: platforms.flatMap((p) =>
        typeof p === 'string' && PLATFORM_NAMES[p] ? [PLATFORM_NAMES[p]] : [],
      ),
      link: id ? `https://www.facebook.com/ads/library/?id=${id}` : '',
    });
    if (parsed.success) ads.push(parsed.data);
  }
  return ads;
}

/**
 * The ads in one answer of Google's Ads Transparency Center (`ad_creatives` rows). The center shows no
 * words for most ads, so `words` is the format and the domain the ad points to; `lastSeen` is the last day
 * it was shown, and the ad counts as running when that is within two days of the scan.
 */
export function googleAdsFrom(json: unknown, scannedOn: string): AdScanAd[] {
  const ads: AdScanAd[] = [];
  for (const row of within(json, 'ad_creatives')) {
    const ad = record(row);
    const last = dayOf(ad?.last_shown_datetime);
    const running = last !== null && Date.parse(scannedOn) - Date.parse(last) <= 2 * 86_400_000;
    const format = text(ad?.format, 20);
    const domain = text(ad?.target_domain, 80);
    const parsed = AdScanAd.safeParse({
      source: 'google',
      advertiser: text(record(ad?.advertiser)?.name, 120),
      words: [format ? `${format} ad` : '', domain ? `for ${domain}` : ''].filter(Boolean).join(' '),
      firstSeen: dayOf(ad?.first_shown_datetime),
      lastSeen: running ? null : last,
      platforms: ['google'],
      link: text(ad?.details_link, 500),
    });
    if (parsed.success) ads.push(parsed.data);
  }
  return ads;
}

// ---------------------------------------------------------------- what the growth panel and the drafter read

/** The latest scan as the panel and the skill read it: who advertises, and whether Meta gave any UK ads. */
export const GrowthAdScan = z.strictObject({
  runOn: day,
  /** Meta's library answered every search and returned no UK ads, so the scan holds Google's alone. */
  metaEmpty: z.boolean(),
  ads: z.array(AdScanAd).max(AD_SCAN_MAX_ADS),
});
export type GrowthAdScan = z.infer<typeof GrowthAdScan>;
