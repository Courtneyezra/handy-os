/**
 * The one schema the live process reads at boot. Every secret and every setting the process
 * cannot run without is named here. A missing or invalid one is named in the error, together
 * with the others, and the process refuses to start. Secrets are never put in the error;
 * incompatible model settings include the role and model id.
 *
 * The web build reads `CLERK_PUBLISHABLE_KEY` as `VITE_CLERK_PUBLISHABLE_KEY`. It is the same
 * key, checked here so a deploy without it is refused before the containers start.
 */
import { z } from 'zod';
import { isCanonicalEmail, isE164, isUuid } from './ids';
import { DIRECT_TEXT_KEY_ENV, MODEL_SETTINGS, modelsDirect } from './model-route';
import {
  DATABASE_URL_ENV,
  HANDY_HOST_ENV,
  PRODUCTION_HOST,
  PRODUCTION_HOST_MARKER_ENV,
  PRODUCTION_HOST_MARKER_MIN,
  databaseHost,
} from './host-marker';

export const PRODUCTION_ENV_KEYS = [
  DATABASE_URL_ENV,
  HANDY_HOST_ENV,
  PRODUCTION_HOST_MARKER_ENV,
  'HANDY_BUSINESS_ID',
  'HANDY_BUSINESS_SLUG',
  'HANDY_BUSINESS_TRADING_NAME',
  'SITE_ADDRESS',
  'CLERK_JWT_KEY',
  'CLERK_AUTHORIZED_PARTIES',
  'CLERK_WEBHOOK_SIGNING_SECRET',
  'CLERK_PUBLISHABLE_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_FROM_NUMBER',
  'RESEND_API_KEY',
  'RESEND_WEBHOOK_SECRET',
  'RESEND_FROM_EMAIL',
  'DEEPGRAM_API_KEY',
  'OPENROUTER_API_KEY',
  'OBJECT_STORAGE_ENDPOINT',
  'OBJECT_STORAGE_BUCKET',
  'OBJECT_STORAGE_REGION',
  'OBJECT_STORAGE_ACCESS_KEY_ID',
  'OBJECT_STORAGE_SECRET_ACCESS_KEY',
] as const;

export type ProductionEnvKey = (typeof PRODUCTION_ENV_KEYS)[number];

const PORT_KEYS = ['PORT', 'WORKER_PORT'] as const;

/** The process will not start. `missing` is every variable that was absent or not valid, by name. */
export class ProductionConfigError extends Error {
  readonly missing: readonly string[];
  constructor(missing: readonly string[]) {
    super(`refusing to start: missing or invalid: ${missing.join(', ')}`);
    this.name = 'ProductionConfigError';
    this.missing = missing;
  }
}

const required = z.string().trim().min(1);

export const productionEnvSchema = z
  .object({
    DATABASE_URL: required,
    HANDY_HOST: required,
    HANDY_PRODUCTION_HOST_MARKER: required,
    HANDY_BUSINESS_ID: required,
    HANDY_BUSINESS_SLUG: required,
    HANDY_BUSINESS_TRADING_NAME: required,
    SITE_ADDRESS: required,
    CLERK_JWT_KEY: required,
    CLERK_AUTHORIZED_PARTIES: required,
    CLERK_WEBHOOK_SIGNING_SECRET: required,
    CLERK_PUBLISHABLE_KEY: required,
    STRIPE_SECRET_KEY: required,
    STRIPE_WEBHOOK_SECRET: required,
    TWILIO_ACCOUNT_SID: required,
    TWILIO_AUTH_TOKEN: required,
    TWILIO_FROM_NUMBER: required,
    RESEND_API_KEY: required,
    RESEND_WEBHOOK_SECRET: required,
    RESEND_FROM_EMAIL: required,
    DEEPGRAM_API_KEY: required,
    OPENROUTER_API_KEY: required,
    OBJECT_STORAGE_ENDPOINT: required,
    OBJECT_STORAGE_BUCKET: required,
    OBJECT_STORAGE_REGION: required,
    OBJECT_STORAGE_ACCESS_KEY_ID: required,
    OBJECT_STORAGE_SECRET_ACCESS_KEY: required,
  })
  .superRefine((value, ctx) => {
    const fail = (key: ProductionEnvKey) => ctx.addIssue({ code: 'custom', path: [key], message: key });
    if (![PRODUCTION_HOST, 'staging'].includes(value.HANDY_HOST)) fail(HANDY_HOST_ENV);
    if (value.HANDY_PRODUCTION_HOST_MARKER.length < PRODUCTION_HOST_MARKER_MIN) {
      fail(PRODUCTION_HOST_MARKER_ENV);
    }
    const host = databaseHost(value.DATABASE_URL);
    const postgres =
      value.DATABASE_URL.startsWith('postgres://') || value.DATABASE_URL.startsWith('postgresql://');
    if (!postgres || !host) fail(DATABASE_URL_ENV);
    if (
      host &&
      (host.includes('-pooler') || new URL(value.DATABASE_URL).searchParams.get('sslmode') !== 'require')
    ) {
      fail(DATABASE_URL_ENV);
    }
    if (
      host &&
      value.HANDY_PRODUCTION_HOST_MARKER.length >= PRODUCTION_HOST_MARKER_MIN &&
      value.HANDY_HOST === PRODUCTION_HOST &&
      !host.includes(value.HANDY_PRODUCTION_HOST_MARKER)
    ) {
      fail(DATABASE_URL_ENV);
      fail(PRODUCTION_HOST_MARKER_ENV);
    }
    if (!isUuid(value.HANDY_BUSINESS_ID)) fail('HANDY_BUSINESS_ID');
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.HANDY_BUSINESS_SLUG)) fail('HANDY_BUSINESS_SLUG');
    if (
      value.SITE_ADDRESS.includes('://') ||
      value.SITE_ADDRESS.includes('/') ||
      value.SITE_ADDRESS.includes(' ')
    ) {
      fail('SITE_ADDRESS');
    }
    const origin = `https://${value.SITE_ADDRESS}`;
    const parties = value.CLERK_AUTHORIZED_PARTIES.split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (!parties.length || (value.SITE_ADDRESS && !parties.includes(origin)))
      fail('CLERK_AUTHORIZED_PARTIES');
    if (!isE164(value.TWILIO_FROM_NUMBER)) fail('TWILIO_FROM_NUMBER');
    if (!isCanonicalEmail(value.RESEND_FROM_EMAIL)) fail('RESEND_FROM_EMAIL');
    const endpoint = databaseHost(value.OBJECT_STORAGE_ENDPOINT);
    if (!value.OBJECT_STORAGE_ENDPOINT.startsWith('https://') || !endpoint) fail('OBJECT_STORAGE_ENDPOINT');
  });

export interface ObjectStorageConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * The invented customer of staging's daily demo loop (docs/staging.md, "The daily demo loop"):
 * a drama-range number and a `.invalid` address no one can own. The enquiry form admits exactly this
 * pair on top of the allowlist and nothing else; staging's providers still send only to the
 * allowlist, so nothing is ever sent to it.
 */
export const STAGING_DEMO_CUSTOMER = {
  phone: '+447700900431',
  email: 'demo-loop@handy-demo.invalid',
} as const;

/** Who staging may reach: every send and every call leg to anyone else is refused. */
export interface StagingAllowlist {
  /** E.164. */
  phones: readonly string[];
  /** Lower case. */
  emails: readonly string[];
}

/**
 * An invented test number: Ofcom's drama ranges (07700 900xxx and 01632 960xxx), which no one holds.
 * Staging may keep one (an invented tenant) without it being on the allowlist. It is still
 * never messaged: the staging providers send only to the allowlist, and that list holds real testers.
 */
export const isInventedPhone = (e164: string): boolean => /^\+44(7700900|1632960)\d{3}$/.test(e164);

export interface ProductionConfig {
  staging?: boolean;
  stagingAllowlist?: StagingAllowlist;
  databaseUrl: string;
  hostMarker: string;
  businessId: string;
  businessSlug: string;
  businessTradingName: string;
  siteAddress: string;
  publicBaseUrl: string;
  webBaseUrl: string;
  clerkJwtKey: string;
  clerkAuthorizedParties: readonly string[];
  clerkWebhookSigningSecret: string;
  clerkPublishableKey: string;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  /** Stripe's public key for the quote page's wallet payments. Null when unset: card only. */
  stripePublishableKey: string | null;
  twilioAccountSid: string;
  twilioAuthToken: string;
  twilioFromNumber: string;
  resendApiKey: string;
  resendWebhookSecret: string;
  resendFromEmail: string;
  deepgramApiKey: string;
  openRouterApiKey: string;
  geminiApiKey?: string;
  /** The Google Maps Platform key the quote page's address search asks with. Absent, the address is typed. */
  googleMapsApiKey?: string;
  /** The Pushover application token the office's call alerts are sent with. Absent, no alert is sent. */
  pushoverAppToken?: string;
  /** A Deepgram key allowed to read billing, used only by the balance watch. Absent, Deepgram's balance is not watched. */
  deepgramBillingApiKey?: string;
  objectStorage: ObjectStorageConfig;
  prewarmPrompts?: boolean;
  port: number;
  workerPort: number;
}

type Env = Record<string, string | undefined>;

function namesOf(issues: readonly { path: PropertyKey[] }[]): string[] {
  const found = new Set<string>();
  for (const issue of issues) {
    const key = issue.path[0];
    if (typeof key === 'string') found.add(key);
  }
  const ordered: string[] = [...PRODUCTION_ENV_KEYS, ...PORT_KEYS].filter((key) => found.has(key));
  for (const key of found) if (!ordered.includes(key)) ordered.push(key);
  return ordered;
}

function listOf(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function portProblem(raw: string | undefined, fallback: number): number | null {
  const value = raw?.trim() ?? '';
  if (!value) return fallback;
  if (!/^\d+$/.test(value)) return null;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : null;
}

/**
 * Read the live process's environment. Throws `ProductionConfigError` naming every missing or
 * invalid variable. Nothing here opens a connection or calls a provider.
 */
export function loadProductionConfig(env: Env): ProductionConfig {
  const input = Object.fromEntries(PRODUCTION_ENV_KEYS.map((key) => [key, env[key]?.trim() ?? ''])) as Record<
    ProductionEnvKey,
    string
  >;
  const parsed = productionEnvSchema.safeParse(input);
  const problems = new Set<string>(parsed.success ? [] : namesOf(parsed.error.issues));
  const staging = input.HANDY_HOST === 'staging';
  const stagingAllowlist: StagingAllowlist = {
    phones: listOf(env.STAGING_ALLOWED_PHONES),
    emails: listOf(env.STAGING_ALLOWED_EMAILS).map((email) => email.toLowerCase()),
  };
  if (staging) {
    const host = databaseHost(input.DATABASE_URL);
    const stagingHost = env.HANDY_STAGING_DATABASE_HOST?.trim();
    if (!stagingHost || host !== stagingHost || host.includes(input.HANDY_PRODUCTION_HOST_MARKER)) {
      problems.add('DATABASE_URL');
      problems.add('HANDY_STAGING_DATABASE_HOST');
    }
    if (!input.STRIPE_SECRET_KEY.startsWith('sk_test_')) problems.add('STRIPE_SECRET_KEY');
    if (!input.CLERK_PUBLISHABLE_KEY.startsWith('pk_test_')) problems.add('CLERK_PUBLISHABLE_KEY');
    if (!input.OBJECT_STORAGE_BUCKET.startsWith('staging-')) problems.add('OBJECT_STORAGE_BUCKET');
    if (!stagingAllowlist.phones.length || !stagingAllowlist.phones.every(isE164))
      problems.add('STAGING_ALLOWED_PHONES');
    if (!stagingAllowlist.emails.length || !stagingAllowlist.emails.every(isCanonicalEmail))
      problems.add('STAGING_ALLOWED_EMAILS');
  } else if (input.HANDY_HOST === PRODUCTION_HOST) {
    // The mirror of staging's rule. A test-mode Stripe key (secret or restricted) boots and takes no
    // real money; a Clerk development key signs nobody in on the production domain.
    if (/^(?:sk|rk)_test_/.test(input.STRIPE_SECRET_KEY)) problems.add('STRIPE_SECRET_KEY');
    if (input.CLERK_PUBLISHABLE_KEY.startsWith('pk_test_')) problems.add('CLERK_PUBLISHABLE_KEY');
    // Staging's bucket is named `staging-`, is read with staging's credentials and is wiped when
    // sign-off ends: a real customer's photo must never be put in it.
    if (input.OBJECT_STORAGE_BUCKET.startsWith('staging-')) problems.add('OBJECT_STORAGE_BUCKET');
  }
  // Stripe's publishable key is optional: with it the quote page offers the device wallet, without
  // it card only. It is public, but it must be a publishable key of the secret key's own mode, so a
  // staging page can never start a live payment and a live page never a test one.
  const stripePublishableKey = env.STRIPE_PUBLISHABLE_KEY?.trim() || null;
  if (stripePublishableKey) {
    const test = stripePublishableKey.startsWith('pk_test_');
    const secretIsTest = (input.STRIPE_SECRET_KEY ?? '').includes('_test_');
    if (
      (!test && !stripePublishableKey.startsWith('pk_live_')) ||
      test !== secretIsTest ||
      (staging && !test)
    )
      problems.add('STRIPE_PUBLISHABLE_KEY');
  }
  // OpenRouter is the one model key (answer 193). The direct Anthropic key is optional: it is the
  // silent standby when present (answer 198), and the text route itself only on a process that
  // opted out of the gateway, which therefore cannot start without it.
  if (modelsDirect(env) && !env[DIRECT_TEXT_KEY_ENV]?.trim()) problems.add(DIRECT_TEXT_KEY_ENV);
  for (const [role, variable] of Object.entries(MODEL_SETTINGS)) {
    const model = env[variable]?.trim();
    if (!model) continue;
    const provider = role === 'media' ? 'Gemini' : 'Anthropic';
    const requiresProvider = modelsDirect(env) || (role !== 'media' && !!env[DIRECT_TEXT_KEY_ENV]?.trim());
    const compatible = model.startsWith(role === 'media' ? 'gemini-' : 'claude-');
    if (requiresProvider && !compatible) {
      problems.add(`${variable} (${role}: ${model}) requires ${provider}`);
    }
  }
  const port = portProblem(env.PORT, 3000);
  // The worker's readiness port. Railway gives each service its own `PORT` and probes that port, so
  // the worker listens on it. `WORKER_PORT` is for a worker that shares its environment with an API
  // (one machine, one file): there `PORT` is the API's, and `WORKER_PORT` wins.
  const ownWorkerPort = env.WORKER_PORT?.trim() ? portProblem(env.WORKER_PORT, 3001) : undefined;
  if (port === null) problems.add('PORT');
  if (ownWorkerPort === null) problems.add('WORKER_PORT');
  if (!parsed.success || problems.size || port === null || ownWorkerPort === null) {
    throw new ProductionConfigError(namesOf([...problems].map((key) => ({ path: [key] }))));
  }
  const value = parsed.data;
  const parties = value.CLERK_AUTHORIZED_PARTIES.split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const origin = `https://${value.SITE_ADDRESS}`;
  return {
    prewarmPrompts: env.HANDY_PREWARM_PROMPTS?.trim() === '1' && env.NODE_ENV === 'production' && !env.CI,
    staging,
    ...(staging ? { stagingAllowlist } : {}),
    databaseUrl: value.DATABASE_URL,
    hostMarker: value.HANDY_PRODUCTION_HOST_MARKER,
    businessId: value.HANDY_BUSINESS_ID,
    businessSlug: value.HANDY_BUSINESS_SLUG,
    businessTradingName: value.HANDY_BUSINESS_TRADING_NAME,
    siteAddress: value.SITE_ADDRESS,
    publicBaseUrl: origin,
    webBaseUrl: origin,
    clerkJwtKey: value.CLERK_JWT_KEY.replace(/\\n/g, '\n'),
    clerkAuthorizedParties: parties,
    clerkWebhookSigningSecret: value.CLERK_WEBHOOK_SIGNING_SECRET,
    clerkPublishableKey: value.CLERK_PUBLISHABLE_KEY,
    stripeSecretKey: value.STRIPE_SECRET_KEY,
    stripeWebhookSecret: value.STRIPE_WEBHOOK_SECRET,
    stripePublishableKey,
    twilioAccountSid: value.TWILIO_ACCOUNT_SID,
    twilioAuthToken: value.TWILIO_AUTH_TOKEN,
    twilioFromNumber: value.TWILIO_FROM_NUMBER,
    resendApiKey: value.RESEND_API_KEY,
    resendWebhookSecret: value.RESEND_WEBHOOK_SECRET,
    resendFromEmail: value.RESEND_FROM_EMAIL,
    deepgramApiKey: value.DEEPGRAM_API_KEY,
    openRouterApiKey: value.OPENROUTER_API_KEY,
    geminiApiKey: env.GEMINI_API_KEY?.trim() || undefined,
    googleMapsApiKey: env.GOOGLE_MAPS_API_KEY?.trim() || undefined,
    pushoverAppToken: env.PUSHOVER_APP_TOKEN?.trim() || undefined,
    deepgramBillingApiKey: env.DEEPGRAM_BILLING_API_KEY?.trim() || undefined,
    objectStorage: {
      endpoint: value.OBJECT_STORAGE_ENDPOINT.replace(/\/$/, ''),
      bucket: value.OBJECT_STORAGE_BUCKET,
      region: value.OBJECT_STORAGE_REGION,
      accessKeyId: value.OBJECT_STORAGE_ACCESS_KEY_ID,
      secretAccessKey: value.OBJECT_STORAGE_SECRET_ACCESS_KEY,
    },
    port,
    workerPort: ownWorkerPort ?? (env.PORT?.trim() ? port : 3001),
  };
}
