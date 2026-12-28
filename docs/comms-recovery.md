# Communication failure recovery

The existing operator exceptions desk now lists generic unresolved case holds, unresolved model
failures (W4/W5), and exhausted inbound retries (D1). The findings were rechecked against main
`7c2517b1881ae10ae847d630f2fd8162f9ef603f` before editing. This is a bounded repair to the existing
projector, worker and desk, with no new agent, consumer or workflow framework.

`raiseCommunicationRecovery(scope, input)` is the shared producer in `@handy-os/desk`. Its stable
identity is the business, source obligation/action id and failure kind. Repeated attempts return the
same recovery, including after a human disposition; they do not reopen disposed work. The additive
`recoveryState` result distinguishes an open card from a prior resolved disposition. Delivery can
use `sourceId: delivery:<outbound turn id>` and `failureKind: delivery_unknown`. This producer does
not change delivery state, resend, notify a person, or change conversation control.

`raiseInboundRecovery(scope, { turnId, attempts, failureCode, failureEvidence?, by, at? })` is called
inside the inbound queue's terminal transaction. Card creation must succeed before failure settlement
commits. The original turn, business/customer/job identity, attempt count and error code remain
available. The source turn retains a bounded sanitized diagnostic in `recovery_diagnostic`, including before a
case exists. The same storage boundary serves case-backed failures; their held reasons carry only
the source id and validated error code, so erasing the turn diagnostic removes the sole retained
diagnostic copy. Recovery context and immutable event payloads contain no diagnostic text.

If durable recovery creation fails, `runDeskQueue` rolls back terminal settlement and burst release,
reports the producer error through `onError` with the persisted attempt count and `gaveUp: false`,
and continues the claimed batch. It does not reject the pass for this failure or include that turn
in `pass.turns`. The outbox row remains pending with its prior attempts and current lease; after
expiry, the next claim counts the lapsed run as the last attempt and retries recovery without
running the desk again, with failure code `LeaseExpiredError`. The rollback and successful one-card retry control live
in `tools/v1/communication-recovery.test.ts`. For ownership predicates, see
[queue settlement](deploy.md#stopping-and-redeploying).

The public desk enriches cards from existing erasable conversation, turn and case records. It shows
the request, original message, relevant outgoing words, failure evidence, current role owner,
conversation control, a review deadline and the next action. A role assignment or card read is not a
human acknowledgement. Creation is recorded by `exception.raised`; notification and acknowledgement
are explicitly `not_recorded`. The review deadline is 30 minutes from the original hold/failure,
remains stable across retries, and is visible on the card. This change does not add a notification
sink, an acknowledgement action or a timed escalation job.

An operator closes a general recovery through the existing resolve route using `cleared` and a
nonempty actual disposition note. Closure and send proposals instead accept `approved` or
`declined`; see the [desk guide](../packages/desk/README.md#the-lead-agents-state-config-wp3)
for closure and the [comms guide](../packages/comms/README.md#approved-agent-replies) for send
approval. Other result words such as `sent` are refused for recovery cards. The note
and deciding party are recorded on the exception, and the underlying held item is released in the
same transaction. A named human approver or landlord rule is preserved: a desk role alone cannot
release that authority. A held item released through another existing case operation also closes its
projection on the durable save. Closing a recovery does not certify a provider delivery or that a
customer received an answer; those require their own evidence. General recovery disposition does not resume automation; approved agent replies use the
[worker’s follow-up schedule](../apps/worker/README.md#the-lead-agents-nudge-schedule-wp3). STOP
holds are not projected as generic failures; their acknowledgement follows the
[product communication policy](desk-rulebook.md#notification-and-message-tone). A human-controlled
conversation remains under human control throughout recovery.

## Work that is run again by itself

A turn the lead agent's model could not answer, and a ready case whose price draft the model could
not write, are held and run again 2, 10 and 30 minutes on (`case.model_retry` and
`case.draft_retry`, `packages/desk/src/model-retry.ts`). The customer has the holding line if nothing
else was sent. A turn is not run again once the customer has written since and that newer message has
been answered, since a reply then would be a second one to a message the conversation has moved past.
The questions on it are named in a `lead_flag` note in Ben's Activity list that
holds nothing (`apps/worker/src/rerun-turn.test.ts`). A draft run repeats the draft alone and reads no question the customer asked. So where
a draft is to be run again and no words of the assistant's replied, each question on their message
other than one asking only the price or for a quote is named at once in a `lead_flag` note that holds
nothing. Ben's card comes at once when running again cannot cure the failure: an error that is not
the model's (for a draft) or a refusal of the account or the request. It also comes after the third
run, and for a draft as soon as the customer writes again or the case has a quote.

If the queue gives up one of these runs, the case gets a recovery card saying that every try failed.
A [message intake could not take in](../packages/comms/README.md) ends the same way, as a card
holding its words. Proved by `apps/worker/src/model-retry.test.ts` and
`packages/desk/src/model-retry.test.ts`.

A later reply ends the matter. Once a newer message in the conversation has been answered, the held
item a failed turn left (a failed model, composer or send check, a reply that could not be rendered or
sent, or a stripped quote promise) is released as the case is saved, and its card closes with it; one
the model-retry rule still owes a run is left to that run. An item that carries a named matter, such
as a complaint, stays (`releaseOvertakenFailures`, `packages/desk/src/model-retry.ts`).

## Cards the desk no longer raises

Every 15 minutes the worker closes open cards that today's hand-off rules would not raise
(`closeUnraisedHandoffs`, `packages/desk/src/strict-handoffs.ts`): flags, hand-overs for reasons
taken from the lead agent, safety and urgent cards, sure stops already honoured, and failed turns a
later reply has passed. A card goes only where the customer has had a reply since it was raised.
Complaints, legal matters, refunds, abuse, a child, identity, unsure stops, call and quote cards and
anything unanswered stay. Each one closed is listed in Ben's Activity.

A worker of an older version can give up one of these without that card while two versions overlap.
The newer worker's sweep raises it afterwards ([deploy order](deploy.md#a-release)). Proved by
`apps/worker/src/lost-retries.test.ts` and `apps/worker/src/model-retry.test.ts`.

## Customer waiting safety net

The worker's stall watch (`apps/worker/src/customer-waiting.ts`) runs every 20 seconds on a
clock independent of the inbound desk pass. On an open case or live job, an unanswered customer
turn becomes eligible after two minutes. So does a message from someone with neither that the
intake settled `router_unattached`: the case router read it as not from a customer, so nothing was
sent and no other card raised. Handyman-routed turns instead get 30 minutes counted
within the existing handyman offer hours (08:00–20:00 UK time); their cards are raised only within
those hours, with reason `with_the_handyman`.

A reply counts only when a later outbound turn in the conversation is `sent` (provider acceptance)
or `delivered`; a pending send does not suppress or clear the card. Deliberate no-reply outcomes
in `NO_REPLY_ALLOWED`, an all-contact opt-out, and messages already visible to Ben as a card or
held for job selection are excluded. A thanks, an ok or a thumbs-up the desk read and chose not
to answer is one of those outcomes: its turn settled as `none` and the decision log holds
`turn.acknowledgement` for it, so no card is raised, and a stall card already open for such a turn
is cleared by the watch. Calls, senders on record as staff, a handyman or a supplier, and messages
the pre-filter stopped are outside this watch. With no open case or live job, so is any turn not
settled `router_unattached`.

There is no age cutoff: after an outage, still-unanswered turns remain eligible. The watch raises
one **Customer waiting: no reply sent** recovery card for the latest stalled turn per conversation,
using `raiseCustomerWaiting` and failure kind `customer_waiting`. No second stall card is raised
while that conversation's first is open; recovery identity also prevents duplicating a card for
the same turn. A saved case-file handoff (`handledBy: routed:<contractor>`) takes precedence over
any intake settlement, including when a crash leaves no settlement yet: the turn retains the
handyman allowance and `with_the_handyman` reason. Otherwise, `turn.intake_settled` supplies the
intake's last reason; an `already_handled` turn inherits a prior settlement only from the same
saved burst. Without a settlement the watch reports the queue state. The card uses the general
recovery disposition above.
A later sent reply, or another open card taking over the same turn, automatically clears it on
the next watch pass. A person's close of a stall card covers every message of the conversation that
had arrived by then, those that never had a card of their own among them; a later message is new. Raising a card does not itself send a reply or notify Ben externally.

Synthetic coverage in `apps/worker/src/customer-waiting.test.ts` includes pending sends,
handyman offer-hours allowance before and after crash recovery, intentional silence, held messages,
queue failures and a 25-hour outage; `apps/web/src/screens/DeskExceptions.test.tsx` covers the card label.

### Spam tags

A sender is tagged as spam in the `spam_tags` table, one row for each number or email address, in one
of three states: `tagged` (waits for Ben's look), `checked` and `untagged`.

**The desk tags by itself.** When the case router reads a message or a call as a supplier's or spam at
or above the floor (`router.spam_tag_floor`, 70% unless Business settings say otherwise), the sender is
a stranger (no job, no open enquiry, not a landlord, tenant, handyman or staff, not on
`router.known_suppliers`) and the address has never had a tag, the address is tagged. Nothing is sent
and no card is raised; the turn settles `spam_tagged`. Later messages are skipped before any model reads
them, though a stop said in so many words is still recorded. A tagged number that rings goes to
voicemail: nobody is rung, no text is sent and no call card is raised, and a card already up for the
call that tagged it is cleared. Business settings refuse a floor under the router's low-confidence floor
(`router.low_confidence`), below which a reading goes to Ben and tags nobody.

**Under the floor Ben chooses.** The card for a `router_unattached` turn from such a stranger offers
**Spam: close and ignore this number** (or **address**). It closes the card with nothing sent and writes
a `checked` tag.

**Ben checks.** While any tag waits, one **Spam to check** card is on the pile, Activity lists it under
what waits on him and the morning brief counts the senders. **Looks right** and **All look right** mark
tags `checked`; **All tags** also lists the checked ones. While any tag exists, **All tags** under
Activity's Latest opens the same list.

**Unticking** the sender, on that card or on their customer card, removes the tag and any
known-supplier entry, and queues the desk to answer their latest message, with what they sent while
tagged read alongside it, unless a message has gone to them since; the automatic missed-call text does
not count. Ben's reading then stands over the router's: what it read as no customer is a new enquiry.
Where the latest was a missed call, its **Call back now.** card goes up. The desk never tags that address
again by itself; ticking the box again does. Erasing a customer removes the address from their tags.

The code is `packages/desk/src/spam-sender.ts` and `packages/comms/src/spam-tags.ts`;
`tools/v1/spam-sender.test.ts` covers the whole round.

## Verification

`tools/v1/communication-recovery.test.ts` runs the real inbound consumer and authenticated desk API on
isolated two-business PGlite databases. Scripted models, fake transport and blocked external HTTP are
used throughout. It covers normal D1 exhaustion, public W4/W5 visibility, source/failure evidence,
stable retry identity, business separation, required disposition, atomic recovery-write failure, release projection, named-approver authority, intentional
STOP suppression after its acknowledgement and retained human control. It asserts both final captured words (including deliberate
silence before recovery) and persisted turn/exception/case records. Human replies and dispositions
in these tests are explicitly simulated; fake provider acceptance is asserted as `sent`, never real
delivery or a field-confirmed human outcome. Web tests verify the visible card and disposition
request.

## Rollout and rollback

Migration `0042_inbound_recovery_diagnostic.sql` adds one nullable text column to `turns`.
It has no backfill or live execution in this lane. Apply it before starting the updated worker/API;
older code tolerates the additive column. There is no new environment variable, external notification
or deployment in this lane. Existing JSON context gains an additive `recovery` reference; no customer/error words are
added to immutable events. Existing unresolved case holds project on their next durable save; this
change does not backfill every historical untouched case.

The new writer needs a reader that accepts the additive recovery context. The old held-context
parser is strict: blindly rolling the API back while open recovery cards exist would reject them.
For rollback, stop/drain the changed workers and retain the compatible context reader while
reverting producer/UI behavior. Existing recovery records and their genuine dispositions must be
preserved. Do not manufacture resolutions or erase context merely to make an old reader accept it.
If reverting the reader too, first retain additive parsing support in that rollback build.

The claim-fencing lane must preserve the real `raiseInboundRecovery` call and its supplied scope,
error evidence and transaction atomicity when moving terminal settlement behind current-claim
predicates. This recovery repair alone does not establish stale-claim safety.
The delivery integration below consumes the shared producer.

## Remaining launch limits

The batch remains incomplete until the commissioned combined journey runs both consumers against the
landed repairs: new quote, rapid correction, mixed question/no-call, draft revision, simulated
failure, visible recovery, authorized human takeover and resolution. Its assertions must include
actual captured words and business/customer/job/version/owner records with no lost obligation,
stale settlement or duplicate action. Nothing here substitutes for that integration.

General-question/booking/quote-reader capability gaps and unsupported booking/approval language
remain launch risks. This change does not expand those capabilities, prove model semantic support,
or establish real provider delivery or field human completion. For the console's thread takeover
controls, see [the web app guide](../apps/web/README.md). No staging data, paid models, live provider
calls or production writes were used for the recovery checks.

## Delivery uncertainty and reconciliation

The delivery gate now calls the shared producer with `sourceId: delivery:<turn id>` and
`failureKind: delivery_unknown`. `sent` means provider acceptance; `delivered` requires a provider
receipt. `unknown` preserves uncertainty after transport or settlement loss. It is not confirmed
failure and never authorizes automatic replay or SMS or email fallback. A retry with the same stable key
returns the local record without another provider attempt; this is not exactly-once delivery.

A delivery receipt that arrives after the card was raised closes it: when the turn becomes
`delivered` (every part of a multi-part WhatsApp), `noteReport` resolves
`held:communication:delivery_unknown:delivery:<turn id>` as `cleared` by `system:outbound_gate` in
the receipt's own transaction. Acceptance alone leaves the card open, as does a failure receipt.

The existing worker desk pass calls `reconcilePendingSends` even without due inbound work. Each pass
reconciles up to 50 outbound pending turns older than five minutes into unknown outcomes and recovery
cards owned by the desk role. The clock belongs to the current attempt, including replacement SMS.
Signed correlated callbacks can reconcile acceptance or delivery after a lost acknowledgement.
Retained receipts preserve late original delivery evidence without replacing the current SMS attempt.
The recovery card reads the outbound turn's current stored status on every request. Later evidence
does not acknowledge or resolve the card; operator disposition never resends or certifies delivery.
Review the original message and provider evidence before deciding whether another message is appropriate.

`apps/worker/src/delivery-uncertainty.test.ts` exercises D2/D3/W2 with isolated databases and fake
providers, including aged pending recovery, stable-key retries, operator disposition, callback and
settlement ordering, and replacement-attempt ownership. Signed callback regressions also live in
`apps/api/src/webhooks.test.ts`. These are synthetic evidence, not handset delivery or live provider
subscription verification. See [deployment](deploy.md) for callback setup and delivery migration rollback.

## Diagnostic retention and erasure

R2 and review-1 are addressed by the authorized nullable turn field. Recovery producers retain
plain diagnostic text up to 500 characters. Structured data, URLs, quoted or multiline dumps,
credential markers, long opaque tokens, non-ASCII controls and copied original messages are
conservatively replaced with `[redacted diagnostic]`. This may suppress a harmless structured
provider error; the error code, attempts and source identity remain available. No diagnostic enters
an immutable event: `turn.recovery_diagnostic_changed` records only the retained/erased boolean.
The producer signatures are unchanged for fencing/delivery consumers.

`eraseCommunicationRecoveryDiagnostic(scope, { turnId, by, at? })` clears the nullable field through
the business-scoped transaction and records its state event. It is the executable erasure seam for
this field; the compliance package has no general conversation-erasure workflow yet. It does not
erase the question or dispose of the recovery. Both open and resolved duplicate recovery calls leave
the first diagnostic unchanged, including after erasure, so retries cannot restore erased evidence.
Tests exercise real stored field removal, public reads after erasure and isolation of another tenant.

For rollback retain the additive column and compatible reader until retention/erasure completes;
do not drop retained evidence or restore the old raw held-reason writer. Recovery owns migration
0042; the additive fencing claim-token migration follows as 0043. Further parallel migrations must
retain that order when rebased after recovery lands.

SMS eligibility remains governed by the [channel policy](../packages/comms/README.md#sms-and-email-are-answered-on-their-own-channel-srcsms-policyts).
The signed-callback tests in `apps/api/src/fallback-currentness.test.ts` distinguish
an approved invoice producer's single SMS fallback from quote, desk-reply and
approval copy without an approved SMS template. Those messages retain their original
words on the failed outbound turn and one desk-owned `message_unsent` exception,
including after duplicate callbacks and caller replay. A report that WhatsApp
[refuses the number](../packages/comms/README.md#a-number-whatsapp-has-refused-srcsms-policyts)
differs: a desk reply moves to the customer's email where they gave one, and a quote
link is queued to be sent again by SMS or email. Policy refusal alone does
not prove that a currentness check ran. A later `delivered` receipt for that same
turn closes its `message_unsent` card with the receipt. The only other rules that
close one are those of the
[card for a handyman whose number is not on WhatsApp](../packages/comms/README.md#a-handyman-whose-number-is-not-on-whatsapp-srchandyman-whatsapp-cardts).

Eligible delayed SMS or email fallback applies the
[automated send currentness policy and sender exemptions](../packages/comms/README.md#automated-send-currentness-srcgatets)
and rechecks job scope version,
quote version (for quote links and approval notices), ownership and consent before
reserving the attempt and again under the transport locks. A newer relevant input
or an unprovable quote commitment leaves the failed receipt and existing recovery
work visible; it does not create a new business action or rerender the message.
The `turn.recorded` version 3 payload adds optional scope and quote-version IDs.
There is no migration or configuration addition. Older consequential sends without
this provenance require review if their WhatsApp later fails. Before rolling back
to a gate that lacks these checks, drain delayed callback/fallback work or keep the
guarded gate serving callback routes until those sends have settled. Stopping only
the worker does not prevent callback-triggered SMS or email. Keep
unknown/pending sends and their recovery work for reconciliation, not replay.

## Currentness consumer inventory

From 24 Nov 2026 a possible scope change that only the router read, on a job whose standing price is
Handy's own, is not held: the desk re-prices it on its turn (`apps/worker/src/quote-reprice.ts`), and
holds it only if that fails, when Ben's card is `quote_frozen`. The predicate itself is unchanged for
every caller; it takes the turns the desk is answering now so the desk can read where the link will
stand once its reply has gone. A message that no conversation of the job ever carried (a STOP taken by
the channel layer) stops counting once we have replied to a later message of the same conversation, which
happens only after the stop is lifted: it used to hide the quote for good, with no card.
A call nobody spoke on does not count either, once the desk has stopped waiting for its transcript; one of
no length never counts.
A call that asks for other work than the quote lists is settled as a written change is
(`apps/worker/src/call-change.ts`): asked about once where the desk re-prices the job itself, else held
for Ben, which keeps the quote closed whatever is sent afterwards.

`hasPendingQuoteInput` is the shared pending-input predicate. It compares persisted
inbound event sequence against the version's first event and uses the durable
Desk's existing `handledBy`/reply coverage as processing receipts. It locks the job
and then takes the customer lock used by inbound recording, so a writer's answer holds
until it commits. `pendingQuoteInputs` is the same predicate for many versions at once
and locks nothing: screens read it (`loadCurrentQuoteVersions`, `readUnsentQuotes`),
because screens that locked these rows deadlocked with each other. A quote link and its
preview picture read it too (`readQuoteForJob`): a link that locked them deadlocked with a
step that had touched the customer before the job. Job relevance and routing holds follow the
[arrival-attribution rules below](#arrival-attribution-and-staged-legacy-readiness),
including their legacy evidence limits and cutover prerequisite; this is not
language interpretation.
Acknowledged informational turns cease blocking; material amendments still need
scope reconciliation or explicit owner review. Historical version reads remain
available. A missing version event cannot certify freshness.

| Boundary                                                   | Executable synthetic proof                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approval/edit, held decision, reissue                      | `desk-currentness.test.ts`: pending inbound matrix, unchanged inclusion controls                                                                                                                                                                                                                               |
| Initial quote link, approval notice, draft offer handoff   | `desk-currentness.test.ts`: pending inbound matrix with captured transport                                                                                                                                                                                                                                     |
| Current single/batch quote reads; historical version reads | `desk-currentness.test.ts`: pending inbound matrix and preserved history                                                                                                                                                                                                                                       |
| Unresolved material review after processing                | `scope-review-currentness.test.ts`: human takeover, real Desk handling, preserved approved history, named-owner release, unrelated resolution and normal-question controls, signed payment and duplicate receipts; shared predicate covers quote mutation/current-read/delivery/notice/offer/payment consumers |
| Payment settlement                                         | `quote-page.test.ts`: signed withdrawal-before-payment, duplicates, completed-booking replay and healthy/superseded-price controls                                                                                                                                                                             |
| Job/contact lock ordering                                  | `quote-currentness-contention.test.ts`: private real PostgreSQL sessions, a checkout behind a blocked single or bulk read, a multi-job read that neither waits for a held job nor holds one, and a quote link or its preview picture opened while a step that touched the customer locks the job               |
| New offer acceptance and accepted replay                   | `routes.test.ts`: pending withdrawal, reconciled scope, repriced scope, replacement acceptance, accepted replay and legacy proof controls; `offers.test.ts`: normal acceptance, decline and expiry                                                                                                             |
| Immediate API approval before Desk consumption             | `routes.test.ts`: pending customer correction                                                                                                                                                                                                                                                                  |
| Same-turn STOP, prior opt-out, human control               | `desk-currentness.test.ts`: restricted scope matrix, including question-shaped corrections and informational negatives                                                                                                                                                                                         |
| Identity, picker and emergency returns                     | `currentness.test.ts`: existing mixed amendment early-return controls                                                                                                                                                                                                                                          |
| Delayed fallback authorization and transport               | `fallback-currentness.test.ts`: signed callbacks, approved invoice fallback, non-template holds and duplicate receipts; `delivery-uncertainty.test.ts`: eligible fallback transport/settlement controls                                                                                                        |
| Message preparation-to-transport                           | `claim-fencing.test.ts`: real queued correction/claim loss, zero transport, failed receipt and no aged unknown recovery; `delivery-uncertainty.test.ts`: guarded accepted/unknown and post-ack settlement controls                                                                                             |
| Assigned call and Ben preparation-to-transport             | `call-currentness.test.ts`: zero attempted calls, terminal bridge, truthful retry and subsequent fresh call                                                                                                                                                                                                    |
| Worker's customer callback act                             | `call-first.test.ts`: callback transport fencing and failed retry receipt                                                                                                                                                                                                                                      |
| Ben's ringing leg, retry and callback                      | `call-timing-currentness.test.ts`: input or takeover while a system-placed Ben leg rings, before his retry or callback; Ben's own call and unchanged retry controls                                                                                                                                            |
| Post-call reading commit                                   | `post-call.test.ts`: correction or takeover during the read, clear and uncertain readings, no name, facts, hold or handoff written                                                                                                                                                                             |
| A call after the quote has gone                            | `post-call.test.ts`: no length, no transcript, and a request for a change                                                                                                                                                                                                                                      |

Definitely unattempted obsolete calls transition through the existing failed
bridge state before the obsolete-work error escapes. An attempted call is not
settled by that branch. Prior provider receipts and unknown sends retain their
existing reconciliation semantics. These changes add no migration or configuration;
0042/0043/0044 remain in place. Rollback requires retaining the input checks while
pending customer turns and prepared calls drain; do not replay uncertain delivery.
These regressions are boundary evidence, separate from combined batch journey
acceptance and the outer pipeline's full validation.

The first focused review run passed 20 cases and failed two new fixture assertions:
the API correctly returned its existing 404 for an unavailable current quote, and
an operator's out-of-envelope edit was correctly approved rather than held. The
regressions now assert that HTTP contract and use the contractor approval path to
prepare an actual held version. No live calls or messages were attempted.

The corrected focused run passed 30 cases across six files with two workers
(162 unrelated cases skipped): Desk currentness, API routes, signed fallback,
agent currentness, call currentness and worker call-first. This does not replace
full-suite/static validation or the separate combined journey acceptance.

For the shared preparation boundary, superseded outcomes and sender exemptions, see
[automated send currentness](../packages/comms/README.md#automated-send-currentness-srcgatets).
Transport-guard settlement and retry receipts follow that same channel-layer contract.
Attempted uncertainty and accepted-but-unsettled sends retain their existing recovery;
do not replay them. There is no migration or configuration addition; rollback must retain
this settlement boundary until prepared work drains.

R10 focused verification passed 12 cases across claim fencing, delivery
uncertainty and signed fallback tests with two workers (42 unrelated cases
skipped). Both preparation races captured zero transport and retained failed
receipts after reconciliation; accepted/unknown, post-ack settlement and callback
ordering controls passed. This is focused evidence, not full or combined journey
acceptance.

Offer acceptance compares the quote version recorded by `offer.made` with the
shared current-version read, under the existing job lock and before assignment
or contact transfer. That read also fences persisted unprocessed customer input.
An already accepted receipt returns before this new-action check. Decline and
expiry can still close stale offers and advance against current work.

`offer.made` version 2 adds an optional `quoteVersionId`; new offers record it.
There is no database migration or configuration addition, and 0042/0043/0044
remain unchanged. Legacy unanswered offers without this proof cannot be newly
accepted; decline or expire them and reoffer authorized current work through the
existing chain. Historical accepted receipts remain readable and replayable.
Before rollback to an accepter without these checks, drain or close pending
offers; retaining the events alone cannot enforce currentness in older code.

R11's first focused run passed 48 cases; one new fixture assertion incorrectly
expected a deliberately repriced draft to remain draft rather than superseded.
The corrected assertion captures history after authorized repricing and checks
that refused acceptance leaves it unchanged.

The corrected R11 focused run passed 49 cases across API routes and offer-chain
tests with two workers (70 unrelated cases skipped), including actual API
withdrawal refusal, scope advancement, repricing, replacement acceptance,
historical replay and decline/expiry controls. Full/static validation and the
separate combined journey acceptance remain with the outer pipeline.

New checkout payments for pending customer input or an advanced scope use the
existing unallocated-receipt ledger and `raiseUnallocatedPayment` recovery. That
recovery carries the checkout payment key, quote version and scope-review flag;
the job's persisted inbound record supplies the request context. No new invoice,
customer acceptance, booking confirmation or automatic refund occurs. Human
resolution remains the existing operator workflow, outside this automatic path.
Already paid/unallocated replays retain their original receipts. The existing
rule for an earlier payment preceding a later price edit remains unchanged.

Current quote reads and payment lookups now acquire job locks before contact or
checkout locks. Bulk reads lock all jobs in ID order, then customers in ID order,
before revalidating versions and pending input. Intake likewise locks the customer's
jobs in ID order before the customer, including automatic clarification and call
handoff. It rereads the source after waiting; if another job appeared before the
customer lock, it rejects that attempt rather than locking the new job out of order.
`tools/v1/intake-currentness-contention.test.ts` exercises clarification and call
handoff against the real PostgreSQL payment/quote guards. Queue claims still precede those
business locks. There is no schema migration or configuration addition; retain
0042/0043/0044. Rollback must preserve unallocated receipts/recovery and drain
pending payment/currentness work before restoring an unfenced accepter.

The first R12/R13 focused run passed 10 cases, including all three real PostgreSQL
contention schedules. Two new webhook cases exposed missing optional fields in
the strict unallocated-recovery context schema; declaring those fields made the
second 12-case run pass. The retained-money assertions also directly check the
provider's succeeded receipt, sole unallocated ledger entry and zero refund
requests, rather than inferring absence of refunds from a ledger label.

Final R12/R13 focused verification passed all 12 selected cases across three
files with two workers (65 unrelated cases skipped), including private real
PostgreSQL contention, signed payment callbacks and retained-money/no-refund
assertions. This does not replace outer full/static checks or combined journey
acceptance. Rollback must retain a reader compatible with the optional recovery
context fields while those records remain readable; older strict context readers
will reject the additional metadata.

Handled input is not reconciliation: `hasPendingQuoteInput` also checks durable
open `scope_changed:` items on the job's case files before the handled/answered
exemption. This applies to new versions as well as the original version. New
review items retain structured job, source-turn and authoritative version IDs in
the existing held-item record; older open material reviews remain blocked.
Historical approval status/prices are not revoked. Actionable current reads are
withheld until explicit reconciliation.

Intake checks raw scope evidence against the job's authoritative quote before Desk
handling or any handled-input receipt, including a successful date-picker reply.
A fresh case without `quoteRef` and an omitted model amendment hint do not bypass
this check. The review retains source/job/version references and the current
approver; ambiguous multi-job withdrawal retains the instruction to clarify which
job or work was meant. `scopeReviewTurnId` prevents Desk from recording the same
review again for that source turn. The
[quote writer contract](../packages/quoting/README.md#the-rules) owns review-release semantics.
The direct, fresh-case and combined date/substrate regressions in
`tools/v1/scope-review-currentness.test.ts` cover this boundary.

The existing named-owner `resolveCommunicationRecovery` path releases that exact
item with the owner's disposition and saves the case file. The owner comparison
recognizes both stored party-ID and `party:<id>` representations of the same
person. Handling input, resolving an unrelated hold or writing a quote does not
release a material review. An owner's explicit confirmation that existing work is
unchanged can release it; actual changed work still requires authoritative scope
and price review. No automatic reprice or refund authority is added.

There is no database migration or configuration addition. Rollback must retain
the material-review fence and compatible held-item/census metadata while reviews
remain open; existing money receipts and 0042/0043/0044 stay intact. The first
focused R14 run passed 15 cases and exposed the existing owner representation
mismatch in its release case; that comparison is corrected at the existing
resolution boundary.

R14 final focused verification passed 45 tests across the scope-review queue/API
journey, Desk currentness regressions and internal-string guard tests with two
workers. The exact starting head was 9575d4aed77bc26390735285239d43736e03797a;
its unprocessed-input payment fence and R13 locking remain intact. The new cases
prove handled-but-unresolved review still blocks new acceptance, exact-owner
release restores eligibility, unrelated closure cannot clear the block, and
received money/duplicate receipts retain the existing unallocated semantics.
These results are focused evidence; outer full/static checks and separately
identified combined journey acceptance remain required.

R15 finite restricted-input recognition table (defined before implementation):

| Category                          | Review evidence                                                          | Close negative control                                                   |
| --------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Contextual withdrawal command     | Cancel everything!; Please cancel this job.; Withdraw all the work.      | Do not cancel this job.; Don't cancel everything!                        |
| Negative desire for bound work    | I no longer want any of it.; I don't want this job anymore.              | I still want this job.; I no longer want phone calls.                    |
| Quantity/substrate contrast       | Actually there are two blinds, not one?; The wall is tiled, not plaster. | Actually, does the quote include materials?; Does fitting include tiles? |
| Sourced uncertainty               | I may have given the wrong number of blinds.; Plaster was wrong.         | Actually, what time is the visit?; Is this the wrong phone number?       |
| Multiple-job withdrawal ambiguity | Cancel both jobs.; Cancel the other job.                                 | Do not cancel either job.                                                |

The last positive category requests clarification from the current owner on the
bound case only; it does not interpret which other job was meant. All positives
use the existing visible material-review fence, not commercial cancellation.
Questions and discourse markers alone are not material evidence. Recognition is
finite and model-free, not an exhaustive interpretation of natural language.
The shared restricted boundary covers human control, prior opt-out and mixed
opt-out turns; downstream quote actions/reads, sends/notices, offer acceptance
and payment settlement retain the same shared material-review predicate.

R15 focused verification: `pnpm exec vitest run
 tools/v1/scope-review-currentness.test.ts
 apps/worker/src/desk-currentness.test.ts --maxWorkers=2 -t
 'restricted processed scope review|restricted scope matrix'` passed 35 tests
(two files; 24 unrelated tests skipped). The executable table receives actual
inbound messages, runs restricted Desk intake to handled state, checks the bound
source/job/version and owner, then submits signed synthetic payment callbacks.
It proves blocked versus healthy booking, retained money and duplicate receipts,
zero model calls/outbound messages, approved-history preservation and unchanged
unrelated job/history. Multi-job withdrawal evidence remains a bound-case owner
clarification; it does not cancel or mutate the other job. Existing restricted
matrix controls retain prior opt-out, human ownership and mixed-turn behavior.
The exact-owner release and unrelated-hold closure controls remain in this run.

This corrects classification at the shared pre-early-return boundary; all action
consumers in the existing inventory continue using the same durable review fence.
No migration, configuration, cancellation or refund policy changed. Rollback must
retain withdrawal blocking and informational exclusions alongside the existing
material-review and payment-recovery semantics. The finite forms above leave
other language uncertain; these tests do not establish exhaustive recognition.
Outer Test/static/CI and separate combined journey acceptance remain required.

R16 compositional matrix, defined before the classifier patch:

| Material review required                                  | Close nonmaterial control                                   |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| Don't cancel this job, the wall is tiled, not plaster.    | Don't cancel this job, not a problem, thanks.               |
| Don't cancel this job; there are two blinds, not one.     | Don't cancel this job; does the quote include materials?    |
| The wall is tiled, not plaster. Don't cancel this job.    | Not a problem, thanks. Don't cancel this job.               |
| Don't cancel this job and the wall is tiled, not plaster. | Don't cancel this job and does the quote include materials? |
| There are two blinds, not one, don't cancel this job.     | Does the quote include materials? Don't cancel this job.    |
| Cancel everything!                                        | Not a problem, thanks.                                      |

R15's existing withdrawal and discourse-prefixed question evidence remains
applicable at starting head f7609ee05a4d8ebe049c2998980609c52571275f.
The bounded delta is clause-local cancellation negation and scope evidence on
contrast, at the existing restricted classifier only. These forms do not prove
exhaustive language recognition or authorize commercial cancellation/refunds.

The reverse-comma control is also nonmaterial: "Not a problem, thanks, don't
cancel this job." It pairs with the reversed quantity correction above. Negated
clauses are removed before scope-evidence classification in either order, so a
courtesy clause cannot borrow the negated job reference. The first R16 focused
attempt was interrupted before results to close this same ordering gap found
in the pre-completion trace; it is not counted as passing evidence.

R16 final focused verification used the same two-file command recorded for R15,
with the expanded compositional table: 47 passed, 24 unrelated tests skipped,
231.79 seconds, maximum two workers. Real restricted Desk intake preserved
handled/source/job/version/owner records, captured zero models/sends, and drove
the shared currentness fence through signed checkout callbacks with blocked or
healthy booking as expected. Received payments, duplicate receipts, approved
history, exact-owner release and unrelated job controls passed. No migration or
configuration changed. Rollback must preserve clause-local negation and material
evidence checks alongside prior review/payment fences. Recognition remains finite
in vocabulary and clause forms; full/static gates and distinct combined journey
evidence remain outer-pipeline responsibilities.

Arrival attribution and staged legacy readiness
---------------------------------------------

Inbound `turn.recorded` events now retain the IDs of the authorized live candidates
already computed by intake. An explicit turn attribution supersedes that snapshot.
An open which-job hold applies to its listed candidates; closing that hold removes
only its own routing obligation. A material burst routed to one job remains on the
existing communication recovery queue until its current human owner records an
actual disposition with a note. Under human control, the named takeover actor owns
that disposition; otherwise the attribution actor does. When that actor is a
system identity (including automatic `system:desk-intake` attribution under desk
or handyman control), a human with the existing `desk.reply` capability may resolve
it. A different named human or a system caller cannot substitute for the owner.
`tools/v1/intake-currentness-contention.test.ts` covers automatic attribution,
authorized disposition and refused callers. Routing rechecks the full held burst against the
selected job's current quoted line titles, including quantity contrasts that could
not be recognized before job selection. Reading an attributed historical hold
uses the same comparison; attribution alone does not hide a material hold.
The note stays in the erasable exception row.
Routing, disposition and payment retry receipts do not send, refund, change prices
or rewrite approved quote history. Independent case-file scope reviews still block.
Historical attributed material holds remain readable and can be closed with a
note through the existing held-message endpoint; no new case file is created.

`unresolvedAttributionPreflight(scope)` is a read-only, business-scoped report of
unbound, unprocessed inbound sources without explicit attribution, nonempty
recorded candidates or hold provenance. Each entry reports `UNKNOWN`, source and
conversation IDs, and the evidence needed: actual explicit attribution or recorded
candidate provenance, or an existing hold followed by its authorized owner's
recorded disposition. An empty candidate set does not manufacture attribution.
The report neither reconciles data nor certifies freshness. Exercise it on synthetic
fixtures; production reconciliation and deployment are outside this source stage.

The approved `legacy-currentness` decision retains this runtime behavior and requires
Ben's [one-time manual pre-go-live cutover](cutover.md#one-time-inbound-currentness-cutover-before-real-traffic)
for unprocessed, unattributed legacy sources and empty-candidate UNKNOWNs. The
existing conversation fallback is retained for compatibility; it cannot prove that
another job is unaffected by an unbound input. The preflight is read-only evidence,
not a runtime fence, and universal future-arrival protection is not established for
empty-candidate UNKNOWNs. No customer-wide block, guessed candidate backfill or
automatic reconciliation is authorized. The policy decision does not record that
manual cutover has happened, authorize deployment, or waive the normal PR/CI gates
and separate combined four-lane journey acceptance. Recognition of material language
remains bounded to the retained correction, withdrawal, quantity and substrate
vocabulary; indirect or unlisted wording is not universally interpreted. Historical
erased words without a material recovery record do not establish a material
classification and require actual evidence during the manual review.
