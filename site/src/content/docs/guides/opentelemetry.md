---
title: Send metrics to OpenTelemetry
description: Optionally export Beetle Lab's own capacity, queue, storage and agent metrics to your OpenTelemetry collector over OTLP.
sidebar:
  order: 7.7
---

Beetle Lab does not run a monitoring stack of its own. If you already have one,
the backend and the agent can send their own health metrics to it over OTLP, the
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
as zero. Traces and logs are not exported.

## Settings

Set these in the shell you run Docker Compose from; Compose passes each one to the
backend and agent only when it is set.

| Variable                                     | Default         | Purpose                                                                |
| -------------------------------------------- | --------------- | ---------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                | unset (off)     | Collector base URL; `/v1/metrics` is appended                          |
| `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`        | unset           | Full metrics URL, used as given; overrides the base endpoint           |
| `OTEL_EXPORTER_OTLP_HEADERS`                 | none            | `key=value` pairs separated by commas, such as an API key              |
| `OTEL_EXPORTER_OTLP_PROTOCOL`                | `http/protobuf` | `http/protobuf` or `http/json`; `grpc` is not supported                |
| `OTEL_EXPORTER_OTLP_COMPRESSION`             | `none`          | `gzip` or `none`                                                       |
| `OTEL_EXPORTER_OTLP_TIMEOUT`                 | `10000`         | Milliseconds for one export request                                    |
| `OTEL_METRIC_EXPORT_INTERVAL`                | `60000`         | Milliseconds between exports (at least 1000)                           |
| `OTEL_METRIC_EXPORT_TIMEOUT`                 | `30000`         | Milliseconds for one collection and export                             |
| `OTEL_SERVICE_NAME`                          | per service     | Replaces both service names; `beetle.component` still tells them apart |
| `OTEL_RESOURCE_ATTRIBUTES`                   | none            | Extra attributes, such as `deployment.environment=prod`                |
| `OTEL_SDK_DISABLED`, `OTEL_METRICS_EXPORTER` | unset           | `true`, or `none`, turns export off with the endpoint still set        |

The `_METRICS_` forms of the headers, protocol, compression and timeout variables
override the general ones, as in other OpenTelemetry SDKs.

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
  export off. The service logs one line naming the reason, for example
  `Beetle Lab OpenTelemetry export is off: unsupported_protocol.`
- **A collector that is down or refuses data**: that batch is dropped. The service
  logs `Beetle Lab OpenTelemetry export failed; the data was dropped.` at most once a
  minute, with a count of the failures in between. Header values and collector
  replies are never logged.

Read the lines with `docker compose logs backend agent`.
