Run `pnpm exec playwright install --with-deps webkit`, then `pnpm e2e:iphone`.
If another local run owns the default ports, select two unused ports for this invocation:

```sh
HANDY_E2E_WEB_PORT=4273 HANDY_E2E_API_PORT=4274 pnpm e2e:iphone
```

Both ports must be distinct integers between 1024 and 65535. The fixture API, Vite proxy,
payment redirects and browser share these settings; the defaults remain 4173 and 4174.
An occupied port still fails the run, so it cannot reuse another run's fixture database.

CI runs this lane inside Playwright's own image (`mcr.microsoft.com/playwright`, tagged with the locked
`@playwright/test` version), which already holds WebKit and its system libraries, so no CI step
downloads them. When Playwright is upgraded, change the image tag in `.github/workflows/ci.yml` with it;
`tools/e2e/ci-image.test.ts` fails until they match.

A journey that stalls fails at its own 90-second timeout, naming the test; a stuck tap, wait or page
load fails sooner, naming its locator or address. The whole run stops after ten minutes.

WebKit in CI is the iPhone proof. `pnpm e2e:iphone:local` is only a local convenience for machines that cannot install WebKit's system libraries: it runs the same iPhone descriptor in Chromium, which is not Safari's engine, and CI never runs it. It uses Playwright's own Chromium (`pnpm exec playwright install chromium`), or the browser at `PLAYWRIGHT_CHROMIUM_PATH` when that is set.

This lane uses Playwright's WebKit engine and iPhone 15 device descriptor. It emulates the mobile viewport, touch input and browser engine; it is not an Apple iOS Simulator or a physical iPhone test.

The test host binds only to loopback, migrates an in-memory PGlite database, seeds both invented businesses, and uses the existing fake identity, messaging, document and payment providers. Photos and receipts go to an in-memory object store. No credentials or production database are read. The separate Vite entry is outside the production web build. The fake payment form settles the existing provider and delivers its signed deposit webhook to the real API.

For manual preview, the signed-in fixture entry offers a Handyman, Ben and Owner role switcher. It
changes the fake session and returns to `/`; browser automation hides it. Customer quote and enquiry
pages stay outside that session.

Screenshots are attached at each named step. The HTML report and failure traces are uploaded by CI, including on failure. Concurrency is capped at two workers, but the one spec file runs its tests in order on one worker. Each test writes to jobs no other test touches, so any one of them can run alone; the customer/visit flow runs in order within one test. Retries are off: the database is shared by every attempt, so a retry would start from the state the failed attempt left. Each invocation starts a fresh database and owns its servers; it never reuses a running application.

V1 gaps exposed by this lane: finishing the job does not yet host the money service that prepares its balance, and the payment webhook handles checkout deposits rather than balance settlement. The test explicitly calls a loopback-only worker bridge to `packages/money` to present the balance, and its fake provider calls the existing balance settlement service. These are service integration coverage, not proof of a production worker or balance webhook. The browser still taps the real balance link and fake provider form, and reads back the real ledger result. No state or price is fabricated to make these steps pass. Those missing production integrations need their own delivery lane.
