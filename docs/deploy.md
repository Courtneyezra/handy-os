# Deploy

Production runs on Railway, in a project of its own with one environment named `production`. That project is separate from the old app's Railway project and from staging's; nothing is shared between them. Four services are built from this repository: `api`, `worker` and `web` from the one image (`deploy/Dockerfile`) with different commands, and `vroom`, the route planner (`deploy/vroom`). Railway's edge terminates TLS. `web` is the only public service: it serves the web app and passes the API's paths to `api` over Railway's private network. Neon is the database; an S3-compatible bucket holds the files, with the provider still to be chosen under [Accounts and variables](#accounts-and-variables). Account provisioning is manual; the running services call the configured providers. For the separate test-mode deployment, see [staging.md](staging.md).

Nothing in this repository creates, changes or deploys anything at Railway, Cloudflare or any provider. A person does each step below.

## How production is described here

| File                                                                                  | What it is                                                                                                                                                                              |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`deploy/railway/production/railway.ts`](../deploy/railway/production/railway.ts)     | The production project as Railway Infrastructure as Code: the four services, how each is built, started, checked and stopped, the public address, and every variable each one is given. |
| [`deploy/.env.example`](../deploy/.env.example)                                       | Every name the API and the worker require at boot, and no others. A missing or invalid name is printed when the process refuses to start. The value is not printed.                     |
| [`deploy/railway/production/.env.example`](../deploy/railway/production/.env.example) | The names production keeps as shared variables in Railway, with the rule for each. No value is ever written in either file.                                                             |

Railway does not read `railway.ts` during a deploy. A person applies it with the Railway CLI (5.42.1 or newer), from a checkout with `pnpm install` done, linked to the production project:

```bash
railway link                                                          # choose the production project and environment
railway config plan  --file deploy/railway/production/railway.ts     # read-only: prints what would change
railway config apply --file deploy/railway/production/railway.ts     # prints the plan again and asks first
```

- The file holds no secret. The three values it fixes are `HANDY_HOST=production`, `SITE_ADDRESS` and `CLERK_AUTHORIZED_PARTIES`; every other boot variable is a shared variable of the `production` environment, set in Railway and named in the file only by reference.
- The file is the whole of what the project should hold. A service or a variable that exists in Railway and is not in the file is shown for removal by the next plan. Add it to the file first; never confirm a plan that removes something you did not mean to remove.
- An optional variable this guide mentions (`STRIPE_PUBLISHABLE_KEY`, `ANTHROPIC_API_KEY`, `HANDY_POSTCODE_LOCATIONS`, `APIFY_TOKEN`, the telemetry settings and the rest) is created as a shared variable and named in `OPTIONAL_SHARED` in `railway.ts` in the same change, then applied.
- It refuses any environment not named `production`, so it cannot be applied to staging by mistake.
- It declares no source repository. Applying it creates four configured services and deploys nothing; each service first deploys when a person connects the repository to it, API first.
- **It was first planned against Railway on 14 Nov 2026** (CLI 5.74.0), which found the custom domain it then declared; with that removed the plan was four services to add, nothing to change or remove. Before that no production project existed. It is type-checked against Railway's SDK (pinned in `package.json`; Railway marks the SDK's Infrastructure as Code as beta) and `tools/railway-production.test.ts` checks what it declares against the boot contract. The first `railway config plan` is its first real check: read that plan line by line against `railway.ts` before applying it.

Railway's older per-service config files (`railway.json`) are deprecated: a new service cannot use one, and Railway stops reading existing ones on 1 December 2026 ([Railway's notice](https://docs.railway.com/infrastructure-as-code#migrating-from-config-as-code)). That is why production is not described that way, and why staging has moved to a file of its own, [`deploy/railway/staging/railway.ts`](../deploy/railway/staging/railway.ts) ([staging.md](staging.md#railway-config-plan-and-apply)). The two share only how a service is built, started and checked ([`deploy/railway/services.ts`](../deploy/railway/services.ts)); no variable, address, region or stop time of one is in the other.

Service commands, readiness paths, timeouts, replica placement and private service URLs are defined in [`railway.ts`](../deploy/railway/production/railway.ts). Only `web` has a public domain; the other services communicate over Railway’s private network.

The API listens on its `PORT`, and so does the worker: Railway probes a service's health on the port in its `PORT` variable, so each service is given its own. `WORKER_PORT` is only for a worker that shares one environment with an API, and is not set on Railway.

## The address

`SITE_ADDRESS` is `my.handyservices.app`. Quote links, the handyman app, the desk and every webhook live under it. **It is permanent:** it is in every quote link a customer has been sent, so changing it later breaks those links. `www.handyservices.app` stays with the old app and is not touched: the quote links the old app has already sent must keep working after cutover.

`railway.ts` does not declare the address: Railway refuses a custom domain in a config file (the first `railway config plan`, 14 Nov 2026). Add `my.handyservices.app` to the `web` service in Railway's dashboard, on port 8080, once `railway config apply` has created the service.

The domain's DNS is at Cloudflare. When the custom domain is added to the `web` service, Railway shows two records, and both are required:

| Record | Name                                | Value                                     | Cloudflare proxy          |
| ------ | ----------------------------------- | ----------------------------------------- | ------------------------- |
| CNAME  | `my`                                | the `….up.railway.app` name Railway shows | **DNS only** (grey cloud) |
| TXT    | the verification name Railway shows | the value Railway shows                   | not applicable            |

Without the TXT record Railway answers 404 on the address even once the CNAME resolves. Railway then issues and renews its own certificate for the address, usually within an hour.

Keep Cloudflare's proxy **off** for this record:

- With the proxy on, Railway requires the zone's SSL/TLS mode to be Full, and says Full (strict) will not work. That mode is one setting for the whole `handyservices.app` zone, which the old app's `www` record shares; changing it to suit this address could break the old app.
- With the proxy on, Railway may not be able to issue its certificate for the address at all.
- Every webhook from Twilio, Stripe, Resend and Clerk is signed over the exact request, and Railway already terminates TLS. Cloudflare's proxy would put its own bot checks, challenges and caching in front of those webhooks and of every quote link, and nothing here needs them.

Two more sets of records go on the same zone, and none of them replaces a record the old app uses. If a name one of them asks for already exists, stop and ask before changing it.

- **Clerk.** The production Clerk instance is created for `my.handyservices.app`. Clerk's dashboard lists the records it needs on its Domains page; add each exactly as shown, **DNS only**: Clerk's own check fails behind a proxy.
- **Resend.** Resend lists the records for a sending domain when the domain is added (its signing and return-path records), and an MX record if the domain is also to receive mail. Add them as shown, DNS only. An MX record takes over the mail of the name it is put on. `handyservices.app` receives its mail at Resend: its one MX record is Resend's receiving record, so mail to every address at the domain reaches Resend, and the desk keeps only mail for its own mailbox (see [The desk's mailbox](#the-desks-mailbox)), plus, in production, mail to a staff address such as `maintenance@` in the [email log](#the-email-log).

## The public website

`handyservices.app` is the public website (`apps/website`). The same `web` service serves it: the
image writes the pages at build time into `/srv/site`, and `web.mjs` answers `WEBSITE_ADDRESS` with
them and every other address with the app. The build is given these names, which the production and
staging files declare on every service because all four build one image. **Until they exist, every
build of the image stops**, the API's and the worker's included, so set them first.

| Variable                                       | Production                                                                                                                                                                                                                                           | Staging                                                             |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `WEBSITE_ADDRESS`                              | `handyservices.app`, fixed                                                                                                                                                                                                                           | kept: the second Railway domain of `web`                            |
| `SITE_ADDRESS`                                 | `my.handyservices.app`, fixed                                                                                                                                                                                                                        | kept, and now also given to the `web` service                       |
| `WEBSITE_BRAND_NAME`                           | `HANDY_BUSINESS_TRADING_NAME`                                                                                                                                                                                                                        | kept                                                                |
| `WEBSITE_STREET_ADDRESS`                       | `75 Holden St, Radford, NG7 3QH`, fixed: the Business Profile's address                                                                                                                                                                              | kept                                                                |
| `WEBSITE_PROFILE_URL`, `WEBSITE_INSTAGRAM_URL` | fixed links for the business data's `sameAs`; optional                                                                                                                                                                                               | not set                                                             |
| `WEBSITE_MAIN_NUMBER`                          | `TWILIO_FROM_NUMBER`                                                                                                                                                                                                                                 | kept                                                                |
| `WEBSITE_BUSINESS_ID`                          | `HANDY_BUSINESS_ID`                                                                                                                                                                                                                                  | kept                                                                |
| `WEBSITE_POSTHOG_KEY`                          | a new shared variable: the public project key from PostHog's project settings (the key bundled in the old site is rejected by PostHog on both its US and EU hosts, so do not copy it)                                                                | not set: staging counts no visits                                   |
| `WEBSITE_POSTHOG_HOST`                         | `https://us.i.posthog.com`, fixed in code: the host the old site was built with. A key made on PostHog's EU cloud needs this value, `VITE_POSTHOG_HOST` for the app, the website's default and the processor register changed in code before release | kept                                                                |
| `WEBSITE_INDEXABLE`                            | `true`, fixed: search engines may index the pages                                                                                                                                                                                                    | not set: pages are written noindex, robots.txt disallows everything |

Create `WEBSITE_POSTHOG_KEY` in Railway before the next `railway config apply`, or the plan names a
reference to nothing. The build stops, and nothing deploys, when the address, name, street address, number or
business id is missing.

The old shop and the old app's customer links stay on `www.handyservices.app` (`WEBSITE_LEGACY_ORIGIN`
if it is ever moved). Before the apex address points at `web`, add it to the service in Railway's
dashboard, with Cloudflare's proxy on as the approved plan says. Old links sent to the apex pass to
`www` with their path and query kept (`apps/website/src/routes.ts`).

## Accounts and variables

Create these before the first deploy. Every one is production's own: no key, bucket, database or business id is copied from staging, and none of staging's own variables (its allowlists, its database host, its demo user ids) is set here. Production has no allowlist and answers anyone. Use the direct Neon connection string for `DATABASE_URL`: the hostname must not contain `-pooler`. Migrations, `SET LOCAL ROLE`, and the business scope need that session. Keep `sslmode=require` in the URL; boot refuses any other mode. The app opens its own pool of ten connections and connects with `sslmode=verify-full`, which is how the database driver already reads `require`: the server's certificate and its host name are both checked, and a future driver upgrade that gives `require` a weaker meaning does not loosen that.

`HANDY_PRODUCTION_HOST_MARKER` is a fragment of that hostname, eight characters or more. A tool built for tests refuses to run when `HANDY_HOST` is `production`, when `NODE_ENV` is `production`, or when the database host contains that fragment.

| Account                    | What to create                                                                                                                                                                                                                                                                                                                                                                            | Variables                                                                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Neon                       | A Postgres project of its own, in an EU region, and its direct connection string. Railway services have no fixed outbound address, so leave the project's IP allow list off, or switch on static outbound IPs for `api` and `worker` and allow those.                                                                                                                                     | `DATABASE_URL`, `HANDY_PRODUCTION_HOST_MARKER`                                                                                                  |
| This deploy                | The one production business. `HANDY_BUSINESS_ID` is a new lowercase UUID (`uuidgen`), never staging's. The slug is lowercase words separated by hyphens. `HANDY_HOST` is fixed in `railway.ts`.                                                                                                                                                                                           | `HANDY_HOST` (`production`), `HANDY_BUSINESS_ID`, `HANDY_BUSINESS_SLUG`, `HANDY_BUSINESS_TRADING_NAME`                                          |
| DNS                        | The two records in [The address](#the-address). The hostname has no scheme, no path, and no space. It is fixed in `railway.ts`.                                                                                                                                                                                                                                                           | `SITE_ADDRESS` (`my.handyservices.app`)                                                                                                         |
| Clerk                      | A production instance on `my.handyservices.app`, its JWT public key, the publishable key, and a webhook endpoint. Put the PEM on one line with `\n` where the line breaks were. Authorized parties must include `https://` plus `SITE_ADDRESS`; it is fixed in `railway.ts`. Boot refuses a development key (`pk_test_`).                                                                 | `CLERK_JWT_KEY`, `CLERK_PUBLISHABLE_KEY`, `CLERK_AUTHORIZED_PARTIES`, `CLERK_WEBHOOK_SIGNING_SECRET`                                            |
| Stripe                     | A live secret or restricted key and a webhook signing secret. Boot refuses a test-mode key (`sk_test_`, `rk_test_`): it would start and take no real money.                                                                                                                                                                                                                               | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                                                                                    |
| Twilio, including WhatsApp | The account, its auth token, and production's number in E.164: the business's main number, ending 1762, which takes its calls, texts and WhatsApp and has an approved WhatsApp sender in the account that holds the approved templates. Staging has its own number, ending 9426. The account's number ending 0917 has no WhatsApp sender: set here, it would stop every WhatsApp message. | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`                                                                                 |
| Resend                     | An API key, the inbound webhook secret, and the mailbox address in its canonical form.                                                                                                                                                                                                                                                                                                    | `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `RESEND_FROM_EMAIL`                                                                                  |
| Deepgram                   | An API key for call and voice-note transcription. The balance watch uses a second key, `DEEPGRAM_BILLING_API_KEY` (optional), created with the least role that can read billing, and reads Deepgram's balance only when it is set.                                                                                                                                                        | `DEEPGRAM_API_KEY`                                                                                                                              |
| OpenRouter                 | An API key. The one model key: every model call goes through it.                                                                                                                                                                                                                                                                                                                          | `OPENROUTER_API_KEY`                                                                                                                            |
| Anthropic (optional)       | An API key for the gateway standby, and for the direct text route on a process that opts out of the gateway.                                                                                                                                                                                                                                                                              | `ANTHROPIC_API_KEY`                                                                                                                             |
| Gemini (optional)          | Worker credential for the direct [media description route](object-storage.md), used only on a process that opts out of the gateway.                                                                                                                                                                                                                                                       | `GEMINI_API_KEY`                                                                                                                                |
| Pushover (optional)        | An application at pushover.net and its API token, and each recipient's user key from their own Pushover account. For the office's [call alerts](#call-alerts) the push backup of the balance warnings (see the credit alarm above) and the push that a night make-safe visit nobody on call took is Ben's to staff.                                                                       | `PUSHOVER_APP_TOKEN` (worker); recipients in the setting `call.alert_pushover_keys`                                                             |
| Google Maps (optional)     | A Google Cloud project with billing on, Places API (New) enabled, and an API key limited to that API. For [address search](#address-search) on the quote page.                                                                                                                                                                                                                            | `GOOGLE_MAPS_API_KEY` (api)                                                                                                                     |
| Object storage             | A private S3-compatible bucket of production's own (Cloudflare R2 or a Railway bucket, in the EU) that accepts path-style requests (`https://endpoint/bucket/key`), and a key limited to it. The endpoint is `https` with a host. Boot refuses a bucket whose name begins `staging-`.                                                                                                     | `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY` |

Webhook URLs, with the business id in the path:

- Clerk: `https://SITE_ADDRESS/webhooks/clerk`
- Stripe: `https://SITE_ADDRESS/webhooks/payments/HANDY_BUSINESS_ID`
- Twilio inbound messages: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/messages`
- Twilio message status: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/message-status`
- Twilio voice: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/voice`
- Twilio voice status: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/voice-status`
- Twilio SIP domain, Voice Request URL (POST), for calls the office softphone dials itself: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/sip-outbound`
- Twilio recording status: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/recording-status`
- Resend email events (inbound and outbound status): `https://SITE_ADDRESS/webhooks/resend/HANDY_BUSINESS_ID/inbound-email`
- The public enquiry form posts to `https://SITE_ADDRESS/v1/forms/HANDY_BUSINESS_ID/enquiry`

For delivery states, aged-send reconciliation and operator handling, see
[communication recovery](comms-recovery.md#delivery-uncertainty-and-reconciliation).

Twilio sends a per-message status callback with opaque intent and channel query parameters; preserve
the full query string through the proxy, as it is signed. For Resend, subscribe the existing signed
email webhook to `email.sent`, `email.delivered`, `email.failed` and `email.bounced` as well as
`email.received`. Opaque `handy_turn_id` tags correlate lost acknowledgements. Missing callbacks keep
uncertainty visible; provider acceptance never proves customer receipt. Email `delivered` means
acceptance by the recipient's mail server. No live provider behavior or subscription is established
by the synthetic tests.

Migration `0044_delivery_unknown.sql` adds retained receipt history, the current pending-attempt
clock/index and the unknown status. Apply it before compatible API and worker code. For rollback,
retain these columns, events and recovery records. An older gate can misinterpret unknown as sent:
hold provider transport and worker sends until compatible delivery semantics are restored; never
coerce unknown to failed or replay it to make rollback appear complete.

The same `CLERK_PUBLISHABLE_KEY` is passed into the web build, as `VITE_CLERK_PUBLISHABLE_KEY` on every service that builds the image; `railway.ts` sets it. It is a public key. Secret keys stay in Railway's variables and are not written into the image. The `web` service is given no provider secret at all.

Analytics are optional. `railway.ts` gives the `web` service `VITE_POSTHOG_KEY` from the shared `WEBSITE_POSTHOG_KEY` (the one PostHog project the website uses) and `VITE_POSTHOG_HOST` with the website's host; do not set them by hand, because a variable that is not in the file is shown for removal by the next plan. They are build arguments, so redeploy after changing the shared key. Staging sets neither. With no key the app loads and sends nothing. It sends a page view named by its route with ids left out, never a quote token, name, address or message; recordings stay off unless the person agrees.

### Production's keys need a person's yes

The Railway command line on a computer that deploys is signed in to the account that owns production, so anything that runs a shell there could read every key above. A coding agent working in this repository asks a person first. `.claude/settings.json` runs [`.claude/hooks/railway-production-guard.mjs`](../.claude/hooks/railway-production-guard.mjs) before each shell command, file read and search, and the hook answers "ask", which holds the call until a person says yes, when the call would reach variables:

- Railway's `variables`, `run`, `shell`, `ssh`, `connect` and `up`; `config` plan, pull and apply; `environment config`; and `bucket credentials`.
- `railway api`, `mcp` and `agent`, which act for the whole account, whatever environment they name.
- The Railway connection's `list_variables`, `set_variables` and `add_reference_variable`, called through `infinitary-integrations-axi`.
- The sign-in file, `~/.railway/config.json`, a search from the home folder or above, and Railway's API.

It holds, too, a call that would create, change or remove a public domain, whatever environment it names, because staging's API and worker keep none ([staging.md](staging.md#find-the-web-address-and-check-readiness)):

- Railway's `domain` with anything but `list`, `ls`, `status` or `--help`. With no subcommand it generates a domain on a service that has none, and only prints the domain of a service that has one, which makes it look like a lookup.
- The Railway connection's `generate_domain`, which does the same, and its `update_domain`, `delete_domain`, `create_tcp_proxy` and `remove_tcp_proxy`.

`pnpm staging:ready` finds staging's web address by listing and checks both readiness routes; the hook lets it run.

It finds the call after `&&`, in a pipe or a `$( )`, in `bash -c` or `python3 -c` code, in a here-document a shell or interpreter reads, and in a script the command runs.

A staging call that reaches variables goes ahead when it names its environment, as `railway variables -e staging -s worker --kv` or `railway config plan --file deploy/railway/staging/railway.ts --environment staging` does. A call that names no environment uses the linked one, so it waits. `railway logs`, `deployment`, `status` and `link` never wait, so the [error sweep](error-sweep.md) reads as before. `railway ssh --service api --environment production`, which [the operator program](#the-operator-program) needs, waits for a yes each time.

Where the agent's tools ask before they run a project's hooks, a person turns this one on, and turns it on again after any change to the file. The connection's own rules are kept where the connection is set up, not here: set its variable actions to ask there too, since this hook covers only work in this repository.

The hook reads what a command says, and a program that hides its call gets past it: it stops an agent reading keys by accident, not a hostile one. The firm guarantee is a sealed variable. Railway never returns a sealed value, not to the command line, its API or its dashboard, and a sealed variable cannot be unsealed.

## What is ready, and what is not

Handyman notices use session text while WhatsApp is open. The proposed `handy_handyman_notice`
utility copy is defined by `HANDYMAN_NOTICE_COPY` in
[`packages/contracts/src/approved-templates.ts`](../packages/contracts/src/approved-templates.ts).
It has no default ContentSid and remains unsent outside that window until Meta approves
that exact copy. After approval, configure the business setting `comms.approved_templates` with
`{ "handy_handyman_notice": { "id": "<approved HX ContentSid>", "approved": true } }` and set
`app.public_origin` to the HTTPS app origin. No screen writes either setting: both are written with
the [operator program](#the-operator-program)'s `setting-set`. Merely entering a SID does not attest
approval, and the setter refuses a proposed purpose given without `"approved": true`.
A closed-window notice missing approval or origin, an unconfigured provider, a refusal, a pending
send or a delivery failure puts the notice on Ben's queue;
closed-window free text is never sent as SMS. No template submission is performed by the worker.

The ask for a handyman's new Gas Safe card goes the same way, with the same template: outside the window
it reads as a job notice whose first line says the card is running out.

Landlord notices (repair booked, booked and paid, visit day, repair finished, plan payments and
reminders, price reminder, tenant emergency, home check booked and its report) go on WhatsApp to a
landlord whose number is proven on WhatsApp: as their fixed words inside the 24-hour window, and
outside it as one utility template each (`LANDLORD_NOTICE_COPY` in
[`packages/contracts/src/landlord-notice-templates.ts`](../packages/contracts/src/landlord-notice-templates.ts)),
sent only once configured in `comms.approved_templates` with `"approved": true`. Until then, and for a
number not proven on WhatsApp, a notice goes as it did, and a WhatsApp send that fails falls back to
the same words by text. Submit the templates with `pnpm exec tsx tools/submit-landlord-templates.ts`
(it prints the requests; `--send` sends them to Twilio and needs `TWILIO_ACCOUNT_SID`,
`TWILIO_AUTH_TOKEN` and `APP_ORIGIN`).

Customer picks' alerts to handymen (a paid job up to claim) go by the same
route as his notices, as `system.handyman_notice`. Outside his window they use the proposed
`picks_job_alert_v1` utility copy (`PICKS_JOB_ALERT_TEMPLATE` in the same file) once it is approved and
configured as `{ "picks_job_alert_v1": { "id": "<approved HX ContentSid>", "approved": true } }`; until
then they use the approved `handy_handyman_notice`. With neither, an alert outside the window is
refused and nothing is put on Ben's queue: the job is on the Feed, and Ben's own picks alerts come at
their minutes.

A new tenant's welcome needs the `tenant_welcome_v1` utility template, which Meta approved on
4 Dec 2026. It is configured in `comms.approved_templates` as its entry in the
[soft-launch checklist's map](soft-launch-checklist.md#the-approved-templates-map) shows; without that
entry no welcome is sent or tried, and each waits for it
([the comms guide](../packages/comms/README.md#a-landlords-tenants)).

For a handyman's sign-in invitation, configure delivery and the app origin as described in the
[comms guide](../packages/comms/README.md#a-handymans-sign-in-invitation).
The link signs him in through Clerk, so the Clerk application must let a person
sign up with a phone number and a code (and may offer passkeys and email as well); it must not be
restricted to Clerk's own invitations, because Handy's link is the invitation. A Clerk user who
signs up without a link is still nobody to the API.

Every booking with a day sends the customer a dated confirmation, and a reminder goes at 6pm UK
the evening before each booked day: the handyman's first name, the day and what she was told of the
time: the part of the day she picked, the two hours she paid for, or "sometime during the day" when she
picked none (Priority, Let us pick). A booking waiting to be moved, to another day or another handyman, gets no
reminder. Both go on WhatsApp as free text inside her window. Once it has shut they use the proposed
`booking_confirmation_v1` and `booking_reminder_v1` utility templates, each sent only after Meta
approves that exact copy and it is configured in `comms.approved_templates` as
`{ "booking_confirmation_v1": { "id": "<approved HX ContentSid>", "approved": true }, "booking_reminder_v1": { "id": "<approved HX ContentSid>", "approved": true } }`.
Until then the same words go by SMS, from the business's SMS number. The worker puts the evening's
reminder run on the queue when it starts and each run queues the next, so a worker first started
after 6pm sends that evening's reminders at once. Bookings imported at the cutover get the reminder
and no confirmation.

A handyman's usual week sells only while it has been confirmed in the last
`availability.vouch_days` days (14), so each week the worker asks him whether it still stands
([the scheduling guide](../packages/scheduling/README.md#a-confirmed-week-lapses-srcstanding-availabilityts-srcweek-nudgets)).
Weeks confirmed longer ago than that are closed to customers from the moment this version runs; typed
days stay open. Outside his WhatsApp window the question needs the `week_confirm_v1` utility template
(`WEEK_CONFIRM_TEMPLATE`), with its one **Yes** button, which Meta approved on 3 Dec 2026. It is
configured in `comms.approved_templates` as its entry in the
[soft-launch checklist's map](soft-launch-checklist.md#the-approved-templates-map) shows. Without that
entry the question reaches only a handyman whose window is open, and the others are not asked, so they
sell only the days typed into their diary until they or Ben press **Confirm these days** on the
working-days panel.

When a handyman taps that they are running late, the worker tells each of that day's customers their
new arrival time; the tenants of a home visit that day are told by SMS. Once a customer's window has shut it uses the proposed `visit_running_late_v1`
utility template, configured the same way
(`{ "visit_running_late_v1": { "id": "<approved HX ContentSid>", "approved": true } }`); until Meta
approves it the same words go by SMS.

A paid customer with no day, whose WhatsApp window has shut and who has no email, can be sent the
pick-a-day link from their chat on Ben's desk with the `pick_day_ask_v1` utility template
(`PICK_DAY_TEMPLATE`), with a **Pick your day** button to the quote link, which Meta approved on
5 Dec 2026. It is configured in `comms.approved_templates` as its entry in the
[soft-launch checklist's map](soft-launch-checklist.md#the-approved-templates-map) shows; without that
entry the desk says why nothing can be sent and offers no message.

When extra or changed work waits for the customer's answer, they are asked on WhatsApp: inside their
window as free text naming the change, the new total and the quote link. Once it has shut the ask uses
the `extra_work_ask_v1` utility template, with a **See the change** button to the same link, which Meta
approved on 4 Dec 2026. It is configured in `comms.approved_templates` as its entry in the
[soft-launch checklist's map](soft-launch-checklist.md#the-approved-templates-map) shows; without that
entry the longer words go by SMS.

A tenant's repair price goes to the landlord. Outside the landlord's window it uses the
`landlord_repair_price_v1` utility template (`LANDLORD_PRICE_TEMPLATE`): the tenant's home, the job and
the days the tenant is in, with a **See the price** button to the landlord's link. Meta approved it on
5 Dec 2026. It is configured in `comms.approved_templates` as its entry in the
[soft-launch checklist's map](soft-launch-checklist.md#the-approved-templates-map) shows; without that
entry the landlord gets `quote_ready_picks_v3`, naming the home as the job.

A customer who does not answer Ben's call, or whose call now could not be connected, is told outside
their window by the `ben_missed_you_v3` utility template (`BEN_MISSED_YOU_TEMPLATE`), which asks them
to reply or send photos and names no time for a call. Meta approved it on 5 Dec 2026. It is
configured in `comms.approved_templates` as its entry in the
[soft-launch checklist's map](soft-launch-checklist.md#the-approved-templates-map) shows; without that
entry nothing goes outside the window and Ben gets a held item.

Call-first delivery and bridge policy are owned by the [comms guide](../packages/comms/README.md#the-call-first-flow-wp2);
callback deadlines are owned by the [scheduling guide](../packages/scheduling/README.md).
Configure the pool (`call.pool_numbers`) and Ben's handset (`call.ben_e164`), or the office
softphone's SIP address (`call.office_sip`) when the office answers on one, with the
[operator program](#the-operator-program)'s `setting-set`; the settings themselves are described in
[`call-settings.ts`](../packages/comms/src/call-settings.ts). Until they are set, Ben's leg of a
bridged call is skipped and Ben's calls and all handyman SMS are refused.
The day-3 quote reminder, `quote_reminder_day3_v1`, is a marketing template approved by Meta on 1 Dec
2026 and is configured the same way, as its entry in the soft-launch checklist's map shows.
For missed-call utility copy (including `handyman_missed_call_v1`, sent to a customer whose call did
not reach the handyman on her job once her WhatsApp window has shut; until it is approved she gets
no message outside the window), the customer's notice naming the handyman who has taken her job
(`handyman_assigned_v1`), and the one update to a customer still waiting for a handyman's price
(`quote_wait_update_v1`, needed only once their WhatsApp window has shut; until it is approved that
update is not sent outside the window), configure each proposed purpose in `comms.approved_templates` the same way,
using the approval object documented
in [`PROPOSED_TEMPLATES`](../packages/contracts/src/approved-templates.ts), rather than a bare SID.
Emergency behavior and customer wording are owned by the
[product guide](desk-rulebook.md#notification-and-message-tone).
The approved template copy, default ContentSids and variables are defined in
[`APPROVED_TEMPLATES`](../packages/contracts/src/approved-templates.ts).
The business setting `comms.approved_templates` can override each post-call purpose with its
approved ContentSid, for example
`{ "post_call_followup_v1": "<approved HX ContentSid>", "1_contact_generic": "<approved HX ContentSid>", "video_request": "<approved HX ContentSid>" }`.
The setting is one map and `setting-set` replaces every purpose the code sends, so give each one it
should hold each time. A stored purpose the code no longer sends, such as a template renamed for new
words, is kept as stored: leave it out or give it unchanged, since a change to it is refused. The
preview prints the map held beside the map it becomes.

Customer contact and accepted-offer review behavior are described in the product guide's
[S9](../packages/comms/README.md#handyman-messages-and-calls) and
[assignment guidance](desk-rulebook.md#assign-by-hand).

Migrations run once per API deploy, in the API's pre-deploy command, through the existing migration runner, and then grant the login the `handy_app` role. Bootstrap runs after them in the same command: it creates the business row when it is absent and leaves it when it is already there. A failure of either stops that deploy and leaves the previous API running. Only the API has a pre-deploy command; the worker and the web service never migrate. A new worker waits until the migrations it carries are applied ([A release](#a-release)). Bootstrap creates no person: the first owner and operator are created with the [operator program](#the-operator-program)'s `staff-add`, and until then nobody can sign in.

Stripe's keys are required at boot. The API and worker use the live card adapter for deposits, balances and refunds. For manual contractor payments, see [the money guide](../packages/money/README.md#not-built). See the Stripe card payments section below.

`DEEPGRAM_API_KEY` is required at boot. A signed completed-recording callback queues the audio copy by its RecordingSid. The worker fetches the WAV audio as it was recorded (no `RequestedChannels`: a joined call's two legs stay on their own channels, and a voicemail, which `<Record>` makes with one channel, is not refused as it is when two are asked for) with the account credentials from the fixed [Twilio Recordings API](https://www.twilio.com/docs/voice/api/recording), puts it in the configured document store, and verifies its SHA-256 by reading it back before marking the document stored. The worker then runs Deepgram transcription onto the job after bridge completion; an early recording callback keeps the queued work retryable until that completion arrives. Copy and transcription errors retry on the durable queue (eight attempts); a final failure, or a worker dying on the last attempt, raises a call-to-reconcile desk exception atomically with marking the work dead. If escalation fails, the lease remains retryable while other claimed jobs continue. Bridge completion can raise an untranscribed-call exception while the recording work is pending; a successful transcript resolves it. Duplicate RecordingSid callbacks queue only one copy. Twilio's original recording is retained; no deletion is enabled.

`OPENROUTER_API_KEY` is required at boot, including on a direct-route deploy. Leave
`HANDY_MODELS_DIRECT` unset for normal running. For rollback, set it to `1` and supply
`ANTHROPIC_API_KEY` for text and `GEMINI_API_KEY` for media. The boot check requires the Anthropic
key on that route. Media needs one more thing there: `HANDY_MEDIA_DIRECT_CONFIRMED=1` on the worker.
A gateway call tells the provider on every request not to collect or retain a customer's photo;
Google's own API has no such field, so the terms are those of the account the Gemini key belongs to.
Set the confirmation only once that account is on the paid tier (prompts and media are not used for
training) and the business has accepted how long Google keeps a request. Without it the direct route
sends nothing to Google, each photo or video goes to Ben's review, and the worker reports
`direct_media_terms_not_confirmed`. See the [agents guide](../packages/agents/README.md#model-routes-and-settings)
for routing, optional standby, per-role model settings and their boot-time compatibility checks.

Every five minutes the worker reads what is left on the OpenRouter account. Below $10, and again below
$3, it sends a WhatsApp to `desk.waiting_notice.owner_e164` and `call.ben_e164`, then both again each
morning until the account is topped up. It never goes as a text message. Outside a person's window it
needs the `credit_alarm_v2` template (`CREDIT_ALARM_TEMPLATE`), which Meta approved as utility on
7 Dec 2026. It is configured in `comms.approved_templates` as its entry in the
[soft-launch checklist's map](soft-launch-checklist.md#the-approved-templates-map) shows. Without that
entry, only someone who has written on WhatsApp in the last day is told. The alarm template must stay
one Meta files as utility: Meta refused to deliver the marketing-filed `credit_alarm_v1`. No setting
switches it off. If neither can be told, or the balance cannot be read, the worker logs an error about
`credit alarm`. A spend limit on the key itself is not watched.

On the same five-minute clock the worker reads the prepaid Twilio balance (`Balance.json`, on the
account credentials) and the Deepgram balance (`/v1/projects/{id}/balances`, with the `DEEPGRAM_BILLING_API_KEY` key, which must be allowed to read billing and is used for nothing else; with it unset Deepgram is not watched). Twilio warns below 20 and below 5 in the currency it reports, Deepgram below $10 and
$3, by WhatsApp to the same two people and with the same morning repeat, on the
`service_balance_alarm_v1` template (`SERVICE_BALANCE_ALARM_TEMPLATE`), which Meta approved as utility on
8 Dec 2026. It is configured in `comms.approved_templates` as its entry in the
[soft-launch checklist's map](soft-launch-checklist.md#the-approved-templates-map) shows; without that
entry only someone who has written on WhatsApp in the last day is told. Twilio carries every WhatsApp, so when its
balance is 0 or below, its balance read is refused as a suspended account (codes 20005, 10001, or any 401 or 403; a 429 or 5xx is only an error), or no
WhatsApp could be sent at all, a push goes to `call.alert_pushover_keys` through the call alert's push
door (`sendBalanceAlert`), once per service, level and day; the `service.balance_alert_sent` event
records it, so a deploy does not repeat it. A send counts as refused when the gate recorded a failed
send (`turn.send_failed`, whose code comes from the send itself or from Twilio's later message-status
callback) with 20005, 10001 or 30002 in the last 5 minutes, or three WhatsApps Twilio failed with no code at all (a send the gate withheld, or to a number not on WhatsApp, does not count), or three texts that failed with no code and no reason (each three within 5 minutes of one another, looked for over the last 10 minutes because the watch runs every 5), and no WhatsApp or text has gone through
since, so a suspended Twilio whose balance still reads fine is caught, and a topped-up one is not
warned about. The OpenRouter alarm uses the same backup when no WhatsApp reaches
anyone. A service that cannot be read logs an error about `credit alarm` naming it and does not stop
the others; an empty Deepgram balance list counts as unreadable, not as out, until a live read of an
exhausted account shows what Deepgram answers.

### The desk's mailbox

`RESEND_FROM_EMAIL` is the desk's mailbox: the desk sends from it, and customers write to it. Production's is `hello@handyservices.app`. It must be on a domain verified in Resend for sending and receiving, with Resend's receiving MX record as that name's lowest-priority MX; mail to a domain whose MX points elsewhere never reaches the desk.

Each conversation can be given its own form of the mailbox, `hello+k3f8q2rm@handyservices.app`: the desk gives it when a customer asks how to email us, and asks a texting customer to email their video there, since a text reaches the business number with no photo or video on it. Mail sent to it from an address nobody holds joins that customer's conversation. Receiving is catch-all on the domain, so these addresses need no setup.

Production and staging share one Resend account, and Resend sends every email the account receives to every webhook subscribed to `email.received`. Give each environment its own mailbox on the receiving domain (`hello@` for production, `staging@` for staging): each answers 200 to mail for the other's mailbox and keeps nothing of it, and staging checks the recipient before its sender allowlist.

### The email log

Production also keeps mail sent to the staff addresses in the `comms.email_log_addresses` setting (`maintenance@handyservices.app` until it is set), read only on the desk's Email page (`email.read`: owner, admin, operator). The webhook keeps it once by Resend's email id, copies its attachments to the file store as `email_attachment` documents, and answers 502 so Resend retries when the email or a file cannot be read; mail also sent to the desk's mailbox goes to the desk first. Nothing is forwarded, and staging keeps nothing. On its first start the production worker imports the mail Resend already stores for those addresses (at most 500, newest first) and then records `comms.email_log_imported_at`; a run in which any email could not be read is not recorded and starts over on the next start.

`RESEND_FROM_EMAIL` is checked at boot. Sending still needs a sender-identity row for the business on `email`, and the same for `whatsapp`, `sms`, and `call`. Bootstrap registers those four addresses through the channel service on first deploy. It refuses a later address change until the old sender is retired through that service, preserving the address history. Retire it with the [operator program](#changing-a-sender)'s `sender-retire`; because bootstrap runs before every API deploy, a changed address fails that deploy until that is done.

Fresh enquiries project their confirmed postcode into a service property before pricing queues an offer. The API places the postcode Ben types for a quote he starts from the desk in the same way. Set the optional `HANDY_POSTCODE_LOCATIONS`, which the worker and the API both read, to a JSON object keyed by full postcode, with numeric `latitude` and `longitude` values from an operator-maintained local postcode directory. This is postcode placement for matching, not an address lookup: no customer address goes to an external geocoder. Scoping and pricing can proceed on supported job evidence even without placement. A full postcode in the directory is placed at its own point. Any other is placed at the centre of its postcode district, from the district points the system already holds (`POSTCODE_DISTRICT_POINTS`: the Nottingham districts and the Derbyshire ones near them), whether or not the directory is set, so the job is still offered automatically. The property records that its point is the district's (`properties.location_source` is `district`), and the handyman's offer then reads "about N miles away, from the district"; a listed postcode replaces the approximation and is never replaced by one. Only a postcode whose district has no point is left unplaced. A job no approved and insured handyman covers by trade, accreditation and area raises no card: its price waits as a draft, the customer is told once, and the unsent-quote sweep sends it when somebody fits. A job with no point is never guessed into an area. A directory miss is a placement data gap, not a scoping `no_source` hold. Invalid entries refuse worker startup.

The worker shows a customer the WhatsApp typing indicator (a Twilio beta) while the desk writes its reply. Set the worker's optional `HANDY_TYPING_INDICATOR` to `off` to stop every call without a code change; unset, it is on.

The property and full-address rules are owned by the desk's [fresh-enquiry projection](../packages/desk/README.md#fresh-enquiry-projection).

A routing table is optional. Leave `HANDY_OSRM_URL` unset unless it is localhost, a private address, or a host named in `HANDY_OSRM_ALLOWED_HOSTS`. It is asked only while `allocation.strategy` names a packer strategy. A drive is read from the drive cache first whatever the strategy; under `as_built` one the cache does not hold is the estimate, whatever the URL names. The table's answers are never written to the cache, so switching back to `as_built` keeps the drives cached before and adds none. Its image and map are in [`deploy/osrm`](../deploy/osrm/README.md), which declares no Railway service yet.

## Durable workflows, telemetry and the prompt cache

The worker hosts DBOS Transact as a library (`apps/worker/src/dbos/`): its system tables live in the
`dbos` schema of the same database, created at the worker's first launch, outside the event rule and
the guards like `queue.jobs`. Follow [the worker guide's versioning policy](../apps/worker/README.md#durable-workflows-dbos-transact)
when deploying workflow changes.

Both processes start under `node --import ./dist/telemetry.js`, the OpenTelemetry preload.
Configure destinations and credentials using [the telemetry guide](../packages/telemetry/README.md#destinations),
which also owns the exported-data and URL-redaction contract.

Prompt-cache pre-warm is an explicitly authorized production deploy call outside `beginGuard`;
for its opt-in configuration and test/CI exclusion, see
[the worker guide](../apps/worker/README.md#the-prompt-cache).

Automated tests use embedded databases. Follow the [data-protection rules](../AGENTS.md#data-protection) and the separate [staging procedure](staging.md) for non-production data.

## Deploy

### The first deploy, in order

Who does each step is in brackets. Nothing customer-facing points at production until step 10.

1. **Railway project** (captain). Create a new project, not in the old app's project and not in staging's. Rename its environment to `production`. The region is set by `railway.ts`.
2. **Accounts** (captain). Create everything in [Accounts and variables](#accounts-and-variables): the Neon project, the bucket (its CORS rules allowing `https://my.handyservices.app` to PUT and GET, no public reads), the live keys, and each webhook endpoint. Every endpoint's address is known already, because the address and the business id are. For Clerk, create the production instance on `my.handyservices.app`, add its DNS records at Cloudflare (DNS only), and allow sign-up by phone number and code.
3. **Shared variables** (captain, or a worker given the values). In the project's `production` environment, create every name in [`deploy/railway/production/.env.example`](../deploy/railway/production/.env.example) as a shared variable.
4. **Plan and apply** (worker, with the captain's go-ahead). `railway link` to the production project, then `railway config plan --file deploy/railway/production/railway.ts`. Read the plan against `railway.ts`: four services created, nothing removed. Then `railway config apply`. It connects all four services to `main` with their checks required, so a deploy can start as soon as the apply finishes: complete step 3 before it.
5. **DNS at Cloudflare** (captain). Open the `web` service's custom domain in Railway and add the CNAME and TXT records it shows, DNS only, as in [The address](#the-address). Wait until Railway shows the domain verified and its certificate issued.
6. **First deploy, API first** (worker, with the captain's go-ahead to deploy). Watch `api` on its first deploy: its pre-deploy command runs the migrations and the bootstrap, then it starts. When it shows healthy, check that `worker`, `web` and `vroom` come healthy too. A service that refuses to start prints the name of each missing or invalid variable, never its value.
7. **Check** (worker). `https://my.handyservices.app/ready` and `https://my.handyservices.app/worker/ready` both answer `{"status":"ready"}` over a valid certificate.
8. **The outside uptime check** (captain). See [Readiness and the uptime check](#readiness-and-the-uptime-check).
9. **Staff and settings** (worker, then the founder and Ben). [First staff](#first-staff) and [Settings with no screen](#settings-with-no-screen), then the founder's settings on screen and the handymen on the desk.
10. **Check production's number** (captain approves; a worker makes any change in Twilio). Production's number, ending 1762, is its WhatsApp sender. Its voice, voice-status and message webhooks, and its WhatsApp sender's callbacks, must point at production's addresses in [Accounts and variables](#accounts-and-variables). Staging's number, ending 9426, stays staging's and is not moved. Then run the smoke test before any enquiry source is pointed at the number.

### A release

A release is a merge to `main` whose checks pass. `railway.ts` declares each service's GitHub source with `checkSuites`, so Railway builds and deploys all four services from a commit only after every check on it has passed. A merge whose checks fail deploys nothing, and a commit whose checks are still running waits. The four services start together, with no fixed order: the captain chose this over the order the first deploy uses.

Because the order is not fixed, a migration must be safe while the previous version still serves. A worker or a web app can start before the API's pre-deploy command has finished. The pending migrations run in one transaction that holds every table it locks until it commits, so a migration takes `events` before `event_outbox`, the order the event path and the desk queue's claim take them; `handy_apply_guards()` keeps that order.

**The migration step retries a lost lock race.** `handy_apply_guards()` locks every table in turn
while the previous version's requests still run, so the database can end the step as a deadlock
(`40P01`), a lock wait that timed out (`55P03`) or a serialization failure (`40001`). The lost
attempt applied nothing, so the step logs
`migration lost a lock race (database error <code>: <message>); retry <n> of 3 in 5 s` and runs the
whole pending set again, up to three times, 5 seconds apart: 15 seconds of the pre-deploy command's
300 in all. Any other failure, or a fourth lost race, fails the deploy at once. A failed step prints
what the database said, `database error <code>: <message>`, above the query layer's
`Failed query: <statement>` line, never the query's values; for a data exception (`22xxx`), whose
message can quote a stored value, only the code
([`apps/api/src/migrate.ts`](../apps/api/src/migrate.ts)).

The agreed-pay backfill is not a queue job and not a migration. The new worker runs it from its start and again 15 minutes later, after the older worker has gone, so an assignment the older build wrote during the overlap still gets its row, and a lead whose job that build changed after his row (a checkout paid, extra work accepted, options added after booking) gets a new row for the newest acceptance no row answers yet (a live acceptance first writes the older build's earlier ones, each with its own change, so it never counts them again; an acceptance found behind a newer row is not appended after it: its change is recorded on its own, when its version proves it); a desk approval is not one. A handyman's notice of changed work is sent with the pay change recorded for its own acceptance: a change, or a `no_change` result; a row on the same version stands for neither. Until the catch-up records it the notice is tried again for 30 minutes; after that it is held for Ben as an unsent message and the queue keeps trying it. When the queue gives up on it and its final failure was a wait on pay (or a worker's lost lease), its own acceptance is identifiable (its result still unrecorded, or already recorded since), and the send gate has no answer for its message key yet (a send it already made, refused or left pending is never queued again), the same notice is queued again an hour later, and again, whether or not Ben's held message was raised yet and whether its amount was recorded before or after the queue gave up. It goes out once under its own message key with its figure, and the held message closes when it is sent. A notice Ben closed, one that failed for any other reason (a provider's refusal), one already sent, one whose acceptance no record matches, and one for a change that was not accepted are not resumed. A lead who had no row when an older build accepted a change keeps each such change that the records prove (measured against the acceptance before it, from the lead's own tenure; the job's first acceptance has no predecessor), whether the catch-up or a live acceptance writes his first row: his current pay is never altered and no earlier row is inserted. An option notice queued before the purchase identity existed cannot be matched to its acceptance: it is held for Ben at once and not retried. The worker does not wait for the catch-up before it starts. A pass that fails is tried again every minute, up to 20 attempts; a pass still failing after that is left to the other pass and to sign-off. It is idempotent, and sign-off brings the row of its own job up to date the same way.

**A new worker waits for its migrations.** Before it starts anything that reads the database (the
queue, the desk, the durable workflows and every clock), the worker compares the migrations its
build carries with those the database has applied
([`apps/worker/src/migrated.ts`](../apps/worker/src/migrated.ts)). While one is missing, it answers
not ready and asks again every second, after logging
`waiting for migration <tag> before starting the worker` once. Railway keeps the previous worker
running meanwhile. Without this, a worker that started first queried the columns the release adds
and failed until the migration landed.

- The new worker starts within a second of the API's pre-deploy command applying the migration,
  usually under a minute after the worker itself started.
- If the pre-deploy command fails, the migration never lands: the new worker never answers ready,
  Railway abandons it after 300 seconds, and the previous worker keeps running beside the previous
  API.
- If the API's build is so slow that its pre-deploy command has not finished within those 300
  seconds, the previous worker keeps running beside the new API. Redeploy the worker then.
- A database a newer release has migrated has nothing missing for an older build, so a rolled-back
  worker starts at once.

**The worker ships before the API or with it, never after.** A worker that meets a queue job of a
kind it does not know marks it dead at its first claim and runs no dead handler, so nobody is told.
The worker must therefore know every kind the API can write. A release starts both together, which
meets this. When deploying a new version by hand, deploy the worker first and wait for it to answer
ready before deploying the API. Only the API's pre-deploy command migrates, so if the release
carries a migration, deploy both together instead: a new worker deployed alone waits for it and
never answers ready. The first deploy is API first because no worker is running yet. Redeploying the
version already running, as [changing a sender](#changing-a-sender) does, adds no kind.

Releasing together still leaves a few minutes in which the older worker is claiming and the newer
API or worker has queued work. The newer worker sweeps every minute for what that loses
([`apps/worker/src/lost-retries.ts`](../apps/worker/src/lost-retries.ts)):

- An `inbound.message.retry`, `case.draft_retry`, `booking.paid_day_ask` or
  `booking.paid_day_fallback` job dead as `is not in the queue vocabulary` has its dead handler run
  once, which puts the card on Ben's desk (for the two paid-day kinds, only while the job is still
  paid with no day). The job stays dead, with `; its dead handler has since run` added to its error.
- A kept message still pending more than 8 minutes after it arrived, with no try left queued, is
  carded the same way. One with a try queued is left to the queue.

The sweep covers those four kinds only. A job of any other new kind that an older worker discards
stays on the dead-letter list with no card. A change that adds a kind a customer waits on must give
it a dead handler and add it to `RECOVERABLE_DISCARDS`
([`apps/worker/src/queue.ts`](../apps/worker/src/queue.ts)), or have its worker deployed before the
API can write one.

`vroom` is released with the others, so every release rebuilds the route planner, whether or not `deploy/vroom` changed. Staging's file connects only `api`, `worker` and `web` ([staging.md](staging.md#railway-config-plan-and-apply)).

The setting reaches Railway only when it is applied. After a change to a `railway.ts` file, run `railway config plan` and then `railway config apply` for that file. Until then, the same setting can be switched on by hand: in each connected service, tick **Wait for CI**. Applying production's file sets it on all four services; applying staging's sets it on `api`, `worker` and `web`.

### Readiness and the uptime check

Readiness is `GET /ready` on the API and on the worker. It answers 200 with `{"status":"ready"}` when the database accepts a query and, for the worker, the queue loop has started, which it does only once the database has the migrations its build carries; otherwise 503. `GET /health` answers 200 without asking the database. The `web` service shows both to the outside, and nothing else of the worker:

- `https://my.handyservices.app/ready`: the API's readiness.
- `https://my.handyservices.app/worker/ready`: the worker's.

Railway's health check only gates a deploy: a new deployment that does not answer ready within 300 seconds is abandoned and the previous one keeps running. **Railway does not ask again once a deployment is live.** Its restart policy restarts a process that exits; a process that is still running but cannot reach the database, or a worker whose loop has stopped, is restarted by nothing.

So set up a check outside Railway, with any uptime service: request both addresses every minute, treat anything but a 200 as down, and alert the captain and Ben by text. Prove it once before real traffic: stop the worker in Railway for a minute and see the alert arrive.

Railway keeps each service's logs; every failure the processes catch is one JSON line on stderr. The [error sweep](error-sweep.md) reads those logs and files a fix task for each new error. The telemetry preload reports the service version from `RAILWAY_GIT_COMMIT_SHA`, which Railway sets on a service deployed from the repository.

## The operator program

`dist/operator.js` is in the image for the things a deployed business needs that no screen does.
Nothing starts it. Run one command at a time, in a shell on the running `api` service, after the
first deploy:

```bash
railway ssh --service api --environment production      # opens a shell in the API's container
node /app/dist/operator.js <command> --business "$HANDY_BUSINESS_ID" [options]
```

- Every command names the business with `--business`. It must be the service's own
  `HANDY_BUSINESS_ID`, or the command is refused. The shell is in the API's container, so it has the
  API's variables and `$HANDY_BUSINESS_ID` is that value. A program that refuses to start naming
  every variable was run somewhere without them. With no arguments the program prints its usage and
  exits.
- A command that writes prints what it would change and changes nothing. Run the same command again
  with `--confirm` to make the change. The preview runs the real services in a transaction that is
  rolled back, so a value the setter would refuse is refused in the preview too. The exception is
  `lines-refile`, whose preview calls the quote model and writes only its decisions file.
- Each change goes through the service that owns it, with its event, and each setting through its
  owner's checked setter and the one settings writer, so it is in the setting's history. No command
  writes SQL. The program is not signed in as anyone, so the history shows `system:operator-tool`,
  never a person. The [money commands](#money-fixes) are the exception: each carries out a named
  staff member's decision (`--by`) and is recorded under them.
- Exit codes: 0 done or previewed, 1 a failure, 2 a refusal (nothing changed), 3 the preflight found
  unresolved turns.

| Command                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staff-add`             | `--name`, `--role owner` or `operator`, `--clerk-user user_...`. Creates the party, gives it the role and links the Clerk user. Prints the party id when confirmed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `handyman-add`          | `--name`, `--mobile`, `--base <postcode>`, `--skills a,b`, `--radius <miles>`, optional `--email`. Adds a handyman as Ben's desk does and prints his invitation link; nothing is sent to him, and he is offered no work until he sets his working days. For a test handyman, or one Ben cannot add from the desk.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `feed-backfill`         | No options. Queues every job that has a quote and no post for the handymen's Feed, under one key per job, so running it again queues nothing twice. The worker posts them: finished jobs with their real time. A job whose customer was erased is left out. It includes quotes moved from the old app, whose posting alerts handymen and can write to the customer ([cutover.md](cutover.md)).                                                                                                                                                                                                                                                                                                                                                |
| `feed-list`             | Read-only, no `--confirm`. Prints the Feed's live posts as JSON: id, kind, title, source reference, parts and comment count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `feed-seed`             | `--file <file>`. Adds comments and reactions to posts from a JSON file, under the invented tradesmen it names. Each is made once as a person with no role, no login and no time on any post, so he can be offered nothing and distorts no estimate. A comment already on its post word for word is not added again. The founder chose invented names over Handy's own on 21 Nov 2026.                                                                                                                                                                                                                                                                                                                                                         |
| `feed-tidy`             | No options. Puts right the Feed's job posts made before the current rules: takes down one whose job has no line to time, retitles one whose title says nothing, and adds Handy's estimate to each part.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `feed-import`           | `--manifest <file>`. Brings past jobs into the handymen's Feed from a prepared JSON list (reference, title, parts, postcode district, date, media links), fetching each media file into the file store. Each reference is imported once; an item none of whose media can be fetched is left out and named. Run it from a checkout with production's variables, since the manifest is a local file. The manifest is prepared outside this repository after a classification pass and is never committed.                                                                                                                                                                                                                                       |
| `lines-refile`          | `--decisions <file>`, optional `--limit <n>`. The preview reads each moved-over quote line still unfiled with the quote model, files it to one category and every sub-category its words name (across trades), saves its decisions to the file and changes nothing. `--confirm` applies exactly that file with no model call. Sets no price, time or material; one `quote.line_refiled` event per line, and a line is filed once. Lists the gas lines and leaves them as they are; a line the model could not read is left for the next preview, and the run exits 1.                                                                                                                                                                         |
| `visit-move`            | `--job <id>`, `--handyman <party id>`, `--day <YYYY-MM-DD>`, optional `--slot am`, `pm` or `full_day`, optional `--tell-customer`. Moves a paid visit to that day and gives it to the handyman as already accepted, for a reschedule agreed outside the app: the diary is not asked whether it fits, so today and beside a full-day job are allowed. A visit of several days can change handyman but not move. The handyman who held it is released with no penalty. The customer is told nothing now unless `--tell-customer`; the day-before reminder still goes for a later day.                                                                                                                                                           |
| `offline-job`           | `--handyman`, `--customer`, `--address "street, town, postcode"`, `--work`, `--day`, `--slot`, `--minutes`, optional `--phone`. Books a job agreed outside the app for the handyman, with no quote, price or invoice. Nothing is sent to the customer: the phone is kept as an access note on the address, not as a way to message them.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `balance-present`       | `--job`, `--by <party id>`. Presents the balance of a job whose handyman and customer never confirmed it finished, on the named staff member's word that the work is done: the job moves to done, Stripe is asked for the balance and the invoice goes to the customer. See [Money fixes](#money-fixes).                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `invoice-line-remove`   | `--job`, `--line <n>`, `--amount <pounds>`, `--by`; with `--confirm`, also `--total-before <pounds>` as the preview printed it. Takes line n off the job's invoice before its balance is presented; `--amount` must be what that line charges.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `invoice-line-add`      | `--job`, `--category`, `--kind labour` or `materials`, `--amount <pounds>`, `--by`; with `--confirm`, also `--total-before <pounds>` as the preview printed it. Adds a line of work the customer agreed to (a second visit, say) to the job's invoice before its balance is presented.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `job-refund`            | `--job`, `--amount <pounds>`, `--reason`, `--by`, `--ran-by <party id>`; with `--confirm`, also `--refunded-before <pounds>` as the preview printed it. Refunds money the job received through Stripe, and posts only what Stripe confirms.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `job-cancel`            | `--job`, `--by`, `--ran-by <party id>`. The desk's cancel: the job off, its day and handyman released and told, the customer told, and what they paid refunded through Stripe.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `invoice-void`          | `--invoice <invoice id>`, `--by`. Voids an unpaid balance carried over from the old app, withdrawing its pay link at Stripe first, and reverses its opening entry.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `review-ask-report`     | Read-only, no `--confirm`. Prints as JSON the saved `aftercare.review_url` (and, once `aftercare.google_place_id` is set, whether it is recognized as that place's write-a-review address), the `ask_for_review` autonomy level, and the check-ins and review asks inside one fixed 60-day interval ending at `--until` (a UTC day; now when omitted), with the interval's dates. `--google-new-reviews` is the number of reviews the profile dated inside that same interval, read by hand; the report sets it beside the asks as two counts over the same days, never as attribution. `--google-total` is the profile's lifetime total, printed apart. It never moves the level; that stays Ben's and the founder's on the autonomy ladder. |
| `setting-set`           | `--key`, `--value`. Writes one of the settings below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `vat-registration`      | `--number <VAT number>` or `--not-registered`. Records the business's VAT registration; this is what starts VAT being charged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `legal-entity`          | `--name "<registered name>"` or `--clear`. Records the business's legal entity: the registered name its invoices, statements and privacy notice give behind the trading name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `sender-retire`         | `--channels` with any of `whatsapp,sms,call,email`. Retires the business's sender on each. See [Changing a sender](#changing-a-sender).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `attribution-preflight` | Read-only, no `--confirm`. Prints the [cutover's inventory](cutover.md#one-time-inbound-currentness-cutover-before-real-traffic) of unattributed inbound turns as JSON; exits 3 if any.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

### Money fixes

The money commands put right a job's money where the desk cannot: a job no handyman closed in the
app, a charge agreed outside a quote, or a balance carried over from the old app. Each carries out the decision of the staff
member named by `--by` (their party id), who must hold `approvals.decide` (an owner, admin or
operator); the change is recorded under that person, through the same services the desk uses. A
preview asks Stripe nothing and sends nothing. `balance-present`, `job-refund`, `job-cancel` and
`invoice-void` read Stripe's and the channels' keys from the API's variables, and are refused where
one is missing.

- `balance-present` stands the person's word in for the completion check: no after photo and no
  sign-offs are asked for, and `invoice.completion_vouched` records who vouched. Its preview names
  any cards open on Ben's list that would otherwise hold the job. The same word stands in for the
  completion photos and sign-offs when the handyman's payout is signed off: once the customer has
  paid the balance, a staff member approves it in the job's Handyman payment section, as for any
  job.
- `invoice-line-remove` changes only the invoice: the accepted quote and the handyman's agreed pay
  stay as they were. It is refused once the balance is presented (the customer holds a pay link for
  the whole of it), for the last line, and where what is left would be less than the customer paid.
  A confirmed run names the total its preview printed (`--total-before`), so running it again takes
  nothing else off. The run names the line of the accepted quote it takes off, if one charges for it:
  an extra-work quote the customer accepts later prices the invoice again from the quote and leaves
  that line off.
- `invoice-line-add` also changes only the invoice, and sends nothing: the customer sees the line on
  the balance invoice. The line is labour or materials in one of the work categories the usage lists,
  never a fee, at the highest VAT rate the invoice already charges. It is refused once the balance is
  presented. An invoice paid in full opens again for what is now owed. A confirmed run names the
  total its preview printed, so running it again adds nothing. An extra-work quote the customer
  accepts later prices the invoice again from that quote and keeps the added line, as it keeps fees,
  and its margin check counts it.
- A line added or taken off again exactly as it was once before, at the same place and amount on an
  invoice of as many lines, is refused with nothing changed: the record keeps one of each change.
- `balance-present` run again once the balance is presented hands its invoice to the outbound gate
  again, which sends only what never went: the way to finish a run that stopped before sending.
- `job-refund` and `job-cancel` refund through Stripe and post only what it confirms. A refund Stripe
  does not confirm (one already made in Stripe's own dashboard, say) stays on Ben's list as a refund
  card, and the command exits 1. A confirmed `job-refund` names what its preview printed as refunded
  before (`--refunded-before`), so running it again after it went through is refused, not paid twice.
- `job-refund` and `job-cancel` are recorded under the person in `--by` exactly as the desk's own
  refund and cancel are. So that the record also shows the program made them, each names with
  `--ran-by` the staff member running it: the person at the shell, or whose Railway sign-in opened
  it, since nobody in the container is signed in. The confirmed run records `job.money_fix_run` on the
  job (the command, who decided it, who ran it, the amount) before Stripe is asked, so a refund Stripe
  then refuses is on record as asked for; a run stopped after that point and run again by the same
  people records nothing more. A cancel records it with the cancel itself, so a cancel the desk
  refuses (Ben cancelled the job first, say) records nothing.
- `invoice-void` is refused for an invoice Handy OS issued and for one with any payment against it,
  before its pay link is touched. Withdrawing the link deactivates it and expires any checkout the
  customer had already opened from it. If the customer paid first, nothing is voided: the payment is
  recorded when Stripe reports it.

### First staff

Create the founder's and Ben's users in the production Clerk dashboard first (the app's sign-in
offers no sign-up without an invitation), and on each set **Public metadata** to
`{ "handy_os": { "businessId": "<HANDY_BUSINESS_ID>" } }`: the browser reads the business from it, and
without it every request fails before it is sent. Copy each user id (`user_...`). A Clerk user is
nobody to the API until this links them.

```bash
node /app/dist/operator.js staff-add --business "$HANDY_BUSINESS_ID" \
  --name "<the founder's name>" --role owner --clerk-user user_... --confirm
node /app/dist/operator.js staff-add --business "$HANDY_BUSINESS_ID" \
  --name "<Ben's name>" --role operator --clerk-user user_... --confirm
```

Running it again for a Clerk user who is already linked changes nothing, or adds the role named to
the party they already are. Handymen are normally added by Ben on the desk, which sends
his invitation.

### Settings with no screen

`setting-set` writes only these keys. The founder's settings (price card, deposit, pay share, service
area, cancellation, refund limit, call offer) are changed on the founder's screen,
with their preview and co-sign, and are refused here.

| Key                                                                   | `--value`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `call.ben_e164`                                                       | Ben's handset. Unset, with no fallback, his leg of every bridged call is skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `call.business_fallback_e164`                                         | The office handset used when Ben's is unset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `call.office_sip`                                                     | The office softphone's SIP address on the business's own Twilio SIP domain, exactly `sip:<user>@<domain>.sip.twilio.com`: lower case, no port, parameters or headers, and no other scheme. Set, every office leg of a bridged call rings it instead of `call.ben_e164` and `call.business_fallback_e164`: an inbound call, with the same business caller ID and recording, and the first leg of a call the system places for the office. A softphone has no voicemail, so its answer is taken as a person's and no answering-machine detection is run on it; a handset is placed with detection, both on a call the system places and when an inbound call rings it, where a voicemail answering makes the call a miss. Unset, the handsets are rung as before. `setting-set` cannot clear it once set. Ben's waiting notice still goes to `call.ben_e164`. Staging rings it only when the whole address is in `STAGING_ALLOWED_PHONES`. |
| `call.inbound_hours`                                                  | When an inbound call rings anyone: `office` (the default; weekdays 08:00 to 18:00, not a bank holiday) or `always`. Outside them the caller hears when we ring back, is sent the missed-call message and asked for a voicemail. A missed caller who was messaged is asked to reply with what needs doing and a photo, which the desk scopes at once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `call.ringback_minutes`                                               | Whole minutes, 0 to 120: 10. For this long after the office rang a customer (a call the system placed for it, or one dialled by hand from the softphone, on which their phone rang), their call back rings the office first, whoever holds their job. `0` turns it off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `call.min_talk_seconds`                                               | Whole seconds, 0 to 600: 20. A call closes Ben's call cards only when it completes having lasted at least this long. A pick-up that ends sooner leaves them open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `call.office_ring_seconds`                                            | Whole seconds, 15 to 60: 40. How long the office rings for a live caller, and for a call we place once Ready is tapped. A handset (not the softphone) may have a voicemail that picks up first, so it rings 25 at most.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `call.heads_up_seconds`                                               | Whole seconds, 30 to 150: 120. How long the office has to tap Ready on a call we place before it is a miss.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `call.line_wait_minutes`                                              | Whole minutes, 3 to 30: 10. How long a call we place waits in the office's one line (oldest first, behind live callers) from when it was placed, before it is a miss. Two minutes in, the customer is told once that the office is finishing a call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `call.alert_pushover_keys`                                            | A JSON list of up to 10 Pushover user keys (30 letters and digits each): who is sent a push alert about a call, the push backup when a prepaid balance is low or Twilio is out, and the push that a night make-safe visit nobody on call took is Ben's to staff. Empty, the default, sends none. Needs `PUSHOVER_APP_TOKEN` on the worker: see [Call alerts](#call-alerts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `call.pool_numbers`                                                   | A JSON list of the masked numbers, UK mobiles in E.164. Keep at least one that no handyman holds, for Ben's calls. A number a handyman holds cannot be dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `call.recording_notice`                                               | A sentence both legs hear before a recorded call, up to 240 characters. Empty, the default, says nothing: calls are still recorded (`call.recording`) and nothing is played before the phone rings. Clear a stored one with `--value ""`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `app.public_origin`                                                   | `https://` plus `SITE_ADDRESS`, no path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `comms.approved_templates`                                            | The whole JSON map of purpose to approved ContentSid, as described under [What is ready](#what-is-ready-and-what-is-not).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `comms.senders.<sender>.enabled`                                      | `true` or `false`. Off, the gate refuses every send from that sender: the lever for pausing one. A person's own words and what a job requires cannot be switched.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `invoice.whatsapp_template`, `invoice.reminder_whatsapp_template`     | JSON: `{ "id": "<HX ContentSid>", "variables": { "1": "number", "2": "balance", "3": "due_on", "4": "pay_url" } }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `vat.scheme`                                                          | `standard` or `flat_rate`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `vat.flat_rate_bps`                                                   | The Flat Rate percentage in basis points: 9.5% is `950`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `cis.employer_reference`                                              | The business's employer reference with HMRC.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `quoting.cost_assumptions`                                            | JSON with five fields: `version`, `providerFeeBps`, `providerFixedPence`, `additionalTravelPence`, `reserveBps`, and optionally `unprofiledHandymanVat` (`not_registered`, the default, or `registered`): how a handyman with no tax profile is costed. `version` numbers the set of figures; the defaults in code are version 2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `quoting.send_wait`                                                   | JSON: `{ "minMinutes": 3, "maxMinutes": 8 }`, whole minutes 0 to 60, the default shown. How long a price Handy approved itself waits before its link goes, drawn once for each quote version between the two; a re-price waits its own. `0` and `0` send it at once. A price Ben or a handyman sends by hand never waits.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `quoting.second_follow_up.enabled`                                    | `true` or `false`; off when unset. The second quote follow-up ("your quote's still there", 9 AM the next day). It reads as marketing, so it also goes only to a customer offered the way to refuse quote reminders on the number or address the quote went to, and no sender offers that yet. The first follow-up is not changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `availability.vouch_days`                                             | Whole days, 7 to 92: 14. How long a handyman's confirmed usual week stays open to customers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `availability.nudge_weekday`, `availability.nudge_uk_time`            | When each handyman is asked whether his usual week still stands: a weekday from `0` (Sunday, the default) to `6`, and a UK time `HH:MM` (`18:00`). A new time applies from the run after the one on the clock. After a change of weekday, the run on the clock asks nobody and only puts the next run on the new weekday.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `scheduling.between_jobs_minutes`                                     | Whole minutes, 0 to 240: 45. The drive and spare time a half day keeps between two jobs. A booking already made does not move.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `scheduling.collection_minutes`                                       | Whole minutes, 0 to 240: 30. Diary time for a materials trip, added to a job with parts we supply. The price does not change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `picks.hand_back_minutes`                                             | Whole minutes, 5 to 1440: 60. How long a handyman a paid job is booked straight to has to hand it back with no penalty. A new value applies to bookings paid from then on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `desk.staff_handback_minutes`                                         | Whole minutes, 0 to 240: 10; 0 never hands the chat back by the clock. How many working minutes (8am to 8pm, every day) a customer waits on a chat a staff message took before the AI answers them. While staff hold the chat the AI only suggests, and nothing goes to the customer. A chat someone took with Take over stays with them until they release it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `compliance.retention_enabled`                                        | `true` or `false`. On, the hourly sweep removes records past their period, and that cannot be undone. Activation is optional and needs a separate decision; set the agreed periods first: see [The privacy notice](#the-privacy-notice).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `compliance.retention.<kind>_days`                                    | Whole days, 1 to 3650, for `call_recording`, `transcript`, `customer_media`, `conversation`, `transient` or `fixture`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `compliance.privacy_contact`                                          | JSON: `{ "email": "...", "postalAddress": "..." }`, either one `null`. Who the privacy notice says to write to. Required before the first customer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `desk.waiting_notice.approver_minutes`                                | Working minutes, inside contact hours (08:00 to 20:00, every day), that a card which blocks a customer waits on the desk before Ben is sent one WhatsApp at `call.ben_e164`: 5. A held reply in approval mode is such a card.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `desk.waiting_notice.owner_minutes`, `desk.waiting_notice.owner_e164` | Working minutes before the owner is sent one too (20, and always after Ben's), and the owner's handset. With no handset set the owner is not told.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `quote_wait.promise_minutes`                                          | Working minutes the wait line promises a handyman's price in: 60. The promise is made only when that long from now is still inside working hours. Change `quote_wait.line` with it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `quote_wait.update_minutes`, `quote_wait.alert_minutes`               | Working minutes after the wait message before the customer's one update (45) and before Ben's card (90). The update must fall before the alert.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `quote_wait.line`, `quote_wait.closed_line`                           | The wait message when a handyman has to price the job: in working hours, and when the promised time does not fit in them. One line each, up to 200 characters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `quote_wait.no_handyman_line`, `quote_wait.update_line`               | The wait message when nobody can be offered the job, and the one update when the price has still not gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `quote_wait.review_line`                                              | The wait message while a price is held for a check: one a tenant would be sent, or one held from before. It should promise no time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

```bash
node /app/dist/operator.js setting-set --business "$HANDY_BUSINESS_ID" \
  --key call.pool_numbers --value '["+447700900201","+447700900202"]'
```

### Call alerts

The same Pushover keys and token carry two other alerts, which are about no call. One is the backup
that a prepaid Twilio, Deepgram or OpenRouter balance is low or out when WhatsApp cannot carry the
warning (see the credit alarm above). It goes through the same code (`sendBalanceAlert` in
`call-alert.ts`) and carries only the service's name and what is left. The other is the push that a
night make-safe visit nobody on call took is Ben's to staff (`sendNightVisitAlert`, once per visit);
it names the area, never the address.

Nobody is spoken to before a call is connected: there is no recording notice and no whisper, and the
office answering a call is its acceptance. Who is ringing is told by a push alert to Ben and the
founder instead (`packages/comms/src/call-alert.ts`), sent through Pushover when:

- a call that came in starts ringing the office (high priority, so it sounds through quiet hours);
- the system is about to place a call for the office: a heads-up at Pushover's emergency priority,
  repeated every 30 seconds until it is acknowledged. The office phone rings only after Ready: the
  Acknowledge tap (the worker reads Pushover's receipt, never a callback), or Ring me now on the desk's
  call card. Only the handler (the first key of `call.alert_pushover_keys`) gets the repeating
  heads-up; any other key gets a normal copy and its tap counts for nothing. No tap within
  `call.heads_up_seconds` (120) is a miss: the customer is told at once, as for any missed call-now, and
  the office gets a Missed push. Calls we place wait in one line, oldest first and behind live callers
  (`call.line_wait_minutes`, 10). With no Pushover token, nobody to tell, or a heads-up Pushover
  refuses, the office is rung at once as before, and so is an emergency;
- the office did not take a call (Missed), or a customer did not answer a call we placed (No answer);
- a customer rang the handyman on their job and he did not take it, or was already on another call
  (the call does not go on to the office);
- a caller rang while the office was on another call, and was told we will ring back.

The alert carries the caller's name (or "New caller"), the job in one line, where the job has got to,
their last message, and a link built on `app.public_origin`: the job's page, else their newest open
card, else the desk. It needs both of these, and with either missing nothing is sent and nothing
fails:

| What                       | Where                                                                                                                                                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUSHOVER_APP_TOKEN`       | The Pushover application's API token, a shared variable read by the worker. Optional: boot does not need it. Create it in Railway and name it in `OPTIONAL_SHARED` in `railway.ts` in the same change, then apply. Never in a committed file. |
| `call.alert_pushover_keys` | The recipients' Pushover user keys, with `setting-set`.                                                                                                                                                                                       |

Pushover receives customers' names and message text, so it is in the
[processor register](compliance/processors.md) and printed in the privacy notice: confirm its terms
before the token is set.

#### Switching the call set-up on (23 Nov 2026)

In this order, after the release that carries it is deployed:

1. **Twilio SIP domain.** In the Twilio console, open the office softphone's SIP domain (Voice, SIP
   domains) and set its Voice Request URL to
   `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/sip-outbound`, method `POST`, replacing
   the TwiML bin or URL it has now. From then a call dialled by hand on the softphone goes through
   the system: it shows the main number, is recorded on the customer's conversation, and counts for
   the call-back window. Dial a test mobile from the softphone and check the call appears on that
   customer's conversation. To go back, restore the previous Voice Request URL.
2. **Clear the stored recording notice**, so nothing is said before a call:

   ```bash
   node /app/dist/operator.js setting-set --business "$HANDY_BUSINESS_ID" \
     --key call.recording_notice --value "" --confirm
   ```

3. **Pushover.** Create the application at pushover.net, add `PUSHOVER_APP_TOKEN` as a shared
   variable in Railway, name it in `OPTIONAL_SHARED` in `deploy/railway/production/railway.ts`, apply,
   and let the worker restart. On staging the token is a variable on the worker, kept by
   `KEPT_OPTIONAL` in `deploy/railway/staging/railway.ts`; place a test call there first and check the
   alert arrives, then do the same on production. Then list who is told (Ben's and the founder's user keys):

   ```bash
   node /app/dist/operator.js setting-set --business "$HANDY_BUSINESS_ID" \
     --key call.alert_pushover_keys --value '["<Ben user key>","<founder user key>"]' --confirm
   ```

4. **Ring the main number** from a mobile that has no job: the office softphone rings at once with
   nothing said, answering it joins the call with no key press, and the alert arrives on both
   phones as it rings.

`call.ringback_minutes` (10) and `call.min_talk_seconds` (20) need no step unless a different figure
is wanted. `call.new_caller_screen` is no longer read: the office is never screened, and a value
stored for it is ignored.

The waiting notice is how Ben learns a customer is waiting on him. It goes by WhatsApp as the approved
templates `desk_approver_chase_v1` and `desk_owner_escalation_v1`, with his first name and a link to
`/desk/needs`: never the customer's words or number. One notice a card, none once the card is closed,
none outside contact hours. It needs `call.ben_e164` and `app.public_origin`; switch it off with
`comms.senders.system.staff_notice.enabled false`. The number is attached to the one operator (or
owner) the business has; with two operators, the notice goes only once one of them holds that number.
With no number, or nobody to hold it, the notice is skipped, and Ben's 8am brief says whose phone is
not set up.

VAT has an order. A new business is not registered and charges no VAT. For the Flat Rate Scheme set
`vat.flat_rate_bps`, then `vat.scheme`, then run `vat-registration --number`: registered on the Flat
Rate Scheme without its percentage, every price would be refused, so the program refuses a change
that would leave it so. The registration is on the business record, not in `settings`: its history is
the `business.vat_registration_changed` events.

The legal entity is on the business record too. Until it is recorded, invoices, handymen's statements
and the privacy notice give the trading name alone. Record the registered name (the company's name as
registered, or the sole trader's own) before the first invoice:

```bash
node /app/dist/operator.js legal-entity --business "$HANDY_BUSINESS_ID" \
  --name "<registered name>"
```

The customer's invoice then ends "<trading name> is the trading name of <registered name>", a
handyman's statement reads "<registered name> trading as <trading name>", and the privacy notice
names both. Documents already issued are not reissued. The business record has no company number or
registered office yet, so neither is printed. Its history is the `business.legal_entity_changed`
events.

### The privacy notice

The web app serves the customer privacy notice at `https://SITE_ADDRESS/privacy`, to anyone, with no
sign-in. The quote page, the Express quote page and its pay step, and the enquiry form all link to
it. Its wording is in [`PrivacyPage.tsx`](../apps/web/src/privacy/PrivacyPage.tsx), signed off by the
founder on 6 November 2026 and live from the first production deploy. What is the business's own is
read when the page is opened, so review these steps after the first deploy and before the first real customer.
Retention activation is optional and needs a separate decision because it deletes data:

1. **The privacy contact (required).** Until it is set the notice names no email or postal address:
   it gives the desk's numbers and says the desk passes a request on. Give the business's own privacy
   mailbox and postal address; neither has a default, and `\n` separates the lines of the address.

   ```bash
   node /app/dist/operator.js setting-set --business "$HANDY_BUSINESS_ID" --key compliance.privacy_contact \
     --value '{"email":"<privacy mailbox>","postalAddress":"<line 1>\n<town>\n<postcode>"}' --confirm
   ```

2. **Retention (optional; separate decision required).** The notice prints a period only while the sweep that applies it is on;
   until then it says records are not removed after a set period. If activation is separately agreed,
   set each period the business has agreed, then switch the sweep on. A period left unset keeps its
   default; see the [compliance configuration](../packages/compliance/README.md#configuration).
   The commands below illustrate explicitly setting the agreed periods before activation.

   ```bash
   ... setting-set --business "$HANDY_BUSINESS_ID" --key compliance.retention.call_recording_days --value 90 --confirm
   ... setting-set --business "$HANDY_BUSINESS_ID" --key compliance.retention.transcript_days --value 365 --confirm
   ... setting-set --business "$HANDY_BUSINESS_ID" --key compliance.retention.customer_media_days --value 730 --confirm
   ... setting-set --business "$HANDY_BUSINESS_ID" --key compliance.retention.conversation_days --value 730 --confirm
   ... setting-set --business "$HANDY_BUSINESS_ID" --key compliance.retention_enabled --value true --confirm
   ```

   On, the hourly sweep removes every record past its period, and that cannot be undone.

3. **Twilio's copy of a recording.** The sweep removes Handy's copy only. The notice says the phone
   provider keeps its copy for the period set on the account, so set the recording retention on the
   Twilio account to the period the business has agreed.
4. **The processors.** The notice lists every processor the
   [processor data](../packages/compliance/src/processors.ts) records as in use, with its purpose,
   data categories and location. Where an account differs (another provider, another region),
   change that data and deploy it first. The [register](compliance/processors.md) records the
   agreements still to confirm.
5. **Check it.** Signed out, open `https://SITE_ADDRESS/privacy`: the contact is the one set, and the notice describes the sweep’s off state or, if enabled, its
   configured periods, and the link at the foot of a quote page and beside Send on the enquiry form opens it.

A change to the notice's wording is a change to that file and to its sign-off line, deployed like any
other. Switching on a pricing feature the notice does not describe needs its paragraph in the same
change.

### Changing a sender

`TWILIO_FROM_NUMBER` is the business's sender on `whatsapp`, `sms` and `call`; `RESEND_FROM_EMAIL` is
its sender on `email`. To change one:

1. Choose a quiet moment. From the next step until bootstrap has run, nothing is sent on a retired
   channel and what arrives for it is refused.
2. Retire the old sender on every channel that address serves:

   ```bash
   node /app/dist/operator.js sender-retire --business "$HANDY_BUSINESS_ID" \
     --channels whatsapp,sms,call --confirm
   ```

3. Change the shared variable in Railway (`TWILIO_FROM_NUMBER` or `RESEND_FROM_EMAIL`) and deploy
   the API. Its pre-deploy bootstrap registers the new address; the retired row stays as history.
   Then deploy the worker, so both send from the new address.

A conversation begun on the old number does not follow to the new one: finish or hand over the open
ones on the desk before step 2.

## Stopping and redeploying

When a new worker deployment answers ready, Railway stops the old one with SIGTERM. The worker starts no new job batch or desk turn. It finishes the job batch and the customer turn it is on, then closes the database pool and exits. A desk turn it had claimed but not started goes back on the queue as due, so the new worker answers it at once. Railway waits 300 seconds (`drainingSeconds` in `railway.ts`) before SIGKILL. That is the desk's lease on a turn (`DESK_PASS_LEASE_MS`): a turn still running after that is taken over by the next worker anyway, counted as a failed attempt, and the gate's record stops a second send. Never set it lower: a worker killed sooner cuts a customer's turn off half way.

Railway starts the new worker before it stops the old one, so from the moment the new one starts until the old one has exited, two workers run. The queue is built for that, as the next paragraph describes, except for a kind the older one does not know ([deploy order](#a-release)). Durable workflows tell the two apart: each worker process runs DBOS under an executor id of its own ([`apps/worker/src/dbos/runtime.ts`](../apps/worker/src/dbos/runtime.ts)). At launch the new worker takes over every pending workflow another executor holds, and the old worker's copies can no longer write. The old worker can still start a workflow after that, such as a nudge schedule from a turn it is finishing, or claim a taken-over one back from DBOS's queue. So when it stops, it lets the workflows in hand finish for up to 60 seconds, ends the runtime's pool so nothing still running there can write, and puts each workflow it still holds on DBOS's queue, where the new worker takes it at once. `apps/worker/src/dbos/hand-over.test.ts` proves it with the new worker as a second process: every schedule finishes in the new worker and nudges once. DBOS's notice naming the workflows still running as it stops is written as a warning, not an error. A workflow stopped in the middle of a step runs that step again in the worker that resumes it, as after any crash. Technical decision 4 names a second worker replica as the point to revisit this: the launch takes over a live replica's workflows too.

Queue settlement requires a pending row, the current claim and an unexpired lease. General jobs use
their monotonically increasing claim attempt; inbound outbox rows use `claim_token`, independently
of their failure count. A late worker cannot settle, retry, release or exhaust a successor's work,
and terminal diagnostics count only accepted settlements. Burst completion/release also checks
its holder and lease; the case-file revision still protects concurrent saves. Stable
business-action and send keys are unchanged. These ownership checks do not replace input freshness
or the gate's current contact authority.

The inbound call adapter passes the same claim guard into post-call handling. Successful call
settlement, failure recovery and burst release validate ownership in their writing transaction,
including after transcription returns. An expired call worker cannot commit those changes even
when no replacement has claimed the turn. See `apps/worker/src/post-call.test.ts` and
`apps/worker/src/claim-fencing.test.ts` for the deterministic call-path controls.

A desk turn whose run never settled it before its lease ran out counts one failed attempt when it
is claimed again (`event_outbox.claim_started_at`, set as the pass starts the turn). At the fifth
the turn is given up without being run again, with failure code `LeaseExpiredError`, and reaches the
holding line and Ben's card like any other exhausted turn. A row claimed and never started is not
counted.

Migration `0117_turn_router_questions.sql` adds `turns.router_questions`, the questions the case
router read in a message, empty by default. An older API or worker ignores it. A newer worker waits
for it before it takes a turn ([A release](#a-release)). Rolling back leaves the column in place.

The additive `event_outbox.claim_token` migration must precede patched workers. It is nullable, so
existing outbox rows and old producers remain readable. Stop and drain **all** old consumers before
starting patched consumers: old binaries still make unconditional updates, so mixed worker versions
cannot provide claim fencing. No new environment setting is required. Leases remain five minutes,
with no automatic renewal or cancellation of an already running handler; an expired unstarted batch
row is skipped. A slow attempt may be replayed, retaining its existing business idempotency key.

General dead handlers receive a business scope in the transaction that owns and settles the claim,
or, for a discarded job [the newer worker recovers](#a-release), the one that marks it recovered.
They must use that scope for durable recovery and must not open another transaction or perform
transport. Failed recovery rolls back the terminal settlement, leaving the lease reclaimable.
`deadQueueHandlers` (`apps/worker/src/handlers.ts`) holds them: a call recording that could not be
stored, a [kept message](../packages/comms/README.md) that could not be taken in, and an automatic
run of a turn or of a price draft each end in a card on Ben's desk.
Inbound `onExhausted` has the same scoped contract. The terminal queue transition and durable
recovery commit together; malformed burst cleanup is isolated in a savepoint and reported.

### Required currentness integration

The fencing/currentness repair batch retains two integration interfaces in
`apps/worker/src/desk-intake.ts`. Queue ownership and input freshness are separate checks;
currentness services must preserve both, alongside the gate's current contact authority.

- `IntakeDeps.deskForClaim(claim, { held, turnIds, holder })` returns the `DeskLike` bound to
  the current queue claim and the exact prepared case-file snapshot, ordered turn ids and burst
  holder. Intake invokes it for ordinary desk handling and the booked-job picker-only path when
  both the claim and factory are supplied; existing callers without the factory use `desk`.
  The production adapter in `apps/worker/src/desk-worker.ts` supplies this factory through
  `workDeskQueue`, binding its scoped services to `deskInputGuard` for that prepared input.
- A currentness rejection is an `Error` with `code === 'stale_desk_input'`. The agent layer must
  propagate it through `rethrowObsoleteWork` to intake rather than converting it into an ordinary
  model/tool failure. Intake checks the pending queue claim and its unexpired lease, then the
  burst holder and lease, before removing that holder from the latest case file. It preserves
  unread turns and returns `waiting` immediately, so the queue regroups input without incrementing
  attempts or invoking terminal recovery. An expired or replaced worker cannot release the burst.

`apps/worker/src/desk-currentness.ts` implements the prepared-input and ownership checks;
`packages/agents/src/currentness.ts` propagates obsolete work. The production adapter also binds
`assertReviewCurrent` to the same guard with human review allowed, so recording a sourced scope
review under human control still requires current input, revision and claim ownership.
`apps/worker/src/desk-currentness.test.ts` covers production queue regrouping during composition
and rejection of late draft results; `apps/worker/src/claim-fencing.test.ts` covers human takeover
and claim loss. These regression references do not establish a validation pass for a deployment.

Land recovery first, then fencing and currentness. Combined acceptance must run against the actual
landed implementations, exercising `workDeskQueue` with the production factory and scoped services:
changed input must reject obsolete actions and sends, propagate the coded rejection, preserve unread
turns and regroup without a failed attempt; lost ownership must leave successor records and bursts
unchanged. Assert final records and captured sends, retain successful controls, and preserve stable
business-action/send keys and current contact authority. Use deterministic providers/models with at
most two test workers. The local fencing seam tests do not establish integrated production consumption.

## Effect keys, overlap and rollback

The effect-key release adds the `effect_intents` table and the code that writes it. The gate's messages stay on the turn reservation. Saved-card charges and refunds send under a key; the release that does so adds the nullable `provider_settled_at` column, which an older build never reads.

An older API or worker ignores the table: it records no intent and sends as it always did. Every Stripe create keeps the idempotency key the older build used (`<business>:<key>`), and a refund keeps its `attempt` metadata and a saved-card charge its `checkoutId` or `chargeId`, which both builds look for before creating, and the newer build's recovery only reads what the provider holds (`findCharge`, `findRefund`). A refund is made once by both builds only while both ask it from the same payments. The release that refunds a held payment from its own card asks from fewer, so an older build beside it could make a part on a charge this one never names: it reaches production only after the effect-key release serves production and no older build is left ([Before the held payment refund release](#before-the-held-payment-refund-release)). A refund press on a key no row holds reads every paid charge of the job under it first (`refundAsked`) and sends nothing while the provider holds any part there. A complete read that finds every part refused leaves the card with Ben, the refund pending under the same key (no press of this release moves a card to a new key, since a part the provider can still make may sit beside a refused one), and one that finds the whole amount made books it as refunded, dated and taxed when the provider made it, as the provider's webhook books it; anything else stays held. On a rollback the held rows stay as they are, and the newer build, once back, finds the provider's answer on its next look. No backfill is needed: an effect with no row is recorded when it is next asked, and a refund the provider's webhook tells of that no row holds is recorded from the provider's own word. Migrations do not run backwards.

### Before the held payment refund release

A required step. The release that refunds one held payment from its own refund card (`heldPaymentKey`, rule H14) deploys on its merge, as every release does, so it is offered for merging only once the effect-key release (`feat(money): recover charges and refunds at the provider by their effect key`, `6a8a50374` on `main`) serves production and no API or worker from before it can still run or drain. Whoever prepares the merge runs this check first, from a checkout with `main` fetched. It reads production's deployment records and never a variable:

```
pnpm production:serves --contains 6a8a50374
```

It lists the `api` and `worker` deployments in production with `railway deployment list --json` and reads which of them Railway counts active, with their instances, from `railway status --json` (the production project, `handy-os-production`, unless `--project` names another). It exits 0 only when:

- every deployment that can still run or drain is built from a commit that contains `6a8a50374` (`git merge-base --is-ancestor`). A deployment counts as gone only when it reads `REMOVED`, `FAILED` (it failed to build or start) or `SKIPPED` (it was never built); any other status, one the check does not know included, can still run;
- each service has exactly one deployment with instances that are not `REMOVED`, and the check names it: it reads `SUCCESS`, is built from such a commit and has an instance `RUNNING`. Two such deployments fail it, as when a newer deploy of `main` started before the release's deployment was torn down, and so does any other deployment Railway counts active with an instance that is not `REMOVED`, whatever the deployment itself reads: a removed deployment can still be draining;
- every deployment Railway counts active for the service is among those listed. Railway lists only a service's newest hundred deployments, so an active one older than that fails the check rather than going unread.

A listing or status it cannot read, a deployment that names no commit, or a commit this checkout does not hold fails it too. If it fails, the merge waits.

The check reads one moment. A deployment's status does not prove its processes have stopped, and a request an older build took before it stopped can still finish, so the release is built to run beside the one before it. It writes each refund attempt twice: as the card's claim, in its own `refund_claim` column, with the provider references of the payments it asks from, and as `refundAttempt` in the card's context, without them, where the older build reads and writes it. An older build still running sees a refund this release left out with the provider, so it closes that card only as refunded, with the reason this release recorded. A retry here asks from exactly the payments the claim names, never those the job holds now. An attempt the older build recorded has no claim and names no payments: the older build asks it from the payments the job held when it looked, so asked here from the payments the job holds now, one refund could be split across two sets of payments under one key. A press here asks the provider nothing under such an attempt and leaves the card open with its reason; the older build's own send, or the provider's webhook reaching either build, settles it, and one the older build recorded and never sent stays with Ben. When the older build retries an attempt this release recorded, both send under one effect key (`refund:<attempt>`): whichever claims the key first asks the provider, the other sends nothing under it, and a webhook only reads what the provider holds. The release's migration runs before its code serves and adds three refund guards in the database (migration `0209_refund_key_fence`), which are never dropped:

- It pauses desk refunds (`effect_intents_refund_pause`) in a database that holds a business ([Refunds pause during an update](#refunds-pause-during-an-update)). While paused, the database refuses at commit every claim that would ask the provider for a desk refund (`refund:refund:…`), whichever build makes it, and this release answers a Refund press, and the close of a refused card, that refunds are paused, writing nothing. A refund asked before the pause still finishes: the provider's webhook, or a lookup, records what the provider did. A card payment's refund (`card-refund:…`) is not paused.
- It refuses a claim under a refund attempt key moved past one already asked (`effect_intents_refund_earlier_keys`), unless the claim says it read the earlier keys at the provider first, as only this release's does. A card an older build moved to a new key while a part under the old one may still be made is never sent by that build.
- It refuses the refund failure an older build writes when the provider refused a refund (`events_refund_key_fence`), the write that would move the card to a new attempt key. An older build still serving then fails that press, and the card stays under its key with the refund out. Its hold while an earlier refund on the job is out goes through as it wrote it: nothing was asked under the key it leaves. So does the move past a guarantee refund the provider made only in part and settled as such, whichever build writes it: every part of that refund is final, and the part that went back is posted in the same transaction, so the rest is asked under a new key.

Only a refund the provider refused whole closes as handled another way. That close records no money, and it holds the job's other refunds on this release alone, since what went back is not in the books: an older build reads only open cards. Every other write of the older build goes through, so a failed deploy, or a rollback to the release before it, still refunds once the pause is lifted.

### Refunds pause during an update

The held payment refund release's migration starts refunds paused in every database that holds a business, production and staging included, before its code serves. Ben's Refund buttons, and the close of a refused refund, then answer that refunds are paused, and nothing is asked of the payment provider. A refund already asked finishes and is recorded. A customer owed a new refund waits until the pause is lifted; the guarantee still applies.

Lift the pause once the release serves alone: `pnpm production:serves --contains <the release's commit>` exits 0, so no API or worker from before it can still run or drain. As the role that migrates, in production's database (reading its address needs a person's yes, as production's keys do):

```sql
SELECT handy_resume_refunds();
```

It refuses, naming the keys, while a desk refund is still being claimed, or was claimed or answered within the last ten minutes, twice the bound on a provider call, since its sender may still be asking for its next part. Run it again once they settle. `SELECT handy_refunds_paused();` says whether refunds are paused. Staging's database starts paused too: lift it the same way once staging serves the release.

Rolling back pauses first. Before rolling `api` or `worker` back past the release, in the same way:

```sql
SELECT handy_pause_refunds();
```

Then roll back, and lift the pause only once the rolled-back release serves alone and a person has read the cards below. Whatever the pause, the older build never sends under a key moved past one already asked, and the fence keeps it from moving a key this release left under its attempt. The older build does not hold a job's refunds for a card closed as handled another way, so before lifting the pause under it, read the refund cards still open on such a job:

```sql
SET row_security = off;
SELECT open.business_id, open.job_id, open.public_key
FROM exceptions open
JOIN exceptions closed ON closed.business_id = open.business_id AND closed.job_id = open.job_id
WHERE open.resolved_at IS NULL AND open.kind IN ('refund', 'complaint')
  AND closed.resolution = 'cleared' AND closed.kind IN ('refund', 'complaint')
  AND closed.context ? 'refundFailed';
```

`row_security = off` makes a role that row-level security binds fail the query instead of reading no rows. Each row is a refund card on a job part of whose money went back another way: Ben holds it until what is left to give back is known. The pause and the guards have no down migration, so rolling forward again needs nothing put back.

## Rollback

Migrations do not run backwards. Rolling back is the previous deployment, not a database restore.

In Railway, open the service's deployments, find the last good one and choose **Rollback** from its menu: Railway runs that deployment's image again with the variables it had. Roll back `worker`, `api` and `web` to the same release, the API before the worker: going back, too, the worker must know every kind the API can write ([deploy order](#a-release)). If the newer release's migration has already been applied, the older image has to tolerate the newer schema. If the API's pre-deploy command runs again on a rollback, it finds nothing to apply.

### Rolling the API back past held payment refunds

Rolling `api` back to the release before the one that refunds one held payment from its own refund card (`heldPaymentKey`, rule H14) leaves refunds working: that release reads a card's refund attempt from its context, where the newer build writes it too ([Before the held payment refund release](#before-the-held-payment-refund-release)). Pause refunds before the rollback, and lift the pause only as [Refunds pause during an update](#refunds-pause-during-an-update) says. A refusal it reads fails its press, since the refund key fence stays. Once a held payment's refund card is open, never roll `api` back past that release: fix forward instead. An older API asks a refund from every payment the job holds, a held payment another card is giving back among them. The newer build asks nothing under an attempt the older API recorded, and leaves its card with Ben. One it sent from a held payment spends money the job still shows as held.

For a rollback across the claim-fencing release, stop patched consumers before starting old ones.
Leave the nullable claim column in place; no data rollback or lease/token reset is needed. Older
workers lose the fencing guarantee, so do not run them alongside patched workers.

Production injects the validated `OBJECT_STORAGE_*` configuration into the shared money package object store for job files, inbound customer photos and videos, invoice documents and call recordings. See [object-storage.md](object-storage.md) for inbound media import and review behavior. The `FILE_STORE_*` variables in [object-storage.md](object-storage.md) configure local or standalone app wiring; the production entry point uses the variables above. Configure bucket CORS to allow the web origin to PUT and GET, including the signed upload headers described in that guide.

## Materials import

The price list's Screwfix items come from a crawl through Apify: the allowlisted Screwfix categories
monthly, and a keyword top-up weekly (see
[the quoting guide](../packages/quoting/README.md#the-materials-database)).

| Variable      | What it is                                                                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APIFY_TOKEN` | The Apify API token the worker scrapes Screwfix with. Unset, no scrape runs and nothing is scheduled. Setting it turns the weekly import on at the next start. Never in a committed file. |

**The actor.** `sian.agency~screwfix-product-scraper`, in overview mode, one actor run per category
path or keyword. It was chosen because it is the one maintained actor on the Apify store that
returns Screwfix's own trade price ex VAT (`price_ex_vat`) beside the counter price. That matters
because some items are zero-rated, so the trade price cannot be worked out from the counter price.
It also sweeps a whole category by path, and the old app already used it. On 23 Oct 2026 its
published price on Apify's paid plans was $4.75 per 1,000 products and $0.005 per actor start. The
free plan is capped at 25 products a run, so it cannot run the crawl: the account needs a paid plan
(Starter or up). The fallback is `bovi~screwfix-scraper`: the same input and output fields at $3.50
per 1,000, but new and little used. Switching means changing `SCREWFIX_ACTOR` and its two prices in
`packages/quoting/src/materials/screwfix-apify.ts`.

**What it costs** (estimates: Screwfix's firewall refused this machine, so no category's product
count was read):

| Run                                                         | Products              | Cost at $4.75 per 1,000 plus starts |
| ----------------------------------------------------------- | --------------------- | ----------------------------------- |
| Category crawl of the allow list (165 categories)           | about 5,000 to 17,000 | about $25 to $85                    |
| Keyword top-up (74 keywords routed to Screwfix, 12 at most) | at most 888           | at most about $4.60                 |
| A month: one category crawl and four top-ups                |                       | about $45 to $105                   |

The low end is the merchants scout's third-party estimate for the small-group categories; the high
end is the sum of the allow list's own rough per-category estimates
(`packages/quoting/screwfix-categories.json`). The first live crawl records each step's real item
count on its run (`material_imports.detail.steps`), and the estimates should be corrected from it.

**The spend cap.** `materials.apify_max_charge_usd` is the most one run may cost: $25 by default.
That covers a top-up many times over but may stop a category crawl short. If it does, the crawl ends
`completed` with `stoppedBy: spend_cap`, and the categories it did not reach keep their prices. Once
the captain has approved the allow list, set the cap to about $100 for the first category crawl,
then to the real cost plus a margin. Apify enforces the cap on each actor run itself
(`maxTotalChargeUsd`), as well as the import stopping at it.

**Cadence and freshness.** See [the materials database](../packages/quoting/README.md#the-materials-database)
for the scheduling settings, the completion rule that makes categories due again, and when imported
prices become stale. Keep the category crawl interval below the price freshness window so category
items remain available between successful crawls.

## Weekly handyman payouts

Handymen are paid once a week out of the business's own bank account, through a bank API behind the money package's one `sendPayout` seam (PRD requirement 25, technical decision 17). Which bank is an open question (Revolut Business, Wise or Modulr), so it is configuration:

| Variable               | What it is                                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `BANK_PAYOUT_PROVIDER` | `revolut`, `wise` or `modulr`. Unset, no run pays anything: the worker still runs the clock and Ben records bank transfers by hand. |
| `BANK_PAYOUT_API_KEY`  | The bank's API key. Required when a provider is named; never in a file committed to this repository.                                |

For the current bank-client limitation and the recorded test provider, see
[the money guide](../packages/money/README.md#the-bank).

The worker enqueues `payout.weekly_run` at startup and each run schedules the next. The fixed
schedule, startup cutoff, settlement and retry rules, reconciliation, and statement issuance are
owned by [the money guide](../packages/money/README.md#the-rules). The current queue schedule and
its planned move to WP0's durable workflow engine are described under
[Not built](../packages/money/README.md#not-built).
The monthly return export is at `/v1/desk/cis/returns/:date`.

A handyman is paid only with a verification record (HMRC's answer, recorded at `/v1/desk/handymen/:partyId/cis-verification`) and a counterparty reference with the configured bank (`/v1/desk/handymen/:partyId/payout-recipient`). The reference is the bank's own id for him; no sort code or account number is held here.

## Address search

Where the quote page asks for the job's address, it can suggest addresses as the customer types. The API asks Google's Places API (New); the page loads nothing of Google's and never holds the key. It is off until `GOOGLE_MAPS_API_KEY` is set on the API: without it the customer types the address, as they can with it.

1. In Google Cloud, enable billing and Places API (New) for a project.
2. Create an API key restricted to Places API (New). Give it no website restriction, since the server uses it, and set a daily quota on the API as the spend cap.
3. Have the founder accept Google's terms, as recorded on Google Maps in the processor register (`packages/compliance/src/processors.ts`), before the key is set in production. Production's key has been set since 6 Dec 2026.
4. Create `GOOGLE_MAPS_API_KEY` as a shared variable in Railway (it is named in `OPTIONAL_SHARED`) and apply. On staging set it on `api`.
5. Open a booked quote that still needs its address, search, pick and save.

The address bias is the job's own point rounded to about a kilometre. Google bills each address entry's requests together by a session token. Each quote link may ask 60 searches and 15 picks an hour, counted in the API process. A search that fails is reported as an error of `quotes/address/search` or `quotes/address/pick`, with the provider's status and never what was typed.

## Stripe card payments

Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` in the deployment environment, never in a file committed to this repository. The production API and worker use the same merchant account and the zod-validated configuration. Handy Services is the seller; Stripe collects the invoice's existing gross GBP amount. The Handy invoice already includes VAT on every line, so Stripe automatic tax is not enabled.

In Stripe, create an account webhook endpoint at `https://SITE_ADDRESS/webhooks/payments/HANDY_BUSINESS_ID` (the API's public origin followed by `/webhooks/payments/` and the production business UUID). Set its signing secret as `STRIPE_WEBHOOK_SECRET`. Use API version `2026-09-30.endive`, matching the pinned `stripe@23.0.0` SDK, and enable:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `checkout.session.expired`
- `refund.created`
- `refund.updated`
- `refund.failed`
- `payment_intent.succeeded`
- `payment_intent.canceled`
- `payment_intent.payment_failed`
- `charge.updated`

`charge.updated` carries the fee Stripe kept on a payment captured after it succeeded, and books it once into the ledger's `payment_fees` (`recordProviderFee`), dated by the fee's balance transaction; the fee of an ordinary payment is read when it succeeds, and a landlord plan's charge needs this event for its fee. The webhook answers 503 to a notice whose fee is not ready yet or whose plan charge has no stored reference yet, and Stripe delivers it again. Add the event to the endpoint with the others kept (Stripe's webhook endpoint update takes the whole `enabled_events` list), then read the list back and confirm all of the events above are present. The three `payment_intent` events serve wallet payments (below), the record of declined cards and a
booking deposit taken from a landlord's saved card. A landlord plan's card page settles from `checkout.session.completed`; that is separate from its fee, which arrives through `charge.updated` above. A hosted Checkout session also has an intent, and Stripe sends these events for it too; whether a payment succeeded or ended is read from the intents the adapter created as wallet payments (`metadata.flow = wallet`), and success alone from a saved card's intent for a checkout (`metadata.flow = saved_card` with a `checkoutId`), so a hosted Checkout payment is never read twice. `payment_intent.payment_failed` is read for both: it records why a card was declined on a booking and moves no money.

Stripe sends the signature in `stripe-signature`. The API verifies the untouched raw body with the SDK and refuses signatures more than five minutes from the current time, including future timestamps. Keep the host clock synchronized. A verified event for another business is refused. Paid events settle through the existing deposit/booking or balance paths; duplicate deliveries post no duplicate payment or refund.

Deposits use card-only hosted Checkout, with the recorded checkout expiry and metadata for the business, job and checkout. The declared payment window is 31 minutes, allowing one minute to create the session before Stripe's 30-minute minimum is checked. A price lock with too little time left is refused before a hold is created. Cancelling an unpaid checkout expires its Stripe session; a payment that won the race remains payable through the settlement path.

Balances use card-only Payment Links, limited to one completed payment. The link remains usable after the invoice's fourteen-day due date and opens a fresh Checkout session when the customer returns. Its completed session is mapped back to the persisted Payment Link reference before posting the balance.

Approve the refunds Ben chooses to give through his exceptions queue, which retains the existing per-job founder limit. A refund the Handy Guarantee owes because the desk cancelled the job has no limit: it is asked for at once, for what the job was paid and has not had back, and stays on that queue only when Stripe does not confirm it. The adapter uses only payments recorded for that business and job, including unallocated receipts. Stripe's charge limits also refuse more than the job paid. A refund can span deposit and balance charges; successful portions survive an interrupted retry, and a pending or partially failed aggregate is not posted until the whole approved amount succeeds. Refund confirmation webhooks reuse the original approval and ledger key. Refunds created manually in the Stripe Dashboard do not carry that approval metadata and are ignored; they require separate reconciliation.

### Wallet payments on the quote page

The customer's quote page can take the deposit, or all of it, in the phone's wallet (Apple Pay or Google Pay) through Stripe's Express Checkout Element. It is off until `STRIPE_PUBLISHABLE_KEY` is set; without it the page is paid for by card on hosted Checkout, as before. The key is public, but it must be a publishable key of the secret key's own mode: boot refuses a `pk_live_` key beside a test secret key, a `pk_test_` key beside a live one, and any live key on staging.

A wallet payment is a card-only PaymentIntent, created by the API when the customer approves the wallet sheet, for the amount of the checkout it has just opened and under the checkout's id. The page confirms it with Stripe's script and refuses to confirm one whose amount is not the one the sheet showed. The intent has no expiry of its own: the existing `checkout.expire` work cancels it when the date's hold ends, and a payment that still lands late goes to the unallocated-payment lane like any other. Refunds reach a wallet payment by its recorded reference, as they reach a Checkout session.

Founder setup, in addition to the list below, before wallets are switched on:

1. In Stripe, enable Apple Pay and Google Pay under payment methods.
2. Register every domain the quote page is served from under payment method domains. The web service serves Stripe's Apple Pay domain association file from `apps/web/public/.well-known/apple-developer-merchantid-domain-association`, so `https://SITE_ADDRESS/.well-known/apple-developer-merchantid-domain-association` must return that file and not the app page (check it with a request after the deploy, then press Verify beside the domain in Stripe). The file is the same for every Stripe account; refresh it from Stripe's published copy if Stripe ever says it changed. Stripe keeps sandbox and live registrations apart: register the staging address in the sandbox and the production address in live mode. An unregistered domain shows no wallet button; the card path still works.
3. Subscribe the webhook endpoint to the three `payment_intent` events above.
4. Set `STRIPE_PUBLISHABLE_KEY` on the API and worker, and try a payment on a real phone on staging: the wallet sheet is the phone's own interface and no automated test can drive it.

Offering the visit day inside the wallet sheet is a separate switch (`walletVisitDays` in the `quoting.quote_page` setting), off by default: the wallet shows delivery options only when it also asks for a delivery address. Try it on a phone before switching it on. The page never reads that address, but the wallet hands it to Stripe with the payment, so add it to Stripe's entry in the processor register (`packages/compliance/src/processors.ts`) before the switch goes on.

Contractor payouts are not implemented by this adapter; `sendPayout` refuses rather than claiming success. Stripe's normal payouts to the merchant's own bank account are managed in Stripe. For handyman payouts, see [Weekly handyman payouts](#weekly-handyman-payouts).

Tests use mocked SDK operations and the SDK's local webhook signature generator. Running `pnpm check` never calls Stripe and needs no Stripe credentials. Founder setup is the Stripe merchant account, live card processing approval, merchant bank account, restricted server secret key with Checkout, Payment Links, Products, Prices, Payment Intents, Charges and refund permissions, and the webhook endpoint above. Production boot refuses a test-mode key; it cannot tell whether a live key has those permissions.

References: [Stripe webhook signing](https://github.com/stripe/stripe-node#webhook-signing), [Checkout expiry](https://docs.stripe.com/api/checkout/sessions/create), [Payment Link restrictions](https://docs.stripe.com/api/payment_links/payment_links/create), and [refund events](https://docs.stripe.com/api/events/types).

## Search Console read

The growth skill reads how the live website shows in Google searches (see
[the orchestration guide](../packages/orchestration/README.md#the-growth-skills-weekly-run-growth-skillts)). The read is
off until both variables are set on the **worker only**; the API never has them. Staging never reads, whatever it holds.

| Variable                         | What it is                                                                                                                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SEARCH_CONSOLE_SERVICE_ACCOUNT` | The whole JSON key of a Google service account that has been added to the website's Search Console property with the restricted (read-only) permission. Secret. |
| `SEARCH_CONSOLE_SITE`            | The property as Search Console names it: `sc-domain:example.co.uk` for a domain property, or the full address with a trailing slash for a URL-prefix one.       |

Create the service account in a Google Cloud project with the Search Console API enabled, add its address under
Settings, Users and permissions in Search Console as a restricted user, and set both variables on the production
worker alone with `railway variables` (a production variable needs a person's yes). A weekly read runs on Sunday evening,
before Monday's growth wake; a quarter of an hour later its own job, `growth.page_indexing`, checks which of the website's
sitemap pages Google has (URL Inspection, same key, read-only; at most 300 addresses and two minutes). The check reads the public website's own sitemap, so the worker also needs `WEBSITE_ADDRESS`, the
website's bare host (`handyservices.app`), never the app's `SITE_ADDRESS`; without it the check is off and the performance
read is unchanged. When Google refuses the key the founder's panel says so once; nothing else changes.
