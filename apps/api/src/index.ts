/**
 * @handy-os/api
 *
 * Typed routes under /v1, the auth middleware on the router prefix, and webhooks mounted apart with raw bodies and signature checks.
 *
 * The auth middleware and Clerk's webhook are built; no route and no server is yet. See
 * boundaries.config.mjs for what this package may import, and AGENTS.md for the one-path rules.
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
export { handleClerkWebhook } from './webhooks';
