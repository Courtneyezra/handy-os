# Readable pilot: browser access blocked

16 October 2026. **Blocked before implementation/publication. No readable experiment URL has been returned. UI usability is unverified.**

The disposable worktree was verified and branch `fm/hos-braintrust-readable` created. `no-mistakes doctor` passed its required checks. The existing eval-only REST publisher is `tools/v1/braintrust-publish.ts`; the preserved C01 bundle, calls and executed observer sources are under `data/hos-braintrust-connect/baseline/comms-2026-10-16T04-06-12.582Z-af91eef8/`.

## Exact browser blocker

Using `chrome-devtools-axi`, opening the [original C01 experiment](https://www.braintrust.dev/app/Handy/p/My%20Project/experiments/hos-synthetic-baseline-comms-2026-10-16T04-06-12.582Z-af91eef8) returned the experiment page shell, Sign in controls, and this alert:

> This page is restricted or does not exist. Sign in to verify permissions and access this resource.

The [browser accessibility snapshot](browser-access.txt) records that result. The currently connected browser does not establish reviewer access. The task explicitly says to stop if browser access needs login or permissions; work stopped at this gate. No project permissions were changed and no resource was made public. Resumption requires an authenticated browser session with existing access, or firstmate steering that authorizes continuing API work with UI verification deferred.

Reviewer clicks after access is supplied: open the original link above and sign in through the normal Braintrust flow. A readable view has not yet been published, so there are no verified transcript, expandable tool-detail, outcome or View in thread interactions to report.

## API evidence, kept separate

No authenticated API requests, writes or read-back verification were performed in this task before the browser gate. The authorized credential file was not opened. Prior-task API evidence remains in [the original report](../hos-braintrust-connect/report.md) and [baseline sync record](../hos-braintrust-connect/baseline/comms-2026-10-16T04-06-12.582Z-af91eef8/bundle.json.sync.json); it is not fresh verification by this task.

The original experiment ID is `7253e109-9643-4265-90c7-4e356e7d3b2b`, project `34438dea-264c-4340-85e8-303a40c812ee`, dataset `1beebd81-a99d-4fa5-8b31-891f9ba9a66f`, pinned version `1000198040850137266`. Local evidence remains `incomplete`, `passed:false`, awaiting human review. It contains two customer turns, captured fake-transport replies, native observer span records including model/tool details and rejected composition evidence, plus separate deterministic outcomes. None of the original evidence, labels, reviews, scores or provider-cost evidence was edited. No additional executed trial, model call, judge call or customer message occurred.

## Documentation consulted before the gate

- [Official experiment event insertion API](https://www.braintrust.dev/docs/api-reference/experiments/insert-experiment-events).
- [Official advanced tracing guide](https://www.braintrust.dev/docs/instrument/advanced-tracing).
- [Official trace inspection article](https://www.braintrust.dev/articles/what-does-a-good-ai-agent-trace-look-like).

These describe native spans and message fields, but do not establish that this specific saved-evidence adapter or experiment offers a usable View in thread interaction. That requires implementation, API read-back and authenticated browser inspection. No JSON-shape-based UI claim is made.

No implementation tests or no-mistakes pipeline were started; this is a blocker report, not a completed delivery.
