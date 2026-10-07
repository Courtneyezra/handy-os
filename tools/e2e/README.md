Run `pnpm exec playwright install --with-deps webkit`, then `pnpm e2e:iphone`.
For local iteration on this worker, `pnpm e2e:iphone:local` uses `/usr/bin/google-chrome` with the same iPhone descriptor. The Ubuntu CI job proves WebKit.

This lane uses Playwright's WebKit engine and iPhone 15 device descriptor. It emulates the mobile viewport, touch input and browser engine; it is not an Apple iOS Simulator or a physical iPhone test.

The test host binds only to loopback, migrates an in-memory PGlite database, seeds both invented businesses, and uses the existing fake identity, messaging, document and payment providers. No credentials or production database are read. The separate Vite entry is outside the production web build. The fake payment form settles the existing provider and delivers its signed deposit webhook to the real API.

Screenshots are attached at each named step. The HTML report and failure traces are uploaded by CI, including on failure. Concurrency is capped at two workers. Tests mutate distinct jobs; the customer/visit flow runs in order within one test. Each invocation starts a fresh database and owns its servers; it never reuses a running application.

V1 gaps exposed by this lane: finishing the job does not yet host the money service that prepares its balance, and the payment webhook handles checkout deposits rather than balance settlement. The test explicitly calls a loopback-only worker bridge to `packages/money` to present the balance, and its fake provider calls the existing balance settlement service. These are service integration coverage, not proof of a production worker or balance webhook. The browser still taps the real balance link and fake provider form, and reads back the real ledger result. No state or price is fabricated to make these steps pass. Those missing production integrations need their own delivery lane.
