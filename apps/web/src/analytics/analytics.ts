/**
 * PostHog for the app's customer pages, in the same PostHog project (Cloud EU, Frankfurt) as the website
 * so one visitor can be followed from a landing page to an accepted quote (the two addresses share one
 * parent domain, so the visitor's cookie is shared).
 *
 * What it sends: a page view per customer page, named by its route with ids left out, and nothing a
 * person wrote. No click capture, no form values, no identify. Staff and handyman screens send nothing,
 * and PostHog is not even loaded until a customer page is shown. A visitor who chose "Stop counting my
 * visits" (on the website or here; a cookie on the parent domain), or whose browser sends Global Privacy
 * Control or Do Not Track, loads nothing. Screen recordings are off until the person agrees
 * (`setRecordingConsent`), and mask every word and input when they are on.
 * Without VITE_POSTHOG_KEY, or on a build that is not the live one, nothing loads and nothing is sent.
 */
import type { PostHog, PostHogConfig } from 'posthog-js';
import { pageNameOf } from './page-name';

const CONSENT_KEY = 'hs-recording-consent';

/** The website's opt-out cookie, read here because the app cannot see the website's browser storage. */
export const OPT_OUT_COOKIE = 'hs_visits_off';

/** The pages a customer opens; everything else in the app is for staff and handymen and is never counted. */
const CUSTOMER_PAGES = new Set([
  'quote',
  'enquire',
  'landlord',
  'pick-a-day',
  'visit-report',
  'landlord-recap',
  'my-homes',
]);

export function isCustomerPage(pathname: string): boolean {
  return CUSTOMER_PAGES.has(pathname.split('/')[1] ?? '');
}

/** The cookie's domain: the app's address without its first label (`my.handyservices.app` gives `handyservices.app`), or none. */
function parentDomain(hostname: string): string | null {
  const labels = hostname.split('.');
  return labels.length >= 3 ? labels.slice(1).join('.') : null;
}

/**
 * Whether this build counts at all: it has a project key and is the live one. Staging never counts,
 * whatever key it is given; only the production build is marked live (the image reads the website's
 * WEBSITE_INDEXABLE, which only production sets to `true`).
 */
export function analyticsEnabled(): boolean {
  return !!import.meta.env.VITE_POSTHOG_KEY?.trim() && import.meta.env.VITE_ANALYTICS_LIVE === 'true';
}

/** The visitor chose to stop being counted, here or on the website. */
export function countingChosenOff(): boolean {
  try {
    return document.cookie.split(';').some((part) => part.trim() === `${OPT_OUT_COOKIE}=1`);
  } catch {
    return false;
  }
}

/** The visitor must not be counted: their choice, Global Privacy Control or Do Not Track. */
export function countingOff(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  const win = window as Window & { doNotTrack?: string };
  return (
    countingChosenOff() ||
    nav.globalPrivacyControl === true ||
    nav.doNotTrack === '1' ||
    win.doNotTrack === '1'
  );
}

/** Stop (or start again) counting this visitor, everywhere under the parent domain. */
export function setCountingOff(off: boolean): void {
  const domain = parentDomain(window.location.hostname);
  const attributes = `; Path=/; SameSite=Lax; Secure${domain ? `; Domain=${domain}` : ''}`;
  document.cookie = off
    ? `${OPT_OUT_COOKIE}=1; Max-Age=31536000${attributes}`
    : `${OPT_OUT_COOKIE}=; Max-Age=0${attributes}`;
}

let loaded: Promise<PostHog> | null = null;

function readConsent(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === 'yes';
  } catch {
    return false;
  }
}

/** A key that holds an address, a path or a referrer, whatever prefix the SDK gives it (`$session_entry_url`, `$prev_pageview_pathname`). */
const ADDRESS_KEY = /(url|pathname|referrer)$/;

function scrubAddress(value: string): string | null {
  // PostHog's own marker for a visit that came from nowhere.
  if (value === '$direct') return value;
  if (value.startsWith('/')) return pageNameOf(value.split(/[?#]/)[0]!);
  try {
    const url = new URL(value);
    return `${url.origin}${pageNameOf(url.pathname)}`;
  } catch {
    return null;
  }
}

/**
 * PostHog adds the full address to every event, and again as the session's entry address: rewrite each
 * address it holds, at any depth, to a page name with no query or fragment. The page's title is dropped,
 * as a title can carry a customer's name.
 */
export function scrubProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (key === 'title') continue;
    if (typeof value === 'string' && ADDRESS_KEY.test(key)) {
      const address = scrubAddress(value);
      if (address !== null) clean[key] = address;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      clean[key] = scrubProperties(value as Record<string, unknown>);
    } else clean[key] = value;
  }
  return clean;
}

/**
 * What runs on every event before it leaves: nothing at all for a visitor who is out at this moment
 * (the cookie is read again each time, so a choice made on the website or on any page applies at once,
 * with no opt-out state of the SDK's own to get out of step), otherwise the scrubbed event.
 */
export function beforeSend<E extends { properties?: Record<string, unknown> }>(event: E | null): E | null {
  if (!event || countingOff()) return null;
  return { ...event, properties: scrubProperties(event.properties ?? {}) };
}

/** The SDK's settings; its host is the EU cloud in Frankfurt unless the build names another. */
export function posthogConfig(host: string | undefined): Partial<PostHogConfig> {
  return {
    api_host: host || 'https://eu.i.posthog.com',
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    disable_surveys: true,
    respect_dnt: true,
    disable_session_recording: !readConsent(),
    session_recording: { maskAllInputs: true, maskTextSelector: '*' },
    mask_all_text: true,
    mask_all_element_attributes: true,
    before_send: beforeSend,
  };
}

function start(key: string, host: string | undefined): Promise<PostHog> {
  return import('posthog-js').then(({ default: posthog }) => {
    posthog.init(key, posthogConfig(host));
    return posthog;
  });
}

/** Load PostHog the first time a customer page is counted; nothing else loads it. */
function ensureLoaded(): Promise<PostHog> | null {
  if (loaded) return loaded;
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  if (!key || !analyticsEnabled()) return null;
  loaded = start(key, import.meta.env.VITE_POSTHOG_HOST?.trim());
  loaded.catch(() => {
    // A blocked script must never break the app.
  });
  return loaded;
}

/** Record a page view for the address now showing, when it is a customer page and the visitor is not out. */
export function trackPage(pathname: string): void {
  if (!isCustomerPage(pathname) || countingOff()) return;
  void ensureLoaded()
    ?.then((posthog) => posthog.capture('$pageview', { page_name: pageNameOf(pathname) }))
    .catch(() => {});
}

/** The person agreed to (or withdrew from) screen recording on this device. */
export function setRecordingConsent(agreed: boolean): void {
  try {
    localStorage.setItem(CONSENT_KEY, agreed ? 'yes' : 'no');
  } catch {
    // Without storage the choice lasts until the page closes.
  }
  void loaded
    ?.then((posthog) => (agreed ? posthog.startSessionRecording() : posthog.stopSessionRecording()))
    .catch(() => {});
}
