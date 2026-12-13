# Telemetry export

The backend and the agent can send their own metrics to an operator's OpenTelemetry
collector over OTLP ([decision 045](../../decisions/045-opentelemetry-export.md)).
Export is opt-in through the standard `OTEL_*` environment and is off by default.

## Selection

`selectOtelExport` in `contracts/src/otel-export/config.ts` is pure and never throws.
It returns `off`, `refused` with a fixed reason, or `on` with a frozen configuration.

| Rule                                                                                                           | Result                                           |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Neither `OTEL_EXPORTER_OTLP_ENDPOINT` nor `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` is set (blank counts as unset) | `off`                                            |
| `OTEL_SDK_DISABLED=true` (any case) or `OTEL_METRICS_EXPORTER=none`                                            | `off`                                            |
| An endpoint that is not an absolute `http:` or `https:` URL                                                    | `invalid_endpoint`                               |
| `OTEL_METRICS_EXPORTER` other than `otlp` or `none`                                                            | `unsupported_exporter`                           |
| A protocol other than `http/protobuf` (the default) or `http/json`, including `grpc`                           | `unsupported_protocol`                           |
| A header or resource attribute that is not `key=value` with a token key and a percent-decodable value          | `invalid_headers`, `invalid_resource_attributes` |
| Compression other than `gzip` or `none`                                                                        | `invalid_compression`                            |

- The metrics endpoint is used as given; the base endpoint gets `/v1/metrics` appended.
- Each `OTEL_EXPORTER_OTLP_METRICS_*` value overrides its `OTEL_EXPORTER_OTLP_*`
  counterpart; metrics headers are merged over the base headers.
- `OTEL_METRIC_EXPORT_INTERVAL` (default 60000 ms, accepted 1000 ms to 24 h),
  `OTEL_METRIC_EXPORT_TIMEOUT` (default 30000 ms) and `OTEL_EXPORTER_OTLP_TIMEOUT`
  (default 10000 ms) fall back to their defaults when not a whole number in range. Both
  timeouts are capped at the interval.

## Startup and shutdown

| Rule                                                                                                                    | Enforced by                                  |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Off: the environment is read once and the caller's start function is never called                                       | `startOtelExport`                            |
| The SDK and the service's export module are a separate bundle file, `otel-export.js`, imported only by a selected start | `tools/build-api.ts`, `tools/build-agent.ts` |
| Export starts after the listener is bound; a refusal or a failed start logs one fixed line and the service carries on   | backend `main.ts`, agent `serve.ts`          |
| Shutdown closes export first, waits at most 2 s, and never rejects, so it cannot hold or fail cleanup                   | `startMetricsExport`                         |

Log lines carry the fixed refusal reason only: no endpoint, header, collector reply or
error text. The offline `reconcile` command, the installer and the trusted `telemetry`
qualification entry never reach the start code, so they never export.

## What is exported

Each service exposes observable gauges on its own `MeterProvider` (never the global
one). One batch callback reads an existing producer per collection; if the previous
read is still pending the collection reports nothing. A gauge with no value in a
snapshot (unknown, not measured or null) reports nothing rather than zero.

| Service | Source                                                                           | Gauges                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend | `Application.installationStatus()`, the same snapshot as `getInstallationStatus` | `beetle.pool.slots.{used,runs,exports,configured,effective}`, `beetle.pool.{cpu,memory}.{reserved,limit}`, `beetle.queue.{runs,exports}`, `beetle.host.cpu.{cores,used}`, `beetle.host.memory.{total,available}`, `beetle.disk.backend.{free,total}`, `beetle.disk.staging.free`, `beetle.storage.{reserve,allocation,charged,stalled}`, `beetle.storage.metadata.samples`, `beetle.storage.metadata.latency{quantile}`, `beetle.agent.state{state}` |
| Agent   | `AgentRuntime.status()`                                                          | `beetle.agent.ready`, `beetle.agent.actors.retained`, `beetle.agent.scheduler.{running,outstanding}`, `beetle.agent.scheduler.last_error{kind}`                                                                                                                                                                                                                                                                                                      |

The resource carries `service.name` (`OTEL_SERVICE_NAME`, else `service.name` from
`OTEL_RESOURCE_ATTRIBUTES`, else `beetle-lab-backend` or `beetle-lab-agent`),
`service.namespace` (default `beetle-lab`), `service.version` and `beetle.component`,
plus the other resource attributes. No organisation, workspace, run or suite identifier
is exported. Traces and logs are not exported.

## Failure handling

- One OTLP request is in flight at a time (`concurrencyLimit: 1`); the exporter's own
  bounded retry applies inside the request timeout.
- A failed export or a failed source read drops that collection. The first failure in a
  60 s window logs one line; later ones in the window are counted into the next line.
- Neither failure changes admission, runs, health or readiness.

## Deployment

Compose passes each variable through from the shell only when it is set (`x-otel` in
`docker-compose.yml` and `compose.rewrite.yml`). The backend and agent sit only on the
internal `control` network, so the collector must join that network; the services gain
no other route.

## Anchors

| Code                                              | Reviewed       |
| ------------------------------------------------- | -------------- |
| `contracts/src/otel-export/`                      | `b7c11bc87d4a` |
| `app/src/bootstrap/otel-export.ts`                | `2ebc20990ebf` |
| `app/src/bootstrap/installation-status-source.ts` | `43deab5402c4` |
| `app/src/bootstrap/main.ts`                       | `e6d9620156f4` |
| `agent/src/bootstrap/otel-export.ts`              | `2eafd0703631` |
| `agent/src/bootstrap/serve.ts`                    | `3c5802668e12` |
| `tools/build-api.ts`                              | `03fe6153ef73` |
| `tools/build-agent.ts`                            | `adcba4ae1d84` |
