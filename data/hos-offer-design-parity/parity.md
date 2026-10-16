# Offer parity evidence

Source: `Courtneyezra/handy-os`, `design/handyman-offer-quote`, pinned and fetched
at `2efe8633afb90279a0f4115d11063b7ffad92d09` (FETCH_HEAD matched exactly).
Reference: `apps/web/e2e/OfferVariants.tsx`, `/__variants?v=c`.
Both handoffs were read in full from that commit: `handyman-ui-gap.md` and
`handyman-offer-screen.md`. Later dated decisions and the rendered C implementation
resolve superseded layouts in the handoff. Source files were inspected, not merged.

## Before implementation

Compared at iPhone 15 viewport, 393 × 852 CSS pixels, using chrome-devtools-axi.
The real route uses the loopback PGlite/API fixture and fake authentication, not
staging data. The initial fixture's media rows have no stored bytes, so its honest
before capture has no hero. The reference is a separate local Vite entry rendering
the pinned OfferVariants unchanged, with its normal global styles and fonts.

Observed gaps:

- Real offer retains the account header, Back row and bottom tabs; C is one full
  screen offer with media at the top and actions anchored at the bottom.
- The real pay puts About above the amount. C uses a baseline row (22px About,
  56px amount), followed by 24px work words, with the 72px ring to its right.
- Real scope duplicates a paragraph and every task. C uses a title, AI summary,
  two task rows and an explicit remaining count.
- Real hero uses cover and crops. C contains the entire image over blurred fill.
- Real acceptance lasts 900ms without the job title or staged tick drawing.
  Pinned C lasts 2600ms, names the job and moves automatically into quote review.
- C's four pick badges and photo marks use invented prototype data. The real
  offer has no pick/profile fit, scoping attributes or mark geometry contract.

## Boundaries and deliberate gaps

Preserve `offerRespond`, the existing `/jobs/:id` state-driven quote destination,
server expiry/refusal handling, scoped permissions and contractor pay-only views.
No Today, Messages, desk, pricing, financial, assignment or matching behavior changes.
No customer prices, made-up drive minutes, mark coordinates, guarantee promises or
profile picks are introduced.

Approved scope decision (review R1): Firstmate relayed the user's instruction,
“Finish the visual parity now”, in response to deferring persisted work preferences
and matching. The user approved excluding sign-up preference setup/storage and
preference-based pick badges from this change. Complete variant C parity for
supported data and behavior, including the acceptance transition, without inventing
matches or adding profile/matching state. This supersedes the original intent's
requirement for pick badges and sign-up picks; it is an approved exclusion, not
an implementation claim or an unapproved deferral.

Shared-file reconciliation: offer lane owns JobOffer, JobPage acceptance and
OfferAccepted; MediaStrip changes are opt-in for the offer. Shared UI CSS additions
are scoped to the offer and its acceptance overlay. Quote lane owns QuoteApproval.
The web/UI READMEs and `tools/e2e/iphone.spec.ts` may also overlap: retain the new
acceptance-to-same-job assertion when reconciling the quote lane, then rebase and
revalidate after whichever related PR lands first.

## Asset classification

Pinned `apps/web/e2e/media/README.md` and the eval media README were reviewed.
Reference tap: CC0, Tomwsulcer via Wikimedia; grout/video: US EPA public domain;
hole: repository-generated CC0. These are reference-only assets, never injected
into real jobs. Browser fixture media added for this lane is explicitly labelled
synthetic door artwork, stored only in the loopback test object store.

## Parity checklist and browser proof

- [x] Full-width 30dvh hero, swipe, count and dots; whole photo with blurred fill.
- [x] Existing full-screen viewer, Close/Escape and opener focus restored.
- [x] Inline About and pay, work words, existing 72px working-hours timer.
- [x] Area/distance/timeframe from API; no invented drive minutes or booking date.
- [x] Job title and two task rows, further tasks expandable; scope fallback if no tasks.
- [x] Returned material costs retained in disclosure; no invented reimbursement total.
- [x] Bottom Accept and quiet 44px Decline; no app tabs obscuring actions.
- [x] Success only after API acceptance; tick, actual job name, Next: check the quote,
      2600ms automatic transition without a button; reduced-motion end state.
- [x] Existing `/jobs/:id` quote state and API behavior preserved.
- [x] Missing media has no substitute hero; loading/retry, paused, expired, closed
      and failed responses remain available and tested.
- Approved exclusion (R1): preference-based pick badges and sign-up preference
  setup/storage; no profile/matching state or invented matches are added.
- [ ] Photo marks and duration labels: no mark geometry/video duration contract exists.

Evidence files (all 393 × 852 CSS pixels, Chromium mobile/touch emulation):

| State                                                             | Evidence                                             |
| ----------------------------------------------------------------- | ---------------------------------------------------- |
| Pinned C, original invented prototype data                        | [reference](evidence/reference.png)                  |
| Real route before, labelled synthetic portrait object-store media | [before media](evidence/before-media.png)            |
| Real route after, same fixture/media                              | [after media](evidence/after-media.png)              |
| Real route before, media rows without stored files                | [before missing media](evidence/before-no-media.png) |
| Real route after, media rows without stored files                 | [after missing media](evidence/after-no-media.png)   |
| API accepted, animation without buttons                           | [acceptance](evidence/accepted.png)                  |
| Automatic real quote destination, same job URL                    | [quote destination](evidence/quote-destination.png)  |
| API declined, returned to Work, no open offers                    | [declined](evidence/declined.png)                    |

The media-present real offer's document height and width were 852 and 393, exactly
its viewport; the missing-media offer measured the same. Browser checks confirmed
Close focused on opening a photo, Escape closed it, and focus returned to
`Enlarge photo 1 of 2`. Acceptance showed the actual job title and no button, then
opened `Quote pages` on the same `/jobs/:id`. Decline returned to `/work` and the
API-refreshed New offers group had no offer links. No console errors were reported.
The seeded quote line is called Synthetic repair by the existing engine fixture;
this lane does not change its scope or price to resemble the prototype.

The chrome-devtools-axi screenshot wrapper reported a saved-path error, but wrote
the PNGs successfully. Every image was opened and visually checked.

## Reproduce the real workflow

Use two free loopback ports as described in `tools/e2e/README.md`. For media-present
proof, run the existing API fixture host with `HANDY_E2E_OFFER_PARITY=1` (for example
`HANDY_E2E_API_PORT=4574 HANDY_E2E_WEB_PORT=4573 HANDY_E2E_OFFER_PARITY=1 pnpm exec tsx tools/e2e/server.ts`),
and run Vite with those same two port variables and `--config tools/e2e/vite.config.ts`.
Open `/work`, then New offers. Omit the flag for missing stored files. The flag only
puts explicitly labelled synthetic SVG door artwork into the existing in-memory
object store, under the seeded documents' keys. It writes no database rows and is
absent from the production entry. Both businesses and all data remain invented.

The pinned reference can be rendered separately by extracting OfferVariants.tsx
and its media from the exact source commit into a temporary local Vite entry,
using the normal font, token, component and global stylesheet imports from that
commit's e2e entry. No preview routes or prototype data ship in this change.

## Validation

Review R1 is resolved by the user-approved scope decision above. Validation is
against supported offer variant C visuals and behavior and the acceptance-to-quote
transition; it does not claim to validate sign-up preferences or preference-based
matching. Existing code, API behavior, quote-lane ownership and visual evidence are
preserved by this documentation-only resolution. The outer no-mistakes executor
still owns the remaining validation, push, PR and CI phases; this decision skips
none of them.

- Job-page unit/integration tests: 27 passed, covering accept/decline, same-job quote destination,
  guide pay and returned material costs, no private address/customer identity,
  whole-photo viewer, absent media, summary expansion, paused/expired/closed/error,
  loading and request-in-flight controls.
- Targeted API route checks: four passed, including offered-job privacy and the
  quote's pay-only response with no customer price.
- Full workspace lint, full formatting check, typecheck and production web build passed.
  App typecheck and targeted lint were repeated after the final test additions.
- Real API-backed iPhone Chromium journey passed: accept, button-free confirmation,
  automatic same-job quote destination and quote approval (42.1s total).
- Local iPhone WebKit could not launch because host system libraries are absent
  (`libgtk-4.so.1`, `libgraphene-1.0.so.0` and other WebKit runtime dependencies).
  No dependencies or shared infrastructure were changed. CI's iPhone WebKit job
  remains the Safari-engine gate. The Chromium result is not Safari proof.

Final full review, workspace checks, push, PR and CI are owned by no-mistakes after
this committed handoff. No deployment or shared staging access occurred.
