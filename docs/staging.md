# Railway staging

V1 is frozen. This is a separate staging deployment with invented job data and allowlisted consenting tester identifiers for sign-off. Production is a different Railway project with its own variables and its own config ([deploy.md](deploy.md)); nothing here is set there, and nothing of production's is set here. Nothing here provisions accounts. API, worker and the static web server use `deploy/Dockerfile`, with three service commands. The browser talks to the API through the web server on the same origin; only web needs a public domain.

## Founder account checklist

Create a Railway project with an environment named `staging`, and three services named `api`, `worker`, and `web`. Keep staging secrets separate from production and do not copy production data.

| Account    | What the founder creates                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Neon       | A new, empty staging project/database (or an empty schema-only branch). Never branch production customer data. Use a direct, non-pooler connection with `sslmode=require`.                                                                                                                                                                                                                                                                                                                     |
| Stripe     | Test secret key `sk_test_…`, test webhook endpoint and its `whsec_…` signing secret. Use only Stripe test-mode Checkout and refunds. For wallet payments on the quote page, also the `pk_test_…` publishable key as `STRIPE_PUBLISHABLE_KEY` and the staging address registered as a payment method domain in the sandbox ([deploy guide](deploy.md#wallet-payments-on-the-quote-page)); manual contractor payment recording follows [the money guide](../packages/money/README.md#not-built). |
| Twilio     | A separate staging account and number. Do not configure production inbound numbers to staging. Staging sends SMS and WhatsApp and rings call legs only to `STAGING_ALLOWED_PHONES`, regardless of credentials.                                                                                                                                                                                                                                                                                 |
| Clerk      | Development application, `pk_test_…` publishable key, JWT public key and development webhook secret. Create only invented demo users.                                                                                                                                                                                                                                                                                                                                                          |
| Resend     | Separate restricted staging key and webhook secret; use a test sender. Resend keys have no test/live prefix; the allowlist `STAGING_ALLOWED_EMAILS` supplies the safety boundary. Inbound email is read then refused before storage unless its sender is allowlisted.                                                                                                                                                                                                                          |
| OpenRouter | Separate key with a low provider-enforced spend limit, e.g. £5 equivalent. Leave `HANDY_MODELS_DIRECT` unset; the limit covers gateway calls, but excludes any direct standby spend.                                                                                                                                                                                                                                                                                                           |
| Anthropic  | Optional. Without it there is no standby route. If you set it, use a separate key with a low account budget. The OpenRouter limit does not cap Anthropic.                                                                                                                                                                                                                                                                                                                                      |
| Deepgram   | Separate staging key for transcription; do not supply real recordings.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| R2/S3      | Empty bucket named `staging-handy` or another `staging-…` name, credentials restricted to that bucket, HTTPS endpoint and region. Allow only the staging web origin in bucket CORS.                                                                                                                                                                                                                                                                                                            |

Keys with no test/live distinction cannot be classified from their contents. Provider isolation and restricted credentials are required. Boot checks enforce the known Stripe and Clerk prefixes, the exact staging database hostname, a database hostname distinct from the production marker, and the staging bucket prefix. They do not prove ownership of those accounts. No real customer data is permitted in staging.

## Configure and deploy

1. Copy the variable names from `deploy/.env.example`, with the staging overrides in `deploy/railway/.env.example`, into Railway shared variables for API and worker; fill every required value. Do not commit secrets. Set `HANDY_HOST=staging` explicitly (the image defaults to production). Set `HANDY_STAGING_DATABASE_HOST` to the complete hostname of the empty Neon staging endpoint. `HANDY_PRODUCTION_HOST_MARKER` remains the actual production endpoint marker, at least eight characters, and must not occur in the staging hostname. Set `DATABASE_URL` to the staging direct URL.
2. Set `STAGING_ALLOWED_PHONES` (comma-separated E.164 numbers) and `STAGING_ALLOWED_EMAILS` (comma-separated addresses): the founder's and Ben's phones and the test handymen. Both are required on staging and boot refuses without them. Staging sends SMS, WhatsApp and email only to these, and refuses every other recipient before the provider is asked. A call leg is the same: a placed call or a `<Dial>` to a number not on the list is never made. On an inbound call a non-allowlisted assignee is skipped to the office handset, a non-allowlisted office handset is skipped to the missed-call text, and that text too reaches the caller only when they are on the list. A handyman-placed call to a customer not on the list is refused once he answers. Inbound SMS, WhatsApp, email, calls and web enquiries are refused before storage unless every supplied sender identifier is allowlisted. Add only consenting testers: the founder, Ben and named test handymen.
3. WhatsApp templates: an approved ContentSid belongs to one Twilio account and its WhatsApp Business Account. The default SIDs in [`APPROVED_TEMPLATES`](../packages/contracts/src/approved-templates.ts) are approved in the production account, so they send when the staging number is in that same account and `comms.approved_templates` can stay empty. A staging number in a separate Twilio account needs its own Meta-approved copy of each template: put that account's SIDs in the staging business's `comms.approved_templates`, in the shapes [deploy.md](deploy.md#what-is-ready-and-what-is-not) describes. Otherwise every templated send outside the 24-hour window fails at the provider. Boot cannot tell which account the defaults belong to, so it does not check this.
4. Choose a new staging business UUID, slug and trading name for `HANDY_BUSINESS_ID`, `HANDY_BUSINESS_SLUG`, and `HANDY_BUSINESS_TRADING_NAME`. Use invented job data; the only real data permitted is the phone, email and WhatsApp name identifiers of those allowlisted consenting testers.
5. Generate the web service's Railway HTTPS domain. Put its bare hostname in `SITE_ADDRESS`, and its `https://` origin in `CLERK_AUTHORIZED_PARTIES`. Configure the Clerk development application for that origin.
6. Use repository root `/` for each service. Set the service Config File Path to `/deploy/railway/api.json`, `/deploy/railway/worker.json`, and `/deploy/railway/web.json` respectively. Each selects the same Dockerfile. Set `VITE_CLERK_PUBLISHABLE_KEY` on all three builds to the same development publishable key as `CLERK_PUBLISHABLE_KEY`. This is public; secret keys are runtime variables only. Builds from the same commit and public build key have the same artifact contents; Railway may build each service separately.
7. Set API `PORT=3000`, worker `PORT=3001`, and web `PORT=8080`. Web needs only `PORT`, `VITE_CLERK_PUBLISHABLE_KEY`, and `API_INTERNAL_URL=http://api.railway.internal:3000`; never give web provider secrets. Web also shows the worker's readiness at `/worker/ready`, asking `http://worker.railway.internal:3001` unless `WORKER_INTERNAL_URL` names another private address. API and worker use the shared variables above. Staging worker readiness uses `PORT` so Railway can probe it. Keep API and worker off public domains.
8. Deploy API first. Only API has a pre-deploy command: `/bin/sh -c 'node dist/migrate.js && node dist/bootstrap.js'`. Railway runs a Dockerfile service's command without a shell, so the `&&` needs the explicit `/bin/sh -c`. It applies pending migrations once per API deploy through the existing journal and registers the business senders. A failed command prevents that service starting. Set a 300-second pre-deploy timeout in Railway. Deploy worker only after API succeeds, then web. Disable independent automatic worker deploys; repeat this order for releases that change schema. Keep one worker replica and zero overlapping worker deployments.
9. Optional: configure observability on API and worker using [the telemetry guide](../packages/telemetry/README.md#destinations), including the processor-agreement prerequisite for Langfuse. For durable workflow versioning, follow [the worker guide](../apps/worker/README.md#durable-workflows-dbos-transact).
10. Health checks use `/ready`. API checks the database; worker checks database and queue startup; web proxies API readiness. `/health` remains the liveness check. Railway health checks gate a deployment, rather than continuously monitoring it. Review logs after deployment.

These config paths and pre-deploy semantics follow [Railway config as code](https://docs.railway.com/config-as-code) and [pre-deploy commands](https://docs.railway.com/deployments/pre-deploy-command). Railway has deprecated these per-service config files: it stops reading them on 1 December 2026 and a new service cannot use one ([Railway's notice](https://docs.railway.com/infrastructure-as-code#migrating-from-config-as-code)). Before that date a person must move staging's services to Infrastructure as Code with `railway config migrate` against the staging project, keeping the result apart from production's `deploy/railway/production/railway.ts`; until then the steps above stand. For shutdown, allow at least 300 seconds for worker draining in the service settings. Rollback means redeploying the previous commit/image; migrations do not run backwards.

## Seed invented accounts

In the Clerk development dashboard create demo owner, operator and contractor users, using Clerk's supported test identities. Do not add a customer's email or phone. Record their development user ids as `STAGING_CLERK_OWNER_SUBJECT`, `STAGING_CLERK_OPERATOR_SUBJECT`, and `STAGING_CLERK_CONTRACTOR_SUBJECT` on API. The customer uses a quote link rather than a login.

For each of the three demo users, open the user in the Clerk development dashboard and edit **Public metadata** to include:

```json
{
  "handy_os": {
    "businessId": "<HANDY_BUSINESS_ID>"
  }
}
```

Replace `<HANDY_BUSINESS_ID>` with the staging business UUID configured on API and worker. Save this for the owner, operator and contractor before signing in. The browser uses this metadata to select the business; authorization still requires the server-side linked login and role assignments created by the seed below.

Run once in an API service shell, with its existing staging environment:

```sh
node dist/staging-seed.js
```

The command refuses production configuration before connecting. It creates four invented parties (Demo owner, operator, contractor and customer), gives their roles through the role service and links the supplied Clerk development subjects through the login service. The demo contractor has every job category Handy does as a skill (`DEMO_SKILLS`: each of `JOB_CATEGORIES` as the matcher reads it, with mounting and general repairs), so category skills alone do not exclude him from matching. He has a Nottingham city-centre base, a 30-mile radius covering Nottingham and Derby, and a confirmed Monday–Friday 08:00–17:00 standing week; see [scheduling](../packages/scheduling/README.md#working-days-and-capacity) for slot capacity and [the desk guide](../apps/web/README.md) for changing his working days. No regulated accreditations are invented. It is repeatable; it leaves existing party and profile records intact, except that a profile still holding the first seed's seven skills gains every category with the rest of it kept, fills missing weekdays without overwriting existing diary entries, assigns any missing roles and links the supplied logins. It does not move money, create quotes or send messages. To try masked messaging from a real handset, set `STAGING_TEST_HANDYMAN_PHONE` to one consenting tester's E.164 number. It must also be in `STAGING_ALLOWED_PHONES`, or the seed refuses before writing anything. The seed gives the demo contractor that phone, once; a number another party already holds is refused. Leave it unset and no phone is added or removed; an existing phone remains. Demo party ids end in `0001`, `0002`, `0003`, `0004`, respectively, under `00000000-0000-4000-8000-`. New enquiries and jobs are created through the existing application flows, not direct SQL. Use invented names, addresses and job details. For provider sign-off, use the consenting tester identifiers configured in step 2; synthetic contact details in fixtures use `.invalid` emails and Ofcom drama numbers (`+447700900xxx`, `+441632960xxx`).

On the staging API service, append `&& node dist/staging-seed.js` inside the pre-deploy shell command after bootstrap so each deployment fills any missing demo setup. Keep that override on staging: the seed refuses production. Jobs that already exhausted their offer chain still need Ben's existing reassign flow; the seed enables fresh enquiries and does not replay old offers.

Ben can also add a handyman on the desk (Handymen, then "Add a handyman"). On staging the API refuses any mobile or email that is not in `STAGING_ALLOWED_PHONES` or `STAGING_ALLOWED_EMAILS` before anything is stored, so only a consenting tester's number can be given, and his invitation text goes only to it.

For customer media import, review behavior and failure diagnostics, see [object-storage.md](object-storage.md). Do not export staging records or media to diagnose a failure.

Configure development webhooks on the public web origin using the paths in [deploy.md](deploy.md#accounts-and-variables), substituting the staging business id. Clerk webhook claims still require an invited or linked identity. Do not expose unsigned bypass endpoints or stub authentication.

## iPhone and end-to-end sign-off

- After the first staging deploy, complete WP0's Railway trace check: configure trace export on API and worker as described in deploy step 9, then send an invented enquiry from an allowlisted tester and let one full desk turn complete. In Railway, inspect the exported span for that turn and confirm it carries token usage and `handy.business_id` matching `HANDY_BUSINESS_ID` (see the [exported-span contract](../packages/telemetry/README.md#what-leaves-the-process)). Record the trace id and the check result in the staging sign-off; WP0's deferred deployment check remains incomplete until this is confirmed.

Open the web HTTPS domain in Safari on an iPhone. In macOS Xcode, launch Simulator, choose an iPhone device, open Safari and enter the same URL. The simulator runs the browser application, not a native iOS app. Sign in with the development demo accounts; check founder, operator and contractor surfaces, navigation, scrolling and forms. Safari's Develop menu can inspect a connected iPhone or simulator page.

Run `pnpm check` locally before a staging release; tests use fakes, embedded Postgres and at most two workers, without provider calls. The [browser test lane](../tools/e2e/README.md) and [V1 evals](../packages/evals/README.md) provide the V1 journey evidence. Use their documented commands and fixtures for end-to-end assertions; staging complements those checks with HTTPS, Clerk development sessions, deployment and mobile layout checks.

This deployment delivers messages and rings call legs only to the contacts in `STAGING_ALLOWED_PHONES` and `STAGING_ALLOWED_EMAILS`; test end to end from those phones and mailboxes. Stripe test-mode Checkout and refunds use the existing payment adapter; manual contractor payment recording follows [the money guide](../packages/money/README.md#not-built). Configure the Stripe test webhook on the staging origin and use only test-mode payment methods for deposit, balance and refund sign-off. Automated checks continue to use the fake payment provider and mocked Stripe transport; a green automated run does not prove the externally configured Stripe test webhook. Verify unsafe key prefixes and a production database marker refuse boot, `/ready` succeeds, unauthenticated private routes refuse access, and each linked demo account receives only its role's access. Review the event record and exceptions queue after each invented enquiry.

## Reset after sign-off

Staging data is never copied anywhere: do not export, back up, branch or download its records. Use invented names, job details, addresses, message content and media; the only exception is identifiers of allowlisted consenting testers.

When sign-off ends, stop API and worker and disable automatic deployments. In the API service shell with the staging environment, confirm `HANDY_HOST=staging` and that the database URL hostname exactly matches `HANDY_STAGING_DATABASE_HOST`, then wipe all application, queue and migration data:

```sh
node --input-type=module <<'JS'
import pg from 'pg';
if (process.env.HANDY_HOST !== 'staging' ||
    new URL(process.env.DATABASE_URL).hostname !== process.env.HANDY_STAGING_DATABASE_HOST) {
  throw new Error('refusing reset outside the staging database');
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query('DROP SCHEMA IF EXISTS public, queue, drizzle CASCADE; CREATE SCHEMA public');
} finally {
  await client.end();
}
JS
```

Keep services stopped after reset. A later staging sign-off starts again with migrations, bootstrap and the invented-account seed; do not restore prior staging data.
