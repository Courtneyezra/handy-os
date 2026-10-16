# Quote review parity

Reference: `design/handyman-offer-quote`, pinned at
`2efe8633afb90279a0f4115d11063b7ffad92d09`. The fetched head matched that commit. The
reference was extracted into an ignored, isolated preview directory; no prototype branch was merged.
`QuoteVariants.tsx`, `WorkVariants.tsx`, `handyman-ui-gap.md` and `handyman-offer-screen.md`
were read from that commit. Reference routes: `/__variants?s=quote&v=b` and
`/__variants?s=scenarios`.

The real `/jobs/:id` acceptance flow and `/jobs/:id/quote` now use the photo-card review, round
judgement controls, materials pills, finished quote and confirmed-send return to Work. The existing
price writer, permission checks, outbound gate and version checks remain the command paths.

## Matched evidence

These Chrome DevTools AXI captures use the same **393 × 852 CSS-pixel viewport** for reference and
real app. The real captures come from the loopback API with an embedded synthetic database and fake
providers. They are not renders of the prototype. The browser tests additionally use the repository's
iPhone 15 descriptor with Chromium; Safari/WebKit remains the separate CI browser check.

| Surface         | Pinned reference                                      | Real app                                                                                                         |
| --------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Line card       | [Reference](quote-review-parity/reference-line.png)   | [Real quote and signed job photo](quote-review-parity/actual-line.png)                                           |
| Finished review | [Reference](quote-review-parity/reference-review.png) | [Real engine pay and scope](quote-review-parity/actual-review.png)                                               |
| Fix review      | Current fix and alternatives in the prototype         | [Supported current fix and Other fix](quote-review-parity/actual-fix.png)                                        |
| Conversation    | Prototype conversation                                | [Existing real thread](quote-review-parity/actual-conversation.png)                                              |
| Confirmed send  | Flight/check animation, then Work                     | [Confirmed result](quote-review-parity/actual-sent.png), [Work destination](quote-review-parity/actual-work.png) |

The real captures cover two synthetic jobs: the tap/shelves draft and the accepted door offer. All people in these captures are invented. The API-backed stock photos are read from
`packages/evals/journeys/media/`; its README records the CC0 tap photo and public-domain grout photo.
They are fixture job photos, not evidence for a particular assumption. No prototype names, ratings,
insurance claims, prices or photos were added to live data. The prototype's illustrative photo labels
are not carried over as real evidence.

## Parity checklist

| Reference behavior                             | Implementation and evidence                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tall photo card; whole photo over blurred fill | Real signed job media uses contain over blurred fill; tap halves, bars and full-screen modal. Missing photos have an explicit empty state; broken media has an unavailable state. Photos and videos use their actual URLs.                                                                                                                                       |
| Title and assumptions remain bounded           | Title stops at two lines. First two assumptions show, with remaining notes in the assumptions sheet. Seven-line reviews use a counter. Unit tests cover long assumptions, seven lines and two-day wording.                                                                                                                                                       |
| Fix picker                                     | Shows the current drafted fix. Other fix marks the line as needing review and disables Send until the handyman resolves it. It does not invent a replacement fix or contact Ben.                                                                                                                                                                                 |
| Rabbit/tortoise time controls                  | Use the server's step and bounds; day words appear from half a day. Changed pay is obtained from `handymanQuotePreview`; outdated previews cannot enable Send. Failed previews can be retried.                                                                                                                                                                   |
| Materials pills and sheet                      | Pills scroll separately from card swipes. Price-list quantities and receipt uploads use existing operations. The API-backed journey adds a real catalogue item. No selling-price inputs or catalogue costs are exposed.                                                                                                                                          |
| Round judgement and swipe                      | Looks right advances; Not sure opens checks; Undo returns a line. Card swipes use those same operations and exclude material scrolling and interactive controls. Review edits, removals, verdicts, concerns and position persist on this device, scoped to business, authenticated contractor, job and quote version. Confirmed decisions clear the saved draft. |
| Finished quote                                 | Stored lines, assumptions, exclusions, contractor identity and engine pay. Lines remain editable through the card. Removal and undo preserve edited drafts and submit through the existing decision route. No fabricated procedure, rating, insurance or earnings comparison.                                                                                    |
| Send truth                                     | Controls lock while pending. No flight/check animation before the decision succeeds. Held, approved/sent, approved/undelivered and unconfirmed replies have different words. An unconfirmed reply can reload the quote's actual status without another send.                                                                                                     |
| Work destination                               | Sent current versions appear under With the customer, including jobs whose stage remains scoping. Held and approved-but-undelivered versions stay visible under With Handy and do not count as needing the handyman. This is a read projection over quote status and the outbound gate's recorded send statuses, not a new job-stage transition.                 |
| Relevant conversation                          | The existing thread opens in a modal and returns to the same draft. Existing message guards, quick replies, window restrictions, events and failure states remain in force. Call uses the existing call command.                                                                                                                                                 |
| Shell and motion                               | Existing account and navigation are retained. The immersive quote hides tabs until return to Work, as in reference B. Reduced motion removes send animation and retains confirmed words and destination.                                                                                                                                                         |

## Backend and commercial gaps retained explicitly

The user approved deferring alternative-fix redrafting and missing-information requests for this visual-parity pass. Both workflows remain incomplete; full scenario parity is not achieved. The picker and checking sheet only record local concerns, never requests or redrafts.

- The estimator does not provide ranked alternative fixes with their own estimates/materials. The picker
  cannot safely price a different fix, and Other fix does not pretend that a redraft or desk request happened.
- There is no server-side per-line verdict, waiting-for-photo state, assumption-to-photo association or
  quote-line-to-task-photo association. Photos are labelled **Job photos**. Checks persist on this device; the
  interface does not claim a photo verifies an assumption or that a customer request has been sent.
- The prototype's Handy guarantee, day-rate/area comparison and supplied-item alternatives require
  backend/commercial support. They are not promises added by this change. Existing pay is used.
- Visit-link booking, stage-specific variable templates and held free-text messages are not added.
  Conversation and call continue to obey their existing backend rules.
- No contractor payout provider or payout-date promise is introduced.

## Validation

The synthetic browser journeys exercise one offered job through acceptance, assumptions, time steps,
materials, finished review, a transport refusal, a pending request, successful send through fake transport,
and automatic return to the correct Work group. A second journey exercises actual signed media,
full-screen focus, the fix picker, disabled send while unresolved, and the real conversation modal.

Result: **157 tests passed across six files; two API-backed iPhone Chromium journeys passed.** Workspace type checking, the production web build, changed-file ESLint and Prettier checks passed. A native Chrome DevTools AXI drag also advanced the real card from line one to line two without stepping its photos.

Commands used (two workers maximum):

```sh
VITEST_MAX_WORKERS=2 pnpm exec vitest run apps/api/src/routes.test.ts apps/web/src/screens/HandymanWork.test.tsx apps/web/src/screens/QuoteApproval.test.tsx apps/web/src/screens/QuotePhotos.test.tsx apps/web/src/screens/JobMessages.test.tsx apps/web/src/screens/JobPage.test.tsx --maxWorkers=2
PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/google-chrome HANDY_E2E_WEB_PORT=4385 HANDY_E2E_API_PORT=4386 VITEST_MAX_WORKERS=2 pnpm e2e:iphone:local --grep 'handyman accepts|quote job photos'
pnpm typecheck
pnpm web:build
```

The quote/offer lanes both touch the synthetic server and acceptance test. Reconcile those changes while
retaining the one-job acceptance proof, then let no-mistakes rebase, review, run required checks, push and
create the PR. No deployment or merge is performed by this lane.

Integration inspection: the available base seeds the dashboard offer before the quote-review fixture revises its synthetic scope; the shared memory object store is passed to both fixture seeding and the API. Preserve that order and single store when reconciling the offer lane.
