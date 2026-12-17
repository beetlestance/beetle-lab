# Decision 060: Qualify OpenTelemetry export against a collector, report-only first

Status: accepted on 17 December 2026. It builds the release qualification the
[backlog](../plans/backlog.md) listed for [decision 045](045-opentelemetry-export.md) (metrics)
and [decision 054](054-otel-traces-and-logs.md) (traces and logs), whose cost was measured only
with export off. Harness: [collector profile](../../tools/qualification/native-application/collector/CONTEXT.md).

## Decision

- **A real collector, pinned.** The profile exports to `otel/opentelemetry-collector` 0.167.0,
  pinned by its multi-architecture index digest, which writes every batch to a file. No vendor
  backend, no network beyond the stack's internal control network.
- **Two installations, one host.** One candidate installation exports and one does not; runs
  alternate between them in the `telemetry` profile's order, so neither is recreated between
  runs. The exporting stack's idle export (metrics every 5 s) runs during both modes, so the
  comparison measures what export adds to a run, not its idle cost.
- **The existing target, not a new one.** The cost gate is the `telemetry` profile's: sum of
  the four paired export-on times over the paired export-off times, warm-ups excluded, at most
  5%, applied to engine wall (the load must not slow) and to turnaround (create to settled run,
  which crosses every request, call and log path that export observes). A miss is reported with
  every pair, never retried and never raised. Control-container CPU is reported without a target.
- **Delivery is checked, not assumed.** All three signals must arrive with the documented
  resource; spans must stay within decision 054's allow-list and one agent span must join a
  backend call's trace; no canary (session cookie, CSRF token, agent credential, a header on
  every API call, a header in the suite) may appear anywhere in the exported bytes.
- **A slow or absent collector never holds a run.** With the collector paused or stopped and
  16-record queues, a run must pass within 5% of the slowest export-off run, and the services
  must report the dropped data with their fixed lines.
- **Report-only until green.** `release.yml` runs it on amd64 and arm64 beside the source
  profiles, but `deliver` does not need it. It becomes required by moving it into delivery's
  needs after one passing release run on both architectures; that change needs no new decision.

## Why

Decisions 045 and 054 bound export by design (one request in flight, bounded queues, dropped
batches) but no release ever measured it. Requiring an unrun harness would block a release on
the harness's own defects; running it report-only first produces the evidence without that risk.

## Alternatives

- **Toggle export on one installation:** rejected. Changing `OTEL_*` recreates the backend and
  agent before every run, which stops the runtime reaper and measures restarts, not export.
- **A new, looser target for export:** rejected; the `telemetry` target already defines what
  overhead a release accepts, and its noise handling (balanced pairs, sum ratio) is reused.
- **Required at once:** rejected for the reason above.

## Consequences

- 21 qualification jobs run per release with the overhead profile (also report-only); the one past the account's 20 concurrent jobs queues.
- The collector image is pulled from Docker Hub by digest on each run.
- Not covered: `http/json`, compression, sampling ratios, collector authentication and TLS.
