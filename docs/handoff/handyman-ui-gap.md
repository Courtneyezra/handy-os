# Handyman app: the prototype against the real app

Written 9 Oct 2026 for the hand back to the CLI. The founder's decision: **the preview prototypes are
the real UI/UX for the handyman app.** This document says, page by page, what the prototype shows,
what the real app has today, and what has to be built (UI, API data, backend, or a ruling) to make
the real app match. Read it with `handyman-offer-screen.md` (the design decisions and their reasons)
and `handyman-quote-scenarios.md` (the scoped jobs the flow was tested against).

## Where things are

|                | Prototype (preview only, `apps/web/e2e/`)                  | Real app (`apps/web/src/screens/`)                                  |
| -------------- | ---------------------------------------------------------- | ------------------------------------------------------------------- |
| Work tab       | `WorkVariants.tsx`, `/__variants?s=work`                   | `HandymanWork.tsx`, `/work`                                         |
| Offer          | `OfferVariants.tsx`, `/__variants?v=c`                     | `JobOffer.tsx` inside `JobPage.tsx`, `/jobs/:id`                    |
| Quote check    | `QuoteVariants.tsx` (B, lean), `/__variants?s=quote&v=b`   | `QuoteApproval.tsx` inside `JobPage.tsx`, `/jobs/:id/quote`         |
| Conversation   | `ThreadSheet` in `QuoteVariants.tsx`                       | `JobMessages.tsx`, `/jobs/:id/messages`                             |
| Messages inbox | `MessagesVariants.tsx`, `/__variants?s=messages`           | none                                                                |
| Today          | `TodayVariants.tsx`, `/__variants?s=today`                 | `SuggestedDay.tsx` (`/day`) and `JobDay.tsx` (inside the job sheet) |
| Sign-up picks  | `PicksSetup` in `OfferVariants.tsx`, `/__variants?s=picks` | none                                                                |

The prototypes use invented data and no API. The real screens on this branch include the earlier
`feat/handyman-job-page` work (one job page, grouped work cards, live pay preview). That branch is on
the old main (`86ef7ce`); main has moved on by #50 and #51 (`customerTimeframe` on `JobCard`,
`OfferCard.payPence` required). Rebase first.

Key: **UI** = screen work only, the data exists. **Data** = an existing route must return more.
**Backend** = new behaviour in a package. **Ruling** = the captain must decide first.

## 1. The shell (every page)

| Prototype                                                                        | Real today                                         | Work                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dark slate pages, amber accents, Poppins 800 headings, 44px targets              | Shared `packages/ui` components in a lighter style | **UI**: move the handyman screens to the prototype's look. The prototype CSS lives in template strings; lift it into `packages/ui` components (TabBar, Card, RoundButton, Chip, Sheet, ProgressBar) rather than copying per screen |
| Bottom tab bar: Work (need-you count), Today, Messages (unread count)            | Top navigation from the shell                      | **UI**; the counts are **Data** (see Work and Messages)                                                                                                                                                                            |
| His avatar top left opens an account sheet: My work, Profile and picks, Sign out | Sign out exists through the auth seam              | **UI**                                                                                                                                                                                                                             |

**Photos of any shape (founder, 16 Oct 2026).** Customers send portrait phone photos; a cropped
landscape strip cuts off the top and bottom, which may be the part he needs. Every photo strip (the
offer and the quote lines) shows the **whole photo** (`object-fit: contain`) over a blurred, darkened
copy of itself filling the frame. Nothing is cropped and the strip keeps its size; full screen shows
it large. Photo marks must be positioned against the image box, not the frame.

**The line is a Tinder card (founder, 16 Oct 2026).** The photo is the card: full width, filling
the space between the top bar and the time controls (about 339 by 510 on an iPhone, a tall portrait
like Tinder's). Photos show whole over a blurred fill, so portrait and landscape both work; tap the
right or left half to move, bars across the top; full screen top left, remove top right. Over the
bottom of the photo, on a dark fade: the job name (22px, bold), **one fix chip** (the chosen fix,
"Likely" when it is the AI's first, a down arrow; a tap opens "Which fix?" with the alternatives and
"Other fix"), the assumptions as small rows (camera = a photo shows it, tap jumps to it; amber dashed
= no photo, tap asks for one), and "Wrong? Covered by the Handy guarantee". The page fits without
scrolling. The trade-off: on a line with three assumptions the fade covers the lower half of the
photo; full screen shows it clear. Under the time, **materials as pills** in one row that scrolls sideways ("2 × 35mm ceramic tap
cartridge", then the next, then a round + at the right end, always visible), fading at the right edge so it is plain there are more;
a tap on any pill opens the materials sheet. A drag on the pills scrolls them and never counts as a
swipe of the card.

**Test scenarios (16 Oct 2026).** `/__variants?s=scenarios` lists invented jobs that stress the
line pages; each opens the quote with `&sc=<id>`: one small line; no photos; photos of every shape
(portrait, very wide, square, landscape, video); seven photos and two videos; long words (a long
title, four long assumptions, six materials); a seven-line odd-jobs list; an install with the item
supplied; a two-day job. Walking them found and fixed three rules the real build must keep:

- **Many lines:** above four lines the page dots become a counter ("1 / 7", then "Quote").
- **Long text over the photo:** the title stops at two lines; at most two assumptions show (those
  with no photo first), then "+2 more" opens the rest.
- **Long lines:** from half a day up, the time reads in day words with the hours above ("4 hours ·
  Half a day", "8 hours · A full day"), per the units scale.

## 2. Work tab

| Prototype                                                                                                   | Real today (`HandymanWorkView`)                                                                                   | Work                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Groups: New offers, Quotes to check, With the customer, Booked                                              | `offers`, `toApprove`, `quoted`, `booked`                                                                         | **UI**                                                                                                                                                    |
| Glance line "2 need you · today, shelves in the box room"                                                   | none                                                                                                              | **UI** from the groups, plus today's booking (**Data**)                                                                                                   |
| Offer card: photo, job name, "About £63 · 2½ hours", "12 min · NG5 · this week", pick icons, countdown ring | `OfferCard`: `payPence`, `distanceMiles`, clock fields, `JobCard.title`, `area`, `estimatedMinutes`, `photoCount` | **UI** for pay, time, ring. **Data**: a thumbnail URL, drive minutes (only miles today), the customer timeframe (on main after #51), pick fit (see Picks) |
| Quote card: a bar per line (checked, unsure, not yet), "1 of 3 lines checked"                               | `toApprove` cards, no line state                                                                                  | **Data** + **Backend**: per-line verdicts must be stored (today a check is one approve or edit)                                                           |
| "Waiting for Alex's photo" (not counted as needing him)                                                     | none: the job stays in `toApprove`                                                                                | **Backend**: a waiting-on-customer state from an unsure line's ask                                                                                        |
| Accepted but no draft yet                                                                                   | the job is on no list                                                                                             | **Backend** (small): show it as "Being drafted"                                                                                                           |
| Booked: date tile (today outlined), "Morning · NG7", "About £50 · deposit paid"                             | `booked` in assignment order; `verifying` jobs mixed in                                                           | **Data**: booked day and slot on the card, sort by it; **Backend** (small): `verifying` becomes its own "Done · being paid" group                         |

## 3. Offer

| Prototype                                                                                             | Real today                                     | Work                                                                                                        |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Full-bleed photos and autoplaying video, swipe, marks over the photo with a toggle (bottom left icon) | `JobSheet.photos` with URLs                    | **UI** for photos and video. **Backend**: photo marks (labelled regions) do not exist; until then, no marks |
| "About £63 for 2½ hours' work", large                                                                 | `payPence`, `estimatedMinutes`                 | **UI**                                                                                                      |
| Circle countdown beside the price                                                                     | clock fields                                   | **UI** (`OfferClock` exists in `packages/ui`)                                                               |
| "12 min drive · NG5 · wanted this week"                                                               | `distanceMiles`, `area`; timeframe on main     | **Data**: drive minutes                                                                                     |
| His four picks as badges (met green, missed amber with the reason)                                    | none                                           | **Backend** (see Picks)                                                                                     |
| Summary box: job name, "AI summary · 2 jobs", two lines with sizes                                    | `JobSheet.scope.summary`, `tasks` with minutes | **UI**                                                                                                      |
| Accept, quiet Decline; acceptance animation only (no buttons), then straight to the quote             | `offerRespond`                                 | **UI**                                                                                                      |

## 4. Quote check (one page per line, then the quote)

| Prototype                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Real today (`HandymanQuoteView`)                                              | Work                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Top bar: avatar, "Alex · NG5", page dots (tappable), message, call, visit icons                                                                                                                                                                                                                                                                                                                                                                                              | none                                                                          | **UI**; call is `jobCall` (assigned only); visit link is **Backend** (roadmap)                                                                                                                                                   |
| Title beside a remove (bin)                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `QuoteLineEdit.remove`                                                        | **UI**                                                                                                                                                                                                                           |
| Photos for the line, tap halves to step, full screen                                                                                                                                                                                                                                                                                                                                                                                                                         | `JobSheet.photos` (`taskId` per photo)                                        | **Data**: map photos to quote lines (lines are not tasks)                                                                                                                                                                        |
| Fix chips: likely fix plus alternatives, "Other fix"                                                                                                                                                                                                                                                                                                                                                                                                                         | one line as drafted                                                           | **Backend**: the estimator returns ranked fixes per line with their own minutes, assumptions and materials; switching one is a line replacement through the price writer. "Other fix" marks the line unsure for Ben              |
| Assumptions with a camera icon (jumps to the photo) or "No photo" in amber                                                                                                                                                                                                                                                                                                                                                                                                   | `QuoteLineEdit.assumptions` can be written; **the view does not return them** | **Data**: return assumptions per line; **Backend**: which photo backs each                                                                                                                                                       |
| "Wrong? Covered by the Handy guarantee"                                                                                                                                                                                                                                                                                                                                                                                                                                      | none                                                                          | **UI** (words), **Ruling** on what the guarantee promises him                                                                                                                                                                    |
| Time: "About 1 hour" between rabbit (less) and tortoise (more)                                                                                                                                                                                                                                                                                                                                                                                                               | `minutes`, `stepMinutes`, `allowedLow/High`, `maxSteps`                       | **UI**                                                                                                                                                                                                                           |
| Materials row with a pencil; sheet with quantities                                                                                                                                                                                                                                                                                                                                                                                                                           | `materials`, `catalogue` (no costs)                                           | **UI**. Prototype shows costs and "materials paid back £21.45": **Ruling** (the API deliberately has no costs and `materialsBackPence` is always null)                                                                           |
| Swipe right Looks right, left Not sure; round ✓ ? and undo                                                                                                                                                                                                                                                                                                                                                                                                                   | approve or edit as one decision                                               | **Backend**: per-line verdicts stored, then one approve when all are right                                                                                                                                                       |
| Not sure sheet: Photo, Video, Measure, Visit, Other                                                                                                                                                                                                                                                                                                                                                                                                                          | none                                                                          | **Backend**: an unsure line with its needs, and the ask to the customer                                                                                                                                                          |
| Last page when all right: the quote as his document, his profile, lines, Not included, earnings box with "Works out at £200 a day" against the area average                                                                                                                                                                                                                                                                                                                  | `payPence`                                                                    | **UI** for the document. **Data**: his rating and job count; Not included per line (edit accepts `notIncluded`, view does not return it). **Ruling/data**: the area average day rate has no source; hide the scale until it does |
| Last page with unsure lines: the drafted message, Send message                                                                                                                                                                                                                                                                                                                                                                                                               | none                                                                          | **Backend**: the ask template and its send (see Conversation)                                                                                                                                                                    |
| **Every request is a card (founder, 16 Oct 2026).** No "they asked for this, it is not on the quote" box and no "+ Add it": each thing the customer asked for reaches him as a line card like the rest (the bathroom fan in the sample: no photo, so both assumptions amber; fixes "Clean the fan" / "Replace fan"). Work he should not do (rewiring) goes under Not included, set by scoping before the offer; a request that still slips through goes to Ben, never to him | none                                                                          | **Backend** (scoping): every request in the thread becomes a drafted line, or a Not included line with its reason, before the offer                                                                                              |

**Send quote (founder, 16 Oct 2026).** Tapping Send quote plays a short confirmation, then takes him
home: the screen goes dark, an amber circle pops in with a paper plane that flies off up and to the
right, a tick draws in its place, "Quote sent to Alex" and "About £63 for you once Alex books. We'll
tell you." rise in, with "Back to my work". After about three seconds (or on the button) he lands
on the Work tab, which shows a green note "Quote sent to Alex · now under With the customer" and the
job in that group. When a time is outside his steps it reads "Sent to Ben to check" instead. Reduced
motion: no animation, same words. **UI** over `handymanQuoteDecision`; the Work tab's note is the
result of that call.

## 5. Conversation

| Prototype                                                                                                                             | Real today (`HandymanThreadView`)                                                | Work                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The whole thread, ✕ to close (back to Messages if opened there)                                                                       | `messages` (customer, handyman, desk), `banner`                                  | **UI**                                                                                                                         |
| Event rows: photos received, handed to Sam, call 4 min, quote sent, accepted and paid, booked, missed call, paid in full              | none                                                                             | **Data**: merge the job's events (already in the event record) into the thread view                                            |
| Tap-to-send chips by stage, each a template with picked gaps (ETA, minutes) and the customer's reply buttons                          | `presets` (four fixed lines, no variables)                                       | **Backend**: templates with variables, by stage; **Meta approval** for each draft                                              |
| Typing when the window has shut: Send also sends the nudge, his words wait ("Waiting · goes when Alex replies"), go when Alex replies | `window` (open or shut, `opensUntil`, `notice`); a shut window refuses free text | **Backend**: held outbound turns released by the next inbound; one nudge per batch; **Ruling** (new nudge template; ruling 58) |
| He writes to the customer from acceptance, before booking                                                                             | ruling 262: only once the job is live                                            | **Ruling** to extend 262; **Backend**: the conversation holder (AI until acceptance, then him)                                 |

## 6. Messages inbox

| Prototype                                                                                                                                            | Real today                     | Work                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| One row per job's conversation: photo, name, job, last thing, time; "Needs a reply" first; waiting and event rows coloured; Ben at Handy in the list | none (one thread per job only) | **Data**: a new view listing his conversations with last message, unread, needs-reply; Ben's messages to him need a home |

## 7. Today

| Prototype                                                             | Real today                                                                                                          | Work                                                                                                          |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| One job with a five-step bar and one big next-step button             | `SuggestedDayView` (stops in visit order, drive between, pay against aim) and `JobDay` (on my way, arrived, finish) | **UI**. The prototype shows one stop; **the real day is routed**: keep the stop list, expand the current stop |
| "With Alex in 10/20/30/45 min" before On my way                       | the `on_my_way` preset has no time                                                                                  | **Backend**: ETA into the on-my-way template                                                                  |
| Bring list                                                            | `JobSheet.materials`                                                                                                | **UI**                                                                                                        |
| Check before you start: each assumption Yes/No; No shows its fallback | none                                                                                                                | **Backend**: fallbacks on the quote, customer one-tap approval, price through the price writer                |
| Before and after photo per line                                       | before and after per task (`jobFiles`)                                                                              | **UI**                                                                                                        |
| Found more work, Add a receipt                                        | `extraWork*`, `jobReceipt`                                                                                          | **UI**                                                                                                        |
| Done: "About £50 · Paid Friday", next job                             | `complete`                                                                                                          | **UI**; "Paid Friday" needs the payout loop (below)                                                           |

## 8. Picks and profile

| Prototype                                                                                                                                              | Real today                                                   | Work                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-up: pick up to four of twelve (Close, Short, Parking, Usual kit, Joins up, No ladders, Solo, No shopping, Indoors, Weekdays, My trades, Regulars) | `setContractorProfile`: skills, accreditations, base, radius | **Backend**: picks on the profile; each pick needs job data scoping supplies (parking, kit, ladders, materials supplied); matching uses them. The set and wording are the founder's |
| Profile page                                                                                                                                           | none                                                         | **UI** + the above                                                                                                                                                                  |

## 9. Not in the prototype but blocks V1: the money loop

A job can be done and paid for by the customer, and then nothing pays him:

- `signOffJob` (`packages/money/src/balance.ts`) approves his payout, and **nothing calls it**.
- `markPayoutPaid` (`packages/money/src/payouts.ts`) records it paid, and **nothing calls it**.
- There is no screen for his contractor agreement, tax standing or bank details.

V1 needs a desk action for Ben to sign off, a desk action to mark paid after a bank transfer, and his
"owed" and "paid" on his app. Agreement, tax and bank details stay with Ben for V1.

## 10. Conflicts to settle before building

1. **Pay.** Real pay is the quote's labour times `handymanLabourSharePercent`. The prototype's "About
   £63 for 2½ hours" uses a stand-in of £200 a day. Either works on screen ("About £X for Y"); the
   day-against-average scale needs a day-rate model and an area average. Founder decision.
2. **Price visibility.** Ruling 263: the assigned handyman sees his job's price. The founder's rule
   in these designs: he never sees the customer's price. The real API shows him only his pay.
   Reconcile 263.
3. **Material costs.** The API has no costs on purpose; the prototype shows them. Decide.
4. **Who talks to the customer before booking.** Rulings 262 and 58, the nudge.
5. **"Paid Friday".** No payout provider; a payout day is a promise the system cannot keep yet.

## Suggested order for the CLI

1. Housekeeping: merge `fix/cutover-import-test`; rebase `feat/handyman-job-page` onto main.
2. **The money loop** (section 9): it is the only V1 blocker outside the UI.
3. **The look**: lift the prototype styles into `packages/ui` components; re-skin the real Work,
   offer, quote, conversation and day screens on **existing data only** (every row marked UI).
4. **Data additions** (rows marked Data): thumbnails, drive minutes, booked day on cards,
   assumptions and Not included in the quote view, events in the thread, the inbox view.
5. **Backend features** behind each Ruling, one at a time, each with its journey: per-line verdicts
   and asks, fixes, fallbacks and the arrival check, templates and held messages, picks.

Every step keeps `pnpm check` green and is played end to end in the preview before it is called done.
