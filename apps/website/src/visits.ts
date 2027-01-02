/**
 * What the website's counting script sends: one page view, as one request to PostHog Cloud EU's capture
 * address, and nothing else. There is no PostHog library, no queue and no retry, so a request that fails
 * is gone, and a choice made to stop is read again the moment before each send.
 */
import { CHOSEN_OUT_JS, SIGNAL_JS } from './opt-out';

/** The readings are the same text the page's own scripts run, so the page and the counter cannot disagree. */
const reading = (expression: string): boolean => Boolean(new Function(`return ${expression}`)());
export const out = (): boolean => reading(CHOSEN_OUT_JS) || reading(SIGNAL_JS);

/** The path of an unknown page: a page that declares no address of its own is counted under this one. */
export const UNKNOWN_PATH = '/other';
const SESSION_KEY = 'hs_visit_id';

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

/** One identifier for this tab's visit, kept only while the tab is open, so no cookie and no person profile. */
function visitId(): string {
  try {
    const kept = sessionStorage.getItem(SESSION_KEY);
    if (kept) return kept;
    const made = crypto.randomUUID();
    sessionStorage.setItem(SESSION_KEY, made);
    return made;
  } catch {
    return crypto.randomUUID();
  }
}

/** The page view, built from what is allowed and nothing else: no campaign, entry address, title or set-once field exists to leak. */
export function pageview(key: string): Record<string, unknown> {
  const id = visitId();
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
    timestamp: new Date().toISOString(),
  };
}

/** Sends one page view unless the visitor is out at this moment. The answer is never awaited and a failure is never tried again. */
export function count(key: string, host: string): void {
  const body = JSON.stringify(pageview(key));
  // Read last, so a choice made while the page view was being built still stops it.
  if (out()) return;
  fetch(`${host}/e/`, {
    method: 'POST',
    body,
    keepalive: true,
    credentials: 'omit',
    headers: { 'content-type': 'text/plain' },
  }).catch(() => undefined);
}
