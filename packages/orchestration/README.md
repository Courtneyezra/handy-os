# @handy-os/orchestration

Matching and the offer chain, job progress, and the routing that orders a handyman's days.

## Suggested days (WP5)

`suggestSlots(scope, { handymanPartyId, place, tier, windowDays, jobMinutes }, now, { vroom })`
(`src/suggest-slots.ts`) is the quote agent's `suggest_slots`: the days of a date tier's window
that suit the handyman's route, each with a plain-English route reason and no price.

- **Only days the one resolver offers.** Capacity is read through `capacityOverDays`; a day it does
  not offer, or one without room for the job beside his work already on it, is never suggested.
  The day planner checks insertion against booked halves and packed work; short jobs are checked within AM then PM, while only longer jobs receive a full-day slot.
  Proved in `src/suggest-slots.test.ts`.
- **The routing sidecar orders them.** With `HANDY_VROOM_URL` set (`configuredVroom`), one VROOM
  problem covers the window: two routes a day, his day as it stands and his day with this job, and
  the difference is the drive the job adds. The problem carries a duration matrix from the travel
  provider (`driveMinutes`: the self-hosted OSRM table, else the estimate), so the sidecar is never
  sent a location. Job time windows preserve booked halves and the selected candidate half, and exclude booked halves from unbooked work in both routes. Proved against a invented vroom-express-shaped answer
  (`src/fixtures/vroom-solution.json`) in `src/suggest-slots.test.ts`.
- **Without the sidecar nothing stops.** No `HANDY_VROOM_URL`, or a failure, and the same difference
  is measured along the baseline and feasible insertion orders already produced by the day planner (`source: 'estimate'`).
  Proved in `src/suggest-slots.test.ts`.
- **Pick a Day is in date order; Flex and Relax put the least added drive first**, then the day with
  most of his work on it, then the sooner. The windows are config in `packages/quoting`; the caller
  passes the window. Proved in `src/suggest-slots.test.ts`.
- **Only a sidecar of ours is asked**: loopback, a private network, Railway's `*.railway.internal`,
  or a host named in `HANDY_VROOM_ALLOWED_HOSTS`. Proved in `src/vroom.test.ts`.

The journey `draft-quote-flex-dates-reach-handyman` (`packages/evals/v1`) plays the days reaching
the handyman on a draft quote, with the invented vroom-express-shaped answer. The sidecar's build and Railway
config are in `deploy/vroom` and `deploy/railway/vroom.json`.

Capturing a real VROOM response from invented inputs remains a follow-up.
