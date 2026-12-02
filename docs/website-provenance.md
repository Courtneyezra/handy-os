# Where the website's pages came from

`apps/website` is built from the public marketing pages and search-page catalogue of the old
`handyservices-app` (HAO-203, piece 1). This is the classification pass AGENTS.md asks for before a
file comes across.

## What came across

- The search-page renderers (contract, layout, render, llms and the sitemap catalogue) and the service
  and suburb copy, as written text.
- The landing-page, recruiting-page, video-page, cleaning, seasonal-guide and cancellation copy, as
  written text, rebuilt as compact pages.
- The £2M insurance line, as a fact the old site already published.

## What was removed, and why

| Found in the old files                                             | Done                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| The trading name, main number and addresses                        | read from the deployment's variables (`apps/website/src/config.ts`); none is typed in a page                  |
| The rating, review count and Google review link                    | not carried over: pages read them from Handy OS's review settings through the public read, hidden while unset |
| Team members' names and photos, hero and gallery images            | left out; the pages carry no image and no font                                                                |
| Customer reviews' names, call recordings, job sheets, quote images | left out                                                                                                      |
| The old site's sign-in, Clerk and analytics scripts                | left out; PostHog only, with an opt-out                                                                       |

`tools/railway-website.test.ts` builds every page with invented values and fails when a typed number,
brand or address is found in one. A file that could not be classified was not copied.

## Left for the captain

The "from" prices and the cancellation figures are carried over as written. They are not read from
Handy OS's settings, so a change of price there does not change these pages.
