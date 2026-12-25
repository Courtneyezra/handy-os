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

| Event                 | Drawn                                                      | What `as_built` does                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Today or Priority ask | a share of jobs, at a quarter hour between 07:00 and 16:30 | The page sells today's reachable part, or Priority's soonest day, or nothing: a customer not sold leaves (turned away)                                               |
| Merchant stop         | a share of jobs, a counter delay in a range                | Not seen by the diary: the stop (delay plus a 15 minute detour) only makes him late                                                                                  |
| Overrun               | each job's real time against its estimate                  | Not seen. A handyman who is 15 minutes or more behind taps running late on the share who do; his tap carries the smallest offered minutes that covers the real delay |
| Early finish          | a visit that ends 45 minutes or more before the diary says | Nothing detects it; on the share of days he asks, he offers a free time on the Feed. The waiting customer's yes, no or silence is drawn per customer                 |
| Lapsed reschedule     | a customer who moves holds a new day and never confirms    | The hold runs out and the booking she had must stand                                                                                                                 |
| Ben cancels           | a share of booked jobs, before the work starts             | Through the desk's cancel route: day freed, paid money refunded                                                                                                      |

Listed-job cases worked out by hand are in `day-changes.test.ts`.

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

## Baseline

`baselines/as_built/` holds 20 seeds of the quiet and the busy month under `as_built`. Rerun with
`pnpm bench:allocation tools/allocation-bench/scenarios/busy-month.json --seeds 20 --scorecard tools/allocation-bench/baselines/as_built/busy-month.json`.
A later variant's result is read against these files' `mean` and `total`.
