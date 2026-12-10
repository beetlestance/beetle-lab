# Backlog

Status: active. Open product and release work. Current behaviour is described in
[capabilities](../system/capabilities.md); the acceptance ledger is an evidence
inventory, not a release certificate. Historical reports are indexed in
[evidence](../evidence/README.md).

## Open work

| Area | Gap |
| --- | --- |
| Release acceptance | Sampler confinement and the other corrections listed in [observations at a646d39a](../evidence/release-readiness-a646d39a.md) still need release acceptance on the integrated build. |
| Conformance | The intermittent `engine-executors` failures came from scenario ends with `gracefulStop: 0s`: the runtime aborted the test (k6 exit 108, fixed in `46339838`) and then counted a request cut off at the end as an attempt with an unknown check (inconclusive, fixed in `8874589a`). Hosted conformance passed at `04604f95` (run 48286274325) and three times at `8874589a` (48296297980, 48478702846, 48481047308); 9 of 10 local arm64 executors runs at `8874589a` passed, and the tenth stopped on a 3-second harness read timeout while polling the run, not on the engine. |
| Source profiles | At build `8874589a` (run 48291382699) hosted AMD64 passed long-stream (48301001636), repeated-memory (48299040559) and telemetry (48296317888). The harnesses needed fixes for decision 036 (pool from the measured share) and numeric-final version 5. Repeated-memory missed its target once on the same build (48296304455: warm-up p95 314 ms over 250 ms, agent RSS +2.3 MB over zero), so the target is marginal on hosted runners. Telemetry's one failure (run 48287986837, harness `1b819566`) was the same numeric-final version 4 assertion, mapped from its public failure sites to `bounded-load/numeric.ts` in the rebuilt bundle; `eb802e24` fixed it. Native filesystem stall (`disk/stall.ts`, a suspended device-mapper data volume) passed at `8874589a` (48491951390, harness `56892373`): the stalled write failed, the metadata worker reported `progress_timeout` while suspended, the backend exited 1 only after the device resumed, and the replayed request created exactly one workspace. |
| Row validation | The [row validation audit](../evidence/row-validation-audit.md) classifies all 54 metadata tables. Its highest-risk gaps (dispatch facts, export resources, cleanup identity, retention snapshot scope and headers) now refuse malformed rows; the gaps it lists as remaining, led by stored receipt replay, are open. None of this is qualified on an integrated build. |
| Stopped runs | Retained observations after a stop are in source and tested; cancel, OOM, output-limit and early stops pass on the packaged `8874589a` arm64 build through the browser acceptance profiles (see the [browser harness](../../tools/qualification/browser/README.md)). Not run: corrupt or missing tails, mismatched scope, stop during a checkpoint write, restart before the receipt and deletion during a read, with per-run disk and CPU cost. |
| Publishing | No replacement image is published; publication needs explicit authorisation after integration. |
| Recent decisions | Implemented in source and green in CI tests and checks at `8874589a` (run 48291382699): retired reclamation ([034](../decisions/034-retired-namespace-reclamation.md)), the loopback origin hint ([035](../decisions/035-loopback-origin-hint.md)), organisation capacity ([036](../decisions/036-organisation-capacity.md)), the data volume and `setup move-data` ([037](../decisions/037-installation-data-volume.md)), moved-output removal ([038](../decisions/038-moved-output-removal.md)) and runtime removal from Journal facts ([039](../decisions/039-retained-runtime-removal.md)). On a local arm64 test installation, `move-data` moved a `be37ed74` installation, `setup upgrade` took it to `8874589a`, and explicit deletion removed the outputs the move copied ([evidence](../evidence/move-data-8874589a.md)); the browser memory profile exercised the organisation memory cap of 036. None has release acceptance on the integrated build. |
| Setup refusals | A changed image reference between releases refuses `recovery_required` (in `move-data` after the copy, and in ordinary setup), without naming the value; only the bindings in `installed-request.ts` are named as `binding_changed` ([evidence](../evidence/move-data-8874589a.md#observation)). |

Each new migration needs its own upgrade test; that is a rule in
[verification](../engineering/verification.md), not a gap.

## Described but not built

Behaviour the retired low-level designs described and the code does not have.
None is committed work; each needs its own plan before it starts.

| Area | Not built |
| --- | --- |
| Public API | SSE live event stream with cursor resume; explicit run retry (a new attempt under one run; generation is fixed at 1); an unauthenticated `/capacity` (the authenticated `getInstallationStatus` reports pool and host capacity) |
| Namespaces | Reclaiming pinned, noted, retried, export-linked or legacy Runs and published inputs of retired workspaces; [decision 034](../decisions/034-retired-namespace-reclamation.md) reclaims other terminal Run output |
| Execution | Process (non-Docker) backend; browser and mutation engine profiles; per-profile cancellation grace; checkpointed work units; explicit finalisation ACK endpoints; a container retention sweeper |
| Events | Rebuilding event coverage marked `partial`; recovery authority for blocked event problems (`quota_exhausted`, `missing_receipt`, `replay_conflict`) |
| Resources | Backend data-root disk observation with its own reserve; qualified idle and thermal producers; a reserved guard lane in the agent scheduler if guard freshness needs it; OpenTelemetry export |
| Outputs | Closure for attempts without wrapper exit evidence (they stay pending `exit_evidence`); tombstone expiry behind a non-replay fence; a retention rule for global mutation receipts; the cold mailbox-volume association gap |
| Exports | External-secret export modes; cleanup, retirement and settlement of standalone-export output |
| Results | Arbitrary live series selection and replay; retention of raw k6 diagnostics |
| Storage and deployment | S3 artefact store, optional PostgreSQL and multi-instance shared mode; remote TLS and multi-agent ownership; writable or in-place restore ([decision 016](../decisions/016-historical-restore.md)); a constrained Docker broker ([decision 018](../decisions/018-docker-host-trust-boundary.md)) |
| Release | Published pull installation, SBOM and image scans, measured stack overhead |

## Evidence boundaries

Historical source CI passed at 4fabd9fa; see [the evidence index](../evidence/README.md).
Recorded native Linux amd64/arm64 checks and the 30-minute stream remain useful
within their original inputs. Neither a passing fixture nor a historical closeout
establishes complete real-workload parity or readiness after unrelated changes.
Scoped browser functionality passes in an isolated Playwright container. Release
protections are applied; publication still requires explicit authorisation.

## Separate scope

The UI redesign shipped (Penpot boards, [web layout](../system/contracts/web-layout.md)).
Additional engines, generated test cases, shared PostgreSQL/S3 storage and multi-user
IAM are later phases.
