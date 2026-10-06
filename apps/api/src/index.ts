/**
 * @handy-os/api
 *
 * Typed routes under /v1, the auth middleware on the router prefix, and webhooks mounted apart with raw bodies and signature checks.
 *
 * `createApp` is the API: the routes of the contract (`API_ROUTES` in @handy-os/contracts), every one
 * a read. The auth middleware, Clerk's webhook and the channel routes (provider webhooks, each proving
 * itself by signature over its raw body, and the web form) are built. There is no production server
 * yet; `src/dev.ts` serves the app over an in-memory database for local development. See
 * boundaries.config.mjs for what this package may import, and AGENTS.md for the one-path rules.
 */
export { createApp, type AppOptions } from './app';
export {
  authenticateRequest,
  BUSINESS_HEADER,
  createAuthFromEnv,
  credentialOf,
  requireAuth,
  unauthenticated,
  type Auth,
  type AuthenticatedHandler,
} from './auth';
export { CORE_EXCEPTION_SOURCES, type ExceptionSource } from './views/desk';
export {
  createChannelRoutes,
  handleClerkWebhook,
  MAX_FORM_BYTES,
  MAX_WEBHOOK_BYTES,
  type ChannelRouteDeps,
  type ChannelSecrets,
} from './webhooks';
