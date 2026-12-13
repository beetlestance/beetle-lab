# Decision 045: Opt-in OpenTelemetry export of Beetle Lab's own metrics

Status: accepted on 13 December 2026. It builds the "OpenTelemetry export" row that the
[backlog](../plans/backlog.md) listed as described but not built. The behaviour is in
[telemetry export](../system/contracts/telemetry-export.md).

## Decision

- **Connect, do not host.** Beetle Lab sends its own metrics to the user's collector over
  OTLP. It ships no collector, no dashboards and no metrics endpoint of its own.
- **Standard settings only.** Export turns on when `OTEL_EXPORTER_OTLP_ENDPOINT` or
  `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` is set, and reads the standard `OTEL_*` variables
  for headers, protocol, compression, timeouts, interval, service name and resource
  attributes. There is no Beetle-specific switch and nothing in the installed config.
- **Off means absent.** With no endpoint, each service reads a few variables once at
  startup and nothing else happens: the SDK lives in a separate bundle file
  (`otel-export.js`) that is never imported, so there is no timer, socket or callback.
- **Existing telemetry only.** The backend exports the `getInstallationStatus` snapshot
  (pool, queue, host, disk, storage latency and stall, agent state). The agent exports
  `AgentRuntime.status()` (ready, retained actors, scheduler). Both are read once per
  export interval (60 s by default), never on a request or run path.
- **Metrics, not traces, for now.** Traces would need hooks in every request; a later
  decision can add them on the same switch.
- **Failure never reaches runs.** An unusable setting turns export off with one fixed log
  line. An export failure drops that batch and logs at most one line a minute, without
  error text. One request is in flight at a time and shutdown waits at most 2 s.
- **HTTP only.** `http/protobuf` (default) and `http/json`. `grpc` is refused, which keeps
  the gRPC stack out of the images.

## Why

Operators already run Prometheus, Grafana, Datadog or a vendor collector; another
in-product dashboard would duplicate them and add state to back up. OTLP is the common
input to all of them, and its environment variables are what operators already set on
every other service. Reading values that already exist keeps the cost to one
in-process snapshot per minute and adds no new measurement to qualify.

## Alternatives

- **A Prometheus `/metrics` endpoint:** rejected. It needs a listener and a scrape path into
  the internal control network, and authentication for it.
- **Always-on SDK with a no-op exporter:** rejected. It loads 200 KiB of code and starts a
  timer in every installation to serve the few that export.
- **Auto-instrumentation (`@opentelemetry/auto-instrumentations-node`):** rejected. It
  patches Fastify, HTTP and file modules at load, which changes the measured agent and
  would pull dozens of packages into the images.

## Consequences

- The release `telemetry` qualification profile measures the agent with export off. It
  runs a dedicated qualification entry and sets no `OTEL_*` variable, so the export bundle
  is never loaded there; export cost is not part of the 5% comparison.
- The control network is internal. A collector must join it (a Compose override); the
  services gain no route to the internet.
- `@opentelemetry/*` packages are new runtime dependencies, bundled into `otel-export.js`.

## Review triggers

Revisit if users ask for traces or logs, if a collector needs gRPC, if a metric's meaning
in installation status changes, or if export is ever wanted inside the qualified
`telemetry` path.
