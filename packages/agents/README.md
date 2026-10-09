# @handy-os/agents

Everything that calls a model, and the turn loop that puts it to work. It imports the other
packages' services and never a table.

| Here                                                | What it is                                                                                                                                          |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/models/shape.ts`                               | The one shape every model call is made in. Nothing in it names a provider                                                                           |
| `src/models/layer.ts`                               | The one layer that speaks a provider's format and chooses the road: the gateway when its switch is on, the direct key behind it as a silent standby |
| `src/models/gateway.ts`                             | The gateway's wire. Every call carries `DATA_POLICY`: no provider that stores or trains on a customer's words                                       |
| `src/models/cost.ts`, `src/models/spend-meter.ts`   | The one price table, in fractional pence, and the meter a spend cap reads                                                                           |
| `src/models/clients.ts`                             | Which model each role runs on, and the scripted clients the tests use                                                                               |
| `src/router.ts`                                     | Reads a turn into an intent, at most two lanes and its exceptions, with the deterministic belts under the reading                                   |
| `src/scoping-specialist.ts`, `src/scoping-tools.ts` | The Scoping lane: facts and a proposal, never prose                                                                                                 |
| `src/quoting-specialist.ts`, `src/job-coverage.ts`  | The Quoting lane: the intake's quote lines with no figure, and the belt that keeps every job the customer described on one                          |
| `src/estimator-runner.ts`                           | The adapters that hand the desk's model client to the quoting package's estimator and engine. Nothing in it prices                                  |
| `src/tools/`                                        | The tool servers a lane reads through: one per lane and one shared, read-only, in process                                                           |
| `src/composer.ts`                                   | Writes the one reply from what the lanes handed it                                                                                                  |
| `src/desk.ts`                                       | The turn loop: route, hold, gather, compose, guard, send, record                                                                                    |
| `src/gate.ts`                                       | The desk's side of the outbound gate: the only way a word leaves                                                                                    |
| `src/testing.ts`                                    | The stub door: the desk in process with scripted models, conversations in memory and a gate that records what it was asked to send                  |

## What runs, and what does not yet

A customer turn handed to `Desk.handleTurn` is routed, scoped, answered and recorded. The worker
(`apps/worker`) is what hands one over: it takes each inbound turn the channel layer recorded off
the desk's queue, puts it on the person's conversation, and runs the desk with the real gate behind
it. The adapter from `OutboundGate` to `sendMessage` lives there too, because `sendMessage` takes
the database and the business, which this package never opens. The gate keeps a send's words and
fixed lines and hands them back on a retry, so a turn handed over again records the reply that went.
`gate.ts` says the same. The production worker hosts this loop; see the
[deployment guide](../../docs/deploy.md).

Not built here: the Scheduling and Service lanes (a subject for one is held for a person, named
for the lane). The one exception is a date change on a booked job: when a `dateChange` reader is
handed in (the worker's is `apps/worker/src/date-change.ts`), the desk sends the assigned
handyman's diary picker instead (rulings 136, 230, 252) and never moves the date in chat. The
reader answers only for a booking paid through its checkout, the one whose quote page shows the
picker; any other turn stays with the assigned handyman. The Quoting lane drafts a quote when a drafter is handed in (the worker hands in
its own, `apps/worker/src/quote-draft.ts`) and the file is ready: the job confirmed, with its type
and a full postcode, with an evidence-led scoping assessment supporting every task, its category and a bounded AI working-time estimate. Without a drafter, or before the file is ready, a quoting subject is still
held, and so is a question about a quote that has already gone out. Also not built here: the
providers behind a photo description and a transcription (handed to the layer as routes), and the
call bridge, which is `packages/comms`'s.

## No model is called by a check

Every test drives the desk through the stub door or a scripted client. No key is read and no
provider is named until a call is made, so the suite runs with no credentials. A live run, when one
exists, starts through the spend guard (`packages/evals/README.md`).

Most of this package was lifted from `handyservices-app`: see
[`docs/desk-lift-provenance.md`](../../docs/desk-lift-provenance.md).

## V1 scoping judgement (roadmap step 7, 9 October 2026)

Scoping reads the complete thread, confirmed call facts and every available media description.
`assess_scope` returns `ready_to_draft`, `ask_one_question` or `needs_ben`, with reasons,
supported tasks, categories, time ranges, confidence, material unknowns and assumptions. Only
unknowns that change price, duration, skills or safety warrant a question, highest value first.
There is no conversation question-count limit. A question's stable key is recorded only after
its send succeeds; the same unresolved key without new material evidence is a circular question and reaches Ben. A partial answer that adds relevant facts or media can justify a more specific follow-up. Two customer
turns that leave an essential job/location question unanswered also reach Ben. Distinct useful
clarifications can continue while the customer supplies new evidence.

Photos or short video are invited early and politely, once, and never required. Already received
media is not requested again. A clear photo enquiry can draft without further questions. The
optional timeframe question is asked once where useful and never holds up drafting. Access,
parking, keys and whether someone will be in wait until booking; volunteered details are kept.
A trusted postcode directory confirms the service location in the worker. An unplaced location,
unbounded estimate or failed assessment reaches Ben with the internal assessment and linked thread.
The handyman still chooses whether to accept the offer and approve the quote.

The assessment is an internal, erasable case-file fact, bound to the scope fact ids. Both a new
turn and the quiet clock require a current assessment before invoking the existing quote drafter.
Explicit assumptions flow into the intake and estimator. The worker supplies no imported job
history. A missing media-description route retains Ben's attachment-review path; it never invents
visual evidence. Tests use scripted descriptions and reasoning, not live model calls.
