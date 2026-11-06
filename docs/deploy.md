# Deploy

Production uses one image on the existing Hetzner VPS. Caddy terminates TLS and serves the web app. The API and the worker are the same image, with different commands. Neon is the database, outside the VPS. Account provisioning is manual; the running services call the configured providers. For the separate test-mode Railway deployment, see [staging.md](staging.md).

`deploy/.env` holds the secrets. It is gitignored. `deploy/.env.example` lists every name the process requires, and no others. Copy it and fill the values. A missing or invalid name is printed when the process refuses to start. The value is not printed.

The image listens on port 3000 and the worker on port 3001. Leave `PORT` and `WORKER_PORT` unset. Caddy and the healthchecks are written for those two ports.

## Accounts and variables

Create these before the first boot. Use the direct Neon connection string for `DATABASE_URL`: the hostname must not contain `-pooler`. Migrations, `SET LOCAL ROLE`, and the business scope need that session. Keep `sslmode=require` in the URL. The app opens its own pool of ten connections and does not override TLS.

`HANDY_PRODUCTION_HOST_MARKER` is a fragment of that hostname, eight characters or more. A tool built for tests refuses to run when `HANDY_HOST` is `production`, when `NODE_ENV` is `production`, or when the database host contains that fragment.

| Account                    | What to create                                                                                                                                                                                                                                                        | Variables                                                                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Neon                       | A Postgres project and its direct connection string. Allow the VPS address if the project uses an IP allow list.                                                                                                                                                      | `DATABASE_URL`, `HANDY_PRODUCTION_HOST_MARKER`                                                                                                  |
| This deploy                | The one production business. `HANDY_BUSINESS_ID` is a lowercase UUID (`uuidgen`). The slug is lowercase words separated by hyphens.                                                                                                                                   | `HANDY_HOST` (`production`), `HANDY_BUSINESS_ID`, `HANDY_BUSINESS_SLUG`, `HANDY_BUSINESS_TRADING_NAME`                                          |
| DNS and Caddy              | An A or AAAA record for the hostname pointing at the VPS. Open TCP 80 and 443, and UDP 443. The hostname has no scheme, no path, and no space.                                                                                                                        | `SITE_ADDRESS`                                                                                                                                  |
| Clerk                      | A production application, its JWT public key, the publishable key, and a webhook endpoint. Put the PEM on one line with `\n` where the line breaks were. Authorized parties must include `https://` plus `SITE_ADDRESS`. Boot refuses a development key (`pk_test_`). | `CLERK_JWT_KEY`, `CLERK_PUBLISHABLE_KEY`, `CLERK_AUTHORIZED_PARTIES`, `CLERK_WEBHOOK_SIGNING_SECRET`                                            |
| Stripe                     | A live secret or restricted key and a webhook signing secret. Boot refuses a test-mode key (`sk_test_`, `rk_test_`): it would start and take no real money.                                                                                                           | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                                                                                    |
| Twilio, including WhatsApp | An account, an auth token, and the business number in E.164. The WhatsApp sender is this number.                                                                                                                                                                      | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`                                                                                 |
| Resend                     | An API key, the inbound webhook secret, and the mailbox address in its canonical form.                                                                                                                                                                                | `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `RESEND_FROM_EMAIL`                                                                                  |
| Deepgram                   | An API key for call and voice-note transcription.                                                                                                                                                                                                                     | `DEEPGRAM_API_KEY`                                                                                                                              |
| OpenRouter                 | An API key. The one model key: every model call goes through it.                                                                                                                                                                                                      | `OPENROUTER_API_KEY`                                                                                                                            |
| Anthropic (optional)       | An API key for the gateway standby, and for the direct text route on a process that opts out of the gateway.                                                                                                                                                          | `ANTHROPIC_API_KEY`                                                                                                                             |
| Gemini (optional)          | Worker credential for the direct [media description route](object-storage.md), used only on a process that opts out of the gateway.                                                                                                                                   | `GEMINI_API_KEY`                                                                                                                                |
| Object storage             | An S3-compatible bucket that accepts path-style requests (`https://endpoint/bucket/key`). The endpoint is `https` with a host.                                                                                                                                        | `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_REGION`, `OBJECT_STORAGE_ACCESS_KEY_ID`, `OBJECT_STORAGE_SECRET_ACCESS_KEY` |

Webhook URLs, with the business id in the path:

- Clerk: `https://SITE_ADDRESS/webhooks/clerk`
- Stripe: `https://SITE_ADDRESS/webhooks/payments/HANDY_BUSINESS_ID`
- Twilio inbound messages: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/messages`
- Twilio message status: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/message-status`
- Twilio voice: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/voice`
- Twilio voice status: `https://SITE_ADDRESS/webhooks/twilio/HANDY_BUSINESS_ID/voice-status`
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

The same `CLERK_PUBLISHABLE_KEY` is passed into the web build. It is a public key. Secret keys stay in `deploy/.env` and are not written into the image.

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

For a handyman's sign-in invitation, configure delivery and the app origin as described in the
[comms guide](../packages/comms/README.md#a-handymans-sign-in-invitation).
The link signs him in through Clerk, so the Clerk application must let a person
sign up with a phone number and a code (and may offer passkeys and email as well); it must not be
restricted to Clerk's own invitations, because Handy's link is the invitation. A Clerk user who
signs up without a link is still nobody to the API.

Call-first delivery and bridge policy are owned by the [comms guide](../packages/comms/README.md#the-call-first-flow-wp2);
callback deadlines are owned by the [scheduling guide](../packages/scheduling/README.md).
Configure the pool (`call.pool_numbers`) and Ben's handset (`call.ben_e164`) with the
[operator program](#the-operator-program)'s `setting-set`; the settings themselves are described in
[`call-settings.ts`](../packages/comms/src/call-settings.ts). Until they are set, Ben's leg of a
bridged call is skipped and Ben's calls and all handyman SMS are refused.
For missed-call utility copy, and the customer's notice naming the handyman who has taken her job
(`handyman_assigned_v1`), configure each proposed purpose in `comms.approved_templates` the same way,
using the approval object documented
in [`PROPOSED_TEMPLATES`](../packages/contracts/src/approved-templates.ts), rather than a bare SID.
Emergency behavior and customer wording are owned by the
[product guide](../README.md#notification-and-message-tone).
The approved template copy, default ContentSids and variables are defined in
[`APPROVED_TEMPLATES`](../packages/contracts/src/approved-templates.ts).
The business setting `comms.approved_templates` can override each post-call purpose with its
approved ContentSid, for example
`{ "post_call_followup_v1": "<approved HX ContentSid>", "1_contact_generic": "<approved HX ContentSid>", "video_request": "<approved HX ContentSid>" }`.
The setting is one map and `setting-set` replaces it whole, so give every purpose it should hold
each time; the preview prints the map held beside the map given.

Customer contact and accepted-offer review behavior are described in the product guide's
[S9](../README.md#s9--messages-and-calls) and
[assignment guidance](../README.md#assign-by-hand--not-drawn).

Migrations run once, as their own container, through the existing migration runner, and then grant the login the `handy_app` role. Bootstrap creates the business row when it is absent and leaves it when it is already there. The API and the worker start after that. They do not migrate again. Bootstrap creates no person: the first owner and operator are created with the [operator program](#the-operator-program)'s `staff-add`, and until then nobody can sign in.

Stripe's keys are required at boot. The API and worker use the live card adapter for deposits, balances and refunds. For manual contractor payments, see [the money guide](../packages/money/README.md#not-built). See the Stripe card payments section below.

`DEEPGRAM_API_KEY` is required at boot. A signed completed-recording callback queues the audio copy by its RecordingSid. The worker fetches dual-channel WAV audio (`RequestedChannels=2`, preserving both legs) with the account credentials from the fixed [Twilio Recordings API](https://www.twilio.com/docs/voice/api/recording), puts it in the configured document store, and verifies its SHA-256 by reading it back before marking the document stored. The worker then runs Deepgram transcription onto the job after bridge completion; an early recording callback keeps the queued work retryable until that completion arrives. Copy and transcription errors retry on the durable queue (eight attempts); a final failure, or a worker dying on the last attempt, raises a call-to-reconcile desk exception atomically with marking the work dead. If escalation fails, the lease remains retryable while other claimed jobs continue. Bridge completion can raise an untranscribed-call exception while the recording work is pending; a successful transcript resolves it. Duplicate RecordingSid callbacks queue only one copy. Twilio's original recording is retained; no deletion is enabled.

`OPENROUTER_API_KEY` is required at boot, including on a direct-route deploy. Leave
`HANDY_MODELS_DIRECT` unset for normal running. For rollback, set it to `1` and supply
`ANTHROPIC_API_KEY` for text and `GEMINI_API_KEY` for media. The boot check requires the Anthropic
key on that route. See the [agents guide](../packages/agents/README.md#model-routes-and-settings)
for routing, optional standby, per-role model settings and their boot-time compatibility checks.

`RESEND_FROM_EMAIL` is checked at boot. Sending still needs a sender-identity row for the business on `email`, and the same for `whatsapp`, `sms`, and `call`. Bootstrap registers those four addresses through the channel service on first deploy. It refuses a later address change until the old sender is retired through that service, preserving the address history. Retire it with the [operator program](#changing-a-sender)'s `sender-retire`; because the API and the worker wait for bootstrap, a changed address stops the deploy until that is done.

Fresh enquiries project their confirmed postcode into a service property before pricing queues an offer. Set the worker's optional `HANDY_POSTCODE_LOCATIONS` to a JSON object keyed by full postcode, with numeric `latitude` and `longitude` values from an operator-maintained local postcode directory. This is postcode placement for matching, not an address lookup: no customer address goes to an external geocoder. Scoping and pricing can proceed on supported job evidence even without placement. With the directory configured, an in-area postcode missing from it raises Ben's `nobody_to_offer` card when the postcode lands on a job; the lookup normalizes postcode casing and spacing. Later matching uses the same card key. With the directory unset, no early placement card is raised; unplaced priced work goes to Ben's unassigned queue instead of guessing an area fit. A directory miss is a placement data gap, not a scoping `no_source` hold. Invalid entries refuse worker startup.

The property and full-address rules are owned by the desk's [fresh-enquiry projection](../packages/desk/README.md#fresh-enquiry-projection).

A routing table is optional. Leave `HANDY_OSRM_URL` unset unless it is localhost, a private address, or a host named in `HANDY_OSRM_ALLOWED_HOSTS`.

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

On the VPS, from a checkout of the release, with Docker Compose v2:

```bash
export HANDY_IMAGE_TAG="$(git rev-parse --short HEAD)"
docker compose --env-file deploy/.env -f deploy/docker-compose.yml build
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d
```

`build` builds `handy-os:$HANDY_IMAGE_TAG` once. `up` runs migrate, then bootstrap and the static-file copy, then the API and the worker. Caddy starts when the API is ready. The image is not pulled from a registry. Point DNS at the VPS before `up`, so Caddy can obtain the certificate for `SITE_ADDRESS`.

Readiness is `GET /ready` on the API and on the worker. It answers 200 when the database accepts a query and, for the worker, the queue loop has started. `GET /health` answers 200 without asking the database. From the VPS:

```bash
docker compose --env-file deploy/.env -f deploy/docker-compose.yml exec api \
  node /app/deploy/healthcheck.mjs http://127.0.0.1:3000/ready
docker compose --env-file deploy/.env -f deploy/docker-compose.yml exec worker \
  node /app/deploy/healthcheck.mjs http://127.0.0.1:3001/ready
```

Each command exits 0 only when the body says ready.

Caddy serves the API's readiness at `https://SITE_ADDRESS/ready` and the worker's at
`https://SITE_ADDRESS/worker/ready`, and nothing else of the worker. Compose marks a container
unhealthy but restarts only one that exits, so point an outside uptime check at both addresses: a
worker that has stopped answering is then seen by someone.

Every service keeps at most five 10 MB log files (`x-logging` in `deploy/docker-compose.yml`).
The API and the worker are given `HANDY_APPLICATION_VERSION`, the image tag, which the telemetry
preload reports as the service version.

## The operator program

`dist/operator.js` is in the image for the things a deployed business needs that no screen does. It
is a Compose service behind a profile, so `up` never starts it. Run one command at a time, on the
VPS, after the first `up`:

```bash
docker compose --env-file deploy/.env -f deploy/docker-compose.yml run --rm operator \
  <command> --business "$HANDY_BUSINESS_ID" [options]
```

- Every command names the business with `--business`. It must be the `HANDY_BUSINESS_ID` in
  `deploy/.env`, or the command is refused. (`$HANDY_BUSINESS_ID` in the examples stands for that
  value: the shell does not read `deploy/.env`.) With no arguments the program prints its usage and
  exits.
- A command that writes prints what it would change and changes nothing. Run the same command again
  with `--confirm` to make the change. The preview runs the real services in a transaction that is
  rolled back, so a value the setter would refuse is refused in the preview too.
- Each change goes through the service that owns it, with its event, and each setting through its
  owner's checked setter and the one settings writer, so it is in the setting's history. No command
  writes SQL. The program is not signed in as anyone, so the history shows `system:operator-tool`,
  never a person.
- Exit codes: 0 done or previewed, 1 a failure, 2 a refusal (nothing changed), 3 the preflight found
  unresolved turns.

| Command                 | What it does                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staff-add`             | `--name`, `--role owner` or `operator`, `--clerk-user user_...`. Creates the party, gives it the role and links the Clerk user. Prints the party id when confirmed.                     |
| `setting-set`           | `--key`, `--value`. Writes one of the settings below.                                                                                                                                   |
| `vat-registration`      | `--number <VAT number>` or `--not-registered`. Records the business's VAT registration; this is what starts VAT being charged.                                                          |
| `sender-retire`         | `--channels` with any of `whatsapp,sms,call,email`. Retires the business's sender on each. See [Changing a sender](#changing-a-sender).                                                 |
| `attribution-preflight` | Read-only, no `--confirm`. Prints the [cutover's inventory](cutover.md#one-time-inbound-currentness-cutover-before-real-traffic) of unattributed inbound turns as JSON; exits 3 if any. |

### First staff

The founder and Ben each sign up in the production Clerk application first; copy each user id
(`user_...`) from the Clerk dashboard. A Clerk user who has signed up is nobody to the API until this
links them.

```bash
... run --rm operator staff-add --business "$HANDY_BUSINESS_ID" \
  --name "<the founder's name>" --role owner --clerk-user user_... --confirm
... run --rm operator staff-add --business "$HANDY_BUSINESS_ID" \
  --name "<Ben's name>" --role operator --clerk-user user_... --confirm
```

Running it again for a Clerk user who is already linked changes nothing, or adds the role named to
the party they already are. Handymen are not added here: Ben adds each one on the desk, which sends
his invitation.

### Settings with no screen

`setting-set` writes only these keys. The founder's settings (price card, deposit, pay share, service
area, cancellation, refund limit, call offer) are changed on the founder's screen, with their preview
and co-sign, and are refused here.

| Key                                                               | `--value`                                                                                                                                                                                      |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `call.ben_e164`                                                   | Ben's handset. Unset, with no fallback, his leg of every bridged call is skipped.                                                                                                              |
| `call.business_fallback_e164`                                     | The office handset used when Ben's is unset.                                                                                                                                                   |
| `call.pool_numbers`                                               | A JSON list of the masked numbers, UK mobiles in E.164. Keep at least one that no handyman holds, for Ben's calls. A number a handyman holds cannot be dropped.                                |
| `call.recording_notice`                                           | The sentence both legs hear before a recorded call, up to 240 characters.                                                                                                                      |
| `app.public_origin`                                               | `https://` plus `SITE_ADDRESS`, no path.                                                                                                                                                       |
| `comms.approved_templates`                                        | The whole JSON map of purpose to approved ContentSid, as described under [What is ready](#what-is-ready-and-what-is-not).                                                                      |
| `comms.senders.<sender>.enabled`                                  | `true` or `false`. Off, the gate refuses every send from that sender: the lever for pausing one. A person's own words and what a job requires cannot be switched.                              |
| `invoice.whatsapp_template`, `invoice.reminder_whatsapp_template` | JSON: `{ "id": "<HX ContentSid>", "variables": { "1": "number", "2": "balance", "3": "due_on", "4": "pay_url" } }`.                                                                            |
| `vat.scheme`                                                      | `standard` or `flat_rate`.                                                                                                                                                                     |
| `vat.flat_rate_bps`                                               | The Flat Rate percentage in basis points: 9.5% is `950`.                                                                                                                                       |
| `cis.employer_reference`                                          | The business's employer reference with HMRC.                                                                                                                                                   |
| `quoting.cost_assumptions`                                        | JSON with all five fields: `version`, `providerFeeBps`, `providerFixedPence`, `additionalTravelPence`, `reserveBps`. `version` numbers the set of figures; the defaults in code are version 1. |
| `compliance.retention_enabled`                                    | `true` or `false`. On, the hourly sweep removes records past their period, and that cannot be undone. Leave it off until the periods are agreed.                                               |
| `compliance.retention.<kind>_days`                                | Whole days, 1 to 3650, for `call_recording`, `transcript`, `customer_media`, `conversation`, `transient` or `fixture`.                                                                         |

```bash
... run --rm operator setting-set --business "$HANDY_BUSINESS_ID" \
  --key call.pool_numbers --value '["+447700900201","+447700900202"]'
```

VAT has an order. A new business is not registered and charges no VAT. For the Flat Rate Scheme set
`vat.flat_rate_bps`, then `vat.scheme`, then run `vat-registration --number`: registered on the Flat
Rate Scheme without its percentage, every price would be refused, so the program refuses a change
that would leave it so. The registration is on the business record, not in `settings`: its history is
the `business.vat_registration_changed` events.

### Changing a sender

`TWILIO_FROM_NUMBER` is the business's sender on `whatsapp`, `sms` and `call`; `RESEND_FROM_EMAIL` is
its sender on `email`. To change one, for example to move from a soft-launch number to the main
number:

1. Choose a quiet moment. From the next step until bootstrap has run, nothing is sent on a retired
   channel and what arrives for it is refused.
2. Retire the old sender on every channel that address serves:

   ```bash
   ... run --rm operator sender-retire --business "$HANDY_BUSINESS_ID" \
     --channels whatsapp,sms,call --confirm
   ```

3. Change the address in `deploy/.env` and run `up -d`. Bootstrap registers the new address; the
   retired row stays as history.

## Stopping and redeploying

`up -d` with a new image stops the old worker with SIGTERM. The worker starts no new job batch or desk turn. It finishes the job batch and the customer turn it is on, then closes the database pool and exits. A desk turn it had claimed but not started goes back on the queue as due, so the new worker answers it at once. Compose waits up to `stop_grace_period` (5 minutes) before SIGKILL. That is the desk's lease on a turn (`DESK_PASS_LEASE_MS`): a turn still running after that is taken over by the next worker anyway, and the gate's record stops a second send.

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

The additive `event_outbox.claim_token` migration must precede patched workers. It is nullable, so
existing outbox rows and old producers remain readable. Stop and drain **all** old consumers before
starting patched consumers: old binaries still make unconditional updates, so mixed worker versions
cannot provide claim fencing. No new environment setting is required. Leases remain five minutes,
with no automatic renewal or cancellation of an already running handler; an expired unstarted batch
row is skipped. A slow attempt may be replayed, retaining its existing business idempotency key.

General dead handlers receive a business scope in the transaction that owns and settles the claim.
They must use that scope for durable recovery and must not open another transaction or perform
transport. Failed recovery rolls back the terminal settlement, leaving the lease reclaimable.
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

## Rollback

Migrations do not run backwards. Rolling back is the previous image, not a database restore.

```bash
export HANDY_IMAGE_TAG="<the previous short git sha>"
docker compose --env-file deploy/.env -f deploy/docker-compose.yml up -d --no-build
```

`--no-build` keeps the previous local image. If that release's migration has already been applied, the older image has to tolerate the newer schema. Keep the previous image on the VPS until the new one has been watched.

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

The three `payment_intent` events are for wallet payments (below). A hosted Checkout session also has an intent, and Stripe sends these events for it too; the adapter reads only the intents it created as wallet payments (`metadata.flow = wallet`), so a card payment is never read twice.

Stripe sends the signature in `stripe-signature`. The API verifies the untouched raw body with the SDK and refuses signatures more than five minutes from the current time, including future timestamps. Keep the host clock synchronized. A verified event for another business is refused. Paid events settle through the existing deposit/booking or balance paths; duplicate deliveries post no duplicate payment or refund.

Deposits use card-only hosted Checkout, with the recorded checkout expiry and metadata for the business, job and checkout. The declared payment window is 31 minutes, allowing one minute to create the session before Stripe's 30-minute minimum is checked. A price lock with too little time left is refused before a hold is created. Cancelling an unpaid checkout expires its Stripe session; a payment that won the race remains payable through the settlement path.

Balances use card-only Payment Links, limited to one completed payment. The link remains usable after the invoice's fourteen-day due date and opens a fresh Checkout session when the customer returns. Its completed session is mapped back to the persisted Payment Link reference before posting the balance.

Approve refunds through Ben's exceptions queue, which retains the existing per-job founder limit. The adapter uses only payments recorded for that business and job, including unallocated receipts. Stripe's charge limits also refuse more than the job paid. A refund can span deposit and balance charges; successful portions survive an interrupted retry, and a pending or partially failed aggregate is not posted until the whole approved amount succeeds. Refund confirmation webhooks reuse the original approval and ledger key. Refunds created manually in the Stripe Dashboard do not carry that approval metadata and are ignored; they require separate reconciliation.

### Wallet payments on the quote page

The customer's quote page can take the deposit, or all of it, in the phone's wallet (Apple Pay or Google Pay) through Stripe's Express Checkout Element. It is off until `STRIPE_PUBLISHABLE_KEY` is set; without it the page is paid for by card on hosted Checkout, as before. The key is public, but it must be a publishable key of the secret key's own mode: boot refuses a `pk_live_` key beside a test secret key, a `pk_test_` key beside a live one, and any live key on staging.

A wallet payment is a card-only PaymentIntent, created by the API when the customer approves the wallet sheet, for the amount of the checkout it has just opened and under the checkout's id. The page confirms it with Stripe's script and refuses to confirm one whose amount is not the one the sheet showed. The intent has no expiry of its own: the existing `checkout.expire` work cancels it when the date's hold ends, and a payment that still lands late goes to the unallocated-payment lane like any other. Refunds reach a wallet payment by its recorded reference, as they reach a Checkout session.

Founder setup, in addition to the list below, before wallets are switched on:

1. In Stripe, enable Apple Pay and Google Pay under payment methods.
2. Register every domain the quote page is served from under payment method domains. Stripe keeps sandbox and live registrations apart: register the staging address in the sandbox and the production address in live mode. An unregistered domain shows no wallet button; the card path still works.
3. Subscribe the webhook endpoint to the three `payment_intent` events above.
4. Set `STRIPE_PUBLISHABLE_KEY` on the API and worker, and try a payment on a real phone on staging: the wallet sheet is the phone's own interface and no automated test can drive it.

Offering the visit day inside the wallet sheet is a separate switch (`walletVisitDays` in the `quoting.quote_page` setting), off by default: the wallet shows delivery options only when it also asks for a delivery address. Try it on a phone before switching it on. The page never reads that address, but the wallet hands it to Stripe with the payment, so add it to Stripe's entry in the processor register (`packages/compliance/src/processors.ts`) before the switch goes on.

Contractor payouts are not implemented by this adapter; `sendPayout` refuses rather than claiming success. Stripe's normal payouts to the merchant's own bank account are managed in Stripe. For handyman payouts, see [Weekly handyman payouts](#weekly-handyman-payouts).

Tests use mocked SDK operations and the SDK's local webhook signature generator. Running `pnpm check` never calls Stripe and needs no Stripe credentials. Founder setup is the Stripe merchant account, live card processing approval, merchant bank account, restricted server secret key with Checkout, Payment Links, Products, Prices, Payment Intents, Charges and refund permissions, and the webhook endpoint above. Production boot refuses a test-mode key; it cannot tell whether a live key has those permissions.

References: [Stripe webhook signing](https://github.com/stripe/stripe-node#webhook-signing), [Checkout expiry](https://docs.stripe.com/api/checkout/sessions/create), [Payment Link restrictions](https://docs.stripe.com/api/payment_links/payment_links/create), and [refund events](https://docs.stripe.com/api/events/types).
