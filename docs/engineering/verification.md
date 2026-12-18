# Rewrite acceptance and evidence

The lanes below map to the `ci.yml` jobs `ci/source`, `ci/tests` (six shards), `ci/slow-storage`,
`ci/postgres-baseline`, `ci/accessibility`, `ci/visual`, `ci/checks`, `ci/native-container`, `ci/container` and the supply-chain steps.

`ci/visual` runs `web/visual/run.sh`: every app screen and state in both skins, in the
pinned Playwright image on an arm64 runner, compared pixel for pixel with
`web/visual/baselines/`, plus the in-app axe scan. A failure keeps the Playwright report
and diffs as the `visual-report-<sha>` artifact for 14 days. Baselines are written only
locally, in the same image: `web/visual/run.sh --update-snapshots`, then review each diff
([screenshot tests](../../web/visual/README.md)). `ci/checks` requires `ci/visual`, so the
release trust model, which requires `ci/checks` and a fully successful source run,
covers it without its own entry in `tools/delivery/trust.ts`.

`ci/postgres-baseline` regenerates the [Postgres baseline](../../app/src/adapters/outbound/postgres/CONTEXT.md) snapshots on pinned postgres:19 and fails on any diff.

`ci/tests` runs three test files at once per shard and keeps test scratch in a tmpfs, so it
never meets a slow disk. `ci/slow-storage`
runs `tools/slow-storage/run.sh`: a fixed set of Journal, metadata, staging, output-transfer
and admission test files, one at a time, on the runner's own disk, with an `LD_PRELOAD` shim
(`tools/slow-storage/slowfs.c`) adding 50 ms to every `fsync` and `fdatasync` under the
scratch directory. Only vitest's per-test limit is raised there (60 s); the product's 5 s
watchdogs are unchanged. The lane fails if the shim delayed fewer than 500 calls. `ci/checks`
requires it, in the same way as `ci/visual`. The same job then runs `tools/slow-storage/startup.sh`, the
CI form of the local #50 startup experiments: the shim delays every fsync by 200 ms, then 1 s, while a
fresh and an upgrade start of the metadata database (from schema 33) and of the Journal (from schema 20)
run (`slow-startup.test.ts` in `app/test/storage/` and `agent/test/journal/`). Each start must succeed
with progress-based startup ([decision 041](../decisions/041-startup-progress.md)), really be delayed and
take at most 10 s beyond its injected waits (delayed fsyncs × delay; hosted: under 1 s); at 1 s the fresh
metadata start must outlast the old fixed 5 s total. Durations go to the step summary and the
`slow-startup-<sha>` artifact (14 days). It adds about 3 minutes to the job (hosted: 2 min 45 s). It lives in this lane, not in a
release profile, because it is a unit-level fsync injection like the rest of the lane and needs no images.
At release, `storage-delay` (amd64 and arm64) repeats a fresh install, a run and an upgrade on a
device-mapper `delay` volume, and `storage-stall` suspends a dm device under the backend's metadata and,
separately, under only the agent's staging during an active run, then fills the backend's data root on a
loop device into the reserve tier and under the floor and frees it ([decision 053](../decisions/053-backend-data-root-reserve.md))
([disk qualification](../../tools/qualification/native-application/disk/CONTEXT.md)).

At release, `stopped-runs` (amd64 and arm64) kills the engine of nine real k6 runs on the
packaged images, with agent or backend restarts and outside faults at the source tests'
seams (missing, truncated, corrupt, foreign-scope and torn checkpoints; a failing history
write). It requires history from exactly the expected checkpoint or none, exactly-once
custody on both sides, withdrawal on deletion, and history, archive and live-read
time/CPU within the code bounds ([stopped-run qualification](../../tools/qualification/native-application/stopped/CONTEXT.md)).

At release, `external-s3` (amd64 only) binds the packaged images to a pinned versitygw v1.12.0 server: a fresh
S3 install with runs, downloads and retention deletion, the server killed during publication, a backend started
with the server down, an upgrade from the floor's Compose, a move to S3 and back, and an upgrade (rolled back,
then activated) of an installation the latest published release bound to S3 ([external-store qualification](../../tools/qualification/native-application/external-stores/CONTEXT.md)); `external-postgres`
(amd64, report only until it passes) covers PostgreSQL metadata, the same bound upgrade included ([PostgreSQL qualification](../../tools/qualification/native-application/external-postgres/CONTEXT.md)).

## Required lanes

| Lane          | Checks                                                                                                                                      | Trigger                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Fast          | Format/lint/typecheck, schema generation, imports/cycles, size/docs, unit/contract tests                                                    | Every PR                                       |
| Integration   | SQLite transactions, isolated agent/fake engine, local targets, browser mock fixtures                                                       | Behavior-changing PRs                          |
| Container     | Image build, non-root setup, limits/cancel/restart, real k6 smoke and upgrades from the latest published release and from the release floor | Execution/image changes; required release lane |
| Supply chain  | Lockfile secret/dependency scan, image scan, SBOM and license inventory                                                                     | Dependency/image/release changes               |
| Qualification | Resource/soak/overhead, OS/backends, backup/restore                                                                                         | Explicit release gate; expensive lane          |

Existing required check names remain until replacement jobs and branch enforcement
are verified. If a required workflow filters irrelevant work, its gate must still
report a truthful success/inapplicable result rather than disappear and block PRs.
No production targets/secrets in PR runs. Synthetic targets have explicit rate and
time caps. Use temporary directories, ports, network fixtures and fake clocks.

## Persisted state (mandatory review)

A release upgrades from any release at or above its floor in one `setup upgrade`
([decision 043](../decisions/043-upgrade-floor.md)). Reviewers refuse a change that breaks
either rule:

- **Rule 1.** Every change to persisted state is a numbered forward migration step in the
  chain: a metadata or Journal migration, or a step in `tools/install/upgrade/state.ts` for
  any other format (file and directory layout, config, receipt and selector formats, small
  SQLite stores), with the Journal engine approvals done by the upgrade's `journal` step.
  No runtime fix-up that converts old data in one release's readers, and no step that
  needs an intermediate release's code or images. Four fix-ups predate the rule and are
  frozen: the Journal nulls `observation_json` on every open, capacity converts a legacy
  `pending.memoryBytes`, settlements accept versions 1 and 2, and numeric artifacts accept
  versions 3 to 5.
- **Rule 2.** Old migrations are never edited, and are removed only below the floor, when
  the floor is raised on purpose and the release notes say so.

Each step has its own version guard and a test from the floor's version; the chain tests
(`app/test/storage/upgrade-chain.test.ts`, `agent/test/journal/upgrade-chain.test.ts`,
`tools/install/test/upgrade-floor.test.ts`, `tools/install/test/upgrade-state.test.ts`) must
keep passing from every recorded version without edits to the fixtures' old steps. A format
first read by the installer, a lease or a home file can change only after its reader decodes
every version from the floor (`state.ts` explains the stages).

## Feature acceptance inventory

| Test group                      | Inventory IDs   | Required proof                                                                                                        |
| ------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------- |
| A 01 namespaces/inputs/settings | F01-F04         | Organisation/workspace/folders CRUD, scoped queries, upload paths, revision/settings validation and retention preview |
| A 02 run/result lifecycle       | F05-F07,F11-F12 | Queue/launch/cancel/replay/reconnect, correct terminal outcome, historical pagination                                 |
| A 03 metrics/warnings           | F08-F10,F30     | Known synthetic latency/errors, bounded labels, dropped load and advisory hints                                       |
| A 04 reports/compare/export     | F13-F15         | Four-run cap, environment differences, JSON/CSV/text, compiler parity, no silent omission                             |
| A 05 UI/docs/install            | F16-F19         | Keyboard/themes/viewports, generated reference, clean install, immutable image identity                               |
| A 06 load scenarios             | F20-F24         | All seven executors, delayed parallel scenarios, discovery and per-VU semantics                                       |
| A 07 requests/data/assertions   | F25-F29         | Methods, payloads/templates, datasets, coherent CSV rows, secret refs, checks/readiness                               |
| A 08 target observations        | F31-F33         | Target versus engine scope, missing metrics, baseline/final/cooldown, heuristic labels                                |
| A 09 retired hooks              | F34             | Shell strings rejected; docs explain replacement scope and explicit tool capabilities                                 |

A feature is releasable only when its required proof is attached to the tested
source. F34 is a deliberate retirement, not a claim to preserve unsafe behavior.
New engine/generation/shared-profile features get separate IDs and acceptance sets.

## Adversarial lifecycle cases

| ID  | Scenario                                       | Required observation                                                                      |
| --- | ---------------------------------------------- | ----------------------------------------------------------------------------------------- |
| V01 | Two concurrent offers cannot both fit          | One atomic admission; other receives budget reason                                        |
| V02 | Response lost after accepted start             | Same attempt returns same execution, no duplicate load                                    |
| V03 | App/agent restarted in each lifecycle phase    | Reconcile exact container/generation and reservation                                      |
| V04 | Agent unreachable while execution may run      | Unknown stays charged; no speculative replacement                                         |
| V05 | Cancel racing result/exit and repeated cancel  | One monotonic terminal result; grace not reset                                            |
| V06 | CPU busy loop, OOM, PID growth                 | Controls enforced where advertised; cause evidence accurate                               |
| V07 | Child creates descendants                      | All owned descendants stop; no leaked process or reservation                              |
| V08 | Log/metric flood and slow subscriber           | Bounded RAM/spool, explicit overflow, cancel still responsive                             |
| V09 | High-cardinality/unbounded input               | Reject/coalesce explicitly; correct completeness and histogram semantics                  |
| V10 | Full disk or interrupted upload/delete         | No published missing artifact; recovery idempotent                                        |
| V11 | Engine exit 0 without valid result             | Inconclusive execution error, never pass                                                  |
| V12 | Stale generation or replayed events            | Reject old ownership; deduplicate; preserve cursor ordering                               |
| V13 | Heartbeat without work                         | Liveness updates; useful-progress clock remains stale                                     |
| V14 | Shared-process concurrent function spans       | Wall correlation only; no false per-function RSS/CPU claims                               |
| V15 | Artifact failure after tests finish            | Retry publication only, never repeat test side effects                                    |
| V16 | Unexpected HTTP/mock route or secret canary    | Fail fixture or redact canary; no external network escape                                 |
| V17 | Runtime lacks advertised hard controls         | Doctor rejects required profile; no silent downgrade                                      |
| V18 | Fresh install, empty data, future v2 rollback  | No legacy dependency; supported v2 image/schema rollback only                             |
| V19 | Wrong-org object ID/cache/cursor/export        | Scoped 404/rejection; no mixed views or cross-org object attachment                       |
| V20 | Move folder to descendant/other workspace      | Reject cycle/cross-workspace move without partial mutation                                |
| V21 | Settings edited during active attempts         | Accepted snapshots unchanged; lower ceilings drain safely; no silent purge                |
| V22 | Org A and B request parallel runs              | Concurrent admission within shared budget; overflow queues; isolated mode locks correctly |
| V24 | Idle/thermal policy with stale/missing sensors | Source/freshness/unknown shown; no invented thermal readiness; busy host defers idle run  |
| V23 | Fastify schema/compiler bridge and response    | 2020-12 fixtures validated; no silent request mutation or leaked fields                   |

Use fake engine fixtures for deterministic failure coverage; run real engine
conformance for supported image/backend pairs. Fake-engine success alone cannot
establish real Docker, platform or k6 behavior.

## Resource qualification

Use the fixture and proposed targets in [resources](../system/contracts/resources.md).
Measure frontend/backend/agent/attempt scopes independently, including idle/loaded
stack overhead, user-selected pool sizes, parallel and isolated modes, telemetry off/on,
repeated runs, final drain, export, cancellation and post-run idle memory. Exercise
at least one simultaneous multi-engine case after that feature lands. Confirm
aggregate reservation accounting and headroom under pressure, not only each cap.

Report-only, no gate: `qualification/overhead` (amd64, arm64; six ABBA pairs vs stock k6, medians
against [decision 070](../decisions/070-stack-overhead-limits.md)'s limits, a miss fails only that
job; [harness](../../tools/qualification/native-application/overhead/CONTEXT.md)) and `collector`
([decision 060](../decisions/060-collector-qualification.md): OTLP export against a pinned collector
with `telemetry`'s pairs and 5%, no secrets delivered, a paused or stopped collector holds no run).
`telemetry` remains the only required overhead check (5%); a host calibration more than 10% slow makes an
attempt inconclusive and repeats it once ([decision 062](../decisions/062-telemetry-host-calibration.md)).

Qualify Linux containers for amd64 and arm64 separately, including each engine
image. Docker Desktop records VM limits/storage placement; macOS/Windows native
backends are not release targets. An architecture manifest or emulated build alone
does not prove native execution or performance. Native process-mode qualification
is deferred. Verify frontend proxy/auth, private backend/agent ports, and
matched image versions in both source-build and image-pull Compose installs.

## Evidence record and stop rules

Store revision/dirty-input identity, config/schema and engine digest, tool versions,
OS/runtime/backend, requested/enforced budget, commands/exits, measurements,
artifact checksums and limitations. Use planned, locally verified, CI verified and
release qualified only for their actual evidence scope. Failed scanners or missing
prerequisites are failures/blocked, not clearance. Redact evidence before upload.

If a task exceeds its declared budget, reduce/split work or revise the reviewed
contract; never silently increase limits, disable a gate or relabel success.
Keep release rollbacks tied to image/schema/data identities. A clean rewrite
release must finish R0-R4 and their required feature/failure cases before replacing
the published default image.
