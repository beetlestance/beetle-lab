# Decision 054: Opt-in OpenTelemetry traces and logs

Status: accepted on 16 December 2026. It extends [decision 045](045-opentelemetry-export.md)
(metrics) to the two signals it left out, and builds what remained of the backlog's
"OpenTelemetry export" clause. Behaviour: [telemetry export](../system/contracts/telemetry-export.md).

## Decision

- **Same switch, standard settings.** Traces turn on with `OTEL_EXPORTER_OTLP_ENDPOINT` or
  `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, logs with that base or `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`.
  `OTEL_TRACES_EXPORTER=none` or `OTEL_LOGS_EXPORTER=none` turns one off; `OTEL_SDK_DISABLED`
  turns all off. With no endpoint nothing changes: the SDK stays in the unloaded `otel-export.js`.
- **A small, fixed set of spans.** One server span per public API request and per private agent
  request, and one client span per backend-to-agent call, which sends a W3C `traceparent` so the
  agent's span joins the backend's trace. Each is named by method and route template; agent calls
  carry a `beetle.phase` (dispatch, status, events, acknowledge, cancel, collection,
  finalization, retirement, export, live, capacity). Health probes are never spans. No span is
  opened inside a use case, a database call or k6.
- **Allow-listed attributes.** Method, route template, status code, `error.type` (a status or
  `transport`, `response`, `aborted`), phase, component, and identifiers only as UUIDs under
  `beetle.<name>.id`. Every other key is dropped. URLs, query strings, headers, request and
  reply bodies, suite scripts, secrets and k6 output have no key to travel under.
- **Logs are the existing structured lines.** The service's JSON stderr lines with a fixed
  `component` and `event` become log records; free-text lines and standard output (which carries
  the startup token) never do. Each field passes only as a number, a boolean or fixed text
  without spaces or slashes, at most 16 per record, so the redaction the services already apply
  ([decision 028](028-enum-only-native-diagnostics.md)) is checked a second time rather than trusted.
- **Sampling.** `OTEL_TRACES_SAMPLER` with the standard default `parentbased_always_on`, so the
  agent follows the backend's decision; `traceidratio` forms read `OTEL_TRACES_SAMPLER_ARG`.
- **Bounded, never blocking.** One queue per signal, at most 2048 records, batches of at most
  512, one request in flight, read from the standard `OTEL_BSP_*` and `OTEL_BLRP_*` variables,
  which can lower these ceilings but not raise them. A full queue drops the new record; a failed
  or late batch is dropped. Both are counted and logged at most once a minute without error
  text. Ending a span or writing a line is synchronous and constant time.
- **Protobuf only for these signals.** `http/json` refuses traces and logs (metrics keep it), so
  the image adds two exporters, not four.

## Why

Metrics show that a queue or a stall exists, not where a slow request or a stuck collection
spent its time across the backend and the agent. Request and call spans answer that from
boundaries that already exist: the run lifecycle phases are already distinct private calls.
Logs already leave each service as fixed-code JSON, so reading those lines adds no second
logging path for code to keep consistent.

## Alternatives

- **Auto-instrumentation or the global tracer:** rejected for the reasons in decision 045; a
  private provider also keeps any third-party code from emitting through Beetle Lab's exporter.
- **Spans for whole runs:** rejected. A run lasts minutes to hours and is already a Run with
  events; a span per lifecycle call is short, bounded and correlates through the attempt id.
- **A logger API at every call site:** rejected. It touches every diagnostic for no new field.
- **Off unless a Beetle-specific flag is set:** rejected; standard OTLP semantics export every
  signal for an endpoint, and `OTEL_*_EXPORTER=none` is the standard opt-out.

## Consequences

- With export off, each request pays one empty-slot check in two hooks; the backend-to-agent
  call pays one. The `telemetry` qualification profile still runs with export off.
- Adds `@opentelemetry/sdk-trace`, `sdk-logs`, `exporter-trace-otlp-proto` and
  `exporter-logs-otlp-proto`, bundled only into `otel-export.js`.
- An endpoint set for 2.3.0 metrics now also exports traces and logs unless switched off.

## Review triggers

Revisit if a collector needs `http/json` for traces or logs, if a use case needs its own span,
if a diagnostic line needs free text, or if export is wanted inside the qualified path.
