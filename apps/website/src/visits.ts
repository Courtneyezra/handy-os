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
const out = (): boolean => reading(CHOSEN_OUT_JS) || reading(SIGNAL_JS);

/** An address goes without its query and fragment, wherever the library puts one (`$current_url`, `$session_entry_url`, a referrer). */
const ADDRESS_KEY = /(url|pathname|referrer)$/;
function clean(properties: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(properties)) {
    if (typeof value === 'string' && ADDRESS_KEY.test(key))
      properties[key] = value.split('#')[0]!.split('?')[0];
    else if (value && typeof value === 'object' && !Array.isArray(value))
      clean(value as Record<string, unknown>);
  }
}

export function beforeSend(event: CaptureResult | null): CaptureResult | null {
  if (!event || event.event !== '$pageview' || out()) return null;
  clean(event.properties);
  // The version of a tested page rides the page view, so visits are counted per version.
  const version = document.querySelector('meta[name="hs-page-version"]')?.getAttribute('content');
  if (version) event.properties.page_test_version = version;
  return event;
}

export function settings(host: string): Partial<PostHogConfig> {
  return {
    api_host: host,
    person_profiles: 'identified_only',
    capture_pageview: true,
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

export function start(posthog: PostHog, key: string, host: string): void {
  posthog.init(key, settings(host));
}
