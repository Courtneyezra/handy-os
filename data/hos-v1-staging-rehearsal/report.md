# V1 step 13 staging rehearsal

12 October 2026; updated after the 10:29–10:36 UTC live pass. **Incomplete: staging is healthy,
but the inbound-to-booking path remains unplayed.** Contractor/operator demo access now passes.
Local service and mobile Chromium checks pass. These results do not sign off the full staging
journey, Safari, Twilio delivery, live model scoping or Stripe test webhooks.

Branch: `fm/hos-v1-staging-rehearsal`. Rehearsed code base:
`4c955e66355d304ddf980db1cd83d33469ded478`, also GitHub main at inspection time.

## Step results

| Step                                                 | Staging result                                            | Evidence available in this worktree                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Current main deployed                                | **FAIL: deployment record lags main; runtime unverified** | Latest GitHub Railway deployment is `6970209407`, SHA `f1f820a1f8f4483bff68cf55b908f90988d9c50c`, successful at 9 October 20:22:07 UTC. No subsequent deployment appears in the repository deployment list. This does not establish the SHA of each running service.                                                                                                                                                            |
| Demo handyman profile and availability               | **PARTIAL: live profile exists; details unverified**      | Live desk API identifies the demo contractor as onboarded; its read contract does not expose skills, radius or standing availability. **PASS locally:** staging seed tests create skills, Nottingham base, 30-mile radius and Monday–Friday availability; repeat without new events; preserve later edits; offer common Nottingham/Derby work; reject regulated work and cross-business lookup.                                 |
| Fresh inbound → scope → priced draft → match → offer | **BLOCKED: confirmed allowlisted sender unavailable**     | **PASS locally:** fresh-to-paid service test receives a signed invented WhatsApp enquiry and retry through the production webhook, runs scripted worker intake, and creates a fresh property/job/quote and offer. External providers and models are fakes.                                                                                                                                                                      |
| New handyman Work / offer / quote approval           | **FAIL new UI: live nav lacks Messages; no offers**       | Live contractor login and Work API pass; every Work group is empty, and navigation contains Work/Today only. **PASS locally:** iPhone Chromium journey opens an offer from Work, accepts it, checks assumptions/exclusions, edits time/material controls and sends an approved quote. Work/Today/Messages navigation is present. The UI journey uses separate offer and draft fixtures; it is not one fresh inbound UI journey. |
| Customer dates / deposit / booking                   | **BLOCKED: no staging quote link**                        | **PASS locally:** customer mobile journey chooses date and morning slot, pays with the fake provider and sees the booking. The fresh-to-paid service test proves the same new enquiry through offer approval, quote delivery, signed deposit webhook and booking. Stripe Checkout and its configured test webhook remain unverified.                                                                                            |
| Dual sign-off / invoice / balance                    | **BLOCKED on staging**                                    | **PASS locally:** no balance link after handyman sign-off alone; customer sign-off exposes invoice and balance. Mobile fixture uses its documented loopback balance bridge and fake provider. Fresh-to-paid test uses production API/payment routes through balance settlement, Ben sign-off and verified manual payout recording. No bank payment was made.                                                                    |
| iPhone Safari / WebKit                               | **BLOCKED by host libraries; physical iPhone untested**   | WebKit's three tests fail at browser launch, before application assertions. **PASS fallback:** all three iPhone Chromium journeys pass with the iPhone 15 descriptor. This is Chromium emulation, not Safari.                                                                                                                                                                                                                   |

## Deployment and access evidence

Live app: [staging web](https://web-staging-7c96.up.railway.app).
Public form: [staging enquiry](https://web-staging-7c96.up.railway.app/enquire/3e5470e6-bda3-41b1-a352-ad194decbc0c).
Business: `3e5470e6-bda3-41b1-a352-ad194decbc0c` (supplied by firstmate).

At 10:29 UTC, [readiness](evidence/staging-ready.txt) and [health](evidence/staging-health.txt)
both return 200. [Unauthenticated private access](evidence/staging-private-route.txt) returns 401. The mobile public form and development Clerk sign-in load. The following checks used
the explicitly authorized private credential file after firstmate supplied its corrected path;
no credentials, tester identifiers or staging rows were saved in the report.

| Live check                     | Result                                                                                                                                                                                                                           |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contractor development login   | Clerk sign-in completes; `/v1/me` returns 200 with contractor role.                                                                                                                                                              |
| Handyman Work                  | `/v1/handyman/work` returns 200; offers, quotes to approve, quoted, booked and completed groups all empty. Navigation shows Work and Today; Messages is missing from the deployed UI.                                            |
| Operator development login     | Clerk sign-in completes; `/v1/me` returns 200 with operator role.                                                                                                                                                                |
| Desk handyman read             | `/v1/desk/handymen` returns 200 and one onboarded invented demo contractor. Identity/insurance documents are not on file; no regulated credentials are assumed.                                                                  |
| Desk jobs read                 | `/v1/desk/jobs` returns 200 with one existing job. No existing job was changed or exported.                                                                                                                                      |
| Owner development login        | Clerk sign-in completes, but Handy `/v1/me` and `/v1/founder` return 401. Owner application access remains unresolved; a login-link/config issue is possible but unproven.                                                       |
| New inbound / match / book-pay | Not submitted: no confirmed `STAGING_ALLOWED_PHONES` / `STAGING_ALLOWED_EMAILS` sender is provided. These keys are absent from the supplied credential file. No identifier was guessed and no provider send or payment was made. |

The credential file's demo subjects were resolved only for login, with development key prefix,
`+clerk_test` identity and business metadata checks. Clerk's normal Device Trust challenge was
completed using its documented development test email code; no authentication bypass or
identity-provider configuration change was used. See [test email documentation](https://clerk.com/docs/guides/development/testing/test-emails-and-phones)
and [Device Trust documentation](https://clerk.com/docs/guides/secure/device-trust).
All three demo sessions were signed out and the isolated browser stopped after the pass.

The earlier private setup directory had no `staging.env`; firstmate then authorized the corrected
file under `/home/fleet-max/work/handy-os-env`. Only the allowed Clerk/demo login operations
and staging-origin API probes used it. Its database, payment and messaging credentials were
not used. No Railway owner authentication was supplied, and the repository has no deployment
workflow. Pushing to main to force deployment is prohibited. Therefore no redeploy was attempted.
[Fresh main evidence](evidence/main-1029.txt) and [fresh deployment evidence](evidence/deployments-1029.txt)
confirm the same recorded SHA lag. The running API/worker commit ids remain unverified; the
missing live Messages navigation independently demonstrates that the web surface lacks the
delivered UI change.

Remaining live gaps: confirmed allowlisted enquiry sender; deployment of current main through
an authenticated owner; runtime skills/radius/availability verification through a supported
staging shell; owner application's 401; and Stripe test-mode checkout/webhook validation once
there is an approved quote. These do not block shipping the local port fix under firstmate's
latest instruction. The historic access attempts below retain the sequence of evidence.

### Initial inspection, 05:15 UTC

Railway project: [staging environment](https://railway.com/project/7de6e4a1-694d-4f67-8546-c9ac1571a95d?environmentId=af81706a-ed06-4811-9ed5-27ab8d1eb1cf).
GitHub evidence: [deployment list](https://api.github.com/repos/Courtneyezra/handy-os/deployments),
[latest deployment statuses](https://api.github.com/repos/Courtneyezra/handy-os/deployments/6970209407/statuses),
[inspected main](https://github.com/Courtneyezra/handy-os/commit/4c955e66355d304ddf980db1cd83d33469ded478).
Filtered snapshots are [deployments.txt](evidence/deployments.txt) and [main.txt](evidence/main.txt).

The isolated `chrome-devtools-axi` session opens Railway to a Login button and an inaccessible
project page; [screenshot](evidence/railway-access.png). At initial inspection Railway CLI was absent from PATH.
This shell has no Railway, staging database, Clerk, Twilio, Stripe or model environment variables.
Repository Actions variables are empty. The deployment statuses link to the Railway dashboard,
not the application domain. The staging web URL was then unknown; firstmate later supplied it.
No redeploy, seed execution, database query, staging enquiry, provider send or payment was attempted.

### Retry after reported invoice clearance

At approximately 05:26 UTC, firstmate relayed the instruction to retry after the reported unpaid
invoice issue cleared. The project still presents Login and an inaccessible page in the isolated
browser session; [retry screenshot](evidence/railway-access-retry.png). Installed Railway CLI
5.64.2 only under ignored `eval-results/railway-cli`, with its package cache also inside this
worktree. Its `railway whoami` returned `Unauthorized. Please login with railway login` (exit 1).
No Railway or staging credential environment variable is available. Re-read GitHub main and
deployments: main is still `4c955e66355d304ddf980db1cd83d33469ded478`; the latest deployment
record is still the 9 October `f1f820a1f8f4483bff68cf55b908f90988d9c50c` deployment.

The remaining immediate blocker is **authenticated Railway access**, independently of billing
status. This worker needs an authorized Railway session or securely supplied token. The staging
application origin, each running service SHA and deployed seed state cannot be discovered from
the inaccessible project. Clerk demo session and allowlisted inbound tester access remain
unavailable here; Stripe's deployed configuration cannot yet be inspected. No further login
attempts, deployment changes or provider actions were made. This repeated access blocker is
reported to firstmate as `staging-auth`; live rehearsal and no-mistakes shipping remain pending.

The existing safe release procedure is [docs/staging.md](../../docs/staging.md): deploy API
with migration/bootstrap first, wait for readiness, then deploy the single worker, then web.
The staging API pre-deploy override must also run `node dist/staging-seed.js`. Its current
override cannot be verified without project access. Independent automatic worker deployments
must remain disabled. Deployment lag needs resolution before founder follow-up can exercise
the new UI. Do not substitute a source upload from this unvalidated feature branch for main.

## Missing access and configuration to resume

This was the initial access checklist. The origin and contractor/operator demo login are now
resolved as recorded above. Remaining values are unavailable to this worker, **not confirmed
absent on the deployed services**:

1. Authenticated access to the named Railway staging project, through an existing authorized
   session or securely supplied CLI credentials. Confirm each service's running SHA and deploy
   current main in API → worker → web order using the existing procedure.
2. The existing staging web origin (`SITE_ADDRESS`), business (`HANDY_BUSINESS_ID`), and access
   to the configured staging API shell. Verify `HANDY_HOST=staging`,
   `HANDY_STAGING_DATABASE_HOST`, and the seed override before running the guarded seed.
3. Development Clerk demo login access. Verify `STAGING_CLERK_OWNER_SUBJECT`,
   `STAGING_CLERK_OPERATOR_SUBJECT`, `STAGING_CLERK_CONTRACTOR_SUBJECT` and each demo user's
   `publicMetadata.handy_os.businessId`. No authentication bypass is proposed.
4. The existing staging inbound WhatsApp number/config (`TWILIO_FROM_NUMBER` and signed
   webhook), with an approved sender in `STAGING_ALLOWED_PHONES`; for web intake, use only
   the already approved identifiers in `STAGING_ALLOWED_PHONES` / `STAGING_ALLOWED_EMAILS`.
   Keep consenting tester identifiers and credentials out of this repository and screenshots.
5. Verify the deployed `STRIPE_SECRET_KEY` is test-mode, `STRIPE_WEBHOOK_SECRET` targets the
   staging payment route, and the model route has its authorized low budget before provider
   rehearsal. No new credentials, contacts or provider accounts were invented.

Once access is supplied, inspect the demo profile and actual diary without exporting staging
records. Existing profile/day edits are preserved by the seed, so do not assume a repeat seed
repairs an intentionally changed radius or inactive day. Submit an invented ordinary job with
an invented Nottingham-area property and a common skill, retain the fresh job's ids privately,
observe scope and pricing, confirm a matcher offer, accept as the demo handyman, approve/send
the quote, then use its customer link for dates and Stripe test deposit. Continue to dual
sign-off only with invented evidence. Confirm before acceptance calls reach Ben and after
acceptance the assigned handyman; test real call legs only with consenting allowlisted testers.
Use Safari on the HTTPS origin for the founder pass. No wipe is needed to resume.

## Blocker fixed in this branch

The first `pnpm e2e:iphone` failed because `127.0.0.1:4174/__e2e/fixture` was already served by
another process. The suite correctly refused to reuse it. No existing process was stopped.

Add `HANDY_E2E_WEB_PORT` and `HANDY_E2E_API_PORT`, defaulting to 4173/4174, through a shared
loopback-address module. Playwright readiness URLs, Vite proxy, fixture listener, payment
redirects and browser base URL now agree. Distinct ports in 1024–65535 are required; existing
servers still cannot be reused. Documented in [tools/e2e/README.md](../../tools/e2e/README.md).
The isolated run on 4273/4274 starts and completes the full Chromium suite.

Existing seed/media fix: [merged change](https://github.com/Courtneyezra/handy-os/pull/64).
It is already in this base; no additional seed or product defect was reproduced locally.
**New fix PR: pending firstmate's no-mistakes handoff; nothing pushed or merged.**

## Verification and screenshots

- `VITEST_MAX_WORKERS=2 pnpm exec vitest run apps/api/src/staging-seed.test.ts tools/v1/fresh-to-paid.test.ts --maxWorkers=2`: **7 tests passed**, [log](evidence/service-checks.log).
- Changed TypeScript files: ESLint and Prettier **passed**. Workspace `pnpm typecheck`: **passed**, [log](evidence/typecheck.log).
- Default `pnpm e2e:iphone`: refused occupied API port, [log](evidence/iphone-webkit.log).
- `VITEST_MAX_WORKERS=2 HANDY_E2E_WEB_PORT=4273 HANDY_E2E_API_PORT=4274 pnpm e2e:iphone`: host starts; WebKit dependencies missing, [log](evidence/iphone-webkit-isolated.log). Includes the exact missing-library list, beginning with `libgtk-4.so.1`, `libgraphene-1.0.so.0` and `libevent-2.1.so.7`. No shared system packages were installed.
- `VITEST_MAX_WORKERS=2 HANDY_E2E_WEB_PORT=4273 HANDY_E2E_API_PORT=4274 PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/google-chrome pnpm e2e:iphone:local`: **3 journeys passed**, [log](evidence/iphone-chromium.log).

Saved screenshots below use invented local fixtures and Chromium iPhone emulation. They are
selected copies of the Playwright report attachments; the full HTML report remains in ignored
`playwright-report/index.html` in this worktree. They do not contain staging records or tester
identifiers.

| Screen                                     | Screenshot                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| Offer and Work/Today/Messages navigation   | [handyman-offer.png](evidence/handyman-offer.png)                               |
| Assumptions, exclusions, pay and materials | [handyman-check-quote.png](evidence/handyman-check-quote.png)                   |
| Quote approved                             | [handyman-quote-approved.png](evidence/handyman-quote-approved.png)             |
| Customer quote                             | [01-customer-quote.png](evidence/01-customer-quote.png)                         |
| Deposit booked                             | [03-customer-deposit-booked.png](evidence/03-customer-deposit-booked.png)       |
| Handyman sign-off waiting on customer      | [11-handyman-finished.png](evidence/11-handyman-finished.png)                   |
| Customer sign-off exposes invoice          | [customer-signed-invoice-ready.png](evidence/customer-signed-invoice-ready.png) |

Additional live screenshots contain only an empty form, sign-in screen without identifiers,
and the invented demo contractor's empty Work view:

- [Staging development sign-in](evidence/staging-clerk-signin.png)
- [Staging enquiry form](evidence/staging-enquiry-empty.png)
- [Staging handyman Work without Messages](evidence/staging-handyman-work-empty.png)

No real customer data, staging record export, production credentials or production money were
used. No Herdr command or fleet lifecycle action was needed for these checks. The full live
rehearsal remains open; the port fix and report are ready for no-mistakes shipping.
