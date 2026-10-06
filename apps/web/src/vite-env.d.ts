/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Clerk's publishable key. With none, a production build lets nobody sign in. */
  readonly VITE_CLERK_PUBLISHABLE_KEY?: string;
  /** The API's origin, when it is not the web app's own. */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
