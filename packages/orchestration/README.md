# @handy-os/orchestration

Who does the work: customer picks (`picks.ts`: who is eligible, the claims on the handymen's Feed,
their clocks and WhatsApp alerts), the one writer of a job's lead
(`assignments.ts`), matching for suggested days, and the job's progress from booked to done. It reads
a diary only through `@handy-os/scheduling`'s resolver. It hands each notice to the one gate
(`sendMessage` in `@handy-os/comms`) from queue work the worker runs, calls no provider itself, and runs
its clocks on the queue.

The one-at-a-time offer chain (an offer to one handyman, his accept or decline, the offer clock, the
offer pack, three expiries to Ben) was retired for customer picks on 21 Nov 2026 (the founder's
decision). The `offers` table and its events stay as the record of what happened before.

## Customer picks, and what proves each

Handy's price is the only price: handymen name none (December 2026). The `job_offers` table and its
events stay as the record of the offers made before. One still standing then lapses at its 24 hours,
freeing his held day and withdrawing his price (`lapseOffer`).

- **Handy's price goes out unapproved.** A draft on a job nobody holds is approved by the system
  (`agent:picks`) and its price link is sent (`notifyDraft` in `@handy-os/quoting`). Proved by
  `apps/api/src/picks-journeys.test.ts` (`unclear-job-no-offers`) and `packages/quoting/src/picks.test.ts`.
- **Nothing to book is Ben's at once.** A price page that goes out as a guide range only raises
  his `ben_owns` card once a handyman is eligible (`raiseIfNothingToBook`); while none is, no card
  goes up. `unclear-job-no-offers`, `offer-lapses-after-a-day`.
- **A complex price goes like any other** ([complex prices](../quoting/README.md#big-or-complex-prices)).
  One still held for a check from when they waited is passed by the system and its card closed, unless
  a tenant would be sent it.
  Proved by `packages/quoting/src/review.test.ts` and `apps/api/src/held-price.test.ts`.
- **Eligible** means vetted (approved by Ben, insured on the day and still working with the business:
  `vettedHandymen` in `@handy-os/scheduling`), every skill and accreditation the job needs, and the
  property inside his radius (`eligibleForJob` in `@handy-os/scheduling`, which `eligibleHandymen`
  reads and the price writer asks too). Proved by the picks journeys and `src/picks-vetting.test.ts`.
- **Nobody to take it.** With no handyman eligible for the job (nobody vetted, or nobody vetted who
  covers its trades, accreditations and area), a drafted price stands unsent and no card goes up.
  The customer is told once that we will come back to them, by the desk's reply or else by the
  [quote watch](#a-quote-never-sent) (`quote.tell_availability`, on the channel their quote link
  takes; where that refuses, such as a shut WhatsApp window, by email or else text). The watch asks again each minute and sends the price once somebody fits, and
  the founder's week lists the job meanwhile. Proved by `apps/api/src/picks-journeys.test.ts`
  (nobody vetted, nobody fits) and `apps/api/src/unsent-quotes.test.ts`.
- **An unsure scope is its handyman's to check.** A job sold at once on a scope the quote agent was
  unsure of raises no card when it is paid: the booked handyman's notice asks them to check the
  customer's photos before going, or the work before starting where there are none, and to record a
  bigger job on video, and the job's sheet says the same
  (`bookedAbout`). Proved by `apps/api/src/picks-journeys.test.ts` ("check first").
- **A paid job is booked straight to the handyman holding its day** (`instantBookingPaid`): he is
  made its lead through `assignLead`, which passes him the customer's conversation and the job's
  masked number, the day is booked in his diary and its dated confirmation names him. His notice
  says until when he may hand it back (`picks.hand_back_minutes`, 60 by default, fixed on the claim
  as the payment lands). Until then their Feed leads with it, to them alone, as theirs to hand back
  (`readFeed` and `jobsToHandBack`; proved by `apps/api/src/feed-pictures.test.ts`). Handed back in time (`dropClaim`), it goes up on the Feed to claim with no
  bar and every other eligible handyman alerted; after that, giving it back is a dropped claim.
  No job is booked straight to a barred handyman: other diaries are tried first, and where only his
  has room the job goes up to claim. `instant-booking-claimed`.
- **A job up to claim** goes to the first eligible handyman whose diary takes its day (`claimJob`),
  who becomes its lead the same way, and the customer is told his name. At 30 minutes unclaimed,
  a first paid post can go round once more before Ben is alerted (B16); other posts keep their fallback.
- **A paid job keeps its day** (`startInstantBooking`, `instantBookingPaid`): the day is held in an
  eligible handyman's diary while the customer pays (`slot_unavailable` when none has room), and a
  paid job up to claim keeps it held until the day is over or someone claims the job. A payment whose
  day has gone raises
  `paid_without_date` and opens no claim. Wherever a checkout closes, its claim is cancelled and the
  day let go (`closeInstantCheckout`). Ben's "Place" books the paid day as a claim does
  (`assignByOperator`). A held day moves to another diary when its own is shut (`rehomeClaimHold`).
  The holder's own diary marks an unclaimed paid day as waiting for a claim, not theirs. Where a
  placing, or a payment for a job a handyman already holds, books the day, its dated confirmation is
  the customer's one message about it. Whoever books it books what she chose at checkout, as a
  booking with a named handyman does (`bookPaidDay`): no task for a line she declined, a task for the
  gift she took (the welcome gift or the offer's; `the offer’s gift under customer picks` in
  `apps/api/src/picks-journeys.test.ts` proves it), and her request to start inside the cancellation
  period, which the claim keeps (`job_claims.early_start_request`) on every day it holds and on a
  repost. Checkout no longer asks for it: an older page's tick still arrives as version 1; otherwise it
  is a yes given after paying, for any eligible visit. The one writer of the request is `recordEarlyStartRequest` (`early-start.ts`): the exact words its caller showed (required), version 3, the time and how it came, with its event on the booking and the claim. A yes already on a row stays as first said (an older page's tick stays version 1), and the job is locked while it is written.
  Proved by the picks journeys ("a paid instant job keeps its day").
- **The ask at the door** (`src/door-yes.ts`): when the handyman taps I'm here on a visit that needs the
  customer's early-start yes (`needsEarlyStartYes`, read from the job's paid checkout) and has none,
  `reportProgress` records no arrival. The customer is sent the Yes message once (`early_start_door_v1`,
  or the same words by text), his app says to wait for her (`waitingForYes`, `earlyStartWaitWords`), and a
  `job.early_start_door_wait` job falls due after `EARLY_START_DOOR_WAIT_MINUTES`. If the yes
  (`recordEarlyStartRequest`) has not landed and he is still waiting, Ben has an `early_start_unanswered`
  held card: move the visit past the 14 days, or cancel it from its page, which refunds everything
  (`jobCancel` takes a job held at the door although its stage moved when he set off). A landlord's or
  manager's job, a tenant's repair a landlord pays for, a visit after the 14th day and a job with no paid
  checkout are never held. The tap that records her yes is the confirmation part's.
- **Paid-day work only cards** (`src/booking-paid-day.ts`): a `booking.paid_day_ask` or
  `booking.paid_day_fallback` job, run or discarded by an older worker, sends nothing. It raises Ben's
  `paid_without_date` card while the job is still paid (accepted, not ended), unclaimed, with no
  confirmed booking and on the same lost day (`visitOf`), and does nothing otherwise. Proved by
  `apps/worker/src/paid-day-work.test.ts`. A lost day's ask that may have reached her, or still may,
  also opens her picker and keeps it free (below), so a rollback from a release that asks never charges
  for that day.
- **A paid customer with no date picks one** (`src/paid-day.ts`): while the `paid_without_date` card is
  open and no claim or confirmed booking stands, `pickPaidDay` books a day from the lead's diary, or from
  every eligible handyman's where nobody leads the job, at the price already paid, and clears the card. An evening she did not pay for adds its fee once she has agreed to the figure; a daytime day gives back an evening she did pay for. An evening that ends a paid two-hour window also needs her agreeing to the window's credit, kept apart from the evening fee.
  Once the booking skill's ask for the day she lost may have reached her, or still may (`paidDayAsked`:
  an ask still waiting to run, whether not yet tried, due again after a failed try or handed to the next
  contact hours, or a try of it under `paidDayAskKey` the provider took or has not answered), the picker is open with or without the card and stays free: no evening that would add its
  fee or end a paid window, whatever its credit, is offered or booked. An ask whose every try was refused
  leaves the ordinary picker. Proved by `apps/api/src/quote-evening.test.ts`.
  A tenant's repair keeps to the days the tenant gave, in either diary; an emergency the landlord's plan
  booked with no tenant day is open to any day, as its first booking was.
  The day is booked as an ordinary one: it gets a claim without Let us pick or Priority terms, and the
  claim as sold keeps them, so the founder's week still counts a Let us pick booking.
  Proved by the picks journeys and the quote page's tests.
- **Priority is a faster Handy's price** (the founder's ruling): the customer picks no day. Every
  open place in its reach is tried, soonest first (`priorityPlaces`, @handy-os/quoting), and the
  claim keeps the last day promised (`job_claims.priority_through`), here and on a repost. A day
  taken before the payment lands, or shut afterwards, moves only inside that promise, else the job is
  Ben's as `paid_without_date`. The Feed post and the handyman's alert say Priority, and a Priority
  job nobody claims reaches Ben as `unclaimed_priority`. `instantPagePriority` answers whether the
  price page offers it now, which is when the desk may mention it. A job a handyman already leads sells Priority as a day from their diary.
  Proved by the picks journeys ("Priority as a faster Handy’s price").
- **Today is Priority's** (`picksToday`): Handy's price also sells the parts of today an eligible
  handyman can still reach, after the room kept between jobs, and finish the work in (`sameDayHalves`,
  @handy-os/scheduling). It is sold only at Priority's price, only where the quote has a Priority tier
  (`instantPageToday`, which is when the desk may name it). Paying books the part chosen as any picked
  day is booked, with no Priority promise on the claim, and a hold today passes over a handyman who can
  no longer get there in time. Proved by the picks journeys ("today, at Priority’s price").
- **A flexible booking** (the customer's **Let us pick**: Handy's price less the `relax` tier's
  saving on labour) is paid with no day. The price page offers it only while the commercial checks
  allow the saving and some eligible handyman has a place to hold (`instantPageFlexible`); the desk
  names it only then. It is done by a fortnight after booking, or sooner where the customer's own
  time frame ends sooner. A place 4 to 14 days out, the one adding the least driving, is held in a
  diary throughout. Neither the customer nor the Feed shows it, though the holder's own diary lists
  it as a paid job waiting for a claim; the holder may shut that time, and the place moves. Once
  paid, the job is up on the Feed as **Pick your day**: each eligible handyman is shown the days they
  can take, at least 48 hours ahead, none the customer crossed out, days near their other work first,
  and picking a day they had closed opens it. The pick books it, frees the held place and pays the
  same as a fixed day (`claimJob`). With nobody picking, `picks.flex_due` books the held day to its
  holder three days before it, with the usual time to hand it back (`bookUnpickedFlexible`). A barred
  holder is not booked: Ben has the job as `unclaimed` and it stays up to pick. With no place left,
  as the payment lands or later, the job is Ben's. A flexible job that is dropped goes back up for
  the day it had. A job longer than one working day is not offered it. `flexible.ts` reads the days.
  `flexible-job-picked`; `apps/api/src/picks-journeys.test.ts` ("a flexible booking, Let us pick").
- **A free time inside 48 hours** can be offered to a flexible booking's customer (`gaps.ts`,
  `gap-offers.ts`). The Feed shows a handyman the free times of days they have open that start within
  48 hours, not before an ask would run out: on a flexible job nobody has picked that they may take,
  or on one booked to them for a later day. They pick one, it is held in their diary, and the customer
  is asked on WhatsApp, or by SMS, whether they want it. A yes on their quote page within 2 hours
  books or moves the job there and frees its old place, with no fee and the same price and pay. A no
  or silence (`picks.gap_lapse`) frees the held time and changes nothing else. Customers are asked
  only between 8am and 8pm UK time, and once per job per day; an ask that could not be sent does not
  count. Anything else that moves the claim voids a waiting ask. Proved by
  `apps/api/src/picks-journeys.test.ts` ("a free time inside 48 hours").
- **Team days** (`team-days.ts`, HAO-876 Part 3, off): with `allocation.team_days` = `only_when_needed`, a
  job that no single handyman can do in the customer's time frame may go to two handymen on one day. Only
  the work she buys is shared: the lines she keeps on the version she pays for, the option of a pair she
  picked, never a service option (`soldLines` in @handy-os/scheduling; on a payment, the lines her answers
  accepted on the checkout's version).
  Each line is judged by the rule a single handyman is (`teamCandidates`): the lead takes every line they
  have a yes for and the partner the rest, whole lines only (`teamSplits` in @handy-os/domain). The partner's
  part is their lines' time on site; the lead's booking holds the rest of what she bought, with the
  materials trip, her gift and the service options. Each part is one day or less, on the same day. A team
  day is Pick a Day's alone, a day after today she named in the daytime: Priority, today, Let us pick, Flex
  and the night stay on the single handyman's paths (`datesForTier` adds `teamDiaryDates` to Pick a Day's
  days only; `suggestTeamTierDays` suggests Pick a Day's only). One rule offers and holds it
  (`teamDayOpen`): inside her window and a tenant's days, neither handyman barred, the lead with no other
  work that day (so she pays an empty day's band), and each part fitting that day; and only where the single
  handymen's own days (`picksDiary`) have none in her window. Her booking and its payment (or a day shut
  under it) hold a team (`holdClaimDay`'s `team`), never a move, a re-pack or a handyman's claim; they take
  the capacity fence first (`lockCapacity`: the business lock, then every diary that can take work, in id
  order), so every later diary lock is already held, and `holdTeamDay` writes the lead's hold and the
  partner's part both or neither. Not built, and why the switch stays off: the partner's pay, their visit
  notice, hand-back, repost and move per part (HAO-2203), the £75 lone-visit charge for a team day
  (HAO-1912, HAO-1914, HAO-2200), and a first AI draft's Pick a Day days (priced before its version exists,
  so a route-banded Pick a Day has no band to offer a team day on). The operator's settings table refuses `only_when_needed` until those land.
  Proved by `team-days.test.ts`, `team-days-locks.test.ts` (the lock order on a real PostgreSQL) and,
  through her page and payment, `apps/api/src/picks-journeys.test.ts` ("books a team day").
- **A dropped claim** (one claimed from the Feed, or booked straight and given back after his time)
  goes back up urgent; inside 48 hours his penalty is, with the packer on, `allocation.late_handback`: last in line for 7 days and still bookable, or barred from claiming for a week. With `allocation.strategy` = as_built it is always the week's bar (`dropClaim`). The free time is `picks.hand_back_minutes`, also given to a sick-day replacement.
  `dropped-claim`. A job given back after he tapped on my way or arrived stays in progress without
  his tap (`job.progress_cleared`): another handyman's claim, Ben's assign from its card or Ben's
  placement gives it to someone else, who taps on my way and arrived for himself. A job he has marked
  complete is refused as `finished`: putting it right stays his. Proved by
  `apps/api/src/picks-journeys.test.ts` ("a paid instant job keeps its day") and
  `apps/api/src/desk-team.test.ts` ("a finished job").
- **A first paid post still unclaimed at 30 minutes** goes round once more (desk rule B16).
  Its payment-hold event distinguishes it from a desk move, hand-back or other repost. The new
  claim alerts every eligible handyman and has its own 30-minute clock. At `never`, with no case to
  record the decision on, or if the paid day cannot be held again, Ben gets the card at the first
  deadline. A refused alert does not stop the fresh clock. The signed `booking-unclaimed-offer-round`
  journey plays through the worker and gate; both manual card kinds stay with calls.
- **A paid job shows him his pay**, never the price the customer paid (`feedPicksOf`).
- **The extras a customer added** (key collection, an arrival window) are read from the job's newest
  quote version each time the post is shown (`extrasOf`, `extras` on the post), as their own line. They
  are never parts to time, so a booked job's tasks leave them out (`partsOf`). Proved by
  `apps/api/src/picks-extras.test.ts`.

### When the customer changes the work

A re-price that changes Handy's price (`apps/worker/src/quote-reprice.ts`) brings the job's live Feed post to the new version's lines, each either-or option after the line it
would replace (`reviseJobPost`, `feed_post.revised`):
the one case a post's parts change. A guess made before handymen stopped timing jobs stays
where it is, by position. A re-price that charges the same touches neither.

### Once the customer keeps one of an either-or pair

The post shows and counts the one kept (`shownPost` in `feed-kept.ts`): the other is not sent, the
kept one is named plainly, and totals and a title made from the parts follow it. The stored parts do not change; the pick is read from the quote's lines each time.
Proved by `apps/api/src/picks-kept-lines.test.ts`.

## The handymen's Feed: what posts

Moved from the AGENTS.md product paragraph on 28 Dec 2026. A job posts itself to the handymen's Feed, the first tab of the handyman app, as soon as it has a quote (one moved from the old app waits for its next quote version). What a handyman sees there is in [the web README](../../apps/web/README.md): a job only when it is booked for him or up for grabs, with nothing to price or time, and the time it really took once it is finished. The founder takes posts down from the desk's Feed page; posting tips and staged jobs is parked.

## Matching, and what proves each

## The rules, and what proves each

| Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Where                                                                          | Proved by                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Eligible means every skill and accreditation the job needs, a recorded base with the property inside his radius or at most `matching.soft_radius_miles` (3) past it, and a diary that can start it in the next 30 days for unbooked work (PRD 15); booked moves use the [exact booked days](#moving-a-booked-job). Anyone past his radius is asked after everyone inside theirs, and the offer says how far past his usual area it is                                                                                                         | `matcher.ts` `matchJob`, `insideRadiusFirst`                                   | `matcher.test.ts` ("skills", "area", "availability", "asks a handyman past his radius only after everyone inside theirs")                         |
| The eligible are ordered by route fit (how close his best day comes to the day aim, and the driving the job adds), his rating (1 to 5, unrated reads as the middle) and fairness (days since he was last given a job). Fill first: while their 14-day forward diaries are on average under `matching.fill_first_below_percent` (60%) full, the weights are route 0.75, rating 0.25, fairness 0, so the job fills the open day it fits; at or above it they are route 0.6, rating 0.25, fairness 0.15 (PRD 15; hos-day-packer-strategy step 1) | `day.ts` `routedDayMatch`, `@handy-os/domain` `rankForOffer`, `rankingWeights` | `domain/src/offer-rank.test.ts`; `day.test.ts` ("fill first", "fairness", "rating", "fairness never overturns a day the job clearly fits better") |
| The floor: an active handyman offered no job in `matching.offer_floor_days` (7) is asked first among those who could do it. It reads offers made to him, never how he answered                                                                                                                                                                                                                                                                                                                                                                | `day.ts` `routedDayMatch`                                                      | `day.test.ts` ("the floor")                                                                                                                       |
| Fairness reads jobs he was given, never how he answered an offer: declining costs nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `matcher.ts` `lastJobOf`                                                       | `offers.test.ts` ("declining costs nothing")                                                                                                      |
| His day shows his offers, jobs and booked home visits in visit order with the drive between them, and a customer's hold or confirmed booking (PRD 19); a visit's pay counts in his day's pay against the aim as a job's does                                                                                                                                                                                                                                                                                                                  | `day.ts` `suggestedDay`                                                        | `day.test.ts` ("his suggested day"); `apps/api/src/home-visits.test.ts` ("is on the handyman’s Today tab")                                        |

Forward utilisation counts booked or held minutes against working capacity before bookings are
deducted, plus accepted work not yet booked, capped at full. The room the diary keeps between jobs
is not counted as work. Fully booked working days count as full;
non-working days and today’s halves past their booking cut-offs are excluded. Unanswered offers do
not count as work, and handymen with no working capacity in the fortnight are left out of the average.
See `day.ts` `forwardUtilisation` and the fully booked working-day cases in `day.test.ts`.

## Moving a booked job

Ben moves a job the customer has already booked from the job page (`POST /v1/desk/jobs/:jobId/move`,
`job-move.ts` `moveBookedJob`). The rule is the captain's (Handy Street round 2), and it has two ways.

**To another handyman, the same day** (`job-move.ts` `moveJobToAnotherHandyman`). The handyman who
holds the job is released at once (`released_reason` `moved`); see the
[pay release rule](../money/README.md#the-rules).
`assignment.pay_released` records the reason (`desk`, or `handyman_notice` when he gave notice).
The job then goes back up on the Feed, urgent, on its booked day (`picks.ts` `putBackOnFeed`), and
Ben is alerted. Whoever claims it is given the booking as it is (`transferBooking`): the same day,
the same price and the same deposit. The released handyman is not messaged; Ben tells him. Ben's
"offer it round" on an unassigned card puts a paid, booked job nobody holds back up the same way, and a
paid job whose claim is still unbooked goes back up on its paid day.

**To another day** (`job-move.ts` `askCustomerForAnotherDay`). The customer must agree, so only the
asking is recorded (`booking.move_requested`) and they are sent the link to their quote page's date
picker. The booking, its handyman, its price and its deposit stand until they pick; while the move is
open the [date-change fee exemption](../money/README.md#the-balance-invoice) applies.
It is refused for a booking not paid through its checkout (its page has no picker) and while the job is being passed to another handyman.

Neither way writes a price, an invoice or a payment: the price lock and the deposit carry over
because nothing touches them. Every step is an event on the job: `booking.move_requested`,
`assignment.released`, `assignment.pay_released`, `job_claim.opened`, `job_claim.changed`, `assignment.made`,
`booking.handyman_changed`, `task.assignee_changed`, `booking.moved`, `booking.move_closed`. Proved by
`apps/api/src/job-move.test.ts`.

## Cancelling a job

Ben cancels a job we cannot do from the job page (`POST /v1/desk/jobs/:jobId/cancel`, `job-cancel.ts`
`cancelJob`), keeping the quote page's Handy Guarantee: "If we ever have to cancel, you get a full
refund of your deposit." Only a job paid for or booked whose work has not started can be cancelled
(`accepted` or `scheduled`); once the handyman has set off, or the job is over, it is refused and
nothing changes, so a second press refunds nothing.

In one transaction every place the job holds in a diary is released (`released_reason`
`job_cancelled`), its claim on the Feed and any open checkout are closed, the handyman holding it is
released (`job_cancelled`) and his notice queued (`handyman.notify`, `job_cancelled`, linking to his
working days), the cards about placing it are cleared, and the job moves to `cancelled`. Everything
the customer paid and has not had back (`paidAndNotRefunded` in `@handy-os/money`: what the provider
took, never a welcome gift) becomes a refund card that is Ben's at any amount, which the API refunds
at once through the desk's refund step: only the provider's confirmation is posted to the ledger and
closes the card, and a refund it refuses or has not confirmed stays on Ben's queue with its reason.
The customer is then texted in fixed words (`JOB_CANCELLED_WORDS`): the payer what is being refunded,
a tenant only that the visit is off. A message that cannot go becomes a `message_unsent` card.

A cancel the customer asks for, a refund of part of a price and a double payment are not this step;
they are refunded from Ben's queue as before. Proved by `apps/api/src/job-cancel.test.ts`, the tenant
case in `apps/api/src/tenant-repair-booking.test.ts`, and `tools/e2e/desk-cancel.spec.ts`.

## Extra work and a handyman running late

**Found on site** (`found-work.ts`). The handyman on a booked job he has arrived records a video
of what he found, with words and photos if he likes, and never gives a time, part or price. It covers new work
and agreed work that must change or come off. The find is saved and `extra.price` queued in one
transaction. A job has one find open at a time, so a second tap adds nothing.

**Voice only.** HandyCam's camera screen also takes a voice note of up to 3 minutes (`voiceId` and
`voiceSeconds` on the find, kind `extra_work_voice`) in place of the video, never with it. The worker reads
it through the same `found_work` reader into the same `Said:` words a video's speech gives, so
`extra.price`, the gas and asbestos stops and the pricing input are one path. The reading is kept on the
job's case file as a `found_work_read` run whose call carries the audio seconds. The customer's page shows
his photos where there is no video and never plays the voice note.

| Status     | What it means                                                                                           | What happens next                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pricing`  | Handy is reading and pricing it. Ben is asked too after `FOUND_WORK_PRICE_WAIT_MS`                      | Handy's questions or price, or Ben's price                                           |
| `asking`   | Handy asked about what it cannot price without. It asks once                                            | His answers send it back to `pricing`, and Ben's clock starts again                  |
| `checking` | The handyman reads the changes, their time, parts and what his pay does, never prices                   | He sends it, or says it is not right: once for another price, the second time to Ben |
| `held`     | Gas work or asbestos, a check every quote gets, the profit check, a second correction or an emptied job | Ben sets lines and what comes off, which goes straight to her, or turns it down      |
| `proposed` | She has a fixed price to accept                                                                         | Her answer, as for any extra work                                                    |

**Gas work is never priced.** A find goes to `held` as gas work as soon as what he typed, said on
the video or answered names it (`namesGasWork` in @handy-os/desk, which counts any mention of a
boiler), when the quote agent reads it as gas work, or when a drafted line names it. What the video
only shows is not read for it. The whole find goes to Ben, other work in it included. The handyman
is told it needs a Gas Safe registered engineer, with the safety line when he tells of a gas smell
or carbon monoxide. Proved by `apps/worker/src/found-work.test.ts`.

**Nor is asbestos.** A find is held as asbestos wherever Handy reads the word (`namesAsbestos` in
@handy-os/desk): what he typed, said or answered, what the video or a photo shows, or anything in Handy's
draft, a question it would not ask him included. "Not asbestos" counts too. The handyman is told not to
disturb it. A find that names both is held as gas work, and he is told of both. Artex is ours, so the word
alone holds nothing. Proved by the same tests.

A changed line is a new line that replaces an agreed one; a removed line is credited at the price
agreed for it. Accepting cancels the tasks of the lines that went. The diary never shrinks for a
smaller job. A price below what she has paid is still offered; her accept is refused and raises the
usual `below_paid` card, once (apps/api `quote-page.test.ts`). Her answer is kept
with what she was shown (`extra_work.answer`), which her page and the video record are drawn from.

Whichever price is sent first stands: a later one is dropped or refused. Sending needs
`jobs.report_progress`; Ben's price needs `approvals.decide`. Finishing the job withdraws a find
nobody has answered. Ben's card is the `found_work` exception, messaged to him at once with
`desk_approver_chase_v1` (the night's quiet hours still hold it). The
[worker](../../apps/worker/README.md#extra-work-found-on-site) reads and prices it. Proved by
`src/progress.test.ts`.

**Extra work never moves the visit under way** (`job-progress.ts`; where it goes is scheduling's
`placeExtraWork`). A morning visit may run on into an afternoon that holds nothing else, and the day
is then held in full. When the visit cannot hold it, or too little of today is left for it, only the
extra gets a later day with the same handyman, kept on the accepted extra work. The customer is shown
that day and part of the day on the text and the page before they answer; an answer to a visit that
has since changed is refused, and nothing is accepted while there is no free day in the next four
weeks. The same placing is applied with the priced minutes when a price is offered and again when she
accepts it. The job is sized whole with its materials trip, but never grows by less than the extra work's
own minutes, and wherever they go they must leave the [room between jobs](../scheduling/README.md).
Proved by `src/progress.test.ts`.

**Running late** (`running-late.ts`). The handyman says how late once. Today's customers from that
visit on are each told: the new arrival time where the visit still fits his hours, moved only by the
delay that reaches it (scheduling's `lateDay`, which counts 15 minutes of driving before each
later visit), otherwise the date picker with no fee, which stays usable after the booked hour. Where there is no picker (not paid online, a longer job part done, or a
later visit for extra work) they are told Handy will be in touch and Ben has a `late_no_day` card.
The same tap again sends nothing more; a different one replaces what has not gone; a customer he has
reached is not told. Setting off for a visit he had been too late for withdraws the ask. Proved by
`src/progress.test.ts` and `apps/api/src/job-move.test.ts`.

A home visit booked today is a stop in the same day, and he can say it from the visit's page as from
a job. Each current tenant is texted the new arrival time, or, where the visit no longer fits, that
Handy will be in touch, and Ben has a `late_visit` card; the visit itself is never moved. A text that
cannot go to a tenant who has not opted out is a `late_visit_untold` card. Proved by
`src/progress.test.ts`, `apps/worker/src/home-visits.test.ts` and `apps/api/src/home-visits.test.ts`.

## A quote made on site (`site-quote.ts`, HAO-2059 part new-quote)

HandyCam's New quote. Opening its form writes nothing. `sendSiteQuote` takes his typed words for a customer of
one of his jobs booked this week (never a tenant's repair) and, in one transaction, makes the separate job at
their home, the `site_quotes` row with his words and their `regulated` classification, and Ben's `held`
exception: `site_quote_unpriced` (the Price it card) or, where the note names gas work or asbestos,
`site_quote_gas` or `site_quote_asbestos`, which offer no pricing; the price writer refuses every manual
price of that job (K6) and the manual-quote card reports it as not priceable. A customer whose data has been
erased is refused. The same words sent twice give the same job. Nothing else is written: no quote version,
queue row, Feed post or message, and no drafter, agent or engine is called. With `handyman.handycam` off the
write answers not found. An erasure takes the typed words (`site_quote.redacted`). Drafting a price from site
notes, recordings, photos, job offers and alerts are not built. Proved by `site-quote.test.ts`.

## The quote wait

What a customer hears between the desk saying it has everything and their quote, when a handyman
has to price the job (`quote-wait.ts`). Under customer picks Handy's price goes out within minutes
with nobody approving it, so that wait is rare.

A price still [held for a check](../quoting/README.md#big-or-complex-prices) from before says
`quote_wait.review_line` ("We're checking the job details and the price against what you've sent. We'll message you here once that's done.") at any hour, promises no time, starts no clock
and, being held, silences an earlier wait's update. Proved by
`apps/worker/src/quote-wait.test.ts` ("the wait line, decided in code").

| Rule                                                                                                                                                                                                                                                                                                                                                               | Where                                                             | Proved by                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| The wait line is chosen in code, never by a model: "We'll have your price over within the hour." only in working hours, with somebody to offer the job to, and the promised time (`quote_wait.promise_minutes`, 60) still inside the offer clock                                                                                                                   | `quoteWaitFor`                                                    | `apps/worker/src/quote-wait.test.ts` ("the wait line, decided in code")                                           |
| Outside working hours, or when the hour would run past close, the line says the price is on its way and promises no time (the founder, 24 Nov 2026: the link still goes in minutes, so the morning is never promised); when nobody can be offered the job, or the chain is already with Ben, it promises no time                                                   | `quoteWaitFor`                                                    | the same ("never promises the hour outside working hours", "promises no time when nobody can be offered the job") |
| The line replaces the desk reply's "shortly" on that path only; the instant SKU path keeps its reply                                                                                                                                                                                                                                                               | `packages/agents/src/turn/desk-turn.ts`                           | `packages/agents/src/turn/desk-turn.test.ts`; `apps/worker/src/sku-auto-send.test.ts`                             |
| `quote_wait.update_minutes` (45) working minutes after the wait message with no quote sent, the customer gets one fixed update: once for a wait message, and never after the quote has gone, the thread is held for Ben (he has taken the conversation, or the case holds an item for him), the customer has opted out or the job has closed                       | `sendQuoteWaitUpdate`, queue job `quote.wait_update`              | `apps/worker/src/quote-wait.test.ts` ("the one update, 45 minutes after the wait message")                        |
| `quote_wait.alert_minutes` (90) working minutes after it with still no quote sent, Ben has one card for the job saying since when the customer has waited and why the quote cannot go, only where nothing in the system will move it; none when the job or quote is already his to decide; it closes when the link goes, the version is replaced or the job closes | `raiseQuoteWaitAlert`, queue job `quote.wait_alert`               | the same ("Ben's alert, 90 minutes after the wait message")                                                       |
| Outside the customer's WhatsApp window the update goes only as the proposed template `quote_wait_update_v1`, once it is approved and configured; free text never leaves outside the window                                                                                                                                                                         | `sendQuoteWaitUpdate`, `@handy-os/contracts` `PROPOSED_TEMPLATES` | the same ("the update outside the 24-hour WhatsApp window")                                                       |

Clocks start only after the desk reply carrying a timed wait line is sent. The no-handyman
line starts no clocks: nothing is promised.

A wait follows the version it was told about. While the system has a next step (a queued send, a
message still to read, the quote watch, a job no handyman fits yet) the alert raises nothing and is
asked again 30 minutes later.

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
`setting-set`).

## A quote never sent

A draft is priced only as it is written, so one left behind then would never be looked at again.
`watchUnsentQuotes` (`src/unsent-quotes.ts`, run each minute by the worker) takes every draft that
has stood ten minutes (`DRAFT_GRACE_MS`) to AI approval (`priceDraft` in `@handy-os/quoting`), asking
again who fits the job. A draft nobody judged for instant booking is sold as an unsure scope. One
nobody fits stays standing and the customer is told once
([nobody to take it](#customer-picks-and-what-proves-each)). One under the contribution floor is its
economics card's, and a job whose changed quote already waits for Ben is left to that card.

Ben has a `quote_not_sent` card only for a quote nothing will move: a draft that has stood
`QUOTE_UNSENT_AFTER_HOURS` (48) in any other state, one whose sending failed, and every waiting
revision, which goes there at once: handymen price no quote, so nothing may wait on one. The watch
closes a card whose quote has since been sent, closed or replaced.

It also closes, as the system, the open cards these rules no longer raise: a big or complex price
held for a check (the hold ends and the draft is priced), a paid job to check, a job nobody fits, a
price page with no free day, a price honoured below the floor (it becomes a line in the founder's
week), and a hold the desk put on a draft whose questions reopen nothing. A tenant's repair with none
of their days to book keeps its card, and so does a price a tenant would be sent. Activity lists each as
closed by the system.

It re-reads the diaries for each sent quote whose page found no day to book (`dayOnOffer`). The
customer is told there is none, and told once more, with their quote link, when one opens.

The card shows the quote as it stands: its lines, its total and any questions the draft left open.
Ben's two choices, through the exceptions resolve route:

- **Send** (`approveUnsentQuote`). On a job nobody holds the draft goes out as Handy's price; one
  nobody judged for instant booking is made bookable in his name. His Send records him as the check
  of a big or complex draft (`passUnheldPrice`). On a job a handyman holds, and for a revision, Ben
  approves it in his own name. The link goes at once and the card closes only when it has gone. A try
  that fails or that the gate refuses can be pressed again: a later press makes a fresh try past the
  earlier refusals (`sendQuoteLinkAgain` in `@handy-os/quoting`), so the link goes once what refused
  it, such as an opt-out or a person holding the conversation, has gone. Once every keyed try a press
  can make (`QUOTE_LINK_PRESSED_SLOTS`) has been refused or has failed, the card offers only Close.
- **Close** (`closeUnsentQuote`). The version is declined, nothing is sent and the job stays open.
  Where no approved price is left, the cards waiting for that price close. A tenant's repair price
  that has already gone is the exception: only its card closes.

A quote a handyman once sent back, one priced before the work changed, one on a finished or closed job
and one for a customer with no phone number or email address cannot be sent. Nor can one on a job
nobody holds while no vetted handyman covers its trades, accreditations and area (`eligibleForJob` in
`@handy-os/scheduling`, the check the price writer makes before Handy's price goes out):
Send returns once one does. Proved by `apps/api/src/unsent-quotes.test.ts`. A
[tenant's repair](../quoting/README.md#a-tenants-repair) cannot be sent either while its tenant has not
said when they are in (the approved price goes once they do) or once they no longer rent the home from
the landlord who would pay. A price already sent comes back to the card when the landlord tries to pay
after that: it stays while the home is not theirs, and Close puts it away without declining the quote.

## Cards the system closes

`closeRetiredCards` (`src/retired-cards.ts`, run each minute by the worker) closes open cards
today's rules would not raise: those of the retired offers to one handyman at a time
(`RETIRED_OFFER_CARD_REASONS`), and those raised for each undelivered notice to a handyman whose
number is not on WhatsApp, which
[his one card](../comms/README.md#a-handyman-whose-number-is-not-on-whatsapp-srchandyman-whatsapp-cardts)
replaces. Activity lists each as closed by the system. Proved by `src/retired-cards.test.ts` and
`apps/api/src/retired-cards.test.ts`.

## A draft Ben asks for

`src/quote-agent-inputs.ts` is what the quote agent is given and how its answer is settled: the job,
its photos' and videos' descriptions, the tools and the checks on the draft. The worker's
[quote agent lane](../../apps/worker/README.md#the-quote-agent-lane-wp5) and extra work use it, and
so does `src/desk-quote-draft.ts`, which the API calls while Ben waits, since the worker's queue runs
one job at a time.

- `draftQuoteForOperator` drafts the whole quote. A job the desk has not scoped is first read by the
  quoting intake, on a copy of the conversation that is never saved. For the same conversation the
  agent is told what it is told for Handy's own draft. No date tiers are asked about: the visit is
  read when Ben previews.
- `fillQuoteJobsForOperator` makes jobs of words Ben typed or pasted, with the jobs already listed,
  as extra work found on site is read. Words that name asbestos make no job; gas work is noted.
- Neither writes anything. What Ben should check goes back as notes beside the jobs. A model that
  does not answer is `DeskQuoteDraftError`, which the API answers as `no_draft`.

Proved by `apps/worker/src/desk-quote-draft.test.ts` and `apps/api/src/handy-draft.test.ts`.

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
- **Our own road table, only under a packer strategy.** The self-hosted OSRM table (`HANDY_OSRM_URL`, built
  from `deploy/osrm`) feeds `driveMinutes`, and so the day timeline, the packer's fit and the VROOM matrix,
  only while `allocation.strategy` names a packer strategy. A drive is read from `travel_times` first
  whatever the strategy; under `as_built` the table is never asked, and a drive the cache does not hold
  is the estimate whatever the URL names. What the table answers is never kept in `travel_times`, so
  switching back to `as_built` leaves the cache as it was: drives cached before are still read. It is
  asked with coordinates rounded to a one-kilometre cell only, and only a host on this machine, a private
  network or one the operator names. Proved in `src/day.test.ts` ("our own road table and the allocation
  strategy"), and against the real image by `tools/road-table/prove.ts` in the Road table workflow.
  Traffic is not read.
- **Without the sidecar nothing stops.** No `HANDY_VROOM_URL`, or a failure, and the same difference
  is measured along the baseline and feasible insertion orders already produced by the day planner (`source: 'estimate'`).
  Proved in `src/suggest-slots.test.ts`.
- **Pick a Day is in date order; Flex and Relax put the least added drive first**, then the day with
  most of his work on it, then the sooner. Opening a day he has no work on counts as
  `routing.new_day_cost_minutes` (40) more driving, so a day he already works comes first. The windows are config in `packages/quoting`; the caller
  passes the window. Proved in `src/suggest-slots.test.ts`.
- **Only a sidecar of ours is asked**: loopback, a private network, Railway's `*.railway.internal`,
  or a host named in `HANDY_VROOM_ALLOWED_HOSTS`. Proved in `src/vroom.test.ts`.

The sidecar's build and Railway configuration are documented in
[the routing sidecar guide](../../deploy/vroom/README.md).

## The one placer (`places.ts`, HAO-1822 part 3)

`placesFor(scope, jobId, { now, handymen?, only?, limit?, holder?, window?, packer? })` is the one place
a handyman and a day are chosen for a job. Switched off: while `allocation.strategy` is `as_built` it
answers null and every caller keeps the order it had; setting `as_built` again is the way back.

- **Layers.** Who may (`eligibleHandymen`: vetted, insured, his skills, in radius), what is open (the
  resolver through the booking check, `window.accept`, which holds the same-day cut-offs at 12:00 and
  15:00, business-only evenings of three hours at most and a long job's visits within its length plus
  four days; and the day timeline), then the packer's order (`packerOrder`). It writes nothing: callers
  commit through the diary, the price card and the gate, and the price never changes with a place.
- **The day timeline** (`@handy-os/domain` `walkDay`, `insertOrdered`, `src/day-timeline.ts`) walks a
  day in order with the drive from the stop before, a merchant stop, the arrival window the customer
  was told and the real finish of each visit. A new job goes in by ordered insertion, pinned to the
  half asked for (`window.slot`), which it may share with the bookings already there, as the diary
  does; a position that moves a paid visit or takes a told visit out of its window is refused. A paid
  visit's start is the one it has among the day's paid visits in order, so the second visit of a shared
  morning is not read as moved from 09:00. A booked job's told window is read from its newest paid
  checkout.
- **Callers through it today.** A claim's day (`holdClaimDay`), a sick-day hand-on (`handOnShutDay`)
  and the quote's dates (`suggestPackedTierDays`, up to ten nearest, each date's band from the best
  eligible handyman for it). The other packer callers in `picks.ts` still read `packerFits`,
  `packedOrder` and `packedPlaceOrder` directly, the layers `placesFor` is built on.
- **Proved in** `src/places.test.ts`, `src/allocation.test.ts`, `src/day-packer.test.ts` and
  `packages/domain/src/day-timeline.test.ts`.

## Night make-safe visits (`night-make-safe.ts`, `night-notices.ts`)

HAO-765, piece 3. A tenant's danger-now emergency at a landlord-plan home with a saved card in good
standing, out of hours (night, weekend or bank holiday) with someone on call and `quoting.emergency_rate`
set, gets a make-safe visit. It never opens for a gas smell, and only when the visit's price is within the
plan's emergency limit.

- **The visit is its own job.** Its price (`writeMakeSafeQuote`, one "Make-safe visit" line of
  `night.make_safe_minutes`, default 60, at the emergency rate) and its card charge belong to that job,
  never to the tenant's repair. Nothing is charged until a handyman accepts.
- **The ask runs on the queue.** The first two on call who could be paid (tax profile, agreement and HMRC check) are asked in turn for `night.accept_minutes`
  (default 10) each, then Ben is alerted for the same time. With nobody payable on call no visit opens and
  the repair's own booking runs as it always did. When nobody accepts, the visit is `off`, its
  job is cancelled, nothing was charged and the repair's own booking runs as it always did.
- **Accepting charges the saved card** at the quoted price (no pay-in-full discount), then makes him the
  lead and tells the tenant and the landlord who is coming and the time he gave. No arrival is promised.
- **A charge answered after his hold went bought nothing.** The provider can take the money inside the
  charge's thirty minutes and answer only after the clock has let his hold go and asked the next
  handyman. That money is held unallocated with no invoice, so the next handyman can still take the
  visit; he is told his time ran out (or that someone else has it); and a queued job
  (`night_visit.refund_charge`) gives that charge back to the landlord's card. Only the provider's
  confirmation is posted, from what the job holds unallocated, and it closes Ben's card about the money,
  which stays open when the provider refuses. A charge the provider confirms later through its webhook
  is settled the same way (`settleCheckoutPayment`).
- **A charge with no answer never keeps the visit untaken** (captain, 2 Jan 2027, under Handy OS rule 6).
  When the provider gives no answer to his charge, or a press finds an earlier press's charge still
  unanswered or still being taken after its hold went, he is sent while the visit is his to take, with
  that charge as the visit's: the card is never charged a second time for it, and Ben has a
  `night_visit_unpaid` card, which closes once the charge is paid. An earlier charge found paid sends
  him the same way. A charge the provider says it is still taking under his own hold keeps the visit
  for him until the provider answers, as before. A press that stops mid-charge leaves its hold to the
  clock, which clears it after the thirty minutes; the next press is then sent.
- **Safe needs a before and an after photo.** The visit, its times and photos are the home's record
  (`nightVisitsOfHome`). Marking it safe writes the handyman's call-out pay. With no video of what is left, the repair's booking
  runs in working hours, priced as it always was and charged separately; with one, Handy prices what is left from the
  video as a new price on the repair (never on the visit's job), and Ben gets a card with the video only when
  Handy cannot.
- The notices are fixed words (`NIGHT_VISIT_*_WORDS`) so they can go by text outside WhatsApp's window.

Proved in `apps/worker/src/tenant-repair.test.ts` (the night make-safe describe).

## Gas Safe cards (`gas-card.ts`)

A handyman sends their licence number and both sides of their card from the app's Me tab, or, once the team
skill has asked for it, as two photos on WhatsApp (`sendGasCardFromPhotos`, with the number read off the front;
`team-paper.ts` and the worker's `src/team-paper.test.ts`). Ben gets one queue card per card sent, looks the number up on Gas Safe Register (it has no API) and records the registration's
end date, each kind of gas work with its own end date, that insurance covers gas work and that the engineer is
listed under Handy's registration. A card Ben checked is the only source of the `gas_safe` accreditation and
of the kinds of gas work (`gasWorkOn` in `@handy-os/scheduling`); `gas_safe` typed on a profile counts for
nothing. The worker's watch asks for the new card 28 days before the registration or any kind ends, marks a
run-out card lapsed and puts each booked gas job a lapsed card leaves uncovered on Ben's queue. Ben can mark a
checked card lapsed at any time, and closing a card's queue item without checking refuses it. A
lapsed card's booked job stays on the queue until it leaves him, is cancelled or a new card covers him. Proved in `src/gas-card.test.ts`, and the refusal on close in
`apps/api/src/held-close.test.ts`.

## Commitments (`commitments.ts`, `commitment-sync.ts`)

One record, `commitments`, holds every promise or duty somebody must keep: who holds it now (a job
owner's name, from `job.owner_set`), the role accountable, when it is due, the next step, the evidence that
closed it, who acknowledged it, and its state: the fields of `ScreenObligation`. Ben's exceptions queue is
folded in, not copied: each card that asks something of a person has one commitment (`card:<id>`), opened,
revised, handed over and closed by the worker's sweep (`sweepCommitments`) after the job-owner sweep, and
only through `openCommitment`, `holdCommitment`, `acknowledgeCommitment`, `reviseCommitment` and
`closeCommitment`, each with its typed event. `closeCommitment` is not exported from the package: a commitment
closes only through the writer of the record that closed it, the sweep for a card. A due time is labelled: `agreed` when somebody promised it
(a booked callback's slot only), `review_target` for the desk's own look-again time on any
other card, a call task's target included (60 minutes when urgent, a day otherwise), which is never shown or sent as a promise. A missed
callback's replacement card (it names the booked card it replaces) carries the one commitment (the database's unique `callback_key` names the first booking, so overlapping sweeps make no second one, and the source only moves forward to the replacement), its agreed
time and its holder on. A closing is evidence by reference: the commitment's own card and its resolution, (a call as evidence is HAO-1886's). The sweep folds every card still standing, however old, and every card that resolved at or after
`COMMITMENTS_ACTIVE_FROM`, however late it runs, so a card raised and resolved between two sweeps is
opened and closed with its evidence; a card resolved before that moment is history and gets a commitment only
if it already had one. Proved in `src/commitments.test.ts`, `apps/worker/src/job-owners.test.ts`.

Oversee reads the record through `readCommitments` and `toScreenObligation`, built into the screen-view
contract by `apps/api/src/views/oversee.ts` (the open commitments and the latest 50 closed): the desk's
seats read all of them, and a role that never sees a price reads only what it holds, with no price and no
closing evidence. Proved by `apps/api/src/oversee.test.ts`.

Operate reads the same record for what needs a person (`benEntries`, the open commitments the desk is accountable
for, with their cards) and acts on it: `apps/api/src/actions/operate.ts` takes a card through
`acknowledgeCommitment`, and hands on or decides through the desk's own reassign and resolve, then runs
`syncCommitments` so the record follows the card at once. The sweep also keeps a chat quiet while a complaint is
open on it (`syncComplaintPauses`, through the conversation's control, which the one gate honours) and gives it back
when the card closes, never a chat a person took by hand (rule H12). Proved by `apps/api/src/operate.test.ts` and
`apps/worker/src/complaint-pause.test.ts`.

## The rival-ad scan and the campaign brief (`ad-scan.ts`, `growth-campaign.ts`, HAO-2138)

Once a month (the first Monday's run puts `growth.ad_scan` on the clock an hour after the Maps read) the scan asks, through
the treg caller, Meta's Ad Library (free, ceiling 0) for UK ads matching four handyman and property-maintenance words, and
Google's Ads Transparency Center ($0.004 a call) for the websites of the ten Maps rivals the latest Maps read kept
(`MapsRival.domain`; the business's own site is left out). `ad_scan_runs` keeps one row a month: each ad's advertiser, words,
first and last day seen, platforms and library link, and no picture (the Meta link is built from the ad id, as its snapshot
link carries a token). A month costs about $0.04 under `growth.treg_cap_usd`; a stop keeps what was answered. If Meta answers
every search with no UK ads, the run keeps Google's alone and the panel says so once (`takeAdScanMetaEmpty`). Proved in `src/ad-scan.test.ts`.

After the scan, with `growth.drafting` on, the skill drafts one `campaign` brief a month (`runCampaignBrief`): code chooses
three angles from the figures (paid jobs by trade, room in the diary, the live offer) and a photo from the website for each
(`CAMPAIGN_PHOTOS`); the drafter words a headline and two lines each, shown rivals' words as untrusted input. `saveGrowthDraft`
checks them (no AI words, no rates or typed figures, no invented review, no customer photo, a price only as the live offer's
`{minimum}`), and the brief takes one of the three waiting places for the founder's yes, edit or no. Approval keeps the brief:
nothing goes live, and a campaign is made, paused, by hand on request. Proved in `src/growth-campaign.test.ts` and the contracts' labelled set.

## Growth drafts (`growth-drafts.ts`)

The Handy agent's growth drafts (a page or an offer, with the figures and jobs that chose it) wait in
`growth_drafts` for the founder's yes in the panel Waiting for your yes (`growth.approve`, the owner's alone).
At most three wait, and one unanswered for 14 days lapses through the delayed job `growth.draft_lapse`. Every
save and edit passes the content checks in `@handy-os/contracts` (no typed figure, no AI words, no gas work, no
multi-trade project, a place and trade the business covers, and for a page enough words of its own to rank). A verdict is kept on the decision record with skill
`growth` (`readGrowthDecisions` in `@handy-os/desk`) and never feeds the autonomy ladder. The weekly run below drafts them. An approved offer
draft is added to the Offers page through `setOffers` (the API passes its save in), so overlap, a past start and too many
offers refuse it and a started offer never changes. It carries words, dates and snow only. Its gift terms are copied by
code from the last Offers version the founder saved (its reason ends `FOUNDER_SAVED_REASON`, or, for a version older
than the marker, its writer held a role granting `growth.approve` at that moment by the grants' history) that added an offer or changed a gift against the list before it, else from
`quoting.welcome_gift`; Ben's edits, later role changes and End now never count. The only placeholder in an offer's words
is `{minimum}`, filled from the gift, and the setting `marketing.offer_filled_words` records the text and minimum it last filled into each offer's words, so only words still exactly so follow a
later change of the minimum. A draft's snow is read beside its fields, not inside them, so a browser from before snow still parses them. Approve and Change carry the gift revision the founder saw (`offerGiftRevision`); a
different gift now refuses with `gift_changed` and records no verdict. A draft not approved by the end of its start day lapses. An approved page publishes its page record (`page-records.ts`). Proved in `src/growth-drafts.test.ts` and `apps/worker/src/growth-draft-lapse.test.ts`.

## The growth skill's weekly run (`growth-skill.ts`)

Search Console (`search-console.ts`): the queue job `growth.search_console` is put on the clock by the measuring agent's
scheduler for the Sunday evening before each Monday's growth wake, whether or not drafting is on. It asks Google's
Search Console API, with a read-only service account key the worker alone holds (`SEARCH_CONSOLE_SERVICE_ACCOUNT`,
`SEARCH_CONSOLE_SITE`), for the last 28 days (ending three days back) by page and query, and keeps clicks, impressions
and average position in `search_console_reads` as one row per week: website pages only (`websitePageKey`), at most 500
page-and-query rows, and a query that reads as a phone number, an email address or a postcode is dropped. With no key
or on staging the worker reads nothing. A key Google refuses is kept as a `refused` read, not retried, and the
founder's "Waiting for your yes" panel says so once (`takeSearchConsoleRefusal`, marked told in the same transaction); a
refusal that follows another is not told again until a good read comes between. Any other failure throws, so the queue
retries. `read_growth` returns the latest good read, and a page candidate's figures gain the impressions of searches
for its trade in its city that showed our pages but not that city's own page for the trade, which rank candidates first.

Google Maps rank (`maps-rank.ts`, HAO-2124): the queue job `growth.maps_rank` goes on the clock beside the Search Console read,
as its own job, so neither holds the other. It asks DataForSEO's Google Maps SERP API through treg's pass-through (`treg.to/call/dataforseo`, key in `X-Treg-Token`; standard queue, $0.0006 a search) for
six searches (`MAPS_RANK_SEARCHES`) at each point of a 5 by 5 grid 2 km apart centred on the premises (150 searches a run)
and keeps one row a point and search in `maps_rank_points`, under one `maps_rank_runs` row a week: the profile's rank by its
place id (null when it is not listed), the result count and the first result's place id; figures and place ids only. The
worker alone holds `TREG_KEY`, `MAPS_RANK_PLACE_ID` and `MAPS_RANK_CENTRE` ("lat,lng"); with any
missing, or on staging, nothing runs. A search that fails is left out of the week, a run where every search failed keeps
nothing and ends quietly, and nothing throws. The setting `growth.maps_rank_cap_usd` (default 2) is the most a calendar month
of runs may send at $0.0006 a search, every search sent counting; a run that would pass it sends nothing, is kept as
`capped`, and the founder's panel says so once (`takeMapsRankCap`). `read_growth` returns the latest week and the one before
(`mapsRank`); the panel draws one grid for each search and names a change only for a search where a rank moved. Proved in
`src/maps-rank.test.ts`, `apps/worker/src/search-console-weekly.test.ts` and `apps/api/src/ops/growth.test.ts`.
The weekly indexing check (`page-indexing.ts`, HAO-725) is report-only and its own queue job, `growth.page_indexing`,
put on the clock a quarter of an hour after the Search Console read (`growth.search_console`). The production worker runs it on a
queue lane of its own (`createWorker`'s `lane`), so it never stands in front of another job, and the run checks its two-minute
limit before each inspection. It runs with the same key, and only when the worker knows the website's own address (`WEBSITE_ADDRESS`, never the
app's `SITE_ADDRESS`). It fetches the website's `sitemap.xml`, the site's own public list (a redirect is not followed;
anything off that host, and any query or fragment, is dropped; nothing not listed is ever asked about, fetched or kept), asks
Google's URL Inspection API about every page and its `www` twin (at most 300 addresses and two minutes a run; Google allows
2,000 a day), and fetches each sitemap page itself without following redirects, to record the site's fault: a status other
than 200, a redirect, a noindex (header or meta) or a canonical to another address. One row a page a week goes to
`page_indexing_reads` (Google's coverage state, last crawl, the site fault; Google's canonical addresses are never stored),
each with a `page_indexing.inspected` event. Google or the website failing leaves the week unchecked; a sitemap over the cap,
or a week in which a website address did not answer, is kept but tells nothing; a week found and not kept fails the job, and
its next delivery keeps it. Only when something changed since the last full week does the founder's panel say how many listed
pages Google has and name each page that left the index or gained a new reason, as the site's fault or Google's, once
(`takePageIndexingNews`, held on the week's own `page_indexing_weeks` row, so it does not wait for the performance read). `read_growth` returns each page's state at the
latest check. Nothing ranks or drafts from it: indexing-driven ranking and revisions are deferred to a follow-up. Proved in
`src/page-indexing.test.ts` and `src/page-indexing-boundaries.test.ts`.
Maps rivals (HAO-2130): from the same answers, with no extra call, the run keeps in `maps_rank_runs.rivals` each search's top ten at the
grid's centre point (place id, business name, rating, review count) and the profile's own rank, rating and review count there;
`read_growth` returns them in `mapsRank.thisWeek.rivals` and the founder's panel shows the top three and the review gap to the leader.
The contract's `MapsPlaceItem` strips everything else from the item (phone, address, website).

The treg caller (`treg.ts`, HAO-2130): treg (treg.to) is a pay-per-call tool service in early access with no uptime promise,
and every call the worker makes to it is to go through `TregCaller.call`, which only the worker builds (`tregFromEnv`, from
`TREG_KEY`; null without the token). Only the monthly rival-ad scan below calls it (built in the worker, never on staging, and only with `GROWTH_AD_SCAN=on` on the production worker, so it ships off): the Maps rank check above still sends its own calls and keeps its
own cap, until a later change moves it onto the caller and builds the caller in the worker, never on staging. The caller ships inactive (`src/treg-inactive.test.ts`). Before that later change wires it, it must meet four conditions: the spend month is enforced at the send boundary; treg's documented refusal-code header is recognised; a notice's dates and facts stay together per run; and real notices are acknowledged in bounded batches. A call sends the token, an `Idempotency-Key` of
`<job>:<week>:<request>` and
`X-Treg-Route-Max-Cost`, and keeps one `treg_calls` row a send with a `treg.call` event in one transaction: the tool, the
charge (`X-Treg-Cost-Micro`), its call id (`X-Treg-Call-Id`) and the outcome. The setting `growth.treg_cap_usd` (default 5,
0 to 50, changed in Founder settings by `growth.approve` alone) holds a calendar month: a call is written `reserved` at its
ceiling before it is sent, so a call in flight holds its room, and a call whose ceiling added to the month's charges would
pass the cap is not sent and is kept as `capped`; a cap of 0 refuses every call. The month is read when the call is reserved, after any wait for the business's lock. An answer replaces the ceiling with the charge it names, in the month the
call is really sent (the caller's own clock, never the job's queue time); nothing is reconciled afterwards. A call whose outcome is uncertain (timeout, a lost or cut-short answer, a
body that is not JSON, a gateway's answer that carries nothing of treg's, a worker that died mid-call) is kept as `held` at
its ceiling, is never sent again by itself, and ends the job `stopped` for that week (`uncertain`); only a connection proven
never made (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`) is a free `failed` row that throws `TregProviderError` for the queue's one
retry, as is a failure treg itself answered (424, any other 429, 5xx, with its call id or charge). A refusal that no retry
mends (401; 402 `insufficient_balance` or `route_max_cost`; 403 `funds_required`; 429 `member_spend_cap_reached`), read from a
JSON body on an answer carrying treg's `X-Treg-Error: 1` marker, is kept as `refused` with the charge and call id treg names, ends the job `stopped` and stops every later call for that job and week. The growth panel
lists each kind of stop, dated, until it says it has drawn it (any number of records at once) (`tregStopsToShow`, then `markTregStopsShown`), never marking one on
a read, and no later call, answered or not, hides one. The caller never follows a redirect, as the token would go with it. Proved in `src/treg.test.ts`.

`growth` is the eleventh skill on the register (piece 8): no job stage, no card kind from Ben's pile, a clock as
its one wake, the sign-offs as its seat. The queue job `growth.weekly` (`RULE_SKILL` growth) is put on the queue
for a Monday by the measuring agent's handler once that run is on the record, and only while the setting
`growth.drafting` is on. The setting is off until the founder switches it on in Founder settings (`growth_drafts`,
with the preview of what it does, and only for who holds `growth.approve`: the owner, never an admin), which
writes it through `setGrowthDrafting` and the one settings writer.

Code decides first, the drafter only words it. `runGrowthWeek` is two short transactions with the model calls
between them: the first chooses, the second takes the growth lock, then confirms the queue's claim, the switch and
the choice again and saves, so a switch change waits for a save in hand (`setGrowthDrafting` takes the same lock).
A save that has something to write also takes `lockCapacity` (@handy-os/scheduling) before it reads the diary, and
reads it at the time it holds the locks (`clock`, read again after the diary locks it waited on, locking any handyman cleared meanwhile), the offer's dates staying as chosen. An offer save takes the Offers lock first (after the growth lock, the order an approval takes them in; an approval takes no capacity lock) and reads the current Offers, so a name or dates the founder saved by hand during the model call stop it. A booking, a held slot, a
blocked date, a change to a handyman's days, a diary setting, a handyman's profile or vetting, a role grant that lets a handyman answer offers, a home's let-room count or the
service areas waits for the save, and a save waits for one in hand, so a draft is judged against the room that stands
when its locks are held and nothing that changes room commits until the draft has. A run with nothing to save (the
switch off, the week's drafts already won, or no words back) ends before it takes a diary lock, and the prompt-only
verdict history is read outside the locked save. No lock is held while the model words a draft (proved against a
real PostgreSQL in `src/growth-capacity-contention.test.ts`).
Each kind of draft has one receipt per business and week (`growth.weekly:<Monday>:<kind>`), so a replay drafts
nothing twice, and a switch-off or a booked-up diary while the words are written stops the save. It asks for words only
for the places the founder has left of the three (a page first), and none when three wait. Code picks the
trade and place (the most distinct paid jobs, then the most room, among trades the business covers in areas it
serves) or the dates of an offer, and drafts nothing for a trade or area with no room over the next four weeks
(`capacityOverDays`; a day has room when one half of it can take a visit), nor an offer when no handyman has room on
the offer's own dates (each handyman-day counted once, for work covered in a place served); outside the service
area or the work covered, or already waiting, approved or rejected. A page's words are code's too: the model only
picks and orders the chosen trade's reviewed work (`GROWTH_TRADE_JOBS`, from the brief's `jobs`), and `composePageFields`
writes the whole page around it, so a page can promise only that work, in its chosen area. A choice with none of the
reviewed work saves no page; the content checks still run on what is composed, and on the founder's edits. An offer's words are code's: the model only names it, from a few plain words (`OFFER_NAME_WORDS`), and code
writes the page and WhatsApp words around the name, so an offer can promise no trade, place or figure. A page or offer
the founder rejected is refused at save time whatever it is called (a page by trade and place, an offer by its name or
its words), and a rejected offer holds off the next for four weeks.
A draft goes through `saveGrowthDraft`, so its content checks, its limit of three and its reason (every figure with
the job ids that opened it, a job counted once) hold.

`readGrowth` is the skill's `read_growth` tool at auto: paid jobs (`invoice.paid`) by landing page, campaign,
page-test version (first-touch version tokens, with the test they belong to) and offer, the live and upcoming
offers, the founder's last 20 verdicts with their reasons, and room by trade and area. It returns counts, labels,
dates and ids, never a customer's name, contact detail or words. A visitor's first page reads as one of the
website's own pages, served whether or not a search engine may index them, by the list the website and the contracts share (`website-pages.ts`: `home`, a top-level
page such as `landlords` (a first page recorded at the old `/property-managers` address, which now forwards there, counts as it) or `tree-surgeon/<town>`, `<city>`, `<city>/<service>` or `<city>/<service>/<suburb>`, each a
combination the website builds) and a campaign as `<service>-<city>` for a launched city and a service or `<city>`; each is its
own group, so a service page and its suburb page, or two cities' campaigns, never merge. Anything else, what a visitor
typed or a city and service the website does not build together included, is `unknown` with its jobs counted and its
words never echoed. A page draft's figures roll up the
service pages and campaigns of its own city whose service is for its trade, each job once. An offer is read by an opaque reference
and a label built from its dates, never the name typed in the Offers editor (which stays on the Offers screen and in a
job's offer key). A verdict's reason is a
line code builds from the draft's identity and, for a no only, one plain cause (too like another, money, wording, timing,
place or work) when the founder's note objects, says exactly one and sets nothing against it (a note that only mentions a subject gets the neutral line). The note
is free text and so reaches neither the read nor either model prompt, and an approval or a change carries no cause. A plan
reads the business's areas, handymen and diaries once; an offer's room is a slice of the same four-week read.
`draft_page` and `draft_offer` stay at approve for good (`CLOSED_AT_APPROVE`): the ladder
refuses to promote them (`closed_at_approve`) and shows these rows, and `read_growth`'s, as fixed levels with no
control, and the ladder service refuses to demote them (`fixed_level`) and reads any stored level as the fixed one. Proved in `src/growth-skill.test.ts`,
`apps/worker/src/growth-weekly.test.ts`, `packages/desk/src/ladder.test.ts` and the signed journey
`growth-draft-to-paid` (`tools/v1/growth-draft-to-paid.test.ts`).

## Handy's top-up of a lone Let us pick visit

With `routing.lone_visit_charge` on (and the packer on), `recheckLonePay` (`src/lone-pay.ts`) runs in the worker for
the `lone_pay.recheck` that `appendBookingEvent` (`packages/scheduling`) queued with each booking event that can
change a handyman's day. It grants the live lead's assignment the floor (`routing.lone_visit_floor_pence`) when the
sale was Let us pick, read from the settled checkout's own sold claim (a later claim that books the day is a copy
without it), the lead holds a confirmed one-day booking, and he has no other confirmed booking that day. The grant is
`agreed_pay.floor_pence`, written through `agreePay` (stored even when the work already pays it, so scope taken off
later is topped up); the desk's own placement leaves the sold claim's terms as they were, so the sale still reads as
Let us pick. His top-up is the floor less the labour and gift of the work
that row pays (`topUpOf`, money), so extra work shrinks it. A grant is never withdrawn for the assignment when another
job joins the day, and a new lead after a move is checked afresh. Before a grant the contribution check costs the top-up
on the work `workOutAgreement` selects (money's export, the same selection `agreePay` pays) with
`customerContribution`'s `topUpPence`, `settledRoutePayPence`, `settledLabourPence` and `contractorPartyId`, over the
invoice's current lines without its fees; the settled labour pays no receipts, so the work's receipts are added to the
cost once. Desk sign-off backfills a lead's missing pay row, then runs the recheck under the job's lock, so the payout
pays the floor whichever of sign-off and the worker gets there first. A refusal follows the captain's
answer on small jobs (`price_in`): Handy never tops up at a loss, so the pay stays as agreed and Ben gets a
`lone_top_up_refused` card that holds neither completion nor the invoice and clears when a later recheck grants the
floor. The customer's price is never touched. Proved by `src/lone-pay.test.ts`,
`apps/api/src/agreed-pay.test.ts` and the bench's `money-cases.test.ts`.
