# Catalogue quote auto-send

The launch override to the every-quote handyman price check is `quote.auto_send`, per service SKU.
The switch defaults off. The founder can set it on the Autonomy page, reached from founder settings.
The same page shows each SKU's effective level, reviewed evidence and promotion controls.

The pure gate is `skuAutoSendEligibility` in `packages/domain`. Every line must be an active service
catalogue line with high confidence, supported by high-confidence, durable, described customer media
about that exact scope. A generic service photo cannot establish a selected tier or unit count.
An unresolved question, review note, flag, pricing breach, insufficient profit, value above £300,
or SKU without both an auto rung and the required reviewed evidence leaves the normal flow in place.
Open exceptions other than unassigned jobs and delivery failures also prevent auto-send.

The fixed window is the last 50 distinct reviewed cases per SKU. At least 90% must be unedited, with no
high-severity failures. Other actions follow the [desk ladder policy](../packages/desk/README.md). Human checks and
post-hoc reviews feed the same decision log. A rejection or high-severity failure demotes immediately;
a rolling unedited rate below 90% also demotes automatically when a review is recorded.

The settings are `quoting.auto_send.enabled`, `max_value_pence`, and `review_every`
(the latter two under the same `quoting.auto_send.` prefix). The typed desk setter uses `writeSetting`
and keeps history. The launch bounds permit a lower cap and a denser sample,
but do not permit exceeding £300 or sampling less than one in five.
Sampling is deterministic from the version UUID, so retries cannot change a quote's selection.
Selected cases remain on the existing Review page beyond the initial 50-thread sample.

The worker authorizes a current draft through the one price writer, then starts the existing offer
chain and sends through `deliverApprovedQuote` and `sendMessage`. Retries reuse the same decision and
outbound idempotency keys. The gate is rechecked before an unsent authorized quote leaves, including
the kill switch and current ladder evidence. The handyman accepts or declines the fixed pay and
scope; he cannot edit the initial auto-authorized offer. Separate on-site extra work still follows
the [extra-work flow](../packages/quoting/README.md), including edit previews and customer approval.
Proposing or accepting that extra work leaves the original SKU review evidence unchanged; ordinary
initial-quote edits and explicit post-hoc reviews still count. Acceptance of an offer covering that exact current
version satisfies the accepted-assignment review boundary without a human price check.
An operator can still handle exceptions. Booking
continues to require a live accepted lead assignment. New drafts on an already assigned job
remain handyman-checked; an earlier assignment does not accept a replacement version. Three unanswered offers still escalate to Ben.

Reissuing a lapsed auto-authorized quote runs the complete gate again on the new version before
authorizing it, including the current cap, SKU confidence, ladder evidence and profit floor. The new
version gets its own decision event and review-sample evidence. If it no longer qualifies, it returns
to the handyman check and the customer page shows the existing updating state. For example, a £290
quote uplifted to £305 cannot retain agent authorization.

Explicit service SKU intake uses the catalogue pricing path. Catalogue recognition does not override the configured quote drafter. The agent's prompts and tool contracts are unchanged.

`quote.auto_send_decided` records eligibility, closed reason codes, SKU ids and review selection.
The existing `agent.decided` / `agent.decision_reviewed` events hold per-SKU ladder evidence; rationale
words remain in erasable rows. No customer prose is added to events.

`GET /v1/desk/jobs/:jobId/events` is business-scoped and requires `desk.view_all`. It returns sequence
order, exact type/actor/time/subject, payload ids, and closed auto-send assessment metadata. It includes
job-owned subjects and decision rationales/reviews even when older events omitted `job_id`.
Ben's job sheet exposes this in “Why: event record”, filterable by event type and actor.
The test-chat inspector is not on main. By the recorded review decision, its Events tab is an
explicit follow-up when that code lands; the event route and desk view remain available.

Behavior is covered by the SKU domain, quote integration, event-reader, ladder-route and web-screen
tests. No live model is called by these checks; this change does not alter an agent prompt or tool.
