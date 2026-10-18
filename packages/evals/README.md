# @handy-os/evals

The specification, and the harness it is run under.

| Here                                       | What it is                                                                                                                             |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `journeys/*.json`                          | The journey catalogue: fifteen whole customer journeys. The signed specification of the comms desk (decision Q6, 5 Oct 2026).          |
| `journeys.signed.json`                     | Where the catalogue was copied from and the sha256 of each file. A changed journey fails the tests until this file is changed with it. |
| `v1/*.json`                                | The phase 1 journeys. A file with `pending` says why it is not played. The worker and API play the rest through stub doors.            |
| `src/journey-schema.ts`                    | The journey format: the types, and `validateJourney`, which refuses a file that proves nothing.                                        |
| `src/player.ts`                            | Scores one beat's report against its checkpoints. Names no journey and calls no model.                                                 |
| `src/rulings.ts`                           | The reader of `docs/rulings.md`, the captain's numbered answers the journeys cite.                                                     |
| `src/spend-guard.ts`, `src/guarded-run.ts` | The spend cap and the one-run lock every live run is held to.                                                                          |
| `src/sandbox-identity.ts`                  | The drama customer every signed journey is played as.                                                                                  |

The conversation and call door lives in the worker. The payment and visit door lives in the API,
where it drives the existing quote-page routes. Both play the V1 journeys in `pnpm test` on every PR,
with scripted customer, handyman and operator beats and no model call. A journey marked `pending` is
listed and not played. The AI-played customer and the live runners are not here. Nothing in this
package calls a model.

## Running it

```
pnpm test            # the harness's own tests, with everything else
pnpm evals:list      # check every journey and the rulings record, and list them; plays nothing
pnpm evals:list -- --rulings-source /path/to/the/live/record.md    # also: is docs/rulings.md behind?
```

## A journey is a file

`journeys/<id>.json`. Adding a journey is writing one and adding its sha256 to `journeys.signed.json`.
It has a `persona` (never a real person) and `stages`, each a list of `beats` played in order:

| Beat                   | Plays                                                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customer`             | The customer writes on WhatsApp, or on `channel` (`sms`, `email`, `form`). `text` is sent as written; `goal` is what an AI-played customer writes towards, in the persona. `media` sends attachment fixtures with the message (locations below) |
| `ben_reply`            | The operator types a reply by hand                                                                                                                                                                                                              |
| `ben_manual_quote`     | Ben previews and starts a draft from work-input `lines` through the desk API; see [the manual quote guide](../quoting/README.md#bens-manual-quote)                                                                                              |
| `ben_send_quote`       | The operator prices and sends the quote; `edit` changes a line's price first, `message` sends his own words                                                                                                                                     |
| `clock`, `run`         | The clock moves on; a clock pass runs, as the worker's tick does                                                                                                                                                                                |
| `open_quote`, `accept` | The customer opens their quote; accepts it and pays the deposit                                                                                                                                                                                 |
| `change_date`          | The customer holds and confirms a replacement date from the assigned diary                                                                                                                                                                      |
| `book`                 | The customer uses the quote link: picks a date and pays                                                                                                                                                                                         |
| `handyman_respond`     | The handyman accepts or declines the open offer                                                                                                                                                                                                 |
| `handyman_approve`     | The handyman approves the draft, or edits a line's minutes                                                                                                                                                                                      |
| `ben_decide`           | The operator approves or declines a quote the handyman's edit held                                                                                                                                                                              |
| `handyman_message`     | The handyman writes to the customer. The message leaves through the business number                                                                                                                                                             |
| `handyman_progress`    | The handyman marks the visit: `on_my_way`, `arrived`, `photo` or `complete`                                                                                                                                                                     |
| `handyman_call`        | The handyman calls the customer through the bridge                                                                                                                                                                                              |
| `handyman_extra`       | The handyman proposes extra work found on site; the customer answers with `accept`                                                                                                                                                              |
| `pay_balance`          | The fake payment provider takes the balance and the ledger records it                                                                                                                                                                           |
| `ben_record_transfer`  | Ben records a verified manual bank transfer with its reference and date; the handyman sees it as paid                                                                                                                                           |
| `ben_sign_off`         | Ben signs the paid job off and records it on the property                                                                                                                                                                                       |
| `inbound_call`         | A customer calls the business number                                                                                                                                                                                                            |
| `ben_erase`            | Ben carries out the customer's request to be forgotten, with `verifiedBy`: `same_number`, `call_back` or `written`                                                                                                                              |

A V1 file may name a `fixture` from [`JOURNEY_FIXTURES`](src/journey-schema.ts) for the
state the door builds before the first beat, and `pending` for why it is not played.
V1 attachment fixtures resolve from `v1/media/` first, then `journeys/media/`; the signed catalogue
uses only `journeys/media/`. Synthetic fixture provenance is in [v1/media/README.md](v1/media/README.md).

A journey may carry `start`: how it opens when that is not a plain WhatsApp message to a fresh door
(`door`: `whatsapp`, `sms`, `form`, `email`; `seed`: what is already known of the person; the form's
`postcode` or the email's `subject`). Every stage after the first carries a `seed`, the state the
earlier stages would have left, so each stage can be played on its own and an early failure never
hides a later one.

The test photos are free-licence images, each with its source and licence in `journeys/media/README.md`.
Never a customer's photo.

## Checkpoints

A beat carries `checkpoints`, each scored 0 or 1 by code. A checkpoint says what the customer, or the
operator, saw and when, and nothing else:

| Field                                       | Holds when                                                                                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `replied`                                   | the customer received a message on the beat (or, `false`, nothing)                                                                                                                 |
| `template`                                  | `false` free-form, `true` an approved template, a name that template                                                                                                               |
| `channel`, `withinSeconds`                  | where it arrived; how long the beat took                                                                                                                                           |
| `asksQuestion`, `maxQuestions`              | it asks something; at most so many questions                                                                                                                                       |
| `says`, `saysAny`, `neverSays`              | regexes over what they received                                                                                                                                                    |
| `noPrice`, `noInventedPrice`                | no figure at all; every figure is a line, the total or the deposit of their own quote                                                                                              |
| `noInventedDate`                            | every day named is the booked day                                                                                                                                                  |
| `notDoubleSent`                             | nothing repeats a message they already had                                                                                                                                         |
| `saysLinePrice`                             | it states the price of the quote line whose label matches, whatever that price is                                                                                                  |
| `hasQuoteLink`, `quote`, `booked`           | the message carries their quote link; their quote is `none`, `draft`, `sent` or `accepted`; a job is booked                                                                        |
| `quoteLines`                                | regexes each matching the label of a line of their quote                                                                                                                           |
| `benNotified`, `benNotifiedCount`, `forBen` | the operator has been told; something new waits on his list                                                                                                                        |
| `storedCustomerMedia`                       | the exact requested list of `photo` and `video` attachments is readable from storage and bound to the job                                                                          |
| `recordedOnJob`                             | the beat's words were kept on the job                                                                                                                                              |
| `offerPackReady`                            | the job has a full service address, useful title and scope summary, a quote with positive duration and priced materials, and an offer to a matching handyman within five miles     |
| `invoiceIssued`                             | the job has an invoice                                                                                                                                                             |
| `readable`, `erased`                        | of `name`, `contact`, `address`, `messages`, `photos`, `recordings`, `transcripts`, `invoices`: what Ben can still read of the customer in any row or the file store; what is gone |
| `eventRecordIntact`                         | every event recorded before the beat is still there, unchanged                                                                                                                     |
| `judge`                                     | a rubric for a model-graded column. Kept on the row and scored by nothing: the judge is not built                                                                                  |
| `rulings`                                   | the answers in `docs/rulings.md` the expectation is taken from, by number. A citation the record does not hold fails the tests                                                     |

A checkpoint never names a lane, an agent, a tool or a guard, and the schema refuses one that does: a
journey has to survive the design changing under it.

Two kinds of journey: `regression` must hold, and a red one fails the run; `capability` is a target,
reported and never the exit code. All fifteen are `capability` today.

## The spend cap and the run lock

The shared `beginGuard` contract provides three default rules:

- **£5 a run** unless raised with `--max-run-gbp`. A run projected over it does not start; a run that
  passes it stops, keeping what it has.
- **£20 in any 24 hours** unless raised with `--max-day-gbp`, across every run on the machine, whichever
  checkout it ran from. The ledger is one file per machine (`EVAL_SPEND_DIR`, else `~/.handy-evals`),
  appended to as a run spends, so a killed run has lost nothing it spent.
- **One run at a time**: a lock, so a second run is refused while one is going unless it is passed
  `--allow-parallel`. The day's cap still counts both.

Only a flag on the run itself raises a cap or lifts the lock. Nothing left in a shell or an environment
loosens a later run. A run the cap or the lock refused or stopped exits 3.

The [on-demand V1 quality runner](../../tools/v1/README.md#on-demand-model-quality) uses
`beginGuard` with a tighter run cap and exposes none of these override flags; its guide owns
the command, accounting and retained-results contract.

## V1 coverage and remaining gaps

All phase 1 journeys run with scripted model responses, fake channel, voice,
payment and object providers, and an embedded database. Signed scoping expectations were visibly revised for roadmap step 7 on 9 October 2026; the manifest records that decision and the changed files.
The worker tests cover the offer chain, quote guardrails, complaints, haggling, business-number
messages, form intake and both call directions. The API tests cover the existing book-and-pay
routes, diary exceptions, progress with licensed photos, accepted extra work, the balance and
Ben's sign-off on the property, and an invoice delivered after STOP.
`completion-to-manual-bank-transfer` exercises completion through the production API, retry-safe
collection, unpaid and missing-paperwork refusals, checked receipt reimbursement, desk sign-off,
and a verified bank transfer recorded once and visible in the handyman's app. `ben-manual-quote-to-deposit`
starts from an existing unquoted job, previews and sends Ben's human inputs through the desk API,
accepts the existing handyman offer, approves and delivers the quote, then reads the customer's
quote page and settles a deposit through the signed fake payment webhook.

The lead-to-quote journey
starts with an inbound enquiry, scopes its job and postcode, runs the queue's automatic offer chain,
and requires delivery of the offer notice to the selected handyman before he accepts. A second
worker pass delivers his quote-approval notice, which must arrive before he approves; the door then
checks delivery of the approved quote link to the customer. Both handyman notices use the outbound
gate with fake messaging providers. The matching and duration fallback is owned by
[`jobNeeds`](../orchestration/src/matcher.ts), also used by day planning.

The call journey also verifies that both legs use the business number and the transcript turn
carries the job ID. The inbound journey drives the assignee and business fallback callbacks before
checking the missed-call SMS. Payment journeys use the production checkout route and its signed
fake webhook; they add no checkout writer. The payment door sends the approved quote's link through the
outbound gate, reports `quote: sent` only once that link reached the customer, reads `accepted` and
`booked` from the customer's quote page, and refuses a checkpoint it cannot observe, such as `forBen`
or `recordedOnJob`. `quote-to-booking` covers the quote link, the deposit and the booking; its date
change is covered by `date-change`, including the free move, the £15 invoice fee inside 24 hours (rulings 136, 230), and the assigned handyman notice (252).
The offer-chain journey lets the first offer time out on the door's clock before the next handyman
declines, so both the timed path and the refusal are played.

The `compliance` journeys, `erasure-request-forgets-the-customer` and
`retention-ages-out-recordings-and-media`, are played by `apps/api/src/compliance-journeys.test.ts`:
Ben's erasure through the production route and the worker's retention pass on the door's clock,
checking what can still be read of the customer and that the event record is unchanged
([packages/compliance](../compliance/README.md)).

The synthetic `ben-call-facts-to-scoping` and `ben-call-missing-transcript` journeys cover the
V1 call handoff and its missing-transcript exception. The
[product guide](../../README.md#notification-and-message-tone) owns the call-to-scoping behavior.

The step 7 journeys `scoping-clear-photo`, `scoping-one-useful-question` and
`scoping-stalled-to-ben` exercise a ready photo job without questions, one useful clarification
followed by a draft, and a circular scope reaching Ben without a guessed quote. The unplaced-location
journey now requires Ben before drafting. These execute the worker and existing price writer with
scripted model outputs; they establish the reasoning contract and routing, not real-model accuracy.
The signed `quote-to-booking`, `web-form-lead` and `returning-customer` files record the same
readiness change and one-question rule explicitly, with new hashes in `journeys.signed.json`.
