# Allocation bench

Plays an invented month through the app's own routes (the quote page, the payment webhook, the Feed,
the diary routes, the worker's queue) on a throwaway database and scores what ended in the diary. No
model is called, no live diary is read and no price is changed. `pnpm bench:allocation [scenario.json]
[--seeds N] [--variant name:key=value] [--scorecard out.json] [--roads url] [--only a,b]`.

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

Listed-job cases worked out by hand are in `day-changes.test.ts`, `new-cases.test.ts` and `money-cases.test.ts`.
A listed job may also file a reimbursable receipt on its first quote line once booked (`receipt`), or leave
an unpaid checkout on the last other day offered before paying for its own (`abandonsEarlier`).

## Money readout

Each placed job's money is read after play and the worker's queue have drained (`readout.ts`): what the
customer settled (the paid checkout's lines, and the route band its own `quote.date_route_chosen` event
recorded) and the job's live agreed pay, read only through money's `liveAgreedPayOf`. The bench never
queries an agreed pay row, so a released lead's row is never counted. Each readout is kept in the outcome
by job index.

Visit pay is the live agreed total (labour, route band and welcome gift), and premium is the live route
band, each pro-rated by minutes and days as the visit before. Extra visits take the same share of the total.
Before this, visit pay came from the quote's guide pay and premium from the version's latest band, so a
redrafted quote or a checkout that charged another band was scored from a figure the handyman never agreed to.
The baselines were re-recorded on the new reading (see Baseline), and the parity guard (`parity.test.ts`, against its
golden played on main) passes with the charge off.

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

## Road times

`--roads http://127.0.0.1:5000` names our own road table (`deploy/osrm`). Every variant's days are
then driven on the table's road times between the places' own coordinates, whatever the variant
booked with, so a variant booked on the straight-line estimate meets the roads it did not see. Each
day is believed as the app itself plans it: the handyman's Day as it last returned that day, each
visit at the Day's own start for its own minutes after its own drive, and the drive from home as the
app's own drive reader gives it under the variant's strategy (the estimate, or the table for a
variant that books with it). A day the app never showed, showed only in part, or showed with other
stops is walked in booking order and counted in each seed's `daysOffPlan`, never as planned.
Without `--roads`, the belief and the drive are both the straight-line estimate in booking order, as
before.

With `--roads`, two more variants play: `as_built_roads`, today's rules with the table named, which
must send the table no request (the bench stops if it does), and
`road_times`, Full days booking with the table, read against `full_days` for the road times' own
effect. Every other variant plays with no table named, whatever the shell's `HANDY_OSRM_URL` says.
The quote's days go to the routing sidecar when `HANDY_VROOM_URL` names one, as in production. Each
seed prints `vroomReads`, the quote reads with days the sidecar placed, and `unverifiedRoadTrace`, a
diagnostic: how many of those reads look fed by the table request made for each sidecar call
(`road-quote.ts`), and the first with each call's drives and answer. It is unverified, since it does
not follow the candidate a quote returned from its own measured drives to the accepted answer: it
claims nothing about the quotes' prices, and nothing stops on it. `--only a,b` plays only the
variants named.

The Road table workflow (`.github/workflows/road-table.yml`) plays both months this way, seeds 1 to
10 of each variant in two jobs of their own, split the same way for every variant, and
`road-summary.ts` puts the logs together into one table of the road-times gate (`road-gate.ts`),
printed whatever the gate found. It fails unless every month was played on seeds 1 to 10 by every
variant once, each scored on the table, and `as_built_roads` never asked the table. A failed gate is
printed first, and each month short of a seed says which seeds each variant holds, missed or had
rejected before its scores, which are of the accepted seeds only; its scorecards file stays empty.

`as_built_roads` need not score exactly as `as_built`. A quote read drops the routing sidecar's
answer when it misses the app's routing deadline and ranks its days on the estimate, so two
processes playing the same seeds in the same order can meet different months. On the first
real-image run, with 10 seeds, the two differed on 13 of 20 seeds while asking the table nothing.
The table prints the difference they showed beside each score, to be read: it is not a bound on
noise, it passes or fails nothing, and the table names no better variant. Until the months replay
the same way, no `road_times` against `full_days` difference in it is a result.

## Baseline

`baselines/as_built/` holds the `as_built` variant of the quiet and the busy month, at three seeds each. Rerun with
`pnpm bench:allocation tools/allocation-bench/scenarios/busy-month.json --seeds 3 --scorecard tools/allocation-bench/baselines/as_built/busy-month.json` (and the same for quiet). The quiet file also holds the other variants; the busy file holds `as_built` only.
A later variant's result is read against these files' `mean` and `total`.

Both files were re-recorded when visit pay and premium moved to the money readout (see above). They went from 20 seeds to 3,
because 20 seeds take hours in the shared heavy-run queue. Means, the old 20-seed baseline against the new 3-seed one:
busy month pay per handyman day 130.70 to 125.77, premium 99.20 to 150.03, lowest weekly pay 233.19 to 288.97;
quiet month pay per handyman day 89.13 to 85.47, premium 51.27 to 38.90. An earlier version of this note said the busy
month's pay and premium did not change; that was wrong. The cause of the premium change is not isolated yet: three seeds
do not separate the reading change from sampling. A 20-seed rerun is owed before a variant is judged against these files.

A redrafted short job can hit the existing route-band contribution-floor failure in its queued
flexible-day refresh; HAO-1282 owns the fix. The bench records the failure in `flexRefreshFailures` and prints
the problem rather than hiding it or changing the price. Other unexpected playback problems stop
the run without writing a scorecard. Treat an increase in this failure as a regression.
