# @handy-os/orchestration

Who does the work: matching a job to a handyman, the offer chain that puts it to one handyman at a
time, the offer pack he reads before saying yes, the suggested day, and the job's progress from
booked to done. It reads a diary only through `@handy-os/scheduling`'s resolver, sends only through
the one gate (the worker's notifier), and runs its clocks on the queue.

## The rules, and what proves each

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Where                                                                          | Proved by                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Eligible means every skill and accreditation the job needs, a recorded base with the property inside his radius or at most `matching.soft_radius_miles` (3) past it, and a diary that can start it in the next 30 days for unbooked work (PRD 15); booked moves use the [exact booked days](#moving-a-booked-job). Anyone past his radius is asked after everyone inside theirs, and the offer says how far past his usual area it is                                                                                                         | `matcher.ts` `matchJob`, `insideRadiusFirst`                                   | `matcher.test.ts` ("skills", "area", "availability", "asks a handyman past his radius only after everyone inside theirs")                         |
| The eligible are ordered by route fit (how close his best day comes to the day aim, and the driving the job adds), his rating (1 to 5, unrated reads as the middle) and fairness (days since he was last given a job). Fill first: while their 14-day forward diaries are on average under `matching.fill_first_below_percent` (60%) full, the weights are route 0.75, rating 0.25, fairness 0, so the job fills the open day it fits; at or above it they are route 0.6, rating 0.25, fairness 0.15 (PRD 15; hos-day-packer-strategy step 1) | `day.ts` `routedDayMatch`, `@handy-os/domain` `rankForOffer`, `rankingWeights` | `domain/src/offer-rank.test.ts`; `day.test.ts` ("fill first", "fairness", "rating", "fairness never overturns a day the job clearly fits better") |
| The floor: an active handyman offered no job in `matching.offer_floor_days` (7) is asked first among those who could do it. It reads offers made to him, never how he answered                                                                                                                                                                                                                                                                                                                                                                | `day.ts` `routedDayMatch`                                                      | `day.test.ts` ("the floor")                                                                                                                       |
| Fairness reads jobs he was given, never how he answered an offer: declining costs nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `matcher.ts` `lastJobOf`                                                       | `offers.test.ts` ("declining costs nothing")                                                                                                      |
| One handyman at a time: the database refuses a second open offer on a job                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `offers.ts`, `offers_open_key`                                                 | `offers.test.ts` ("the database itself refuses a second open offer"); journey `sequential-offers-with-expiry`                                     |
| An offer lasts the business's `matching.offer_timeout_minutes` (30 by default) working minutes on the offer clock (08:00 to 20:00); out of hours the count waits; an unanswered offer moves on                                                                                                                                                                                                                                                                                                                                                | `offers.ts` `expireOffer`, `settings.ts`                                       | `offers.test.ts` ("the clock", "no answer in thirty minutes"); journey `sequential-offers-with-expiry`                                            |
| After three offers run out unanswered since the job was last with Ben, it goes to Ben even if another handyman fits; declines do not count (PRD 15)                                                                                                                                                                                                                                                                                                                                                                                           | `offers.ts` `advance`                                                          | `offers.test.ts` ("three offers that run out of time go to Ben"); journey `third-expiry-reaches-ben`                                              |
| Not answering is not declining: nobody is asked twice in one round, but once the job has been with Ben a handyman whose offer ran out may be asked again (after anyone never asked), when Ben offers it round again and once by itself at the next morning's 08:00 opening (`offer.retry`). Who declined is not asked again for that job                                                                                                                                                                                                      | `offers.ts` `advance`, `escalate`, `retryOfferChain`                           | `offers.test.ts` ("not answering is not declining"); `apps/worker/src/offer-chain.test.ts` ("nobody answers")                                     |
| A decline may carry a reason (too far, busy, not my trade, pay too low). It is kept on the decline's event and never read by matching                                                                                                                                                                                                                                                                                                                                                                                                         | `offers.ts` `respondToOffer`                                                   | `offers.test.ts` ("the reason he gives for declining"); `apps/api/src/routes.test.ts`                                                             |
| The offer pack: the brief, Ben's call summary with contact details taken out, the draft quote's time and materials, and up to three days with their route reason (for booked moves, see [below](#moving-a-booked-job)); only for the handyman the offer is open to, while it is open; no name, door, number or price (PRD 16)                                                                                                                                                                                                                 | `offer-pack.ts` `offerPack`, `day.ts` `offerDays`                              | `offer-pack.test.ts`; `apps/api/src/routes.test.ts` ("serves the offer pack")                                                                     |
| Accept takes the job's lock and makes him the lead; a late or second accept is refused with its reason (`taken`, `expired`, `closed`)                                                                                                                                                                                                                                                                                                                                                                                                         | `offers.ts` `respondToOffer`, `offer-pack.ts` `offerRefusalReason`             | `offer-pack.test.ts` ("accept takes the job"); `routes.test.ts` ("refuses an accept once the offer’s clock has run out")                          |
| His day shows his offers and jobs in visit order with the drive between them, and a customer's hold or confirmed booking (PRD 19)                                                                                                                                                                                                                                                                                                                                                                                                             | `day.ts` `suggestedDay`                                                        | `day.test.ts` ("his suggested day")                                                                                                               |

Forward utilisation counts booked or held minutes against working capacity before bookings are
deducted, plus accepted work not yet booked, capped at full. Fully booked working days count as full;
non-working days and today’s halves past their booking cut-offs are excluded. Unanswered offers do
not count as work, and handymen with no working capacity in the fortnight are left out of the average.
See `day.ts` `forwardUtilisation` and the fully booked working-day cases in `day.test.ts`.

## Moving a booked job

Ben moves a job the customer has already booked from the job page (`POST /v1/desk/jobs/:jobId/move`,
`job-move.ts` `moveBookedJob`). The rule is the captain's (Handy Street round 2), and it has two ways.

**To another handyman, the same day** (`offers.ts` `moveJobToAnotherHandyman`). The handyman who
holds the job is released at once (`released_reason` `moved`); see the
[pay release rule](../money/README.md#the-rules).
`assignment.pay_released` records the reason (`desk`, or `handyman_notice` when he gave notice).
The job then goes round the others through the offer chain as it stands, for the
version the customer accepted, so each sees fixed pay to accept or decline. A booked job keeps its
days: eligibility keeps the matcher's skill, accreditation, engagement and area checks, but availability
uses only the existing booked days and part of the day, including gaps and dates beyond the usual
30-day matching horizon. `advance` asks only a handyman whose diary can take that place exactly as it stands
(`@handy-os/scheduling` `bookingFits`), never the one who holds it, and whoever takes it, by
accepting or by Ben placing it, is given the booking as it is (`transferBooking`). Nobody to ask, a
decline with nobody after it, or three offers that ran out, and it is on Ben's queue as the existing
`unassigned` exception. The released handyman is not messaged; Ben tells him. The tasks a booking
makes name no skill, so `jobNeeds` reads a booked job's skills from the quote lines the customer kept.
The replacement's brief also uses only those lines, plus any existing checkout welcome gift. His offer
shows all booked days and their part of the day, with no suggested alternatives; Accept stays disabled
until the pack has loaded. Its pay uses the job pay view's reckoning, and its duration includes the
gift's minutes. This changes what the offer shows, not what he is paid.

**To another day** (`job-move.ts` `askCustomerForAnotherDay`). The customer must agree, so only the
asking is recorded (`booking.move_requested`) and they are sent the link to their quote page's date
picker. The booking, its handyman, its price and its deposit stand until they pick; while the move is
open the [date-change fee exemption](../money/README.md#the-balance-invoice) applies.
It is refused for a booking not paid through its checkout (its page has no picker) and while the job is being passed to another handyman.

Neither way writes a price, an invoice or a payment: the price lock and the deposit carry over
because nothing touches them. Every step is an event on the job: `booking.move_requested`,
`assignment.released`, `assignment.pay_released`, `offer.made`, `offer.responded`, `assignment.made`,
`booking.handyman_changed`, `task.assignee_changed`, `booking.moved`, `booking.move_closed`. Proved by
`apps/api/src/job-move.test.ts`.

## The seams other work packages fill

- **Route density (WP5).** The matcher's and the offer pack's drive between jobs is the
  straight-line estimate unless a self-hosted OSRM is configured (`travel.ts`), as WORK-PACKAGES WP6
  allows. WP5's `suggestSlots` (below) orders a quote's date-tier days with the VROOM sidecar; the
  offer pack does not call it yet, and `OfferPackSources.days` is where it plugs in.
- **Call summary (WP2).** `benCallSummary` reads Ben's confirmed call notes on the case;
  `OfferPackSources.callSummary` takes WP2's transcript summary when it is written there.

## The offer clock stays on the queue

`offer.expire` is a queue job with `runAt`, written in the same transaction as the offer
(TECHNICAL-DECISIONS 3: clocks stay on `queue.jobs`). WORK-PACKAGES WP6 says "as DBOS sleeps"; the
two disagree, and the reason and a proposed fix are in the WP6 pull request.

## The quote wait

What a customer hears between the desk saying it has everything and their quote, when a handyman
has to price the job (`quote-wait.ts`). A quote that sends itself (a matched SKU,
`authorizeSkuAutoSend`) is not waited for, and that path is unchanged.

| Rule                                                                                                                                                                                                                                                                                                                                         | Where                                                             | Proved by                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| The wait line is chosen in code, never by a model: "We'll have your price over within the hour." only in working hours, with somebody to offer the job to, and the promised time (`quote_wait.promise_minutes`, 60) still inside the offer clock                                                                                             | `quoteWaitFor`                                                    | `apps/worker/src/quote-wait.test.ts` ("the wait line, decided in code")                                           |
| Outside working hours, or when the hour would run past close, the line promises the price once the business is open; when nobody can be offered the job, or the chain is already with Ben, it promises no time                                                                                                                               | `quoteWaitFor`                                                    | the same ("never promises the hour outside working hours", "promises no time when nobody can be offered the job") |
| The line replaces the desk reply's "shortly" on that path only; the instant SKU path keeps its reply                                                                                                                                                                                                                                         | `packages/agents/src/turn/desk-turn.ts`                           | `packages/agents/src/turn/desk-turn.test.ts`; `apps/worker/src/sku-auto-send.test.ts`                             |
| `quote_wait.update_minutes` (45) working minutes after the wait message with no quote sent, the customer gets one fixed update: once for a wait message, and never after the quote has gone, the thread is held for Ben (he has taken the conversation, or the case holds an item for him), the customer has opted out or the job has closed | `sendQuoteWaitUpdate`, queue job `quote.wait_update`              | `apps/worker/src/quote-wait.test.ts` ("the one update, 45 minutes after the wait message")                        |
| `quote_wait.alert_minutes` (90) working minutes after it with still no quote sent, Ben has one card for the job saying since when the customer has waited; none when the chain has already handed him the job or the quote is already his to decide; it clears when the quote is sent                                                        | `raiseQuoteWaitAlert`, queue job `quote.wait_alert`               | the same ("Ben's alert, 90 minutes after the wait message")                                                       |
| Outside the customer's WhatsApp window the update goes only as the proposed template `quote_wait_update_v1`, once it is approved and configured; free text never leaves outside the window                                                                                                                                                   | `sendQuoteWaitUpdate`, `@handy-os/contracts` `PROPOSED_TEMPLATES` | the same ("the update outside the 24-hour WhatsApp window")                                                       |

Clocks start only after the desk reply carrying a timed wait line is sent. The no-handyman
line starts no clocks: the job is already Ben's.

Both clock consumers take the job lock and check quote-link delivery for the waited version or
any later version of the same quote before proceeding. A sent or delivered link settles the wait.
A pending link schedules a fresh job of the same type three minutes later with its own dedupe key;
the current job finishes normally, without spending a retry attempt. An unknown outcome suppresses
the customer update with reason `quote_unknown`, while Ben's card can still be raised at its due
time, even if another link is pending. Failed links do not settle the wait. These decisions stay
in `quote-wait.ts`; the outbound gate receives only the queue claim's currentness check. The update
uses a stable idempotency key per wait message (and a separate template key). Proved by
`apps/worker/src/quote-wait.test.ts`.

Each line and each timing is a setting read over its default (`QUOTE_WAIT_SETTINGS` in
`@handy-os/contracts`), written only through `setQuoteWaitSetting` (the operator program's
`setting-set`). The offer chain's own timing is untouched: the wait's clocks only read where it has
got to.

## Suggested days (WP5)

`suggestSlots(scope, { handymanPartyId, place, tier, windowDays, jobMinutes }, now, { vroom })`
(`src/suggest-slots.ts`) is the quote agent's `suggest_slots`: the days of a date tier's window
that suit the handyman's route, each with a plain-English route reason and no price.

- **Only days the one resolver offers.** Capacity is read through `capacityOverDays`; a day it does
  not offer, or one without room for the job beside his work already on it, is never suggested.
  The day planner checks insertion against booked halves and packed work; short jobs are checked within AM then PM, while only longer jobs receive a full-day slot.
  Booked work uses the handyman's untrimmed half start, independent of today's clock; unbooked
  work starts no earlier than now. The booking's recorded start overrides the half start only on
  its recorded date, preserving that promise after a diary change. Later booked days use their
  own current halves; a missing half without a recorded start falls back to the standard half.
  Booked spans retain room for the work even outside a narrowed window. Covered by
  `src/day-packer.test.ts` and `packages/domain/src/day-plan.test.ts`.
  Proved in `src/suggest-slots.test.ts`.
- **The routing sidecar orders them.** With `HANDY_VROOM_URL` set (`configuredVroom`), one VROOM
  problem covers the window: two routes a day, his day as it stands and his day with this job, and
  the difference is the drive the job adds. The problem carries a duration matrix from the travel
  provider (`driveMinutes`: the self-hosted OSRM table, else the estimate), so the sidecar is never
  sent a location. Job time windows preserve booked halves and the selected candidate half, and exclude booked halves from unbooked work in both routes. Proved against recorded vroom-express answers (see the [recording guide](../../deploy/vroom/README.md#recorded-answers-for-the-tests))
  to the test's invented problems (`src/fixtures/vroom-solution.json`) in `src/suggest-slots.test.ts`.
- **Without the sidecar nothing stops.** No `HANDY_VROOM_URL`, or a failure, and the same difference
  is measured along the baseline and feasible insertion orders already produced by the day planner (`source: 'estimate'`).
  Proved in `src/suggest-slots.test.ts`.
- **Pick a Day is in date order; Flex and Relax put the least added drive first**, then the day with
  most of his work on it, then the sooner. Opening a day he has no work on counts as
  `routing.new_day_cost_minutes` (40) more driving, so a day he already works comes first. The windows are config in `packages/quoting`; the caller
  passes the window. Proved in `src/suggest-slots.test.ts`.
- **Only a sidecar of ours is asked**: loopback, a private network, Railway's `*.railway.internal`,
  or a host named in `HANDY_VROOM_ALLOWED_HOSTS`. Proved in `src/vroom.test.ts`.

The journey `draft-quote-flex-dates-reach-handyman` (`packages/evals/v1`) plays the days reaching
the handyman on a draft quote, with recorded vroom-express answers. The sidecar's build and Railway
configuration are documented in [the routing sidecar guide](../../deploy/vroom/README.md).

The offer pack removes street addresses regardless of casing from its title, scope summary, call summary, quote descriptions and material names, retaining the postcode area. Proved by `src/offer-pack.test.ts` and `domain/src/contact-details.test.ts` (PRD 16).
