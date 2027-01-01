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
 * Without VITE_POSTHOG_KEY nothing loads and nothing is sent.
 */
import type { PostHog } from 'posthog-js';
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
  'join',
]);

export function isCustomerPage(pathname: string): boolean {
  return CUSTOMER_PAGES.has(pathname.split('/')[1] ?? '');
}

/** The cookie's domain: the app's address without its first label (`my.handyservices.app` gives `handyservices.app`), or none. */
function parentDomain(hostname: string): string | null {
  const labels = hostname.split('.');
  return labels.length >= 3 ? labels.slice(1).join('.') : null;
}

/** Whether counting is on for this key: the website is on the same project only when a key is set. */
export function analyticsEnabled(): boolean {
  return !!import.meta.env.VITE_POSTHOG_KEY?.trim();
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
  if (off) void loaded?.then((posthog) => posthog.opt_out_capturing()).catch(() => {});
}

let loaded: Promise<PostHog> | null = null;

function readConsent(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === 'yes';
  } catch {
    return false;
  }
}

/** PostHog adds the full address to every event; rewrite each address it holds to a page name, no query or fragment. */
export function scrubProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = { ...properties };
  for (const key of Object.keys(clean)) {
    const value = clean[key];
    if (typeof value !== 'string') continue;
    if (key === '$pathname' || key === '$prev_pageview_pathname') clean[key] = pageNameOf(value);
    else if (/(^\$(current_url|referrer|initial_referrer|initial_current_url|initial_pathname)$)/.test(key)) {
      try {
        const url = new URL(value);
        clean[key] = `${url.origin}${pageNameOf(url.pathname)}`;
      } catch {
        delete clean[key];
      }
    }
  }
  return clean;
}

function start(key: string, host: string | undefined): Promise<PostHog> {
  return import('posthog-js').then(({ default: posthog }) => {
    posthog.init(key, {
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
      before_send: (event) => {
        if (event) event.properties = scrubProperties(event.properties ?? {});
        return event;
      },
    });
    return posthog;
  });
}

/** Load PostHog the first time a customer page is counted; nothing else loads it. */
function ensureLoaded(): Promise<PostHog> | null {
  if (loaded) return loaded;
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  if (!key) return null;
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
