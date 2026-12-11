# Backlog

Status: active. Open product and release work. Current behaviour is described in
[capabilities](../system/capabilities.md); the acceptance ledger is an evidence
inventory, not a release certificate. Historical reports are indexed in
[evidence](../evidence/README.md).

## Open work

| Area | Gap |
| --- | --- |
| Release acceptance | Hosted amd64 profiles ran on the integrated build `4dac33c7` ([release acceptance](../evidence/release-acceptance-4dac33c7.md)): conformance, long-stream, telemetry and storage stall passed; repeated-memory met its memory target but missed on the warm-up trial's live p95 (304 ms over 250 ms), as at `8874589a`. Open: decide whether that warm-up latency target holds on hosted runners or the trial is excluded, then rerun; arm64 hosted profiles; the published-release profiles, which need a published installer. Sampler confinement and the other [corrections at a646d39a](../evidence/release-readiness-a646d39a.md) are covered by this build. |
| Row validation | The [row validation audit](../evidence/row-validation-audit.md) classifies all 54 metadata tables. Every remaining partial path it lists is now checked in source except `run-usage.ts` and `overview.ts` (already bounded: safe-integer counts and SQLite aggregates): stored receipts replay only as their own operation's reply, and stored cells, JSON bodies and replay bindings fail closed with `unavailable`. Every listed malformed-row family has a corrupt-and-read-back test (`4ec8351a`–`26e4304f`). None of this is qualified on an integrated build. |
| Stopped runs | Retained observations after a stop are in source and tested; cancel, OOM, output-limit and early stops pass on the packaged `8874589a` arm64 build through the browser acceptance profiles (see the [browser harness](../../tools/qualification/browser/README.md)). Corrupt or missing tails, mismatched scope, a stop during a checkpoint write, restart before the receipt and deletion during a read now have source tests at the native reader, agent journal, delivery and backend settlement (`*stopped*faults*` tests, `e4c37122`). Not run: those cases on a packaged build with real k6 stops and restarts, and measured per-run disk and CPU cost (code bounds: 2 MiB of history per attempt, 256 MiB archive re-hashed per read, 30 s read deadline). |
| Publishing | No replacement image is published; publication needs explicit authorisation after integration. |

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
| Release | Published pull installation; measured stack overhead |
