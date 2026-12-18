# OpenTelemetry export (decisions 045 and 054)

Two entries. `index.ts` is loaded by every service and holds no SDK: per-signal
selection (`config.ts`, `signals.ts`), `startOtelExport`, the trace slot and
attribute allow-list (`trace-sink.ts`) and the request and agent-call span rules
(`request-tracing.ts`). `sdk.ts` is imported only by each service's `otel-export.ts`,
which is its own bundle file loaded only when a signal is selected.

Selection never throws: off, refused with a fixed reason, or on. A refusal turns only
that signal off. Traces and logs are `http/protobuf` only.

`startTelemetry` starts metrics (`metrics.ts`), traces (`traces.ts`) and logs
(`logs.ts`) on private providers, never the global ones. Traces and logs go through one
`BoundedBatch` each: synchronous constant-time push, at most 2048 queued, 512 a batch,
one request in flight; a full queue or a failed or late batch drops and counts. Close
waits at most 2 s per signal and never rejects.
Every exporter resolves the collector name through `collector-lookup.ts`: one lookup per
name at a time, a failure held 10 s, so an absent collector never fills libuv's thread pool.

Spans carry only `allowedSpanAttributes` keys and UUID ids; log records only
`productLogRecord` fields from structured stderr JSON lines. Standard output, URLs,
headers, bodies, scripts and error text never pass. Diagnostics are fixed lines at most
once a minute (`reporting.ts`).

With export off a request hook costs one empty-slot read; nothing is loaded or started.
Contract: docs/system/contracts/telemetry-export.md.
Checks: npx vitest run contracts/test/otel-export app/test/runner/tracing.test.ts
app/test/http/request-tracing.test.ts agent/test/transport/request-tracing.test.ts.
