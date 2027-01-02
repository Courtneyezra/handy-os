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

A journey that stalls fails at its own 90-second timeout, naming the test; the visit journey, about
90 seconds in CI, has 180. A stuck tap, wait or page load fails sooner, naming its locator or
address. The whole run, about 9 minutes in CI, stops after fifteen.

WebKit in CI is the iPhone proof. `pnpm e2e:iphone:local` is only a local convenience for machines that cannot install WebKit's system libraries: it runs the same iPhone descriptor in Chromium, which is not Safari's engine, and CI never runs it. It uses Playwright's own Chromium (`pnpm exec playwright install chromium`), or the browser at `PLAYWRIGHT_CHROMIUM_PATH` when that is set.

This lane uses Playwright's WebKit engine and iPhone 15 device descriptor. It emulates the mobile viewport, touch input and browser engine; it is not an Apple iOS Simulator or a physical iPhone test.

The test host binds only to loopback, migrates an in-memory PGlite database, seeds both invented businesses, and uses the existing fake identity, messaging, document and payment providers. Photos and receipts go to an in-memory object store. No credentials or production database are read. The separate Vite entry is outside the production web build. One spec (`production-build.spec.ts`) instead loads the production web build itself, built and served by `vite preview` on the third port against the same fixture API, so a fault that only exists between bundled chunks fails here. The fake payment form settles the existing provider and delivers its signed deposit or balance webhook to the real API.

For manual preview, the signed-in fixture entry offers a Handyman, Ben and Owner role switcher. It
changes the fake session and returns to `/`; browser automation hides it. Customer quote and enquiry
pages stay outside that session.

Screenshots are attached at each named step. The HTML report and failure traces are uploaded by CI, including on failure. Concurrency is capped at two workers, and each spec file runs its tests in order on one worker. Each test writes to jobs no other test touches, so any one of them can run alone; the customer/visit flow runs in order within one test. Retries are off: the database is shared by every attempt, so a retry would start from the state the failed attempt left. Each invocation starts a fresh database and owns its servers; it never reuses a running application.

The customer's confirmation presents the balance through the real API, and the real payment webhook settles it: the handyman journey (`handyman-journey.spec.ts`) pays its balance that way. The older visit journey still calls a loopback-only bridge to `packages/money` (`/__e2e/present-balance`) to present its balance before the customer signs off. The worker is not hosted here: `/__e2e/journey/refresh-flex` runs the Flex suggestions queued for the handyman journey's quote as the worker's handlers run them, and `/__e2e/extra/price` answers the extra work waiting on the visit journey's job in place of the
video reading and the quote agent, with one fixed question the first time and then one fixed drafted
line, priced through the real price writer. Extra work is recorded from a stand-in camera and recorder
(`camera.ts`), since the WebKit runner has neither. Nothing else consumes the queue. No state or price is fabricated to make these steps pass.

The host serves the landlord plan's current agreement as approved, so `landlord-offer.spec.ts` joins the plan as a landlord would once its words are approved, even while a new version waits for that approval and joining is shut in the shipped app.

`ops-console.spec.ts` covers the remaining ops-console launch checks through the real UI and API:
metrics and its weekly trend, an eligible autonomy promotion retained on reload, a weekly payout
run reconciled to its ledger, an enquiry corrected and submitted, a handyman inbox reply and its
updated preview, and a paid customer's refund with a selected reason resolved from Ben's queue.
The promotion fixture records 100 distinct synthetic reviewed cases through the desk services.
The form uses the real channel route with fake providers; no worker or model is started.

`desk-computer.spec.ts` opens the desk at computer width (1280 by 800, with a mouse): Activity's view
tabs sit inside its panel and change the view while a card is open.

`desk-cancel.spec.ts` has Ben cancel jobs from the job page at the same width, after the customer has
booked and paid each on her quote page at phone width (`cancel-fixtures.ts`): a deposit refunded at once
with the handyman's day freed and both told once, a job paid in full over £250 refunded with nothing for
the founder, a refund the provider refuses left on his queue, saying so, which he closes once he has refunded it another way, asking the provider nothing, and a job whose
handyman has set off, which is not offered and is refused. Four loopback doors stand in for what the
browser cannot see: `POST /__e2e/cancel/refunds/:jobId` has the provider refuse that job's refunds (or
take them again), `POST /__e2e/cancel/set-off/:jobId` is the handyman's On my way, `POST
/__e2e/cancel/notify/:jobId` sends the queued handyman notice as the worker does, and `GET
/__e2e/cancel/state/:jobId` reads the job, the ledger, the diary, the cards and the messages. It saves its
pictures to `HANDY_TEST_EVIDENCE` when set.

`desk-live.spec.ts` opens the desk at the same width and checks that it reads again by itself: within
seconds of a change, with no reload (the desk's live stream), and after the stream drops, within about 30
seconds (the poll). The fixture host feeds the desk's live stream from its database's own notices, and the
session cookie the stream signs in with is set by the entry. Three loopback doors drive it:
`POST /__e2e/live/poke` records one change, `POST /__e2e/live/drop` ends every open desk stream in the
run and refuses new ones with a 503 until `POST /__e2e/live/restore`.

`desk-quote.spec.ts` has Ben make a quote from New quote for an invented customer
(`desk-quote-fixtures.ts`): he has Handy draft it from the customer's message, adds a job of his own
for Handy to fill in, looks at the conversation, checks the quote, sees the message that goes with it
and sends it, through the real price writer and API. Handy's answers come from a scripted stand-in
model; no model is called.
Its second test starts quotes with no job to hand: someone new, first at a postcode outside the service
area and then inside it, and an invented past customer whose one job is finished.

`oversee.spec.ts` has Ben open Oversee (`/desk/oversee`) on his phone and turn from Work by skill to Commitments: the
commitments the fixture's sweep made from the desk's cards stand in one column, each filter shows the cards its count
says, and today's desk is still there.
The host also writes the team skill's record of every fixture handyman as the skill writes it (`team-fixtures.ts`),
so Work by skill holds a Team record; the Screen photos command photographs it open.

`operate.spec.ts` has Ben open Operate (`/desk/operate`) on his phone, take the complaint that needs a person and
record his decision in words; the card leaves the list and today's desk is still there.

`iphone.spec.ts` covers takeover/release ("Ben takes a thread on the job and releases it, and marks
a held case scoped"). The payout browser check asserts the seeded real service run's visible sent
amount and ledger reconciliation; it does not execute a payout through the UI.
The enquiry's existing privacy-link check remains alongside the new submission journey.
On the desk's top bar it checks that, with Cards, Pipeline, Team and Landlords, the vitals and
Settings, the Handy mark stays 20 pixels
square, Ben's name shows whole and the current view's highlight stays inside the bar.
`desk-computer.spec.ts` works the hub at 1280 by 800: the four views, Settings in the middle of Today
with Close, the vitals' two weeks, and the old addresses landing where their work now is.

`feed.spec.ts` opens the handymen's Feed as the preview handyman over invented posts
(`feed-fixtures.ts`: journey media, drawn tiles and the drawn test-pattern video only). None of those
posts is booked for him or up for grabs, so it shows that he is up to date; then the founder takes a post down
from `/desk/feed`, reached from the desk's Settings.

Its second test plays customer picks on that Feed through the real code, with no route stand-ins, as a
handyman of its own (`picks-fixtures.ts`: Ravi, approved by Ben, insured, plumbing and shelving, a free
diary, with Dev as a second eligible handyman; both sign in through the stub provider as `picks` and
`picksRival`). Four jobs are drafted under `quoting.customer_picks` (on only while they are drafted,
then back off, so no other journey's quotes change), posted with `postJobToFeed` and exposed on
`/__e2e/fixture` as `picks`: one not booked, which is on nobody's screen, and three paid at Handy's
price (the customer books them through the price page's `bookInstant` route and the fake provider's
signed payment webhook). One is booked on a day Dev is off, so to Ravi, and is posted before every
other post, so only being booked for him puts it first; Dev hands the other two back, so they are up for
grabs. Ravi sees the booked job leave when his time to hand it back ends, with the Feed left open (the
spec moves the app's clock on through `localStorage`'s `iphone-now`), hands it back inside that time,
claims the other two by sliding and drops each from `/jobs/:jobId` (both start inside 48 hours, so the
real code bars him for a week). The queue is not consumed here, so no alert or notice is sent.

For a manual preview of the job cards alone, start the fixture API with `HANDY_E2E_JOBS_ONLY=1`: the
other Feed posts are left out and the picks jobs lose their labels in brackets. No journey sets it, and
`/__e2e/fixture` then answers `feed: null`.
