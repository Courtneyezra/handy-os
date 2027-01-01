/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Clerk's publishable key. With none, the app lets nobody sign in. */
  readonly VITE_CLERK_PUBLISHABLE_KEY?: string;
  /** PostHog's project key (public). With none, no analytics load. */
  readonly VITE_POSTHOG_KEY?: string;
  /** `true` on the live build only; a build without it counts nothing, whatever key it has. */
  readonly VITE_ANALYTICS_LIVE?: string;
  /** PostHog's ingestion host; the EU one when not given. */
  readonly VITE_POSTHOG_HOST?: string;
  /** The API's origin, when it is not the web app's own. */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
