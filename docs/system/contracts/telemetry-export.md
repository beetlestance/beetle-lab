# Telemetry export

The backend and the agent can send their own metrics, traces and logs to an operator's
OpenTelemetry collector over OTLP ([decision 045](../../decisions.md#045-opt-in-opentelemetry-export-of-beetle-labs-own-metrics)
for metrics, [decision 054](../../decisions.md#054-opt-in-opentelemetry-traces-and-logs) for traces and logs).
Export is opt-in through the standard `OTEL_*` environment and is off by default.

## Selection

`selectSignal` in `contracts/src/otel-export/config.ts` (with `selectOtelExport` for
metrics and `selectTraceExport`, `selectLogExport` in `signals.ts`) is pure and never throws.
Each signal (`METRICS`, `TRACES`, `LOGS` below as `<S>`) is selected on its own: `off`,
`refused` with a fixed reason, or `on` with a frozen configuration.

| Rule                                                                                                                 | Result                                           |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Neither `OTEL_EXPORTER_OTLP_ENDPOINT` nor `OTEL_EXPORTER_OTLP_<S>_ENDPOINT` is set (blank counts as unset)           | `off`                                            |
| `OTEL_SDK_DISABLED=true` (any case) or `OTEL_<S>_EXPORTER=none`                                                      | `off`                                            |
| An endpoint that is not an absolute `http:` or `https:` URL                                                          | `invalid_endpoint`                               |
| `OTEL_<S>_EXPORTER` other than `otlp` or `none`                                                                      | `unsupported_exporter`                           |
| A protocol other than `http/protobuf` (the default) or `http/json`, including `grpc`; `http/json` for traces or logs | `unsupported_protocol`                           |
| `OTEL_TRACES_SAMPLER` not one of the six standard `always_*`, `traceidratio` and `parentbased_*` names               | `unsupported_sampler`                            |
| A header or resource attribute that is not `key=value` with a token key and a percent-decodable value                | `invalid_headers`, `invalid_resource_attributes` |
| Compression other than `gzip` or `none`                                                                              | `invalid_compression`                            |

- A signal endpoint is used as given; the base endpoint gets `/v1/metrics`, `/v1/traces` or
  `/v1/logs` appended.
- Each `OTEL_EXPORTER_OTLP_<S>_*` value overrides its `OTEL_EXPORTER_OTLP_*` counterpart;
  signal headers are merged over the base headers. A refusal turns only that signal off and
  logs `Beetle Lab OpenTelemetry[ traces| logs] export is off: <reason>.`
- `OTEL_METRIC_EXPORT_INTERVAL` (default 60000 ms, accepted 1000 ms to 24 h),
  `OTEL_METRIC_EXPORT_TIMEOUT` (default 30000 ms) and `OTEL_EXPORTER_OTLP_TIMEOUT`
  (default 10000 ms) fall back to their defaults when not a whole number in range. Both
  timeouts are capped at the interval.
- Traces read `OTEL_BSP_*`, logs `OTEL_BLRP_*`: `SCHEDULE_DELAY` (5000 ms or 1000 ms, accepted
  100 ms to 1 h), `EXPORT_TIMEOUT` (30000 ms, up to 300000 ms), `MAX_QUEUE_SIZE` (2048, the
  ceiling) and `MAX_EXPORT_BATCH_SIZE` (512, the ceiling, never above the queue). The request
  timeout is capped at the export timeout.
- The sampler defaults to `parentbased_always_on`; `OTEL_TRACES_SAMPLER_ARG` is a ratio from 0
  to 1 for the `traceidratio` forms, else 1.

## Startup and shutdown

| Rule                                                                                                                    | Enforced by                                  |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Off: the environment is read once and the caller's start function is never called                                       | `startOtelExport`                            |
| The request hooks and agent client read one trace slot, empty unless trace export started, and emptied on close first   | `trace-sink.ts`, `startOtelExport`           |
| The SDK and the service's export module are a separate bundle file, `otel-export.js`, imported only by a selected start | `tools/build-api.ts`, `tools/build-agent.ts` |
| Export starts after the listener is bound; a refusal or a failed start logs one fixed line and the service carries on   | backend `main.ts`, agent `serve.ts`          |
| Shutdown closes export first, waits at most 2 s per signal, and never rejects, so it cannot hold or fail cleanup        | `startTelemetry`                             |

Log lines carry the fixed refusal reason only: no endpoint, header, collector reply or
error text. The offline `reconcile` command, the installer and the trusted `telemetry`
qualification entry never reach the start code, so they never export.

## Metrics

Each service exposes observable gauges on its own `MeterProvider` (never the global
one). One batch callback reads an existing producer per collection; if the previous
read is still pending the collection reports nothing. A gauge with no value in a
snapshot (unknown, not measured or null) reports nothing rather than zero.

| Service | Source                                                                           | Gauges                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend | `Application.installationStatus()`, the same snapshot as `getInstallationStatus` | `beetle.pool.slots.{used,runs,exports,configured,effective}`, `beetle.pool.{cpu,memory}.{reserved,limit}`, `beetle.queue.{runs,exports}`, `beetle.host.cpu.{cores,used}`, `beetle.host.memory.{total,available}`, `beetle.disk.backend.{free,total}`, `beetle.disk.staging.free`, `beetle.storage.{reserve,allocation,charged,stalled}`, `beetle.disk.backend.floor` (the fixed 256 MiB metadata floor), `beetle.storage.low{level}` (`reserve` and `floor`: 1 while that level is in force, else 0), `beetle.storage.metadata.samples`, `beetle.storage.metadata.latency{quantile}`, `beetle.agent.state{state}` |
| Agent   | `AgentRuntime.status()`                                                          | `beetle.agent.ready`, `beetle.agent.actors.retained`, `beetle.agent.scheduler.{running,outstanding}`, `beetle.agent.scheduler.last_error{kind}`, `beetle.agent.guard.{watched,ready,oldest_scan_age}` (ms since the oldest watch's last fresh scan, or its registration before one), `beetle.agent.observation.{age,known}` (ms since the published frame was observed), `beetle.agent.sensor.idle` (1 idle, 0 busy; absent when unknown), `beetle.agent.sensor.thermal` (°C; absent when unknown)                                                                                                                |

The resource carries `service.name` (`OTEL_SERVICE_NAME`, else `service.name` from
`OTEL_RESOURCE_ATTRIBUTES`, else `beetle-lab-backend` or `beetle-lab-agent`),
`service.namespace` (default `beetle-lab`), `service.version` and `beetle.component`,
plus the other resource attributes; traces and logs carry the same resource. No metric
names an organisation, workspace, run, attempt or suite: guard and sensor gauges are
aggregates.

## Traces

Spans come from a private tracer provider (never the global one), named by method and route
template. Health probes (`/healthz`, `/health/ready`) are never spans.

| Span                                      | Where                                          | Kind   |
| ----------------------------------------- | ---------------------------------------------- | ------ |
| Each public API request                   | `createApiServer` hooks (`request-tracing.ts`) | server |
| Each backend-to-agent call (`nativeCall`) | `startAgentCallSpan`; sends `traceparent`      | client |
| Each private agent request                | agent transport hooks (`request-tracing.ts`)   | server |

An incoming well-formed `traceparent` is the parent, so an agent span joins the backend's
trace. Attributes pass `allowedSpanAttributes`: `http.request.method`, `http.route`,
`http.response.status_code`, `error.type` (a 5xx status, `transport`, `response` or
`aborted`), `beetle.component`, `beetle.phase` on agent calls (`agentPhase`: dispatch, status,
events, acknowledge, cancel, collection, finalization, retirement, export, live, capacity,
other), `beetle.request.aborted`, and UUID route parameters as `beetle.<name>.id`. Any other
key, and any value with spaces, a query string or more than 128 characters, is dropped; at most
16 attributes, no events or links. Only sampled spans are queued.

## Logs

While log export is on, each string written to the service's stderr is observed after it is
written; standard output is never read. `productLogRecord` keeps only a single JSON object of
at most 4096 bytes with a lower-case `component` and `event`. Fields pass as finite numbers,
booleans, fixed text (`[A-Za-z0-9_.:-]`, at most 128 characters) or up to 8 such strings; one
nested object level becomes `parent.child`; at most 16 attributes including
`beetle.component` and `beetle.event`. Severity: `*_failed` and `*_deadline` are `ERROR`,
names with `unavailable`, `stall`, `set_aside` or `refused` are `WARN`, the rest `INFO`.

## Failure handling

- One OTLP request is in flight at a time per signal (`concurrencyLimit: 1`); the exporter's
  own bounded retry applies inside the request timeout.
- Every exporter of a process resolves the collector's host name through one shared lookup:
  one `getaddrinfo` per name at a time, and a failed name is answered from memory for 10 s.
  Node runs `getaddrinfo` on libuv's four-thread pool, which the service's file work and its
  backend-to-agent calls share. On the Alpine images an absent name takes 5 s to fail; in the
  3.0.0 collector qualification three signals retrying it held three threads and slowed runs.
- A failed export or a failed source read drops that collection. Traces and logs go through
  `BoundedBatch`: `push` is synchronous and constant time, a record meeting a full queue is
  dropped, and a batch that fails or outlasts its export timeout is dropped. Each is counted.
- The first failure in a 60 s window logs one fixed line; later ones in the window are counted
  into the next line. Queue drops log `export queue was full; a record was dropped` the same way.
- No failure, and no exception from a sink, changes a request, a backend-to-agent call,
  admission, runs, health or readiness.

## Deployment

Compose passes each variable through from the shell only when it is set (`x-otel` in
`docker-compose.yml` and `compose.rewrite.yml`). The backend and agent sit only on the
internal `control` network, so the collector must join that network; the services gain
no other route.

## Anchors

| Code                                               | Reviewed       |
| -------------------------------------------------- | -------------- |
| `contracts/src/otel-export/`                       | `9d81fd27d268` |
| `app/src/adapters/inbound/http/request-tracing.ts` | `d5c1b42f7f0b` |
| `app/src/adapters/outbound/runner/native.ts`       | `0409f627c71c` |
| `agent/src/transport/request-tracing.ts`           | `b3dbb46d5441` |
| `app/src/bootstrap/otel-export.ts`                 | `854bc91b1992` |
| `app/src/bootstrap/installation-status-source.ts`  | `6b7a9b159a53` |
| `app/src/bootstrap/main.ts`                        | `1f3d50d3ac15` |
| `agent/src/bootstrap/otel-export.ts`               | `ced6d88f5b41` |
| `agent/src/bootstrap/serve.ts`                     | `5779e27b012a` |
| `tools/build-api.ts`                               | `b3eea6e9522a` |
| `tools/build-agent.ts`                             | `adcba4ae1d84` |
