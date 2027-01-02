# apps/website

The public website, `handyservices.app`: the home page, the city landing pages, the service and suburb
pages, the recruiting pages and the privacy page. It is plain HTML written at build time
(`pnpm --filter @handy-os/website build [folder]`, `src/build.ts`), with no sign-in, and no script except
the enquiry form, the landlord offer form (it posts to the API and reads the count of founding homes left; the offer page's own script, `src/landing/offer-client.tsx`, reads the same count for its badge and phone bar), the showcase and cancellation-terms readers of the public read, and PostHog's visit counting.

It imports only `@handy-os/contracts`, for the form routes and the figures a page states from it.

## The city pages and the landlord offer page

`/nottingham` and `/derby` keep the old app's landing layout. The desktop form requests a callback;
the multi-job prices and the read-only quote extract are examples, not bookable offers. They and the landlord
offer page at `/landlords` are the parts built from React and Tailwind (`src/landing`): `src/pages/city-landing.ts` draws them into the HTML at build
time, and one script takes them over in the browser for the form, the tabs, the carousel and the videos.
Their pictures, fonts and script are served from `/assets`. The number, the brand, the form and the review
figures come from the same places as on every other page.

`/landlords` (the old `/property-managers` forwards there) is drawn from the same components and
build, with its own sections (`src/landing/offer-sections.tsx`) and its own script. Its words are in
`src/content/property-managers.ts` and its figures are the plan's, from `@handy-os/contracts`. Its join
form and footer are plain HTML after the part the script takes over (`src/pages/landlord-offer.ts`).
Its only WhatsApp link is the form's confirm step, whose `Join Handy` message is answered without the
AI desk, which knows nothing of the plan; any other message there reaches the desk. The step offers a
code to scan on a computer, a texted link instead, and carries on into the app once confirmed.

## The tree surgeon pages

`/tree-surgeon` and a page for each of 16 towns (`/tree-surgeon/west-bridgford` and the rest, `TREE_TOWNS` in
`src/content/tree-work.ts`) are written at every build. `ROLLOUT.TREE_PUBLISHED` in `src/seo/rollout.ts` is the one switch, now on: it
controls discovery: the sitemap lists all 17 URLs, `llms.txt` and `llms-full.txt` list the landing page only,
and the landing page is linked from the home page's services block and the Nottingham landing page's service list.
Off, they are `noindex,follow` and unlisted, though still reachable by address. Whether a page is indexed also
depends on the site being indexable and, for a town page, on its thin-content guard. While on, the shared
insurance, guarantee and vetting lines in the crawler exports are labelled handyman service information; the tree pages state nothing about tree cover.

The landing page is drawn from the same parts and build as `/landlords` with its own sections
(`src/landing/tree-sections.tsx`) and script, and its words are in `src/content/tree-work.ts`. The town pages are
drawn by the SEO renderer (`src/seo/tree-town.ts`) in the landing page's stylesheet, and each names the council
that keeps its protected-tree records and whether those are checked on its map or by asking. No tree page types
a price, a rate or the guarantee. `TREE_CLAIMS` holds the team and insurance claims, empty until their papers
(certificates, cover schedule, waste carrier registration) are in hand; an empty claim is left off every page.

The form and every WhatsApp link mark the enquiry as tree work by starting its message with `Tree work: `
(`TREE_ENQUIRY_PREFIX`), which is what the desk can read; the visit counter groups the page under `tree-surgeon`.

## One source for the facts

No number, trading name or address is typed in a page. `src/config.ts` reads them from the
deployment's variables and the build stops when one is missing:

| Variable                 | Is                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `WEBSITE_ADDRESS`        | the website's own address                                                                                                     |
| `SITE_ADDRESS`           | the app's address (sign-in and quote links)                                                                                   |
| `WEBSITE_BRAND_NAME`     | the trading name (`HANDY_BUSINESS_TRADING_NAME`)                                                                              |
| `WEBSITE_STREET_ADDRESS` | the street address the Business Profile shows, `street, area, postcode`: the business data's `streetAddress` and `postalCode` |
| `WEBSITE_PROFILE_URL`    | optional: the Business Profile's Maps link, in the business data's `sameAs`                                                   |
| `WEBSITE_INSTAGRAM_URL`  | optional: the Instagram account, in `sameAs`                                                                                  |
| `WEBSITE_MAIN_NUMBER`    | the main number in E.164 (`TWILIO_FROM_NUMBER`)                                                                               |
| `WEBSITE_BUSINESS_ID`    | the business the form joins (`HANDY_BUSINESS_ID`)                                                                             |
| `WEBSITE_POSTHOG_KEY`    | PostHog's public key; unset, nothing is counted                                                                               |
| `WEBSITE_POSTHOG_HOST`   | PostHog's ingestion host (default `https://eu.i.posthog.com`, PostHog Cloud EU in Frankfurt)                                  |

A new brand domain is a change of these variables, not of pages.

The guarantee runs for the quote page's months (`QUOTE_GUARANTEE_MONTHS` in `@handy-os/contracts`,
ruling 140). `src/facts.ts` reads them from there; the city and offer pages' script does not bundle the
contracts, so it carries the same months in `src/landing/guarantee.ts`, and `src/guarantee.test.ts`
fails when any built page or script states another guarantee period.

## How it is served

`deploy/railway/web.mjs` serves the build (`/srv/site`) to `WEBSITE_ADDRESS` and the app to every
other address. From the website's address only the enquiry form route (`/v1/forms/…`), the landlord offer form
and its count (`/public/v1/landlord-offer/…`), the public
gallery read (`/public/v1/showcase/…`) and the seasonal offer read (`/public/v1/offer/…`) reach the API. Old customer-link paths (`/quote`, `/pay`,
`/admin`, the old shop and the rest, listed in `src/routes.ts`) pass to the old app on
`WEBSITE_LEGACY_ORIGIN` (default `www.<WEBSITE_ADDRESS>`) with the path and query kept. Retired pages
forward to the home page or the page that replaced them. The earlier addresses of live pages, `/property-managers`
(now `/landlords`) and `/video-instant` (now `/video-quote`), forward with the query kept, so a search engine
drops the old address and an ad's campaign tags still reach the page.

## Page tests

The home page, each city page and each service page in a city can be tested: two versions of the page
(`standard`, and `price-first`, whose opening leads with the fixed price; the words are in
`src/content/page-tests.ts`), both written at build time. The standard page is the file at the page's
address; the price-first page is a file under `_v/price-first/`, which the build lists in `_routes.json`
(`pageTests`) and the web service sends in its place. The founder starts, stops and locks a test on the
who-books screen (`quoting.website_tests`); the service reads which tests run from the API's public read
about once a minute, so no new build is needed. A visitor in a running test is drawn once by the share and keeps
the version in a first-party cookie (`hs_pt_<test>`, 90 days). A stopped test, an unreadable API, a bot, a
browser that sends Global Privacy Control or Do Not Track, and a visitor with no cookie while the test
is off are all shown the standard page, untagged. Both versions have the one canonical address and
the same indexing, and the folder of built versions is closed in `robots.txt` and never served by address.
That describes the built path: the home page, city pages and code-built service pages, placed from the public
read. A page drawn from a page record is placed differently: its version B is the held revision, and both
the test (its state, share and locked version) and the revision come from the one private snapshot the records
arrive in, never from the public read, so a locked test shows its winner, a running one places by its share,
and until the snapshot is confirmed after a verdict nobody is placed (see Page records). Only a trade in a city
is tested; when no revision is eligible for it (none held, or none drawable, or approved after the test's start)
version B is the same record with the price-first opening, as on a built page.

A tested page carries `<meta name="hs-page-version">`: empty on the standard page, which the service
fills in (`home-standard`) only for a visitor it placed in a running test, and set on the price-first
page. The first-touch script keeps it with the first page, so the version rides the enquiry (form or
WhatsApp reference) onto the party and the job, and PostHog adds it to each event as `page_test_version`
(live site only). While a seasonal offer is live the city page's hero is the offer's, so a city test
shows no difference in that hero until the offer ends.

## Page records

An approved page draft from the Handy agent is a page record (`page_records`, in the API): the fields of
a code-built service page for a trade in a city or in one suburb, in the founder's own words. New kinds of
page stay code. The build writes the renderer (`src/seo/record-render.ts`) as a server bundle,
`_server/records.mjs`, beside the pages; the web service never serves it. The service reads the
published records from the API's private read (`/internal/v1/website-pages/<business>`, which the app's address
and the website's never forward, so a held revision's words reach no one but the service) about once a
minute, keeps the last copy that came back when the API does not answer, and draws a record at its address
through the same assembly as a code page (`renderServiceCity` and `renderJobSuburb`, with the record's words
in the code page's layout, facts from `facts.ts` through tokens, quote links, attribution tags and PostHog on the
live site only). The prices come from the code page of that trade; a trade with no code page links only to pages
that are built. A record on a code page's path replaces it while it is published. Unpublish and
approve, sent through the web service, reset its list and its crawler files at once, and a page a record can
replace is sent with `max-age=0, must-revalidate`, so a cache in front shows Unpublish within a request;
another replica of the service learns within the minute. Unpublish removes that record, by its id, from the last
good copy and from every read that began before it, so an API that then does not answer cannot bring the page
back, and every other page stays. A save of the page tests on the who-books screen resets the same lists. The sitemap, `llms.txt` and `llms-full.txt` list
the published records over the built ones, once. A trade in a suburb with its own words is indexable (unless
the deployment is set not to be indexed), while code-built suburb pages stay noindex. A page whose own words are thin
(fewer than the minimum words or different words, or FAQ items, counting only tokens with a letter or digit) is
refused when drafted and when approved, and is never drawn. A city the website does not list
(`PAGE_CITY_SLUGS` in `@handy-os/contracts`, which a test keeps equal to `SEO_CITIES`) or a trade or place that
cannot be written as an address is refused at save, change, approve and preview alike.

A founder's preview of a draft is a signed link (`/_preview/<token>`) that expires after 48 hours,
is noindex, is never cached, carries no PostHog or attribution script and sends no referrer; an expired or
unreadable link gets a bare 404 with the same headers and no script. When the founder previews words they have
not saved, the API keeps them in the draft's row until the link expires and the link carries only their short name, so
every valid edit can be previewed; a newer preview of the draft replaces the kept words, and the copy is deleted when the link expires (a queued job `growth.preview_clear` at that moment, with no other write needed) or the draft is answered. A suburb record's page links the city's service pages, which every build writes, whether or not the website's content lists that suburb. The API's trace export hides the link's token as it does a quote's.

A revision approved beside a live trade-in-a-city page is held as version B of the `service` page test
and shown to visitors the test in the records' own snapshot places in `price-first` (a running test by its share,
a locked test to its locked version), which only the who-books screen starts: while
the service test is running or locked, approving such a revision is refused (`page_test_running`) so a version B
that is being measured is never swapped. The private read carries when the test now in force was started and when
each revision was approved, and the service shows a revision only when it was approved before that start, in the
same read, so one approved after a stop waits for the next start. A suburb has no page test, so its new approval replaces the live record.

## Reviews

No rating, review count or review link is written into a page. The pages that carry the showcase slot read them, with the reviews, gallery, team and videos, from the public read of the quote page's settings, and show them only while set (`src/pages/showcase.ts`).

## Visit counting

PostHog counts every page of this website with no banner, sets no cookie for counting (a random number in the tab's session storage tells one visit from another) and records no session. The website sends each page view itself, as one request to PostHog Cloud EU's capture address from its own hashed `/assets/visits-*.js`: no PostHog library, no queue, no retry, so nothing is loaded from PostHog's servers and a request that fails is gone (`src/visits.ts`, proved by `src/visits.test.ts` and, in a real browser, by `pnpm e2e:website-visits`). A page view is built from an allowlist: the page's own address (from its canonical link, never the address typed), the site the visitor came from and the tab's number; no campaign, entry-address or set-once field exists to leave. A page that does not exist is counted under `/404`. The choice is read again immediately before each send. It is not loaded for a visitor who chose "Stop counting my visits" in the footer or on the privacy page, or who sends Global Privacy Control or Do Not Track; the choice is one cookie, `hs_visits_off`, kept for a year; a choice the old website kept in local storage under the same name is written as the cookie and the visitor stays out. The quote page, the customer pages and the app count nothing. The project is on PostHog Cloud EU in Frankfurt. It is on the processor register. The statistics exemption it relies on
(Data (Use and Access) Act 2025) is for the founder's adviser to confirm before the key is set.

## Not here

The old shop, the instant-price page and the video upload page are not built. The video pages hand
over to WhatsApp until the upload piece is built.

## Where the pages came from

[docs/website-provenance.md](../../docs/website-provenance.md).
