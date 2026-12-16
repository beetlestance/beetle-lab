---
title: Send metrics, traces and logs to OpenTelemetry
description: Optionally export Beetle Lab's own metrics, request traces and structured logs to your OpenTelemetry collector over OTLP.
sidebar:
  order: 7.7
---

Beetle Lab does not run a monitoring stack of its own. If you already have one,
the backend and the agent can send their own health metrics, request traces and
structured logs to it over OTLP, the
OpenTelemetry protocol that Prometheus, Grafana, Datadog and most vendors accept
through a collector. This is about Beetle Lab itself, not about the targets you test.

Export is **off** unless you set an OTLP endpoint. With no endpoint, nothing is
loaded, no connection is made and the services behave exactly as before.

## What is sent

Every value comes from the installation status Beetle Lab already reports (the
`getInstallationStatus` API) or from the agent's runtime status, and is sent once a
minute by default. Runs, suites, folders and organisations are never named.

| From    | Metrics                                                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend | Execution slots in use and configured, reserved CPU and memory, queued runs and exports, Docker host CPU and memory, free disk, storage charge, metadata latency (p50, p99, max), storage stall, agent state |
| Agent   | Ready, attempt supervisors held, scheduler running, operations in flight, last scheduler error                                                                                                               |

Metric names start with `beetle.`, for example `beetle.queue.runs` or
`beetle.pool.slots.used`. The service name is `beetle-lab-backend` or
`beetle-lab-agent` and the namespace `beetle-lab`. A value Beetle Lab does not know,
such as host CPU on a daemon that does not report it, is left out rather than sent
as zero.

## Traces

Each request to the Beetle Lab API, each call from the backend to the agent and each
request the agent answers becomes one span, named by its method and route, such as
`GET /api/v2/organizations/{organizationId}` or
`agent PUT /runner/v1/attempts/{attemptId}`. A backend call and the agent's span for it
share one trace, so you can see where a run's dispatch, result collection or
finalization spent its time. Agent spans carry a `beetle.phase` such as `dispatch`,
`collection` or `finalization`. Health checks are not traced.

Spans carry only the method, the route, the status code, the phase and identifiers such
as `beetle.run.id` or `beetle.attempt.id`. URLs, query strings, headers, request and
response bodies, suite scripts, secrets and k6 output are never sent. By default every
trace is kept (`parentbased_always_on`); set a sampler to keep fewer.

## Logs

The diagnostic lines the backend and agent already write as JSON, such as
`{"component":"agent","event":"runtime_reaper",...}`, are also sent as log records, with
the event as the body and the other fields as attributes. Plain-text lines and anything
written to standard output, including the local startup token, are never sent. A field
passes only as a number, a true or false value, or a short code without spaces, so error
text, paths and URLs are dropped even if a line carried them.

## Settings

Set these in the shell you run Docker Compose from; Compose passes each one to the
backend and agent only when it is set.

| Variable                                                              | Default                 | Purpose                                                                                                                            |
| --------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                                         | unset (off)             | Collector base URL; `/v1/metrics`, `/v1/traces` or `/v1/logs` is appended                                                          |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`                                 | unset                   | Full metrics URL, used as given; overrides the base endpoint                                                                       |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`                                  | unset                   | Full traces URL, used as given                                                                                                     |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`                                    | unset                   | Full logs URL, used as given                                                                                                       |
| `OTEL_EXPORTER_OTLP_HEADERS`                                          | none                    | `key=value` pairs separated by commas, such as an API key                                                                          |
| `OTEL_EXPORTER_OTLP_PROTOCOL`                                         | `http/protobuf`         | `http/protobuf`, or `http/json` for metrics only; `grpc` is not supported                                                          |
| `OTEL_EXPORTER_OTLP_COMPRESSION`                                      | `none`                  | `gzip` or `none`                                                                                                                   |
| `OTEL_EXPORTER_OTLP_TIMEOUT`                                          | `10000`                 | Milliseconds for one export request                                                                                                |
| `OTEL_METRIC_EXPORT_INTERVAL`                                         | `60000`                 | Milliseconds between exports (at least 1000)                                                                                       |
| `OTEL_METRIC_EXPORT_TIMEOUT`                                          | `30000`                 | Milliseconds for one collection and export                                                                                         |
| `OTEL_SERVICE_NAME`                                                   | per service             | Replaces both service names; `beetle.component` still tells them apart                                                             |
| `OTEL_RESOURCE_ATTRIBUTES`                                            | none                    | Extra attributes, such as `deployment.environment=prod`                                                                            |
| `OTEL_TRACES_SAMPLER`                                                 | `parentbased_always_on` | Also `always_on`, `always_off`, `traceidratio` and their `parentbased_` forms                                                      |
| `OTEL_TRACES_SAMPLER_ARG`                                             | `1`                     | Share of traces kept by a `traceidratio` sampler, 0 to 1                                                                           |
| `OTEL_BSP_*`, `OTEL_BLRP_*`                                           | standard                | Trace and log batching: `SCHEDULE_DELAY`, `EXPORT_TIMEOUT`, `MAX_QUEUE_SIZE` (at most 2048), `MAX_EXPORT_BATCH_SIZE` (at most 512) |
| `OTEL_SDK_DISABLED`                                                   | unset                   | `true` turns all export off with the endpoint still set                                                                            |
| `OTEL_METRICS_EXPORTER`, `OTEL_TRACES_EXPORTER`, `OTEL_LOGS_EXPORTER` | `otlp`                  | `none` turns that one signal off                                                                                                   |

The `_METRICS_`, `_TRACES_` and `_LOGS_` forms of the headers, protocol, compression and
timeout variables override the general ones, as in other OpenTelemetry SDKs. Setting only
`OTEL_EXPORTER_OTLP_ENDPOINT` sends all three; to keep metrics only, set
`OTEL_TRACES_EXPORTER=none` and `OTEL_LOGS_EXPORTER=none`.

## Add a collector

The backend and agent sit on an internal Docker network with no route out, so they
cannot reach a collector elsewhere on your network directly. Run a collector that
joins that network and forwards to your monitoring system. Save this next to
`docker-compose.yml` as `compose.otel.yml`:

```yaml
services:
  otel-collector:
    image: otel/opentelemetry-collector-contrib:<version>
    restart: unless-stopped
    volumes: ["./otel-collector.yaml:/etc/otelcol-contrib/config.yaml:ro"]
    networks: [control, otel-egress]

networks:
  otel-egress: {driver: bridge}
```

and a minimal collector configuration as `otel-collector.yaml`, which prints what it
receives; replace the `debug` exporter with the one for your system:

```yaml
receivers:
  otlp:
    protocols:
      http: {endpoint: 0.0.0.0:4318}
exporters:
  debug: {}
service:
  pipelines:
    metrics: {receivers: [otlp], exporters: [debug]}
    traces: {receivers: [otlp], exporters: [debug]}
    logs: {receivers: [otlp], exporters: [debug]}
```

Then start the installation with both files and the endpoint set:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
docker compose -f docker-compose.yml -f compose.otel.yml up -d
```

Keep the variable and the second file on every later Compose command for this
installation, or the services restart without export. Check the collector's log with
`docker compose -f docker-compose.yml -f compose.otel.yml logs otel-collector`.

## When something is wrong

Export never affects runs, health checks or readiness.

- **A setting it cannot use**, such as a `grpc` protocol or a malformed header, turns
  that signal off. The service logs one line naming the reason, for example
  `Beetle Lab OpenTelemetry export is off: unsupported_protocol.` (metrics) or
  `Beetle Lab OpenTelemetry traces export is off: unsupported_sampler.`
- **A collector that is down or refuses data**: that batch is dropped. The service
  logs `Beetle Lab OpenTelemetry export failed; the data was dropped.` at most once a
  minute, with a count of the failures in between. Header values and collector
  replies are never logged.
- **More spans or log lines than the collector takes**: each signal holds at most 2048
  waiting records. Beyond that new ones are dropped, and the service logs
  `Beetle Lab OpenTelemetry export queue was full; a record was dropped.` at most once a
  minute. Requests and runs never wait for export.

Read the lines with `docker compose logs backend agent`.
