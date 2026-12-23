# Native k6 request runtime

`index.ts`: `createRuntime` accepts an accepted compiled suite, explicit HTTP,
clock, sleep, random and metric adapters, a private secret resolver and limits.
One instance belongs to one VU; selection state is isolated by scenario. `prepare`
and `iterate` both require the caller's accepted deadline. Results contain only
fixed classifications and counts. Required assertion failures always emit evidence; their health guard is separate.
Setup consumes prepare once. After successful readiness and a final deadline check,
it emits untagged `beetle_measure_started=1`, including readiness-disabled runs.
The native metric timestamp is source correlation; buffered receipt is retrospective,
not a durable pre-load handshake. Missing/duplicate markers are not complete evidence.
Private attempts are managed `{timeoutMs,deadlineMs}` or standalone `{timeoutMs}`,
with explicit mode and timeout 1 ms..48h. Managed absolute deadlines include earlier
prepare/init elapsed; setup also clamps to the accepted timeout. Standalone starts
one fresh deadline at setup, before readiness; pre-setup init and OS enforcement are excluded.
Setup returns only that number to all VUs. Missing setup data fails closed. Scenarios clamp
duration/grace to it; an iteration reaching its scenario's own end returns `ended` (no abort
or failure; a request cut off there is not an attempt). Only the attempt deadline fails closed.
Public `native-entry.ts` composes native adapters/options/summary. Init reads only `/beetle/secrets/<declared-name>`
and the data files the builder names (`data.ts`: rows in one SharedArray each, bodies once per VU);
trusted staging must cap files before native `open` buffers them. Limits: 64 KiB
per secret, 1 MiB total. Values stay in private closures and request use.
`options.ts` registers required/execution failure thresholds and bounded evidence
submetrics. Native system tags are disabled; deterministic rN/aN labels admit at
most 200 assigned label maps, including the aggregate. HTTP status failures retain
native http_req_failed semantics; assertion and transport classifications differ.
Each evaluated assertion emits one native check from its recorded boolean, using
its alias and phase. Workload checks SLOs exclude readiness and include optional checks.
Redirects are disabled in v1. `throw:true` prevents native request-warning logs;
the runtime catches and replaces transport errors with fixed classifications.
Bodies default to responseType none. Body/JSON assertions opt into retained text.
Stock k6 buffers retained bodies before JS. The default 1 MiB/max 8 MiB processing
cap, plus 65536 JSON nodes/depth 32, applies after native buffering; it is NOT a
download cap. Product execution requires a hard engine RAM limit: oversized native
buffering may OOM that engine and cannot establish success. No native heap/HTTP
limit or Docker qualification is claimed by these unit/native compatibility checks.
Native setup/default set VU phase prepare/execute; only marker addition clears
phase, restoring prepare even on failure and before setup I/O emission. Shared
layout filters measured native summaries; guards/gauges remain engine-scoped.
Strict private v2 includes native key/scope/denominators and nullable native
engine duration. Native counter rates include setup; failure rates count samples.
Checks: TypeScript `-p engines/k6/tsconfig.runtime.json`; runtime Vitest tests.
