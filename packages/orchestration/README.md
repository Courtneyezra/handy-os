# @handy-os/orchestration

Who does the work: matching a job to a handyman, the offer chain that puts it to one handyman at a
time, the offer pack he reads before saying yes, the suggested day, and the job's progress from
booked to done. It reads a diary only through `@handy-os/scheduling`'s resolver, sends only through
the one gate (the worker's notifier), and runs its clocks on the queue.

## The rules, and what proves each

| Rule                                                                                                                                                                                                                                                                                                                                   | Where                                                              | Proved by                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Eligible means every skill and accreditation the job needs, inside his radius from his base, and a diary that can start it in the next 30 days (PRD 15)                                                                                                                                                                                | `matcher.ts` `matchJob`                                            | `matcher.test.ts` ("skills", "area", "availability")                                                                                |
| The eligible are ordered by route fit (how close his best day comes to the day aim, and the driving the job adds), his rating (1 to 5, unrated reads as the middle) and fairness (days since he was last given a job); the weights are settings `matching.weight_route`, `matching.weight_rating`, `matching.weight_fairness` (PRD 15) | `day.ts` `routedDayMatch`, `@handy-os/domain` `rankForOffer`       | `domain/src/offer-rank.test.ts`; `day.test.ts` ("fairness", "rating", "fairness never overturns a day the job clearly fits better") |
| Fairness reads jobs he was given, never how he answered an offer: declining costs nothing                                                                                                                                                                                                                                              | `matcher.ts` `lastJobOf`                                           | `offers.test.ts` ("declining costs nothing")                                                                                        |
| One handyman at a time: the database refuses a second open offer on a job                                                                                                                                                                                                                                                              | `offers.ts`, `offers_open_key`                                     | `offers.test.ts` ("the database itself refuses a second open offer"); journey `sequential-offers-with-expiry`                       |
| An offer lasts 30 working minutes on the offer clock (08:00 to 20:00); out of hours the count waits; an unanswered offer moves on                                                                                                                                                                                                      | `offers.ts` `expireOffer`, `settings.ts`                           | `offers.test.ts` ("the clock", "no answer in thirty minutes"); journey `sequential-offers-with-expiry`                              |
| After three offers run out unanswered since the job was last with Ben, it goes to Ben even if another handyman fits; declines do not count; the number is `offers.max_expiries` (PRD 15)                                                                                                                                               | `offers.ts` `advance`                                              | `offers.test.ts` ("three offers that run out of time go to Ben"); journey `third-expiry-reaches-ben`                                |
| The offer pack: the brief, Ben's call summary with contact details taken out, the draft quote's time and materials, and up to three days with their route reason; only for the handyman the offer is open to, while it is open; no name, door, number or price (PRD 16)                                                                | `offer-pack.ts` `offerPack`, `day.ts` `offerDays`                  | `offer-pack.test.ts`; `apps/api/src/routes.test.ts` ("serves the offer pack")                                                       |
| Accept takes the job's lock and makes him the lead; a late or second accept is refused with its reason (`taken`, `expired`, `closed`)                                                                                                                                                                                                  | `offers.ts` `respondToOffer`, `offer-pack.ts` `offerRefusalReason` | `offer-pack.test.ts` ("accept takes the job"); `routes.test.ts` ("refuses an accept once the offer’s clock has run out")            |
| His day shows his offers and jobs in visit order with the drive between them, and a customer's hold or confirmed booking (PRD 19)                                                                                                                                                                                                      | `day.ts` `suggestedDay`                                            | `day.test.ts` ("his suggested day")                                                                                                 |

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
