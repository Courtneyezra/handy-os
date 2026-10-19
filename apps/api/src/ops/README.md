# The ops console's routes (WP9)

Each area of the console in its own file, mounted from `index.ts` and served by `serve.ts`.

## Metrics, the eval view and the config viewers

| Rule                                                                                                                                                                                                             | Where                                              | Proved by                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The metrics of PRD.md section 10 are counted from the event record alone, for the last closed London week and the five before it                                                                                 | `../views/ops-metrics.ts`                          | `../views/ops-metrics.test.ts`: "match the event log, week by week, and count nothing of the other business" (WP9 done-when: metrics match the event log in a reconciliation test) |
| Time to quote sent runs from the lead to the first send of the quote link, in working minutes; callback time to Ben's first call; a lead is an eligible customer inbound after a week with none from that person | `../views/ops-metrics.ts`                          | `../views/ops-metrics.test.ts`: "reads the closed week as the story says it went"                                                                                                  |
| Gate precision uses the desk's readGatePrecision; its definition is owned by [the domain guide](../../../../packages/domain/README.md#gate-precision-srcgate-precisionts)                                        | `../views/ops-metrics.ts`                          | `insight.test.ts`: "answer the metrics for the last closed week, with no gate data when there are no passes"                                                                       |
| The eval view follows the [eval history contract](../../../../packages/evals/README.md); live results and label self-checks are separate                                                                         | `packages/evals/src/eval-history.ts`, `insight.ts` | `packages/evals/src/eval-history.test.ts`; `insight.test.ts`: "says there is no eval source rather than inventing runs"                                                            |
| The config viewers only read; unwired sections name their owner and show no configuration, including the taxonomy viewer pending integration                                                                     | `../views/ops-config.ts`                           | `insight.test.ts`: "shows the approved templates, and names the package that owns each config not on main"                                                                         |
| Metrics, evals and config are the desk's to read (`desk.view_all`) and nobody else's                                                                                                                             | `insight.ts`, `serve.ts`                           | `insight.test.ts`: "are the desk's to read and nobody else's"                                                                                                                      |

Balance failure webhooks check the outstanding invoice balance under the same invoice lock used by
settlement. A paid invoice clears its failure card even after delayed failures. Proved by
`../quote-page.test.ts`: "links the balance invoice once the work is finished…".

Review cases expose their conversation id, and review and escalation screens render the thread
through `deskThread` and the existing case-file reader. Proved by `ladder.test.ts`, `threads.test.ts`,
and the web tests `OpsReview.test.tsx` and `DeskExceptions.test.tsx`.

The conversation includes unresolved channel holds as well as case-file turns, deduplicated by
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

No-job SMS/email enquiries retain their conversation ID on every stored exception card. The existing
thread read merges recorded channel turns with case-file turns by ID, including intake before a case
exists. `threads.test.ts` covers the queue projection, inbound message and takeover for both channels.
