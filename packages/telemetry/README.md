# @handy-os/telemetry

OpenTelemetry for both processes (TECHNICAL-DECISIONS.md, decision 20).

| Here               | What it is                                                                                                                                               |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/spans.ts`     | The span API every step of the desk is recorded through: `span`, `note`, `traceLabel`, `withTraceAttributes`. A no-op until a provider is installed      |
| `src/gen-ai.ts`    | The hand-written `gen_ai.*` attributes of a model call and a tool execution: operation, provider, models, tokens, cache reads and writes, cost           |
| `src/collector.ts` | `TraceCollector` and `withTrace`: the spans of one run in memory, in the shape the journey readers keep. The eval runners and the tests use it           |
| `src/node.ts`      | `startTelemetry`: the Node SDK with auto-instrumentation and OTLP/HTTP exporters for traces, logs and metrics, from `OTEL_EXPORTER_OTLP_*`               |
| `src/preload.ts`   | The process preload (`node --import dist/telemetry.js dist/worker.js`): the ESM instrumentation hook, then the SDK for the service the environment names |

## What leaves the process

A span exported from production carries ids and state: the kind of step, `handy.business_id`,
`handy.event_id`, the model, the tokens, the cache reads and writes, the cost in pence, the outcome.
A span's words (a prompt, a reply, a tool's answer) are kept only inside a collector's `withTrace`,
which the eval runners use and no production process calls. `src/node.test.ts` proves an exported
turn carries the business, the event and the GenAI counts and never the words; `src/spans.test.ts`
proves the collector keeps the shape the runners read. Credential-bearing quote and invoice URL
segments are replaced with `:token` at the exporter boundary, including automatic HTTP spans;
`src/http.test.ts` proves incoming requests export redacted URLs while ordinary paths stay unchanged.

## Destinations

Traces go to Railway's receiver and logs and metrics to Grafana Cloud or Axiom; which is
configuration, never code. The standard variables are read: `OTEL_EXPORTER_OTLP_ENDPOINT` for every
signal (the signal's path is appended), or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`,
`OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` and `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` each on its own, with
`OTEL_EXPORTER_OTLP_HEADERS` or a per-signal `..._HEADERS` for the credential. With none set, nothing
starts and nothing leaves the process, which is how every check runs.

WP0's done-when line "traces for one full turn are visible in Railway with token usage and
`business_id`" needs a deployed worker with a receiver configured; this package is the part of it
that can be proved here.
