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
| A new build's walls are assumed plasterboard (`new_build`, version 11): the wall is not required, and the quote says so           | `packages/agents/src/tools/lead/new-build.test.ts`                                                 |

Listed jobs are separated by semicolons in `job_type`. A painting, garden-building or assembly
action at the start takes precedence over object matches, in that order, so putting up a shed asks
for its size and whether the base is level and big enough rather than furniture details; otherwise
the first matching taxonomy category supplies the job's fields. Assembly includes `assemble`, `put together`, `flat pack` and `flat-pack`: assembling
a TV stand or shelves needs furniture details rather than mounting fields. `build fence` and
`build decking` keep their construction fields; TV mounting and putting up shelves keep mounting
fields. Floorboard, skirting, architrave and panelling work is carpentry and joinery, not odd jobs;
boxing in pipework stays a job no category matches. These cases are proved by
`packages/evals/src/gate-taxonomy.test.ts`.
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

A wall field whose values are `solid wall` and `plasterboard` records brick or block as
`solid wall` (`value_aliases`, `listedValue`). On a new build (`newBuild` on the brief, read from the latest
statement by `newBuildSaid`) a wall field with a `new_build` rule is never required while
unrecorded, and `assumedFields` returns it with its plasterboard assumption. `trade_details` names
what only a trade can judge, such as a board's thickness or what lies under a floor, and the words
the quote assumes in its place (`tradeDetailsAsked`).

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

## The check on a big or complex price (`src/review-hold.ts`)

`reviewReasons` says why a person checks Handy's price before the customer gets it (ruling 159), and
returns nothing for a price that sells at once. It reads only the job, and whether the customer rents
the place. No price is checked for its size: ruling 159's £500 line was removed on the captain's word,
so every AI quote that is not complex goes straight to the customer. `over_money_line` is kept in the
vocabulary only so a price held under it before then still reads.

| A price is checked when                                                      | Reason            |
| ---------------------------------------------------------------------------- | ----------------- |
| It has 5 lines or more                                                       | `many_lines`      |
| The time on site is longer than one working day                              | `two_days`        |
| Somebody must see the job on site first                                      | `survey_needed`   |
| The customer asked for 5 separate jobs or more                               | `many_jobs`       |
| Flooring or tiling has no area in the lines or in anything the customer said | `unmeasured_area` |
| The customer is a tenant and the job is at the home they rent                | `tenant_home`     |

A tenant's repair normally becomes their landlord's job before it is priced
([the quoting package](../quoting/README.md#a-tenants-repair)), so `tenant_home` holds only one that did
not. A size written in words, as a video's reading writes what was said ("about two square metres"),
counts as one in figures does. One named tile or floorboard is a repair, not area work. A measurement in millimetres alone sizes a
tile, not a floor, so it does not count. What happens to a checked price is
[the quoting package's](../quoting/README.md#a-price-checked-before-it-goes). Proved by
`src/review-hold.test.ts`.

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
