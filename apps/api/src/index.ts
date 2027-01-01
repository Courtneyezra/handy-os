/**
 * @handy-os/api
 *
 * Typed routes under /v1, the auth middleware on the router prefix, and webhooks mounted apart with raw bodies and signature checks.
 *
 * `createApp` is the API: the routes of the contract (`API_ROUTES` in @handy-os/contracts). A route
 * reads unless it says POST. `placeCall` places a bridged call, the handyman's message leaves through
 * the one outbound gate, the handyman approves or edits a quote through the one price writer, and the
 * job commands take a booked job to done. The customer's quote page
 * (the quote behind a link, book-and-pay, the payment provider's signed webhook, the link's preview)
 * is mounted apart. The auth middleware, Clerk's webhook and the channel routes (provider webhooks,
 * each proving itself by signature over its raw body, including the signed voice routes, and the web
 * form) are built. The production process is `src/main.ts`: it checks the environment, listens, and
 * serves `/health` and `/ready`. See docs/deploy.md. See boundaries.config.mjs for what this package
 * may import, and AGENTS.md for the one-path rules.
 */
export { createApp, type AppOptions } from './app';
export { createNoticeHub } from './live';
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
export {
  createQuotePageRoutes,
  firstNameOf,
  MAX_CHECKOUT_BYTES,
  PAYMENT_SIGNATURE_HEADER,
  QUOTE_DATES_AHEAD,
  type QuotePageDeps,
} from './quote-page';
export {
  recordedQuoteChoices,
  LinesFixedError,
  TierUnavailableError,
  type ChargedChoice,
  type DateTierRule,
  type LineAnswers,
  type QuoteChoices,
} from './quote-choices';
export {
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
  previewText,
  quoteLinkDocument,
  renderQuotePreview,
  type QuotePreview,
} from './quote-preview';
export { CORE_EXCEPTION_SOURCES, type ExceptionSource } from './views/desk';
export {
  createChannelRoutes,
  handleClerkWebhook,
  MAX_FORM_BYTES,
  MAX_WEBHOOK_BYTES,
  type ChannelRouteDeps,
  type ChannelSecrets,
} from './webhooks';
export { handymanSiteQuote } from './views/site-quote';
