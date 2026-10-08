# Handover: the handyman's job offer screen

Written 8 Oct 2026 at the end of a design session with the founder. The design below is approved;
build it into the real page. Delete this file in the PR that ships it.

## Where things stand

| Branch                        | What                                                                                                      | State                                                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `fix/cutover-import-test`     | The importer read the old schema's zone-less timestamps in the machine's time zone; now reads them as UTC | Committed (4eb2008), not pushed. Not on main. Needed: `pnpm check` fails on any non-UTC machine without it |
| `feat/handyman-job-page`      | One page at `/jobs/:id` (offer, then quote check), grouped Work tab, read-only live pay preview route     | Committed (2649896) on the old main (86ef7ce), not pushed. Needs rebasing onto main                        |
| `feat/handyman-offer-glance`  | This branch: the approved prototype and this handover, on top of `feat/handyman-job-page`                 | Committed, not pushed                                                                                      |
| `feat/customer-timeframe`     | Superseded by #51 on main                                                                                 | Ask the founder before deleting                                                                            |
| `feat/offer-only-when-priced` | Superseded by #51 on main                                                                                 | Ask the founder before deleting                                                                            |

Main moved on since the job page was built: #50 and #51. #51 put `customerTimeframe` on `JobCard`
(`packages/contracts/src/customer-timeframe.ts`) and made `OfferCard.payPence` required. Rebase
`feat/handyman-job-page` onto main first, drop its "Pay confirmed on the next step" branch (pay is
always present now), then build the offer below on top.

Order of PRs: the cutover fix, then the job page, then this offer screen. The founder opens nothing
until they are happy; ask before pushing.

## The approved design

The prototype is `apps/web/e2e/OfferVariants.tsx` (preview only, never shipped). Run the preview
(`pnpm exec tsx tools/e2e/server.ts` and `pnpm exec vite --config tools/e2e/vite.config.ts`) and open
`http://127.0.0.1:4173/__variants?v=c` at phone width. States: `&paused=1`, `&media=0`, `&when=0`,
`&icons=0`. `/__variants` alone shows the three layouts that were compared; the founder chose C.

Top to bottom, one full-screen card on a dark background:

1. **Media hero**, about 42% of the screen height: the customer's photos and video in one swipeable
   strip (scroll snap), dots and an "n / N" counter. A tap opens the full-screen viewer (dialog, Esc
   and a 44px Close, focus in and back). No media: the hero is hidden and the clock ring moves next to
   the pay.
   - **Video autoplays when at least 60% in view**, muted, looping, `playsInline`, and pauses out of
     view (IntersectionObserver). A 44px Pause/Play button on it (WCAG 2.2.2). With
     `prefers-reduced-motion: reduce` it does not autoplay. The full-screen viewer plays it with
     controls. A "▶ 0:24" badge shows the length (see data gaps).
2. **Time left** on the hero: a "24:18 left" pill top-left and a thin amber bar along the hero's
   bottom edge, both static (re-rendered each second, never transitioned). Out of hours: "Paused until
   8am" and no bar. The 30-minute working-hours clock is unchanged.
3. **Pay**, the largest thing on screen: "£96", with a small "+ materials" chip. No sentence about
   materials.
4. **Fit pills**, short: "Fits Thu pm" (green, the words carry the meaning) and "Thu → £184 day"
   (what his day comes to with this job). The founder rejected an hourly rate: handymen do not think
   in hourly rates.
5. **Job** in 3 to 6 words, one line, ellipsis.
6. **Chips** with icons: "12 min · NG5" (drive and postcode district), "~½ day", "This week" (from
   `job.customerTimeframe`, hidden when absent). Area only: never a street address before acceptance.
7. **AI summary** (always visible, replaces the Details accordion): two or three short sentences of
   the whole job for the handyman.
8. **Accept** in the thumb zone: huge amber, "Accept · £96". **Decline** a small text button under
   it, 44px target, no penalty.
9. **Acceptance animation**: amber floods up from the button (clip-path circle, ~0.45s), a tick draws,
   then "It's yours", "Fix tap, patch wall hole · £96 · Thu pm" and "Next: check the quote" settle in.
   Reduced motion shows the end state at once. Then on to the quote check on the same URL.

Not yet built from the brief: the **Work tab offer card** in the same style, and the **heads-up**
bottom sheet while he is on a job ("Next: Fix tap · £96 · 12 min after this job", Accept next). The
prototype has a first heads-up mock in the side-by-side view; it was not iterated.

## Data: what exists and what is missing

- Pay: `OfferCard.payPence` (required on main).
- Timeframe: `JobCard.customerTimeframe` (main, #51).
- Photos and video: the job sheet route's `photos` with `kind` `customer_photo` / `customer_video`.
- Fit and day total: the handyman day route (`SuggestedDayView`): the stop with this `offerId` gives
  `startAt` (for "Thu pm"), `totalPayPence` gives the day total. Hide the pills when the job is not in
  his suggested day.
- Drive time: `driveMinutesBefore` on that stop. Without a stop, show miles ("2 mi · NG5") from
  `distanceMiles`.
- **Missing, backend:** video duration (record it at upload; until then show "▶" alone), and a short
  handyman-facing AI summary (today `scope.summary` is the desk's, with no length limit; constrain it
  in the scoping step to three short sentences, or add a second field).

## Decisions taken

- Variant C (media first) over A (classic) and B (centred).
- Icons on the three chips. `docs/design-system/README.md` says not to add an icon set until one is
  chosen: these three (location, clock, calendar) are now chosen; record that in
  `packages/ui/README.md` and add them to `packages/ui` as the start of the set.
- No hourly rate. Fit as two short pills.
- AI summary replaces Details.
- Seconds kept on the time-left pill; "Accept · £96" kept on the button.

## Still open (ask the founder)

- Should his pay follow the quote after he accepts, or freeze at the offer figure? Recommended:
  follow, since he is the one editing it.
- "Ask Ben" on the quote check appears only when a line is at its limit (there is no backend to send
  an unchanged quote to Ben). Recommended: keep.
- On a small phone the AI summary runs under the Accept bar. Options: merge the pills and chips into
  one row (recommended), cap the summary at two lines, or drop the day-total pill.

## Rules that still apply

`AGENTS.md` throughout. packages/ui components and tokens only, 44px targets, visible focus, never
colour alone, decline always available. No em dashes, British English. `pnpm check` at zero and the
iPhone journeys (`pnpm e2e:iphone`) green. Reproduce as a user in the preview before calling it done.
