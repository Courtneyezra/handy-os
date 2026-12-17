# apps/website

The public website, `handyservices.app`: the home page, the city landing pages, the service and suburb
pages, the recruiting pages and the privacy page. It is plain HTML written at build time
(`pnpm --filter @handy-os/website build [folder]`, `src/build.ts`), with no sign-in, and no script except
the enquiry form, the landlord offer form (it posts to the API and reads the count of founding homes left; the offer page's own script, `src/landing/offer-client.tsx`, reads the same count for its badge and phone bar), the showcase and cancellation-terms readers of the public read, and PostHog's visit counting.

It imports only `@handy-os/contracts`, for the form routes and the figures a page states from it.

## The city pages and the landlord offer page

`/nottingham` and `/derby` are the old app's landing pages, kept as they looked. They and the landlord
offer page at `/landlords` are the parts built from React and Tailwind (`src/landing`): `src/pages/city-landing.ts` draws them into the HTML at build
time, and one script takes them over in the browser for the form, the tabs, the carousel and the videos.
Their pictures, fonts and script are served from `/assets`. The number, the brand, the form and the review
figures come from the same places as on every other page.

`/landlords` (and the old `/property-managers`, the same page) is drawn from the same components and
build, with its own sections (`src/landing/offer-sections.tsx`) and its own script. Its words are in
`src/content/property-managers.ts` and its figures are the plan's, from `@handy-os/contracts`. Its join
form and footer are plain HTML after the part the script takes over (`src/pages/landlord-offer.ts`).
Its only WhatsApp link is the form's confirm step, whose `Join Handy` message is answered without the
AI desk, which knows nothing of the plan; any other message there reaches the desk. The step offers a
code to scan on a computer, a texted link instead, and carries on into the app once confirmed.

## One source for the facts

No number, trading name or address is typed in a page. `src/config.ts` reads them from the
deployment's variables and the build stops when one is missing:

| Variable               | Is                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------- |
| `WEBSITE_ADDRESS`      | the website's own address                                                                    |
| `SITE_ADDRESS`         | the app's address (sign-in and quote links)                                                  |
| `WEBSITE_BRAND_NAME`   | the trading name (`HANDY_BUSINESS_TRADING_NAME`)                                             |
| `WEBSITE_MAIN_NUMBER`  | the main number in E.164 (`TWILIO_FROM_NUMBER`)                                              |
| `WEBSITE_BUSINESS_ID`  | the business the form joins (`HANDY_BUSINESS_ID`)                                            |
| `WEBSITE_POSTHOG_KEY`  | PostHog's public key; unset, nothing is counted                                              |
| `WEBSITE_POSTHOG_HOST` | PostHog's ingestion host (default `https://us.i.posthog.com`, the old site's project region) |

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
forward to the home page.

## Reviews

No rating, review count or review link is written into a page. The pages that carry the showcase slot read them, with the reviews, gallery, team and videos, from the public read of the quote page's settings, and show them only while set (`src/pages/showcase.ts`).

## Visit counting

PostHog counts every page with no banner, sets one cookie to tell one visit from another (the quote page and the app read the same cookie, which links a website visit to a later quote), and records no session. It is not loaded for a
visitor who chose "Stop counting my visits" in the footer, or who sends Global Privacy Control or Do
Not Track. It is on the processor register. The statistics exemption it relies on
(Data (Use and Access) Act 2025) is for the founder's adviser to confirm.

## Not here

The old shop, the instant-price page and the video upload page are not built. The video pages hand
over to WhatsApp until the upload piece is built.

## Where the pages came from

[docs/website-provenance.md](../../docs/website-provenance.md).
