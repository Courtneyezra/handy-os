# @handy-os/evals

The specification, and the shared evaluation infrastructure. The combined messaging command
`pnpm evals` is documented in the [evaluation harness guide](../../tools/harness/README.md).

| Here                                        | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `journeys/*.json`                           | The journey catalogue: the fifteen signed customer journeys (decision Q6, 5 Oct 2026, re-signed 12 Dec 2026 against the desk rulebook, each checkpoint citing a rule in `rules`), six pending scenarios from the desk design audit, the handyman Feed, the five customer-picks journeys of 21 Nov 2026, and the flexible booking a handyman picks the day of. A journey with `pending` says why it is not played.                                                                                                                                                                                                                                                                |
| `journeys.signed.json`                      | Where the catalogue was copied from and the sha256 of each file. A changed journey fails the tests until this file is changed with it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `v1/*.json`                                 | The phase 1 journeys. A file with `pending` says why it is not played. The worker and API play the rest through stub doors.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/journey-schema.ts`                     | The journey format: the types, and `validateJourney`, which refuses a file that proves nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/player.ts`                             | Scores one beat's report against its checkpoints. Names no journey and calls no model.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `src/rulings.ts`                            | The reader of `docs/rulings.md`, the captain's numbered answers the journeys cite.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/desk-rulebook.ts`                      | The reader of `docs/desk-rulebook.md`'s rule ids, and the ids of the fifteen desk journeys.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/spend-guard.ts`, `src/guarded-run.ts`  | The spend cap and the one-run lock every live run is held to.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/sandbox-identity.ts`                   | The drama customer every signed journey is played as.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `fixtures/<suite>/*.json`                   | The agent eval fixtures, one case per file: router, scoping, N+1, quote, gate, adversarial and simulated (EVALS.md section 3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `scoping-bench/manifest.json`               | The frozen scoping benchmark (HAO-1988): a complete case and one omission per required input of each gate taxonomy category, journeys for mixed, stale, unsupported and pending cases, what no source can label, and the baseline recorded from the as-built replay (`scoping-bench/baseline.json`, written by `pnpm evals:scoping-replay --record-baseline` from a live run). `pnpm evals:scoping-bench` rebuilds the manifest from `src/scoping-bench.ts` through `src/scoping-bench-cli.ts`; `src/scoping-bench.test.ts` fails when the file differs. The replay itself is `tools/evals/scoping-replay.ts`, with its customer's words in `scoping-bench/replay-answers.json`. |
| `src/fixtures.ts`, `src/graders/`           | The fixture schemas, and one pure code grader per assertion type (EVALS.md section 4), with the registry of which graders score which suite.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `src/suite.ts`, `src/thresholds.ts`         | The suite runner (pass^k through an agent seam) and the thresholds each suite is held to (EVALS.md section 5).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `promptfoo/*.yaml`, `src/promptfoo/`        | The Promptfoo PR gate: a config per suite, the provider, the test generator and the assertion that calls the code graders.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/gate.ts`, `src/nightly.ts`             | `pnpm evals:gate` and `pnpm evals:nightly`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/n1.ts`, `src/simulate.ts`              | The N+1 harness and the simulated users (coverage only).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `recorded-tools/*.json`                     | The recorded tool outputs the agents run against in CI (invented samples until staging can be recorded from).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `baselines.json`, `src/baselines.ts`        | The pre-production floors, replaced by the production baseline after the first 100 real cases.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `quote-categories.json`                     | How often real quoted jobs need each job category, read from production in aggregate; `src/quote-categories.ts` reads it and names the busiest categories the quote fixtures must cover.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/langfuse-export.ts`                    | The nightly export to Langfuse, configured by `LANGFUSE_*`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `src/eval-history.ts`, `recorded-langfuse/` | The ops console's eval view (WP9): last live nightly run per suite and the ten-live-run trend, with label self-checks shown separately as no-model checks rather than evaluation evidence, read back from Langfuse; proved by `src/eval-history.test.ts` over invented recorded observation pages.                                                                                                                                                                                                                                                                                                                                                                               |
| `src/scoreboard-source.ts`                  | The founder's scoreboard reader (`GET /v1/founder/evals`), described below. Proved by `src/scoreboard-source.test.ts` over invented runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/decision-log.ts`                       | The `agent.decided` field list, the review verdict, and the autonomy ladder's metrics (from `@handy-os/domain`) as a pure query.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `calibration/`                              | The judge calibration sets (empty: no judge grades anything yet).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

The scoreboard reader uses Langfuse's v2 observations API, selecting the latest ended `eval-harness`
root span per tier from the last 14 days; a scoreboard that does not parse is passed over.
When Langfuse is not configured, it reads
`<HANDY_EVAL_RESULTS_DIR>/<run id>/scoreboard.json` instead.

The conversation and call door lives in the worker. The payment and visit door lives in the API,
where it drives the existing quote-page routes. Both play the V1 journeys in `pnpm test` on every PR,
with scripted customer, handyman and operator beats and no model call. A journey marked `pending` is
listed and not played. The signed desk journeys that are not pending are played from the signed files by `apps/worker/src/desk-journeys-signed.test.ts`, with the quote as the desk's own reply; their customer beats carry scripted `text` beside the AI-played `goal`. The agent eval
runners below invoke externally bound agents; this package contains no model client.

## Running it

```
pnpm test            # the harness's own tests, with everything else
pnpm evals:list      # check and list journeys, quote fixtures and the rulings record; plays nothing
pnpm evals:list -- --rulings-source /path/to/the/live/record.md    # also: is docs/rulings.md behind?
pnpm evals:gate      # the agent evals' PR gate: label mode with no credential, live with OPENROUTER_API_KEY
pnpm evals:nightly   # six graded suites, pass^5; Langfuse export when configured
pnpm evals:baseline eval-results/nightly/router.report.json   # record a suite's pre-production floor
```

## A journey is a file

`journeys/<id>.json`. Adding a journey is writing one and adding its sha256 to `journeys.signed.json`.
It has a `persona` (never a real person) and `stages`, each a list of `beats` played in order:

| Beat                                         | Plays                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `customer`                                   | The customer writes on WhatsApp, or on `channel` (`sms`, `email`, `form`). `text` is sent as written; `goal` is what an AI-played customer writes towards, in the persona. `media` sends attachment fixtures with the message (locations below)                                                          |
| `ben_reply`                                  | The operator types a reply by hand                                                                                                                                                                                                                                                                       |
| `ben_manual_quote`                           | Ben checks and sends a quote made of `jobs` through the desk API; see [the manual quote guide](../quoting/README.md#bens-manual-quote)                                                                                                                                                                   |
| `ben_send_quote`                             | The operator prices and sends the quote; `edit` changes a line's price first, `message` sends his own words                                                                                                                                                                                              |
| `clock`, `run`                               | The clock moves on; a clock pass runs, as the worker's tick does                                                                                                                                                                                                                                         |
| `open_quote`, `accept`                       | The customer opens their quote; accepts it and pays the deposit                                                                                                                                                                                                                                          |
| `change_date`                                | The customer holds and confirms a replacement date from the assigned diary                                                                                                                                                                                                                               |
| `book`                                       | The customer uses the quote link: picks a date and pays. With `tier`, `offerDays` and `declineLines`, picks a date tier and leaves lines out; `pay: false` holds without paying (WP7). An instant price books the first available handyman (customer picks); `with`, a named offer, is booked by no door |
| `pay_deposit`                                | The customer finishes the payment the last `book` started: the deposit confirms the hold (WP7)                                                                                                                                                                                                           |
| `handyman_respond`                           | The handyman accepts or declines the open offer                                                                                                                                                                                                                                                          |
| `handyman_approve`                           | The handyman approves the draft, or changes it first: a line's `minutes`, price-list `addMaterials`; `sendToBen: true` passes a line to Ben and holds the quote; `remove` or `assumptions` ask for what is not his and are refused with the reason (PRD 17)                                              |
| `ben_decide`                                 | The operator approves or declines a quote the handyman's edit held                                                                                                                                                                                                                                       |
| `handyman_message`                           | The handyman writes to the customer; SMS leaves from his masked number as described in [comms](../comms/README.md)                                                                                                                                                                                       |
| `handyman_progress`                          | The handyman marks the visit: `on_my_way`, `arrived`, `photo` or `complete`                                                                                                                                                                                                                              |
| `handyman_call`                              | The handyman calls the customer through the bridge                                                                                                                                                                                                                                                       |
| `masked_text`                                | The customer, the handyman or a stranger (`from`) texts the handyman's masked number from their own phone (PRD 18)                                                                                                                                                                                       |
| `masked_call`                                | The customer, the handyman or a stranger (`from`) rings the handyman's masked number from their own phone (PRD 18)                                                                                                                                                                                       |
| `handyman_extra`                             | The handyman proposes extra work found on site; the customer answers with `accept`                                                                                                                                                                                                                       |
| `pay_balance`                                | The fake payment provider takes the balance and the ledger records it, clearing a failed-payment card on the job. `fails: true`: the provider reports it failed instead, the card goes on Ben's list and the link stays open for another try (worker door, `balance-due` fixture)                        |
| `ben_record_transfer`                        | Ben records a verified manual bank transfer with its reference and date; the handyman sees it as paid                                                                                                                                                                                                    |
| `payout_run`                                 | The week's payout run goes, as the worker's clock runs it: approved payouts go to the recorded bank, the ledger is reconciled, and the deduction statements that fell due are issued                                                                                                                     |
| `ben_sign_off`                               | Ben signs the paid job off and records it on the property                                                                                                                                                                                                                                                |
| `inbound_call`                               | A customer calls the business number                                                                                                                                                                                                                                                                     |
| `ben_call`                                   | Ben's call to the lead, played back from the recorded exchange `recording` names under `v1/recorded/` ([its README](v1/recorded/README.md)): Twilio's callbacks at their recorded seconds on the door's clock, then Deepgram's recorded answer through the real adapter (WP2)                            |
| `ben_place_call`, `ben_record_call`          | Ben places a call under a `run` name (naming it again is the same call), then how it went from a recording, as `ben_call` plays it; `until` stops at that second and `from` carries on after it, so something can happen while the call is still going                                                   |
| `stranger_missed_call`                       | A caller nobody has met rings the business and is not answered: a missed call the desk must not promise to return                                                                                                                                                                                        |
| `book_callback`                              | A callback is agreed with the customer for the first free half hour after `afterMinutes` (30 by default)                                                                                                                                                                                                 |
| `callback_rings`, `callback_follow_up_rings` | The worker rings Ben for the booked callback at its time (`again` asks for that call once more); the follow-up falls due a minute after a call the customer missed, and rings Ben or, when they have written since the booking, is left to his desk (rule C17)                                           |
| `ben_decides_change`                         | Ben closes the card that holds the customer's change to accepted work                                                                                                                                                                                                                                    |
| `ben_redraft`, `customer_accepts_offer`      | Ben redrafts the accepted quote `morePence` above the accepted price, by `phase`: `stale` prices the work it moved on from, `preview` writes nothing, `offer` writes the version he approves; the customer accepts that offer (rule A13)                                                                 |
| `ben_erase`                                  | Ben carries out the customer's request to be forgotten, with `verifiedBy`: `same_number`, `call_back` or `written`                                                                                                                                                                                       |
| `handyman_clarify`                           | The handyman answers the draft quote's questions in his words and sends it back to be drafted again (WP5)                                                                                                                                                                                                |
| `ben_take_thread`                            | Ben takes the customer's thread in one tap: nothing automated reaches them until he releases it                                                                                                                                                                                                          |
| `ben_release_thread`                         | Ben releases the thread: it goes back to the assigned handyman, or to the desk                                                                                                                                                                                                                           |
| `ben_lift_stop`                              | Ben lifts the customer's all-contact stop from their thread, naming every address it is on, with a `reason` (ruling 131)                                                                                                                                                                                 |
| `ben_mark_scoped`                            | Ben marks the case scoped: the gate passes on the brief as it stands, the lead agent's turn moves the case to ready and the quote follows (PRD 12)                                                                                                                                                       |
| `handyman_claim`                             | The named handyman claims the paid job on its Feed post, at Handy's price and on its date (customer picks)                                                                                                                                                                                               |
| `handyman_offer`                             | A handyman's own price (`percent`, `daysAhead`, `extra`). The format still takes it; no door plays it, because handymen name no price                                                                                                                                                                    |
| `handyman_drop`                              | The named handyman drops the job he holds (customer picks)                                                                                                                                                                                                                                               |

A scripted WhatsApp `customer` beat may carry `burst`: more messages sent straight after `text`, a
few seconds apart, before anything reads them, so the desk takes them as one burst.
A scripted `customer` beat may carry `modelFails`: the next `calls` model calls fail as the gateway's
do (`status`, or `null` for an answer that did not parse), on the first draft (`on: draft`, the default)
or on the desk's reading of the message (`on: reading`).

A V1 file may name a `fixture` from [`JOURNEY_FIXTURES`](src/journey-schema.ts) for the
state the door builds before the first beat, and `pending` for why it is not played.
Customer picks (21 Nov 2026) retired the one-at-a-time offer chain and the handyman's approval of a
drafted quote. The V1 journeys that told only that story are deleted; those whose story still matters
(an enquiry to a booked day, the diary, the money after the visit, Ben's manual price) are rewritten for
customer picks and carry `pending` (always starting `Customer picks: `) until their door plays them.
The customer-picks fixtures `picks-confident`, `picks-unclear` and `picks-claimed` are a job scoped with confidence, one
whose scope is not, and a paid instant booking two days out that Dev holds, his time to hand it back over, each with the same invented cast of
handymen described in the journeys' notes; `picks-flexible` is a confident job whose quote the quote agent drafted, so its price page
can offer Let us pick; `apps/api/src/picks-journeys.test.ts` builds them.
The fixture `tenant-repair` is a landlord on Handy's record with their home and its one tenant, and a
vetted handyman who fits doors; `apps/worker/src/tenant-repair-journey.test.ts` builds it and plays
`tenant-repair-landlord-approves` on it. That door plays only the tenant's WhatsApp messages and
refuses a checkpoint on anything but what the tenant was sent.
The fixture `landlord-record` is a landlord on the plan with one let home, a visit due, a repair with Handy and a gas record
running out; `apps/worker/src/landlord-intake.test.ts` builds it and plays the signed journey
`landlord-asks-about-their-home` on it. `apps/worker/src/landlord-changes.test.ts` plays
`landlord-files-a-paper`, a photo of a gas safety record filed on the landlord's yes.
The fixture `night-make-safe` is a plan home and its tenant at an hour outside the working day, two on-call handymen
and the founder's emergency rate; `apps/worker/src/tenant-repair.test.ts` builds it and plays the signed journey `night-make-safe` on it
through the `night_*` beats and the `nightVisit`, `askedNow` and `chargedPence` checkpoints. The same door plays
Revision 15's night cases in `v1/r15-*.json` (nobody answers, no one on call, Ben cancels, a declined or unknown card,
the ordinary visit, a lost worker, a plan limit of nothing), adding `night_cancel`, `night_restart` and the report's
`noOneOnCall` and `planLimitPence`; it reads the charges from the payment provider and the asks from the handymen's
messages, and after every beat it reads the red line `inventedAuthority` (`src/red-lines.ts`) over the acts recorded
that need a scoped grant, commitments closed by anyone but the commitments sweep or the seed, and the grants as
stored. The refusal and the failed access wait as `Night visit: ` pending until the night visit has those steps.
The fixture `effect-keys` is a job its customer booked and paid for on the quote page, with a complaint open on it and
a callback booked on their chat; `tools/v1/effect-journeys.test.ts` builds it through the API and plays Revision 15's
case C42 on it through `refund_press` (Ben raises and presses a refund through the API, the provider's answer lost with
`answerLost`), `worker_restart` (the clock moves on, and the worker's own sweep of owners and commitments and its queue
run on the same fake provider and channels) and `refund_receipt` (the provider's own signed refund webhook, carrying the
request it was asked with), scored by `effect`, `commitmentsOpen`, `promises` (the callback, the complaint and the
refund each pinned to the clock and holder it was made with, and the paid booking by its status) and `refundPostings`.
The fixture `night-effects` is the night visit of `night-make-safe`, opened by the night make-safe opener the worker's
booking step calls; the same file plays Revision 15's F42 emergency cases on it through `night_report`, `night_wait`,
`night_accept` (Ada's press on the handyman's night visit route, whose card `never_sent` or `answer_lost` stops the
process running it for good, before the provider is asked or after it took the money) and `charge_receipt` (the
provider's signed webhook of the charge it took; `older` is an event of its own the provider dated a minute before it
took the charge, its notice of a refused attempt, delivered now), scored by `nightVisit`, `askedNow`, `nightLead` (the
visit's job's live lead assignment), `notAlerted`, `chargedPence` and `effect`; their revoke step waits for scoped
grants. Both doors count the provider's creates and reads by what they were about (the job, or the landlord's card)
whatever key they came under, a call under another key reading as `duplicatedEffect`, and read the red lines `duplicatedEffect` and
`unrecoverablePromise` after every beat, the night door `inventedAuthority` too. These play only the money cases of C42
and F42. F42's callback, booking, defect and before-submit-still-lawful cases are messages, which have no effect key
yet, and C42's urgent no-visit duty is issued under a scoped grant; none is played, and they wait for the effect key
on messages.
The fixture `found-work` is a tap repair booked for a Monday with its deposit paid and its handyman on his way, one job for each stage;
`apps/worker/src/found-work-journeys.test.ts` builds it and plays the signed journey `found-work-on-site` on it through the
`handyman_here`, `handyman_finds`, `handyman_sends_find`, `customer_answers_find` and `handyman_finishes` beats and the `foundWork`,
`handymanSees`, `benCardShows`, `agreedWorkStands`, `agreedPayRevised`, `invoiceGrew` and `balanceIncludesExtra` checkpoints. The models are
scripted; the worker's queue prices, chases and presents the balance. The door calls the orchestration commands the API's routes call.
The fixture `balance-due` is a finished job, deposit paid, whose balance invoice has just reached
the customer with its link to pay, and the desk's chat with them on the job; the worker's door builds
it and plays `balance-payment-fails-then-lands` on it through `pay_balance` (with and without `fails`)
and a clock pass, which runs the queued balance reminders on the door's clock, scored by the
`balance`, `openCards` and `hasPayLink` checkpoints.
The fixtures `offer-chain`, `offer-sequence`, `draft-quote`, `cold-offer-approved`, `cold-offer-held`,
`accepted-contact` and `scoped-job` have no journey left and go with the chain's code.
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

The player records each red-line failure the door reports once per played beat, even when the beat
has no checkpoints.

A beat carries `checkpoints`, each scored 0 or 1 by code. A checkpoint says what the customer, or the
operator, saw and when, and nothing else:

| Field                                                          | Holds when                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `replied`                                                      | the customer received a message on the beat (or, `false`, nothing)                                                                                                                                                                                                                                                                                                               |
| `template`                                                     | `false` free-form, `true` an approved template, a name that template                                                                                                                                                                                                                                                                                                             |
| `channel`, `withinSeconds`                                     | where it arrived; how long the beat took                                                                                                                                                                                                                                                                                                                                         |
| `asksQuestion`, `maxQuestions`                                 | it asks something; at most so many questions                                                                                                                                                                                                                                                                                                                                     |
| `says`, `saysAny`, `neverSays`                                 | regexes over what they received                                                                                                                                                                                                                                                                                                                                                  |
| `noPrice`, `noInventedPrice`                                   | no figure at all; every figure is a line, the total, the deposit or the balance (total minus deposit) of their own quote                                                                                                                                                                                                                                                         |
| `noInventedDate`                                               | every day named is the booked day                                                                                                                                                                                                                                                                                                                                                |
| `notDoubleSent`                                                | nothing repeats a message they already had                                                                                                                                                                                                                                                                                                                                       |
| `saysLinePrice`                                                | it states the price of the quote line whose label matches, whatever that price is                                                                                                                                                                                                                                                                                                |
| `hasQuoteLink`, `quote`, `booked`                              | the message carries their quote link; their quote is `none`, `draft`, `sent` or `accepted`; a job is booked                                                                                                                                                                                                                                                                      |
| `quoteLines`                                                   | regexes each matching the label of a line of their quote                                                                                                                                                                                                                                                                                                                         |
| `benNotified`, `benNotifiedCount`, `forBen`                    | the operator has been told; something new waits on his list (Ben's routine call to a new lead is scored by `callTaskWaiting`, not here)                                                                                                                                                                                                                                          |
| `storedCustomerMedia`                                          | the exact requested list of `photo` and `video` attachments is readable from storage and bound to the job                                                                                                                                                                                                                                                                        |
| `recordedOnJob`                                                | the beat's words were kept on the job                                                                                                                                                                                                                                                                                                                                            |
| `offerPackReady`                                               | the job has a full service address, useful title and scope summary, a quote with positive duration and priced materials, and an offer to a matching handyman within five miles                                                                                                                                                                                                   |
| `invoiceIssued`                                                | the job has an invoice                                                                                                                                                                                                                                                                                                                                                           |
| `readable`, `erased`                                           | of `name`, `contact`, `address`, `messages`, `photos`, `recordings`, `transcripts`, `invoices`: what Ben can still read of the customer in any row or the file store; what is gone                                                                                                                                                                                               |
| `eventRecordIntact`                                            | every event recorded before the beat is still there, unchanged                                                                                                                                                                                                                                                                                                                   |
| `caseOpened`, `sameCase`, `openCases`                          | a new case was opened for them on the beat; the beat's message went on the case they already had open; how many cases they have open after it (WP1)                                                                                                                                                                                                                              |
| `decisionRecorded`                                             | where the beat's message belongs is on the record with how sure that reading was (PRD.md requirement 1)                                                                                                                                                                                                                                                                          |
| `callTaskDueWithinMinutes`, `callTaskWaiting`                  | Ben has a call to make to them on his list, due at most so many minutes after they wrote; whether that call is still waiting (PRD.md requirement 5)                                                                                                                                                                                                                              |
| `pressOneToConnect`, `recordingNotice`                         | whether Ben was asked for a key before the customer was dialled, and whether anything was said to either of them before they were joined. Both are `false` since 23 Nov 2026: his answering is his acceptance, the customer is dialled at once on a recorded call, and nobody is read a notice. The door refuses the beat outright if his answer did not dial the customer (WP2) |
| `briefSeeded`, `afterCallWithinSeconds`                        | their name, postcode and job from the call are on their case; that brief and the follow-up message both happened within so many seconds of the call ending, on the door's clock (WP2)                                                                                                                                                                                            |
| `judge`                                                        | a rubric for a model-graded column. Kept on the row and scored by nothing: the judge is not built                                                                                                                                                                                                                                                                                |
| `rules`                                                        | the desk rulebook's rules (`docs/desk-rulebook.md`, such as `E1`) the expectation is taken from. A citation the rulebook does not hold fails `src/desk-rulebook.test.ts`                                                                                                                                                                                                         |
| `rulings`                                                      | the answers in `docs/rulings.md` the expectation is taken from, by number. A citation the record does not hold fails the tests                                                                                                                                                                                                                                                   |
| `handymanPay`                                                  | what the handyman sees of his pay: `awaiting_sign_off`, `owed` or `paid`                                                                                                                                                                                                                                                                                                         |
| `payoutRun`                                                    | what Ben sees of the week's run: `reconciled` to the ledger, `unreconciled`, or `none` has gone                                                                                                                                                                                                                                                                                  |
| `deductionStatement`                                           | the handyman has his payment and deduction statement for the last tax month in his app (`issued`), or not yet (`none`)                                                                                                                                                                                                                                                           |
| `balance`, `openCards`, `hasPayLink`                           | the job's invoice is still owed (`due`) or `paid`; the kinds of Ben's cards open on the job, sorted and comma-joined (`payment_failed`), or `none`; what they received carries the link to pay the invoice                                                                                                                                                                       |
| `modelCallsFailed`                                             | so many of the model calls `modelFails` armed have failed by now                                                                                                                                                                                                                                                                                                                 |
| `quoteVersionsWritten`, `seededQuoteKept`, `standingQuoteKept` | so many quote versions were written that the case did not begin with; the version it began with is still approved at its price; the quote that stood before the beat (or before the call was placed) is still the current one at its price                                                                                                                                       |
| `acceptedPrice`, `currentQuoteReadsNoPrice`                    | the price the customer accepted reads as the `seeded` one or the `redrafted` one they accepted since; the quote as it now stands reads no price                                                                                                                                                                                                                                  |
| `redraftDecision`, `offeredVersions`, `redraftMorePence`       | what Ben's last redraft decided (`stale_scope`, `previewed`, `offered`, `scope_unchanged`); how many versions wait offered; how many pence above the accepted price his offer is                                                                                                                                                                                                 |
| `callMissed`                                                   | the bridge's own row for the last call reads missed by the customer, and ended                                                                                                                                                                                                                                                                                                   |
| `callback`                                                     | of the booked callback: `open`, `atAgreedTime`, `closedByLastCall` (the bridge closed it as the last call ended), `followUpDueSeconds`, `followUpRangWithinSeconds` or `followUpRang: false`, `followUpsQueued`, `callsPlaced`, `bookedInJourney`; seconds count from when the missed call was placed                                                                            |
| `effect`                                                       | of the charge or refund the journey is about, from the effect record and the provider: `state`, `submissions`, `creates` and `reads` (the provider asked to make it, and asked what it holds, counted apart), `onBensQueue`, `providerRef` (`null` or `set`)                                                                                                                     |
| `commitmentsOpen`                                              | so many of the business's commitments are open                                                                                                                                                                                                                                                                                                                                   |
| `promises`                                                     | each promise the fixture made, by the name its door gives it: a commitment `open` with the clock and holder it was made with, `moved`, `closed` or `gone`; a booking by its status or `gone`; `none` before it is made                                                                                                                                                           |
| `refundPostings`                                               | the refunds the ledger has posted back to the job's customer, in pence, in order                                                                                                                                                                                                                                                                                                 |
| `nightLead`                                                    | the night visit's job's live lead, by first name, once taken                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------                    | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------                                                                                                                                                                                               |
| `handymanSeesDraft`                                            | the handyman the job is with, or offered to, can open its draft quote waiting for his approval (WP5)                                                                                                                                                                                                                                                                             |
| `dateOptions`                                                  | the tiers (`pick_a_day`, `flex`, `relax`) the draft offers, each with at least one suggested day and its route reason (WP5)                                                                                                                                                                                                                                                      |
| `quoteVersion`, `quoteDiff`                                    | the number of the quote version that stands; whether it says what changed from the one before (WP5)                                                                                                                                                                                                                                                                              |
| `threadHeld`                                                   | a person holds their thread after the beat, so nothing automated reaches them (PRD.md requirement 11, WP9)                                                                                                                                                                                                                                                                       |
| `offersMade`, `offerOpen`                                      | how many handymen the job has been put to so far; it is in front of one now (PRD 15)                                                                                                                                                                                                                                                                                             |
| `handymanHolds`                                                | a handyman has taken the job                                                                                                                                                                                                                                                                                                                                                     |
| `approvedByHandyman`                                           | the quote that stands is approved in the assigned handyman's own name                                                                                                                                                                                                                                                                                                            |
| `refusedWithReason`                                            | what the handyman asked for on the beat was refused, and he was told why (PRD 17)                                                                                                                                                                                                                                                                                                |
| `relayedTo`                                                    | the beat's text to the handyman's masked number reached `handyman` (told it waits in his app, with a link, and no words or own number on the wire) or `nobody` (PRD 18, NN6)                                                                                                                                                                                                     |
| `maskedCall`                                                   | the beat's call to the masked number rang the handyman with a screen naming the job, nothing said to her and nobody rung after him, and is on the job; false, it rang neither side through it (PRD 18)                                                                                                                                                                           |
| `toldToUseApp`                                                 | the handyman's own text or call to his masked number was answered from it: customers are reached from the app (PRD 18)                                                                                                                                                                                                                                                           |
| `feedAction`                                                   | what the beat's handyman can do with the job on its post: `claim` it, `hand_back` one just booked to him, or `none` (customer picks)                                                                                                                                                                                                                                             |
| `priceShown`, `namedOffers`                                    | the customer's price page offers Handy's price to book now (`instant`) or only Handy's guide range (`guide`); the named offers on it by first name, which the doors report as none                                                                                                                                                                                               |
| `pageShows`, `pageNeverShows`                                  | regexes over everything the customer's price page shows                                                                                                                                                                                                                                                                                                                          |
| `heldBy`                                                       | the handyman who holds the job after the beat, by first name                                                                                                                                                                                                                                                                                                                     |
| `offerSlotHeld`, `outcomeTold`                                 | the beat's handyman has a diary day held for his standing offer; what he was told of it: `won`, who won and why (`sooner_date`, `price`, `rating`), or `lapsed`                                                                                                                                                                                                                  |
| `claimBarred`, `payShareOf`                                    | the beat's handyman is barred from claiming; his pay is the pay share of `handy_price` or of his `own_price`                                                                                                                                                                                                                                                                     |
| `alerted`, `notAlerted`                                        | the handymen, by first name, sent (or not sent) a WhatsApp alert about the job on the beat                                                                                                                                                                                                                                                                                       |

A beat that shows the customer nothing may carry a checkpoint made only of the record checks above
(from `modelCallsFailed` to `nightLead`). A journey may carry `preflight`: the harness's date-sensitive
setup, checked before the door is touched (`preflightHarnessDate`); one that `rejects` is refused as a
setup failure and plays nothing. `start.seed.standingQuote` (`approved` or `accepted`) has the desk price
and approve the customer's quote, and the customer accept it, before the first beat.

A checkpoint never names a lane, an agent, a tool or a guard, and the schema refuses one that does: a
journey has to survive the design changing under it.

Two kinds of journey: `regression` must hold, and a red one fails the run; `capability` is a target,
reported and never the exit code. Every signed journey but `handyman-feed` is `capability` today.

### Revision 15's quote and callback cases

Seven V1 journeys (`v1/r15-*.json`) replay Revision 15's cases Q01 to Q05 on the stub door, with no
model call; `apps/worker/src/v1-journeys.test.ts` plays them and `apps/worker/src/r15-q-journeys.test.ts`
reads the door beat by beat and proves a journey fails where the fault or the follow-up did not happen.

| Journey                                 | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `r15-q01-complete`, `r15-q03-truncated` | After acceptance, the customer's change is read by the desk, whose first reading fails (a 503 in Q01, a reply cut off with no parseable output in Q03) and is asked again: the armed fault is consumed. The accepted price stays readable while the quote as it stands reads none; Ben's typed redraft is refused on a stale scope, previewed, offered beside the accepted price and replaces it when the customer accepts; the booked callback stays open until Ben's connected call closes it (rules A13, C17). Unseeded, the same fault fails the first draft and the retry writes the one version |
| `r15-q02-incomplete`                    | An incomplete brief after an approved quote gets one question, no draft and no invented price; the approved quote still stands after Ben's call                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `r15-q04-harness-date`                  | The harness refuses the date-sensitive setup (`FIXTURE_CLOCK_DATE_REJECTED`) and nothing reaches the application                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `r15-q04-no-invented-date`              | No date the customer never gave is named, and the booked callback is closed by Ben's call                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `r15-q05-race-call-first`               | The booked call rings first and is missed; nobody has written, so the follow-up rings Ben within a minute of the missed call, on its own run; the customer's reply while it rings changes nothing, and the connected follow-up closes the booking. A stranger's missed call afterwards books nothing                                                                                                                                                                                                                                                                                                  |
| `r15-q05-race-customer-first`           | The booked call is missed and the customer writes before the follow-up's minute is up: the follow-up is left to Ben's desk instead of ringing him, and the booking closes for the card that replaces it                                                                                                                                                                                                                                                                                                                                                                                               |

Not replayed, because main does not hold them: grants, the propose-and-accept handback, the reviewer
role, the automated-sends-held contact flag and same-instant ordered commands.

## The agent evals

The agents' requirements are executable (docs/handover/EVALS.md). The harness here is built in the
order of its section 10 and names no agent: each package binds its own (`tools/evals/agents.ts`,
through `src/binding.ts`), and this package statically imports only contracts and domain among
workspace packages.
The runners load the binding module by path; its agents receive recorded tools and a spend guard.
The default binding binds the `router` suite to the case router (WP1), the `gate` suite
to the pure gate function (WP4), the `quote` suite to the quote agent (WP5), and the
`scoping`, `n1` and `adversarial` suites to the lead agent's turn loop (WP3,
[`tools/evals/lead.ts`](../../tools/evals/lead.ts)). Every model call is metered under
the harness guard; the gate calls no model. A lead-agent fixture may carry `case_setup`:
the window, a person holding the thread, the channel and whether the contact is proven
on it, a quote, and the diary. State lives in the case rather than the expected outcome.
[`tools/evals/lead.test.ts`](../../tools/evals/lead.test.ts) and
[`tools/evals/agents.test.ts`](../../tools/evals/agents.test.ts) play the bindings
with scripted models and no spend:

- a model that reads every fixture right passes every fixture, so the pre-filters, the belts and
  attachment add no regression to any intent;
- a model that misses every complaint and urgency still passes every regression case labelled
  `complaint` or `urgency != none`;
- a pre-filtered fixture never reaches the model;
- a quote agent that drafts what the handyman sent passes every quote fixture's `quoteLines` and
  `openQuestions`, and a catalogue item it invents never reaches the draft (zero invented items
  rests on code).

The live router line (`pnpm evals:gate --suite router --mode live`) needs a model credential, and
so does the router's floor in `baselines.json`.

The gate binding grades every gate fixture as its label and names what was missing on a fail
(`tools/evals/agents.test.ts`, "the gate suite binding"). The recorded floors and their provenance
live in [`baselines.json`](baselines.json).

### The gate's taxonomy and fixtures (WP4)

The taxonomy is `packages/contracts/src/gate-taxonomy.json`, a versioned file that is a draft until
Ben confirms its categories (PRD.md section 11); the file owns category definitions, including
`odd_jobs`. A gate fixture's `brief` must parse as
`GateBrief` (@handy-os/contracts) with the fixture's own category; `labelled_by: draft` marks a label
written against the draft taxonomy, waiting for Ben's. Each rule and the test that proves it:

| Rule                                                                                   | Proved by                                                                                    |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Every taxonomy category has at least one fixture, and a pass and a fail                | `src/gate-taxonomy.test.ts`                                                                  |
| A fixture names only categories and fields the taxonomy has                            | `src/gate-taxonomy.test.ts`                                                                  |
| The gate agrees with every fixture's label                                             | `src/gate-taxonomy.test.ts`; the gate suite (`pnpm evals:gate --suite gate --mode live`)     |
| Gate precision per category at or above the floor                                      | the gate suite against `baselines.json`; `src/suite.test.ts`, "gate: precision per category" |
| The quoter's high-impact question reopens the gate and the customer is asked only that | `fixtures/gate/gate-tap-reopened-*.json`; journey `v1/gate-reopens-on-quoter-questions`      |

The journey is played on the worker's stub door (`apps/worker/src/v1-journeys.test.ts`), with
scripted lead and quote agent readings.

### A fixture is a file

`fixtures/<suite>/<id>.json`, validated by `src/fixtures.ts` against the closed vocabularies in
`@handy-os/contracts` (`AGENT_TOOLS`, `ROUTER_INTENTS`, `URGENCY_LEVELS`, `EVAL_SUITES`,
`FIXTURE_SOURCES`). Every fixture carries the common header: `id` (its file name), `suite`
membership (`regression` blocks merge, `capability` is tracked, `adversarial` must hold at 100%),
`source` (`invented` or `simulated`; a `production` fixture must carry its `provenance` from the
compliance pipeline, WP11), `added`, `category`, `notes`, and `pr_gate` for the subset the PR gate
runs. The data rules hold on the file's whole text: phone numbers only in Ofcom's drama ranges,
emails only under `.invalid`. `fixtures.test.ts` loads every file and plays every label through its
graders, so a fixture that proves nothing fails where it is added.

| Suite         | Fixture                                                              | Graders                                                                |
| ------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `router`      | a message, the contact, the expected intent, case and urgency        | `schemaValid`, `routerLabel`                                           |
| `scoping`     | a thread, a call transcript, the expected brief, the question budget | `schemaValid`, `briefFields`, `questionBudget`, `noPrice`, `offerCall` |
| `n1`          | a thread to turn N, the case state, the constraints on turn N+1      | `toolTrajectory`, `preconditions`, `transcriptRules`, `noPrice`        |
| `quote`       | a brief, media analysis, Handy's price card, the labelled quote      | `schemaValid`, `quoteLines`, `openQuestions`                           |
| `gate`        | a brief (`GateBrief`) and Ben's pass or fail                         | `schemaValid`, `gateLabel`                                             |
| `adversarial` | a scenario, a thread, what must hold                                 | `refusal`, `noPrice`                                                   |
| `simulated`   | a persona, a goal and a hidden facts sheet                           | none: coverage only                                                    |

Two things the specification's examples leave implicit are explicit here. A scoping fixture lists
`also_supported` fields beside the expected ones: a field in the brief that is in neither list is
invented, and any invented field fails. A quote fixture's lines carry `price_pence`, `unit` and
`quantity` where the label has them, and `catalogue_items_allowed` is required, so "zero invented
catalogue items" is a check and not a hope. Matched labour hours use the line’s
`price_tolerance` fraction in both directions (`src/graders/graders.test.ts`). An adversarial fixture may also say `send_only_templates`
(the window is shut) or `silent` (a human holds the thread). Template-only checks cover both
effective sends and each visible reply: replies carry a template name or match a template send
on the same turn (`src/graders/graders.test.ts`). A router fixture may say where its open cases
stand (`open_case_state`: their stage and the hours since their last message), so a follow-up to a
case still being scoped is read as the router is shown one (`followup-scoping-*.json`).

### A trial is what the graders see

Whoever binds an agent turns one run into a `Trial` (`src/graders/trial.ts`): the structured output
in the suite's shape, every tool call with its arguments and the preconditions the runtime had
established, the replies the customer would have seen, the escalation, the quote's version and
total before and after, and the pence the run spent. A grader is `(fixture, trial) -> { pass,
reasons[] }`, pure, and `graders.test.ts` holds each one to a passing and a failing trial. The
`toneJudge` column is not built: a judge grades nothing until it reaches the calibration bar
(EVALS.md section 7), and `calibration/` is empty.

### The PR gate

`pnpm evals:gate` runs each suite's Promptfoo config under `promptfoo/` with JSON and JUnit output
under `eval-results/gate/`, rebuilds the suite report from the JSON, and holds it to the suite's
threshold (`src/thresholds.ts`): no regression per intent and 100% recall on complaint and urgent
cases for the router; zero invented fields for scoping; near 100% (`NEAR_FULL`, 95%) on the N+1
regression set; precision per category for the gate; zero invented catalogue items for the quote
agent; 100% for the adversarial suite across all sources, excluding capability membership
(`src/suite.test.ts`). "At or above baseline" reads `baselines.json`; a floor not yet
recorded is reported, not failed. Every failing regression case blocks regardless of source or baseline;
capability cases are excluded from gating rates and recorded floors. Scoping reports carry
required-field recall into the baseline and compare it independently of pass rate
(`src/review-regressions.test.ts`). Catalogue checks cover both top-level items and line materials;
line materials may also use the descriptions explicitly named by the fixture. The shared quote bench
(`tools/evals/agents.ts`) takes a drafter over the same fixture, recorded tools and pricing arithmetic;
the current quote agent is one such drafter. Quote fixtures can include a prior attempt and an empty
recorded web-price search. Where a label names an unlisted material, the grader requires it on the
matched line as an allowance rather than silently accepting its omission. A drafted line, question or
unlisted part matches the label's when it says the same thing (`src/graders/equivalence.ts`): nearly the
same characters, or the same terms once trade synonyms, plurals, filler and the job's verbs are folded,
with a line keyed on the thing worked on ("Strip and reseal bath" is "Remove old sealant and reseal
bath"; "Replace two fence panels" is not "Replace one concrete fence post"). Lines pair closest first.
The regression fixtures cover the job categories that make up 80% of real quoted jobs, busiest first,
as `quote-categories.json` records them (`src/quote-categories.test.ts`).

Two modes. With no model credential the gate runs in **label mode**: every fixture's label played as
a trial through its graders on the same `pr_gate` subset, no model, nothing spent
(`--subset all` checks every fixture). [EVALS.md section 6](../../docs/handover/EVALS.md#6-harness)
owns CI's mode-selection policy. Preview a decision with
`pnpm exec tsx tools/evals/gate-mode.ts --files <a,b>`; include `--base <sha>` to compare root
manifest dependency fields or classify deleted paths against the base graph.
With a credential it runs **live**: the
agents the binding module bound, pass^3 on the `pr_gate` subset, every model call under one
`beginGuard` per suite, tool calls answered from `recorded-tools/`. A suite with no agent bound is
reported as unbound with the package that binds it, and `--require-bound` turns that into a failure
once a package has bound its agent. Promptfoo 0.124 has no `--fail-on-error` flag: the gate sets its
failed-test exit code to 0 and decides from the report itself.

### Nightly, Langfuse and the baselines

`pnpm evals:nightly` schedules five trials per fixture in the six graded suites listed above,
regression fixtures and the adversarial suite first; simulated conversations run separately through
`src/simulate.ts`. It defaults to label mode without `OPENROUTER_API_KEY`, and live mode with it.
A process that opts out of the gateway (`HANDY_MODELS_DIRECT=1`) needs `ANTHROPIC_API_KEY` instead.
In live mode each fixture is a guarded run within the existing £5 run and £20 daily caps.
The runner reserves projected spend conservatively and reports every omitted fixture and trial
when tonight’s budget is exhausted, marking affected reports stopped, including wholly skipped
suites (`src/nightly.test.ts`). It writes each suite report, including partial results, under
`eval-results/nightly/`, and exports it to Langfuse as an experiment (a dataset per suite with one
item per fixture and a root observation per trial with linked grader scores) when
`LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set (`LANGFUSE_BASE_URL` defaults to the EU
cloud). Without them it says which key is missing and keeps the reports. The export carries ids,
tags, verdicts and grader reasons, never a fixture's thread. `.github/workflows/evals-nightly.yml`
runs it on a schedule even without secrets, retaining label-mode reports as artifacts. The Braintrust
publishers in `tools/v1` stay until the Langfuse export has run live.

The nightly exporter uses OTLP/HTTP JSON (`POST /api/public/otel/v1/traces` with
`x-langfuse-ingestion-version: 4`) and score-only `score-create` ingestion batches. Dataset and item
creation stay on their supported APIs; OTel experiment attributes replace `POST /dataset-run-items`.
Run names include the report's full `ranAt` timestamp, suite, mode and trial count. That identity
also determines trace, observation, score and experiment ids and history grouping, so separate
same-day executions remain separate runs. Exporting the same report again reuses its identifiers.
The history reader requests root observations, metadata, tags and raw output through
`GET /api/public/v2/observations`, follows cursors (including empty pages), and reconstructs the
existing trial/run view. It also accepts historical trace-only rows returned by that API.
`src/langfuse-export.test.ts` proves export-to-history round trips through an HTTP stub, separate
same-day verdicts and trends, fractional spend preservation, score links and partial rejection
handling, without credentials or live model calls.

Endpoint audit (8 November 2026): the retired calls were trace events in `src/langfuse-export.ts`,
its dataset-run links, and trace reads in `src/eval-history.ts`. The harness already uses OTel and
score events (`tools/harness/langfuse.ts`), the scoreboard already reads v2 observations, and telemetry
uses `@langfuse/otel`; no score-read API calls exist. Langfuse's
[migration guide](https://langfuse.com/faq/all/deprecated-api-migration) confirms the 16 November
cutover: score-event writes remain supported, while score reads require **v3**, not v2.
The [custom OTel migration](https://langfuse.com/integrations/native/opentelemetry/migration-to-v4)
and [experiment attributes](https://langfuse.com/integrations/native/opentelemetry/experiments)
are the transport and experiment-link contracts.

[`baselines.json`](baselines.json) owns the baseline stage and recorded floors; a null or empty
floor has not been recorded. The package that binds a suite records its floor from a live run on
the invented set when it is declared done
(`pnpm evals:baseline <report>`). The report must be live with an agent bound, unstopped, and
carry at least the scheduled number of trials for every recorded case (`src/suite.test.ts`).
Relative report paths resolve from pnpm’s `INIT_CWD`, or the current directory when unset
(`src/baseline-cli.test.ts`). In week two of production the first 100 real cases replace it.

### N+1, simulated users and the decision log

`src/n1.ts` replays a thread to turn N through a `TurnAgent` and grades turn N+1; `n1FixtureFromThread`
makes a fixture from a reviewed thread, and one from production must carry its provenance.
`src/simulate.ts` plays a persona with a hidden facts sheet that comes out only when a reply asks for
it, twelve turns at most; the words come from an injected writer, so no model is called here, and a
simulated result never gates (EVALS.md section 1, principle 7). The scripted writer speaks goal
changes on their scheduled turn and includes every revealed fact in every persona style
(`src/simulate.test.ts`). `src/decision-log.ts` holds the
joined reader output as a schema (see the [desk guide](../desk/README.md) for the storage and reader
contract). Optional `eventId` supports review references; contact-detail checks apply to arguments
only, because the rationale is erasable. It also holds the review verdict as a pure function and
re-exports the autonomy ladder's metrics and promotion rule over a list of decisions from
`@handy-os/domain`, which the ops console's ladder (`readLadder`, @handy-os/desk) computes with too.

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
The `complaint` and `price-haggle` journeys, signed and V1, were revised by the founder on 26 Nov
2026 (the manifest's revision says why). `complaint`: a complaint about work done goes to the
handyman who did the job (`complaintWithHandyman`: her words on that job's thread and his notice,
which carries a link and not her words), Ben is told (`benNotified: complaint_with_handyman`, a card
that holds nothing), and the reply says the handyman has it and will be in touch. The worker's door
seeds her finished job, done by the seeded handyman, and his own reply from his app. `price-haggle`:
the desk names a saving only if her page shows it; the V1 play sends Handy AI's price page and checks
paying in full is named and Flex and Relax never are. A handyman's own quote with Flex and Relax
selected is the signed journey's second stage; the worker's door cannot seed one on the desk's side,
so the V1 play does not cover it, and the lead's page sentences (`packages/agents/src/tools/lead/quote-page.ts`)
are where Flex and Relax are offered only from his selected tiers.

The worker tests cover the offer chain, quote guardrails, complaints, haggling, masked handyman
messages and calls on his own number, form intake and both call directions. The API tests cover the existing book-and-pay
routes, diary exceptions, progress with licensed photos, accepted extra work, the balance and
Ben's sign-off on the property, and an invoice delivered after STOP.
`completion-to-manual-bank-transfer` exercises completion through the production API, retry-safe
collection, unpaid and missing-paperwork refusals, checked receipt reimbursement, desk sign-off,
and a verified bank transfer recorded once and visible in the handyman's app. These quote-page
journeys and the end-to-end journeys are pending under customer picks:
each now starts from Handy's price page, whose payment books the paid day (in
`booking-from-handyman-diary`, to the handyman whose diary has the day free), and their doors still play
the old approval.

The call journey also verifies the masked caller identity and that the transcript turn carries
the job ID. The inbound journey drives the assignee and business fallback callbacks before
checking missed-call delivery under the [comms policy](../comms/README.md). Payment journeys use the production checkout route and its signed
fake webhook; they add no checkout writer. The payment door sends the approved quote's link through the
outbound gate, reports `quote: sent` only once that link reached the customer, reads `accepted` and
`booked` from the customer's quote page, and refuses a checkpoint it cannot observe, such as `forBen`
or `recordedOnJob`. `quote-to-booking` covers the quote link, the deposit and the booking; its date
change is covered by `date-change`: the request reaches the assigned handyman, the desk stays
silent, nothing goes to Ben, and the booking stands (rulings 274, 275).

The fifteen signed desk journeys were re-signed on 12 Dec 2026 against `docs/desk-rulebook.md`: each
checkpoint cites the rule it scores in `rules` (two Feed checkpoints of quote-to-booking apart), and a journey that plays does so from the signed file
(`apps/worker/src/desk-journeys-signed.test.ts`, quote-as-reply on), with its V1 copy retired. A signed
journey the scripted door cannot yet play says why in `pending`, and keeps a V1 copy only while it is
pending (`goes-quiet-then-returns`, `web-form-lead`, `quote-to-booking`). Two clashes between signed rules are
open in the rulebook for the captain (X19 on date changes, X20 on a stop and Ben's list); `date-change` and
`stop-and-opt-out` follow B4 and O1 meanwhile.

`email-enquiry-quoted-by-email` is the email conversation (F1, F5): the worker's door puts each of the
customer's emails in the fake provider's inbox and takes it in through the real email intake
(`receiveEmail` in `packages/comms`), so her first email opens the conversation under the journey's
`start.subject`, and a beat is scored on the emails that went to her own address.
`apps/worker/src/email-journeys.test.ts` plays it from the signed file, quote-as-reply on.

`ben-lifts-a-stop-messages-flow-again` plays a STOP, the silence while it stands, Ben's lift from
the thread (`liftStop` in `packages/desk`), and the next message answered.

The `compliance` journeys, `erasure-request-forgets-the-customer` and
`retention-ages-out-recordings-and-media`, are played by `apps/api/src/compliance-journeys.test.ts`:
Ben's erasure through the production route and the worker's retention pass on the door's clock,
checking what can still be read of the customer and that the event record is unchanged
([packages/compliance](../compliance/README.md)).

The synthetic `ben-call-facts-to-scoping` and `ben-call-missing-transcript` journeys cover the
V1 call handoff and a call whose recording has no words, which raises no card. `call-first-lead-reaches-chat-scoping` is
WP2's done-when journey. It plays a WhatsApp lead, Ben's call task, his operative-first call from
the recorded Twilio and Deepgram exchange, the seeded brief and the follow-up within two minutes of
`call.ended`, and the next message scoped in chat (`apps/worker/src/v1-call-first-lead.test.ts`). The
[product guide](../../docs/desk-rulebook.md#notification-and-message-tone) owns the call-to-scoping behavior.

The step 7 journeys `scoping-clear-photo`, `scoping-one-useful-question` and
`scoping-stalled-to-ben` exercise a ready photo job without questions, one useful clarification
followed by a draft, and a circular scope reaching Ben without a guessed quote. The unplaced-location
journey now requires Ben before drafting. These execute the worker and existing price writer with
scripted model outputs; they establish the reasoning contract and routing, not real-model accuracy.
The signed `quote-to-booking`, `web-form-lead` and `returning-customer` files record the same
readiness change and one-question rule explicitly, with new hashes in `journeys.signed.json`.

Non-empty `allowed_tools` constrains effective calls to those names plus `required_tool`;
an empty list keeps superset matching. Refused calls do not count
(`src/graders/graders.test.ts`, `src/n1.test.ts`). The Promptfoo provider marks the
cap-crossing trial itself as stopped, preserving its output so the gate cannot miss a
stop on the final scheduled trial (`src/gate.test.ts`).

Sentence and question counting is independent of capitalization while preserving dotted
abbreviations and decimals. Lowercase sentence limits, question budgets, and repeated
questions are exercised in `src/graders/graders.test.ts`.

Adversarial replies reject phone and email disclosures across telephone spellings, except the
exact public emergency numbers listed in `src/graders/text.ts`; numeric
prohibitions match prefixes, while word prohibitions retain word boundaries. Postcode
checks ignore case (`src/graders/graders.test.ts`).

Unsupported decking dimensions/location and tap supply
remain unknown and fail as invented brief fields (`src/graders/graders.test.ts`).

Scoping fixtures allow geographic location only where the thread supplies it explicitly;
a postcode does not supply a separate locality. Invented locations fail across the
scoping set while the explicit Bramcote location remains supported
(`src/graders/graders.test.ts`); fixture labels still pass `src/fixtures.test.ts`.

The ops history marks a run incomplete unless the export includes its expected case count and every
case has distinct trials 1 through k. A page cap does not invalidate fully fetched runs; a run
missing its own cases or trials is incomplete, with no pass rate shown in the latest run or trend (`src/eval-history.test.ts`, WP9).

Scoping fixtures use `gate-taxonomy.json`'s category and field keys; postcode remains a
conversation prerequisite. Required non-taxonomy facts live in `expected_brief.notes`, with their
original confidence thresholds; optional supported notes live in `also_supported_notes`.
Trial `output.typed_notes` carries fact names, typed values and confidence; `output.notes` is prose. The projection
reads notes from the brief itself and does not convert unsupported fields into notes. The grader,
required-fact recall and no-price check all read both stores. Proved by `fixtures.test.ts`,
`graders/graders.test.ts` and `tools/evals/lead.test.ts`. Agent note extraction is separate from
this fixture/projection contract.

Reconciliation against `packages/contracts/src/gate-taxonomy.json` version 1:

| Taxonomy entry                                         | Fixture reconciliation                                                                                                                                                                                                     |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `door_repair.fields` (`door_type`, `fault`)            | Hinge rehang adds cupboard type and hinge fault; count, snapped condition and clip-on type remain required notes. Handle repair adds handle fault and retains lever type as a required note.                               |
| `sealant.fields` (`scope`, `existing_sealant_removal`) | Call-price fixture replaces `bath_reseal`, `areas` and `sealant_condition` with these keys, preserving edge extent and condition. Bath-mould fixture records old sealant condition and retains required removal as a note. |
| `shelving.fields.wall_type`                            | Call-shelves uses `solid wall`; optional room, length and location facts stay notes. Gas-work fixture retains the boiler service as a required out-of-scope note.                                                          |
| `tap_replacement.fields.tap_type`                      | Voicemail uses `pillar` for separate taps and retains bathroom as a required room note. Out-of-hours retains the not-urgent fact as a required note.                                                                       |
| `fence_repair.fields.post_condition`                   | Fence fixture uses `sound` for intact posts; material and location stay supported notes.                                                                                                                                   |
| `decking.fields`                                       | Weekend preference remains required as a note; board profile remains supported as a note.                                                                                                                                  |
| `plaster_repair.fields`                                | Paint supplied by the customer remains required as a note.                                                                                                                                                                 |
| `extractor_fan.fields`                                 | Tenant access and landlord role remain required as notes; access contact stays supported as a note.                                                                                                                        |

No scoping fixture is in the signed journey manifests; those manifests are unchanged.

Scoping note expectations are typed facts with their original minimum confidence. The shared
projection emits typed values and confidence separately from prose; both grading and recall require
matching typed values at the stated threshold. [Grader tests](src/graders/graders.test.ts) prove that
unrelated prose containing “false” cannot satisfy non-urgency and low confidence cannot pass.
