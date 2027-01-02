# @handy-os/scheduling

The one availability resolver, working hours and bank holidays, holds and bookings, and Ben's
callback diary. This file records the WP2 rule it holds (docs/handover/WORK-PACKAGES.md WP2), with
the test that proves it.

## Working days and capacity

The [working-days panel](../../apps/web/README.md#working-days-panel), Ben's and the handyman's own,
keeps typed days and confirms a lapsed standing week through the shared availability route in
`apps/api/src/availability.ts`. `diaries.manage`
permits managing any handyman here; `diary.manage_own` permits only the caller's own diary. A
change under `diary.manage_own` alone is not written when it would shut the day of a job nobody has
claimed (paid, or still being paid for), or close its held half with a typed day's hours:
`diaries.manage` decides that. The exception is a paid flexible job's held place, which the holder
may shut with `clashes: 'move'`, or with `'keep'` where other work is shut too and stays: the hold
moves, or the job is Ben's where nowhere takes it (`rehomeClaimHold` in `@handy-os/orchestration`).
Writes record the caller's vouch through `setStandingDay`, `setTypedDay` or `setTypedEvening`. `clearTypedDay`
records who withdrew an override and when, retaining the row; the resolver ignores cleared overrides.
The API behavior is covered by `apps/api/src/availability.test.ts`.

Capacity and route planning use each handyman's hours, split by `dayHalves` in
`src/slot-times.ts`, rather than requiring those hours to cover fixed standard slots.
That function owns the split rules; each half holds at most four hours of work. A normal
08:00–17:00 day can therefore sell Morning, Afternoon or Full day. Existing bookings and live
holds reduce the relevant half's capacity. Proved by `src/capacity.test.ts`; route-window
coverage is in `packages/orchestration/src/suggest-slots.test.ts`.

A half day holding a job keeps room before another: `scheduling.between_jobs_minutes` (45 unless
set, 0 to 240) comes off that half's free minutes for each booking or live hold already in it, so a
second job needs its own minutes plus that room and a job alone in its half needs none. A morning
holding a 2-hour job offers a second of up to 75 minutes. A full-day booking keeps the room in both
halves. A job with parts we supply, such as a tap, takes `scheduling.collection_minutes` (30 unless
set, 0 to 240) of diary time for a materials trip on top of its time on site, and its price does not
change. The price writer marks such a line (`quote_lines.requires_material_collection`; the
[quoting guide](../quoting/README.md)), and the trip is kept while the customer keeps a marked line
(`collectionTripMinutes`). It stops at four hours for work that fits a half day and at the end of the
last day for longer work (`withCollectionTrip`). `diaryMinutes` adds it wherever a booking is sized
from a quote's lines, and `jobNeeds` includes it. Neither setting moves a booking already made: a place whose job gets shorter keeps its days and a
payment keeps the day held for it, while a new place, or one whose job grows, must leave the room.
Proved by `src/capacity.test.ts`, `src/bookings.test.ts`, `apps/api/src/quote-page.test.ts` and
`apps/api/src/picks-kept-lines.test.ts`; the mark by `packages/quoting/src/agent-quote.test.ts` and
`packages/quoting/src/price-writer.test.ts`.

A later visit for extra work is a job in its half like any other. A late day counts only the drive,
15 minutes, between one visit and the next, across the two halves too; the rest of the room is spare
to take up lateness (`src/running-late.ts`, proved by `packages/orchestration/src/progress.test.ts`).

The resolver also returns `availableMinutes` before bookings and `bookedMinutes`, retaining the
denominator on fully booked days. The room kept between jobs is in neither as booked time, so it
counts as no demand. `capacityOverDays` accepts `bookedOnly: true` to exclude holds
from that measurement; ordinary availability still includes live holds.
The pricing use of these measurements belongs to the
[quoting guide](../quoting/README.md#confirmed-commercial-pricing-off-by-default).

`sameDayHalves` says which halves of today a piece of work booked now can still be done in. He
must get there first (the caller passes the lead time, the room kept between jobs), and the work and
what the half already holds must both fit between his arrival and the half's end. Work over half a
day is never booked today, and a half past its cut-off has no free time to offer. Proved by
`src/capacity.test.ts` ("booking today").

Bookings record the `dayHalves` start from the resolver's working window when placed. Date changes
use that recorded start for the late-fee clock and the check that work has already started, even
if the diary's hours later change.
An 08:00–17:00 afternoon starts at 13:00 UK time; a standard 09:00–18:00 afternoon starts at
14:00. Morning and Full day use the morning start. Proved by `src/date-change.test.ts`;
the [money guide](../money/README.md#the-balance-invoice) owns the fee and its invoice treatment.

A job has one booking. A later visit for accepted extra work is kept on the extra work itself
(`src/extra-visits.ts`), and the resolver counts it in his diary beside the bookings.
A team day's second part (`job_parts`, `src/team-parts.ts`, HAO-876) is counted the same way in the
partner's diary, and stands only while the very booking it was placed with (`booking_id`) stands with
the lead on that day, so releasing, lapsing or replacing the booking frees the partner with nothing
else written. At most one part per job.

A move the business asked for is kept on the booking (`move_kind`, `move_reason`, when and by whom) until
it ends, and the booking itself stands unchanged meanwhile (`src/bookings.ts` `requestBookingMove`,
`closeBookingMove`). A move for a handyman running late (`src/running-late.ts`) also leaves the
picker open after the booked start. Confirming a new day ends the move
(`booking.move_closed`); the [money guide](../money/README.md#the-balance-invoice) owns the fee exemption.
While a move to another handyman is open the picker is closed:
its days would be read from a diary that is no longer the job's. `transferBooking` passes a confirmed
booking to another handyman on the same days and the same part of the day, only when the resolver
says his diary can take it there (`bookingFits`), passes the job's tasks to him with it, and gives up
any change of date the customer was holding in the first handyman's diary. Proved by `apps/api/src/job-move.test.ts`.

Migration backfills older bookings through the resolver. If a start remains unresolved, date changes
use the available window opening (or midnight if no window is known), without substituting standard
hours. Covered by `src/date-change-diary.test.ts`.

Payment confirms an uncontested hold even if its day has since closed, including a delayed webhook
after hold expiry; the API raises a date clash for Ben and notifies the handyman of the booking.
An expired hold on an open day must still fit the resolver's effective capacity; competing work
can leave the paid job without a date. Covered by `src/bookings.test.ts` and
`apps/api/src/booking-diary.test.ts`.

## Who may write capacity

A handyman's diary is written by one transaction at a time (`lockDiary`: a booking, a held slot, a transfer, and
his standing, typed and imported days), and the business's blocked dates by one at a time (`lockBusinessDays`:
`blockDate`, `unblockDate`). The same business-wide lock (`lockBusinessCapacity`, @handy-os/db) is taken by what
decides who may take work and how much: a write of `area.coverage`, `availability.vouch_days`,
`scheduling.between_jobs_minutes` or `scheduling.collection_minutes` through `writeSetting`, a handyman's profile,
vetting, a grant or removal of a role that answers offers, booking a home visit (its visitors' diaries are taken in preference order, so it takes this lock first), a home's let-room count (it sets a booked home visit's length, `correctLetRooms` and
`setHomeFacts`) (a write that leaves the count as it was read never writes it). A reader that must see capacity as it stands once it holds the locks takes
`lockCapacity`: that lock, then the diary of every handyman who is or can become vetted (`possibleHandymen`: a working role, an approval and an insurance date on file, not erased), once, in id order, the one order a booking transfer takes two; the clock is read only after those are held, and it returns
that instant, which it then reads at. Writers that only free room are not fenced. All are held to the end of the transaction. A write waits for it and it waits for a write in hand, so nothing that changes
room commits between its read and its commit. The growth skill's save is that reader (`packages/orchestration`).

## Evenings

A day can open its evening, 18:00 to 21:00 (`SLOT_TIMES.evening`, 180 minutes), beside its daytime,
on its own switch on each standing weekday (`availability_patterns.evening`) and each typed day
(`availability_exceptions.evening`), off unless somebody switches it on. A weekday written without
the switch keeps its own. A date typed as a working day without it keeps the evening the date has; a
date typed off without it shuts the evening too. `setTypedEvening` switches one date's evening and
types its daytime as it then stands.

The resolver counts the evening only where the winning path, the typed day or else the standing week,
has it on. A blocked date, a bank holiday the standing week would open, a lapsed week and a retired
handyman shut it with the day, and today's goes at the afternoon's cut-off. With it on, the day's
own hours count up to 18:00 (`daytimeHours` in `@handy-os/domain`), so no time is counted twice; that
can move where a long day is split, and a handyman's own change that would close a held half this way
is treated like any other that would. It is reported apart as `eveningMinutes`: it is in neither
`offered` nor the free halves, a full day does not take it, and it is in no demand measurement. Only
a booking whose slot is `evening` takes it. Proved by `src/capacity.test.ts`,
`src/resolver.test.ts`, `apps/api/src/availability.test.ts` and
`apps/api/src/picks-journeys.test.ts`.

`evening` is a booking slot (`DIARY_SLOTS`): it takes 180 minutes, 18:00 to 21:00, in the evening
alone, and overlaps no daytime booking. `openDays(..., { evenings })` offers it, beside the halves, for
work of up to 180 minutes that the free evening can hold; a day with only its evening open is an open day.
A caller passes `evenings` only for a quote that offers them (`offersEvenings` in `packages/desk`,
true when its set-out carries the out-of-hours promise), so a homeowner's quote, Let us pick and the
daytime fallbacks never see one. The day-route planner and gap offers leave evening visits alone.

Moved from the AGENTS.md product paragraph on 28 Dec 2026: a business customer's quote that offers evenings also sells Evening, 6pm to 9pm, on Pick a day, and on Priority where a handyman is named (Handy's own first-available Priority stays daytime), for up to three hours of work, at a fee frozen on each quote when it is priced (£65 by default, £120 when booked as Priority, so an older quote keeps what it froze), which is the handyman's pay net of VAT. Let us pick stays daytime. The fee is set out in [the quoting README](../quoting/README.md).

## A confirmed week lapses (`src/standing-availability.ts`, `src/week-nudge.ts`)

A usual weekday is offered only while its confirmation is recent: `availability.vouch_days`, 14
unless set otherwise, read by the one resolver at the moment of asking. A typed day is a statement
about that date and does not lapse. Days already sold are read as they were vouched (`soldDays`,
`vouchedWeek`): a booking's days, a paid claim's held day and a change of date held while she pays.
So a lapse stops new sales and neither reports a sold day shut nor moves it or its start. Proved by
`src/standing-availability.test.ts`, `src/resolver.test.ts`, `src/bookings.test.ts`,
`src/date-change-diary.test.ts` and `apps/api/src/picks-journeys.test.ts`.

On `availability.nudge_weekday` (0, Sunday) at `availability.nudge_uk_time` (18:00 UK) the worker
asks each vetted handyman with usual days whether they still stand. A WhatsApp reply of just "Yes"
within seven days of the question confirms every usual day with its daytime or evening on, as it
stands, in his name at the moment he
sent it, and he is told so. Any other words go on to be read as any message from him is. A lapsed
week can also be confirmed at any time with **Confirm these days** on the
[working-days panel](../../apps/web/README.md#working-days-panel), by the handyman or by Ben. The
[deployment guide](../../docs/deploy.md#what-is-ready-and-what-is-not) owns the template the
question needs once his WhatsApp window has shut. Ben's brief names the handymen with lapsed days.
Proved by `apps/worker/src/week-nudge.test.ts`.

## Who may take a job (`src/vetting.ts`, `src/job-needs.ts`)

`vettedHandymen` lists who Ben has cleared to take work: approved, insured on the day and still
working with the business. `eligibleForJob` narrows that list to the handymen who cover every skill
and accreditation a job needs (`jobNeeds`: its tasks, or the trades of its newest quote's lines,
with both options of an either-or pair until the job is booked)
with the job inside the radius each works from his base. Customer picks in
`@handy-os/orchestration` matches jobs by it, and the price writer in `@handy-os/quoting` asks it
before Handy's price goes to a customer, leaving the draft unsent while it is empty. Proved by `packages/orchestration/src/picks-vetting.test.ts` and
`apps/api/src/picks-journeys.test.ts` (nobody vetted, nobody fits).

## The customer's dated messages (`src/notices.ts`, `src/reminders.ts`)

`confirmBooking` queues the customer's confirmation (`booking.confirm_notice`) as it books, so
every way of booking a visit tells her the handyman's first name, the first booked day and the
arrival window of the slot she chose. The window is the one the quote page sold her
(`arrivalWords`), even where his own hours make his half of the day start earlier. A payment or a
handyman's claim that books her day sends that one message and no separate notice of his name. A booking
imported at the cutover gets no confirmation, and a change of date sends no new one. A visit in an
evening that was told as a day or a part is told as 6pm to 9pm (reminders and running late too), even
when it was booked as a daytime Priority visit and later moved into the evening. A paid two-hour
window is daytime-only: a move into an evening, by a change of date or by picking a day after losing
one, ends it with the customer's agreement to its price, and from then the visit is told as 6pm to 9pm.

`booking.reminder_run` is due at 6pm UK the day before the day it names. It queues one
`booking.reminder` for each booking confirmed for that day, imported ones included, and queues the
following day's run; the worker queues the first when it starts. A booking not confirmed, moved off
the day, waiting to be moved, or on a job reported done or ended gets none, read again as it sends.
Each booked day of a longer job has its own reminder, and none goes on any day but the one before.
A later visit for extra work has its own too, by SMS: the booking templates would call it the
booking.

The ask about extra or changed work waiting for the customer goes through `sendJobAsk`: WhatsApp,
with `extra_work_ask_v1` once their window has shut, and SMS while that cannot go.

Proved by `apps/worker/src/booking-messages.test.ts`; the one message at a claim by
`apps/api/src/picks-journeys.test.ts`.
The channel rule and the templates are in the [deployment guide](../../docs/deploy.md#what-is-ready-and-what-is-not).

## Home visits

A visit to a landlord's home is its own record (`home_visits`), not a job: it has no price, quote or
customer payment. Finishing it earns the handyman a fixed sum
([the money guide](../money/README.md#the-rules)). What proves each rule below is `apps/api/src/home-visits.test.ts`, and for the clock
`apps/worker/src/home-visits.test.ts`.

- Every landlord's home has one visit waiting. The first is planned when the home is added; finishing
  one plans the next six months on. The landlord or Ben picks the first day. A later visit never yet
  booked is given the first open half day from its due date, once it is within three weeks.
- A visit takes two hours of a handyman's half day, counted by the one resolver, and goes to a vetted
  handyman whose radius covers the home, whoever visited it last first. A diary change that would shut
  its day is refused until the visit is handed back. A lapsed standing week offers no day.
- The tenant's written notice is a text. A visit starts only on its day, and only if each current
  tenant's notice left at least 24 hours before the half day begins. A moved or unbooked visit texts
  whoever was told that it is off.
- The checklist, what a finished one needs and the hour of fixes are the rules in
  `packages/domain/src/home-visit.ts`; `@handy-os/orchestration` holds the handyman's steps and the
  report. The report link lasts a year and only its hash is stored.
- A handyman may film a room, up to 60 seconds and 20 MiB, and the worker's media reader drafts the
  room (state, note, file items, upkeep 1 to 5); nothing is written until he confirms it in one tap,
  and the clip counts as the room's photo. The first visit adds a walk, filmed the same way, whose
  reading drafts where the stopcock, meters, fuse box and boiler are for the home's file; a still of
  the clip is the photo of each item filed from it. He sets, or accepts the suggested, upkeep score
  for the landlord, who alone sees it, in a home someone lives in and only once the business has
  switched `visits.upkeep_score_enabled` on; a tenant's erasure clears it. `apps/worker/src/home-visit-room.test.ts`
  proves it; `docs/compliance/dpia.md` entry 6 holds the privacy reasoning.
- A line that needs work becomes a job for the landlord, priced by the worker's quote agent from the
  handyman's note and photo and sent as any quote is. Where the queue gives the pricing up, the
  repair is still opened and Ben has a `visit_finding_unpriced` card to price it.
- A booked visit shows on the handyman's Today tab, where its pay counts in the day's total against
  the aim, and on both calendars, and is counted in Ben's brief.
  Once finished it stays on the calendars and the Team week, and takes no room from the resolver.
  [Running late](../orchestration/README.md#extra-work-and-a-handyman-running-late) covers it.

## Ben's call to a new lead (`src/call-task.ts`)

Intake eligibility belongs to the [worker guide](../../apps/worker/README.md#the-call-first-flow-wp2).
An eligible new lead raises one call task per conversation, a held exception with reason `call_task`. Its
context holds when the call is due, whether the lead came in out of hours, the opening message's
id, the media count and the web form's field names. Ids and counts only: the conversation holds the
words.

It is due `call.callback_target_minutes` working minutes (15 by default) after the lead came in,
using `OFFICE_HOURS` in `src/working-hours.ts`, the system's single source of business hours
(Monday to Friday 08:00 to 18:00 UK time; PRD.md requirement 5). A per-business hours setting is
separate work. Out of hours, or on an
England bank holiday, it is due that long into the next working morning, while the desk scopes in
chat. Customer-facing offers follow the [product call policy](../../docs/desk-rulebook.md#notification-and-message-tone). A task due now ranks at 85, one for the
morning at 50. `outOfCallHours` and `callHoursReopen` use the same office clock and England bank
holidays for inbound routing and the spoken reopening promise.

Proved by `src/call-task.test.ts` (in hours, near the close, out of hours, a weekend, Christmas,
the business's own target, and accumulation across Christmas closing time) and the V1 journey `call-first-lead-reaches-chat-scoping`.

A lead's recorded first turn and opening-burst turns remain deduplicated after its callback task
is resolved. Replays return the original deadline; a distinct new lead may raise another task.
Proved by `src/call-task.test.ts` and `apps/worker/src/call-case-routing.test.ts`.

Coalesced leads retain all their opening turns on the callback task after resolution, proved by
`src/call-task.test.ts`.

Existing callback tasks without callback metadata acquire it through `raiseCallTask`. Raising an open
call task also clears open `call_back_now` cards for that conversation, so later voicemail routing
to a new enquiry does not leave both kinds of callback card open. Proved by
`src/call-task.test.ts` and `apps/worker/src/call-case-routing.test.ts`.

A booked callback (`callback_booked`) is open until the call happens or is missed. A connected call
with the office closes it (the call bridge, through `clearCallCardsOnConnect` in `@handy-os/desk`);
a missed one is closed (`remindCallback`, and `benMissed` in `apps/worker`, which raises "Call back
now." only when the customer could not be told). Closing it frees its time in the diary. A customer
who does not answer Ben's call for it leaves it open, and `scheduleCallbackFollowUp` queues its one
follow-up (`call.follow_up`), due a minute after that call was placed (desk rulebook C17); the follow-up
rings Ben for it once more, and one the customer misses is not followed up. The desk
books no new callbacks; these rules serve the ones booked before it stopped. Proved by `apps/worker/src/call-first.test.ts` and
`packages/desk/src/call-cards.test.ts`.

## On call

`on-call.ts` holds the rota for out-of-hours emergencies (HAO-765, piece 2). A handyman, or Ben for him,
marks a night (`setOnCallNight`, `clearOnCallNight`; `on_call_nights`, one row a handyman a night, kept
when taken back). A night is the evening of its date to 08:00 the next morning, UK time, bank
holidays included (`nightOf` says which night an instant is in; the daytime between nights is none).
`onCallForNight` and `onCallAt` answer who is on call, in the order they marked it, leaving out a
handyman who no longer works with the business. Pay is by call-out only: a mark opens no day in the
diary and shuts none, so it never meets the clash rules. Nothing here alerts anyone; the night
make-safe workflow reads it through `onCallCoverAt`: out of hours (`isOutOfHours`: the night, a weekend
day, an England bank holiday) it answers with that night's marks, and on a weekend or bank-holiday daytime
with the marks of the night that begins that day. Ben's 8am brief names who is on call tonight.

## Booking events

`booking.confirmed`, `booking.moved`, `booking.handyman_changed` and `booking.released` are appended only by
`appendBookingEvent` (`src/booking-events.ts`); the lint refuses them elsewhere. While `routing.lone_visit_charge` is
on, it queues the job's `lone_pay.recheck` (orchestration's `recheckLonePay`) in the same transaction, keyed by the
event's own idempotency key. Proved by `src/booking-events.test.ts`.
