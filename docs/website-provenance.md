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

| Found in the old files                                             | Done                                                                                                                                                                    |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The trading name, main number and addresses                        | read from the deployment's variables (`apps/website/src/config.ts`); none is typed in a page                                                                            |
| The rating, review count and Google review link                    | not carried over: pages read them from Handy OS's review settings through the public read, hidden while unset                                                           |
| Team members' names and photos, hero and gallery images            | not copied from the old site; the showcase draws gallery, team and video poster images the business has uploaded, read from the public read, and the pages load no font |
| Customer reviews' names, call recordings, job sheets, quote images | left out                                                                                                                                                                |
| The recruiting pages' application form                             | not built yet (the captain's choice, HAO-207 review): the pages show the business number to call and a WhatsApp message instead, and no application reaches the desk    |
| The careers page's salary figure and its green theme               | not carried over: the figure is not Handy OS's to state yet; the page keeps the self-employed-against-employed comparison in the shared tokens                          |
| The old site's sign-in, Clerk and analytics scripts                | left out; PostHog only, with an opt-out                                                                                                                                 |

### Images, one by one

| Old image kind                            | Shows                                  | Decision                                                           |
| ----------------------------------------- | -------------------------------------- | ------------------------------------------------------------------ |
| Team portraits and hero photos            | named people                           | fail: left out; the public read's team slot fills them later       |
| Real jobs, before and after               | customers' homes, with areas and names | fail: left out; the public read's gallery slot, labelled "Example" |
| Customer review screenshots, quote images | customers' names and quotes            | fail: left out                                                     |
| Icons and shapes drawn in markup          | no person or place                     | pass: redrawn as inline SVG and CSS bands in the shared tokens     |

No old image passed, so none was brought across. The look (dark, amber and light bands, rounded
tiles, a dark question band) is rebuilt in CSS.

`tools/railway-website.test.ts` builds every page with invented values and fails when a typed number,
brand or address is found in one. A file that could not be classified was not copied.

## Left for the captain

The "from" prices are carried over as written. They are not read from Handy OS's settings, so a
change of price there does not change these pages. The cancellation terms are not typed: the page
reads them from the cancellation setting through the public read.
