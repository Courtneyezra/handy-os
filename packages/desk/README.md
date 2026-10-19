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
| `src/render.ts`, `src/sms.ts`                | How one reply is laid out for WhatsApp, SMS and email, and what the desk reads of the channel and its window                                          |
| `src/call-offer.ts`                          | The call offer: who is offered a call, when, what an answer to it means, and its one nudge (rulings 250, 258, 259)                                    |
| `src/person-reply.ts`                        | A person's own words to a customer: the operator's, and the assigned handyman's with the desk's full checks (ruling 262)                              |
| `src/route-types.ts`, `src/lane-registry.ts` | The router's vocabulary as the record stores it, and which lane answers which intent                                                                  |

Tracing now belongs to [@handy-os/telemetry](../telemetry/README.md).

`transitionJobStage` in `src/transition.ts` owns stage writes, validating moves through
`@handy-os/domain` before writing the row and `job.stage_changed` in the caller's transaction.
[Transition tests](src/transition.test.ts) prove refusals leave no write and retries are idempotent;
[domain tests](../domain/src/transition.test.ts) prove the allowed moves and terminal stages.
`src/decision-log.ts` records decisions and human reviews through the event path, with each
decision's one-line rationale in its own erasable `decision_rationales` row that the event names by
`decisionId`; `readDecisionLog` joins them back together, with the rationale null once erased.
[decision-log tests](src/decision-log.test.ts) prove validation, retry handling, the join and business isolation.
`src/gate.ts` puts the gate on that log (WP4): `recordGateDecision` records a verdict as
`gate.pass` or `gate.fail` by the lead agent and a quoter reopen as `gate.reopen` by the quote agent,
with ids and short identifiers only (category, taxonomy version, reason, next step, the reopened
keys). `readGatePrecision` computes gate precision (PRD.md section 10) from the decision and quote records: each
pass from the decision log against its quote's own events on the job, the engine's draft against
the version the handyman approved, comparing stable line identities; all passes count in the denominator, including reopened passes and passes with no
approved quote, which are pending. [Gate tests](src/gate.test.ts) ("gate reopens on quoter questions")
prove the pass, reopen, fail and pass sequence on the log, that only the quoter's field remains,
and the metric's pending, reopened and minor-edit counts. The gate is not called in production
until WP3's turn loop calls it.

Nothing here sends a message or reads a diary. It keeps the conversation record (the `case_files`
row), projects confirmed enquiry facts into the service property and job through
`src/enquiry-projection.ts`, and keeps Ben's exceptions queue (the `exceptions` table:
`raiseException` in `src/exceptions.ts`). A message leaves only through the outbound gate
(`@handy-os/comms`); the model layer, the router, the specialists and the turn loop that use this
package are `@handy-os/agents`, and the worker that hands a turn to the desk is `apps/worker`.

Not here yet: the inbox and the knowledge base's own store. Contact ownership is held by
`@handy-os/comms`; see the [product guide](../../README.md#s9--messages-and-calls).

The [communication recovery guide](../../docs/comms-recovery.md) owns recovery producers,
dispositions, diagnostic retention and erasure, and migration/rollback requirements.

## Fresh-enquiry projection

`projectEnquiry` records the confirmed full postcode, property link and intake work through
`withBusiness` and `appendEvent` before pricing queues an offer. A postcode-only property is
provisional for that enquiry; a confirmed full address can share an existing property. A corrected
door retains known postcode coordinates only within the same postcode. Unknown placement cannot
be matched and goes to Ben; the worker's local postcode directory is configured in
[deployment](../../docs/deploy.md).

A volunteered `service_address` fact supplies line 1, optional line 2, town and postcode. No door
is inferred from a postcode, and projection adds no pre-quote address or access question.
`serviceAddressOf` is the shared full-address check for checkout, invoice issuance, balance
presentation and setting off for a visit.

The shared API job read uses the current quote for projected titles, scope lines, materials
(including unit costs) and pre-booking duration. Intake detail is matched by `lineId` to the
quote's `lineKey`, so renamed work retains its detail and removed work disappears. The
[projection tests](src/enquiry-projection.test.ts) and
[job-pack view tests](../../apps/api/src/views/enquiry-pack.test.ts) cover these boundaries.

Most of this package was lifted from `handyservices-app`. What came from where, what changed, and
the classification pass are in [`docs/desk-lift-provenance.md`](../../docs/desk-lift-provenance.md).

## Rulings a file holds

A rule cites the ruling it comes from in a comment beside it ("answer N" in a lifted comment is
ruling N of `docs/rulings.md`). The four this package was built to honour:

| Ruling | Where                                                                                                                                                             |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 257    | No day-of-job question while scoping: `@handy-os/agents` `scoping-tools.ts`, `assessScope` / `nextQuestion`; the belt on the reply, `guards.ts`, `checkAskLedger` |
| 258    | [Call-first behavior](../../README.md#notification-and-message-tone): `call-offer.ts`, `notTheMoment`                                                             |
| 259    | Never to a customer who has already rung: `call-offer.ts`, `hasRung`                                                                                              |
| 262    | A handyman's message gets the desk's full checks: `person-reply.ts`, `checkPersonMessage`                                                                         |

## Tests

`pnpm test`. Test people are invented, phone numbers are in Ofcom's drama ranges and email addresses
are under `.invalid` (`src/testing.ts` has the drama customer).

For payout exception behavior and its regression evidence, see
[the money guide](../money/README.md#the-rules).

Router decisions made before case selection are `router.decided` events on the inbound turn.
Their rationale uses the same erasable `decision_rationales` store as case decisions; erasure follows
either reference (`packages/compliance/src/erasure.test.ts`). Case decision logs also include router
decisions for turns attributed to that case's job (`apps/worker/src/case-routing.test.ts`).
