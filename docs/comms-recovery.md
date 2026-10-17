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
expiry, a new claimant can retry recovery. The rollback and successful one-card retry control live
in `tools/v1/communication-recovery.test.ts`. For ownership predicates, see
[queue settlement](deploy.md#stopping-and-redeploying).

The public desk enriches cards from existing erasable conversation, turn and case records. It shows
the request, original message, relevant outgoing words, failure evidence, current role owner,
conversation control, a review deadline and the next action. A role assignment or card read is not a
human acknowledgement. Creation is recorded by `exception.raised`; notification and acknowledgement
are explicitly `not_recorded`. The review deadline is 30 minutes from the original hold/failure,
remains stable across retries, and is visible on the card. This change does not add a notification
sink, an acknowledgement action or a timed escalation job.

An operator closes a recovery through the existing resolve route using `cleared` and a nonempty
actual disposition note. Other result words such as `sent` are refused for recovery cards. The note
and deciding party are recorded on the exception, and the underlying held item is released in the
same transaction. A named human approver or landlord rule is preserved: a desk role alone cannot
release that authority. A held item released through another existing case operation also closes its
projection on the durable save. Closing a recovery does not certify a provider delivery or that a
customer received an answer; those require their own evidence. It never resumes automation. STOP
holds remain intentionally silent and are not projected as generic failures. A human-controlled
conversation remains under human control throughout recovery.

## Verification

`tools/v1/communication-recovery.test.ts` runs the real inbound consumer and authenticated desk API on
isolated two-business PGlite databases. Scripted models, fake transport and blocked external HTTP are
used throughout. It covers normal D1 exhaustion, public W4/W5 visibility, source/failure evidence,
stable retry identity, business separation, required disposition, atomic recovery-write failure, release projection, named-approver authority, intentional
STOP silence and retained human control. It asserts both final captured words (including deliberate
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
predicates. This recovery repair alone does not establish stale-claim safety. The delivery lane must
consume the real shared producer before its acceptance can be claimed.

## Remaining launch limits

The batch remains incomplete until the commissioned combined journey runs both consumers against the
landed repairs: new quote, rapid correction, mixed question/no-call, draft revision, simulated
failure, visible recovery, authorized human takeover and resolution. Its assertions must include
actual captured words and business/customer/job/version/owner records with no lost obligation,
stale settlement or duplicate action. Nothing here substitutes for that integration.

General-question/booking/quote-reader capability gaps and unsupported booking/approval language
remain launch risks. This change does not expand those capabilities, prove model semantic support,
or establish real provider delivery or field human completion. Operator messaging/takeover service
seams exercised by the synthetic tests do not imply a new browser messaging/takeover flow. No
staging data, paid models, live provider calls or production writes were used.

## Authorized staged delivery integration

The original communications reliability batch and its shared repair contract explicitly authorize
this delivery seam. The recorded peer consumer commit
`7ce8650f79f02c5dbe2f86c36512a03c5b3a6734` (not merged here) calls
`raiseCommunicationRecovery` from `packages/comms/src/gate.ts` with `conversationId`, `jobId`,
`sourceId: delivery:<turn id>`, `failureKind: delivery_unknown`, `turnId`, `by` and `at`.
These arguments match the exported input contract and the focused producer scenario.
The peer commit object is unavailable in this isolated worktree, so its implementation has not
been independently re-read during this fix phase. The peer worker invokes its
`reconcilePendingSends` before inbound dispatch. This is recorded peer evidence supplied by the
batch decision; it is not a production caller in this worktree or proof of combined acceptance.
The original batch contract is recorded at
`/home/fleet-max/firstmate/data/hos-comms-repairs-contract.md`.

The recovery card reads the source outbound turn's current stored status on every request.
A later recorded delivery remains factual evidence alongside the original failure kind; it does
not acknowledge or resolve the recovery. Combined landed integration remains a batch acceptance gate.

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
