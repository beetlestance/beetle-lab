# Read-only source conformance qualification

Select engine/request/admission cases or the30-minute stream, on amd64 and arm64.
Finite cases: three engine profiles, `requests-data`, `parallel-shared`/`isolated` and
`idle-busy-host` (a `preferIdle` run on a busy host; [idle](../idle/CONTEXT.md)).
Reuse the verified required-gate source archive; never rebuild or publish images.
Each profile has its own owned installation and independent cleanup. Normal CI
and the existing short-control profile retain their defaults.

cases.ts/plan.ts declare finite commands; public.ts emits only closed facts from
private reports. outcome.ts and the short/long projectors reject wrong source,
architecture, phase, outcomes or incomplete evidence. No API bodies, config,
exception text, tokens or raw logs enter uploaded artifacts. Failed private
reports remain on the ephemeral runner, with fixed failed case markers uploaded.

The long profile preserves30-minute active and29-minute fresh-reader spans,
three readers, all eight artifact digests, physical work and post-idle samples.
It is not an uninterrupted-availability or process-RSS assertion. The workflows
require execution and independent cleanup success plus a clean matching harness.

Failure projection retains a fixed allowlisted phase and cleanup facts after
source/architecture binding (the matrix architecture, `BEETLE_QUALIFICATION_ARCHITECTURE`). Unknown phase/error/config fields never pass through.
`long-stream` selects only the long job, avoiding repeated finite conformance checks.

`conformance` selects only finite conformance without repeating the stream.
Engine failures retain only fixed error category/source coordinates/HTTP status, plus a run's
closed terminal state, outcome, validation status and reason when it settled without finishing.
A parallel case that times out at settlement also keeps each stalled run's closed state, reason,
waiting and capacity block reason (stalled.ts); any value outside those enums is refused, never passed.

`repeated-memory` runs four fixed trials; 250 ms/zero-growth targets stay strict. `repeated-memory-postgres` runs them on PostgreSQL metadata (report only).
Its failure projection keeps closed measurements without claiming partial success.
`copy-release` runs one case, `copy-release-pool` (../copy-release/CONTEXT.md, decision 069; report only).
