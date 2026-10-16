# Handover: the handyman's job offer screen

Written 8 Oct 2026 at the end of a design session with the founder. The design below is approved;
build it into the real page. Delete this file in the PR that ships it.

## Principles (founder audit, 8 Oct 2026): these win over anything below

After a long design session the founder asked to step back and check the work against its goals.
These came out of it, and where anything later in this document conflicts, these win:

1. **Each screen answers one question.** Offer: "Do I want this job?" Price and scope: "Is each line
   right?" Review: "Am I happy to send this?" Anything that does not help answer it moves one tap
   away or goes.
2. **The handyman does not do the desk's triage.** A vague or out-of-scope request (the noisy fan)
   is resolved by the desk or agent (ask the customer, or rule it out) before the job is offered.
   No extra slide type for unquoted requests; the review flag is only a safety net.
3. **Onboarding covers the rules.** How pay, materials and sign-off work, and what happens after
   sending, are not repeated on screen.
4. **One way to each thing.** One route to the conversation on a line page, not three.
5. **Price first, as a guide, read as one sentence: "About £63 / for 2½ hours' work"** (founder, 8
   Oct 2026). Line one: a small amber "About" (22px) and the big bold amber "£63" (56px, heaviest
   weight). Line two: "for 2½ hours' work" (24px, white). No third line (founder removed "Pay firms up after your time check"; onboarding explains
   that the guide moves only with his time check). Two-day: "About £400 / for 2 days' work".
   `workWords(minutes)` gives the "for ..." form of the same plain scale ("an hour's work", "half a
   day's work", "a full day's work", "2 days' work"). The review then shows the final figure plainly,
   "Your pay £57", with no "about". The customer's timeframe sits in the location line ("12 min
   drive · NG5 · wanted this week"). **The job name sits above the price as a small uppercase label**
   ("FIX TAP, PATCH WALL HOLE", 13px, heaviest weight, muted, one line), so the price is the only
   headline and the block reads top to bottom as one sentence: the job, about £63 for 2½ hours'
   work, 12 min away (founder chose this over a divider or a price panel, 8 Oct 2026). This replaces the top-right pay, the "est." notes and the
   separate time headline.
   **Pay shows as a plain number at his day rate** (founder, 8 Oct 2026, leaning to Handy-set
   tiered day rates: see the money decision note). Top right of the offer: "£63" (30px, heaviest
   weight, amber) and under it "est. · Standard day rate". No range line or dot: the founder found
   it unintuitive, and with a published rate per tier his pay simply follows his time, which he
   learns at onboarding. This replaces the "£88 to £104" range described further down. The
   prototype's figures now match a £200, 8-hour day (2h 30m is £63, 2 days is £400).
6. **No week strip; the offer shows how the job fits his own picks** (founder, 8 Oct 2026). At
   sign-up he chooses up to four things he values most, in plain words with outline icons: Close to
   home, Short jobs, Full days, Parking, No heights, Usual kit only, Indoor, Returning customers,
   Clear photos. On each offer, under the location line:
   - every pick met: one line, a green tick and "Fits all 4 of your picks", nothing else;
   - some missed: "! Fits 2 of your 4 picks" in amber, then only the missed picks as amber-bordered
     pills saying why ("2 days", "Big materials");
   - plus only extras that change what he needs (2 people, Ladder), as plain pills.
     Words, never a number score: a percentage makes him ask why. The same picks drive **matching**
     (offer him jobs that fit them), and what he accepts and declines refines them over time. Backend:
     picks on his profile, matching weighted by them, and the AI drafting the quote sets the job's
     attributes (parking, floor, kit, people, materials size, photo clarity) from the scope and photos.
     The sign-up picker is part of the onboarding wizard, alongside his other levers (days, radius, job
     types, smallest job).
7. **No dates before booking.** The customer picks the day from his diary after the quote, so the
   offer and the quote never name or place a day. They show the job's **size** in his units ("A
   third of a day", "2 days of work") and his **free time** this week ("2½ days free this week"),
   with the customer's timeframe as the label ("Wanted this week"). **This replaces** every
   "Thursday afternoon", "Thursday and Friday", "Fits Thu pm", amber placement in a day or week
   bar, and day or week money total ("£184 of £200", "£900 of £1,000") described further down.
   Prototype: one week strip (booked grey, free dashed, nothing of this job placed) on the offer,
   one-day and two-day, and on the review ("2h 30m of work · they pick a day from your free days").
   One small location line ("12 min drive · NG5") replaces the chip row on both offers.

What the audit changed (all in the prototype):

- **Offer fits one phone screen with no scroll**: one fit pill "Fits Thu pm · £184 day" beside the
  pay (the two pills merged); no "+ materials" chip; no "~½ day" chip (each job row shows its time);
  the AI summary rows are title and time only (the notes live in Why this line after accepting); no
  site line; the photo area 38% of the screen height.
- **Line page**: no chat icon in the top bar and no "Whole conversation" link. Opening Why this line
  shows **the whole conversation in place**, this line's messages highlighted and the rest dimmed,
  scrolled to this line's part.
- **Review page fits one screen**: the summary strip; then **flags only** (a request no line covers,
  with "+ Add it", "Leave it out" and the chat icon to where they said it; a time he changed, tap to
  go back); or one all-clear row, "Everything they asked for is covered" (or "is sorted" with how many
  were left out on purpose, which show on their quote under Not included); then "What the customer
  will see" **collapsed** behind a disclosure; then pay and Send. Removed from the review: the "Your
  changes" section (now flags), "To pick up" (moves to the job sheet for the day) and "What happens
  next" (onboarding covers it).

## Day framing (founder, 8 Oct 2026): the day is the unit, not the job's price

What handymen value, from the founder's own findings: **consistent earnings, fair pay, minimal
disorganisation, control.** Money above a fair rate is not what decides a yes; ease and fit do. And a
number they set or own invites padding as insurance against loss. So the screens make **his day**
the unit and remove the reasons to pad:

- **Offer**: led by how much of his day the job fills. "THURSDAY AFTERNOON", then "A third of your
  day" (28px, heaviest weight), then a **day bar**: booked (grey), this job (amber), free (dashed),
  with a key and "£184 of £200" (his day against the aim) on one row. Pay sits top right, secondary:
  "£96 est." with the small £88 to £104 range under it. Fits one phone screen; the photo area is
  33% of the screen height. Words for the share of a day: under 1h30 "A short job", about a third,
  half, most of, "A full day".
- **Line pages**: under the assumptions, one quiet line: "If any of these turn out wrong, you are
  covered." **This must be true before it ships**: an assumption that proves wrong on site is paid
  through the extra-work route, never at his cost. It is what removes the motive to pad times.
- **Review**: "Thursday with this job", the same day bar and "£184 of £200", then "2 lines · 2h 30m
  work"; pay stays above Send.
- The day bar (`DayBar` in the prototype) carries its own styles and an accessible label naming
  each part of the day.

Underneath, a separate decision is pending for the money package (see the decision note when
written): pay set by **his time at a day rate per tier**, separate from the customer's price, fixed
once sent, with small uplifts for hard conditions; and a matching loop that learns each handyman's
preferences from accepts, declines and an optional one-tap decline reason. Until it is decided, the
prototype's pay figures are stand-ins and may not match a day rate.

## Jobs over a day (founder, 8 Oct 2026)

Past one day the unit moves from the day to the **week**. Prototype: `/__variants?v=c&days=2`.

- **Offer, multi-day**: "THURSDAY AND FRIDAY"; "2 days, back to back" (say plainly when the days are
  not consecutive, e.g. "Thu, then Mon morning"); a **week strip**, Mon to Fri, each day a small
  stacked bar (booked grey, this job amber, free dashed) with the job's days labelled in amber; the
  key and "£900 of £1,000" (his week against five aim days) on one row; "£400 est." top right with
  its range. The title, then one small line "12 min drive · NG5" in place of the chip row (the
  dates already answer the timeframe). The AI summary shows at most two rows with "+n more" in its
  heading. Fits one phone screen.
- **Time steps past a day are half-days** (1½ days, 2 days, 2½ days): extend the `timeSteps` table.
  The track, "Most popular" and the rabbit and tortoise work as before.
- **Ben sees multi-day jobs without anyone doing anything**: ruling 159 already counts a booking of
  two days or more as complex.

For the money decision note (not this build): pay **by the day or by stage** on multi-day jobs (each
day's share released when he marks the day done), so a week-long job does not mean a week without
pay; and a **materials advance** from the deposit, or Handy buying and delivering, for large
materials, so his cash flow is not at risk.

## Units: one plain scale everywhere (founder, 8 Oct 2026)

Tradesmen are simple: size a job the way they say it on the phone, the same way on every screen
(offer, Work tab cards, review, notifications). `sizeWords(minutes)` in the prototype:

| Job time   | Big words                                                           | Small print      |
| ---------- | ------------------------------------------------------------------- | ---------------- |
| under 1h   | Under an hour                                                       | exact, e.g. 45m  |
| 1h to 3h   | About an hour / About 1½ hours / About 2½ hours (nearest half hour) | 2h 30m           |
| 3h to 5h   | Half a day                                                          | 4h               |
| 5h to 9h   | A full day                                                          | 7h 30m           |
| over a day | 1½ days, 2 days (half-days of 8h)                                   | 2 full days, 16h |

- Big words are the anchor (the 3-second glance); the exact time sits small under them ("2h 30m of
  work"). The quote line pages keep the exact stepper, because there he judges minutes.
- **The week is mornings and afternoons**: each day two small blocks, booked (grey) or free
  (dashed); the free time said in words, "Free: Tue afternoon, Thu, Fri". Nothing of this job is
  placed (no dates before booking).
- **Pay sits beside the unit**: "£63" with "est. · day rate", next to "About 2½ hours".
- The AI summary rows use the same words ("About an hour", "Half a day", "A full day").
- **Work tab cards** (real app, not in the prototype): the same big words for each offer and job,
  e.g. "Fix tap, patch wall hole · About 2½ hours · £63".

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

### End-to-end walk before handing back (8 Oct 2026)

Walked at iPhone size in the preview: offer (fits one screen, video, marks, timer), Accept, the
"It's yours" animation and the automatic step to the quote; on a line: full-screen media and Escape,
"Why this line", the time stepper up and back, the materials sheet, Not sure, Wrong fix and a
redraft to "Replace the kitchen tap" (pay moved to About £75 for 3 hours, "A new tap" left Not
included); both lines Looks right, then the full-screen quote, Leave it out on the fan flag, the
conversation with the shut-window nudge and hold, and the not-sure route with message first and the
call and visit icons. No console errors. Gaps for the real build, not fixed in the prototype:

- **Send quote has no after-state** in the prototype. The real one approves the quote version
  (the existing approve route) and lands on the job with "Sent to Alex".
- **"Something else · the desk sorts it"** (Wrong fix sheet): under V1 the agent is stopped after
  acceptance, so this means Ben's exceptions queue. Word it "Ben sorts it" or "Handy sorts it".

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
   - **AI marks on the photos**: one or two amber rings per photo, each with a short dark label
     ("Drip at base", "Single-lever mixer", "Hole, fist-sized"), drawn over the photo and never
     baked into it. A "Hide marks" / "Show marks" button (44px) on photos that have marks, so he can
     always see the original. No guessed measurements. Each mark belongs to a line. Backend: during
     scoping the vision model returns, per finding, its position on the photo (a point and size as
     a share of the original image) and a label; stored as an overlay with the photo. The screen
     must map positions through the same cropping the photo is shown with (cover) so a ring lands
     on the right spot. The same marks show in the quote screen's mosaic and full-screen viewer.
2. **Time left** on the hero: a "24:18 left" pill top-left and a thin amber bar along the hero's
   bottom edge, both static (re-rendered each second, never transitioned). Out of hours: "Paused until
   8am" and no bar. The 30-minute working-hours clock is unchanged.
   **Founder decision, 8 Oct 2026: the time-left pill does not blink or animate; it stands out by
   being still and solid.** A solid amber pill (the only amber block on the photo) with a dark clock
   icon and bold dark "24 min left" (16px, heaviest weight), whole minutes only. Out of hours it is
   the quiet dark pill "Paused until 8am". This replaces the earlier blinking decision and is back in
   line with the original "must not animate" rule.
   **Superseded, 9 Oct 2026: a circle timer beside the price.** The pill and the bar under the photo
   are gone. The time left is the existing `OfferClock` ring from `packages/ui` (72px, amber arc on
   a dark track, "24:15" inside, "to decide" under it), at the right of the price block, so the price
   and the time to decide read together. It counts down each second; the ring is redrawn, not
   transitioned. Out of hours: the "Paused until 8am" pill on the photo, no ring.
   **9 Oct 2026: the job name moves into the summary box.** The uppercase line above the price is
   gone; the price opens the card. The job name ("Fix tap, patch wall hole", 17px bold white) heads
   the dark summary box, above "AI summary · 2 jobs" and its lines.
   **9 Oct 2026: his picks as badges, and the marks toggle as an icon.** "Fits all 4 of your picks"
   is replaced by his four picks shown as badges in one row under the drive line: icon and one word
   ("Close", "Short", "Parking", "Usual kit"), soft green when the job meets it, amber outline with
   the reason when it does not ("2 days", "Big materials"), and neutral extras ("2 people"). The
   photo marks toggle is a 44px round icon at the photo's bottom left (a target; amber when marks
   are on, a struck-through dashed target when off), labelled for screen readers.

   **The pick set (sign-up, `/__variants?s=picks`):** "What matters most to you? Pick up to four."
   Twelve tiles, two columns, each an icon, a one-word badge and a plain line: Close (under 20 min
   drive), Short (half a day or less), Parking (easy at the door), Usual kit (only the kit I carry),
   Joins up (near my other jobs that day), No ladders (ground level), Solo (one-person jobs), No
   shopping (materials already there), Indoors, Weekdays, My trades (the work I am best at),
   Regulars (customers I have worked for). Once four are picked the rest grey out. Each pick must be
   something a job can be checked against before the offer, and matching uses the same picks. The
   wording and the set are the founder's to settle; the data each needs (drive time, parking from
   scoping, kit per task type, ladders, materials supplied) comes from scoping and the task-type
   registry.

3. **Pay**, the largest thing on screen, **marked as an estimate**: a bold "ESTIMATED" label (13px, heaviest weight, near-white) above
   "£96" in Poppins 800 (the heaviest weight; load it), and under it a minimal range: a thin 150px line from "£88" to "£104" (11px, muted) with a
   small amber dot where £96 sits; no sentence. The accessible name on the pay carries the words
   ("Estimated pay £96, £88 to £104 after your check"). A small, quiet "+ materials" chip: outline only (slate border, muted text), never filled amber, so it
   does not compete with the pay. The £96 is
   the draft's pay; the range is what his own check can reach (every line one step down, and every
   line one step up, the edge of his envelope before Ben). Backend: price the draft at both ends
   through the same read-only preview the quote check uses (`handymanQuotePreview`); no new pricing.
   Founder, 8 Oct 2026: the offer's pay is a recommendation he can adjust after accepting, so it
   must not read as a promise.
4. **Fit pills**, short: "Fits Thu pm" (green, the words carry the meaning) and "Thu → £184 day"
   (what his day comes to with this job). The founder rejected an hourly rate: handymen do not think
   in hourly rates.
5. **Job** in 3 to 6 words, one line, ellipsis.
6. **Chips** with icons: "12 min · NG5" (drive and postcode district), "~½ day", "This week" (from
   `job.customerTimeframe`, hidden when absent). Area only: never a street address before acceptance.
7. **AI summary as the job's lines** (always visible, replaces the Details accordion): headed "AI
   summary · 2 jobs", one row per line with its title, a short note under it (one line each,
   ellipsis) and its time on the right ("Fix the dripping kitchen tap · Drips at the base; customer
   has the cartridge · 1h"); at most three rows, then "+n more"; then one small line of site facts
   ("Ground floor · parking outside"). The headline above stays the 3 to 6 word job name.
8. **Accept** in the thumb zone: huge amber, "Accept job" (no money on the button, so accepting is not agreeing to a price). **Decline** a small text button under
   it, 44px target, no penalty.
9. **Acceptance animation**: amber floods up from the button (clip-path circle, ~0.45s), a tick draws,
   then "It's yours", "Fix tap, patch wall hole · Thu pm" and "Next: check the quote" settle in.
   Reduced motion shows the end state at once. **No buttons (founder, 16 Oct 2026): it is only an
   animation**; it moves on by itself after about 2.6 seconds to the price and scope screen, on the
   same URL. The prototype joins the two: `/__variants?v=c` accepts into `/__variants?s=quote&v=b`.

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
- Seconds kept on the time-left pill. Pay shown as an estimate with its range; the button reads
  "Accept job".

## Still open (ask the founder)

- Should his pay follow the quote after he accepts, or freeze at the offer figure? Recommended:
  follow, since he is the one editing it.
- "Ask Ben" on the quote check appears only when a line is at its limit (there is no backend to send
  an unchanged quote to Ben). Recommended: keep.
- On a small phone the AI summary runs under the Accept bar. Options: merge the pills and chips into
  one row (recommended), cap the summary at two lines, or drop the day-total pill.

## Then: the price and scope screen (after he accepts)

Approved the same day, after the offer. The prototype is `apps/web/e2e/QuoteVariants.tsx`; open
`http://127.0.0.1:4173/__variants?s=quote&v=b` at phone width (`?s=quote` alone shows the three
layouts compared; the founder chose B, one line at a time). It replaces today's quote check on the
same `/jobs/:id` page. The pay in the prototype moves by a stand-in amount; the real screen calls the
live preview route (`handymanQuotePreview`) on `feat/handyman-job-page`.

- **No header, and no pay on the line pages.** The founder wants him to judge each line on time,
  not money: a pay figure moving beside the stepper teaches him that "+" is money. The line pages
  show no pay and no change pill. His pay appears once, on the review page, above Send: "Your pay
  £96 + £21.45 materials back" (the material total at list cost), with no "+£8" change shown. The
  offer screen still shows pay: that is where he decides whether he wants the job. The live preview
  route still prices the edited quote for the review page. Never the customer's price.
- **One line per page, swiped** (scroll snap), with progress dots and "Line 1 of 2". **Every line
  page uses one fixed template, so nothing moves between swipes**:
  - A scrolling top area: "Line n of N" with its pills, the title on one line (ellipsis), the media
    mosaic at a fixed height ("No photos for this line" tile when there are none), Steps capped at
    four with "+n more", Assumes capped at two with "+n more", and no Back link (he swipes back, or taps a line on the review page). **Remove is a bin icon**, a
    44px outline circle at the top right of the "Line n of N" row, no words; its accessible name is
    "Not needed: remove <line> from the quote".
  - A **pinned decision block** just above the bar, identical on every line: the stepper (fixed-width
    time so the − and + never shift; the label under it a fixed height), the step track, and a
    one-row materials summary ("Materials · 1 × 35mm ceramic tap cartridge" and a pencil icon in an
    outline circle, no "Change" text) that opens a
    materials sheet (the − / + pills, the quick-add list, "Search the full list", Done).
  - Proven in the prototype: on both lines the title, the mosaic, the stepper buttons, the track and
    the materials row sit at the same pixel positions. Keep that as a browser test.
- **Photos and video swiped in place** (founder, 8 Oct 2026, replacing the mosaic and its full-screen
  viewer): one strip at a fixed 180px height, each photo or video full width, swiped with scroll snap,
  a "2 / 4" counter top right and dots at the bottom; a video shows "▶ 0:06" and plays muted while in
  view, with a Pause button (same rules as the offer). **The strip contains its own swipe**
  (`overscroll-behavior-x: contain`): a swipe on the photo moves the photos and stops at the last
  one; a swipe anywhere else moves to the next line. Prove this on a real iPhone (the iPhone
  journeys), not only in desktop emulation. No photos: a "No photos for this line" tile of the same
  height. Each photo and video has a **full-screen button** (an expand icon, 44px, dark circle, top left;
  accessible name "Full screen: <caption>"): it opens full screen at that item, swiped through the
  rest with a "3 / 4" counter and the caption, video with controls; Close (focused on open) and Esc
  close it. AI marks show on these photos too.
- **Why this line** (between the media and Steps): the order follows how tradespeople decide
  (recognition-primed decision making, Klein): evidence first, then run the job in the head (steps),
  then what might not fit (assumes), then judge the time against what is typical. A box with an
  amber left edge: "Why this line", the customer's own words in quotes clamped to two lines, "Their
  message · 3 photos · 1 video", and a **down chevron** on the right. Tapping the box opens the
  conversation **in place** (no sheet, no "See context" text): the part of the thread this line came
  from as bubbles with the date, then "How we read it". The chevron flips up; tapping again closes.
  Accessible name says "Show/Hide the conversation"; `aria-expanded` set. It sits in the scrolling
  area, so the pinned decision block never moves.
- **Steps**: a short ordered list, each with a solid dot, the dots and the line joining them flowing
  in colour from amber (first) to green (last), blended from the tokens with `color-mix`. No symbols
  or icons. Read-only for him (recommended).
- **Assumes**: bullet list of what the time depends on, read-only (no Edit: founder removed it, 8 Oct
  2026; changing the wording is for the agent later, and "Not sure" covers doubt), with the quiet line
  "If any of these turn out wrong, you are covered."
- **Time stepper reads "about"** (founder, 8 Oct 2026): a small "About" over the time in plain
  quarter hours ("¾ hour", "1 hour", "1¼ hours"), steps still 15 minutes underneath; the track
  labels in the same short form (½h, ¾h, 1h, 1¼h, 1½h). **No label under the time**: "Most popular"
  and "Usually takes" were removed; the bold middle mark on the track is the usual time. Real
  completion data (backend 1) still sets that middle mark when there is enough of it.
- **Step track**: five marks, two steps either side of the usual time, each labelled with its time
  only; the middle time slightly larger (14px against 11px). A simple outline rabbit under the shortest and
  outline tortoise under the longest (drawn in the prototype as `Rabbit` and `Tortoise`), muted
  grey until reached, then amber. The outer marks are outside his envelope:
  reaching one puts a "Goes to Ben" pill on the line.
- **Materials · paid back at cost** (in the materials sheet): each a pill with − and + built in (44px
  each) and its line cost ("£25.00"); nought removes it; a short list of likely materials for the
  job's category with their cost, one tap each, and "Search the full list".
- **Not sure, sorted at the end.** "Not sure" opens a short sheet, "What would help?", with five icon
  tiles in one row, each a simple outline icon with a short word under it: Photo (camera), Video
  (video camera), Measure (ruler), Visit (house), Other (speech bubble); 72px tall, accessible names
  "Needs a photo" and so on. **One tap on a tile marks
  the line not sure with that need and moves to the next line**: no confirm button. Opening it again
  on the same line adds another need. Nothing is sent yet. "Looks right" marks it ready. Each line
  shows "Looks right" or "Not sure" at the top, and a not-sure line's dot is pale amber. He can go
  back and change either.
- **Split bar on each line page, swipe-app style (yes or unsure)**: a smaller outlined "? Not sure"
  (about a third) beside a bigger amber "✓ Looks right" (about two thirds), both 64px tall. "Not
  sure" opens the need-more-info sheet for that line; its accessible name says so. "Looks right"
  moves to the next line, or to review from the last. No skip: the only way to send is through every
  line.
- **Review page, all lines ready**, top to bottom, everything he wants before he commits:
  - **At a glance**: "2 lines · 2h 45m work · Fits Thu pm" (total of the line times; the fit from
    the handyman day route, as on the offer; hidden when the job is not in his suggested day).
  - **Your changes**: each line whose time differs from the draft, "1h → 1h 15m" (and "· Ben" when
    outside), tap to jump back; or "None. Sending the draft as it was." From `aiMinutes` per line.
  - **What the customer will see**: each line with its time and a "Steps and assumptions" toggle
    showing what the customer is told, the two kept visually apart: Steps as the same amber to
    green dot track as the line pages, and Assumes in a pale amber box with its own heading and
    bullets; "Not included"; "+ Add work from the list".
  - **To pick up**: the shopping list, "1 × 35mm ceramic tap cartridge", from the line materials.
  - **What happens next**: the customer gets the quote link; they pick a day and pay the deposit; it
    lands in your diary and we tell you.
  - Then his pay once ("Your pay £96 + £21.45 materials back"), **Send quote** (or "Send to Ben
    first" when a line is outside) and "Ask Ben". All of this is frontend over data the routes
    already carry, except steps (backend 2).
- **Review page, some lines not sure**: two groups, "Ready to quote · 1" (each line with its time)
  and "Needs more info · 1" (each with "Needs a photo and measurements"); a tap on either jumps back
  to the line. Then **the message, already written and ready to send** (founder, 8 Oct 2026: the
  message is the priority whenever any line is not sure, always the default, even when a line needs a
  visit). "Message ready to send" with three round icons beside it, message lit amber: message,
  call (phone) and book a visit (calendar). A tap on call or visit swaps the draft and the button; no
  radio list and no wording under each choice. The choices behind the icons:
  - **Message the customer** (the default): everything asked in one message, once, **in his voice**
    (he holds the conversation from acceptance, see "One voice at a time"). He sees the message
    before it goes. **No partial quotes** (founder, 8 Oct 2026): a quote goes only when every line
    is ready, so there is no "send the ready items now" choice.
  - **Call the customer**: through the Handy number; he updates the lines after.
  - **Book a visit**: the customer books it themselves
    from a link; Ben is not involved. "We'd like to pop round and take a proper look at the hallway
    wall hole before we quote. Pick a time that suits you here: [link]". Afterwards: "Sent. They
    pick a time from the link." **The visit booking link is a roadmap item** (founder, 8 Oct 2026):
    until it exists, keep this route out of the build or hide it.
  - The button follows the choice: "Send message", "Call Alex", "Send visit link".
    No pay on this page ("Your pay shows once every line is ready"). Afterwards: "Sent. The desk
    asked once. The lines come back to you here when there is something new."

Backend for Why this line: when scoping and the estimator build a line, record its evidence with
it: the source message ids, the media ids and a one or two sentence rationale. The view sends the
handyman the line's quoted words, the excerpt of the thread and the rationale. **The excerpt must be
redacted before it reaches him**: no address, postcode beyond the district, phone number or email
until the job is booked (decision C5 and the data protection rules), since customers often type their
address into the thread. The customer's words live in the conversation record, never in an event
payload.

### The whole conversation: where it is reachable

Placed by the handyman's order of thinking (founder, 8 Oct 2026):

- **Offer: not at all.** The AI summary is enough to decide, and before acceptance the thread is
  bloat and a privacy risk.
- **Each line: the excerpt** in Why this line, and at its end a **"Whole conversation"** link that
  opens the full thread with this line's messages highlighted and scrolled into view.
- **Anywhere in price and scope: a chat icon** (44px outline circle) at the right of the top bar,
  beside the progress dots, opening the full thread. A symbol the onboarding wizard teaches.
- **Review (both the ready and the not-sure versions): "What they asked for"** at the top. Every
  request the customer made in the thread, each with: a tick and "Covered by: <line>"; or, when no
  line covers it, an amber border, "!" and "Not on the quote" with "+ Add it" and "Leave it out"
  ("Left out on purpose" afterwards). Each has a chat icon that opens the thread at the message it
  came from. Removing a line turns its request into "Not on the quote". This is the check that
  catches missed work before the quote goes.
- **On the day: the full thread on the job sheet**, unredacted once booked.

The full thread shown before booking is redacted (no address, full postcode, phone or email), shown
as "[Address hidden until the job is booked]". Backend: scoping lists the customer's requests from
the whole thread with the message each came from, and maps each to the quote line that covers it
(or none); the view sends the requests, the mapping and the redacted thread.

### WhatsApp templates to submit for approval

Every message on the not-sure routes leaves through the one outbound gate as an approved WhatsApp
template, the same pattern as `HANDYMAN_NOTICE_TEMPLATE` (`handy_handyman_notice`) in
`packages/comms/src/handyman-notice.ts`: a named template constant and named variables, with the
rendered body kept for the record. Meta approves the fixed words; only the variables change, so
the fixed words must read right for one item or several. Submitting templates is the founder's own
action (ruling 54). Drafts, category Utility, language English (UK); in Meta's editor the named
variables become `{{1}}`, `{{2}}` and so on, each with the sample value shown:

1. `handy_quote_more_info` (nothing ready yet). "Hi {{first_name}}, it's {{handyman_name}}, your
   handyman. To finish your quote I need {{needed}}. You can reply here." Samples: Alex; Sam; "a
   video of the hallway wall hole".
2. `handy_quote_more_info_part` (some lines ready, quote held). "Hi {{first_name}}, it's
   {{handyman_name}}, your handyman. I can already price the {{ready_items}}. To finish your quote I
   need {{needed}}. You can reply here." Samples: Alex; Sam; "dripping kitchen tap"; "a video of the
   hallway wall hole".
3. `handy_visit_link` (book a visit; needs the roadmap booking link). "Hi {{first_name}}, it's
   {{handyman_name}}, your handyman. I'd like to take a proper look at the {{items}} before I
   quote. Tap below to pick a time that suits you." URL button "Pick a time" with a dynamic suffix
   (the visit booking token). Samples: Alex; Sam; "hallway wall hole".
4. ~~`handy_quote_part_sent`~~ dropped: no partial quotes (founder, 8 Oct 2026).

Meta's rules the drafts already follow: no variable at the very start or end of the body, no two
variables side by side, a sample for each. `needed`, `ready_items` and `items` are built from the
line titles and the picked needs ("a photo and measurements of the hallway wall hole"): never a
price, an address or anything the customer wrote. Inside the 24-hour window the same template is
still used, so the customer always sees the same words.

Backend this screen needs:

1. **Typical real time per kind of work.** From the progress events (arrived, signed off), the median
   time handymen actually took, per SKU or job category. Count only jobs where the time can be
   attributed: single-line jobs, or apportion multi-line jobs by estimate. Expose it with the number
   of jobs behind it; "Most popular" shows only above a threshold (suggest 10 jobs).
2. **Per line wording** on `HandymanQuoteView`: steps, assumptions and not-included. Assumptions and
   not-included are stored already; the view does not send them. **Steps are new**: the estimator
   writes a short ordered list per line, stored with the line.
3. **A services catalogue** on the view for "Add work from the list" (today `catalogue` is materials
   only). The decision route already accepts `add`, `remove`, `assumptions` and `notIncluded`.
4. **Likely materials** per job category, for the quick-add list (the price list, filtered).
5. **Material list costs to the handyman.** Today the view sends names only, on purpose ("No costs").
   Showing what he is paid back needs the list cost per item. Not the customer's marked-up price.
   **Awaiting the founder's yes.**
6. **Not sure and the three routes.** A per-line verdict (ready, or not sure with what is needed)
   stored with its event. The desk composes one message from all the not-sure lines and sends it
   through the one outbound gate, once (rulings: one voice; ask for photos once, do not insist). The
   customer's replies attach to each line's task, and the handyman is told the lines are back. A
   visit is booked by the customer from a booking link (roadmap); ruling 159 still counts a job that
   needs a survey as complex, so Ben can see it, but he does not book it. The call uses the
   existing bridged call. No partial quotes: a quote is sent only when every line is ready.

Still open on this screen: material costs to the handyman (5 above); whether the customer sees the steps on their quote (recommended yes).

## Review page headline (founder, 8 Oct 2026)

The ready review opens with **the same headline as the offer, for the whole quote**: a small amber
"About", the total pay big and bold ("£63"), then "for 2½ hours' work" (the total of his line times
in the plain scale), then small "+ £21.45 materials paid back". It moves with his steps and any
Wrong-fix redraft (a redrafted tap took it to "About £75 / for 3 hours' work"). Below it: the flags,
"What the customer will see" (collapsed), then Send quote and Ask Ben, with **no pay line by the
button** (the headline carries it) and **no size or week block** (removed). This supersedes the
review description further up (summary strip, "2h 30m of work · they pick from your free time"
block, and "Your pay £63" above Send). In the prototype, pay follows his time at a £200, 8-hour day.

## His quote, skinned as his (founder, 8 Oct 2026)

The review's collapsed section is now "Your quote, as the customer sees it", drawn as a basic quote
document **from him**, to make him feel it is his work going out: white paper; a navy header with
the Handy wordmark and "QUOTE"; **his profile** (his photo, the design system's `Avatar` with
initials when there is none; his name; "Your handyman"; chips "★ 4.9 · 126 jobs", "Vetted by
Handy", "Insured"); "For Alex · Nottingham NG5" (area only before booking); each line with its time
and the Steps and assumptions toggle; Not included; and a total row reading "Price shown to the
customer", because the handyman never sees the customer's price (decision C1). "+ Add work from the
list" is gone (he never builds a line by hand). This matches signed decision C4 in
`docs/design/v1-screens.html` (the handyman's name, checks and rating on the quote). Backend: his
profile photo, rating, job count and check status on the quote view.

## The review page is his quote (founder, 8 Oct 2026; supersedes the two sections above)

The whole ready review page **is the quote document**, always open (no disclosure, no separate
headline at the top): any flag (a request no line covers) above it; then the paper quote from him:
navy header with the wordmark and "QUOTE", his profile, "For Alex · Nottingham NG5", each line with
its time and the Steps and assumptions toggle, Not included; and at the bottom, in place of a total,
**his earnings printed on the quote itself where a total would sit, under a navy rule, not in a separate band (founder, 8 Oct 2026): "You earn · only you see this", "About £63", "for 2½ hours' work",
"+ £21.45 materials paid back"**, moving with his steps and redrafts. The customer's price never
appears. The green all-clear row is gone (the quote itself shows all is well). Then **Send quote
only** (no Ask Ben), in a bar exactly the same size and position as the line pages' Not sure /
Looks right bar (64px button), so the bottom of the screen never changes as he swipes.

## Full-screen quote, with the conversation and a call (founder, 8 Oct 2026)

The last slide is the quote edge to edge: no card margin, the paper fills the screen, and a flag (if
any) sits in a dark strip above it. Contact lives where the customer is named, in the "For Alex ·
Nottingham NG5" row, as two 44px icons and nothing else:

- **Conversation** (speech bubble): opens the whole thread full screen, details hidden until booked,
  with a "Write to Alex" box at the bottom. What he sends goes out through the Handy number, through
  the one gate (`sendMessage`), and is shown as "From you, through the Handy number".
- **Call** (phone): rings Alex through the Handy number (the existing call bridge), his number
  hidden. No status line under the row.

Backend this needs: a handyman write to the customer's thread before booking (the handyman's thread
write exists for booked jobs; it must go through the desk's guards and the gate), and the call
command allowed at the quote stage. **Open question:** before booking, does the handyman talk to the
customer directly, or does the desk stay the one voice and his words go via it? The prototype
assumes direct, through the Handy number. Splitting the conversation icon into separate Thread and
Message icons is a one-line change if wanted.

## The WhatsApp 24-hour window and the handyman (founder, 8 Oct 2026)

Free text reaches a customer on WhatsApp only within 24 hours of their last message; the gate
already refuses it outside, on every channel (rule 7 in `packages/comms/src/gate.ts`, ruling 34). An
approved template may go at any time; the bridged call works whatever the window. **He never sees
"24 hours".** Three parts:

1. **Fixed moments are taps, not typing**, each an approved utility template with quick-reply
   buttons. Drafts below.
2. **Typed message, window shut: nudge, then hold (founder chose this, 8 Oct 2026).** His first
   message sends the nudge template once; his words are held, shown dimmed with "Waiting · goes when
   Alex replies", and go through the gate automatically when Alex replies (the reply opens the
   window). Further messages while waiting are held too, with no second nudge. The call icon is the
   instant route. Declined: his words inside a template variable (Meta rejection and number-quality
   risk), and no typing at all once shut.
3. **Replies keep the window open**: every template carries quick-reply buttons.

When the window is open, or shut but nothing is waiting, the message box says nothing (founder,
9 Oct 2026). Once a message is waiting one line says so: after the nudge, "Alex has been nudged. Your messages go when
they reply." (amber dot). Prototype: `/__variants?s=quote&v=b&window=shut`, with a "Prototype only:
Alex replies" link to play the reply.

**Needs the captain's word as a new ruling:** ruling 58 declined a general reopening template "for
now". The nudge is narrower (only for a handyman's held message), but it is a new template.

Backend: a held outbound turn (a message state "held for window", released by the next inbound
turn on the thread, through the gate, with its own events); one nudge per held batch; the held words
stay in the turn row, never in an event payload.

Template drafts (utility; Meta approval needed; no variable at the start or end, none side by side):

- `handy_handyman_question` (the nudge). "Hi {{first_name}}, it's {{handyman_name}}, your handyman.
  I have a quick question about your {{items}}. Reply here and I'll send it over." Quick reply: "Go
  ahead".
- `handy_on_my_way`. "Hi {{first_name}}, it's {{handyman_name}}. I'm on my way and should be with
  you around {{eta}}. Reply here if anything has changed." Quick reply: "See you then".
- `handy_running_late`. "Hi {{first_name}}, it's {{handyman_name}}. I'm running about {{minutes}}
  minutes late, sorry. Reply here if that's a problem." Quick replies: "That's fine", "Can we move
  it?".
- `handy_arrived`. "Hi {{first_name}}, it's {{handyman_name}}. I'm outside now for your booking. See
  you in a moment."
- `handy_cant_get_in`. "Hi {{first_name}}, it's {{handyman_name}}. I'm at the door for your booking
  but can't get in. Reply here or call this number." Quick reply: "Coming now".
- `handy_move_booking`. "Hi {{first_name}}, it's {{handyman_name}}. I need to move your booking on
  {{day}}, sorry. Tap below to pick a new time that suits you." URL button "Pick a time".
- `handy_job_done`. "Hi {{first_name}}, it's {{handyman_name}}. All done: {{items}}. Tap below to see
  the photos and your invoice." URL button "See the job".

All speak as him (V1: he holds the thread from acceptance).

Already covered: asking for more info and the visit link (above), the follow-up after a call
(`post_call_followup_v1`, ruling 49), and the approved quote link (`quote_ready_link`).

## One voice at a time: V1, the agent stops when he accepts (founder, 8 Oct 2026)

The AI and the handyman never speak to the customer in the same stretch. The conversation has one
holder at a time:

- **The AI scopes** the enquiry and holds the thread until a handyman accepts the offer.
- **He holds it from acceptance.** One fixed line from Handy tells the customer: "Sam, your
  handyman, will take it from here." From then on the AI sends nothing in the chat and drafts
  nothing: V1 stops it outright. He uses the four preset taps that exist (on my way, running late,
  arrived, need access), the not-sure taps, his own words, or the call. Every word he sends still goes through the desk's guards and the gate (ruling 262).
- **Handy's fixed messages still go** while he holds it: the quote link, payment receipt, booking
  confirmation and reminders. They are system templates, not a voice.
- **It comes back to the desk** only when his hold ends: he declines, is reassigned, or the offer
  lapses. The customer is told in one fixed line. Ben can take it over from either holder at any
  time, as now.
- **If he is slow,** an unanswered customer message goes to Ben's exceptions queue after a set time
  (to be set), never back to the AI, so two voices never creep back.
- Templates sent on his behalf speak as him: "Hi Alex, it's Sam, your handyman."

Backend: the conversation's `control` (today `human` or not, rule 3 in
`packages/comms/src/gate.ts`) gains a handyman holder, set in the same transaction as the offer's
acceptance and cleared with its end; the gate refuses an `agent:` send to a customer while a
handyman holds the thread, and the worker does not start a desk turn for that customer; a
response clock for his unanswered customer message feeds the exceptions queue.

**Needs the captain's word as a new ruling:** ruling 262 lets the assigned handyman message the
customer once the job is live; this extends it to before booking, from acceptance.

### After V1: his assistant, earned in stages, each behind green journeys

The goal (founder, 8 Oct 2026): Handy OS empowers the handyman, so the customer deals with **Sam
and Sam's assistant at Handy**: his name and relationship, none of the admin. The assistant never
starts a question, answers only from facts on the job, sends what his taps asked for, turns anything
else into a one-tap card for him (price disputes and complaints to Ben), stays silent on a topic he
is handling, and never contradicts him. He sets how much it does at onboarding ("Answer booking and
payment questions for me", "Ask me before saying yes to extra work", always on).

1. **Drafts only (shadow).** The assistant writes a reply to each customer message; he sends it with
   one tap, edits it, or ignores it. Nothing reaches the customer without his tap. This cuts his
   work at once and measures the assistant on real threads: how often he sends a draft unchanged.
2. **Speaks for routine, his settings on.** Booking, payment and what-is-included answers go
   without him, in the assistant's own name. Switched on only when stage 1's unchanged-send rate is
   high and the journeys for it are green.
3. **Voice.** He says what he wants; the assistant proposes it; he approves with one tap (see
   "Roadmap, not this build").

Each stage needs: a desk guard that refuses an assistant question not traced to his tap; journeys
covering the switch (he speaks, the assistant yields; the customer asks something off the facts; he
is slow); and the captain's ruling. The templates' voice follows the stage: V1 speaks as him ("it's
Sam, your handyman"); stage 2 adds "Sam's assistant at Handy" for the routine ones.

## Leaner pages, on trial (founder, 8 Oct 2026)

Prototype switch `&lean=1` (`/__variants?s=quote&v=b&lean=1`) plays both changes beside the current
pages, for the founder to choose:

- **Contact in one place:** a slim top bar on every page, "Alex · NG5", the page dots, then three
  icons: message, call, book a visit. The message icon carries an amber dot when a line is not sure;
  it opens the whole conversation with the drafted ask ready above the box ("Send this"). Visit opens
  a sheet with the visit-link message. The icons leave the quote paper, so the quote is only the
  quote, and the not-sure page shows the drafted message alone.
- **Line pages show less:** title, a taller photo strip, one summary row ("Isolate water and swap the
  cartridge · 4 steps · 2 assumptions", arrow) that opens the steps and assumptions in a sheet, then
  the time, materials and the two buttons as before. About three lines of text instead of fifteen.
- **No thread on the line page (founder, 8 Oct 2026).** The AI reads the thread as well as he would;
  his judgement is trade judgement on the photos against the AI's assumptions, and his sign-off. The
  whole conversation stays one tap away on the top bar's message icon. Anything the AI is unsure of
  shows as an assumption or is settled by the desk before the offer, never left for him to find.

## Earnings on the quote, against the local average (founder, 8 Oct 2026)

The earnings sit on the quote as a totals box, not a band: "Your earnings · only you see this";
"Your pay, for 2½ hours' work" with "About £63" large on the right; "Materials, paid back at cost
£21.45" under a dashed rule; then **where it sits**: "Works out at £200 a day" with a tag (Above,
About or Below average) and a scale from low to high with a tick for the local average and his
marker. Day, never hour (handymen think in day rates).

**Open: the source of the average.** The prototype's figures (Nottingham £120 low, £175 average,
£250 high) are invented stand-ins in `AREA_DAY`. Real ones need a defensible source per area:
our own paid jobs once there are enough, before that a published survey of handyman day rates.
The tag must never be wrong in his disfavour, so with no source the scale is hidden, not guessed.

## Templated messages: tap-to-send chips in the conversation (founder, 8 Oct 2026)

Above the "Write to Alex" box, a row of chips for the messages that fit the job's stage. A tap
opens a small sheet: the message exactly as Alex will see it (the fixed words Meta approved, the
variables marked), any gap filled by picking, never typing ("With you in: 10, 20, 30, 45 min";
"Late by: 15, 30, 45 min"), the quick replies Alex will get, then Send. It lands in the thread as
"Template · from you, through the Handy number". Chips always deliver, window open or shut; only his
own typing is subject to the nudge and hold.

- Checking the quote: **Ask for what's missing** (amber dot when a line is not sure; it is the
  drafted ask and replaces the old "ready to send" block), **Send a visit link**.
- Booked: **Move the booking** (plus **Confirm the item is there** when the customer supplies it).
- On the day: **On my way**, **Running late**, **Arrived**, **Can't get in**.
- Done: **Job done**.
- Window shut, any stage: **the nudge is baked into Send** (founder, 9 Oct 2026; replaces the
  Nudge button and the greyed Send). He types and taps Send as always. If the window has shut, that
  first send also sends the nudge (`handy_handyman_question`) and his words wait, shown dimmed with
  "Waiting · goes when Alex replies", and go the moment Alex replies. One line then shows: "Alex has
  been nudged. Your messages go when they reply." Before he sends, nothing is shown. Ben's desk sees the
  waiting messages exactly as he does; Alex sees only the nudge until they reply. **Open: if Alex
  never replies**, recommended: after a set time (24 hours) the waiting messages go to Ben's
  exceptions queue and he is told "Alex hasn't replied. Ben's on it", never back to the AI. No general
  "picking this back up" template: Meta would likely class it as marketing, and ruling 58 declined
  one.

These are the four presets that exist (`on_my_way`, `running_late`, `arrived`, `need_access` in
`packages/comms/src/handyman-thread.ts`) and the `HANDYMAN_MESSAGE_TEMPLATES` list, extended with the
drafts above: one list, not a second. Prototype: the conversation sheet has a "Prototype only"
stage switch, or `&stage=booked|day|after`.

## His line page: the fix and the evidence, no steps (founder, 9 Oct 2026)

He does not need the steps: he is a tradesman, and the steps exist for the time estimate and for
the customer's "what's included". They stay on the quote (the customer's view) and leave his line
page. He needs the assumptions that move the price, against the photos. The lean line page
(`&lean=1`) is now:

1. **Title** beside the bin (the "Line 1 of 2" row is gone; the dots say it).
2. **The photos**, a little shorter.
3. **The fix, as chips**: the AI's likely fix first, marked "Likely", then the alternatives ("Swap
   cartridge · Replace tap · Reseal base"; "Patch · New board section"). A tap switches the line,
   and the time, assumptions, materials and pay follow at once; a tap on Likely puts it back. This
   replaces Wrong fix as the main route (it stays under Not sure for "something else").
4. **What the price assumes**, only the one to three that change the price if wrong. One backed by
   a customer photo has a camera icon and a tap jumps the photos to it ("Isolation valve under the
   sink works" goes to the valve photo). One no photo shows has a dashed amber edge and a "No photo"
   tag; a tap opens Not sure with Photo picked. Under them: "If any of these turn out wrong, you
   are covered."
5. **Time**: "About 1 hour" between two round buttons, the rabbit (less time) and the tortoise
   (more time) in place of minus and plus (founder, 9 Oct 2026). The row of quarter-hour dots with
   the rabbit and tortoise under its ends is gone. Then materials, Not sure, Looks right, as before.

Backend: the estimator returns the ranked fixes with their own assumptions, and each assumption
names the photo that shows it, or none (scoping and the task-type registry, see
`handyman-quote-scenarios.md`). Assumptions are worded short ("Takes a standard 35mm cartridge").

## Thumb reach, Tinder-style (founder, 9 Oct 2026)

Bottom third decides and adjusts; the middle is looked at and tapped now and then; the top holds the
rare and the risky. In the lean pages (`&lean=1`):

1. **Swipe the line card to decide.** Right is Looks right, left is Not sure; the card follows the
   thumb and tilts, with a green "LOOKS RIGHT" or amber "NOT SURE" stamp fading in, and past 90px
   it decides and the next line comes in. The big buttons stay for anyone who taps. The lines no
   longer scroll sideways by hand, so the swipe always means a decision.
2. **Undo** between the two big buttons, small and round (Tinder's rewind): back one line, and that
   line's verdict is cleared. The dots in the top bar are buttons too, to jump to any line or the
   quote.
3. **Photos step by tapping the left or right half**, with thin bars across the top in place of the
   dots. The horizontal swipe is the decision's alone.
4. **The fix is chosen in one place.** "Other fix" is the last chip (none of the AI's fixes is
   right: the line is marked Not sure for a different fix, and Ben's desk sorts it). Wrong fix has
   left the Not sure sheet, which now reads Photo, Video, Measure, Visit, Other: Not sure only ever
   means "I need more to price this". The chips wrap rather than scroll, so no sideways scroll
   fights the card swipe.
5. **The sticky bar is three round icons, no words** (founder, 9 Oct 2026): an amber-ringed "?"
   (Not sure, 68px) on the left, a small grey undo arrow (48px) in the middle, and a filled amber
   tick (Looks right, 80px, the largest) on the right, under the thumb. Each has a spoken label; the
   onboarding wizard teaches the three symbols.
6. Rabbit and tortoise stay just above the round buttons; remove line stays top right; contact stays
   in the top bar. The offer keeps one big Accept and a quiet Decline link: no Tinder cross, so
   saying no never becomes a reflex.

## The conversation shows what happened, not only what was said (founder, 9 Oct 2026)

Between the messages, in time order, small centred rows for the job's events: "3 photos and a video
received", "Handed to Sam · the AI stops here", "Call · 4 min · through the Handy number" (or
"Missed call from Alex" in amber), "Quote sent · 2 lines" (never the customer's price), "Quote
accepted · deposit paid" and "Booked · Thursday morning" in green, "Visit link sent", "Visit
booked", "Paid in full". They are read from the event record that every state change already
writes (ids and state only), merged with the channel turns into one timeline: nothing is stored
twice. Before booking the header says "Their WhatsApp · details hidden until booked" and the
address is hidden; after it, "Their WhatsApp" and "[Address shared · on the job]". The conversation
closes with a round cross icon. Prototype: open the conversation and use the stage switch, or
`&stage=booked|day|after`.

On the line page the cover line is now short, with a shield icon: "Wrong? Covered by the Handy
guarantee" (founder, 9 Oct 2026).

## His way out to his account (founder, 9 Oct 2026)

From the job pages he can always reach his own account: his avatar sits at the top left of the top
bar, before "Alex · NG5" (top: rare, out of the thumb's way). A tap opens a sheet with his name and
three rows: **My work** (offers, quotes to check, booked jobs; the quote he is checking is saved and
waits in "Quotes to check"), **My profile and picks**, **Sign out**. The real build: My work is the
Work tab, the quote's verdicts and changes persist so leaving loses nothing, and Sign out goes
through the existing auth seam. Prototype: tap "SS" on `&lean=1`.

## The Work tab, in the same style (founder, 9 Oct 2026; prototype `/__variants?s=work`)

The rest of the handyman app follows the offer and quote pages, page by page: Work tab first, then
On the day, then his messages and his profile. The Work tab:

- **Top:** his avatar (account sheet: profile and picks, sign out), "My work", and one glance line:
  "2 need you · today, shelves in the box room". Only what he can act on now is counted; a quote
  waiting on Alex is not.
- **New offers** (amber, first, because they are timed): photo, job name, "About £63 · 2½ hours",
  "12 min · NG5 · this week", his four picks as icons only (green met, amber missed), and the small
  countdown ring. Opens the offer.
- **Quotes to check** (amber): photo, job name, a bar per line (green checked, amber not sure, grey
  not yet) and its state ("1 of 3 lines checked", or "Waiting for Alex's photo" in amber with a
  clock). Opens the quote at the line he left.
- **With the customer:** "Quote sent · about £38 for you", sent how long ago.
- **Booked:** a date tile (today outlined amber, "Today 9"; "Thu 15"), job name, "Morning · NG7",
  "About £50 · deposit paid" in green. Dates appear only once the customer has booked.
- **Bottom tab bar** in thumb reach: Work (with the "need you" count), Today, Messages (unread
  count). Today and Messages are the next pages to design.

Real data: `handymanWork` already returns offers, toApprove, quoted and booked
(`apps/web/src/screens/HandymanWork.tsx`); it needs per-line verdicts for the progress bars, the
waiting reason, a thumbnail per job, and the pick fit per offer.

## Today: the job on the day, one big next step (founder, 9 Oct 2026; prototype `/__variants?s=today`)

Uber-driver style: the day's job on top, one big amber button at the bottom for the next step, a
five-part bar under the title showing where he is. Steps:

1. **Before he goes:** the job card (job, morning, Alex, NG7, drive time) with round icons for
   directions, message and call; "With Alex in" picks (10, 20, 30, 45 min); "Bring" (stud finder,
   drill, brackets, from the quote's kit and materials). Button: **I'm on my way** ("Alex is told
   you'll be there in about 20 min": the on-my-way template, ETA filled from his pick).
2. **On the way:** "Alex knows you're on the way"; Running late and Can't get in as chips (their
   templates). Button: **I'm here**.
3. **Check before you start** (new; the arrival check from the scenarios doc): each of the quote's
   assumptions with Yes or No. A No shows its fallback in an amber dashed box ("No stud: heavy-duty
   fixings · About ½ hour more. Alex approves it on their phone"; "Not there: we rebook · Your
   call-out is paid"). **Start the work** stays greyed ("Check each one first") until every one is
   answered.
4. **The work:** each line with a Before and an After photo tile (taken tiles show the photo and a
   tick); "Found more work" (described, never priced: the engine or Ben prices it, as today) and
   "Add a receipt" (the existing receipt flow). **Job done** stays greyed until every line has its
   After photo.
5. **Done:** a green tick, "Shelves in the box room, done", "About £50", "Paid Friday · photos sent
   to Alex with the invoice", and the next booked job.

Today's tab bar is the same as the Work tab's. Real build: `JobDay.tsx` already has on my way,
arrived, finish, before and after photos per task, receipts and extra work; new are the arrival
check (assumptions and fallbacks from the quote version, the customer's one-tap approval of a
fallback, and its price through the one price writer), the bring list, and the ETA pick. **Open:**
"Paid Friday" assumes a payout day; contractor payouts have no live provider yet, so the real words
wait on that. A triggered fallback should move the "About £" on the done screen.

## Messages: his inbox across jobs (founder, 9 Oct 2026; prototype `/__variants?s=messages`)

One row per job's conversation: the job photo (Handy's team as an amber "H"), the customer's first
name, the job and area, the last thing that happened, and the time. **Needs a reply** comes first,
in amber, with an unread dot: the customer wrote last and he has not answered. Then **Everything
else** by time: a conversation with a waiting message shows "Waiting · goes when Jordan replies" in
amber with a clock; one whose latest thing is an event shows it in green ("Quote accepted · deposit
paid"); Ben at Handy sits in the same list as "Your team". A row opens that job's conversation
(the same sheet as from the job, with its chips and event rows). The glance line: "1 needs a reply
· all through the Handy number". Same tab bar.

The new quote pages are now the default in the prototype (`lean`); `&lean=0` shows the old ones for
comparison. The offer's Accept lands on the new pages.

## Wrong fix: one tap to the right job (founder, 8 Oct 2026)

When the drafted repair is not right for the issue. The **AI drafting the quote prepares one or two
alternative fixes with each line**, each a whole job with its own steps, time, assumptions and
materials (for "Fix the dripping kitchen tap": "Replace the kitchen tap", about 1½ hours, with a
standard mixer tap; "Reseal round the tap base", about ¾ hour). "Not sure" gets a sixth tile,
**Wrong fix** (swap-arrows icon; the tiles sit three to a row; Photo and Video stay separate tiles).
It opens "A different fix": the alternatives as one-tap rows with their time, and "Something else ·
the desk sorts it". Picking an alternative **redrafts the line in place** (new title, steps,
assumptions, time and materials, a "Redrafted" pill, the customer's words kept in Why this line)
and leaves him on it to check like any other line. "Something else" marks the line not sure with "a
different fix", which the desk or agent resolves; it is left out of the customer message. He never
builds a line by hand. Letting the customer choose between repair and replace stays on the roadmap
below.

## Roadmap, not this build: changing the job itself

Founder, 8 Oct 2026: park this for later, and design it for the agentic setup, where multi-step
changes are spoken (voice) or typed to an agent rather than tapped through screens.

The case: the draft says "fix the dripping tap", but the photos show the tap needs replacing. What
the handyman wants to say is one sentence, for example "this needs a new tap; give them the choice
of repair or replace; they can supply their own tap". That is three changes at once:

1. **Swap the line** for a similar job from the services catalogue (replace the mixer tap, replace
   tap and valves, re-seat and reseal), bringing that job's own steps, assumptions, materials and
   typical time, so his time is judged against the right job and not pushed out to Ben. "Not
   included: a new tap" goes. Why this line keeps the customer's words.
2. **Let the customer choose**: the quote carries both, repair or replace, and the customer picks
   one on their quote page. His pay shows for both.
3. **Supply your own**: a standard tap supplied, or the customer's own instead (on site before he
   arrives), shown on their quote.

How it should work when built: the agent turns his sentence into a proposed change to the quote,
shown as a before and after he approves with one tap; nothing changes without that approval. The
agent uses the same tools the screen would: the decision route's `remove` and `add` already exist;
quote options (customer picks one) and customer-supplied materials are new in quoting and on the
quote page, and need their own design. The engine still prices everything; the agent never types a
price.

Until then: "Not sure" covers it (ask for a photo of the tap body, or a visit), and once on site the
existing extra-work flow covers a tap that turns out to need replacing.

## Symbols over words, taught by onboarding

Founder, 8 Oct 2026: controls the handyman uses on every job can be symbols rather than explaining
text, because an **onboarding wizard will show handymen how to navigate the app** (a separate piece
of work; not built yet). So far that means: the bin to remove a line, the pencil to change materials, the expand icon for full screen, the swap
arrows for Wrong fix,
the chevron to open the conversation, the rabbit and tortoise, the step dots. Each still has a full accessible name, a 44px
target and a visible focus ring. The wizard must cover each of them; until it exists, consider a
one-time hint on first use.

## Rules that still apply

`AGENTS.md` throughout. packages/ui components and tokens only, 44px targets, visible focus, never
colour alone, decline always available. No em dashes, British English. `pnpm check` at zero and the
iPhone journeys (`pnpm e2e:iphone`) green. Reproduce as a user in the preview before calling it done.
