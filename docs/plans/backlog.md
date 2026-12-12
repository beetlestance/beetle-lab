# Backlog

Status: active. Open product and release work only. Current behaviour is described in
[capabilities](../system/capabilities.md); finished work and its measurements are in
[evidence](../evidence/README.md).

## Open work

| Area | Gap |
| --- | --- |
| Release acceptance | Source profiles other than short-control, and cold recovery, run on amd64 only; arm64 has no conformance, long-stream, repeated-memory, telemetry, storage-stall or cold-recovery profile. |
| Stopped runs | Not run on a packaged build with real k6 stops and restarts: corrupt or missing tails, mismatched scope, a stop during a checkpoint write, restart before the receipt and deletion during a read (source tests only, `*stopped*faults*`). Not measured: per-run disk and CPU cost (code bounds: 2 MiB of history per attempt, 256 MiB archive re-hashed per read, 30 s read deadline). |
| In-place upgrade | Health check, automatic rollback, release identity and the remaining screens: [plan](active/in-place-upgrade.md). |

Each new migration needs its own upgrade test; that is a rule in
[verification](../engineering/verification.md), not a gap.

## Described but not built

Behaviour the retired low-level designs described and the code does not have.
None is committed work; each needs its own plan before it starts.

| Area | Not built |
| --- | --- |
| Public API | SSE live event stream with cursor resume; explicit run retry (a new attempt under one run; generation is fixed at 1); an unauthenticated `/capacity` (the authenticated `getInstallationStatus` reports pool and host capacity) |
| Namespaces | Reclaiming pinned, noted, retried, export-linked or legacy Runs and published inputs of retired workspaces; [decision 034](../decisions/034-retired-namespace-reclamation.md) reclaims other terminal Run output |
| Execution | Process (non-Docker) backend; browser and mutation engine profiles; per-profile cancellation grace; checkpointed work units; explicit finalisation ACK endpoints |
| Events | Rebuilding event coverage marked `partial`; recovery authority for blocked event problems (`quota_exhausted`, `missing_receipt`, `replay_conflict`) |
| Resources | Backend data-root disk observation with its own reserve; qualified idle and thermal producers; a reserved guard lane in the agent scheduler if guard freshness needs it; OpenTelemetry export |
| Outputs | Closure for attempts without wrapper exit evidence (they stay pending `exit_evidence`); tombstone expiry behind a non-replay fence; a retention rule for global mutation receipts; the cold mailbox-volume association gap |
| Exports | External-secret export modes; cleanup, retirement and settlement of standalone-export output |
| Results | Arbitrary live series selection and replay; retention of raw k6 diagnostics |
| Storage and deployment | S3 artefact store, optional PostgreSQL and multi-instance shared mode; remote TLS and multi-agent ownership; writable or in-place restore ([decision 016](../decisions/016-historical-restore.md)); a constrained Docker broker ([decision 018](../decisions/018-docker-host-trust-boundary.md)) |
| Release | Measured stack overhead |
