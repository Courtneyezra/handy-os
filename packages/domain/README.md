# @handy-os/domain

Pure business rules with no IO: imports no workspace package and no node builtin. The pricing
arithmetic, the envelope, pay, the price lock, the job's state machine and the completion gate are
described where they are used; this file records the rules WP4 added and what proves each.

## The scoping gate (`src/gate.ts`)

The gate reads a brief against the taxonomy (`GATE_TAXONOMY` in @handy-os/contracts, a versioned
file reviewed like code; a draft until Ben confirms it, PRD.md section 11).

| Rule (PRD.md requirement 12; WORK-PACKAGES.md WP4)                                                                                | Proved by                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Pass when every required field of the category is at or above its confidence threshold                                            | `src/gate.test.ts`; `fixtures/gate/*-complete.json` in the gate suite                              |
| Pass when Ben marks the case scoped, whatever the fields                                                                          | `src/gate.test.ts`; `fixtures/gate/gate-ben-marked-scoped.json`                                    |
| A fail names each missing field with the evidence that settles it (photo, measurement, answer)                                    | `src/gate.test.ts`                                                                                 |
| A photo field read from words alone needs the customer's explicit answer (0.9), whatever its threshold                            | `src/gate.test.ts`; `fixtures/gate/gate-door-type-from-words.json`, `gate-door-type-answered.json` |
| The question budget starts at five; once spent the next step is a call or a site visit                                            | `src/gate.test.ts`; `fixtures/gate/gate-budget-exhausted.json`, `gate-flatpack-budget-spent.json`  |
| A category the taxonomy does not know goes to Ben                                                                                 | `src/gate.test.ts`                                                                                 |
| On `odd_jobs` or any multi-job list, each job needs its own kind's `list_fields`; one more question per matched job               | `src/gate.test.ts`; `fixtures/gate/gate-odd-jobs-list-*.json`                                      |
| High-impact questions reopen only their fields, except fields answered `other` or `not_known`; low-impact questions do not reopen | `src/gate.test.ts`; `fixtures/gate/gate-tap-reopened-*.json`; `packages/desk/src/gate.test.ts`     |
| A reopened field needs evidence after the reopen, except an open answer below; the remaining case budget is kept                  | `src/gate.test.ts`                                                                                 |
| A reopen clears Ben's mark                                                                                                        | `src/gate.test.ts`                                                                                 |
| A detail the taxonomy assumes (`assume`, version 8) is never required, and a quoter's question about it reopens nothing           | `src/gate.test.ts`; `fixtures/gate/gate-curtain-poles-wall-unknown.json`                           |

Listed jobs are separated by semicolons in `job_type`. A painting or assembly action at the start
takes precedence over object matches; otherwise the first matching taxonomy category supplies the
job's fields. Assembly includes `assemble`, `put together`, `flat pack` and `flat-pack`: assembling
a TV stand or shelves needs furniture details rather than mounting fields. `build fence` and
`build decking` keep their construction fields; TV mounting and putting up shelves keep mounting
fields. These cases are proved by `packages/evals/src/gate-taxonomy.test.ts`.
Unmatched jobs need their own `job_details`. Stored field keys distinguish the normalized
job text and its occurrence, so identical jobs cannot share evidence. Removing an occurrence drops
facts whose ownership is uncertain; moving from one job to a list drops unscoped category facts.
Single-job behavior outside `odd_jobs` is unchanged. For assumed details, an explicit per-job
question field controls ownership; otherwise singular/plural word stems must identify exactly one
job before the question can be treated as about its assumed field. Text matching applies only when
the question names no field or uses `assumption` or `assumptions`; a specific other field remains
about that field. These rules are exercised in `src/gate.test.ts`.

When the caller sets `photoAskSpent`, unmet photo fields on the initial gate pass are returned in
`fromDescription` instead of blocking the quote. So is a photo field the caller marks `answered`:
the customer gave it in words when asked, however unsure ("think its chipboard"), so it is never
asked again (`fixtures/gate/gate-door-type-hedged-answer.json`). This is an exception to the confidence rules
above, not a new supported fact on the brief. A reopen still requires fresh evidence and does not
use this fallback. Proved by `src/gate.test.ts`; the [lead-agent media policy](../agents/README.md#the-quote-agent-wp5)
owns when the ask is spent and how the quote carries the assumptions.

The journey that proves the reopen end to end, `packages/evals/v1/gate-reopens-on-quoter-questions.json`,
is played in `apps/worker/src/v1-journeys.test.ts`: the lead agent's turn reopens the gate on the
quote agent's draft and asks the customer only the reopened field.

Listed fields, including generated per-job fields in a multi-job brief, accept `other` and
`not_known` as well as their named values. These answers can use the customer's earlier evidence
even after a reopen. Quoter questions about those answers resolve against the accepted field keys.
When a question names a plain field held only under generated per-job keys, it is treated as open
only when every stored per-job key with that base name is open-valued. These questions
become assumptions for the handyman to confirm on arrival, rather than reopening
scoping or withholding the draft notification. Proved by `src/gate.test.ts` and
`apps/worker/src/quote-agent-journeys.test.ts`.

Reopened fields retain canonical taxonomy keys. Other field names become slugs of at most 40
characters, with a question-id suffix when a different question would collide with an existing
key, including an unmet earlier reopen. Reserved brief keys `detail`, `service_address` and
`customer_timeframe` use a question-id key instead, so later notes remain writable.
Distinct questions therefore remain independently required;
`src/gate.test.ts` covers colliding bedroom and bathroom door questions.

## Gate precision (`src/gate-precision.ts`)

The share of gate passes whose quote was sent with at most minor edits, per category (PRD.md
section 10). Every pass counts in the denominator, including reopened passes and pending passes
with no approved quote; precision is null when there are no passes. The handyman's approved
version is the sent outcome, compared with the engine's draft using stable line identities.
Adding or removing a line is a major edit, including replacing a line in the same category.
Otherwise an edit is minor when the absolute total change, as a fraction of the draft total
(with a minimum denominator of one penny), does not exceed the taxonomy's
`minor_edit_max_total_change`; an unchanged total is no edit.

`readGatePrecision` in @handy-os/desk selects passes at or after `from` and before `to`, when
provided, retaining later gate transitions and quote events to attribute their outcomes.
Proved by `src/gate-precision.test.ts` and
[the desk gate tests](../desk/src/gate.test.ts).

## The town (`src/town-layout.ts`, `src/town-picture.ts`)

Handy Street: the business drawn as a town, for Ben's desk. Two pure modules. The layout engine
places a town from a config (rows of district codes) and the jobs that have earned a house. The
picture reducer folds the desk's town read (`GET /v1/desk/town`) and says, for each job, the stage
the picture shows, whether it needs a person or is at risk, and its rank. Phase 1 draws one
district; the engine is the one the whole town will use, and the tests run it at fourteen.

| Rule                                                                                                                                                                    | Proved by                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| No two houses stand on one plot, and none on a handymen's home                                                                                                          | `src/town.test.ts`: "the layout rules on a replayed day", at 10, 200 and 1,000 jobs, one and fourteen districts |
| A house never moves: a job keeps its plot until it leaves the board                                                                                                     | the same replays (`moved` is 0)                                                                                 |
| Nothing that needs a person or is at risk is left off while a calmer house has a plot: it takes the plot of the least pressing house, and the rest wait on the signpost | the same replays; the one-district replays at 200 and 1,000 jobs fill the cell and evict                        |
| The same day replays the same way: a newcomer takes the free plot its id hashes to, or the next free                                                                    | `src/town.test.ts`: "plays the same day the same way every time"                                                |
| Who gets a house: an open exception, at risk, on site, on the way, an enquiry in flight today, something else live today, finished or paid today; nothing else          | `src/town.test.ts`: "who gets a house"                                                                          |
| At risk is a limit the business already keeps, carried by the read as a moment: an offer's expiry, a visit's booked start, a balance's due date, the speed-to-lead flag | `src/town.test.ts`: "at risk, each from a limit the business already keeps"                                     |
| A whole answer replaces the town; an answer from a cursor changes only the jobs it names, and keeps each event once                                                     | `src/town.test.ts`: "folding the read"; `apps/api/src/town.test.ts` folds the API's own answers                 |
| A van is at its handyman's home until he taps on my way, drives until he taps arrived, and is never drawn arriving before he says so                                    | `src/town.test.ts`: "where the vans are"                                                                        |
| A home is a district, never an address; a street's name is shown without its number, and a house's own name is never shown in its place                                 | `src/town.test.ts`: "where the vans are", "the street name"                                                     |

An open exception outranks an at-risk job, including when all sixteen plots are occupied: it can
displace an at-risk incumbent, while an incumbent with an open exception keeps its plot. An
unstarted visit remains late after its booked start, including across midnight and while its
handyman is on another job. The priority and lateness regressions are in `src/town.test.ts`.

A job booked for another day leaves thirty minutes after booking. Finished jobs qualify on today's
completion or payment evidence; paid jobs leave twenty-five minutes after the later of completion
and payment. An unrelated event never qualifies an old finished job or restarts paid retention.
These rules use standing evidence even when the event timeline is clipped, while enquiries still
use general touch evidence. Proved by the retention cases in `src/town.test.ts` and
`apps/api/src/town.test.ts`.

`src/town-day.fixture.ts` is the made-up day the replays play: seeded, invented streets, nobody named.
