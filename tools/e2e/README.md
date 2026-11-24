Run `pnpm exec playwright install --with-deps webkit`, then `pnpm e2e:iphone`.
If another local run owns the default ports, select three unused ports for this invocation:

```sh
HANDY_E2E_WEB_PORT=4273 HANDY_E2E_API_PORT=4274 HANDY_E2E_PRODUCTION_PORT=4275 pnpm e2e:iphone
```

The ports must be distinct integers between 1024 and 65535. The fixture API, Vite proxy,
payment redirects and browser share these settings; the defaults remain 4173, 4174 and 4175.
An occupied port still fails the run, so it cannot reuse another run's fixture database.

CI runs this lane inside Playwright's own image (`mcr.microsoft.com/playwright`, tagged with the locked
`@playwright/test` version), which already holds WebKit and its system libraries, so no CI step
downloads them. When Playwright is upgraded, change the image tag in `.github/workflows/ci.yml` with it;
`tools/e2e/ci-image.test.ts` fails until they match.

A journey that stalls fails at its own 90-second timeout, naming the test; a stuck tap, wait or page
load fails sooner, naming its locator or address. The whole run stops after ten minutes.

WebKit in CI is the iPhone proof. `pnpm e2e:iphone:local` is only a local convenience for machines that cannot install WebKit's system libraries: it runs the same iPhone descriptor in Chromium, which is not Safari's engine, and CI never runs it. It uses Playwright's own Chromium (`pnpm exec playwright install chromium`), or the browser at `PLAYWRIGHT_CHROMIUM_PATH` when that is set.

This lane uses Playwright's WebKit engine and iPhone 15 device descriptor. It emulates the mobile viewport, touch input and browser engine; it is not an Apple iOS Simulator or a physical iPhone test.

The test host binds only to loopback, migrates an in-memory PGlite database, seeds both invented businesses, and uses the existing fake identity, messaging, document and payment providers. Photos and receipts go to an in-memory object store. No credentials or production database are read. The separate Vite entry is outside the production web build. One spec (`production-build.spec.ts`) instead loads the production web build itself, built and served by `vite preview` on the third port against the same fixture API, so a fault that only exists between bundled chunks fails here. The fake payment form settles the existing provider and delivers its signed deposit or balance webhook to the real API.

For manual preview, the signed-in fixture entry offers a Handyman, Ben and Owner role switcher. It
changes the fake session and returns to `/`; browser automation hides it. Customer quote and enquiry
pages stay outside that session.

Screenshots are attached at each named step. The HTML report and failure traces are uploaded by CI, including on failure. Concurrency is capped at two workers, and each spec file runs its tests in order on one worker. Each test writes to jobs no other test touches, so any one of them can run alone; the customer/visit flow runs in order within one test. Retries are off: the database is shared by every attempt, so a retry would start from the state the failed attempt left. Each invocation starts a fresh database and owns its servers; it never reuses a running application.

The customer's confirmation presents the balance through the real API, and the real payment webhook settles it: the handyman journey (`handyman-journey.spec.ts`) pays its balance that way. The older visit journey still calls a loopback-only bridge to `packages/money` (`/__e2e/present-balance`) to present its balance before the customer signs off. The worker is not hosted here: `/__e2e/journey/refresh-flex` runs the Flex suggestions queued for the handyman journey's quote as the worker's handlers run them, and nothing else consumes the queue. No state or price is fabricated to make these steps pass.

`ops-console.spec.ts` covers the remaining ops-console launch checks through the real UI and API:
metrics and its weekly trend, an eligible autonomy promotion retained on reload, a weekly payout
run reconciled to its ledger, an enquiry corrected and submitted, a handyman inbox reply and its
updated preview, and a paid customer's refund with a selected reason resolved from Ben's queue.
The promotion fixture records 100 distinct synthetic reviewed cases through the desk services.
The form uses the real channel route with fake providers; no worker or model is started.

`iphone.spec.ts` covers takeover/release ("Ben takes a thread from All jobs and the job, and marks
a held case scoped"). The payout browser check asserts the seeded real service run's visible sent
amount and ledger reconciliation; it does not execute a payout through the UI.
The enquiry's existing privacy-link check remains alongside the new submission journey.

`feed.spec.ts` opens the handymen's Feed as the preview handyman over invented posts
(`feed-fixtures.ts`: journey media, drawn tiles and the drawn test-pattern video only). The Feed is his
inbox of jobs to price or claim, and none of those posts is one (the finished jobs timed for the
guessing and the tips are parked), so it shows that he is up to date; then Ben posts a tip and takes a
post down from `/desk/feed`.

Its second test plays customer picks on that Feed through the real code, with no route stand-ins, as a
handyman of its own (`picks-fixtures.ts`: Ravi, approved by Ben, insured, plumbing and shelving, a free
diary, with Dev as a second eligible handyman; both sign in through the stub provider as `picks` and
`picksRival`). Four jobs nobody holds are drafted under `quoting.customer_picks` (on only while they are
drafted, then back off, so no other journey's quotes change), posted with `postJobToFeed` and
`startPicksClocks` well before the other posts, and exposed on `/__e2e/fixture` as `picks`: one open for
offers, two paid at Handy's price (the customer books them through the price page's `bookInstant` route and
the fake provider's signed payment webhook) and one on which both handymen have put themselves forward
through the Feed's own route. He times the parts and slides to send his quote, finds it under Work,
claims both paid jobs by sliding, drops each from `/jobs/:jobId` (both start inside 48 hours, so the
real code bars him for a week), and the quote the customer did not pick leaves his list. The one step the UI cannot make is the customer's pick:
`POST /__e2e/picks/pick` (`{ job: 'notPicked', firstName: 'Dev' }`) is a loopback-only door that calls her
price page's `bookOffer` route and the payment webhook, so the real `pickOffer` closes the other offer.
The queue is not consumed here, so no alert or notice is sent.

A fifth job is there to be looked at, not played: `picks.priced` on `/__e2e/fixture`, the three-part
job of `seedFeedJobFixture` (decking tiles, a door and a hallway floor), open for offers to both picks
handymen, with every field of its post filled (sizes, description, who supplies, not included, check on
arrival, captioned pictures). Sign in as `picks` and scroll to the oldest post to see the job card with
a whole job on it.

For a manual preview of the job cards alone, start the fixture API with `HANDY_E2E_JOBS_ONLY=1`: the
older Feed posts are left out, the picks jobs lose their labels in brackets, and the three-part job is
the newest. No journey sets it, and `/__e2e/fixture` then answers `feed: null`.
