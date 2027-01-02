# Soft launch checklist

What production needs before the first real lead, in order, with where each thing is set, what breaks
without it and how to check it. Written 14 Nov 2026 for the soft launch the founder chose that day:
real leads on the main number, ending 1762, with the lead agent's replies approved by Ben until trust
builds.

This sits on top of [deploy.md](deploy.md), which owns the mechanics of the first deploy (its ten
steps), the operator program and the provider accounts. Where the two differ, the code decides; the
differences found while writing this are listed under [Corrections to deploy.md](#corrections-to-deploymd).

No credential value belongs in this file, in a commit or in a chat. Variables are named, never shown.

Where things are set:

- **Railway**: a shared variable in the production environment (`deploy/railway/production/railway.ts`).
- **Operator**: the operator program in the API's container.
  `railway ssh --service api --environment production`, then
  `node /app/dist/operator.js <command> --business "$HANDY_BUSINESS_ID" ...`. Every writing command
  previews first and changes nothing until it is run again with `--confirm`.
- **Founder screen**: `/founder/settings`, each change through its preview (some need Ben's co-sign).
- **Desk**: Ben's screens under `/desk`.
- **Provider**: that provider's own console.

## 1. Accounts, variables and the first deploy

**Production does not exist yet.** The production Railway project has never been created, and
`deploy/railway/production/railway.ts` has never been planned against Railway (deploy.md, "It has not
yet been planned against Railway"). So this starts at step 1 of deploy.md's
["The first deploy, in order"](deploy.md#the-first-deploy-in-order): a new Railway project, the
accounts, the shared variables, the first `railway config plan` read line by line against
`railway.ts`, DNS, then the services connected API first.

| #   | Before the first deploy                                                                                                                                                                                                                                                                                                                                                      | Without it                                                                                                | Verify                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 0.1 | **This week's work is on `main`.** Services release from `main` once their checks pass (deploy.md, A release). The handyman app redesign, messaging and calls, Ben's home, category pricing and this branch are on unpushed branches (`claude/practical-darwin-txp0pe`, `claude/soft-launch-readiness-d93a94`). They must be pushed, reviewed, green in CI and merged first. | Production would deploy last week's code: no approval-mode switch, no edit for Ben, none of the redesign. | `git log origin/main` shows the merge; CI is green on it.     |
| 0.2 | The Railway project exists, its environment is named `production`, and the first `railway config plan --file deploy/railway/production/railway.ts` shows four services created and nothing removed (deploy.md steps 1, 3, 4)                                                                                                                                                 | Nothing to deploy to. `railway.ts` refuses any environment not named `production`.                        | The plan's output, read against `railway.ts`, before `apply`. |
| 0.3 | Every optional variable that is wanted (1.7, 1.13) is created as a shared variable **and** named in `OPTIONAL_SHARED` in `railway.ts` in the same change                                                                                                                                                                                                                     | The variable reaches no service. A name in the file with no variable in Railway is the plan's to report.  | The plan lists the variable on `api` and `worker`.            |

Then follow deploy.md steps 1 to 8. The API, worker, migration, bootstrap and operator programs all run one
boot check (`loadProductionConfig`, `packages/contracts/src/production-env.ts`): a missing or invalid
variable stops the process and prints the variable's name, never its value.

| #    | What                                                                                                                                                                                                                                                                                                | Where             | Without it                                                                                                                                                                                                                                                                                                                              | Verify                                                                                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1  | `DATABASE_URL` (Neon, direct not pooled, `sslmode=require`), `HANDY_PRODUCTION_HOST_MARKER` (8 or more characters that appear in the production database host)                                                                                                                                      | Railway           | Boot refuses. The marker stops a process configured for one database starting against another.                                                                                                                                                                                                                                          | The service starts.                                                                                                                          |
| 1.2  | `HANDY_BUSINESS_ID` (a UUID), `HANDY_BUSINESS_SLUG`, `HANDY_BUSINESS_TRADING_NAME`                                                                                                                                                                                                                  | Railway           | Boot refuses. The trading name is what customers and handymen read on messages, the quote page and the invoice.                                                                                                                                                                                                                         | Bootstrap logs `business created` on the first API deploy.                                                                                   |
| 1.3  | Clerk production instance on `my.handyservices.app`: `CLERK_JWT_KEY` (PEM on one line with `\n`), `CLERK_PUBLISHABLE_KEY`, `CLERK_AUTHORIZED_PARTIES`, `CLERK_WEBHOOK_SIGNING_SECRET`                                                                                                               | Railway, Provider | Boot refuses, and refuses a `pk_test_` key. The web image will not build without the publishable key.                                                                                                                                                                                                                                   | The sign-in page loads at `https://my.handyservices.app`.                                                                                    |
| 1.4  | Clerk: sign-up by **phone number and code** allowed; not restricted to Clerk's own invitations. Webhook endpoint `https://my.handyservices.app/webhooks/clerk`.                                                                                                                                     | Provider          | A handyman's invitation link cannot create his login (`docs/deploy.md` "What is ready").                                                                                                                                                                                                                                                | Step 6.3: the first handyman signs in from his invitation.                                                                                   |
| 1.5  | Stripe **live** keys: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`. Webhook endpoint `https://my.handyservices.app/webhooks/payments/<HANDY_BUSINESS_ID>` with the events in 1.6.                                                                                                                   | Railway, Provider | Boot refuses, and refuses `sk_test_` and `rk_test_` in production. With no webhook a paid deposit is never recorded and the job is never booked.                                                                                                                                                                                        | Step 8: the smoke test's own deposit books the job.                                                                                          |
| 1.6  | Stripe webhook events: `checkout.session.completed`, `.async_payment_succeeded`, `.async_payment_failed`, `.expired`; `refund.created`, `.updated`, `.failed`; `payment_intent.succeeded`, `.canceled`, `.payment_failed`; `charge.updated`                                                         | Provider          | A missing event is a state the ledger never hears of (`packages/money/src/stripe.ts`).                                                                                                                                                                                                                                                  | Stripe's webhook page shows 200 for each after the smoke test.                                                                               |
| 1.7  | Stripe wallet payments (optional): `STRIPE_PUBLISHABLE_KEY`                                                                                                                                                                                                                                         | Railway           | Card only, no Apple or Google Pay. A key in the other mode refuses boot. **Its name must also be added to `OPTIONAL_SHARED` in `railway.ts`, or no service receives it.**                                                                                                                                                               | The quote page shows the wallet button.                                                                                                      |
| 1.8  | Twilio: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` (the main number, ending 1762, E.164)                                                                                                                                                                                       | Railway           | Boot refuses. Bootstrap registers this number as the business's WhatsApp, SMS and call sender; a later change fails the deploy until `sender-retire` is run.                                                                                                                                                                            | Step 8.                                                                                                                                      |
| 1.9  | Resend: `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `RESEND_FROM_EMAIL` (the desk's mailbox, on a domain Resend receives for: see deploy.md, The desk's mailbox). Inbound endpoint `https://my.handyservices.app/webhooks/resend/<HANDY_BUSINESS_ID>/inbound-email`, subscribed to `email.received`. | Railway, Provider | Boot refuses. Email carries replies to the desk. A mobile WhatsApp refuses gets the quote link by text; email carries it when no mobile can take a text, or a shut window has no approved template.                                                                                                                                     | A test email to the address appears on the desk.                                                                                             |
| 1.10 | Deepgram: `DEEPGRAM_API_KEY`                                                                                                                                                                                                                                                                        | Railway           | Boot refuses. It transcribes call recordings and customers' voice notes; a key that is wrong but present fails those jobs, not boot.                                                                                                                                                                                                    | Step 8: a voice note on the smoke test reads as text on the thread.                                                                          |
| 1.11 | OpenRouter: `OPENROUTER_API_KEY`, with a **spend limit set on the key at OpenRouter**                                                                                                                                                                                                               | Railway, Provider | Boot refuses. Production code has no spend cap of its own: the limit on the key is the only one.                                                                                                                                                                                                                                        | Step 8: the agent drafts a reply. Check the key's limit in OpenRouter.                                                                       |
| 1.12 | Object storage: `OBJECT_STORAGE_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY`; bucket CORS allowing `https://my.handyservices.app` to PUT and GET                                                                                                                         | Railway, Provider | Boot refuses, and refuses a bucket named `staging-...`. Wrong CORS: photos fail to upload from the handyman app ([object-storage.md](object-storage.md)).                                                                                                                                                                               | Step 8: a photo sent by the customer shows on the job.                                                                                       |
| 1.13 | Postcode directory: `HANDY_POSTCODE_LOCATIONS`, a JSON object of full postcode to `latitude` and `longitude`, on worker and API                                                                                                                                                                     | Railway           | Optional. Without it a job is placed at the centre of its postcode district and offered from there, with the distance marked as approximate; only a district with no point goes to Ben's unassigned queue. Invalid JSON refuses worker start. **If set, its name must be added to `OPTIONAL_SHARED` in `railway.ts`.** See gap 3 below. | A job at a listed postcode is offered on its exact distance.                                                                                 |
| 1.14 | Readiness and the outside uptime check                                                                                                                                                                                                                                                              | Provider          | Railway checks readiness only at deploy. A worker that stops later is restarted by nothing, and messages queue in silence.                                                                                                                                                                                                              | `https://my.handyservices.app/ready` and `/worker/ready` answer `{"status":"ready"}`; stop the worker for a minute and see the alert arrive. |

Optional and safe to leave unset at launch: `ANTHROPIC_API_KEY` (standby model route), `APIFY_TOKEN`
(materials import), `BANK_PAYOUT_*` (see gap 2), `OTEL_*` and `LANGFUSE_*` (telemetry; Langfuse needs a
no-training processor agreement first, `packages/telemetry/README.md`). Any of these set in Railway
reaches no service until its name is in `OPTIONAL_SHARED`.

## 2. First staff

The app's sign-in offers no sign-up without an invitation, and bootstrap creates no person.

| #   | What                                                                                                           | Where    | Without it                                                                                                                            | Verify                                           |
| --- | -------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 2.1 | Create the founder's and Ben's users in the Clerk dashboard (their mobiles). Copy each user id (`user_...`).   | Provider | Nobody can sign in.                                                                                                                   | The users exist in Clerk.                        |
| 2.2 | On each of the two users set **Public metadata** to `{ "handy_os": { "businessId": "<HANDY_BUSINESS_ID>" } }`  | Provider | The web app cannot tell which business the login is for and every request fails before it is sent (`apps/web/src/session/clerk.tsx`). | After 2.3, the desk loads.                       |
| 2.3 | `staff-add --name "<name>" --role owner --clerk-user user_...` for the founder, then `--role operator` for Ben | Operator | A signed-in Clerk user is nobody to the API: every screen is refused.                                                                 | The founder opens `/founder`, Ben opens `/desk`. |

## 3. Settings with no screen

All with `setting-set --key <key> --value '<value>'`, preview then `--confirm`.

| #    | Key                                  | Value                                                                                                                                                                       | Without it                                                                                                                                                                                                          | Verify                                                                  |
| ---- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 3.1  | `app.public_origin`                  | `https://my.handyservices.app`                                                                                                                                              | Bootstrap now sets it from `SITE_ADDRESS` on deploy when nobody has (`ensurePublicOrigin`), so this is a check, not a step. Unset, a handyman's notice carried a link with no domain and no closed-window template. | The preview shows it already set. A handyman's offer link opens.        |
| 3.2  | `call.pool_numbers`                  | A JSON list of the masked numbers bought for this, UK mobiles in E.164. One per handyman plus at least one spare.                                                           | Ben's bridged calls and every handyman's texts and calls to a customer are refused; a job gets no masked session (`packages/comms/src/call-settings.ts`).                                                           | Step 6.4 accepts a handyman's Handy number.                             |
| 3.3  | `call.ben_e164`                      | Ben's handset, E.164                                                                                                                                                        | An inbound call rings nobody: the caller hears the missed-call line, gets voicemail and a text.                                                                                                                     | Ring the main number; Ben's phone rings.                                |
| 3.4  | `call.business_fallback_e164`        | The office handset, if there is one                                                                                                                                         | Optional. Used only when Ben's is unset.                                                                                                                                                                            |                                                                         |
| 3.5  | `comms.approved_templates`           | The whole map below. The setter replaces the map it holds, so always send all of it.                                                                                        | A purpose missing from the map is not sent once the recipient's 24 hour WhatsApp window has shut. For a handyman's notice that puts the notice on Ben's queue instead.                                              | Preview prints the map; step 8 sends a handyman an offer out of window. |
| 3.6  | `invoice.whatsapp_template`          | `{ "id": "HX00f12e963027ee5a51b5dcc7a8a5b27e", "variables": { "1": "number", "2": "balance", "3": "due_on", "4": "pay_url" } }`                                             | A balance invoice to a customer whose window has shut goes by SMS instead.                                                                                                                                          | Check the variable order against the template's body in Twilio first.   |
| 3.7  | `invoice.reminder_whatsapp_template` | The same shape with `HXb21fb511b9673ae63a99156b54f7e183`                                                                                                                    | The same, for the three balance reminders.                                                                                                                                                                          | As 3.6.                                                                 |
| 3.8  | `compliance.privacy_contact`         | `{ "email": "...", "postalAddress": "..." }`, either one `null`                                                                                                             | The privacy notice at `/privacy` tells a customer to contact the desk and names no data protection contact. deploy.md calls this required before the first customer; nothing enforces it.                           | Open `https://my.handyservices.app/privacy`.                            |
| 3.9  | VAT                                  | Not registered: `vat-registration --not-registered`. Flat Rate: `vat.flat_rate_bps`, then `vat.scheme flat_rate`, then `vat-registration --number <number>`, in that order. | A new business charges no VAT and prints no VAT number. Registered on Flat Rate without its percentage, every price is refused; the operator program refuses to leave it in that state.                             | A draft quote's totals, and the invoice of the smoke test.              |
| 3.10 | Legal entity                         | `legal-entity --name "<registered name>"`, preview then `--confirm`. Not a setting: its own command.                                                                        | Invoices, statements and the privacy notice give the trading name alone.                                                                                                                                            |
| 3.11 | `desk.waiting_notice.owner_e164`     | The owner's handset, E.164                                                                                                                                                  | Ben is still told after 5 minutes (at `call.ben_e164`); the owner is not told when he has not picked it up after 20.                                                                                                |

### The approved templates map

Verified approved in the business's Twilio account: the first six on 14 Nov 2026, the other four on
1 Dec 2026, when production's setting held all ten. `quote_reminder_day3_v1` was added that day
(approved by Meta as marketing), `week_confirm_v1` on 3 Dec 2026, `visit_running_late_v1`,
`quote_ready_picks_v3`, `extra_work_ask_v1` and `tenant_welcome_v1` on 4 Dec 2026, and
`landlord_repair_price_v1`, `pick_day_ask_v1` and `ben_missed_you_v3` on 5 Dec 2026,
`credit_alarm_v1` on 6 Dec 2026 (approved by Meta as marketing, now retired), `credit_alarm_v2`
on 7 Dec 2026, `video_request_call_v1` on 8 Dec 2026, `service_balance_alarm_v1` and the fourteen
landlord notices on 9 Dec 2026, and `team_paperwork_ask_v1` and `team_feedback_v1` on 1 Jan 2027. The
map below is production's whole setting as it read at its version 18 (1 Jan 2027), retired entries
included. They are "proposed" purposes in code (`packages/contracts/src/approved-templates.ts`): they
have no default id, and the setter takes one only with `"approved": true`.

```json
{
  "handy_handyman_notice": { "id": "HX867b04d0acf9df71140baa377e8a0fbe", "approved": true },
  "missed_call_utility_v2": { "id": "HX53362f23472ab3972dd242076bb1ffb7", "approved": true },
  "ben_missed_you_v3": { "id": "HXd3ec65e5b722e1f3164bcb5a4a056544", "approved": true },
  "ben_missed_you_v2": { "id": "HXabb1376348faea78ec76afbf1d2f27ea", "approved": true },
  "quote_photos_request_v1": { "id": "HX35d1874ba07d78debdd2026204de40d5", "approved": true },
  "handyman_assigned_v1": { "id": "HXcda4dc439646dc1f79aaff9283e74a06", "approved": true },
  "handyman_invitation_v1": { "id": "HX33aef82264964268dc59fdcda4a63a49", "approved": true },
  "handyman_price_arrived_v1": { "id": "HX765a1d91e5e85790a424dc1e61a072e0", "approved": true },
  "booking_confirmation_v1": { "id": "HXd8bca1691382f350463eaff08294a69f", "approved": true },
  "booking_reminder_v1": { "id": "HXfa7735a3fa51eac16d6ac9e221e539d5", "approved": true },
  "quote_reminder_day3_v1": { "id": "HX3b0874e7cbc3624a56537997bf3b3c0b", "approved": true },
  "week_confirm_v1": { "id": "HX7503dfb26ae4e2182de05a9bbf6a87f8", "approved": true },
  "visit_running_late_v1": { "id": "HX42ccad21909f7d33a44d90faeb696133", "approved": true },
  "quote_ready_picks_v3": { "id": "HX50fde028635103eea4520420206ac8de", "approved": true },
  "extra_work_ask_v1": { "id": "HX9915672198875c609aafe9cc4583e10e", "approved": true },
  "tenant_welcome_v1": { "id": "HX8a7eaf138dfb3e7107594767b0ccdfee", "approved": true },
  "landlord_repair_price_v1": { "id": "HX6cdf2d3982bf357d0414b020480c0809", "approved": true },
  "landlord_booked_paid_v1": { "id": "HX955cb096546c50c75f309a242b19937c", "approved": true },
  "landlord_emergency_v1": { "id": "HX628c20e68508ba897b03f6f214a1b80b", "approved": true },
  "landlord_home_check_booked_v1": { "id": "HX327cc828731dd2cb184f77ac68327d6f", "approved": true },
  "landlord_home_check_report_v1": { "id": "HX135cb186ddaa2b307a3486e93b642ea9", "approved": true },
  "landlord_plan_ended_owing_v1": { "id": "HX3404781647a5a33f402b91efaca62c34", "approved": true },
  "landlord_plan_ended_v1": { "id": "HX3e06ae96b2f2b255ed9b3fb657686352", "approved": true },
  "landlord_plan_joined_v1": { "id": "HXed4add10bf49245ebf2a88c6f8fb35be", "approved": true },
  "landlord_plan_payment_failed_v1": { "id": "HX46b17f4cc57464ecbceb810326a1db32", "approved": true },
  "landlord_plan_payment_gave_up_v1": { "id": "HX0b7ca8c15ac223cc1b8deac3d7e367f3", "approved": true },
  "landlord_plan_reminder_v1": { "id": "HX525579a86698f44cbc65e5a97029e315", "approved": true },
  "landlord_price_reminder_v1": { "id": "HX48eeb4b640a6408c32457e38eb2bba2a", "approved": true },
  "landlord_repair_booked_v1": { "id": "HX114fbfa7c6031151bbc5e5de08b64ecf", "approved": true },
  "landlord_repair_finished_v1": { "id": "HX5a69e6388d775d9e3ec46cbc852e5190", "approved": true },
  "landlord_visit_day_v1": { "id": "HX1c0cc6bb3f38f2d1cac055d79cf4bdf4", "approved": true },
  "pick_day_ask_v1": { "id": "HX4b670fe0a1271dd4fd9ccca0c835a633", "approved": true },
  "credit_alarm_v1": { "id": "HX1d740930b4c12cdc71d8150d302defc5", "approved": true },
  "credit_alarm_v2": { "id": "HXc1c4364f518e0b47a790ecee5e1c0c6c", "approved": true },
  "video_request_call_v1": { "id": "HXbb547b4900e723f7e8c1a63fd2c5d78f", "approved": true },
  "service_balance_alarm_v1": { "id": "HX36c44da426e570003afb9b632e0e3ef5", "approved": true },
  "team_paperwork_ask_v1": { "id": "HXa8dd4f7df24eba676f21520211c736e4", "approved": true },
  "team_feedback_v1": { "id": "HX476e669216f583b77f23b559c3e23082", "approved": true }
}
```

```bash
node /app/dist/operator.js setting-set --business "$HANDY_BUSINESS_ID" \
  --key comms.approved_templates --value '<the JSON above on one line>'
```

- `handyman_invitation_v1` was approved by Meta as **marketing**, not utility. It still sends, at the
  marketing rate, and Meta may limit how many marketing templates a number receives; if an invitation
  does not arrive, Ben sends it again from the handyman's row.
- `credit_alarm_v2` (the low-credit alarm to the owner and Ben) was approved by Meta as utility on
  7 Dec 2026. It replaces `credit_alarm_v1`, which Meta approved as marketing and then refused to
  deliver to the owner (Twilio error 63049, every send on 7 Dec 2026). Nothing sends v1, and the
  setter still accepts its entry. Production's `comms.approved_templates` has held `credit_alarm_v2`
  since 7 Dec 2026 (the setting's version 14), and its first alarm was delivered to the owner on
  8 Dec 2026. A map without it tells nobody whose 24-hour window has shut.
- `service_balance_alarm_v1` (the Twilio or Deepgram balance is low, to the owner and Ben) is a utility
  account alert worded like `credit_alarm_v2`, submitted to Meta through Twilio's content API and
  approved by Meta as utility on 8 Dec 2026. Production's `comms.approved_templates` has held it since
  9 Dec 2026 (the setting's version 16), and a balance message on it was delivered to the owner that
  day. A map without it tells only someone whose 24-hour window is open, and the push backup still
  goes.
- `video_request_call_v1` (the call-aware video ask after a call that named the job: "thanks for the
  call just now about {{1}}...") was **submitted to Meta as utility on 7 Dec 2026** (Twilio content
  `HXbb547b4900e723f7e8c1a63fd2c5d78f`), approved by Meta as utility, and production's setting has
  held it since 8 Dec 2026. A map without it sends the approved `video_request` instead.
- `team_paperwork_ask_v1` and `team_feedback_v1` (the team skill's ask for an insurance certificate or
  Gas Safe card, and its feedback on a handyman's last jobs) were **submitted to Meta as utility on
  1 Jan 2027** (Twilio content `HXa8dd4f7df24eba676f21520211c736e4` and
  `HX476e669216f583b77f23b559c3e23082`), approved by Meta as utility, and production's
  `comms.approved_templates` has held both since 1 Jan 2027 (the setting's version 18). A map without
  them reaches only a handyman whose 24-hour window is open.
- `picks_job_alert_v1` (customer picks' WhatsApp alerts to handymen, 21 Nov 2026) is **not yet
  submitted**: the founder submits it to Meta as utility. Until it is approved and added above, the
  alerts go as the approved `handy_handyman_notice`, so they work at launch either way.
- `quote_ready_picks_v3` (the customer's quote-ready message for a quote with an instant price) is
  **approved by Meta as utility**, with its URL button (`See your quote`) on
  `<public origin>/q/{{3}}`. A map without it sends a customer outside her window the approved
  `quote_ready_link`. `quote_ready_picks_v2`, whose words offered the price, was approved as
  marketing and is no longer a purpose in code. Nor is `quote_ready_picks_v1`, so the setter refuses
  a map that names either.
- `tenant_welcome_v1` (a new tenant's welcome) is **approved by Meta as utility**. With a map without it,
  tenants' welcomes wait and none is lost.
- `landlord_repair_price_v1` (a tenant's repair price for the landlord, with a **See the price**
  button) is **approved by Meta as utility** (5 Dec 2026), and production's setting has held it since
  that day. A map without it sends a landlord outside their window
  `quote_ready_picks_v3`, with the home as its job.
- The other fourteen `landlord_` entries are a landlord's notices (repair booked, booked and paid,
  visit day, repair finished, plan payments and reminders, price reminder, tenant emergency, home
  check booked and its report; `LANDLORD_NOTICE_COPY` in
  [`landlord-notice-templates.ts`](../packages/contracts/src/landlord-notice-templates.ts)). All
  fourteen were submitted to Meta through Twilio and approved, and production's setting has held them
  since 9 Dec 2026 (the setting's version 17). A map without one sends that notice as it went before
  the templates existed ([deploy.md](deploy.md#what-is-ready-and-what-is-not)).
- `ben_missed_you_v3` (a customer who did not answer Ben's call is asked to reply or send photos,
  never to name a time for a call) is **approved by Meta as utility** (5 Dec 2026), and production's
  setting has held it since 6 Dec 2026. With a map without it, a customer outside their window who
  misses Ben's call gets no message, and Ben gets a held item instead.
  It replaces `ben_missed_you_v2` (`HXabb1376348faea78ec76afbf1d2f27ea`), which asked them to name a
  time: that one is retired, nothing sends it, and production's setting still keeps it, as the map
  above does.
- `handyman_price_arrived_v1` is retired: nothing sends it. Its approved copy stays in code so that
  messages on record still read, and the map may keep it.
- `quote_reminder_day3_v1` (the day-3 reminder of a quote nobody has booked) was approved by Meta as
  **marketing** on 1 Dec 2026 and is in the map above. Its copy is the approved text, in
  [`PROPOSED_TEMPLATES`](../packages/contracts/src/approved-templates.ts): the one space before
  "Any questions" is part of the approved body. The setter replaces the whole map, so send every
  entry above together; a shorter list removes the ones it leaves out.
- `quote_wait_update_v1` was **never submitted**. Leave it out. The one "still working on your price"
  update then goes only while the customer's window is open, which it normally is (they wrote within
  the day); out of window the update is skipped and Ben's card at 90 working minutes still appears.
- `booking_confirmation_v1` and `booking_reminder_v1` (the customer's dated booking confirmation and
  the day-before reminder) are **approved by Meta as utility**. A map without one sends that message
  by SMS to a customer outside her window.
- `week_confirm_v1` (the weekly question to a handyman about his usual days, with a **Yes** button) is
  **approved by Meta as utility**. A map without it asks only the handymen whose window is open.
- `visit_running_late_v1` (a handyman running late) is **approved by Meta as utility**. A map without
  it sends those words by SMS to a customer outside her window.
- `extra_work_ask_v1` (extra or changed work waiting for the customer's answer, with a **See the
  change** button) is **approved by Meta as utility**. A map without it sends the ask by SMS to a
  customer outside their window.
- `pick_day_ask_v1` (a paid customer with no day, whom Ben's own words cannot reach, with a **Pick
  your day** button) is **approved by Meta as utility** (5 Dec 2026), and production's
  `comms.approved_templates` has held it since 6 Dec 2026 (the setting's version 12). A map without
  it offers Ben no such message.
- `invoice_ready_v1` and `invoice_reminder_v1` are not in this map: they are 3.6 and 3.7.
- The other purposes in code (`quote_ready_link`, `quote_accepted_ack_v1`, `post_call_followup_v1`,
  `holding_line_v1`, `answer_ready_reopen_v1`, `web_enquiry_ack_context` and the rest) carry default
  ids "verified 8 October 2026" in the same file. Confirm each still shows approved in the Twilio
  account before launch; add an override to the map for any whose id differs.

## 4. Approval mode

**Can the lead agent's replies be held for Ben? Yes.** Proved end to end through the worker's desk
queue with fake providers in
[`apps/worker/src/soft-launch-approval.test.ts`](../apps/worker/src/soft-launch-approval.test.ts):
with the ladder at "a person approves" before the first lead, a customer's message produces a drafted
reply on Ben's queue and nothing reaches the customer; his approval sends exactly those words, once,
through the one gate in his name; approving with his own changes sends his words instead; a decline
sends nothing; lifting the hold lets the next reply go on its own.

### Switch it on (the founder, before step 7)

1. Sign in as the founder and open **Autonomy** (`/desk/ladder`).
2. Under each of these four actions, on the row **Every segment**, press **Hold every one for
   approval** once. The chip changes from "Auto recorded" to "Approval recorded".
   - `send_message`: every reply the agent writes.
   - `nudge`: its follow-up when a customer goes quiet.
   - `offer_call`: a reply that offers a call with Ben.
   - `business_facts`: a reply that answers from the business's facts (hours, area, guarantee).
3. Do not press the second button, **Stop for every segment**: that takes the action to "never", where
   the agent's reply is refused outright rather than drafted. If pressed by mistake, **Lift for every
   segment** undoes it.

It takes effect on the next turn; nothing restarts. `transition.not_serviceable` (closing a case as
work Handy does not do) and `quote.auto_send` already start at approval, and auto-send is off. At
approval a quiet case (still scoping, nothing quoted or paid, nothing else on Ben's desk about it)
is closed by rule; Ben is asked only when the close has something for a person to decide.

Only the founder can move a rung (`business.manage`); Ben sees the screen without the buttons.

### What Ben does

A held reply is a card on his queue (`/desk`, "Waiting on you") with the customer's message and the reply
in a box he can change.

- **Approve and send**: the words in the box go. No note is needed. Unchanged, they are the agent's;
  changed, they are his. Either way the message is recorded as approved by him.
- **Decline**: needs a one-line note. Nothing goes; he then replies himself from the thread or rings.
- A held follow-up is not sent if the customer has written since: the card stays open for him to
  decline.
- A reply that cannot go (the WhatsApp window has shut, the customer asked not to be contacted) stays
  on its card, which says why. Approving it again once that has changed sends it; a reply that may
  already have gone is never sent twice.
- A reply the agent drafted as a WhatsApp template (the customer's window had shut) goes as the
  approved copy: its words cannot be changed, so decline it to say something else.

Ben is sent one WhatsApp when a draft has waited 5 working minutes, and the owner one after 20 (gap
1, `desk.waiting_notice.*`). **While approval mode is on, the customer still waits in silence until
Ben approves**, and nothing is sent outside contact hours, so someone must be on the desk through them.

### What approval mode does not hold, and why

These are not the agent's own words, so the ladder does not see them. Each is fixed copy the founder
signed, or follows a person's own decision.

| What goes without Ben                                                                      | Sender                                                          | Why it is not held                                                                                                                                                                                                                                                                                                                                                                                                                                                            | To stop it                                                                                                      |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The quote link to the customer                                                             | `system.quote`                                                  | Under customer picks the system approves Handy's price, and no person checks it first: the captain's choice of 30 Nov 2026. A handyman's own quote is approved by him.                                                                                                                                                                                                                                                                                                        | Cannot be switched off; Ben can take the quote instead.                                                         |
| An offer, a quote to approve, or a job change, to a **handyman**                           | `system.handyman_notice`                                        | Not to a customer, and a job needs it.                                                                                                                                                                                                                                                                                                                                                                                                                                        | Cannot be switched off.                                                                                         |
| Booking confirmation, day-before reminder and job notices after the customer pays          | `system.notification`                                           | A paid job requires them.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Cannot be switched off.                                                                                         |
| The balance invoice                                                                        | `system.invoice`                                                | The bill for work done.                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Cannot be switched off.                                                                                         |
| Balance reminders (days 7, 14, 21)                                                         | `system.invoice_reminder`                                       | Fixed copy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `comms.senders.system.invoice_reminder.enabled false`                                                           |
| The missed-call text and the line after a call with Ben                                    | `system.call_bridge`                                            | Fixed copy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `comms.senders.system.call_bridge.enabled false`                                                                |
| The greeting to a bare "hello", "which job is this about?", the escalation acknowledgement | `system.case_router`                                            | Fixed copy, sent before any agent turn.                                                                                                                                                                                                                                                                                                                                                                                                                                       | `comms.senders.system.case_router.enabled false`                                                                |
| The one follow-up two hours after that greeting                                            | `system.greeting_followup`                                      | Fixed copy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `comms.senders.system.greeting_followup.enabled false`                                                          |
| The follow-ups to a quote link nobody has booked                                           | `system.quote_followup`                                         | Desk-written on WhatsApp and email within the founder's rules (7 Dec 2026), approved fixed copy (30 Nov and 1 Dec 2026) by text or if a check fails. The second reads as marketing: it goes only while `quoting.second_follow_up.enabled` is true (off until set) and, like the day-3 reminder, only to a customer offered the refusal of reminders, which no message offers yet, so the second does not go (a web form's unticked box offers it to the day-3 reminder only). | `comms.senders.system.quote_followup.enabled false`; the second alone: `quoting.second_follow_up.enabled false` |
| The day-3 reminder of that quote                                                           | `system.lead_followup`                                          | The approved marketing template, once configured. It goes only to a customer offered the refusal of reminders where the quote went: no message offers it yet, and a web form's unticked box offers it only to a customer the form made, once the enquiry is routed to the quote's job, we have replied to it (delivered) and they have written back from that address.                                                                                                        | `comms.senders.system.lead_followup.enabled false`                                                              |
| "We'll have your price over within the hour" and its one update                            | `system.quote_wait`                                             | Fixed copy, editable (`quote_wait.*`). Kept at launch (gap 4).                                                                                                                                                                                                                                                                                                                                                                                                                | `comms.senders.system.quote_wait.enabled false`                                                                 |
| The confirmation of a STOP, and of a channel preference                                    | `system.opt_out_confirmation`, `system.preference_confirmation` | Required of us.                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Cannot be switched off.                                                                                         |
| The web form's acknowledgement                                                             |                                                                 | Owned by the "web-form-reply" session.                                                                                                                                                                                                                                                                                                                                                                                                                                        |                                                                                                                 |
| Handymen's and Ben's own messages                                                          | `contractor.message`, `desk.human_reply`                        | A person's own words.                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Not applicable.                                                                                                 |

Each switch is `setting-set --key comms.senders.<sender>.enabled --value false`. Off, the gate refuses
every send from that sender. Recommended: leave them on. They are the lines that stop a caller or a
"hello" meeting silence while Ben is busy.

### Loosen it later

There are two levers, and they are independent.

1. **Lift the hold for everything** (the founder's judgement, no threshold). On Autonomy, on the
   **Every segment** row of the action, press **Lift for every segment**. It moves one rung back
   towards the action's launch level and no further. Suggested order: `business_facts` and
   `offer_call` first, then `nudge`, and `send_message` last.
2. **Keep the hold and read the numbers first.** While held, Ben's reviews on **Review**
   (`/desk/review`) feed each action's unedited rate per job category on the Autonomy screen. That is
   the evidence for lever 1. A category cannot be promoted past a business-wide hold: the hold caps
   every category until it is lifted.

After the hold is lifted the ladder protects itself: a reviewed decision that Ben rejects or marks
high severity, on an action at auto in a category, moves that action in that category back to
approval in the same moment.

To pause the agent entirely, see [Rollback](#rollback).

## 5. The founder's settings (on screen)

| #   | What                                                              | Default if untouched                                                                                                    | Without a decision                                                                                            |
| --- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 5.1 | **Price card** (`quoting.price_card`, rate card, service options) | A proposal in code, marked awaiting the founder's sign-off. The "eve-pricing" session is porting the old app's pricing. | **Go/no-go item.** Real customers would be quoted from unsigned figures.                                      |
| 5.2 | Service area (`area.coverage`), Ben co-signs                      | Nottingham (NG1 to NG16) and Derby (DE1, DE3, DE7, DE21 to DE24, DE56, DE65, DE72 to DE74), with their places           | A postcode outside those districts gets the honest no; the founder adds or trims areas, districts and places. |
| 5.3 | Deposit and pay-in-full discount                                  | 30% and 3%                                                                                                              | Those apply.                                                                                                  |
| 5.4 | Handyman's labour share, second signer                            | 50%                                                                                                                     | That applies to every payout.                                                                                 |
| 5.5 | Cancellation terms (`policy.cancellation`)                        | Free until 48 hours before, then the deposit is kept                                                                    | Those apply. Do not change them before gap 7 is fixed: the booked page prints the default.                    |
| 5.6 | Refund limit                                                      | £250 for Ben, the founder above                                                                                         | That applies.                                                                                                 |
| 5.7 | Welcome gift (`quoting.welcome_gift`)                             | **On**: one free task of up to 45 minutes for a new customer on a quote of £200 or more                                 | Gap 5.                                                                                                        |
| 5.8 | Trust claims (insured, DBS, public liability, review summary)     | Omitted from the quote page and invoice until set                                                                       | Nothing invented is shown.                                                                                    |
| 5.9 | Emergency rate                                                    | None                                                                                                                    | Emergency quoting is unavailable.                                                                             |

## 6. Handymen (Ben, on the desk)

| #   | What                                                                                                                                  | Without it                                                                                                                                                                                                                                                          | Verify                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 6.1 | Each handyman has agreed to be on the system, and to his mobile being held                                                            | Data protection: only people who agreed.                                                                                                                                                                                                                            |                                                            |
| 6.2 | Add each on **Team** (`/desk/team`, Add a handyman): name, mobile, base postcode, skills. Adding him sends his invitation.            | He is on no list, so no job can go to him.                                                                                                                                                                                                                          | He appears in the list.                                    |
| 6.3 | He opens the link and signs in with his mobile and a code                                                                             | He cannot sign in, so he cannot see his Feed, send a price or claim a job. Depends on 1.4 and, out of his WhatsApp window, on `handyman_invitation_v1`.                                                                                                             | His row shows him signed in.                               |
| 6.4 | Give him his **Handy number** from the pool on his row                                                                                | His texts and calls to customers are refused, a customer's reply cannot reach him, and each job that becomes his raises a card for Ben.                                                                                                                             | He texts a test customer from the app.                     |
| 6.5 | His working week and days off                                                                                                         | His diary has no open day unless one is typed in for him, so he cannot be booked.                                                                                                                                                                                   | The day picker on a test quote shows his days (needs 6.7). |
| 6.6 | His payee details, if payouts are to be recorded against them                                                                         | See gap 2: nobody is paid automatically.                                                                                                                                                                                                                            |                                                            |
| 6.7 | Under **Can take jobs** on his page: turn on **Approved**, set **Insured until** to the last day his certificate covers, and **Save** | He is shown no jobs. A drafted price is sent only when an approved and insured handyman covers the job's trades, accreditations and area: otherwise the job waits on a card for Ben ("There was no handyman to offer it to.") until Ben assigns a handyman from it. | His page says **Can take jobs**.                           |

## 7. Twilio numbers

Do this last (deploy.md step 10): it is the moment production starts receiving.

| #   | What                                                                                                                                          | Without it                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 7.1 | The main number and its WhatsApp sender, incoming messages: `https://my.handyservices.app/webhooks/twilio/<HANDY_BUSINESS_ID>/messages`       | No message arrives.                                                    |
| 7.2 | The main number, voice: `.../voice`; call status: `.../voice-status`                                                                          | Calls are not answered or bridged, and a missed call is never noticed. |
| 7.3 | **Every pool number**: the same three addresses (messages, voice, voice-status)                                                               | A customer's text or call to a handyman's Handy number goes nowhere.   |
| 7.4 | The addresses must be exactly these, `https` and no trailing slash: signatures are checked against the exact URL (`apps/api/src/webhooks.ts`) | Every webhook is refused as unsigned.                                  |
| 7.5 | On staging, retire the sender and give staging another number (deploy.md step 10)                                                             | Staging and production both claim the number.                          |

Message status, recording status and the call bridge's own callbacks are set by the code on each
request; nothing to configure.

## 8. Smoke test, with invented or consenting people only

One job from enquiry to paid, by the founder as the customer from a phone that is not Ben's:

1. WhatsApp the number. A draft appears on Ben's queue; nothing reaches the phone. Ben approves; the
   exact words arrive.
2. Send a photo and a voice note. Both show on the thread.
3. Scope it to a quote. A handyman gets the offer, accepts, checks and sends the quote.
4. Open the quote link, pay the deposit with a real card. The job is booked; the handyman is told.
5. Ring the number: Ben's handset rings. Do not answer once: the missed-call text arrives.
6. Complete the job in the handyman's app; the invoice arrives; pay it.
7. Refund the deposit and balance from Ben's queue. Check Stripe shows both.
8. Open `/privacy`.

## Go / no-go

Go only when every line is true.

- [ ] `main` holds this week's work and this branch, with CI green, and production was deployed from it (0.1).
- [ ] `/ready` and `/worker/ready` answer ready, and the outside uptime check has alerted once on purpose (1.14).
- [ ] The founder and Ben can sign in and see their screens (2).
- [ ] Autonomy shows "Approval recorded" on **Every segment** for `send_message`, `nudge`, `offer_call` and `business_facts` (4).
- [ ] Somebody is named to watch Ben's queue through contact hours, and knows a customer hears nothing until he approves (4, gap 1).
- [ ] The price card is signed off by the founder (5.1).
- [ ] The service area is confirmed (5.2): the default Nottingham and Derby areas, or the founder's edit.
- [ ] The templates map and both invoice templates are set, and the default-id purposes were checked in Twilio (3.5 to 3.7).
- [ ] `call.ben_e164` and `call.pool_numbers` are set, and every pool number has its three webhooks (3.2, 3.3, 7.3).
- [ ] The privacy contact is set and `/privacy` reads correctly (3.8).
- [ ] VAT status is recorded (3.9).
- [ ] At least one handyman is signed in, has a Handy number, and has received a test offer (6).
- [ ] The founder has decided how handymen are paid in the first weeks, and Ben knows the routine (gap 2).
- [ ] The OpenRouter key has a spend limit (1.11).
- [ ] The smoke test passed end to end, including the refund (8).

## Rollback

In order of reach; stop at the first that is enough.

1. **Hold more.** Autonomy, **Hold every one for approval** on any action still at auto. Next turn.
2. **Silence the agent.** `setting-set --key comms.senders.agent.desk.enabled --value false --confirm`.
   The gate refuses every send the agent makes on its own; Ben's approvals and his own replies still
   go (`desk.human_reply`), as do quotes, bookings and invoices. Or, per thread, Ben takes the thread on
   the desk and the agent is muted on it.
3. **Undo a bad release.** In Railway, redeploy the previous deployment of `api`, then `worker`, then
   `web`. A release that carried a migration cannot be undone this way: fix forward.
4. **Stop taking leads.** Point the main number's message, voice and voice-status webhooks, and
   its WhatsApp sender's callback, away from production (back to where they were before step 7).
   Production stops receiving at once. Jobs already booked stay in production: Ben finishes them from
   the desk, and money already taken is refunded only from the desk, never from the Stripe dashboard
   (a dashboard refund is not recorded on the job): his queue for a refund he chooses to give, and
   Cancel this job for a job we cannot do, which refunds what was paid at once.

Nothing here deletes data. Do not wipe or restore the production database to roll back.

## Gaps found, ranked

Fixed on this branch:

- **Approval mode could not be switched on from the screen, and could not be switched off at all.** The
  Autonomy screen showed no buttons on the business-wide row, and nothing could lift a business-wide
  hold. Both now work (`packages/desk/src/ladder.ts`, `apps/web/src/screens/OpsLadder.tsx`).
- **Ben could not change a held reply, and had to type a note for every approval.** He can now edit
  the words before sending, and approval needs no note
  (`packages/comms/src/proposed-send.ts`, `apps/api/src/actions/exceptions.ts`,
  `apps/web/src/screens/DeskExceptions.tsx`).
- **A handyman's notice carried a link with no domain when `app.public_origin` was unset.** Bootstrap
  now sets it from the host's address when nobody has (`apps/api/src/production-senders.ts`).
- **With no postcode directory, every postcode that landed raised a "nobody to offer" card**, against
  what deploy.md says. An unset directory now raises none
  (`packages/desk/src/postcode-locations.ts`).

Open, for the founder, most serious first:

1. **Ben is now told a draft is waiting.** A card that blocks a customer (a held reply, a customer
   asking for a person, a complaint) that has waited 5 working minutes inside contact hours sends Ben
   one WhatsApp at `call.ben_e164` with a link to the desk, and the owner one after 20 if
   `desk.waiting_notice.owner_e164` is set (`packages/comms/src/waiting-notice.ts`). Still to do
   before launch: set the owner's handset (step 3.11), and check on staging that both templates
   arrive on a real handset.
2. **The weekly payout run pays nobody.** No bank provider is built (`packages/money/README.md`), so
   `apps/worker/src/payout-run.ts:55` returns `no_provider`. The words are now true: the handyman's
   statement says his pay is approved and Handy pays him by bank transfer, and Ben's Owed money screen
   says payments are made by hand and points to **Record bank transfer** on the job
   (`apps/web/src/screens/DeskPayouts.tsx`, `HandymanStatements.tsx`, `DeskHandymen.tsx`). Still to
   decide: the manual routine (who transfers, on which day, and records it). When a bank client is
   built, these words need a version for a connected bank.
3. **A postcode not in the directory is now placed at its district's centre.** Decided 14 Nov 2026.
   The directory (1.13) is an environment variable and cannot hold a whole service area, so a full
   postcode it does not list is placed at the centre of its postcode district
   (`POSTCODE_DISTRICT_POINTS`, already used for a handyman's base) and offered automatically. The
   property records that the point is the district's, and the offer says "from the district". A
   district with no point still goes to Ben's unassigned queue. Still open: the points cover the
   Nottingham districts and the Derbyshire ones near them only, and a centre can be a mile or two
   from the door, so a handyman at the edge of his radius may be asked or missed wrongly.
4. **"We'll have your price over within the hour" is promised 08:00 to 20:00, seven days.** Decided
   14 Nov 2026: the founder keeps the timed promise at launch. The line is `quote_wait.line`, with one
   update at 45 working minutes and Ben's card at 90; it is not held by approval mode. If the first
   handymen cannot honour it on a Sunday evening, change the line and minutes (`quote_wait.*`) or
   switch the sender off.
5. **A welcome gift is on by default**: one free task of up to 45 minutes for a new customer on a
   quote of £200 or more (`packages/quoting/src/quote-agent-settings.ts:154`). Decision: offer it from
   day one, or switch it off (`quoting.welcome_gift`) before the first quote.
6. **A queue job that fails for good is seen only in the logs.** Only call recordings have a handler
   for it (`apps/worker/src/handlers.ts:373`); a quote link, booking notice or invoice job that
   exhausts its retries raises no card of its own. The gate's `message_unsent` card and the 90 minute
   quote-wait card catch most. The dead-letter screen exists but is not in the
   navigation (owned by "desk-tidy"). Decision: one generic card per dead job, before or after launch.
7. **The booked page prints the cancellation terms and the £15 reschedule fee as fixed text**
   (`apps/web/src/quote/Sections.tsx:655`, `apps/web/src/quote/QuotePage.tsx:472`). They match the
   default today; changing `policy.cancellation` would leave the page saying the old terms.
8. **The 12-month guarantee is fixed text on the quote page (as the Handy Guarantee) and the invoice**
   (`apps/web/src/quote/Sections.tsx`, `packages/money/src/balance.ts:268`). The Handy Guarantee's
   other promises are fixed text on the quote page too, among them tidying up, a full deposit refund
   if we cancel, and, on a business premises' quote, evening or weekend work. The cover and vetting
   claims are omitted until set. Decision: confirm the guarantee is offered. The deposit refund is
   kept by Ben's **Cancel this job** on the job page, which refunds everything paid at once
   (`packages/orchestration/src/job-cancel.ts`); a cancel the customer asks for, a lower price and a
   double payment are still refunded by hand from his queue.
9. **The legal entity can now be recorded** with the operator command `legal-entity` (step 3.10).
   The customer's invoice, the handyman's statements and the privacy notice then name it. Still open:
   the business record holds no company number or registered office, so neither is printed.
10. **A refund made in the Stripe dashboard is not recorded** (`apps/api/src/quote-page.ts:1475`).
    Operating rule: refund only from the desk, through Ben's queue or Cancel this job.
11. **No review request exists.** Nothing asks a customer for a review after a paid job.
12. **Optional variables reach no service** until named in `OPTIONAL_SHARED`
    (`deploy/railway/production/railway.ts:79`), and that file has never been planned against Railway
    (deploy.md). Affects 1.7 and 1.13.
13. **The inbound-to-booking path was never played on staging** (`data/hos-v1-staging-rehearsal/report.md`),
    and six live-provider scenarios in [cutover.md](cutover.md) are unverified. The smoke test (8) is
    the first time the whole path runs against live providers.

Owned elsewhere and not touched here: pricing defaults ("eve-pricing"), the web form's
acknowledgement ("web-form-reply"), desk navigation ("desk-tidy").

## Corrections to deploy.md

- First staff: the Clerk users must be created in the dashboard (the app offers no sign-up) and each
  needs the `handy_os.businessId` public metadata (2.1, 2.2). deploy.md says only "sign up".
- The postcode paragraph matched neither state of the code; the code now matches it.
- `app.public_origin` is set by bootstrap when unset; the `setting-set` step is a check.
