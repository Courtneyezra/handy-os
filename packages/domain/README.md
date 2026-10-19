# @handy-os/domain

Pure business rules with no IO: imports no workspace package and no node builtin. The pricing
arithmetic, the envelope, pay, the price lock, the job's state machine and the completion gate are
described where they are used; this file records the rules WP4 added and what proves each.

## The scoping gate (`src/gate.ts`)

The gate reads a brief against the taxonomy (`GATE_TAXONOMY` in @handy-os/contracts, a versioned
file reviewed like code; a draft until Ben confirms it, PRD.md section 11).

| Rule (PRD.md requirement 12; WORK-PACKAGES.md WP4)                                                         | Proved by                                                                                         |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Pass when every required field of the category is at or above its confidence threshold                     | `src/gate.test.ts`; `fixtures/gate/*-complete.json` in the gate suite                             |
| Pass when Ben marks the case scoped, whatever the fields                                                   | `src/gate.test.ts`; `fixtures/gate/gate-ben-marked-scoped.json`                                   |
| A fail names each missing field with the evidence that settles it (photo, measurement, answer)             | `src/gate.test.ts`                                                                                |
| The question budget starts at five; once spent the next step is a call or a site visit                     | `src/gate.test.ts`; `fixtures/gate/gate-budget-exhausted.json`, `gate-flatpack-budget-spent.json` |
| A category the taxonomy does not know goes to Ben                                                          | `src/gate.test.ts`                                                                                |
| High-impact open questions reopen the gate with only their fields remaining; low-impact ones do not reopen | `src/gate.test.ts`; `fixtures/gate/gate-tap-reopened-*.json`; `packages/desk/src/gate.test.ts`    |
| A reopened field is met only by evidence recorded after the reopen; a reopen keeps the remaining case budget         | `src/gate.test.ts`                                                                                |
| A reopen clears Ben's mark                                                                                 | `src/gate.test.ts`                                                                                |

The journey that proves the reopen end to end, `packages/evals/v1/gate-reopens-on-quoter-questions.json`,
is pending until WP3's turn loop calls the gate and WP5's quote agent emits open questions.

## Gate precision (`src/gate-precision.ts`)

The share of gate passes whose quote was sent with at most minor edits, per category (PRD.md
section 10). An edit is minor when no line was added or removed and the total moved by no more than
the taxonomy's `minor_edit_max_total_change`. Proved by `src/gate-precision.test.ts`; read from the
record by `readGatePrecision` in @handy-os/desk (`packages/desk/src/gate.test.ts`).
