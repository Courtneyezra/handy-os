# Allocation bench

Plays an invented month through the app's own routes (the quote page, the payment webhook, the Feed,
the diary routes, the worker's queue) on a throwaway database and scores what ended in the diary. No
model is called, no live diary is read and no price is changed. `pnpm bench:allocation [scenario.json]
[--seeds N] [--variant name:key=value] [--scorecard out.json]`.

## Scenarios

- `invented-month`: the month the bench started with, no same-day asks and none of the events below.
- `quiet-month`: about 40% of the invented month's enquiries.
- `busy-month`: about 2.2 times the invented month's.

The quiet and busy months draw every event below. Each is drawn before play, from a generator of its
own per job and per handyman, so two variants meet the same customers with the same bad luck, and
switching an event on never moves another's draw.

## Events, and how today's rules (`as_built`) meet them

| Event                          | Drawn                                                      | What `as_built` does                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Today or Priority ask          | a share of jobs, at a quarter hour between 07:00 and 16:30 | The page sells today's reachable part, or Priority's soonest day, or nothing: a customer not sold leaves (turned away)                                                                                                                                                                                                                                                                  |
| Merchant stop                  | a share of jobs, a counter delay in a range                | Not seen by the diary: the stop (delay plus a 15 minute detour) only makes him late                                                                                                                                                                                                                                                                                                     |
| Overrun                        | each job's real time against its estimate                  | Not seen. A handyman who is 15 minutes or more behind taps running late on the share who do; his tap carries the smallest offered minutes that covers the real delay                                                                                                                                                                                                                    |
| Early finish                   | a visit that ends 45 minutes or more before the diary says | Nothing detects it; on the share of days he asks, he offers a free time on the Feed. The waiting customer's yes, no or silence is drawn per customer                                                                                                                                                                                                                                    |
| Lapsed reschedule              | a customer who moves holds a new day and never confirms    | The hold runs out and the booking she had must stand                                                                                                                                                                                                                                                                                                                                    |
| HandyCam extra work            | a share of visits, minutes and yes or no                   | The drawn reading goes to the real price writer; the customer answers the offered work. The current route can grow a visit where the half has room, including a half with another booking; otherwise the same handyman gets a later visit within 28 days. This differs from the plan's stated empty-half baseline. The future engine's approved within-window rule is not the baseline. |
| Ill today                      | a share of each handyman's working days                    | The handyman shuts the day that morning; the diary's cover and customer move routes run as they do for a day shut ahead.                                                                                                                                                                                                                                                                |
| Customer confirms a reschedule | a share of bookings, separate from lapsed holds            | The customer holds and confirms another place through the quote page.                                                                                                                                                                                                                                                                                                                   |
| Ben moves                      | a share of bookings                                        | Ben asks for a day move through the desk, or puts the job back on the Feed for another handyman. The customer confirms a new day.                                                                                                                                                                                                                                                       |
| Ben cancels                    | a share of booked jobs, before the work starts             | Through the desk's cancel route: day freed, paid money refunded                                                                                                                                                                                                                                                                                                                         |

Listed-job cases worked out by hand are in `day-changes.test.ts` and `new-cases.test.ts`.

## Scores added for the booking engine

Same-day asked, sold and turned away; paid promises broken (a job whose day or part changed with no
yes from the customer, whose visit is reached after the part told closes, or that nobody holds);
arrival updates sent, and late arrivals nobody was told of; fee-free and paid moves; qualified cover
used (a handyman's illness covered by another on the same day); gaps offered and filled, and unsafe
gap fills (a filled time whose visit is reached late or ends after 18:00); lapsed reschedules, and
those after which the original stood; duplicate charges (a payment kind taken twice for a job);
silent moves (a booking changed by Handy's own rules with no message to the customer within 12 hours);
double holds (a customer holding two places at once, or a half day sold past its four hours); and
promise mismatches against the handyman's Day, Work and Feed.

Route-band pounds and flexible savings are the paid checkout's recorded price components, not the
handyman's net pay. A quiet day here means a handyman-day with one job in the final diary; the share
is distinct jobs with at least one such day divided by distinct placed jobs. It is a bench measure,
not the future date-price policy. A return visit belongs to the same job. Days to extra visit counts
calendar days from the find. Later retimings compare the kept starts; broken windows are later visits
that the walk reaches within their told part before the find and past it after. Sick-today messages
are date-picker or handyman-change messages within 12 hours of shutting the day. A separately drawn share of customers
wrote shortly before the illness; the bench records that inbound WhatsApp through the real intake,
so its message window is open. Other customers may still use the quote link they already have, even
when the gate cannot send the new picker link.

## Engine step gates

Every step switched off must equal `as_built`. Switched on it must improve the scores named below,
without worsening **any** of paid promises broken, late arrivals nobody was told of, silent moves,
duplicate charges, double holds, promise mismatches, or unsafe gap fills. These are counts, not
ratios, and include all cases, not only the cases the step changed. A miss remains switched off.

| Engine step      | Scores to improve                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core placement   | Same-day asks turned away, pounds per handyman day, days under aim, lone visits and drive minutes per job.                                                                       |
| Same-day re-plan | Late arrivals untold, qualified cover and sick-today covered, gaps filled, extra work done the same day; fewer return visits, days to extra visit and later told windows broken. |
| Forward re-plan  | Sick-day moves, days to an extra visit, return visits, lapsed reschedules that do not retain the original, and drive minutes per job; more qualified cover.                      |
| Road times       | Late arrivals untold and paid promises broken; drive minutes per job, without turning away more same-day asks.                                                                   |
| Date prices      | Route-band pounds, flexible savings and share of jobs on quiet days, alongside pounds per handyman day and same-day asks turned away.                                            |
| Diary views      | Promise mismatches across Day, Work and Feed.                                                                                                                                    |
| Shadow           | Decision coverage and four weeks of observation are assessed outside this bench; its off result must equal the baseline.                                                         |

## Date prices

`--variant date_prices:quoting.date_prices='{"mode":"busy_quiet","killed":false}'` is built in as the
`date_prices` variant. The engine reports how full each Pick a Day date is, the price card moves the
date within its bounds, and a customer who looks for the cheapest day reads the day's route band and
its busy or quiet price together. Under `as_built` nothing is read or written, so the scorecard equals
the baseline. Pounds per handyman day are the handyman's agreed pay, which a date price never changes:
it can rise only if cheaper quiet dates move jobs onto fuller handyman days.

## Baseline

`baselines/as_built/` holds 20 seeds of the quiet and the busy month under `as_built`. Rerun with
`pnpm bench:allocation tools/allocation-bench/scenarios/busy-month.json --seeds 20 --scorecard tools/allocation-bench/baselines/as_built/busy-month.json` (and the same for quiet).
A later variant's result is read against these files' `mean` and `total`.

A redrafted short job can hit the existing route-band contribution-floor failure in its queued
flexible-day refresh; HAO-1282 owns the fix. The bench records the failure in `flexRefreshFailures` and prints
the problem rather than hiding it or changing the price. Other unexpected playback problems stop
the run without writing a scorecard. Treat an increase in this failure as a regression.
