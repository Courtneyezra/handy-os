# @handy-os/telemetry

OpenTelemetry for both processes (TECHNICAL-DECISIONS.md, decision 20).

| Here                  | What it is                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/spans.ts`        | The span API every step of the desk is recorded through: `span`, `note`, `traceLabel`, `withTraceAttributes`. A no-op until a provider is installed         |
| `src/gen-ai.ts`       | The hand-written `gen_ai.*` attributes of a model call and a tool execution: operation, provider, models, tokens, cache reads and writes, cost              |
| `src/collector.ts`    | `TraceCollector` and `withTrace`: the spans of one run in memory, in the shape the journey readers keep. The eval runners and the tests use it              |
| `src/node.ts`         | `startTelemetry`: the Node SDK with auto-instrumentation and OTLP/HTTP exporters for traces, logs and metrics, from `OTEL_EXPORTER_OTLP_*`                  |
| `src/langfuse.ts`     | The Langfuse span processor beside the OTLP exporter, from `LANGFUSE_*`: our own spans, each given its Langfuse observation type, session and metadata      |
| `src/export-watch.ts` | The exporter wrapper that writes an error line when a destination starts refusing spans, hourly while it refuses, and an info line when it takes them again |
| `src/preload.ts`      | The process preload (`node --import dist/telemetry.js dist/worker.js`): the ESM instrumentation hook, then the SDK for the service the environment names    |

## What leaves the process

A span exported from production carries ids and state: the kind of step, `handy.business_id`,
`handy.event_id`, the model, the tokens, the cache reads and writes, the cost in pence, the outcome.
A span's words (a prompt, a reply, a tool's answer) are kept only inside a collector's `withTrace`,
which the eval runners use and no production process calls. `src/node.test.ts` proves an exported
turn carries the business, the event and the GenAI counts and never the words; `src/spans.test.ts`
proves the collector keeps the shape the runners read. Credential-bearing quote and invoice URL
segments are replaced with `:token` at the exporter boundary, including automatic HTTP spans;
`src/http.test.ts` proves incoming requests export redacted URLs while ordinary paths stay unchanged.

## Collector retention

Collected spans retain the external OpenTelemetry trace ID and span/parent IDs, with complete
input/output text inside `withTrace`. `TraceCollector` is bounded by default; `coverage` reports
dropped spans and whether retention is complete. Synthetic journey inspectors use unbounded
retention. See the [bench guide](../../tools/bench/README.md) for inspection and persistence.

`since(seq)` returns only finished spans, ordered by their start sequence. `cursor` advances when
a span starts, so polling only after that cursor can miss an earlier span that finishes later.
Readers needing complete live evidence must refresh finished spans independently of state changes
and deduplicate by span identity, as the conversation inspector does. Retention coverage does not
mean all in-flight work has finished.

## Destinations

Traces go to Railway's receiver and logs and metrics to Grafana Cloud or Axiom; which is
configuration, never code. The standard variables are read: `OTEL_EXPORTER_OTLP_ENDPOINT` for every
signal (the signal's path is appended), or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`,
`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` and `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` each on its own, with
`OTEL_EXPORTER_OTLP_HEADERS` or a per-signal `..._HEADERS` for the credential. OTLP and Langfuse are configured independently; with neither destination
configured, nothing starts and nothing leaves the process.

## Langfuse

The same spans also go to Langfuse when `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and
`LANGFUSE_BASE_URL` are all set (the names the nightly eval export reads; the base URL must be https,
`https://cloud.langfuse.com` for the EU cloud). With any one unset, Langfuse export is disabled; OTLP export is independent. It is a span processor on the same SDK (`@langfuse/otel`), not a second tracing path:
the desk records each step once, and Railway's receiver and Langfuse both read it.

Only spans of the `handy-os` tracer go; an auto-instrumented database query or HTTP call is
Railway's to show. Each is sent as a copy carrying Langfuse's vocabulary, so the OTLP export is
unchanged:

| Ours                                   | In Langfuse                                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `handy.kind`                           | the observation type: a turn and a clock pass an `agent`, a specialist an `agent`, a model call a `generation`, a guard a `guardrail`, a tool a `tool` |
| `caseId` on a turn or clock pass       | `handy.case_id` on every span inside it, and the trace's session, so a case's turns are one session                                                    |
| `handy.business_id`, `handy.event_id`  | filterable trace metadata (`business_id`, `event_id`, `case_id`)                                                                                       |
| the `gen_ai.*` model, tokens and cache | the generation's model and usage, which Langfuse prices; usage is set explicitly, because our input count already leaves the cache out                 |
| `handy.error`, `handy.flag`            | the level, `ERROR` or `WARNING`                                                                                                                        |
| `HANDY_HOST`, the application version  | the environment and the release                                                                                                                        |

Before enabling export, the no-training processor agreement must be in place; see the
[processor register](../../docs/compliance/processors.md). An observation has no input or output: a span's
words are dropped, a credential-bearing path is cut to `:token`, and an email address or a phone
number in any string is masked. There is no setting that sends a prompt, a reply or a person's
details; a later need for one is a processor-register change first. `src/langfuse.test.ts` proves it.

## When Langfuse stops taking spans

Langfuse's allowance is per organisation and counts every observation and score, from production
and from the evaluation harness alike. On the free plan (50,000 a month, renewed monthly) it ran
out on 7 Dec 2026; Langfuse then answered every export with 403 until the allowance renewed, and
nothing in production's logs said so. Now the processes say so themselves, as lines the
[production error sweep](../../docs/error-sweep.md) reads, each with `about: "langfuse export"`:

| Line                                                    | When                                                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| error, `Langfuse refused spans: HTTP 403 Forbidden`     | The first export Langfuse refuses, then once an hour while it keeps refusing, with the spans lost so far |
| info, `Langfuse took spans again after refusing them …` | The first export that lands after a refusal                                                              |
| info, `Langfuse took this process's first spans`        | The first export that lands after the process starts: a release's proof that export works                |
| error, `Langfuse export is off: …`                      | At start, when some `LANGFUSE_*` variables are set but not a working set; names variables, never values  |

403 is Langfuse's answer when the organisation's allowance has run out (its organisation billing page
shows the usage) and 401 when the keys are wrong. `src/export-watch.test.ts` proves each line through
the real exporter against a local server.

For WP0's deferred Railway verification, follow the
[staging sign-off checklist](../../docs/staging.md#iphone-and-end-to-end-sign-off).
