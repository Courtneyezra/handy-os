# Narrow V1 checks

`VITEST_MAX_WORKERS=2 pnpm check` plays the scripted V1 catalogue with invented people, scripted
models and fake external providers. `fresh-to-paid.test.ts` adds the integrated closure proof:
a signed WhatsApp enquiry (including a provider retry) enters the production webhook and is scoped
by the actual worker, with no seeded job, property or quote, then the
production API accepts the offer, approves and sends the quote, takes a deposit via its signed
payment webhook, records progress and task photos, confirms completion through the customer's quote
link, presents and settles the balance under [the money guide's completion gate](../../packages/money/README.md#the-balance-invoice),
accepts Ben's sign-off, records a verified manual transfer once and reads the paid handyman statement
and new property's history. It uses the same service paths as production; fake bank recording
proves the recording path, not delivery of money to a bank account.

Existing catalogue doors retain job-pack projection, manual quote, photo/video ingress, call
handoff, accepted contact/review, approved/held alerts, reasoning-led scoping, STOP, rescheduling,
extra work, completion and rebooking coverage. No signed journey is changed by this package.

`effect-journeys.test.ts` plays the money cases of Revision 15's C42 and F42 through the same API
and worker; it does not cover either case whole. C42: a job booked and paid on the quote page, a
complaint raised on it and a callback booked on its chat, then Ben's refund press whose provider
answer is lost, a worker restart that runs its own sweep and queue on the same fake provider, and the
provider's signed refund webhook, twice.
F42-emergency: a tenant's night emergency at a plan home, Ada's accept on the handyman's night visit
route stopped before or after the provider took the landlord's card, the worker's queue running the
visit's clocks, and either her next press or the provider's receipts: the charge's signed webhook,
the provider's own earlier notice of a refused attempt delivered after it, and the webhook again.
After every beat it reads the effect key, the provider's creates and reads about the job or the card
under any key, the promises it made, the ledger's refunds, the visit's live lead assignment, and the
red lines `duplicated effect` and `unrecoverable promise` ([the evals guide](../../packages/evals/README.md)).
F42's callback, booking, defect and before-submit-still-lawful cases are messages, and C42's urgent
no-visit duty needs a scoped grant; neither is played here, and both wait for the effect key on
messages.

## Real PostgreSQL overlap

`pnpm test:contention` also runs as part of `pnpm test`. Each file gets its own database on the
run's one disposable PostgreSQL 17.6 server on loopback, with data under ignored
`eval-results/postgres/`, cloned from a template with the production migrations applied, and uses
the actual `handy_app` role and RLS. The file drops its database; the run stops and removes its own
server only (`tools/test-postgres.ts`). No shared database, Docker daemon, service credentials or
existing PostgreSQL installation is used.
The pinned development dependency supplies the binaries; pnpm permits its Linux x64 hydration
script, which creates the packaged library symlinks. CI runs on Linux x64. Other platforms need
the corresponding binary package's hydration script allowed before running these tests.

Every overlap test observes `pg_blocking_pids` before releasing its barrier; a green outcome
therefore requires real competing sessions waiting on database locks. Cases cover inbound creation
versus acceptance, worker intake versus reassignment, provider delivery holding contact while
reassignment waits, stale AI versus acceptance, duplicate delivery callbacks during transfer, Ben
placing or moving a job while a send settles on it (the move against the gate's own settlement), the
desk's save of a conversation waiting behind a contact path that holds its job, and each desk step
that locks a job (the save, the timeframe, scoping begun, urgency, the quote's scope review, a
tenant's days and home) holding the contact while a send settles on the job. The assertions read the
committed holder, routed turn, wire count, delivered and sent event counts, and that no session ended
in a deadlock.

## On-demand model quality

```sh
pnpm evals:quality             # 25 scoped jobs plus five tone cases, sequential
pnpm evals:quality --limit 3   # explicit smaller sample; never evidence of all 25
pnpm evals:quality --only 9,20,25  # replay selected outliers within the same machine caps
```

`pnpm evals:filing --live` files an invented line for every one of the 81 sub-categories, thirteen near misses between neighbours (one naming two trades) and four gas lines with the real quote model, under the spend guard. A sub-category counts as right only when the set of them is exactly the expected one. It fails below 90% right categories or 80% right sub-categories, or if any gas line is given a category. About a hundred calls at about a penny each; the run stops itself at a £1.20 cap, leaving the rest of the check's budget for `lines-refile --limit 25` on invented quotes.

`pnpm evals:call-reply --live` reads eleven example messages sent during a call-now's wait through the real router model, under the spend guard, and fails if a thanks or job detail is read as a take-back or a "not now" as a keep. It makes about eleven router calls, a few pence in all.

This is outside CI. Supply the same model credentials/routes used by the production model layer:
`OPENROUTER_API_KEY`, or `HANDY_MODELS_DIRECT=1` with `ANTHROPIC_API_KEY`. Never commit a credential.
Every scenario enters through real WhatsApp intake and the worker's desk with the
[shared production flags](../../apps/worker/README.md#the-case-router-at-the-intake-wp1), then the
estimator and engine. External messaging and object storage stay local. Scenario 1 imports
the licensed tap image through the real inbound-media storage seam; this runner does not wire the production worker’s
stored-media describer, so the model layer refuses description when no route is configured.
[The media guide](../../docs/object-storage.md) owns production description wiring. The
other scenarios carry only the textual evidence the source supplied: no fabricated photograph
or description is treated as known. This is not evidence of live provider delivery or vision
accuracy across all 25 cases.

The [first paid run and reviewed outliers](first-live-quality-results.md) records the single capped
30-case run as incomplete, including the estimator and handover-observer defects it exposed.
The [earlier no-credential attempt](first-quality-attempt.md) is separate historical evidence.

The existing `beginGuard` owns the machine-wide run lock and £20/rolling-24-hour ledger.
This runner tightens the default £5/run cap to US$5 (£3.90 at the spend meter's fixed 0.78 FX).
The runner offers no cap override or parallel bypass. `EVAL_SPEND_DIR` has its existing meaning;
leave it at the machine's shared location outside isolated guard tests. Every actual provider
call is booked from the existing spend meter immediately after it, even when its schema fails.
The scoped provider guard books responses before fallback and disables direct SDK retries;
outside this eval scope, production routing and retry settings are unchanged. Missing or unusable
provider usage is unpriced, never certified as zero cost. Each round of the lead agent's tool loop
(`step`) is booked the same way as a structured call; a round that asks for tools has no closing
answer yet and is not a failure.
The next provider call cannot start after a cap or an accounting failure. A failed final model
result stops the run; a priced gateway failure may use the production standby within the cap.
The estimate before starting is 15p/scoped-job scenario; actual metered costs determine when to stop. An in-flight call can
reach the cap before its usage is known, as in the existing guard contract. No raised cap is assumed.
Six customer turns bound each scenario; fixed follow-up replies disclose no new knowledge and
allow circular questions to exercise the production handover. This is a fixed stress set, not a
customer simulator or imported job history.

`eval-results/<run>/report.json` is persisted before starting and after every scenario. Model
outputs, intermediate provider responses, accounting failures, raw unusable answers and route/cost
records are retained in `calls.json` after each call.
Signals record interruption and close the guard; an uncatchable kill leaves `status: running`,
which is incomplete, and the machine ledger retains already booked calls. Incomplete, refused,
unpriced and spend-stopped runs never pass. Exit 3 means a guard refusal/spend stop; exit 1 means
incomplete or requiring human review. Even a fully completed run is `complete_needs_review`,
`passed: false`: automated task/category matching cannot certify human judgement.

For each scenario, the report includes requested-task coverage, category match, total scoping
questions (the greater of emitted questions and the durable ask ledger), media requests,
premature access/postcode re-asks, required handover versus actual handover, supported time
ranges, engine line minutes/time sources/price envelopes and settings snapshot, customer total,
labour earnings, materials charged and receipt
reimbursement separately. Pricing is written by the existing writer with the synthetic seeded
business's settings and catalogue. No history callback is supplied. Estimator fallback is flagged
and is not treated as model-quality evidence. Safe handoff is the target for staged, crew, hazard,
account, callback and genuinely unknown work; this does not add those products to V1.

### Source classification and review limits

The reference is `docs/handoff/handyman-quote-scenarios.md` at
`origin/feat/handyman-offer-glance`, frozen commit
`43feb8190d14e3ce9803e3917daac74e79396c06`; source sha256
`5614ada24066ff4ad2e06c5fdda0d25738b33b4465b11907ba02bc2303b540fd`.
It is an invented design stress set, not 25 historic customer quotes. Classification checked names,
contacts, addresses, references, photos and credentials. The adaptation keeps generic requested work,
removes example contact names, substitutes Jamie Example and uses the invented drama phone range.
No old-repository or staging data, real person's words, customer media or credentials were copied.
Licensed tap image provenance remains in `packages/evals/journeys/media/README.md`.

Only cases 1 (about an hour) and 7 (seven tasks at 15–45 minutes each) supply numerical working-time
references. Other time references and **all** numerical customer-price/pay references are absent;
those comparisons are recorded as unavailable, never fabricated as accuracy scores. Category lists
are a reviewable mapping to the current vocabulary (at least one supported category must match);
task patterns check that all requested work is represented. These are diagnostic proxies, not
founder-approved labels. Handover expectations apply today's safe V1 boundary, rather than asserting
that every prototype feature must be built.

Review each retained row against its task, scope, assumptions, ranges, rates/VAT and material treatment.
Record the reviewer, date, observed outliers and accepted/corrected conclusion in the results document.
A time deviation is a review item; no invented numerical error tolerance is a release gate. Additional
price/pay accuracy needs founder/Ben reference figures for the same scope and settings. Do not
report all-25 quality as passed until all 25 completed, outliers were reviewed and these missing
references are supplied or their exclusion is explicitly accepted.

Tone cases 26–30 cover STOP, complaint, emergency, an expired WhatsApp window and account handoff. They process one inbound turn; case 29 advances the worker clock 25 hours after intake without reopening the window. Every delivered messaging response is retained in the observation and messages-<id>.json, including partial runs. These cases require human tone review, including intentional silence.

## Synthetic branched comms baseline and Braintrust

The [evals guide](../../packages/evals/README.md#nightly-langfuse-and-the-baselines) owns
the retirement condition for the Braintrust publishers below.

`pnpm evals:comms:baseline --only C01 --credentials /private/model.env` runs a small,
explicit synthetic pilot through the existing intake, worker (with `PRODUCTION_DESK_FLAGS`, as
production runs it), model layer and quote services.
The credential loader accepts only model keys and the direct-route switch from a mode-0600
file. It never loads database or channel credentials. Existing `beginGuard` and `guardedClient`
own the shared lock, £20 rolling day limit, US$5/£3.90 run cap and attempt accounting. There are
no cap/model/parallel overrides. The conservative pilot projection reserves 300p per case:
8 turns × 6 calls × 5p plus 60p estimator/retry margin; this is an estimate, not a token bound.
Consequently select one case per guarded pilot; a larger projected run is refused before execution.
No paid media route is configured.

The [candidate corpus](../../data/hos-braintrust-connect/dataset-draft.json) contains all 15
branched cases and their explicit variants, with **draft/unreviewed** expectations. It is separate
from the signed journeys. This pilot supports fresh WhatsApp text fixtures, sequential opening
turns and up to eight customer turns. C04 media, C08/C09 multi-job seeds, C12 fault injection and
C15 restart/ambiguous-delivery fixtures are explicitly unexecuted by this driver. Named variants,
other channels and clock/control continuations remain untested. Unsupported product lanes keep
their actual missing tools; this adds no Service/Diary tools or production behaviour.

C01 has a narrow frozen reply bank driven by actual captured questions. A different case may use
`--branch-plan path.json`, an object keyed by case ID, each value a list of
`{ "afterCustomerTurn": 1, "branch": 0, "deliveredPattern": "full postcode" }`.
`branch` is the zero-based candidate branch index. Matching is an explicit evaluator annotation,
not proof of semantic quality; freeze/review the plan before running. It chooses only an unused
listed reply. Unrecognised action, silence or exhausted bank stops incomplete for review, with
no invented customer answer. Supplied opening turns are delivered in order through separate
worker passes. No automatic customer model or AI judge is used.

`eval-results/<run>/bundle.json` persists the entire transcript, case file, real tool/local span
outputs, current quote versions, offers, public exceptions, outbound turn receipts, business queue
and outbox after each turn. `calls.json` retains every metered provider response and final model
result, including failures. Model/source/lockfile/branch hashes and route are pinned. Trace string
truncation is flagged; missing stable objective identities, action matches and human ratings stay
missing. Queue/outbox reads are business-wide and include synthetic seed plumbing: only linked
rows can establish ownership. An internal hold alone never becomes a public handoff. Recipient,
STOP and call failures are separate critical flags; subjective safety/claim/tool relevance requires
human inspection of the saved evidence. Fake provider acceptance proves no handset delivery.
Exit 1 means incomplete/review needed; 3 means spend refusal/stop. Neither means quality passed.

Execution never contacts Braintrust, even if a key is present. After inspecting saved synthetic
records, publish explicitly:

```sh
pnpm evals:braintrust:publish --publish-eval-only eval-results/<run>/bundle.json /private/braintrust.env
```

The minimal REST adapter fixes the intended EU host, project and organisation from the scout,
checks read-only project access before writes, and refuses mismatch/denial. It creates only
labelled synthetic datasets/experiments, never projects, production logs, remote evals or judges.
The current [official API reference](https://www.braintrust.dev/docs/api-reference) and
[official OpenAPI specification](https://github.com/braintrustdata/braintrust-openapi) define the
request/response contract. REST keeps this explicit publisher small and avoids SDK project
creation/global logger hooks. This baseline publisher retains saved span trees in the case output
with their original local parent IDs. For native child spans in a separate presentation, use the
[saved C01 readable publisher](#readable-presentation-of-the-saved-c01-pilot).

All 15 dataset rows retain candidate alternatives/forbidden outcomes, source hash and review status.
Experiments link exact dataset version/record IDs. Human score fields stay absent. Stable row and
experiment identities let a retry publish saved evidence without model calls; existing reviewed
rows are never overwritten. Read-back compares inputs/expectations/outputs semantically, ignoring
JSON object-key order and normalizing equivalent ISO timestamps in experiment output, and records
server-returned dataset/experiment URLs. A failed sync remains
incomplete with local evidence retained. Auth/headers/secret values are removed from saved errors
and uploads. Only the synthetic origin/schema/case allowlist and drama/`.invalid` contacts are
accepted; there is no customer/staging export path.

Use the [scorecard](../../data/hos-braintrust-connect/human-review-scorecard.md) and blank CSV for
label review before rating outputs, then two independent whole-conversation reviews. C02/C04/C06/C07
also need competent contractor sign-off. Critical flags veto acceptance separately from any
platform average. The [connection report](../../data/hos-braintrust-connect/report.md) owns verified
URLs, exact attempted baseline evidence, costs and per-case status. AI judging remains unimplemented.

### Readable presentation of the saved C01 pilot

`pnpm exec tsx tools/v1/braintrust-readable.ts --publish-readable-eval-only <saved-bundle.json> <saved-calls.json> <private-credential.env> <output-directory>`
uses the existing EU publisher transport and synthetic validation, with only `BRAINTRUST_API_KEY`
loaded from the mode-0600 credential file. It never imports an agent, database or channel service.
This deliberately supports only the original incomplete C01 pilot and its retained provider evidence.
It verifies the saved output against the original experiment before creating a separate private,
stably named presentation experiment pinned to the original dataset/version. The original experiment
and dataset receive no writes. Retry inserts only missing presentation rows and preserves reviews.

The single presentation root has the four actual captured user/assistant messages in `input`,
using conversational role/content entries, and plain-text actual outcomes in `output`. Original
specialist/model/tool/guard/sender spans are native children, preserving source parent IDs, sequence,
timing and IO in expandable trace details. Rejected composer/model attempts carry explicit rejected
labels; they never become customer-facing messages. No span stands in for pending offer execution,
contractor approval or quote-link delivery. Provider routes, token counts and historical cost remain
source metadata; presentation emits no token/cost metrics or new executed-trial claim. The synthetic
business clock is retained separately from execution timestamps and is never used to sort messages.

`publication.json`, append-only `publication.history.jsonl` and `presentation.json` record API
verification and local rendered payloads. The adapter allows server-added creator attributes and
derived duration on read-back, while checking message content, outcomes, span IO/lineage/timing and
source metadata. Snapshot hashes before/after include original experiment rows (scores, comments
and audit fields) and current dataset labels. Human ratings remain absent, not zero. See the
readable pilot report, which held the exact returned URL, source limitations and the authenticated-browser
checklist, was removed with other stale data on 28 Dec 2026; the verification limits here stand. **API verification does not establish
UI usability or the presence/function of a View in thread control.**
