/**
 * PostHog for the app, in the same PostHog project as the website so one visitor can be followed
 * from a landing page to an accepted quote (the two addresses share one parent domain, so the
 * visitor's cookie is shared).
 *
 * What it sends: a page view per screen, named by its route with ids left out, and nothing a person
 * wrote. No click capture, no form values, no identify. Screen recordings are off until the person
 * agrees (`setRecordingConsent`), and mask every word and input when they are on.
 * Without VITE_POSTHOG_KEY nothing loads and nothing is sent.
 */
import type { PostHog } from 'posthog-js';
import { pageNameOf } from './page-name';

const CONSENT_KEY = 'hs-recording-consent';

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

/** Start analytics once, when the build has a key. Safe to call again. */
export function initAnalytics(): void {
  if (loaded) return;
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  if (!key) return;
  loaded = start(key, import.meta.env.VITE_POSTHOG_HOST?.trim());
  loaded.catch(() => {
    // A blocked script must never break the app.
  });
}

/** Record a page view for the address now showing. */
export function trackPage(pathname: string): void {
  void loaded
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

/**
 * A homeowner kept a job in Handy Home, opened their page, or booked a job again in one tap. A name and nothing else: no id, no
 * address, no words. It is counted only where the build holds the PostHog key, which only the live
 * app does; staging and local builds load nothing.
 */
export function trackPortal(event: 'portal_joined' | 'portal_visit' | 'portal_book_again'): void {
  void loaded?.then((posthog) => posthog.capture(event)).catch(() => {});
}
