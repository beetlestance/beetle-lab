# OpenTelemetry export against a real collector

Report-only release profile ([decision 060](../../../../docs/decisions/060-collector-qualification.md)):
the candidate's OTLP export (decisions 045 and 054) against a pinned collector.

`run.ts BUNDLE OUTPUT [CONTEXT]` installs the packaged images twice with Compose
(`stack.ts`): `off` sets no `OTEL_*` variable; `on` exports to the collector
(`collector.ts`: `otel/opentelemetry-collector` 0.167.0 by index digest, read-only, no
capabilities, on that stack's internal control network, OTLP/HTTP in, file exporter out).
Both use the overhead profile's 10 ms target and `telemetry`'s workload (4 VUs x 1000).

1. Ten runs in `telemetry`'s order, each on its mode's installation while the other idles.
   Gate (`aggregate.ts`): sum of paired on over paired off, warm-ups excluded, at most 5%
   for engine wall and for turnaround; control CPU reported only. A miss is never retried.
2. One run of a suite with a canary header, then up to 150 s for every signal. `delivery.ts`
   and `otlp.ts` require metrics and server spans from both services, backend client spans,
   an agent span parented by a backend call, a log record, the expected resource, decision
   054's span allow-list, fixed-text values, no credential-like keys, and none of the
   canaries (header, suite header, session cookie, CSRF token, agent credential) anywhere.
   The healthy collector must leave no export failure or drop line.
3. Collector paused (slow), then stopped (absent): `on`'s backend and agent restart with
   16-record queues; each run must pass within 5% of the slowest off run and the services must
   log the failure line; the paused case must also log a full queue.

`public.ts` revalidates the private outcome, recomputes every verdict and writes the closed
`beetle-collector-qualification` report; exported data, logs and canaries stay private.
A failure keeps a fixed phase and code (`compose` for a Compose command, `filesystem` for a
Node `ENOENT`/`EEXIST`/`EACCES`/`EPERM`/`ENOTDIR` error, `assertion` for an assertion without a
known message, else `other`) and the closed startup step `run.ts` last
marked (`prepare-off` ... `credential`, then `started`); messages and paths never pass.
`collector.ts` creates its own `<output>/collector` folder (0700; `out` 0777 for the image's
user) and refuses one that already exists. `cleanup.ts` removes the labelled collector, then runs `cold/cleanup.ts` for each stack.

Not covered: `http/json`, gzip, sampling ratios, headers to an authenticated collector, TLS.
Focused checks: `npx vitest run tools/qualification/native-application/collector`.
