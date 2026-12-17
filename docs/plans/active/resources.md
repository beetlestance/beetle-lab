# Resources: data-root reserve, sensors, guard lane and resource export

Status: accepted on 16 December 2026, with every [decision](#decisions) as recommended and a 256 MiB
floor; R1 and R2 are built under [decision 053](../../decisions/053-backend-data-root-reserve.md) (R2's
low-space case runs as the third step of the `storage-stall` release profile), R3–R6 remain. Covers the
Resources row of the [backlog](../backlog.md) ("described but not built"). Paths come from reading
`6961d2b7`, plus PR #103 (`feat/run-survives-short-stall`, decision 052), which is not merged.

## What the code imposes

- **One reserve for everything.** `pool.freeSpaceReserveBytes` (256 MiB, `tools/install/starter/policy.ts`)
  is copied by `tools/install/src/configuration.ts` into `backend-agent.json` and into the agent's
  `minimumFreeBytes`. The same number gates the agent's output guard (`agent/src/bootstrap/runtime.ts`,
  every watch stops `output_limit` at or below it), backend dispatch (`capacity/source.ts`
  `requireCapacity(disk.available > freeSpaceReserveBytes)`), upload staging
  (`files/custody/directories.ts` `reserve`), export jobs (`sqlite/export-jobs/jobs.ts`) and dispatch
  eligibility (`sqlite/dispatch-eligibility.ts`). Nothing is kept back for the metadata database: once
  the agent stops runs at the reserve, collection, event ingest and history writes eat into it.
- **The backend disk is observed only beside the agent.** `BackendDisk` (`app/src/adapters/outbound/capacity/disk.ts`)
  pins `<root>/backend` by handle, device and inode, but `Source.read` samples it only after a valid
  agent capabilities frame. With the agent disabled, unreachable or refusing, `installation-status/index.ts`
  reports `backendFreeBytes` unknown and `installation-status/upgrade.ts` reports the backup space unknown.
- **Low space is silent.** Below the reserve the capacity lease is revoked, so runs stay queued, but
  `agentFacts` was already recorded as ready: `GET /api/v2/capacity` answers `accepting: true`
  (`application/installation-status/capacity.ts`), as before decision 051 for the store.
- **A full disk needs a restart.** `ENOSPC` maps to `capacity_unavailable` for files
  (`files/outputs/errors.ts`, `files/inputs/job.ts`); SQLite's `SQLITE_FULL` (13) falls through
  `sqlite/safe-code.ts` to `unavailable`. The packaged full-storage case
  (`tools/qualification/native-application/disk/`) records that recovery needs freeing space and a
  backend restart.
- **Idle and thermal are consumed, never produced.** `agent/src/admission/policy.ts` defers on
  `idle_unknown`, `runtime_busy`, `thermal_unknown` and `thermal_busy`; the wire
  (`contracts/src/generated/capacity-observation.ts`) already carries optional `idle`, `thermal` and
  `thermalPolicy`; installed config accepts `requiredSensors` and `thermal`. The observer
  (`agent/src/observation/observer.ts`) never sets them ("no idle/thermal invention"), and the starter
  policy requires no sensor, so `preferIdle` runs never defer. `observation/host-usage.ts` already reads
  procfs CPU busy share when it matches Docker info.
- **The guard has its own lane already.** `OutputGuardService` (`agent/src/guard/service.ts`) keeps at most
  two scans for 64 watches (interval 250 ms, TTL 2 s, sample timeout 1 s, up to 2048 file calls a scan),
  independent of the scheduler's 64 originals (`agent/src/scheduler/`). What it shares is the libuv
  thread pool (default 4 threads; nothing sets `UV_THREADPOOL_SIZE`) with staging copies and collection
  reads. Under PR #103 a stale scan no longer stops a measured run for 30 s, and guard readiness
  (`status().ready`) needs only a first fresh scan, so slow scans now delay enforcement rather than stop runs.
- **Metrics export exists.** Decision 045 exports `beetle.disk.backend.{free,total}`,
  `beetle.disk.staging.free` and `beetle.storage.reserve` from the status snapshot, and only the
  scheduler from the agent (`agent/src/bootstrap/otel-export.ts`). Guard freshness, observation age and
  sensors are not exported; no run identifier may be (045).
- **Mixed versions.** A new capabilities field breaks an older backend (`additionalProperties: false`,
  decision 042), so agent-only facts stay in agent `/healthz` and agent export.

## Options

1. **Reserve only in settings:** add a backend reserve setting beside the pool. Needs a settings
   migration, a selector step and UI, for a number nobody can choose well. Rejected for now.
2. **Fixed metadata floor under the shared reserve (recommended):** keep the shared reserve as the
   "stop new work" line and add a fixed internal floor below it that only the backend holds. No
   persisted change.
3. **Exit or read-only mode on low space:** rejected for the reason decision 042 gives for stalls:
   an exit cannot finish custody and leaves runs unsettled.

## Recommended design

- The backend samples its own data root on its own timer, so its space is known without an agent.
- Two tiers: at or below the **reserve plus the floor** (512 MiB free by default), new work is refused
  and capacity says so (`storage_low`); at or below the **metadata floor** (256 MiB, fixed), the backend
  also refuses metadata-growing changes that do not finish, cancel or delete work.
  Reads, cancellation, deletion, retention apply, collection and settlement of admitted work and sign-in
  continue: they are how space comes back.
- Sensors ship as reporting first (no behaviour change while nothing requires them), then opt-in policy.
- The guard lane is built only if a measurement under contention says so.
- Export adds aggregate gauges only.

## Slices

Decision 053 covers R1 and R2; the guard lane gets a later decision. Decision numbers and any migration or selector step are reserved through the coordinator;
`.github/workflows/` changes are the coordinator's. No slice touches `agent/src/guard/` before PR #103 merges.

### R1. Backend data-root monitor (M, about 600 lines)

- Export `BackendDisk` and `pinDisk` from `app/src/adapters/outbound/capacity/index.ts`. New `app/src/bootstrap/data-root-health.ts`, modelled on `object-store-health.ts`: one original
  sample every 5 s, last sample kept; a sample older than 15 s (a blocked or failed read) is `unknown`,
  never `low`.
- `installation-status/index.ts` and `upgrade.ts` read backend space from the monitor, so it is `measured`
  with the agent disabled or down. The capacity source keeps its own per-read sample for the lease.
- Persisted state: none. Contract: [resources](../../system/contracts/resources.md#installation-status-read)
  amends "measured only from a fresh ready sample" for backend disk (decision 053); no schema change.
- Tests: `app/test/capacity/` monitor cases (pin swap, blocked statfs stays unknown, close drains),
  status with no runtime. Qualification: none new; `storage-stall` backend case must still pass.
- Estimate: one agent session (about 4 h); one PR CI run.

### R2. `storage_low` and the metadata floor (M–L, about 1,000 lines)

- Capacity reason `storage_low` (order: `upgrade_pending`, `storage_stalled`, `storage_low`,
  `object_store_unreachable`, `agent_unavailable`); status gains `storageLow: 'reserve' | 'floor' | null`;
  `/health/ready` is `not_ready` with reason `storage_low`; `/healthz` stays 200 (low is not a fault).
- `bootstrap/storage-admission.ts`: below the reserve tier, `createRun`, `retryRun`, `createExport`,
  `createRunExport` and `createInput` get the retryable 503 `capacity_unavailable` before body parsing;
  below the floor, also upload chunk appends and suite, revision and folder creation. Retention apply stays
  open. Web: one status banner (visual baselines regenerated locally in the Playwright image).
- Persisted state: none. Contract: public API capacity enum, `contracts/src/api` schema and generated
  types, [storage](../../system/contracts/storage.md#retention-and-space), decision 053 (amends 051's order).
- Tests: `app/test/installation-status/` capacity order, admission hook table, banner state.
- Qualification: extend the `storage-stall` job with a low-space case on its loop device (fill below
  each tier; capacity `storage_low`, a new run refused, an admitted run settles, retention frees
  space, admission reopens, no restart). About 3 minutes per architecture.
- Estimate: two agent sessions; one PR CI run plus the visual lane.

### R3. Idle and thermal producers, reporting only (M, about 700 lines)

- New `agent/src/observation/sensors/`: idle from the existing procfs CPU busy share (proposed: busy below
  25% of daemon CPU on three consecutive samples, source `procfs-cpu`); thermal from
  `/sys/class/thermal/thermal_zone*/temp`, the hottest zone, source `sysfs-thermal`, bounded to 16 zones.
  Missing, unreadable or mismatched reads publish `value: null` / `celsius: null`, never ready or cool.
- `bootstrap/capacity-observation.ts` already copies them; nothing requires them, so admission is
  unchanged. Agent `/healthz` and status show them.
- Persisted state: none. Contract: [resources](../../system/contracts/resources.md#observation-provenance)
  rows; wire fields already exist (decision 054).
- Tests: fixture `/proc` and `/sys` trees; V24 (stale, missing, future readings).
- Qualification: hosted runners are VMs; thermal zones are usually absent, so a release run can prove
  only "unknown stays unknown" plus a synthetic sysfs fixture; a real sensor needs a local Linux run
  recorded as evidence. Idle qualifies on hosted runners. Estimate: one to two sessions; one PR CI run.

### R4. Sensor policy opt-in (M, about 600 lines)

- `setup` flags for the thermal limit and required sensors, written to the configuration selector with a
  numbered step in `tools/install/upgrade/state.ts` and its test from the floor; the policy digest changes.
- Tests: `tools/install/test/upgrade-state.test.ts`, admission deferral with real producers.
- Qualification: a `conformance` case with `preferIdle` and a busy host. Estimate: two sessions.

### R5. Guard freshness measurement, then a lane only if needed (S, then M)

- After PR #103: a local harness under `tools/qualification/resources/` with 2, 8 and 64 watches, each
  scan a full 256-entry tree, while staging copies and collection reads saturate the thread pool. Record
  scan age (start to start per watch) p50, p99 and max, and output overshoot against the budget, to
  `docs/evidence/guard-freshness-<commit>/`.
- Build a lane only if p99 scan age exceeds 1 s (half the TTL) at the installed `maxConcurrent`. Cheapest
  first: `UV_THREADPOOL_SIZE` in the agent image; then a reserved slot (staging and collection capped one
  below the pool). A later decision only then. Estimate: one session to measure; two to build.

### R6. Resource export (S–M, about 400 lines)

- Backend: `beetle.disk.backend.floor`, `beetle.storage.low{level}` (R1–R2 sources). Agent:
  `beetle.agent.guard.{watched,ready,oldest_scan_age}`, `beetle.agent.observation.{age,known}`,
  `beetle.agent.sensor.idle`, `beetle.agent.sensor.thermal` (R3), from `AgentRuntime.status()`.
  Aggregate active-attempt CPU and memory are optional; per-attempt series are refused by decision 045.
- Contract: [telemetry export](../../system/contracts/telemetry-export.md#what-is-exported) gauge table only.
  Traces and logs stay the separate item; agree the `beetle.*` names with it.
- Tests: reading maps and an in-process OTLP receiver. The `telemetry` profile runs with export off and
  is unaffected. Estimate: one session; one PR CI run.

### D. Close-out (S)

Update [capabilities](../../system/capabilities.md), the change-capacity site guide and `CHANGELOG.md`;
remove the Resources row and delete this plan.

**Total:** six PRs, about 4,000 lines with tests, roughly 10–12 agent sessions and 2–3 weeks of review,
plus one extra case in the `storage-stall` job. R5's lane may be zero lines.

## Decisions

All accepted on 16 December 2026.

1. **Floor size:** a fixed 256 MiB metadata floor, an internal constant, not a setting. It is its
   own threshold (256 MiB free), and the reserve tier moves up to reserve plus floor (512 MiB free by
   default), so the two tiers stay distinct (decision 053).
2. **What the backend refuses** below each tier: the lists in R2; retention apply, deletion,
   cancellation and sign-in always stay open.
3. **Reason and order:** `storage_low` after `storage_stalled` and before `object_store_unreachable`.
4. **Readiness:** `storage_low` makes `/health/ready` not ready; `upgrade_pending` still wins;
   `/healthz` stays 200.
5. **Idle definition:** host CPU busy share below 25% for three samples, Beetle's own runs counting as busy.
6. **Thermal qualification:** fixture-only release proof plus one recorded local Linux run, labelled so.
7. **Guard lane gate:** build only if measured p99 scan age exceeds 1 s (a later decision if so).
8. **Order with other work:** R1–R2 before the Postgres track, R3–R6 when convenient.
