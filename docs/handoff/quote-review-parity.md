> **History.** This file is kept as history from an earlier handover. Where it differs from [`AGENTS.md`](../../AGENTS.md), [`STRATEGY.md`](../../STRATEGY.md) or the desk rulebook ([`docs/desk-rulebook.md`](../desk-rulebook.md)), those three win.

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

## Implementation status

Current review controls, device-local persistence, send outcomes and Work grouping are owned by
[the web app README](../../apps/web/README.md). The screenshots above record the initial visual
comparison; they predate the separate media-control layout and explicit workflow-unavailable wording.
Behavioral coverage is in `apps/web/src/screens/QuoteApproval.test.tsx`,
`apps/web/src/screens/QuotePhotos.test.tsx` and `tools/e2e/iphone.spec.ts`, including same-version
approval invalidating a saved review and rendered media-control hit targets at 393 × 852.

## Backend and commercial gaps retained explicitly

For the current send-back workflow, see [the web app README](../../apps/web/README.md).
Missing-information requests to the customer remain incomplete.

- The estimator does not provide ranked alternative fixes with their own estimates/materials. The picker
  cannot price a selected alternative directly.
- There is no server-side per-line verdict, waiting-for-photo state, assumption-to-photo association or
  quote-line-to-task-photo association. Photos are labelled **Job photos**. Checks persist on this device; the
  interface does not claim a photo verifies an assumption or that a customer request has been sent.
- The prototype's Handy guarantee, day-rate/area comparison and supplied-item alternatives require
  backend/commercial support. They are not promises added by this change. Existing pay is used.
- Visit-link booking, stage-specific variable templates and held free-text messages are not added.
  Conversation and call continue to obey their existing backend rules.
- No contractor payout provider or payout-date promise is introduced.

## Validation

The initial synthetic browser journeys exercised one offered job through acceptance, assumptions, time steps,
materials, finished review, a transport refusal, a pending request, successful send through fake transport,
and automatic return to the correct Work group. A second journey exercised actual signed media,
full-screen focus, the fix picker, disabled send while unresolved, and the real conversation modal.

Initial validation result (before subsequent review fixes): **157 tests passed across six files; two API-backed iPhone Chromium journeys passed.** Workspace type checking, the production web build, changed-file ESLint and Prettier checks passed. A native Chrome DevTools AXI drag also advanced the real card from line one to line two without stepping its photos.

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
