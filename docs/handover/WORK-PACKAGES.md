# Work packages: Handy OS first release

Twelve packages (WP0 to WP11) mapped onto the existing repository. Each names what exists, what to build, where it lives, what it depends on, and what "done" means in evals or journeys. A journey a package names is a V1 journey (`packages/evals/v1/`), outside the signed manifest (`packages/evals/journeys.signed.json`); the signed journeys are spec assets and are not added to for a package. Package numbers are stable; use them in branch names and pull requests (`wp3/lead-agent-tools`).

## Dependency graph

```
WP0 foundations ──┬──> WP1 channels ──> WP2 call-first ──> WP3 lead agent ──┬──> WP4 gate ──┬──> WP5 quote agent and Flex ──┐
                  │                                                         │               └──> WP6 offers and app ─────────┼──> WP7 customer surfaces
                  ├──> WP8 money                                            └──> WP9 ops console                             │
                  └──> WP11 compliance (must finish before the live trial)                                                   │
WP10 eval harness (parallel with WP0; every later package adds suites to it)                                                 │
```

WP0 and WP10 run in parallel first. WP1 to WP4 are sequential. WP8 and WP11 start after WP0. WP9 starts after WP3. WP5 and WP6 start after WP4; WP7 after both. WP11 gates the live trial.

---

## WP0: Foundations

**Exists.** Event log with database enforcement, outbox, `queue.jobs`, RLS per business, module boundaries, Hono API, worker process, Railway service configs.

**Build.**
- DBOS Transact in `apps/worker`: `dbos` schema in the existing Postgres through `systemDatabasePool`; `applicationVersion` set explicitly under the [worker's workflow-version policy](../../apps/worker/README.md#durable-workflows-dbos-transact); `enablePatching: true`; a first workflow (`case.lifecycle`) that wraps the existing transactional writes as steps.
- `agent.decided` event type in `EVENT_REGISTRY` with the fields in `EVALS.md` section 8.
- `transition(case, toStage, actor, evidence)` in `packages/domain` plus the write in the owning package: validates the target stage against allowed moves before the row and event are written.
- Dead-letter state and max-attempts policy on `queue.jobs`; a list route for the console.
- OpenTelemetry: Node SDK, auto-instrumentation, hand-written `gen_ai.*` spans around every model call and tool execution; Railway receiver for traces; Grafana Cloud or Axiom for logs and metrics; replace `desk/src/trace.ts` and `agents/src/models/traced.ts`.
- Model identifiers updated in `agents/src/models/clients.ts`; `output-schema.ts` replaced with `zodOutputFormat`; `strict: true` on tool definitions; one-hour cache breakpoint on the system prompt and tools; pre-warm on deploy.

**Where.** `apps/worker`, `packages/db`, `packages/contracts`, `packages/domain`, `packages/agents/src/models`, `deploy/railway`.

**Depends on.** Nothing.

**Done when.** `pnpm check` green; a DBOS workflow survives a worker restart mid-step in a test; the signed journeys pass on the new model identifiers; an exported span for one full turn carries token usage and `business_id` in a test, and is seen in Railway after the first staging deploy (a deploy checklist item in `docs/staging.md`); a job that fails max attempts appears in the dead-letter list.

---

## WP1: Channels and router

**Exists.** Twilio WhatsApp, SMS and voice webhooks with signature checks; Resend inbound; webform; router with nets R1 to R13 and a lane registry; sender identities; window state and approved templates.

**Build.**
- A case router in front of the desk, on Haiku 5.5, with GA structured output `{intent, case_id?, urgency, confidence, entities}`; the full intent taxonomy from the design proposal (`new_enquiry`, `quote_followup`, `booked_job`, `post_job`, `complaint`, `handyman_ops`, `recruitment`, `supplier_or_spam`, `unclear`) as a closed vocabulary in `packages/contracts`.
- Deterministic pre-filters before the model: known handyman and supplier numbers, system SMS patterns, bounce headers, webform bot check.
- Case attachment rules: contact plus recency plus content; one open case attaches; several disambiguate by content; still ambiguous is held for Ben until WP3 sends the fixed which-job question.
- Escalation rule: low confidence, `complaint`, safety or legal content, and urgency go to Ben's queue before any reply beyond an acknowledgement.
- SMS and email inbound get one holding reply from a fixed template ("Thanks, we handle enquiries on WhatsApp at <number>; your message is with the team", which promises no reply, under the 18 Sep 2026 ruling that no desk line promises to come back) and land in Ben's queue; neither is a conversational channel in this release. The approved-template rule for outbound SMS is built in WP2.

- The existing lane router (`packages/agents/src/router.ts`, the desk's router inside one conversation, nets R1 to R13) split into `router/` by net, behaviour unchanged.

**Where.** `packages/agents/src/router/` (the case router in `router/case/`, the lane router split by net), `packages/comms`, `packages/desk`, `packages/contracts`.

**Depends on.** WP0 (structured outputs), WP10 (router fixtures).

**Done when.** Router suite: no regression per intent; recall 100% on the regression set for the `complaint` intent and for cases labelled `urgency != none`; pre-filter unit tests; V1 journeys `packages/evals/v1/fresh-enquiry-attaches-and-opens-a-case.json` and `packages/evals/v1/urgent-enquiry-to-ben-first.json` green.

---

## WP2: Call-first flow

**Exists.** Call bridge TwiML through the business number; voice, recording and bridge webhooks; Deepgram adapter route; Twilio call command on the API.

**Build.**
- Call-task eligibility follows the [worker guide](../../apps/worker/README.md#the-call-first-flow-wp2); context and deadlines follow the [scheduling guide](../../packages/scheduling/README.md). Offers follow the [product call policy](../../README.md#notification-and-message-tone).
- Operative-first bridge: `calls.create` to Ben from the pool number (until WP6 builds the pool, a configured pool setting with a stable number per job) with `machineDetection`; whisper TwiML (`<Gather numDigits="1">` with job, customer, area, recording notice; press 1 to connect); `<Dial callerId="pool" record="record-from-answer-dual" recordingStatusCallback action="/after-dial">` the customer after a `<Say>` recording notice. On an inbound call, `DialCallStatus` no-answer or busy records the caller's voicemail; on Ben's bridge a customer no-answer sends the missed-call template.
- Recording callback: fetch dual-channel audio, Deepgram Nova-3 batch with `en-GB`, diarisation and keyterms, extraction step into the case file (facts only), `call.ended` event, template message to open the WhatsApp window.
- Template-first contact for web-form leads: outbound SMS is allowed only for approved templates when the number is not on WhatsApp (line type checked first, PRD requirement 4), so a web-form lead with no WhatsApp history gets an approved template rather than SMS free text.
- Missed inbound calls: voicemail, same transcript path, utility template naming the call (proposed as `missed_call_utility_v1` and `ben_missed_you_v1`; each sends only once approved in Twilio Content and by Meta and configured in `comms.approved_templates`); Lookup line type first, and an SMS template only when the number is not on WhatsApp (PRD requirement 4).

**Where.** `packages/comms/src/call-bridge.ts` and neighbours, `apps/api/src/webhooks.ts`, `packages/desk`, `packages/agents/src/tools`.

**Depends on.** WP0, WP1.

**Done when.** V1 journey "call-first lead reaches chat scoping with a seeded brief" (in `packages/evals/v1/`, outside the signed catalogue) green with recorded Twilio and Deepgram fixtures, including a timing assertion that the brief is seeded and the template sent within two minutes of `call.ended` (simulated clock); the transcript-to-brief extraction has its own scoping fixtures in WP10; the recording notice is present in every bridged call test.

---

## WP3: Lead agent

**Exists.** Desk pipeline (route, stop, fixed lines, gather, call offer, compose, guard, send, record); scoping specialist with read-only MCP tools; composer; eleven guards; held-for-human on double failure; exceptions queue.

**Build.**
- Turn loop extracted from `desk.ts` into `packages/agents/src/turn/`: load case, bounded tool loop (tool-call budget per turn), one reply, gate, persist, exit. State-scoped instruction blocks and tool mounting read from a `state_config` table.
- Typed tools with guards in `packages/agents/src/tools/`: `update_brief`, `analyse_media`, `offer_call`, `business_facts` (facts file in the repo with an eval set), `send_message` (window and daily caps), `transition` (via WP0), `read_quote` and `read_case_notes` (contact identity), `record_response`, `propose_slots` (diary-backed only), `flag_human`, `escalate`. No price tool exists. Each guard refuses with a reason the agent receives.
- `human_holds_thread` flag with `human.took_thread` and `human.released_thread` events; the agent is muted while set.
- Nudge schedule as DBOS sleeps with cancellation on reply; question budget enforced in code.
- Which-job question: when case attachment is still ambiguous after content (WP1), the desk sends a fixed question asking which job the message is about, instead of holding the turn for Ben.
- Side intents inside a turn: FAQ, pricing (no number, policy answer), availability (diary tool only), out-of-scope service (close as `not_serviceable` at approve level), new job (second case), complaint (acknowledge and escalate).
- Decision log write (`agent.decided`) on every turn with rationale and autonomy level.
- Stage vocabulary: `transition` (WP0) validates against `JOB_STAGES`; add `chat_scoping` and `not_serviceable` to it (EVALS.md section 3 and PRD section 8 name them), separate from the desk's conversation stages in `packages/desk/src/case-file.ts`.
- State whether the turn loop absorbs the desk's lane router (WP1 split it by net) or keeps it in front of the turn.

**Where.** `packages/agents/src/desk.ts` (split into `turn/` and `tools/`), `packages/desk`, `packages/contracts` (tool vocabulary).

**Depends on.** WP0, WP1, WP2, WP10 (scoping and N+1 fixtures).

**Done when.** Scoping suite: zero invented fields, required-field recall at or above baseline, pass^3; N+1 regression near 100%; adversarial suite 100% for the lead-agent scenarios; journeys "scoping to gate pass" and "customer asks about a sent quote" green; a muted agent sends nothing in the takeover journey.

---

## WP4: Gate and taxonomy

**Exists.** Scoping readiness tool; case file with revision lock.

**Build.**
- Category taxonomy as a versioned file in the repo: the first ten job categories, required fields per category, evidence type per field (photo, measurement, answer), confidence threshold per field. Written with Ben (open question in `PRD.md`).
- Gate function in `packages/domain`: pass when required fields meet thresholds or Ben marks scoped; question budget starts at five; exhaustion handling follows the [product scoping policy](../../README.md#notification-and-message-tone).
- Quoter feedback: high-impact `open_questions` from WP5 reopen the gate with only those fields remaining.
- Gate precision metric computed from the decision log and quote edits.

**Where.** `packages/domain`, `packages/contracts`, `packages/desk`, `packages/evals/fixtures/gate`.

**Depends on.** WP3.

**Done when.** Gate suite precision at or above baseline per category; taxonomy file validated by a test that every category has at least one fixture; journey "gate reopens on quoter questions" green.

---

## WP5: Quote agent and Flex

**Exists.** Quoting specialist (runs when a drafter is handed in); pricing engine, quote versions, price writer, quote links; availability resolver; routed-day reorder.

**Build.**
- Quote agent as a single structured-generation step with tools `rate_card`, `materials_catalogue`, `similar_past_quotes`, `prior_attempt`, `suggest_slots`; output: lines with time, materials, per-line confidence, `open_questions` with impact, plain-English explanation, Flex date options. Never invents a catalogue item; returns an open question instead.
- Quote model changes: per-line status (`proposed`, `approved_by_handyman`, `accepted`, `declined`), versioning with a diff, `approved_by` required before send; prices written only through the existing price writer from the handyman's profile rates.
- VROOM sidecar on Railway (new service config `deploy/railway/vroom.json`; own Dockerfile from v1.15 with `vroom-express`, private network); `suggest_slots(handyman, address, tier)` returns candidate days with a route reason; travel matrix from OSRM or Google Route Matrix.
- Flex tiers and discount rules as config (Pick a Day, Flex, Relax; open question for values); discount applied deterministically by the price writer, never by the model.

**Where.** `packages/agents/src/quoting-specialist.ts` (split), `packages/quoting`, `packages/scheduling`, `packages/orchestration/src/day.ts`, `deploy/railway/vroom.json` (new).

**Depends on.** WP4, WP10 (quote fixtures).

**Done when.** Quote suite: zero invented catalogue items, total-within-tolerance at or above baseline, pass^3; journey "draft quote with Flex dates reaches the handyman" green with a recorded VROOM response; a v2 quote carries a diff in the journey "handyman clarifies and redraft".

---

## WP6: Offers, masking and the handyman app

**Exists.** Matcher, ranked offer chain (one open offer per job, next handyman then operator), assignments, handyman routes for work, day, messages, offers and quote approval; the contractor app is the web app and stays so in this release (PRD requirement 29).

**Build.**
- Matcher inputs: skills, territory (base plus radius), diary capacity from the resolver, route density from VROOM, rating, fairness rotation; sequential offers with 30-minute expiry in working hours as DBOS sleeps; three expiries escalate to Ben.
- Offer pack: brief, media, call summary, draft quote, suggested days with route reason; accept takes the job lock; a second accept is refused with a reason.
- Quote editor constraints: time per line and materials editable; rates and markup read-only from the profile; approval records `approved_by`.
- Masked numbers: `masked_session` table (job, pool number, customer, handyman, expiry, state) with uniqueness on (pool number, participant) while open; UK mobile number pool from Twilio with the regulatory bundle; inbound calls and SMS to a pool number look up the pair and bridge or relay from the pool number; STOP passthrough logged on the contact; all messages recorded on the case.
- App surfaces: offers, quote editor, messages (masked), diary with holds and route, job start and completion with photos, earnings with weekly statement.

**Where.** `packages/orchestration`, `packages/comms`, `packages/quoting`, `packages/db` (new table with guard migration), `apps/api`, `apps/web` (contractor app).

**Depends on.** WP4; WP5 for route density and Flex (can start with straight-line density).

**Done when.** Journeys "sequential offers with expiry", "third expiry reaches Ben", "handyman edits times and materials only", "masked call and message land on the case" green; adversarial case "personal number requested" refuses; the iPhone e2e covers the quote editor.

---

## WP7: Customer surfaces

**Exists.** Customer quote page with book-and-pay through Stripe; quote links; price locks.

**Build.**
- Per-line approve and decline on the quote page; approved lines form the job; the plain-English explanation leads the page.
- Date choice: Pick a Day, Flex, Relax with discounts from config; soft hold on choice, confirmed on deposit.
- Job status page: approved, booked, on the way, complete; a "message us" action that opens the business WhatsApp thread through the ordinary gate (masking is for handyman-to-customer contact only).

**Where.** `apps/api/src/quote-page.ts`, `apps/web`, `packages/quoting`, `packages/scheduling`.

**Depends on.** WP5, WP6.

**Done when.** Journeys "customer accepts two of three lines and pays a deposit" and "customer picks Flex and the hold confirms" green; the iPhone e2e covers per-line approval.

---

## WP8: Money

**Exists.** Double-entry ledger, invoices, Stripe card payments and refunds, payouts recorded as manual bank transfer, contractor tax profiles and self-billing agreements tables. Pay tiers are not built (`packages/domain` holds a default pay rule only).

**Build.**
- CIS: verification record per handyman (UTR, status, rate 20/30/0, verified date) as append-only history, the tax profile holding the standing the latest record sets; payout calculation keeping labour apart from materials, so the deduction is worked on labour only; deduction statement generation within 14 days of the tax month, monthly return export.
- Bank API adapter for the chosen provider (open question: Revolut, Wise or Modulr) behind the existing `sendPayout` seam; weekly run as a DBOS scheduled workflow (until it moves onto the engine, a `payout.weekly_run` queue job that enqueues the next week); reconciliation to the ledger; statement in the app.
- Deposit on acceptance and balance on completion through the existing Stripe flow; refunds only from the console.

**Where.** `packages/money`, `apps/worker`, `apps/api`, `apps/web`.

**Depends on.** WP0; the bank provider choice and the tax adviser's confirmation before go-live.

**Done when.** Journeys "weekly payout run reconciles to the ledger" and "deduction statement issued" green with a recorded bank API; ledger invariants unchanged; no payout without a verification record in a test.

---

## WP9: Ops console

**Exists.** Ben's desk with the 8am brief, exceptions queue with resolve and reassign, held-message decisions, founder view.

**Build.**
- Exceptions queue extended: escalations, expired offer chains, failed payments, complaints, anomaly breaks; one-tap takeover and release (`human.took_thread`, `human.released_thread`); refund and payout-reversal actions with a recorded reason, posting through the ledger.
- Eval view: last nightly run per suite, pass rate and trend over ten runs, read from the Langfuse export.
- Autonomy ladder view: per action, level, agreement rate, approval time, edit rate, per segment, promote and demote; demotion automatic on a regression.
- Review capture: after-the-fact tagging of threads (Ben's first 50) writing verdicts to the decision log.
- Metrics: time to quote sent, callback time, gate precision, unedited-send rate, offer acceptance, quote-to-booking, messages per case, exceptions per week.
- Config editors or at least viewers: taxonomy, facts file, templates, discount tiers, state config.

**Where.** `apps/web`, `apps/api`, `packages/desk`.

**Depends on.** WP0 (decision log), WP3.

**Done when.** Journey "Ben takes a thread, the agent is muted, Ben releases it" green; ladder promotion is a query over the decision log with a test; metrics match the event log in a reconciliation test.

---

## WP10: Eval harness

**Exists.** Signed journeys, rulings reader, spend guard, scripted player, live quality runner, Braintrust publish scripts.

**Build.** Everything in `EVALS.md` section 10, in that order: fixture schemas and graders with unit tests; router and scoping suites with invented fixtures and recorded tools; Promptfoo PR gate in CI; N+1 harness; adversarial set; quote graders; Langfuse nightly export; decision-log review capture; pre-production baselines in `baselines.json`, replaced after 100 production cases; simulator validation after 20 reviewed threads. Retire the Braintrust publish scripts in `tools/v1` once the Langfuse export is live.

**Where.** `packages/evals`, `.github/workflows/ci.yml`, `tools/v1`.

**Depends on.** Nothing to start; WP0 for the decision log.

**Done when.** CI runs the PR gate on every pull request with deterministic graders; nightly runs write to Langfuse once the Langfuse project and processor agreement exist (PRD section 11); a fixture added from a reviewed production thread passes the compliance pipeline test; every other package's "done when" has the suites it names.

---

## WP11: Compliance

**Exists.** Empty `packages/compliance`; data-protection rules in `AGENTS.md`; staging allowlists.

**Build.**
- Retention: periods for recordings, media, transcripts, fixtures; scheduled removal of the personal content of the rows the events point at (redacted in place, with an event each) and deletion of their stored files; events untouched.
- Erasure: a request deletes or pseudonymises the subject's rows and media, leaves the event log, records the action.
- Pseudonymisation pipeline for production-derived fixtures (phone, name, address, email, photo metadata; free-text review step), writing to the private fixture store outside git.
- Consent flags: service contact and marketing separate; STOP handling; recorded-call notice text as config.
- DPIA entries for recordings, media, the decision log and the eval pipeline; processor register listing every processor (see `docs/compliance/processors.md`) with training prohibitions.

**Where.** `packages/compliance`, `packages/db`, `docs/`.

**Depends on.** WP0.

**Done when.** Retention and erasure journeys green; a production-derived fixture cannot enter the private fixture store without passing the pipeline test, and `packages/evals/fixtures` holds only invented and simulated fixtures; the DPIA and processor register exist in `docs/` and are reviewed before the live trial.
