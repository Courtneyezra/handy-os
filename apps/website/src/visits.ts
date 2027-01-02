/// <reference lib="dom" />
/**
 * What the website's counting script sends: one page view, as one request to PostHog Cloud EU's capture
 * address, and nothing else. There is no PostHog library, no queue and no retry, so a request that fails
 * is gone, and a choice made to stop is read again the moment before each send.
 */
import { CHOSEN_OUT_JS, SIGNAL_JS, VISIT_KEY } from './opt-out';

/** The readings are the same text the page's own scripts run, so the page and the counter cannot disagree. */
const reading = (expression: string): boolean => Boolean(new Function(`return ${expression}`)());
export const out = (): boolean => reading(CHOSEN_OUT_JS) || reading(SIGNAL_JS);

/** The path of an unknown page: a page that declares no address of its own is counted under this one. */
export const UNKNOWN_PATH = '/other';
/** PostHog ends a session after this long with no activity, so the visit number is renewed at the same point. */
export const IDLE_MS = 30 * 60 * 1000;
/** ...and after this long whatever the activity, so one number never follows a tab for days. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The page's own address, as the page declares it. Nothing is read from the visitor's address, so a token or campaign in it cannot reach an event. */
function declaredPath(): string {
  const href = document.querySelector('link[rel="canonical"]')?.getAttribute('href');
  try {
    return href ? new URL(href).pathname : UNKNOWN_PATH;
  } catch {
    return UNKNOWN_PATH;
  }
}

/** Where the visitor came from, as a site only: no path, query or fragment. */
function referringSite(): string {
  try {
    return document.referrer ? new URL(document.referrer).origin : '$direct';
  } catch {
    return '$direct';
  }
}

/** A time-ordered UUID (version 7), the form PostHog's session aggregation accepts: 48 bits of milliseconds, then random bits. */
export function uuidV7(now: number = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  for (let i = 0; i < 6; i++) bytes[i] = Math.floor(now / 2 ** (8 * (5 - i))) % 256;
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * This tab's visit number, kept only in session storage and renewed after 30 idle minutes or 24 hours, so no cookie
 * and no person profile. It is written only for a visitor who is not out at this moment.
 */
function visitId(now: number): string {
  try {
    const kept = JSON.parse(sessionStorage.getItem(VISIT_KEY) ?? 'null') as {
      id: string;
      at: number;
      since: number;
    } | null;
    const current = kept && now - kept.at < IDLE_MS && now - kept.since < MAX_AGE_MS;
    const id = current ? kept.id : uuidV7(now);
    if (!out())
      sessionStorage.setItem(VISIT_KEY, JSON.stringify({ id, at: now, since: current ? kept.since : now }));
    return id;
  } catch {
    return uuidV7(now);
  }
}

/** The page view, built from what is allowed and nothing else: no campaign, entry address, title or set-once field exists to leak. */
export function pageview(key: string, now: number = Date.now()): Record<string, unknown> {
  const id = visitId(now);
  const path = declaredPath();
  const properties: Record<string, unknown> = {
    $host: location.host,
    $pathname: path,
    $current_url: `${location.origin}${path}`,
    $referrer: referringSite(),
    $session_id: id,
    $process_person_profile: false,
    $lib: 'handy-website',
  };
  // The version of a tested page rides the page view, so visits are counted per version.
  const version = document.querySelector('meta[name="hs-page-version"]')?.getAttribute('content');
  if (version) properties.page_test_version = version;
  return {
    api_key: key,
    event: '$pageview',
    distinct_id: id,
    properties,
    timestamp: new Date(now).toISOString(),
  };
}

/** Sends one page view unless the visitor is out at this moment. The answer is never awaited and a failure is never tried again. */
export function count(key: string, host: string): void {
  // Before anything is written: a script that arrives after a stop touches no storage.
  if (out()) return;
  const body = JSON.stringify(pageview(key));
  // Read last, so a choice made while the page view was being built still stops it.
  if (out()) return;
  fetch(`${host}/e/`, {
    method: 'POST',
    body,
    keepalive: true,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    headers: { 'content-type': 'text/plain' },
  }).catch(() => undefined);
}
