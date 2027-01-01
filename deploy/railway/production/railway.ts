/**
 * Production on Railway, as Railway Infrastructure as Code (docs/deploy.md).
 *
 * Railway does not read this file during a deploy. A person applies it, from a checkout linked to
 * the production project:
 *
 *   railway config plan  --file deploy/railway/production/railway.ts   # read-only: what would change
 *   railway config apply --file deploy/railway/production/railway.ts   # asks before it changes anything
 *
 * It declares the four services, the GitHub source each release is built from, how each is built,
 * started, checked and stopped, the one public address, and every variable each service is given. It holds no secret: a value that is the
 * business's own is a shared variable of the production environment, set in Railway, and named
 * here only by reference. A variable or service Railway holds that this file does not name is
 * shown for removal by the next plan, so add it here first.
 *
 * Staging is a different Railway project with its own file (`../staging/railway.ts`,
 * docs/staging.md). This file refuses any environment but `production`, and names nothing of
 * staging's. The two share only how a service is built, started and checked (`../services.ts`).
 *
 * The Railway CLI evaluates this file with Node alone: it imports `railway/iac` and that one
 * sibling, by its full name.
 */
import { defineRailway, github, project, service, type VariableValue } from 'railway/iac';
import { PORTS, RUN, privateUrl } from '../services.ts';

export { PORTS };

export const PRODUCTION_ENVIRONMENT = 'production';

/** The address in every quote link sent. It is permanent: docs/deploy.md. */
export const SITE_ADDRESS = 'my.handyservices.app';

/** The public website's address (apps/website). It is permanent too. */
export const WEBSITE_ADDRESS = 'handyservices.app';

/** The premises the public Business Profile shows, and the profile and Instagram links the business data names. */
const STREET_ADDRESS = '75 Holden St, Radford, NG7 3QH';
const PROFILE_URL =
  'https://www.google.com/maps/search/?api=1&query=Handy+Services+75+Holden+St+Radford+NG7+3QH';
const INSTAGRAM_URL = 'https://www.instagram.com/handymannottingham/';

/** Amsterdam, the region the processor register names (docs/compliance/processors.md). */
export const REGION = 'europe-west4-drams3a';

/** The GitHub repository both environments release from. */
export const REPOSITORY = 'Courtneyezra/handy-os';

/** What this file fixes on the API and the worker. Everything else they boot with is shared. */
export const FIXED = {
  HANDY_HOST: 'production',
  SITE_ADDRESS,
  CLERK_AUTHORIZED_PARTIES: `https://${SITE_ADDRESS}`,
} as const;

/**
 * The shared variables of the production environment: the rest of the boot contract
 * (`PRODUCTION_ENV_KEYS`), listed with their rules in `deploy/railway/production/.env.example`.
 * Create each in Railway before the first apply.
 */
export const SHARED = [
  'DATABASE_URL',
  'HANDY_PRODUCTION_HOST_MARKER',
  'HANDY_BUSINESS_ID',
  'HANDY_BUSINESS_SLUG',
  'HANDY_BUSINESS_TRADING_NAME',
  'CLERK_JWT_KEY',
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
 * Optional shared variables the API and the worker are also given. When one is wanted, add its
 * name here in the same change that sets it in Railway (docs/deploy.md lists them, for example
 * `STRIPE_PUBLISHABLE_KEY` for wallet payments or `ANTHROPIC_API_KEY` for the standby).
 */
export const OPTIONAL_SHARED: readonly string[] = [
  'STRIPE_PUBLISHABLE_KEY',
  // The quote page's address search (docs/deploy.md, Address search). Unset, the address is typed.
  'GOOGLE_MAPS_API_KEY',
  // Trace export to Langfuse (packages/telemetry): on only with all three.
  'LANGFUSE_PUBLIC_KEY',
  'LANGFUSE_SECRET_KEY',
  'LANGFUSE_BASE_URL',
  // The office's call alerts (docs/deploy.md, Call alerts). Unset, no alert is sent. Read by the worker.
  'PUSHOVER_APP_TOKEN',
  // A Deepgram key allowed to read billing, for the balance watch only (docs/deploy.md). Unset, Deepgram's balance is not watched.
  'DEEPGRAM_BILLING_API_KEY',
];

/**
 * Each release of all four services is made from `main` once the checks on that commit pass
 * (`checkSuites`): a merge that fails checks deploys nothing. vroom is released with the others, so
 * a merge rebuilds it whether or not `deploy/vroom` changed. Staging declares the same source for
 * its api, worker and web (`../staging/railway.ts`); its vroom has none.
 */
export const RELEASE_SOURCE = github(REPOSITORY, { branch: 'main', checkSuites: true });

/** One replica, in Amsterdam, restarted whenever it stops. */
const placed = {
  restartPolicyType: 'ALWAYS',
  multiRegionConfig: { [REGION]: { numReplicas: 1 } },
} as const;

/** The one PostHog project's ingestion host: the website and the app count into the same project. */
const POSTHOG_HOST = 'https://us.i.posthog.com';

/**
 * What the image writes the public website from at build time, and the web service reads to tell the
 * website's address from the app's. The image is one build for every service, so each is given them.
 * The number is the business's own sending number; none is typed in the website's code.
 * `WEBSITE_POSTHOG_KEY` is the public project key for counting visits: create it as a shared variable.
 */
function websiteBuild(shared: (name: string) => VariableValue) {
  return {
    WEBSITE_ADDRESS,
    SITE_ADDRESS,
    WEBSITE_BRAND_NAME: shared('HANDY_BUSINESS_TRADING_NAME'),
    WEBSITE_STREET_ADDRESS: STREET_ADDRESS,
    WEBSITE_PROFILE_URL: PROFILE_URL,
    WEBSITE_INSTAGRAM_URL: INSTAGRAM_URL,
    WEBSITE_MAIN_NUMBER: shared('TWILIO_FROM_NUMBER'),
    WEBSITE_BUSINESS_ID: shared('HANDY_BUSINESS_ID'),
    WEBSITE_POSTHOG_KEY: shared('WEBSITE_POSTHOG_KEY'),
    // The old site's project region: visits must reach the project the key belongs to.
    WEBSITE_POSTHOG_HOST: POSTHOG_HOST,
    WEBSITE_INDEXABLE: 'true',
  };
}

export default defineRailway((ctx) => {
  if (!ctx.isEnvironment(PRODUCTION_ENVIRONMENT)) {
    throw new Error(
      `deploy/railway/production/railway.ts is for the "${PRODUCTION_ENVIRONMENT}" environment only`,
    );
  }
  const shared = (name: string): VariableValue => ctx.shared[name] as VariableValue;
  // The API and the worker read one boot contract (packages/contracts/src/production-env.ts).
  const boot = {
    ...FIXED,
    ...Object.fromEntries([...SHARED, ...OPTIONAL_SHARED].map((name) => [name, shared(name)])),
    // The image builds the web app, so every build of it needs the public Clerk key.
    VITE_CLERK_PUBLISHABLE_KEY: shared('CLERK_PUBLISHABLE_KEY'),
    ...websiteBuild(shared),
  };

  const api = service('api', {
    source: RELEASE_SOURCE,
    build: RUN.api.build,
    deploy: {
      ...placed,
      // Migrations, then the business and its senders, before the API alone (`../services.ts`).
      ...RUN.api.deploy,
      preDeployTimeoutSeconds: 300,
      overlapSeconds: 0,
      // Time to finish the requests in hand, a webhook among them.
      drainingSeconds: 30,
    },
    env: { ...boot, PORT: String(PORTS.api) },
  });

  const worker = service('worker', {
    source: RELEASE_SOURCE,
    build: RUN.worker.build,
    deploy: {
      ...placed,
      ...RUN.worker.deploy,
      overlapSeconds: 0,
      // The desk's lease on a turn (DESK_PASS_LEASE_MS): the worker finishes the turn and the job
      // batch it is on before it exits. Killed sooner, a customer's turn is cut off half way.
      drainingSeconds: 300,
    },
    env: {
      ...boot,
      PORT: String(PORTS.worker),
      HANDY_VROOM_URL: privateUrl('vroom', PORTS.vroom),
    },
  });

  // The only public service. It is given no provider secret. Its public address (SITE_ADDRESS) is
  // not declared here: Railway refuses a custom domain in a config file. It is added to this service
  // in the dashboard once the service exists (docs/deploy.md, "The address").
  const web = service('web', {
    source: RELEASE_SOURCE,
    build: RUN.web.build,
    deploy: {
      ...placed,
      ...RUN.web.deploy,
      overlapSeconds: 0,
      drainingSeconds: 30,
    },
    env: {
      PORT: String(PORTS.web),
      API_INTERNAL_URL: privateUrl('api', PORTS.api),
      WORKER_INTERNAL_URL: privateUrl('worker', PORTS.worker),
      VITE_CLERK_PUBLISHABLE_KEY: shared('CLERK_PUBLISHABLE_KEY'),
      ...websiteBuild(shared),
      // The app's page views go to the website's project; the web build reads these two.
      VITE_POSTHOG_KEY: shared('WEBSITE_POSTHOG_KEY'),
      VITE_POSTHOG_HOST: POSTHOG_HOST,
    },
  });

  // The route planner (deploy/vroom). Private: no domain. Without it the worker estimates instead.
  const vroom = service('vroom', {
    source: RELEASE_SOURCE,
    build: RUN.vroom.build,
    deploy: { ...placed, ...RUN.vroom.deploy },
    env: { PORT: String(PORTS.vroom) },
  });

  // The project keeps whatever name it was created with.
  return project(ctx.projectName ?? 'handy-os-production', { resources: [api, worker, web, vroom] });
});
