# @handy-os/desk

The conversation record, and everything that keeps a reply safe without calling a model.

| Here                                         | What it is                                                                                                                                            |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/case-file.ts`                           | The conversation: one per job, never per channel, with every party on it. Turns, facts with their source, the ask ledger, held items, the flag record |
| `src/store.ts`                               | Where conversations live in process: the store interface, and the in-memory store the tests and the stub door use                                     |
| `src/database-store.ts`                      | Where conversations live for good: one `case_files` row each, saved whole under a revision, and the job an enquiry opens                              |
| `src/exceptions.ts`                          | Ben's one exceptions queue: `raiseException`, resolve and reassign, ranked by urgency and age                                                         |
| `src/lexicon.ts`, `src/lane-matchers.ts`     | The deterministic readings: the belts under the router, what a sentence asks or promises, postcodes, the matchers of lanes not built yet              |
| `src/guards.ts`                              | The eleven guards every reply passes before it may be sent (`GUARD_NAMES`), and who may release a held item                                           |
| `src/internal-strings.ts`                    | The census of every string the desk mints for itself, which the disclosure guard refuses in a reply                                                   |
| `src/fixed-lines.ts`, `src/hold-reasons.ts`  | The business's default lines and reviewed knowledge-base overrides, and the vocabulary of why an item is held                                         |
| `src/safety-lines.ts`                        | The fixed safety lines and their guard allowances (ruling 256)                                                                                        |
| `src/render.ts`, `src/sms.ts`                | How one reply is laid out for WhatsApp, SMS and email, and what the desk reads of the channel and its window                                          |
| `src/call-offer.ts`                          | The call offer: who is offered a call, when, what an answer to it means, and its one nudge (rulings 250, 258, 259)                                    |
| `src/person-reply.ts`                        | A person's own words to a customer: the operator's, and the assigned handyman's with the desk's full checks (ruling 262)                              |
| `src/knowledge-base.ts`                      | The knowledge base Ben edits: entries, their versions, sign-off by topic, the fact check, and the approved words the agents read (ruling 267)         |
| `src/route-types.ts`, `src/lane-registry.ts` | The router's vocabulary as the record stores it, and which lane answers which intent                                                                  |

Tracing now belongs to [@handy-os/telemetry](../telemetry/README.md).

`restrictedScopeReview` in `src/requests.ts` excludes recognized contact-only amendments to a
quote, job or booking from scope review, including “Please update the quote with my new phone
number.” Qualified contact fields and whole-clause value checks distinguish these from changes to
the work; a bare “number” is not a contact field. Name values accept lowercase, accented letters,
apostrophes and hyphens after a name field, subject to the work-word checks. A sentence with mixed
contact and work amendments retains its scope-review evidence rather than dropping its contact
clause. The [classifier regressions](src/requests.test.ts) own the wording examples; the
[quote writer contract](../quoting/README.md#the-rules) owns the consequences of scope review.

`transitionJobStage` in `src/transition.ts` owns stage writes, validating moves through
`@handy-os/domain` before writing the row and `job.stage_changed` in the caller's transaction.
[Transition tests](src/transition.test.ts) prove refusals leave no write and retries are idempotent;
[domain tests](../domain/src/transition.test.ts) prove the allowed moves and terminal stages.
A move to an ended stage also closes the job's price check card (`quote_review`), which has no Close
of its own ([API closure approval tests](../../apps/api/src/closure-approval.test.ts)).
`src/decision-log.ts` records decisions and human reviews through the event path, with each
decision's one-line rationale in its own erasable `decision_rationales` row that the event names by
`decisionId`; `readDecisionLog` joins them back together, with the rationale null once erased.
[decision-log tests](src/decision-log.test.ts) prove validation, retry handling, the join and business isolation.
`src/gate.ts` puts the gate on that log (WP4): `recordGateDecision` records a verdict as
`gate.pass` or `gate.fail` by the lead agent and a quoter reopen as `gate.reopen` by the quote agent,
with ids and short identifiers only (category, taxonomy version, reason, next step, the reopened
keys). `readGatePrecision` reads the decision and quote records for the
[gate precision rules](../domain/README.md#gate-precision-srcgate-precisionts). [Gate tests](src/gate.test.ts) ("gate reopens on quoter questions")
prove the pass, reopen, fail and pass sequence on the log, that only the quoter's field remains,
and the metric's pending, reopened and minor-edit counts. The lead agent's turn records each pass
and reopen. `reopenCaseGate` puts a reopen on the conversation (the quoter's fields, the draft that
asked, the case back at scoping), and `closeCaseGateReopen` takes it off once the redraft from the
answers is drafted. The journey `gate-reopens-on-quoter-questions` proves it end to end.

Ben marking a case scoped is the gate's second pass (PRD.md section 6, requirement 12).
`markCaseScoped` (the `deskMarkScoped` route) puts the mark on the conversation with a
`casefile.marked_scoped` event and queues `case.scoped`. It refuses a case past scoping and one
without its job type and location, which ready needs. The worker then runs the lead agent's turn
with the trigger `scoped` and no new customer message: the gate passes with the reason
`ben_marked_scoped`, the case moves to ready and the draft starts. If drafting does not reopen the
gate, the customer is told the quote will follow. While a person holds the thread, or the customer
has asked us to stop, that turn sends nothing and the mark waits for the next turn. A quoter reopen
takes the mark off, and Ben may mark
the case again. Once the mark clears, the same turn can ask the reopened questions instead of
promising a quote; its send key retains the original mark's timestamp so a later mark can send again.
The journey `ben-marks-case-scoped` proves progression with scripted model rounds, not live model
accuracy. `apps/api/src/ops/mark-scoped.test.ts` covers fresh events and queue keys after a reopen;
`packages/agents/src/turn/desk-turn.test.ts` covers reopened questions and distinct scoped send keys.

The reopen records both the fact count and the thread message count. The
[domain gate guide](../domain/README.md#the-scoping-gate-srcgatets) owns the evidence boundary and
open-answer exception. The lead's brief writer and gate reader enforce these rules, and `reopenAnswers` passes
the fresh answers to the redraft using the brief's field names (including stored `location` as
`postcode` and `brief_note:` keys). Regression coverage is in
`packages/agents/src/turn/desk-case.test.ts` and `packages/agents/src/turn/desk-turn.test.ts`.

Nothing here sends a message or reads a diary. It keeps the conversation record (the `case_files`
row), projects confirmed enquiry facts into the service property and job through
`src/enquiry-projection.ts`, and keeps Ben's exceptions queue (the `exceptions` table:
`raiseException` in `src/exceptions.ts`). A message leaves only through the outbound gate
(`@handy-os/comms`); the model layer, the router, the specialists and the turn loop that use this
package are `@handy-os/agents`, and the worker that hands a turn to the desk is `apps/worker`.

## The knowledge base

`src/knowledge-base.ts` keeps the business's answers about itself (rulings 11, 168, 182, 184, 267) in
`knowledge_base_entries` and `knowledge_base_versions`. An entry answers one question in its topic
(`kbSigner` in @handy-os/contracts: any admin signs an ordinary topic, Ben a reserved one,
rulings 140, 226, 249; the `are_you_a_bot` entry requires the founder, D7). A new entry is a draft.
New words for an approved entry are a new draft beside the approved ones, which the agents keep
reading until the draft is approved; the
old words are then superseded and kept. An approval names the draft it read, so words rewritten
since are not approved unseen. A seeded draft needs its facts checked first (`factCheck`), and the
topic is fixed once an entry has been approved. A retired entry reaches no agent. `approvedKnowledge`
is all an agent is ever handed. The bot line is included only when its approved version has a
founder-signing event; the Settings page derives its signed status from this same reader.
The events carry ids and state, never the question or the words.

Words never type a value the business acts on: they name it as a `{token}` (`KB_TOKENS`:
`{office_hours}`, `{reschedule_terms}`, `{reissue_uplift}`, `{insurance_cover}`, `{area_summary}`,
`{cancellation_terms}`), filled in from its current value whenever the words are read
(`knowledgeTokenValues`: the desk's hours, the date-change fee constants, the reissue uplift, the
insurance policy setting while it is current, the service area (`area.coverage`, in words by
`areaSummaryWords`; Nottingham and Derby, `DEFAULT_SERVICE_AREAS`, until the business sets its areas) and the cancellation terms
(`policy.cancellation`, in words by `cancellationWords`; the captain's terms until set). Both are read
in `business-policy.ts` (`business-policy.test.ts`). An entry naming a token with no value, such as the insurance entry before the policy is set
or after it lapses, reaches no agent; an unknown token is refused when the words are written.
"Lapses" is judged on the day `approvedKnowledge` is handed: each agent's reader (the desk's, the
lead agent's, the quote agent's and Ben's manual draft's) passes its own injected clock, so a
replayed day is told the policy current on that day, whatever the computer's date.

The repository's seed (`knowledge-base-seed.json` in @handy-os/contracts) holds entries from the
business facts the rulings record and the old website's public copy, never past conversations.
Entries with `approvedBy` load as approved; the others remain drafts needing a fact check.
Checked seed entries pass through `markKnowledgeFactChecked` before `approveKnowledgeEntry`
when the service loader adds them. `loadKnowledgeBaseSeed` adds each key once, with the payment
upgrade exception documented in [the payment fact check](../../docs/payment-terms-fact-check.md#existing-bench-entry),
and retires a held key the seed no longer carries (`fixed_price_cover`, dropped with the Fixed-price guarantee).
The [money guide](../money/README.md#the-rules) owns the deposit terms.
The worker loads the seed with the state config, and the dev seed writes the same rows. Ben
works it on the desk's Knowledge base page (`/desk/knowledge`, routes in
[`apps/api/src/ops/knowledge.ts`](../../apps/api/src/ops/knowledge.ts)). Proved by
[`knowledge-base.test.ts`](src/knowledge-base.test.ts).

An unanswered business question becomes a draft on this same Knowledge base page, with the
customer’s question and empty answer words (`recordKnowledgeGap`, ruling 277). An existing
non-retired question is not added again. This records a knowledge gap without holding the
conversation for Ben; he writes and approves the answer through the normal entry workflow.

Not here yet: the inbox. Contact ownership is held by
`@handy-os/comms`; see the [product guide](../comms/README.md#handyman-messages-and-calls).

The [communication recovery guide](../../docs/comms-recovery.md) owns recovery producers,
dispositions, diagnostic retention and erasure, and migration/rollback requirements.

## Escalations, failed payments, anomalies and refund reasons

WP9 adds three kinds to Ben's queue (PRD.md section 6 requirement 26), each through its own raise
helper in `src/exceptions.ts`, with ids, closed words and pence only on the card:

- `escalation` (`raiseEscalation`): a message the case router sent to Ben first. The case file's
  `router_escalation:` hold becomes this card rather than a communication recovery, ranked by the
  escalation with the most at stake (safety and urgent at 95, legal and complaint at 88, low
  confidence at 85); the desk releasing the hold closes it. Proved by `src/exceptions.test.ts` ("ranks
  an escalation by what is at stake…") and `apps/worker/src/case-routing.test.ts` ("an escalated
  message gets the acknowledgement alone, and Ben's card…"). What the lead hands to Ben itself
  (`to ben, complaint: …`) is the same card, and a hand-over filed under another word whose note
  names a complaint, a refund or a safety matter is ranked as that (`escalationsInHold`; a refund
  asked for in chat is a complaint for Ben to weigh). A generic held-message card raised for the
  item earlier is closed when the escalation card is raised, the item staying held: one card a
  matter. Proved by `src/exceptions.test.ts` ("reads a complaint, a refund or a safety matter…",
  "replaces a generic held-message card…").
- A call the router sent to Ben first (`held:router_escalation:<turn>`, raised by the worker for a
  complaint or legal voicemail, or such a call their handyman took) closes itself
  once a person has picked it up: the office's next connected call with the customer
  (`clearCallCardsOnConnect`, which the bridge calls only for a call that lasted
  `call.min_talk_seconds` of talk, judged when it ends) or a message someone at the desk writes to
  them (`clearCallCardsOnPersonReply`, called by the outbound gate). Proved by
  `src/call-cards.test.ts` and `packages/comms/src/inbound-call.test.ts` ("closes a call the router
  sent to Ben on the same rule…").
- `payment_failed` (`raisePaymentFailed`, `clearPaymentFailed`): a customer's deposit or balance
  failed after the checkout took it; one card per job and stage, cleared when a payment of that stage
  goes through. Proved by `src/exceptions.test.ts` and `apps/api/src/quote-page.test.ts` ("gives the
  date back when the payment fails…").
- `anomaly` (`raiseAnomaly`): a rule over the job's money broke (`ANOMALY_CHECKS`). The checks run in
  `@handy-os/money` (`checkJobMoney`).

Refund authority uses the business limit read by [`readRefundLimit`](src/refund-limit.ts).
It compares the requested amount plus earlier refunds on the job with that limit; above it, the
founder decides. A refund raised by cancelling a job (`raiseRefund` with `guarantee`, its context
`guarantee: true`) is Ben's at any amount: it gives back only what the customer paid
([cancelling a job](../orchestration/README.md#cancelling-a-job)). The reader owns the default and valid range. Owners and admins can change it
through the [founder settings preview](../../apps/web/README.md#founder-settings).

Every refund closed as `refunded` records why on `exception.resolved` (`refundReason`, one of
`REFUND_REASONS`): the reason Ben names, or else the card's own (a complaint's is `complaint`; a
refund card was raised with one, `customer_request` when the conversation raised it). The attempt,
its reason and its amount are recorded before the provider is called, twice: as the card's refund
claim (`refund_claim`, `REFUND_CLAIM`), with the provider references of the payments it asks from,
and as `refundAttempt` in the card's context (`REFUND_ATTEMPT`, without them), which a release from
before the claim reads and writes. Pending retries and both synchronous and webhook completion use
the first reason recorded for that attempt, in either place, and that release sees this one's attempt
out, with its reason. A retry asks from exactly the payments its claim names, never those the job
holds now (`refundOut`). An attempt that release recorded has no claim and names no payments, so a
press here asks the provider nothing under it and the card stays open with its reason, for that
release or the provider's word on it to settle (`apps/api/src/held-payment.test.ts`, "a refund while
a release from before the refund claim still runs"). A first send, and a lookup of a pending one,
read every paid payment of the job as it holds them at that read. Whether it spent a held payment is read from the
provider, not from these (`askRefundDraws` in
`@handy-os/orchestration`, proved by `apps/api/src/held-payment.test.ts`). No refusal noted in
this release moves the card to a new attempt: a refund not shown to be refused whole is noted as
`REFUND_PENDING`, and a whole refusal, or another reason (`EARLIER_REFUND_OUTSTANDING`), as a change of
the card's context, never as a failure `refundFailures` counts (`src/refund-attempts.test.ts`, "keeps the
card on its attempt key"). The one counted failure is `REFUND_PARTIAL`: a guarantee refund settled as
made in part, whose part is posted in the same transaction, moves to a new key for the rest, and the
database allows that move only past a refund settled so. A release from before this one moved it after a refusal; the database now
refuses that write (migration `0209_refund_key_fence`, `docs/deploy.md`), and nothing is sent under a key
it moved to before the fence while a key before it (`pastRefundAttemptKeys`) holds a part made or not yet
settled; and the database refuses a send under a key moved past one with an effect row unless its
claim read the earlier keys first, as only this release's does. A card whose refund is out closes only
as refunded, for that amount. One the provider refused whole (`refundRefused`, read from the current
attempt's effect, never from an earlier attempt's reason) closes only as handled another way
(`cleared`), which sends, reads and records no money; `refundOutstandingOnJob` then holds the job's
other refunds with `EARLIER_REFUND_HANDLED`, since what went back is not in the books (rule H15). While
refunds are paused for an update (`refundsPaused`, `@handy-os/db`), a press and that close write
nothing. Proved by
`apps/api/src/quote-page.test.ts` ("keeps the first refund reason…"),
`src/exceptions.test.ts` ("records why a refund was given…") and `apps/api/src/routes.test.ts`.

### A quote frozen by a change held for a person

A `scope_changed:` item held on a job whose customer has been sent a price hides that quote from her
page and stops its checkout (`hasPendingQuoteInput`) until the item is released. Its card is never a
generic held message: `raiseConversationHolds` raises it as `quote_frozen` ("Quote frozen: customer
waiting to book" on Ben's desk), urgency 80, above ordinary held messages (60) and money to reconcile
(70 to 75) and below complaints and safety, one open card a job. It is the same recovery card
underneath, so Ben reads, answers and closes it as any other, and it clears by itself when the item
is released. The quote opens again once no change is held. A person's close of the card also releases
every other change held on the job that never had a card of its own (`changesFrozenWith`), and the
card lists them first; a complaint, an escalation or a proposal waiting for approval stays held. Most such changes never reach him: the worker
re-prices them itself ([the quoting guide](../quoting/README.md#a-change-to-the-work-re-prices-itself)).
`hasPendingQuoteInput` takes the turns the desk is answering now (`answering`) so the desk can read
where the link will stand once its reply has gone; a held turn still counts. A message no
conversation of the job ever carried (a STOP the channel layer took and answered with silence) is
answered by position like any other: once we have replied to a later message of the same conversation
(which happens only after the stop is lifted), it no longer hides the quote. Before 24 Nov 2026 it hid the quote for good. Proved by
`packages/quoting/src/picks.test.ts`.

## Fresh-enquiry projection

`projectEnquiry` records the confirmed full postcode, property link and intake work through
`withBusiness` and `appendEvent` before pricing queues an offer. A postcode-only property is
provisional for that enquiry; a confirmed full address can share an existing property. A corrected
door retains known postcode coordinates only within the same postcode. Unknown placement cannot
be matched and goes to Ben; the worker's local postcode directory is configured in
[deployment](../../docs/deploy.md).

A volunteered `service_address` fact supplies line 1, optional line 2, town and postcode. No door
is inferred from a postcode, and projection adds no pre-quote address or access question.
A full postcode (`jobPostcodeOf`) is all that checkout and the deposit invoice need.
`serviceAddressOf` is the shared full-address check for the final invoice and setting off for a visit.

A job paid with only a postcode asks for the address on its booked page. The payment also queues one
message with the booking link two hours later, held to contact hours (`booking.address_ask`), and a
watch (`booking.address_check`) that puts a card on Ben's queue (`address_missing`) from 8am the day
before the visit, or at once on Priority
([`service-address.ts`](../orchestration/src/service-address.ts)). An address the page refuses for
being outside the quoted area is `address_outside_quote`, also Ben's; the price is never changed
there. Saving an address clears both cards.

The shared API job read uses the current quote for projected titles, scope lines, materials
(including unit costs) and pre-booking duration. Intake detail is matched by `lineId` to the
quote's `lineKey`, so renamed work retains its detail and removed work disappears. The
[projection tests](src/enquiry-projection.test.ts) and
[job-pack view tests](../../apps/api/src/views/enquiry-pack.test.ts) cover these boundaries.

Most of this package was lifted from `handyservices-app`. What came from where, what changed, and
the classification pass are in [`docs/desk-lift-provenance.md`](../../docs/desk-lift-provenance.md).

## A quote started from the desk

Ben quotes someone who has not written in, or starts a new job for a past customer, through
`startDeskQuote` (`src/quote-start.ts`), which requires `approvals.decide`. One number is one person:
a number already held opens its holder, and where they have a job that can still be quoted the answer
is those jobs, with nothing new made. Someone new is recorded by name, number and full postcode; a
past customer keeps their last job's own home unless Ben types another postcode. A tenant's home is
not carried over, and a team member is refused. The [service area](#business-service-area) is asked
before anything is written, and staging records no new number outside its allowlist.

The job opens as an untitled enquiry at that postcode and is named after Ben's lines when he prices
it (`titleUntitledJob`). No conversation or case file is made and nothing is sent. The job is marked
`startedAtDesk`, so until it has a case file the person's first message or call is read against it
(`deskStartedJobsOf` in `@handy-os/comms`) and joins it instead of opening another.

## Thread takeover

`ThreadHolds` (`src/thread-hold.ts`) is the seam Ben's one-tap takeover and release go through
(PRD.md requirement 11, non-negotiable 7; WP9). While a person holds a thread the agent is muted:
the desk composes nothing and the gate sends nothing automated, and the person's own reply still
goes. Released, the thread goes back to the assigned handyman when the customer has a live job
with a lead, otherwise to the desk. The implementation in use is `conversationThreadHolds` in
`@handy-os/comms`, over the conversation's control `human`; WP3's `human_holds_thread` flag and
`human.took_thread` / `human.released_thread` events replace it behind the same interface.

Proved by the journey
[ben-takes-thread-agent-muted-releases](../../packages/evals/v1/ben-takes-thread-agent-muted-releases.json)
(played by `apps/worker/src/v1-journeys.test.ts`) and `apps/api/src/ops/threads.test.ts`.

## The autonomy ladder and Ben's review

`src/ladder.ts` is the autonomy ladder (PRD.md requirement 27 and section 8; EVALS.md sections 5
and 8). `readLadderDecisions` is the query over the decision log: every `agent.decided` on a case
with its latest `agent.decision_reviewed` and its segment (the decision's `category` argument, else
the job's first quote line). The rates and the promotion rule are `@handy-os/domain`'s
(`src/ladder.ts` there), the same functions the eval harness re-exports. Levels live in `settings`
(`autonomy.level:<action>:<segment or *>`), written with `setting.changed` and
`autonomy.level_changed`; unset, the recorded level is `LAUNCH_AUTONOMY` (@handy-os/contracts).
An explicitly recorded global level caps every segment at the lower level; without a global setting,
segment promotion takes effect directly. A promotion that cannot raise the effective level is
refused as capped, and the same cap disables its displayed eligibility (`ladder.test.ts`: “refuses
promotions capped at the global … level without writing events”). [Ladder tests](src/ladder.test.ts) prove this in
“caps a promoted segment immediately on global demotion”.
A person lifts a business-wide level one rung with a promotion that names no segment, and only back
towards the action's launch level: that is how approval mode, a business-wide demotion of the lead
agent's sends, is switched off again, with no threshold
(“lifts a business-wide hold back to the launch level without the threshold, and no further”).
Above its launch level an action is promoted per segment, or, for an action too rare in any one
category, on its all-categories row once the last 100 reviewed cases across named job categories
meet the same threshold (cases with no category neither count nor block). Never-agentic actions,
catalogue auto-send and actions the ladder does not enforce (logged outcomes such as `turn.*` and
`send_message.refused`) do not pool. Categories without a row of their own then ride the pooled
level and a case with no category stays at launch; a rejection or high-severity mark demotes only
its own category, by writing its row at approve. Demoting the pooled row is the business-wide hold.
A saved all-categories value no founder promotion recorded is not read as a pooled level. The
switching steps are in the
[soft launch checklist](../../docs/soft-launch-checklist.md#4-approval-mode).
This package records levels and computes promotions and demotions from the decision log. The lead
agent uses `autonomyLevel` in the segment `caseSegment` files the case's decisions under;
[the lead agent guide](../agents/README.md#the-lead-agent-wp3) owns turn-loop enforcement. A reply held at
`approve` is a `send_proposed` item carrying the send (`HeldItem.proposal`); its card on Ben's queue
reads `sendProposed` with the words as `outgoingMessage`. The
[comms guide](../comms/README.md#approved-agent-replies) owns approval delivery and claims.
`resolveCommunicationRecovery` lands the approved send with its human approver; `isAgentTurn`
still classifies it as an agent message for question history and repeated-question checks. The
worker preserves that classification when reloading the thread. Proved by
[`lead-ladder.test.ts`](../../apps/worker/src/lead-ladder.test.ts).

| Rule                                                                                                                                                                                                                                                                                   | Proof                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Promotion to auto normally requires a concrete segment, or for a rare action the all-categories row over named job categories, and the last 100 reviewed cases to be 90% unedited with no high-severity failure; [catalogue auto-send](../../docs/sku-auto-send.md) owns its exception | [ladder tests](src/ladder.test.ts): "refuses promotion until 100 consecutive reviewed cases are unedited at 90%" |
| The ladder reads per segment                                                                                                                                                                                                                                                           | [ladder tests](src/ladder.test.ts): "reads per segment"                                                          |
| An action at `never` at launch is never promoted (PRD.md section 7)                                                                                                                                                                                                                    | [ladder tests](src/ladder.test.ts): "never promotes an action that is never agentic"                             |
| A review that rejects a decision or marks it high severity demotes an action at auto in that segment, in the review's transaction                                                                                                                                                      | [ladder tests](src/ladder.test.ts): "demotes on its own…", "demotes a send_message segment…"                     |
| A person may demote at any time, and climb back from never to approve without the threshold                                                                                                                                                                                            | [ladder tests](src/ladder.test.ts): "lets a person demote…"                                                      |
| Another business's decisions and levels are invisible                                                                                                                                                                                                                                  | [ladder tests](src/ladder.test.ts): "sees none of another business's…"                                           |
| A demotion to approve holds the lead agent's next reply as an approval card; approving sends it in the approver's name, declining sends nothing                                                                                                                                        | [`apps/worker/src/lead-ladder.test.ts`](../../apps/worker/src/lead-ladder.test.ts)                               |

`src/review-capture.ts` is Ben's after-the-fact review (PRD.md confirmed tension 1):
`readReviewSample` lists the first 50 threads the agents worked, oldest first, with how much of each
is reviewed, plus the selected [catalogue auto-send samples](../../docs/sku-auto-send.md); `readReviewByAction` pulls up up to 100 threads with an unreviewed decision of one action, beyond that sample, so a rare action can reach the 100 reviewed cases pooled promotion needs; `recordReview` writes his verdict (approved, edited, rejected), a high-severity flag and
tags from `REVIEW_TAGS` through `reviewAgentDecision`, then demotes on a regression. Proved by the
[ladder tests](src/ladder.test.ts) ("Ben's review of the first 50 threads") and the console's
routes in [`apps/api/src/ops/ladder.test.ts`](../../apps/api/src/ops/ladder.test.ts).

## A person holding the thread (WP3)

`src/thread-hold.ts` is the only writer of `conversations.human_holds_thread` and who holds it
(PRD.md requirement 11; section 7, non-negotiable 7). `takeThread` and `releaseThread` write the flag
and `human.took_thread` or `human.released_thread` in the caller's transaction; a repeat changes
nothing; only a person takes or releases a thread, and who may is the caller's to ask `can`
(`threads.hold`; `handBackThread`, below, is the one release a rule makes). The database refuses a
flag with nobody holding it. While a thread is held the outbound gate refuses every automated send
to it. Two holds differ. A thread Ben took with Take over is a mute: no model reads it and the clock
never hands it back. A thread a staff message took (`via: staff_message`, from the desk's reply box) is drafted for:
the lead agent writes the reply, nothing it asks for is applied, and the draft waits on Ben's desk as
a proposed send (`staff-suggestion.ts`). That hold returns to the AI in one of two ways, both through
`returnToDesk` (`staff-return.ts`): the customer has waited `desk.staff_handback_minutes` working
minutes and the chat is still held, so the system hands it back with `handBackThread`; or a person
releases it, which queues the same return for anyone left waiting. Set to 0, only a release returns
it. Either way the customer's messages are read again by the normal intake. Proved by
[`thread-hold.test.ts`](src/thread-hold.test.ts), the gate's case in
[`gate.test.ts`](../comms/src/gate.test.ts), and journey `ben-takes-thread-agent-muted`. WP9's
takeover controls use the `threadHolds` implementation of `ThreadHolds` over these same functions.
Release restores contact to the lead handyman on live jobs, or to the desk when there is none,
as proved by [the ops thread tests](../../apps/api/src/ops/threads.test.ts) and journey
`ben-takes-thread-agent-muted-releases`.

## The lead agent's state config (WP3)

`src/state-config.ts` reads and writes the `state_config` table: one entry per lead state
(`LEAD_STATES` in @handy-os/contracts) with the instruction block, the tools mounted, the tool-call
and question budgets and the nudges. `putStateConfig` writes the row and `state_config.set`
together; a change must raise the version, and the same version with other content is refused.
`syncStateConfig` puts the repository's stage blocks (the skill folders in `packages/agents/src/skills`). Proved
by [`state-config.test.ts`](src/state-config.test.ts). `not_serviceable` belongs to the job lifecycle. At the ladder's launch level the lead agent's proposal closes a quiet case by rule (still scoping, nothing quoted or paid, nothing held for Ben or handed to him on the turn; `quietToClose` in @handy-os/agents) and waits for Ben's approval on any other; once the ladder has `transition.not_serviceable` at auto the lead agent closes every one itself. The conversation
stages stay separate; `leadStateOf` reads their lead state ([`state-config.test.ts`](src/state-config.test.ts)).
Ben's **Approve closure** action on an unsupported-work proposal moves the job through `transitionJobStage`
to `not_serviceable` and closes its conversation, stopping scoping and nudges. A decline leaves the job
open. Send proposals use the [approval delivery flow](../comms/README.md#approved-agent-replies);
other recovery cards retain **Close it** ([API closure approval tests](../../apps/api/src/closure-approval.test.ts)).
The job machine validates `chat_scoping` and `not_serviceable` through WP0's `transition`
([domain transition tests](../domain/src/transition.test.ts)).

## Rulings a file holds

A rule cites the ruling it comes from in a comment beside it ("answer N" in a lifted comment is
ruling N of `docs/rulings.md`). The four this package was built to honour:

| Ruling | Where                                                                                                                                                             |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 257    | No day-of-job question while scoping: `@handy-os/agents` `scoping-tools.ts`, `assessScope` / `nextQuestion`; the belt on the reply, `guards.ts`, `checkAskLedger` |
| 258    | [Call-first behavior](../../docs/desk-rulebook.md#notification-and-message-tone): `call-offer.ts`, `notTheMoment`                                                 |
| 259    | Prior-call eligibility: `call-offer.ts`, `hasRung`; see the [worker's connected-call policy](../../apps/worker/README.md#the-call-first-flow-wp2)                 |
| 262    | A handyman's message gets the desk's full checks: `person-reply.ts`, `checkPersonMessage`                                                                         |

## Tests

`pnpm test`. Test people are invented, phone numbers are in Ofcom's drama ranges and email addresses
are under `.invalid` (`src/testing.ts` has the drama customer, and `approveInsurance` with the
golden scenarios' insurance policy for a test of the knowledge base's clock).

For payout exception behavior and its regression evidence, see
[the money guide](../money/README.md#the-rules).

Router decisions made before case selection are `router.decided` events on the inbound turn.
Their rationale uses the same erasable `decision_rationales` store as case decisions; erasure follows
either reference (`packages/compliance/src/erasure.test.ts`). Case decision logs also include router
decisions for turns attributed to that case's job (`apps/worker/src/case-routing.test.ts`).

Existing human-controlled threads are backfilled by migration 0059, retaining the actor from their
latest control event, with a system actor when there is none. The [migration test](../db/src/thread-hold-migration.test.ts)
executes the migration and proves actor selection, business separation and the unchanged desk threads.

## Quote readiness (HAO-1988, off by default)

`quoteReadiness` (`quote-readiness.ts`) decides whether a case may enter quoting. It is the existing `scopedReady` floor plus per-line category minima (a bounded time, at least medium confidence, a spread no wider than the category allows). It returns a pass bound to the scope revision, the rules version and the case's quote, or one typed refusal naming the single gap and whether it needs an answer or a fresh assessment. `passStillHolds` checks a pass again before the draft is stored; a changed scope, rules version or a quote already on the case spends it. `scopeRevision` reads only the job, location, media and assessed lines, so a courtesy or date preference never voids a draft. `quoterGap` accepts exactly one named gap from the quoter, and `quoterGapHasFreshEvidence` is true only once the scope has moved. The desk switches this on with `DeskDeps.quoteReadiness`; off, `scopedReady` alone gates drafting as before.

## Evidence-first asks (HAO-1988, off by default)

`evidence-first-ask.ts` is the scoping skill's ask policy (rulebook S16), pure and read from the case file. `assumeBounded` moves a price or duration unknown onto the lines as an assumption for the handyman to check on arrival, only while every line already meets its category's minimum; a skills or safety unknown stays an unknown. `withinLimits` keeps the one ask the next-step chose only while it is price-bearing and inside `ASK_LIMITS` (one media ask, two postcode asks, two job questions; timing is never asked), and `holdAtLimit` holds the case for Ben when the ask that would close a hard input is spent. The limits read the ask ledger, so a retried turn, a reopened gate or a quoter's returned gap counts against the same allowance. `DeskDeps.evidenceFirstAsks` switches it on; off, scoping asks as before. [The fixture comparison](../agents/src/scoping-evidence-first.test.ts) plays 18 labelled enquiries both ways; the no-send shadow over real enquiries has not run, so the switch stays off.

## Staff-call route (HAO-1988, off by default)

`scopingCallRoute` (`scoping-call-route.ts`) puts a case on the staff-call route once, on an explicit call request, an accepted call offer or an owed callback (`callbackOwedAt`). It never routes a text-only customer or a turn that is not WhatsApp or SMS, and an offer nobody accepted is no trigger, so scoping and the quote gate carry on. It rings, books and holds nothing and raises no card for Ben: ringing stays with the call bridge and the owed-callback list. It records `CaseFile.scopingCall` with the trigger and the one gap `quoteReadiness` still names; a `call_thread` card's desk view shows that gap (`callGap`) beside the chat. What the call learns lands as a transcript turn whose facts move the same scope revision, so the same gate reads them. The desk switches it on with `DeskDeps.scopingCallRoute`.

## Business service area

The service area is a list of areas (`area.coverage`, `ServiceAreas` in `packages/contracts`; the
founder, 26 Nov 2026), each named as customers name it and holding its postcode districts and the
towns, villages and neighbourhoods in it. Until the business sets its own, Nottingham and Derby
(`DEFAULT_SERVICE_AREAS`) stand. It replaced `area.districts`, a bare district list, which nothing
reads. `checkServiceArea` in `business-policy.ts` is the one coverage check: a full postcode, an
outward code or a place name is matched by `coverageOf` in `packages/domain` (case, spacing and
hyphens aside; a slip forgiven only in a long name and only where one place is that close) and
comes back covered with its area, not covered (a district no area lists) or unknown (a place no
area lists, or an unlisted district named beside a listed place: the postcode settles it). A road
number among the words ("Beeston, off the A52") is never read as a district. `isInServiceArea`, the postcode gate, is that check, and the
lead's `check_area` tool asks it too. `setServiceAreas` refuses a district or a place in two areas
(`serviceAreaProblems`). Recording an out-of-area postcode
in the Lead brief proposes a not-serviceable close for Ben's approval and hands the agent the honest
line it must say (`outOfAreaWords` in `packages/contracts`, from the district and the area as set:
no quote, no call, no promise to check; the captain's answer Q6a); the ready transition checks again before quoting. The legacy desk also checks
before quoting. Each handyman's radius remains an additional matching constraint. Regression
coverage is in `apps/worker/src/lead-agent.test.ts`.

## Founder setting changes waiting for a co-sign

A founder setting that touches Ben's working day or money (the deposit, the service area, the
cancellation terms) or what handymen are paid (the pay share) does not go live when the founder saves
it: `proposeSettingChange` (`setting-proposals.ts`) records the change with the value it replaces and
what its preview showed, withdrawing any change already waiting on that setting, and it waits for its
co-sign (the captain's answer D8). Ben co-signs on his queue; a second staff signer co-signs the pay
share. The settings page's edits make it live, with both names in the setting's history, only when
someone other than the asker co-signs it and only while the setting still holds the value it
replaces; otherwise it goes stale (`apps/api` `routes.test.ts`).

## Job owners and the decision record (HAO-1117)

Every live job has an owner on the event record: the skill its stage picks, the rules while that skill
is not built, or a seat of people while a card only a person keeps is open on it (`jobOwner` in
`@handy-os/contracts`). `recordJobOwner` writes `job.owner_set` when the owner changes; the worker
sweeps live jobs every five minutes and reads each job's last owner by `jobId`. An owner is a record
for Oversee and the 8am brief, not the contact lock, not a capability and not authority to charge or
change anything: every action still passes `can` and the one-path rules.

A rule-run piece of queued work is `rule.acted` with its skill and its own name as the reason, written
only when the work changed something: a handler answers with an explicit outcome (checked and skipped
work, a reminder not due, a notice already sent, a checkout that was not open, record none), and work
the queue gave up on and then recovered records its own `rule.acted` with `phase: 'recovered'`, whose
failure never undoes the recovery. The agent's choices are `agent.decided`. The clocks outside the
queue write no `rule.acted`: `readClockActions` reads what they already did from their events with
the clock's skill and reason (`CLOCK_ACTORS`, `CLOCK_EFFECTS`): the unsent-quote watch's own events and
its approvals, and the home-visit clock's planning and its tenant and landlord notices. `ruleJobId` finds the job a piece of work is about, from the
payload's `jobId` or the invoice, checkout, booking, claim, offer, extra work, assignment, case file,
turn, exception, bridge call, document, quote version or home check it names, so Oversee reads rule
actions by job. The founder's week counts a job when its invoice was finally paid in the week, and a
card, a person taking the thread or a person's own reply counts only when it came before that payment,
against the job the conversation was linked to at that moment (`conversation.job_linked`, and before
its first link the job its turns were attributed to, if that was made before the job's final payment),
so a link made later never changes a closed week.

## The house rules

`readHouseRules` and `setHouseRule` in `business-policy.ts` read and write the business's house rules
(`HOUSE_RULE_SETTINGS` in `packages/contracts`: emoji, the call offer, its threshold, the call line
on big quotes and the ring line, the quote total from which Ben rings a customer who hesitates; 0 is off), each read over its default and each write held to the rule's shape, through the one
settings writer. The lead agent reads them every turn, and the quote message reads the call line and
threshold when it is sent. The founder changes them on the settings page, previewing the rule the
desk is told before and after. Proved by `business-policy.test.ts`.

Whose place the job is at (own home, let, managed, or business premises) is one rule, in
`src/whose-place.ts`, read alike by the picture's property fact, the said context signals and the
postcode ask's invitation (`whosePlaceSaid`). The extraction model reads what the customer meant, so
"my bungalow", "at mine" and "I've moved into a new house" count without a phrase list; code checks
only that the quote is the customer's own verbatim words in the message it cites, short, says
nothing about the person, and that a bare "yes" agrees with what Ben had just put to them on a call.
Proved by `whose-place.test.ts`.

The case-specific customer picture extends `CaseFile.context` in `src/customer-picture.ts`.
Independent dimensions keep explicit property, urgency, detail, price sensitivity, approval/payer,
communication and concern evidence; unknown remains unknown. Commercial references require service
verification, and are excluded from the presentation writer. Staff suggestions have no effect until
customer agreement, and suggestion-only entries cannot erase disputed staff authority. Extraction
carries asserted or negated polarity; source-quote grounding and bounded nearby-negation checks leave
ambiguous facts supported and noted for Ben. The note is a notice on the picture
(`CustomerPicture.notices`), kept once per statement however often the thread is read again, shown
in Ben's context panel and the conversation's "Why the desk chose this", and dropped once its turn
no longer says those words. It raises no queue card and is no hand-off
(`pictureChangeNeedsCard`). Only confirmed customer preference facts supersede
staff presentation preferences, and only confirmed facts can move money. Factual conflicts retain
the staff value as disputed and raise a desk notice. Lazy upgrade preserves
explicit legacy staff property facts and their original temporal boundary, never weighted readings.
Attributed customer call utterances count,
Ben's suggestions and unattributed transcripts do not. Replaced source turns expire their old facts.
Corrections and withdrawals retain their superseded evidence in the erasable case record.

The existing lead extraction is awaited and validated before the reply writer; there is no second
presentation inference. The lead's reply style adds one reading, how formally the customer writes (casual, neutral or formal), made by the same extraction response (step 5, `packages/agents/src/turn/extract.ts`) and kept on the case's customer context as `writingStyle` with the turn it rests on (`recordWritingStyle`); it is a read label, not part of the picture, never something the customer said. Length is counted in `packages/agents/src/turn/reply-style.ts`. When category selection finds no job category, that same response carries
context, picture and writing style statements without another extraction request. Writers receive
`PresentationDirectives` with evidence ids. Quote copy selection happens after estimation, with the
same estimate prompt, work, materials and price inputs.
`case.picture_updated` and `case.presentation_selected` carry versions and receipt ids only, and, for a customer placed in the tailoring test (`desk.tailoring`, `./tailoring.ts`), the closed word `tailored` or `standard` and whether a said cue was read. A standard customer gets standard directives and the neutral reply style; a tenant's repair a landlord pays for is marked `excluded` and always tailored. The
case's receipts link the directive snapshot to its source turn and the resulting reply or draft.
Quote receipts are bound to the persisted quote version; retries and later case saves preserve the
original directives and their evidence rather than selecting from a newer picture.
The customer's quote page reads its layout choices from that receipt through
`quotePagePresentation`, which returns only `QuotePagePresentation`'s fields (no evidence ids), the
nearest receipt along the versions the page's version was made from, and the standard values where
none was kept ([store tests](src/database-store.test.ts)). A receipt a newer release kept with a
field this one does not know is read without that field, so a rollback keeps each quote's set-out;
one holding a value it does not know reads as none. On a tenant's repair that the home's landlord or
property manager is to pay for, the Handy Guarantee's order and worried questions, and the order of
the extras, are the ones for them whatever the receipt holds, since the receipt was set out from the tenant's case; the promise a kept worry asks about (done properly, turning up) still leads the guarantee.
Ben's context panel shows the evidence and an optional gaps-only call checklist. Its read revision
includes lazy migration without persisting a read; saving accepts that revision and refuses it after
a successful write. Initial callers may also send zero for a case with no persisted picture. Chat
receives at most one functional approval/payer question, only when it can affect the next action; it
says why it is asked, so one answer can name who approves, who pays and where the paperwork goes. It never
collects a demographic profile or an unvolunteered deadline. Existing asks follow
[the lead agent's invitations](../agents/README.md); what a customer volunteers is
extracted and grounded as anything else they say. The messaging sweep reports how much of the
picture its customers end with ([picture coverage](../../tools/conversations/sweep/README.md#picture-coverage)).

The complete context block, including history and presentation receipts, is included by
`customerPictureAccess` for subject-access handling and removed by case-file erasure/retention.
The [picture tests](src/customer-picture.test.ts), [API tests](../../apps/api/src/ops/customer-context.test.ts),
[turn tests](../agents/src/turn/extract.test.ts) and
[quote parity test](../agents/src/quoting/quote-agent.test.ts) exercise these boundaries.
`tools/evals/customer-picture-live.ts` runs an invented correction journey through the messaging
bench under `beginGuard`, retaining pictures, writer inputs, model records and spans. It takes
`--credentials`, `--max-run-gbp` and `--max-day-gbp`; it never bypasses a held eval lock.

The [customer-context notice line](../../docs/compliance/privacy-notice-customer-context-draft.md)
owns the public wording and its sign-off; the notice at `/privacy` prints it.

The [mixed-intent planner](src/mixed-intent.ts) (rulebook S17) binds each topic of one turn to a case the sender owns, answers side questions first from a trusted source, names the jobs to advance and builds the turn's one reply under one key. It is pure and not yet called by the worker.
