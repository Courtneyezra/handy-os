/**
 * Staging on Railway, as Railway Infrastructure as Code (docs/staging.md).
 *
 * Railway does not read this file during a deploy. A person applies it, from a checkout linked to
 * the staging project:
 *
 *   railway config plan  --file deploy/railway/staging/railway.ts   # read-only: what would change
 *   railway config apply --file deploy/railway/staging/railway.ts   # asks before it changes anything
 *
 * It replaces the per-service files staging used until Railway stopped reading them
 * (`deploy/railway/api.json` and the rest), and declares what they did: the four services, and how
 * each is built, started, checked, restarted and stopped.
 *
 * Staging's variables were set in Railway by hand, and they stay there. This file holds no value
 * of them and no secret: it names each one a service must keep (`preserve()`: the value Railway
 * already holds). A variable Railway holds that this file does not name is shown for removal by
 * the next plan, so add its name to `KEPT_OPTIONAL` first. The only values written here are the
 * ones that are the same for any staging: `HANDY_HOST=staging`, each service's port, and the web
 * service's private address for the API.
 *
 * Production is a different Railway project with its own file (`../production/railway.ts`). This
 * file refuses any environment but `staging`, and names nothing of production's. The two share
 * only how a service is built, started and checked (`../services.ts`).
 *
 * The Railway CLI evaluates this file with Node alone: it imports `railway/iac` and that one
 * sibling, by its full name.
 */
import { defineRailway, preserve, project, service, type VariableValue } from 'railway/iac';
import { PORTS, RUN, privateUrl, type ServiceName } from '../services.ts';

export const STAGING_ENVIRONMENT = 'staging';

/** What this file fixes on the API and the worker. The image defaults to production without it. */
export const FIXED = { HANDY_HOST: 'staging' } as const;

/**
 * The rest of the boot contract (`PRODUCTION_ENV_KEYS`), which the API and the worker keep as
 * Railway holds it. The address is the web service's generated Railway domain, so it is kept too.
 */
export const KEPT = [
  'DATABASE_URL',
  'HANDY_PRODUCTION_HOST_MARKER',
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

/**
 * Staging's own, which boot refuses to start without: the database it may use, and the only
 * phones and mailboxes it may reach. Production has none of these and answers anyone.
 */
export const STAGING_REQUIRED = [
  'HANDY_STAGING_DATABASE_HOST',
  'STAGING_ALLOWED_PHONES',
  'STAGING_ALLOWED_EMAILS',
] as const;

/**
 * Any other variable a service holds in Railway and must keep: the demo user ids for the seed
 * (`STAGING_CLERK_OWNER_SUBJECT` and the rest, on `api`), `STRIPE_PUBLISHABLE_KEY`, the telemetry
 * settings, `HANDY_VROOM_URL` on the worker. Empty until the plan names one: add the name here, for
 * the service that holds it, before applying a plan that would remove it (docs/staging.md).
 */
export const KEPT_OPTIONAL: Record<ServiceName, readonly string[]> = {
  api: [],
  worker: [],
  web: [],
  vroom: [],
};

/** One replica, restarted when it fails, as staging's per-service files had it. */
const placed = { numReplicas: 1, restartPolicyType: 'ON_FAILURE', restartPolicyMaxRetries: 3 } as const;

export default defineRailway((ctx) => {
  if (!ctx.isEnvironment(STAGING_ENVIRONMENT)) {
    throw new Error(`deploy/railway/staging/railway.ts is for the "${STAGING_ENVIRONMENT}" environment only`);
  }
  const kept = (names: readonly string[]): Record<string, VariableValue> =>
    Object.fromEntries(names.map((name) => [name, preserve()]));
  // The API and the worker read one boot contract (packages/contracts/src/production-env.ts).
  const boot = {
    ...kept([...KEPT, ...STAGING_REQUIRED]),
    // The image builds the web app, so every build of it needs the public Clerk key.
    ...kept(['VITE_CLERK_PUBLISHABLE_KEY']),
    ...FIXED,
  };

  const api = service('api', {
    build: RUN.api.build,
    deploy: {
      ...placed,
      // Migrations, then the business and its senders, before the API alone (`../services.ts`).
      ...RUN.api.deploy,
      preDeployTimeoutSeconds: 300,
    },
    env: { ...kept(KEPT_OPTIONAL.api), ...boot, PORT: String(PORTS.api) },
  });

  const worker = service('worker', {
    build: RUN.worker.build,
    deploy: {
      ...placed,
      ...RUN.worker.deploy,
      // One worker at a time, as far as Railway allows.
      overlapSeconds: 0,
      // The desk's lease on a turn (DESK_PASS_LEASE_MS): the worker finishes the turn and the job
      // batch it is on before it exits. Killed sooner, a tester's turn is cut off half way.
      drainingSeconds: 300,
    },
    env: { ...kept(KEPT_OPTIONAL.worker), ...boot, PORT: String(PORTS.worker) },
  });

  // The only public service, on the domain Railway generated for it. It is given no provider secret.
  const web = service('web', {
    build: RUN.web.build,
    deploy: { ...placed, ...RUN.web.deploy },
    env: {
      ...kept(KEPT_OPTIONAL.web),
      ...kept(['VITE_CLERK_PUBLISHABLE_KEY']),
      PORT: String(PORTS.web),
      API_INTERNAL_URL: privateUrl('api', PORTS.api),
    },
  });

  // The route planner (deploy/vroom). Private: no domain. Without it the worker estimates instead.
  const vroom = service('vroom', {
    build: RUN.vroom.build,
    deploy: { ...placed, ...RUN.vroom.deploy },
    env: { ...kept(KEPT_OPTIONAL.vroom) },
  });

  // The project keeps whatever name it was created with.
  return project(ctx.projectName ?? 'handy-os-staging', { resources: [api, worker, web, vroom] });
});
