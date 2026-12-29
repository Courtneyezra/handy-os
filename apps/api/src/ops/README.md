# The ops console's routes (WP9)

Each area of the console in its own file, mounted from `index.ts` and served by `serve.ts`.

## Metrics, the eval view and the config viewers

| Rule                                                                                                                                                                                                             | Where                                              | Proved by                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The metrics of PRD.md section 10 are counted from the event record alone, for the last closed London week and the five before it                                                                                 | `../views/ops-metrics.ts`                          | `../views/ops-metrics.test.ts`: "match the event log, week by week, and count nothing of the other business" (WP9 done-when: metrics match the event log in a reconciliation test) |
| Time to quote sent runs from the lead to the first send of the quote link, in working minutes; callback time to Ben's first call; a lead is an eligible customer inbound after a week with none from that person | `../views/ops-metrics.ts`                          | `../views/ops-metrics.test.ts`: "reads the closed week as the story says it went"                                                                                                  |
| Gate precision uses the desk's readGatePrecision; its definition is owned by [the domain guide](../../../../packages/domain/README.md#gate-precision-srcgate-precisionts)                                        | `../views/ops-metrics.ts`                          | `insight.test.ts`: "answer the metrics for the last closed week, with no gate data when there are no passes"                                                                       |
| The eval view follows the [eval history contract](../../../../packages/evals/README.md); live results and label self-checks are separate                                                                         | `packages/evals/src/eval-history.ts`, `insight.ts` | `packages/evals/src/eval-history.test.ts`; `insight.test.ts`: "says there is no eval source rather than inventing runs"                                                            |
| The config viewers only read; templates, effective discount tiers and the taxonomy are available; business facts and state config name their owner without showing substitute data                               | `../views/ops-config.ts`                           | `insight.test.ts`: "shows the approved templates, and names the package that owns each config not on main"                                                                         |
| Metrics, evals and config are the desk's to read (`desk.view_all`) and nobody else's                                                                                                                             | `insight.ts`, `serve.ts`                           | `insight.test.ts`: "are the desk's to read and nobody else's"                                                                                                                      |

## The Offers page

`deskOffers` reads the calendar, and `deskOfferSave` and `deskOfferEnd` add, change and end an offer, in
`offers.ts`. They are the founder's and Ben's alone (`offers.manage`), and each write is
`setOffers` or `endOfferNow` in `@handy-os/quoting`, the `marketing.offers` setting's one writer. Days
are UK days: an offer opens at the start of its first day and closes at the end of its last. An overlap,
a last day before the first and a first day already gone are refused (`overlap`, `ends_before_start`,
`past_start`). Once an offer has started its dates and gift are fixed and only its words and snow change
(`terms_fixed`); End now takes only a live offer (`finished` otherwise). A 25th offer is `too_many`, never
`overlap`. A save, End now and an approved draft each read, check and write the whole list under one lock
(`lockOffers`), so none loses another's write. Only the words an approved draft wrote with `{minimum}` and
nobody has rewritten follow a changed gift minimum; words a person wrote, and any pound amount in them, never
change. The text and the minimum the code last filled live in its own setting, `marketing.offer_filled_words`, not in the offers, so a
release that reads each offer strictly still reads them all; words that no longer match it (a person's rewrite, or
a rollback's edit) are left alone.

`deskOffers` also lists the offer drafts waiting for the founder's yes (`drafts`): words, dates, snow and the gift
the code would copy, shown to Ben as well and drawn dashed and marked Draft. Only the founder, who alone holds
`growth.approve`, approves one, in `growth.ts` through the same `saveOffer`, so every refusal above holds for a
draft too; the approval carries the gift revision the panel showed and is refused (the bare code `gift_changed`, nothing
recorded) when the code would now copy another gift; a draft always adds an offer and never changes one that has started. Proved by `offers.test.ts`,
`growth-offers.test.ts` and the web tests `DeskOffers.test.tsx` and `FounderGrowthDrafts.test.tsx`.

Balance failure webhooks check the outstanding invoice balance under the same invoice lock used by
settlement. A paid invoice clears its failure card even after delayed failures. Proved by
`../quote-page.test.ts`: "links the balance invoice once the work is finished…".

Review cases and exception cards render available threads through `deskThread`; job-backed cards
resolve the conversation through `deskJobThread`. Proved by `ladder.test.ts`, `threads.test.ts`,
and the web tests `OpsReview.test.tsx` and `DeskExceptions.test.tsx`. The job page uses the
same routes, proved by `MarkScoped.test.tsx`.

`deskMarkScoped` (in `threads.ts`) marks a job's case scoped through `markCaseScoped` in
`@handy-os/desk`: 404 when the job has no case, 409 `past_the_gate` or `needs_type_and_location`.
Proved by `mark-scoped.test.ts` and the journey `ben-marks-case-scoped`.

The conversation includes recorded channel turns as well as case-file turns, deduplicated by
turn id and ordered by time. Proved by `threads.test.ts`: "includes held channel messages not yet
in a case, once and in order".

Complaint cards and escalations whose classification includes `complaint` are excluded from exceptions
per week, including those with a higher-ranked primary reason. The raised event preserves the full
escalation classification.
Proved by `../views/ops-metrics.test.ts` through raw-event reconciliation and the closed-week story.

Messages per case counts each outbound agent turn once at its first `turn.sent` time, excluding
pending and failed attempts. Proved by `../views/ops-metrics.test.ts` in the closed-week story and
independent raw-event reconciliation.

The discount tiers viewer reads the effective configuration through `@handy-os/quoting`'s
`loadFlexConfig`, including the business's overrides and repository defaults. `insight.test.ts`
covers both sources and business separation.

The taxonomy viewer reads `GATE_TAXONOMY` through `@handy-os/contracts`, including categories,
required fields, evidence types and thresholds. Its status remains visible as Draft until confirmed
in the source. `insight.test.ts` checks the source payload; the web's `OpsConfig.test.tsx` checks the
draft marker and field rendering.

No-job SMS/email enquiries retain their conversation ID on stored exception cards, including intake
before a case exists. `threads.test.ts` covers the queue projection, inbound message and takeover for
both channels.
