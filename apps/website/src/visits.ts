/**
 * What the bundled counting script lets PostHog do: send page views, and nothing else. No clicks, page
 * leaves, surveys, recordings, heatmaps, error capture, feature flags or remote configuration, and no
 * request for a script from PostHog's asset host. The visitor's choice is read again as each event
 * leaves, so a choice made after the page loaded stops the next one.
 */
import type { CaptureResult, PostHog, PostHogConfig } from 'posthog-js';
import { CHOSEN_OUT_JS, SIGNAL_JS } from './opt-out';

/** The readings are the same text the page's own scripts run, so the page and the counter cannot disagree. */
const reading = (expression: string): boolean => Boolean(new Function(`return ${expression}`)());
export const out = (): boolean => reading(CHOSEN_OUT_JS) || reading(SIGNAL_JS);

/** What a page view may carry: the library's plain browser facts and the visitor's anonymous ids, never an address or campaign the visitor arrived with. */
const KEPT = [
  'token',
  'distinct_id',
  '$device_id',
  '$session_id',
  '$window_id',
  '$lib',
  '$lib_version',
  '$browser',
  '$browser_version',
  '$os',
  '$os_version',
  '$device_type',
  '$screen_width',
  '$screen_height',
  '$viewport_width',
  '$viewport_height',
] as const;

/** The path of an unknown page: the page declares its own address (its canonical link), and a page that declares none is counted under this one. */
export const UNKNOWN_PATH = '/other';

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

/**
 * A page view is built afresh from what is allowed and nothing else is copied across: the library's own
 * campaign, entry-address, title and set-once fields never leave.
 */
export function beforeSend(event: CaptureResult | null): CaptureResult | null {
  if (!event || event.event !== '$pageview' || out()) return null;
  const path = declaredPath();
  const properties: Record<string, unknown> = {};
  for (const key of KEPT) if (event.properties[key] !== undefined) properties[key] = event.properties[key];
  properties.$host = location.host;
  properties.$pathname = path;
  properties.$current_url = `${location.origin}${path}`;
  properties.$referrer = referringSite();
  // The version of a tested page rides the page view, so visits are counted per version.
  const version = document.querySelector('meta[name="hs-page-version"]')?.getAttribute('content');
  if (version) properties.page_test_version = version;
  return { uuid: event.uuid, event: '$pageview', properties, timestamp: event.timestamp } as CaptureResult;
}

export function settings(host: string): Partial<PostHogConfig> {
  return {
    api_host: host,
    person_profiles: 'identified_only',
    capture_pageview: false,
    // Each event leaves as it is captured, so none waits in a queue where a later Stop could not reach it.
    request_batching: false,
    capture_pageleave: false,
    autocapture: false,
    advanced_disable_flags: true,
    disable_surveys: true,
    disable_session_recording: true,
    enable_heatmaps: false,
    capture_exceptions: false,
    disable_external_dependency_loading: true,
    before_send: beforeSend,
  };
}

/** The counter's hooks on the page, which the page's own switch calls. */
export interface VisitsHooks {
  key: string;
  host: string;
  optOut?: () => void;
  optIn?: () => void;
}

/**
 * Starts counting for a visitor who is not out. The library keeps an opt-out state of its own, which the
 * cookie overrules: a visitor the cookie lets in is let in, and the page view is sent only after that.
 */
export function start(posthog: PostHog, given: VisitsHooks, extra: Partial<PostHogConfig> = {}): void {
  if (out()) return;
  const counter = posthog.init(given.key, { ...settings(given.host), ...extra });
  if (!counter) return;
  if (counter.has_opted_out_capturing()) counter.opt_in_capturing({ captureEventName: false });
  given.optOut = () => counter.opt_out_capturing();
  given.optIn = () => counter.opt_in_capturing({ captureEventName: false });
  counter.capture('$pageview');
}
