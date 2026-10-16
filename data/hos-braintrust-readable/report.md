# Readable saved C01 pilot

16 October 2026. **Published and verified through the EU API. Browser usability remains unverified because the connected browser needs sign-in.** Firstmate inbox instruction 001 authorized API-only continuation after that access gate. No permissions or public sharing changed.

[Open the readable presentation](https://www.braintrust.dev/app/Handy/p/My%20Project/experiments/hos-readable-v1-comms-2026-10-16T04-06-12.582Z-af91eef8). This exact URL came from Braintrust's experiment summary response. Experiment ID `d95e6ece-008d-40fa-a888-5943501fe822`; private, one presentation root plus 45 imported observed child spans. It represents **zero additional executed trials**, with no new model, judge, customer-message or customer-call execution.

[Original execution and reviews](https://www.braintrust.dev/app/Handy/p/My%20Project/experiments/hos-synthetic-baseline-comms-2026-10-16T04-06-12.582Z-af91eef8) remain untouched. Original ID `7253e109-9643-4265-90c7-4e356e7d3b2b`; source run `comms-2026-10-16T04-06-12.582Z-af91eef8`; dataset `1beebd81-a99d-4fa5-8b31-891f9ba9a66f`, pinned version `1000198040850137266`, C01 candidate record `6574c4517b0d-C01`. All remain synthetic, incomplete, `passed:false`, awaiting human ratings. This presentation is not another independent sample and must not be added to pilot sample size or spend.

## What to click and check after signing in

1. Open the readable link using an authenticated browser with existing project access. Open its single row, **C01 — readable saved conversation — INCOMPLETE (presentation only)**. Root row ID: `5c3aae3d9d6113474a8ffd96dd26cd598db0c23856de9d42b3e4df27bbc0f743`.
2. Inspect **Input**: it contains the complete four-message conversation as role/content entries, in actual captured order, without expanding the original bundle's JSON. Check the user/assistant presentation and scrolling in your browser. **Output** contains a separate plain-text actual-outcomes summary.
3. In the native trace's **Spans** view, expand a turn, scoping/quoting specialist and tool such as `assess_scope` or `named_jobs`. Inspect retained arguments/results, original sequence and timing. Internal activity is explicitly labelled **INTERNAL — not a customer message**. Spans 12 and 13 are **REJECTED DRAFT — not sent**; guard failure 14 explains why, followed by the actual retry.
4. Check the separate outcome: draft quote total 5500p/deposit 1700p, pending `offer.start` with zero attempts, no observed offer rows, absent contractor approval and absent customer quote-link send. The last assistant message is only the captured quote-progress wording. Draft quote claims, scope assumptions and prices remain in details unchanged; they are not presented as sent to the customer or approved as correct.
5. If the interface offers **Thread** or **View in thread**, inspect it and confirm that internal specialist/draft content remains distinguishable from the captured customer conversation. Availability, message rendering and that interaction are **not verified** here. The root Input and Output are the intended reading surface; native Thread may emphasize internal model IO rather than the root transcript.
6. Follow the original link in the root outcome/metadata to review the authoritative original result, labels, scores and comments. No human quality scores were added to this presentation.

These are reviewer checks, not claims of completed UI verification. With `chrome-devtools-axi`, both original and readable links reached the page shell and the alert: “This page is restricted or does not exist. Sign in to verify permissions and access this resource.” See [original-page snapshot](browser-access.txt) and [readable-page snapshot](readable-browser-access.txt). No transcript expansion, tool expansion, outcome visibility, scrolling through conversation or View in thread interaction was possible in that session. No authentication workaround or permissions change was attempted.

## Conversation actually captured

- Customer: Could I get a quote to remove one small curtain bracket from an indoor wall?
- Assistant: Hi, that sounds like a quick one!

  What's the postcode?

- Customer: NG1 1AA.
- Assistant: I've put your quote together. It'll come over once the handyman's checked it.

Those assistant messages come from fake-transport captures matched against sent outbound rows, never selected composer output. Customer messages match recorded inbound rows. Fixture business timestamps differ from execution wall time; saved turn/capture order determines the transcript. Both clocks are retained separately in message provenance. No timestamps or words were invented.

## API verification and retained evidence

The eval-only adapter [braintrust-readable.ts](../../tools/v1/braintrust-readable.ts) reuses the existing publisher transport and fixed EU project/org verification. It loads only the Braintrust key from the authorized mode-0600 file; credentials are never saved. No production composition, database, model client or messaging service is imported. Only experiment creation and inserts into the separate presentation are allowed by this flow. The original experiment and dataset receive read requests only.

[Publication evidence](publication.json), [append-only attempt history](publication.history.jsonl), and [exact local presentation payload](presentation.json) record the result. Before publication, saved C01 output/input were checked against the existing original experiment; retained calls were checked against their frozen canonical hash. Read-back checks cover every transcript, outcome, span input/output, parent/root identity, original order/timing and source metadata, including provider/cost evidence. Pagination retains the newest row version and rejects repeated cursors. Original experiment metadata and rows (including scores, comments and audit data), plus current dataset labels, had equal before/after snapshot hashes:

`d5c5c767fb0e62b9351d96d1ae9d88c05ee9491ae25c17954bbe1e523450b13d`

The initial insert produced all 46 rows but strict verification encountered API-added creator attributes, derived duration and an omitted empty root-parent list. Read-only inspection identified these server enrichments. The verifier now accounts for those exact enrichments while checking source values; retry read back the same experiment and all 46 stable row identities with **zero inserted rows**. No evidence or reviews were overwritten, and the initial failed verification remains in attempt history.

There are exactly 17 recorded model spans, 14 tool spans and 14 other observed spans under the presentation root. Only those observed spans were imported. Queue work was not executed and no span was fabricated for quote sending, approval or an offer. Some quoting service operations have no individually retained tool span; their observed results stay in the quoting span, retained provider evidence and outcome metadata. No tool-call linkage or response is reconstructed where it was not captured.

The original 17 metered provider attempts cost `9.020387999999999` pence. The saved calls file also contains final-call summaries of those same attempts; those are not another 17 calls. Requested models, direct-route records, reported provider responses, tokens, retries, original run/code/source hashes and available costs remain in source metadata. The presentation emits only historical span timing metrics, with no token/cost metrics or new spend accounting. The wrapper is explicitly a presentation container, not an observed execution step.

The retained bundle, calls and executed observer sources remain under [the original evidence directory](../hos-braintrust-connect/baseline/comms-2026-10-16T04-06-12.582Z-af91eef8). No original file was edited. C02–C15 and all unexecuted variants remain unexecuted. Captured fake-provider acceptance does not establish handset delivery; technical correctness, final outcomes and human ratings remain unreviewed. No rewritten claims, invented approvals, missing output reconstruction or screenshot-derived source data was used.

## Official contract consulted

- [Experiment event insertion](https://www.braintrust.dev/docs/api-reference/experiments/insert-experiment-events) documents native `span_id`, `root_span_id`, `span_parents`, inputs/outputs and timing.
- [Experiment creation](https://www.braintrust.dev/docs/api-reference/experiments/create-experiment) documents private experiments, pinned datasets and returning a same-name experiment without modification.
- [Official OpenAPI](https://github.com/braintrustdata/braintrust-openapi/blob/main/openapi/spec.json) supplied the current fetch/pagination, origin, row comments/audit and span type contracts. The adapter uses POST fetch requests for documented cursor support; these are reads.
- [Advanced tracing](https://www.braintrust.dev/docs/instrument/advanced-tracing) documents model input/content fields and native tool spans.
- [Trace inspection](https://www.braintrust.dev/articles/what-does-a-good-ai-agent-trace-look-like) describes Spans, Timeline and Thread across experiment traces. This establishes supported platform concepts, not this account's availability of a particular button.

No official documentation or JSON shape alone proved that **View in thread** is usable on this particular experiment. Authenticated browser inspection remains the explicit limitation accepted for this API-only handoff.

## Validation

Fresh gate-step API verification completed at `2026-10-16T06:27:46.868Z` using only `BRAINTRUST_API_KEY` loaded by the existing credential helper from the explicitly authorized private credential file. The earlier unauthenticated 403 was a credential-setup gap, not evidence that authorized access was denied. The saved-evidence publisher read back the existing private experiment `d95e6ece-008d-40fa-a888-5943501fe822`, verified all 46 stable rows against the saved payload (including four role-ordered messages, separate actual outcomes, specialist/tool IO and parent/root lineage), and inserted **zero rows**. Original experiment/results/reviews and dataset before/after snapshot hashes both remained `d5c5c767fb0e62b9351d96d1ae9d88c05ee9491ae25c17954bbe1e523450b13d`. The fresh attempt is appended to `publication.history.jsonl`; `publication.json` remains identical to the already verified state. Focused verification `pnpm exec vitest run tools/v1/braintrust-readable.test.ts --maxWorkers=2` passed all 8 tests. No new model calls, trials, customer messages, permission changes or original-data writes occurred.

Per Firstmate inbox 002, browser sign-in and UI verification were explicitly waived for this API-only validation. Native rendering, expansion and scrolling remain **unverified for user confirmation**; API structures and lineage do not prove browser usability. No further browser access was attempted.

Targeted Vitest, strict TypeScript and targeted ESLint checks passed during implementation. Tests exercise the actual saved-evidence extraction and mocked API boundary: order, capture-versus-rejected distinction, incomplete status, exact span lineage/timing/tool IO, source and new annotation preservation, stable retries including partial insertion, pagination, server read-back enrichments, fail-closed mismatches, privacy refusal, redaction and no network on import. All test runs use `VITEST_MAX_WORKERS=2` and `--maxWorkers=2`; they perform no live model calls. Live API verification is separately identified above.

No-mistakes owns final validation, push, PR and CI. Browser usability is not a passed check.
