# Railway staging

V1 is frozen. This is a separate staging deployment with invented job data and allowlisted consenting tester identifiers for sign-off. Production is a different Railway project with its own variables and its own config ([deploy.md](deploy.md)); nothing here is set there, and nothing of production's is set here. Nothing here provisions accounts. API, worker and the static web server use `deploy/Dockerfile`, with three service commands. How each service is built, started, checked and stopped is declared in [`deploy/railway/staging/railway.ts`](../deploy/railway/staging/railway.ts), which a person applies ([Railway config](#railway-config-plan-and-apply)). The browser talks to the API through the web server on the same origin; only web needs a public domain.

## Founder account checklist

Create a Railway project with an environment named `staging`, and three services named `api`, `worker`, and `web`. The config also declares `vroom`, the private route planner ([`deploy/vroom`](../deploy/vroom/README.md)), and the private `staging-demo` cron service; an apply creates either if it is not there. Keep staging secrets separate from production and do not copy production data.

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

1. Set every variable named in [`deploy/railway/staging/.env.example`](../deploy/railway/staging/.env.example) on the API and worker services in Railway; a service variable may take its value from a shared variable of the `staging` environment. Fill every required value. Do not commit secrets. `HANDY_HOST=staging` is set by `railway.ts` (the image defaults to production). Set `HANDY_STAGING_DATABASE_HOST` to the complete hostname of the empty Neon staging endpoint. `HANDY_PRODUCTION_HOST_MARKER` remains the actual production endpoint marker, at least eight characters, and must not occur in the staging hostname. Set `DATABASE_URL` to the staging direct URL.
2. Set `STAGING_ALLOWED_PHONES` (comma-separated E.164 numbers) and `STAGING_ALLOWED_EMAILS` (comma-separated addresses): the founder's and Ben's phones and the test handymen. Both are required on staging and boot refuses without them. Staging sends SMS, WhatsApp and email only to these, and refuses every other recipient before the provider is asked. A call leg is the same: a placed call or a `<Dial>` to a number not on the list is never made. On an inbound call a non-allowlisted assignee is skipped to the office handset, a non-allowlisted office handset is skipped to the missed-call text, and that text too reaches the caller only when they are on the list. A handyman-placed call to a customer not on the list is refused once he answers. Inbound SMS, WhatsApp, email, calls and web enquiries are refused before storage unless every supplied sender identifier is allowlisted. Add only consenting testers: the founder, Ben and named test handymen.
3. WhatsApp templates: an approved ContentSid belongs to one Twilio account and its WhatsApp Business Account. The default SIDs in [`APPROVED_TEMPLATES`](../packages/contracts/src/approved-templates.ts) are approved in the production account, so they send when the staging number is in that same account and `comms.approved_templates` can stay empty. A staging number in a separate Twilio account needs its own Meta-approved copy of each template: put that account's SIDs in the staging business's `comms.approved_templates`, in the shapes [deploy.md](deploy.md#what-is-ready-and-what-is-not) describes. Otherwise every templated send outside the 24-hour window fails at the provider. Boot cannot tell which account the defaults belong to, so it does not check this.
4. Choose a new staging business UUID, slug and trading name for `HANDY_BUSINESS_ID`, `HANDY_BUSINESS_SLUG`, and `HANDY_BUSINESS_TRADING_NAME`. Use invented job data; the only real data permitted is the phone, email and WhatsApp name identifiers of those allowlisted consenting testers.
5. Generate the web service's Railway HTTPS domain. Put its bare hostname in `SITE_ADDRESS`, and its `https://` origin in `CLERK_AUTHORIZED_PARTIES`. Configure the Clerk development application for that origin. This is the one domain staging's app has, and generating it is this setup step, done once. To find it later, list it ([Find the web address and check readiness](#find-the-web-address-and-check-readiness)); never generate one for API or worker.
6. Use repository root `/` for each service. Leave each service's Config File Path empty after the [cutover](#railway-config-plan-and-apply): the retired files have been removed, and `railway.ts` gives the three the same Dockerfile and each its own start command. Set `VITE_CLERK_PUBLISHABLE_KEY` on all three builds to the same development publishable key as `CLERK_PUBLISHABLE_KEY`. This is public; secret keys are runtime variables only. Builds from the same commit and public build key have the same artifact contents; Railway may build each service separately.
7. `railway.ts` sets API `PORT=3000`, worker `PORT=3001`, and web `PORT=8080`, and web's `API_INTERNAL_URL=http://api.railway.internal:3000`. Web needs only those two and `VITE_CLERK_PUBLISHABLE_KEY`; never give web provider secrets. Web also shows the worker's readiness at `/worker/ready`, asking `http://worker.railway.internal:3001` unless `WORKER_INTERNAL_URL` names another private address. API and worker use the shared variables above. Staging worker readiness uses `PORT` so Railway can probe it. Keep API and worker off public domains.
8. [Plan and apply the Railway config](#railway-config-plan-and-apply), then deploy API first. Only API has a pre-deploy command: `/bin/sh -c 'node dist/migrate.js && node dist/bootstrap.js && node dist/staging-seed.js'`. Railway runs a Dockerfile service's command without a shell, so the `&&` needs the explicit `/bin/sh -c`. It applies pending migrations once per API deploy through the existing journal and registers the business senders, then runs the repeatable staging seed described below, which gives up on a wait rather than hold the deploy. A failed command prevents that service starting. `railway.ts` gives it a 300-second timeout. Deploy worker only after API succeeds, then web. Disable independent automatic worker deploys; repeat this order for releases that change schema. `railway.ts` keeps one worker replica and zero overlapping worker deployments.
9. Optional: configure observability on API and worker using [the telemetry guide](../packages/telemetry/README.md#destinations), including the processor-agreement prerequisite for Langfuse. For durable workflow versioning, follow [the worker guide](../apps/worker/README.md#durable-workflows-dbos-transact).
10. Health checks use `/ready`. API checks the database; worker checks database and queue startup; web proxies API readiness, and the worker's at `/worker/ready`. `/health` remains the liveness check. Railway health checks gate a deployment, rather than continuously monitoring it. Review logs after deployment, and check both readiness routes with `pnpm staging:ready` ([Find the web address and check readiness](#find-the-web-address-and-check-readiness)).

Pre-deploy semantics follow Railway's [pre-deploy commands](https://docs.railway.com/deployments/pre-deploy-command). For shutdown, `railway.ts` allows the worker 300 seconds to drain. Rollback means redeploying the previous commit/image; migrations do not run backwards.

## Railway config: plan and apply

Staging's services are declared in [`deploy/railway/staging/railway.ts`](../deploy/railway/staging/railway.ts) as Railway Infrastructure as Code, beside production's `deploy/railway/production/railway.ts`. The two share only how a service is built, started and checked ([`deploy/railway/services.ts`](../deploy/railway/services.ts)); each sets its own variables, restart rule and stop times, and each refuses the other's environment. Railway does not read the file during a deploy. A person applies it, and nothing in this repository does.

It replaces the per-service files staging used before (`deploy/railway/api.json`, `worker.json`, `web.json` and `vroom.json`), which are gone from the repository. Railway has deprecated that kind of file: it stops reading them on 1 December 2026 and a new service cannot use one ([Railway's notice](https://docs.railway.com/infrastructure-as-code#migrating-from-config-as-code)).

What the file does and does not hold:

- It keeps the API, worker, web and vroom service settings, the API's pre-deploy command and timeout, and the worker's drain with no overlap. It also declares the daily `staging-demo` service, with its own image, no domain and no retries.
- It sets `HANDY_HOST=staging` on API, worker and the cron; `PORT` on API, worker and web; and `API_INTERNAL_URL` on web. The cron references its runtime inputs on the other services. Existing variables it names are kept at their Railway values.
- A variable a service holds in Railway that the file does not name is shown for removal by the next plan. Name it in `KEPT_OPTIONAL` in `railway.ts`, for the service that holds it, before applying.
- It keeps API, worker and web connected to `Courtneyezra/handy-os`, branch `main`, and keeps both existing Railway buckets, `staging` and `files`, in region `ams`. Service placement and web's generated address stay as Railway has them.
- Firstmate reported a live plan at commit `8987255d` on 7 November 2026: 1 to add (`vroom`), 3 to change (API, worker and web deploy settings only), and 0 to destroy. This records a plan, not an apply. The declarations are type-checked against Railway's SDK and checked by `tools/railway-staging.test.ts`; a fresh live plan must still pass the checks below before applying.

Run these in order, with the Railway CLI (5.42.1 or newer), from a checkout of this repository with `pnpm install` done. Do the whole of it in one sitting and deploy nothing to staging part way through. The retired files are no longer in the repository, so from the moment a service's Config File Path names a missing file or is cleared, until step 6 is done, a staging deploy may fail or start without its pre-deploy command, health check and start command.

1. Link the checkout to staging, choosing the staging project and its `staging` environment. Never production's:

   ```sh
   railway link
   ```

2. Only the first time, while a service still has a Config File Path: take the services off the retired files, because Railway will not plan a service that still reads one. `status` lists the services that do; `cutover` clears each one's Config File Path and records what it cleared (`railway config migrate undo` puts them back). Clearing the path by hand in each service's Settings does the same.

   ```sh
   railway config migrate status
   railway config migrate cutover
   ```

3. Plan. This is read-only and changes nothing:

   ```sh
   railway config plan --file deploy/railway/staging/railway.ts --environment staging
   ```

   Start `railway` itself, not through a wrapper such as `timeout`: the file's SDK checks the CLI's version by running the program the shell names in `$_`, and refuses when that is the wrapper.

4. Read the plan, every line, against `railway.ts`. Check that it names the `staging` environment. **It must show nothing removed:** no service, no variable, no domain, no bucket. It must keep the three GitHub sources on `main` and the API staging seed. The changes to expect are settings moving from the retired files into Railway (start command, health check, pre-deploy command and timeout, restart rule, the worker's drain and overlap), `HANDY_HOST`, `PORT` and `API_INTERNAL_URL` where they were not already set to the same value, and `vroom` and `staging-demo` created if staging does not already have them. Leave the demo disabled for this apply.
5. If the plan removes anything, stop: do not apply. A variable shown for removal is one staging holds that the file does not name. Add its name to `KEPT_OPTIONAL` in `railway.ts` for that service, in a reviewed change, and go back to step 3. Anything else shown for removal is a difference between the file and staging: bring it to whoever owns staging before going on.
6. Apply. It prints the plan again and asks before it changes anything. Answer yes only if it is the plan read in step 4. Never pass `--yes` or `--confirm-destructive`.

   ```sh
   railway config apply --file deploy/railway/staging/railway.ts --environment staging
   ```

   Plan again after an apply that created a service. Railway created `staging-demo` without its CI gate, and the next plan showed `source.checkSuites (null → true)`; a second apply set it. Repeat until the plan says the configuration is up to date.

7. Deploy API, then worker, then web, as in step 8 of [Configure and deploy](#configure-and-deploy), and confirm `/ready` and `/worker/ready` on the web address with `pnpm staging:ready` ([Find the web address and check readiness](#find-the-web-address-and-check-readiness)).

After any later change to `railway.ts`, repeat steps 1 and 3 to 7 before the release that needs it. A setting changed in Railway's dashboard instead is undone by the next apply, so change the file.

## Find the web address and check readiness

Staging's `web` service is its only way in from outside. The API's readiness is `/ready` on the web address, and the worker's is `/worker/ready`, which web asks of the worker over the private network. Neither API nor worker has an address of its own, and neither needs one for a check. To find the web address and check both routes, from a checkout linked to staging, or naming its project:

```sh
pnpm staging:ready
pnpm staging:ready --project <staging project id>
```

It changes nothing. It:

1. Checks that Railway's command line is 5.42.1 or newer. Older releases have no `domain list` and read `list` as the name of a custom domain to create.
2. Lists the domains of `web`, `api` and `worker` in the `staging` environment, each with `railway domain list --service <service> --environment staging --json`.
3. Requests `https://<web address>/ready` and `https://<web address>/worker/ready` once each.

It prints what it found and passes when web has a domain, API and worker have none, and both routes answer 200 with `{"status":"ready"}`. Otherwise it names what failed and exits 1. A domain on API or worker is a fault to bring to whoever owns staging; the check never removes one. When web has no domain it stops there: generating one is [setup step 5](#configure-and-deploy), not a lookup.

**Listing a domain is not creating one.** `railway domain` with no subcommand, or with a name, is the create command. On a service that already has a domain it prints that domain and creates nothing, so on web it looks like a lookup; on API or worker, which have none, it generates a public domain at once, and the internet can reach that service. Only `railway domain list` and `railway domain status` read. The Railway connection's `generate_domain` behaves the same way. A coding agent's call to either, or to anything else that creates, changes or removes a domain, waits for a person's yes, staging named or not ([deploy.md](deploy.md#productions-keys-need-a-persons-yes)).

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

The seed runs during API deployment as described in setup step 8. To fill missing demo setup without another deploy, run it in an API service shell with its existing staging environment:

```sh
node dist/staging-seed.js
```

The seed is bounded and best effort on a wait. It waits at most 30 seconds for a database connection and for any one lock (`SEED_WAIT_MS` in `apps/api/src/staging-seed.ts`). When a wait runs out it rolls back, prints one line that starts `staging seed gave up at step`, and exits 0, so the deploy goes on without it; migrate and bootstrap still stop a deploy that fails them. The line names the step it was on and, for a lock, the holding session's state, transaction age and application name, never its query. The seed is repeatable, so the next deploy, or the command above, seeds what it missed. Any other seed error still fails the deploy.

The command refuses production configuration before connecting. It creates four invented parties (Demo owner, operator, contractor and customer), gives their roles through the role service and links the supplied Clerk development subjects through the login service. The demo contractor has every job category Handy does as a skill (`DEMO_SKILLS`: each of `JOB_CATEGORIES` as the matcher reads it, with mounting and general repairs), so category skills alone do not exclude him from matching. He has a Nottingham city-centre base, a 30-mile radius covering Nottingham and Derby, and a confirmed Monday–Friday 08:00–17:00 standing week; see [scheduling](../packages/scheduling/README.md#working-days-and-capacity) for slot capacity and [the desk guide](../apps/web/README.md) for changing his working days. No regulated accreditations are invented. It is repeatable; it leaves existing party and profile records intact, except that a profile still holding the first seed's seven skills gains every category with the rest of it kept, fills missing weekdays without overwriting existing diary entries, assigns any missing roles and links the supplied logins. It also vets him for customer picks (an approval date, and insurance for a year from the run, only while he has neither), sets the emergency attendance rate (£84 an hour, £120 at least) when the business has none, and marks the next 30 nights on call for him, so Handy's prices reach a customer and a night make-safe visit can be tried. What Ben or the founder set since stays; each run marks the nights then in reach, so a staging that stays up past 30 days needs the seed run again (it runs on every API deploy). It does not move money, create quotes or send messages. To try masked messaging from a real handset, set `STAGING_TEST_HANDYMAN_PHONE` to one consenting tester's E.164 number. It must also be in `STAGING_ALLOWED_PHONES`, or the seed refuses before writing anything. The seed gives the demo contractor that phone, once; a number another party already holds is refused. Leave it unset and no phone is added or removed; an existing phone remains. Demo party ids end in `0001`, `0002`, `0003`, `0004`, respectively, under `00000000-0000-4000-8000-`. New enquiries and jobs are created through the existing application flows, not direct SQL. Use invented names, addresses and job details. For provider sign-off, use the consenting tester identifiers configured in step 2; synthetic contact details in fixtures use `.invalid` emails and Ofcom drama numbers (`+447700900xxx`, `+441632960xxx`).

Jobs left with Ben from before customer picks still need Ben's existing place-by-hand flow; the seed enables fresh enquiries and does not replay old offers.

Staging keeps invented test numbers for tenants (Ofcom's drama ranges, `+447700900xxx` and `+441632960xxx`, as typed on a landlord's home) so a flow can be walked without a tester's phone. Any other number not on `STAGING_ALLOWED_PHONES` is still refused. An invented number is never messaged: the staging providers send only to the allowlist, and an invented number is not on it.

### The website's address

Staging's website is built from `WEBSITE_ADDRESS`, a second address on the `web` service, which serves the app on `SITE_ADDRESS`. A Railway service holds one generated domain, so the second is a custom domain the founder controls: add it to `web` in Railway, point its DNS record where Railway says, then set `WEBSITE_ADDRESS` to it (bare hostname) on `web`, `api` and `worker` and deploy `web` again, because the website is written at build time. Until then the variable holds the placeholder `website.staging.invalid`, which nothing answers.

Ben can also add a handyman on the desk (Handymen, then "Add a handyman"). On staging the API refuses any mobile or email that is not in `STAGING_ALLOWED_PHONES` or `STAGING_ALLOWED_EMAILS` before anything is stored, so only a consenting tester's number can be given, and his invitation text goes only to it.

For customer media import, review behavior and failure diagnostics, see [object-storage.md](object-storage.md). Do not export staging records or media to diagnose a failure.

Configure development webhooks on the public web origin using the paths in [deploy.md](deploy.md#accounts-and-variables), substituting the staging business id. Clerk webhook claims still require an invited or linked identity. Do not expose unsigned bypass endpoints or stub authentication.

## iPhone and end-to-end sign-off

- After the first staging deploy, complete WP0's Railway trace check: configure trace export on API and worker as described in deploy step 9, then send an invented enquiry from an allowlisted tester and let one full desk turn complete. In Railway, inspect the exported span for that turn and confirm it carries token usage and `handy.business_id` matching `HANDY_BUSINESS_ID` (see the [exported-span contract](../packages/telemetry/README.md#what-leaves-the-process)). Record the trace id and the check result in the staging sign-off; WP0's deferred deployment check remains incomplete until this is confirmed.

Open the web HTTPS domain in Safari on an iPhone. In macOS Xcode, launch Simulator, choose an iPhone device, open Safari and enter the same URL. The simulator runs the browser application, not a native iOS app. Sign in with the development demo accounts; check founder, operator and contractor surfaces, navigation, scrolling and forms. Safari's Develop menu can inspect a connected iPhone or simulator page.

Run `pnpm check` locally before a staging release; tests use fakes, embedded Postgres and at most two workers, without provider calls. The [browser test lane](../tools/e2e/README.md) and [V1 evals](../packages/evals/README.md) provide the V1 journey evidence. Use their documented commands and fixtures for end-to-end assertions; staging complements those checks with HTTPS, Clerk development sessions, deployment and mobile layout checks.

This deployment delivers messages and rings call legs only to the contacts in `STAGING_ALLOWED_PHONES` and `STAGING_ALLOWED_EMAILS`; test end to end from those phones and mailboxes. Stripe test-mode Checkout and refunds use the existing payment adapter; manual contractor payment recording follows [the money guide](../packages/money/README.md#not-built). Configure the Stripe test webhook on the staging origin and use only test-mode payment methods for deposit, balance and refund sign-off. Automated checks continue to use the fake payment provider and mocked Stripe transport; a green automated run does not prove the externally configured Stripe test webhook. Verify unsafe key prefixes and a production database marker refuse boot, `/ready` succeeds, unauthenticated private routes refuse access, and each linked demo account receives only its role's access. Review the event record and exceptions queue after each invented enquiry.

## The daily demo loop

Each morning staging can hold one fresh invented job that walked the loop, so the job can be opened in Oversee to see where it stopped. `pnpm staging:demo` plays one invented customer (`Demo loop 31 Dec 2026` style name, the drama-range number and the `.invalid` address in `STAGING_DEMO_CUSTOMER`, `packages/contracts/src/production-env.ts`; an invented Nottingham address) through the product's own doors, in this order: the web enquiry form, the desk's scoping, Handy's price, the quote link, a Stripe test-mode payment that books the demo handyman's day, his on-my-way, arrived and complete steps with photos, the customer's sign-off, the balance paid in test mode, and aftercare's check-in. Search Oversee's work list for `Demo loop` to find the job. The run records each stage it passed and the first stage it could not pass (`firstStuck`) as JSON, printed to the log and written to `STAGING_DEMO_REPORT_DIR` (the system temp folder when unset).

The demo uses the staging database, the generated staging web address, and Stripe test mode. It refuses to open either the database or the web form unless `HANDY_HOST=staging`, the database hostname matches `HANDY_STAGING_DATABASE_HOST` and not the production marker, `SITE_ADDRESS` matches the generated web hostname (`STAGING_DEMO_WEB_HOST`), and the Stripe secret starts with `sk_test_`. A configured Clerk key must also be a development key.

For the handyman steps, keep `CLERK_SECRET_KEY` on staging API with `STAGING_CLERK_CONTRACTOR_SUBJECT`, and supply the matching Stripe sandbox `STRIPE_PUBLISHABLE_KEY` to staging API and worker. The API itself starts the demo's wallet checkout. These are Railway runtime variables, not Docker build arguments. The cron uses references to staging API, worker and web variables and does not receive outbound messaging credentials. The form admits the invented pair; staging never sends to it through its providers. Do not put that pair on the outbound allowlist.

**Budget:** Before switching on, verify staging API and worker use the same OpenRouter inference key. Leave `HANDY_MODELS_DIRECT`, `HANDY_MEDIA_DIRECT_CONFIRMED` and `ANTHROPIC_API_KEY` unset on both so the demo cannot incur direct provider spend. Set that key's OpenRouter limit to **$10 or less, daily reset, including bring-your-own-key usage** (`KEY_DAILY_CEILING_USD` in `tools/staging-demo/budget.ts`). The same key serves every other model call on staging, the playground and crew live checks included, so the ceiling is staging's whole day, not the demo's. The runner refuses mismatched keys, an unsuitable limit, or less than one projected run left. It holds one run to £1 with the existing spend guard, reading the key's usage between stages; other use of the key during a run counts against that £1, so a busy key stops the demo sooner. The provider limit is still required because a stage can spend before the runner regains control: it bounds such a stage at the day's ceiling. Recheck these conditions after changing staging model routing or credentials.

Aftercare asks a day after a job is done, and only inside the customer's open WhatsApp window, so its stage reads the earlier demo jobs. A customer who came by the web form has no open window, so expect this stage to stay stuck: that is a finding the demo shows, not a fault of the run.

**Run it by hand:** After applying the staging configuration, run `railway run --environment staging --service staging-demo env STAGING_DEMO_LOOP=on pnpm staging:demo` from a checkout linked to the staging project. The runner refuses unless `STAGING_DEMO_LOOP` is `on`, so the command turns it on for that one run and leaves the cron service's switch as it is. Install Playwright Chromium locally if you expect to reach a hosted payment page, or use the deployed image. Do not run by hand while the scheduled job is running. Exit code 0 means complete, 1 means stopped at a stage or runner failure, 2 means refused, and 3 means stopped by the spend guard.

**Schedule:** Apply the staging configuration to add the `staging-demo` service. It builds [`deploy/staging-demo/Dockerfile`](../deploy/staging-demo/Dockerfile), which packages the runner, Chromium and the invented job photo. Railway starts it daily at 07:00 UTC. It exits after one run, with no automatic restart, and times out after 55 minutes. Keep it off until the staging budget, credentials and manual run have been verified. Then set `STAGING_DEMO_LOOP=on` on the cron service. Read the resulting stages, spend and `firstStuck` in the deployment logs.

**Switch it off:** Unset `STAGING_DEMO_LOOP` or set it to `off` and deploy that variable change. The next invocation exits successfully without making any calls. This does not interrupt an invocation already running. The invented staging records go with the reset below.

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
