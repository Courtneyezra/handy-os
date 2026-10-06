/**
 * @handy-os/api
 *
 * Typed routes under /v1, the auth middleware on the router prefix, and webhooks mounted apart with raw bodies and signature checks.
 *
 * The auth middleware, Clerk's webhook and the channel routes (provider webhooks, each proving
 * itself by signature over its raw body, and the web form) are built; no typed route is yet, and
 * nothing here listens on a port: that is hosting. See boundaries.config.mjs for what this package
 * may import, and AGENTS.md for the one-path rules.
 */
export {
  authenticateRequest,
  BUSINESS_HEADER,
  createAuthFromEnv,
  credentialOf,
  requireAuth,
  type Auth,
  type AuthenticatedHandler,
} from './auth';
export {
  createChannelRoutes,
  handleClerkWebhook,
  MAX_FORM_BYTES,
  MAX_WEBHOOK_BYTES,
  type ChannelRouteDeps,
  type ChannelSecrets,
} from './webhooks';
