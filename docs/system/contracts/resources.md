# Resources

The agent owns host capacity: admission, reservations, resource observations,
guards and per-attempt telemetry. The backend consumes a published capacity
observation and mirrors it for dispatch; it never holds an independent copy of
host capacity. Offline capacity changes are owned by `tools/install/capacity/`.

## One capacity authority

| Rule                                                                                                                                                                                                                                                                                               | Enforced by                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Admission is one Journal transaction across all organisations; no engine, export or build bypasses it                                                                                                                                                                                              | `agent/src/admission/`, `Journal.admission`           |
| For each resource: sum(active reservations) + control reserve + headroom ≤ configured pool, bounded by runtime-reported capacity                                                                                                                                                                   | `agent/src/admission/policy.ts`                       |
| A job whose minimum exceeds the whole pool is rejected, never left queued                                                                                                                                                                                                                          | `agent/src/admission/`                                |
| A temporarily blocked job defers with a typed reason and holds no execution slot                                                                                                                                                                                                                   | `agent/src/admission/`, `agent/src/installation/`     |
| FIFO within a class; smaller jobs may bypass for 30 s, then the queue drains for the oldest feasible job                                                                                                                                                                                           | `agent/src/admission/`                                |
| Timeout never sums across attempts; lowering a pool preserves retained debt and drains                                                                                                                                                                                                             | `agent/src/admission/`                                |
| Raising a default never raises an installation cap; each accepted run stores its effective budget                                                                                                                                                                                                  | settings resolver, `agent/src/admission/`             |
| A run's CPU, memory, time and output are what the request names, else sized at intake from the organisation cap, the execution policy, the suite's last three runs and the load plan; a plan that cannot finish within the ceilings is refused before the start (decision 036, amended)            | `app/src/domain/settings/capacity.ts`, `plan-size.ts` |
| `isolated` runs wait until nothing else is charged, then hold the whole pool across organisations until release; `parallel` runs never start beside a charged isolated run                                                                                                                         | `agent/src/admission/policy.ts`                       |
| An idle or thermal preference may defer a new start (`idle_unknown`, `thermal_busy`, `thermal_unknown`) but never alters an active run; an unknown sensor never counts as idle or cool                                                                                                             | `agent/src/admission/policy.ts`                       |
| At most the configured `maxConcurrent` (≤ 64) runs are charged at once; the next defers `concurrency` before staging. Below that the CPU queue decides. Recovered work counts but always reattaches ([decision 063](../../decisions.md#063-the-cpu-queue-not-a-fixed-count-limits-an-agents-runs)) | `agent/src/admission/policy.ts`                       |

- Run limits from the load plan (decision 036, amended; `contracts/src/run-plan/`), measured on 24 December 2026 on local
  Docker (10 CPUs, a desktop with other work), k6 2.4.0, a plain HTTP target that answers at once, 40 s of load per case:

  | Case                                   | k6 CPU, total ms                | Peak memory, MiB        | Chart history per second |
  | -------------------------------------- | ------------------------------- | ----------------------- | ------------------------ |
  | 1 request at 30 / 500 / 2,000 a second | 2,900 / 11,400 / 31,500         | 159 / 167 / 196         | 5 to 6 KB                |
  | 7 requests, 2 checks each, 30 / 500    | 3,300 / 12,800                  | 178 / 207               | 29 / 31 KB               |
  | 30 requests, 1 check each, 100         | 6,200                           | 246                     | 101 KB                   |
  | 1 / 100 / 500 / 1,000 virtual users    | 1,600 / 3,700 / 11,500 / 20,100 | 119 / 198 / 600 / 1,029 | 5 KB                     |
  | 100 virtual users, 1.9 MiB CSV dataset | 4,200                           | 269                     | 5 KB                     |

  Peak pids stayed at 46 or less, and a run took under 2 s more than its load. Memory is sampled, so short peaks can be
  higher. A 7-request, 30 a second run against a real HTTP service wrote 15.5 KB a second, under half of the local figure
  for that shape, so the estimate errs high; history that does not fit ends early and refuses nothing (decision 092).
  Those figures are before gzip. Each second is stored gzipped on its own (decision 093): over the seconds of two 30-minute
  runs that was 7 and 9 times smaller, and the estimate takes 6 and adds 150 bytes of index a second.
  Memory also grows with the requests a run sends, since k6 keeps every timing until its end summary: a 4-request suite
  at 500 a second went from 157 to 486 MiB over 29 minutes, about 400 bytes a request, which the estimate adds. Not measured: TLS, a slow or widely spread target (wider latency histograms take more history), and files over
  2 MiB.

- CPU estimate ([decision 066](../../decisions.md#066-admission-counts-each-runs-estimated-cpu), `agent/src/admission/cpu-estimate.ts`), each part admitted beside the charged runs, recovered ones included; a shortfall defers `cpu_unavailable` (not `budget_unavailable`, which stays memory and PIDs), reported as advisory `admissionWait` and shown as `capacityBlockReason: cpu_unavailable` (metadata migration 055). Engine: the run's CPU limit (`budget.cpuMillis`, enforced as `NanoCpus`) against the pool's CPU; VUs and arrival rate do not lower it, since CPU per VU depends on target latency and script (3.0.0: about 1.4 ms of k6 CPU per request at a 10 ms responder).
- Agent: `GUARD_WATCH_CPU_MILLIS` = 75 m per run against `AGENT_CPU_MILLIS` = 1000 m (compose `cpus: 1`), so 13 runs fit. Measured on local Docker (10 CPUs, 4-VU runs, one request each, guard scan replaying unchanged listings, `agent/src/staging/output-cache.ts`): the agent used about 115 m idle and added 55, 52 and 50 m per run at 8, 12 and 16 concurrent runs (555, 734 and 918 m in all, about 92% of the agent's CPU at 16), and the oldest guard scan was never older than 684 ms against the 2 s freshness TTL. The constant is the worst figure, 55 m, plus 30% headroom, rounded up; a lower measured cost is what admits more runs (decision 063).

Run budget means per-attempt CPU, memory, PID, timeout and output maxima. Pool
budget means the installation-wide concurrent sum. CPU ceilings throttle, memory
ceilings may OOM-stop and deadlines stop. Admission rejection reasons are the
closed `admission.reason` enum in `contracts/src/generated/`.

## Observation provenance

| Resource              | Source                                      | Notes                                        |
| --------------------- | ------------------------------------------- | -------------------------------------------- |
| CPU, memory           | Docker daemon/VM totals                     | Docker Desktop reports the VM, not the host  |
| PIDs, output, staging | Configured aggregate policy                 | `physicalPidCapacity` is always null         |
| Free staging disk     | `statfs` of the verified agent staging root | Not backend metadata/input/output capacity   |
| Idle                  | `procfs-cpu`: host CPU busy share           | Idle after 3 samples below 25% of daemon CPU |
| Thermal               | `sysfs-thermal`: hottest of ≤16 zones       | Missing, partial or over 16 zones is null    |

- Idle and thermal (`observation/sensors/`) are read only beside a procfs read that matches Docker info. Idle: the last three host CPU busy shares all below 25% of daemon CPU, Beetle Lab's runs counting as busy; any busy one reads `false`; an unmeasured read publishes `null` and restarts the count. Thermal: the hottest `/sys/class/thermal/thermal_zone*/temp`; none, an unreadable zone or more than 16 zones is `null`.
  Agent `/healthz` and `AgentRuntime.status()` show both as `sensors: {idle, thermalCelsius}` (diagnostics only).
  Release `conformance` case `idle-busy-host` qualifies idle: a `preferIdle` run waits `host_busy` (`runtime_busy`) while a bounded burner container keeps the host busy, then starts once it stops ([idle](../../../tools/qualification/native-application/idle/CONTEXT.md)).
- Configured-only ceilings include reserve and headroom, so the effective pool
  subtracts them exactly once.
- Source labels describe provenance; they authenticate nothing.
- Docker supplies CPU, memory and PID controls only. Timeout and output readiness
  come from live guard owners (`agent/src/timeout/`, `agent/src/guard/`); a
  capacity producer never invents them. Output is a bounded-writer stop guard, not
  a filesystem quota; a required `hard-output-quota` is unsupported.
- One full observation composer supplies guards; omission revokes them.
- The observer (`agent/src/observation/`) owns one original sample, no queue,
  and reads the staging root with pinned identity before and after a bigint
  `statfs`, then read-only Docker version/info. Failure yields unknown. Close
  aborts and waits for the original sample; it never closes the shared transport.
- Journal reopen clears observations without changing queued or charged ownership. Process restart
  cannot inherit guard readiness. A sticky observation write failure exits the agent so it restarts.

## Capacity observation wire

`Capabilities.capacity` is the sole per-run budget and is required; the shape is
`CapacityObservation` in `contracts/src/generated/`. It is built only from
`ObservationPublisher.snapshot` in `agent/src/bootstrap/capacity-observation.ts`.

| Invariant        | Value                                                                                                                                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expiry           | min(publisher expiry, sample start + `observationTtlMs`)                                                                                                                                                                                                                |
| Ordering         | sample start ≤ observed time ≤ expiry; guards are never future-dated                                                                                                                                                                                                    |
| Refusal          | absent, expired, malformed or exhausted facts return 503, never an empty catalogue                                                                                                                                                                                      |
| Renewal          | GET and acknowledgement never renew a source; repeated reads preserve times and digest                                                                                                                                                                                  |
| Clock model      | `local-shared-wall`: one host/VM wall clock is assumed, not proven                                                                                                                                                                                                      |
| Pool             | total allowed capacity before active reservations, including staging, minus reserve and headroom once                                                                                                                                                                   |
| Per-run          | clipped to the pool; staging allowance = min(pool staging, per-run staging)                                                                                                                                                                                             |
| Concurrency      | `maxConcurrent` as configured (≤ 64); the CPU queue limits runs below it (decision 063)                                                                                                                                                                                 |
| Engine bounds    | optional `engineProvider.maxRunSize` and `maxConcurrentEngines` are hard bounds when set, unset by default; checked before `create`/`start` ([installation](installation.md#engine-provider)). The `ecs` provider cannot cap PIDs per run and reads no resource samples |
| Runtime controls | filtered to `cpu`, `memory`, `pids`                                                                                                                                                                                                                                     |

`policyDigest` is lowercase SHA-256 of the UTF-8 prefix
`beetle-lab.capacity-policy.v1`, LF, then canonical JSON (≤ 128 KiB) of
`{configuration, installedIdentities}` in catalogue order. It exposes no paths
or credentials and authenticates nothing.

Backend receipt (`app/src/adapters/outbound/sqlite/`): the runtime observation lease is half-open, `observedAtMs ≤ now < min(expiresAtMs, observedAtMs + runtimeTtlMs)`, checked at caller ingress and worker dequeue. `runtimeTtlMs` defaults to 5000 ms (bounds 1–60000 ms). Queueing never refreshes age.
Clock rollback revokes; a persistent source-time high-water fence requires a strictly later observation to restore capacity. An older observation, or a different one with the same source time, revokes; an identical replay keeps the original lease and never extends it; nothing sampled at or before the revocation point restores capacity (`sqlite/runtime.ts`). Malformed ingress never replaces a valid observation. Receivers compare installation and installed engine identities and retain original Offer pins; a later capability response never selects a newer profile.

## Installation status read

`getInstallationStatus` and scoped `getRunQueue` are informational session-guarded reads;
neither contacts the agent nor grants dispatch. [Engine metadata](engine-metadata.md) defines version labels; [storage](storage.md) defines additive `storageLatency`.

- Agent state comes from the last capacity sample held in memory (no migration). Without a runtime
  it is `disabled`; before a sample, `unknown`. No HTTP reply is `unreachable`; a refusal or failed
  check is `unavailable`; a ready sample older than 5000 ms, or future-dated, is `stale`.
- Host and staging quantities are `measured` only from a fresh ready sample, else `unknown`; backend space comes from the backend's own data-root sample (`bootstrap/data-root-health.ts`, every 5 s, unknown after 15 s; [decision 053](../../decisions.md#053-the-backend-watches-its-own-data-root-and-keeps-a-metadata-floor)), so it is measured without an agent. Additive 1.0 `daemonCapacity` (raw Docker-info totals when both were measured, else `not_measured`) brings `poolLimit` (totals minus control reserve and headroom; `pool.limit`, informational, never admission or a settings limit; `pool.policy` mirrors the [live pool policy](#live-pool-policy)) and `hostUsage`: a procfs read (`observation/host-usage.ts`) whose CPU count and MemTotal equal Docker info's; CPU use is the busy share since the previous matching read. Otherwise `not_measured`.
  Image presence means the pinned digest was verified at agent start (`verifyInstalledImages`); no later re-inspection here. A missing image is found before admission ([engines](engines.md#manifest)).
- Pool usage mirrors backend dispatch accounting (charged runs and exports, ≤ 64); agent admission
  stays final. Queue position counts uncancelled queued runs and exports ahead by `queue_order`.
  Holders are named only within the workspace; others are counted. `capacityBlockReason` is individual fit only; null never grants dispatch.
  While `waiting` is `agent_admission` it is the agent's latest reported deferral (advisory `admissionWait`, e.g. `output_unavailable` when retained results fill the output pool, `cpu_unavailable` when the runs already charged leave too little CPU, `engine_image_missing` while Docker does not hold the engine image), or null if none reported.

## Timeout watchdog

`agent/src/timeout/` requests typed `timeout` or `clock_integrity` stops. It
owns no lifecycle transition and certifies neither termination nor release.

| Limit               | Value                                                              |
| ------------------- | ------------------------------------------------------------------ |
| Watches per service | 64; no pending queue                                               |
| Poll interval       | default 100 ms, integer 10–1000 ms                                 |
| Timeout grace       | supervisor's 5 s policy; `clock_integrity` requests emergency kill |

- Registration happens immediately after admission or recovery, before staging.
  A monotonic sample is captured before the durable supervision read; waiting
  for that read consumes budget. Wall deadline = `admittedAt + timeoutMs`;
  monotonic deadline = sample + max(0, wall deadline − `clockHighWater`).
- Registration never restarts the budget. An expired or fenced registration
  stops before launch. Duplicate identical registration returns the same watch;
  conflicting identity rejects without extending the deadline.
- Monotonic rollback, invalid clocks, durable fencing or unsafe arithmetic fence all
  watches, request `clock_integrity` and latch the guard. A wall rollback (VM resync after
  host sleep) fences every watch the same way, then re-baselines; forward jumps only shorten.
- Stop intent is persisted before signalling. Stop rejection is sticky and
  rejects close. Close fences callbacks and drains every original; unknown stop
  mutations are never retried. No watch authorizes deletion or capacity release.
- Fresh guard publication requires output AND timeout readiness together.
- The poll interval and grace are not an end-to-end stop bound: event-loop starvation, bounded
  journal intake, held create/start/stop originals and serial supervisor ownership can delay
  the actual signal. Full-pool stop latency and overshoot need native measurement.

## Per-attempt telemetry

`agent/src/telemetry/` produces `resource.summary` events from the Docker
one-shot stats endpoint for an already-owned, inspected, running container.

| Limit                      | Value                                                           |
| -------------------------- | --------------------------------------------------------------- |
| Monitored actors           | 64 per supervisor                                               |
| Concurrent stats reads     | 2 shared originals, refused without a queue (counted as missed) |
| Sample interval / deadline | 1 s / ≤ 1 s                                                     |
| Journal publication        | every 5 s plus one final summary on runtime exit                |

- Readings: CPU is the last cumulative counter in whole milliseconds; a decrease
  marks `counter_reset`. Memory is raw `memory_stats.usage` (not cache-adjusted)
  and PIDs is `pids_stats.current`; both are sampled maxima, not kernel peaks.
- Missing values are null with a reason, never zero. Output bytes stay null.
  Agent restart starts fresh maxima with a discontinuity marker.
- A stats reply with an omitted ID is accepted only when the request was bound to
  the exact 64-character container ID, method and path, and ownership was
  unchanged across the reply. A present wrong or shortened ID refuses.
- Stats IO is never on the create/start/kill/cancel path. Lifecycle and resource
  events share one serialized ordinal owner; at most one issued resource event and
  one newer coalesced observation are retained. No resource event is appended
  after the closed `finalAgentSeq`.
- `SupervisorOptions.requireResourceTelemetry` is true in installed bootstrap.
- Summaries are informational: they never change a Run or result verdict.

## Bounded duration distributions

`@beetle/contracts/metrics` owns the single `exponential-v1` histogram used by
engine, backend and browser; percentiles are never averaged across windows.

| Limit                          | Value                                                                       |
| ------------------------------ | --------------------------------------------------------------------------- |
| Positive buckets               | 64 contiguous; start scale 4, downscale to −10                              |
| Standalone distribution JSON   | ≤ 2 KiB, checked before parsing                                             |
| Percentiles                    | p50, p90, p95, p99 by nearest rank, with bounds clipped to observed extrema |
| Engine transient metric buffer | 8 MiB                                                                       |

Zero is counted separately; an empty population returns null; a missing sample
never becomes a measured zero. Estimates carry source `histogram-estimate` and
are not native k6 final quantiles; native summary mapping keeps threshold
authority. A rejected record or merge leaves the previous distribution unchanged;
extreme samples are kept by downscaling, never clamped or dropped, and every
count, increment and merge sum is overflow-checked.

## Offline capacity change

`tools/install/capacity/` grows per-run memory, the aggregate output pool or (`--share auto`, decision 036) the machine share on a stopped installation. Operator steps are in the guide.

- `config/installation.json` stays immutable provisioning evidence; `config/configuration-state.json` (≤ 128 KiB, `contracts/src/installation-generation/`) is the sole mutable selector. Services must see it through the shared read-only `config` directory mount; a single-file bind keeps the replaced inode and serves a stale selector.
- Both serving loaders require a `ready` selector, check unchanged baseline bytes and recheck the selector after taking their serving leases. Missing, malformed or `reconfiguring` selectors refuse serving.
- The change requires both startup leases and a cold source: no queued, charged or active work, unacknowledged delivery, unfinished mutation or live runtime.
- Order: publish a `reconfiguring` selector with operation UUID, expected settings, kind/amount and proposed generation; apply one settings CAS; close the metadata writer; publish `ready`. Generation digests bind kind and amount.
- Grow-only: a request above the installed pool is refused. Memory changes keep the pool; output changes grow only aggregate output within the existing storage allocation and reserve. A share change binds the measured Docker totals, sets pool and per-run CPU and memory to the share (refused below the current pool) and lowers the engine minimum to 250 m / 64 MiB. Completed Offers and baseline files are never rewritten.
- `BEETLE_MAX_RUN_TIME` (whole `s` or `m`, at most `35m`; anything else stops setup before it writes) is applied by ordinary setup through the same coordinator, after any upgrade on start has finished (decision 090). It raises the server's time ceiling and the agent's maximum to the value and both output ceilings to 160 MiB (never above their pools), never lowers, and does nothing once the agent's maximum already covers it. Unfinished work refuses it with nothing written. An interrupted change is finished on the next start, whether or not the variable is still set. A remote agent takes the shipped policy from its own setup on update; one that allows less is given no longer run.
- Replay with the same UUID after completion is unchanged; an unfinished selector requires the same UUID, kind and amount and an identical derived generation.
- Sensor policy (`tools/install/sensors/`, `--require-sensors none|idle|thermal|idle,thermal` or `--thermal-max-celsius 1–150|none` on the same entry): one atomic selector rename sets or removes the version 3 selector's `sensors` field (`{version, operationId, requiredSensors, thermal: {maximumCelsius, configuredAt} | null}`); each flag sets its part absolutely and keeps the other. It needs both startup leases, a `ready` version 3 selector and no fence; the policy already in force is `unchanged` and writes nothing. The agent applies it over the request's `requiredSensors` and `thermal` (source `setup-sensor-policy`) at its next start, so `policyDigest` changes; a version 2 selector carrying `sensors`, or a malformed one, refuses serving.
- A selector carrying an offline upgrade fence refuses every capacity change with `upgrade_blocked` until activation or rollback ([upgrade](upgrade.md)), and one bound to PostgreSQL metadata changes the settings in the bound schema through setup's session ([metadata store](metadata-store.md#upgrade-capacity-and-backup)); an `origin` field ([origin change](origin-change.md)) is carried unchanged.

## Live pool policy

`PUT /runner/v1/capacity-policy` (bearer and `x-beetle-journal-authority`, no organisation scope) changes only the CPU and memory pool admission uses, without a restart. The backend exposes it as session-guarded `requestRuntimePool` (`POST /api/v2/installation/runtime-pool`); Settings › Capacity uses it to raise CPU and memory for runs.

- The installed pool stays the baseline and fallback. Journal column `admission_settings.capacity_policy_json` (migration 031, ≤ 64 KiB) binds the adopted pool to a digest of installed pool, per-run, reserve and headroom. A changed baseline (offline capacity change or setup) restarts from it, bumps the version and refuses a pending request `baseline_changed`; a restart otherwise reapplies the adopted pool.
- Each request carries a lowercase `requestId` and `expectedVersion`. A replay returns the stored receipt; a reused id with a different body is 409. The newest 64 receipts are kept, never dropping a pending one first.
- Refused receipts name `version_conflict`, `capacity_unknown` (no known Docker-info CPU and memory sample ≤ 5000 ms old), `above_limit` (above daemon totals minus control reserve and headroom) or `below_run_ceiling` (below the smallest run an installed engine accepts; per-run ceilings do not hold the pool up, and apply up to the current pool). The backend refuses a pool below the installation settings pool with `invalid_value` before any agent call, so saved settings always fit the adopted pool.
- Lowering CPU or memory for runs needs only the installation settings pool, which limits dispatch at once. Stored per-run ceilings, run defaults and organisation caps above it stay saved and count as the pool. The same transaction cancels queued runs and exports that fitted before and no longer do, with a run note and a `cancelOutgrownWork` audit row naming the caller. Lowering a per-run ceiling (any of the five) does the same. `InstallationStatus.pool.queuedReservations` lists, grouped by size, the queued work that fits the current limits, so Settings and `set_capacity` count exactly what a new value cancels. A new pool value or organisation cap below `capacityPolicy.smallestRun` is refused `below_smallest_run`. The installation pool does not limit a remote agent's total (decision 078); runs already sent to an agent are not stopped. Settings › Capacity raises in one action: `requestRuntimePool` if the values do not fit the adopted pool, then the settings patch.
- Growing both CPU and memory is adopted at once: admission re-sums charged reservations against the pool on every decision, so a larger pool still holds them and observed capacity still clips it. Any lowering stays `pending` until nothing is charged (checked every second), then is adopted; a newer accepted request refuses it `superseded`.
- Adoption rewrites the effective `configuration_json`. Capabilities add `capacityPolicy` and a recomputed `policyDigest`; `validateInstallation` checks settings changes, exports and admission against the published `observation.pool`; reading settings checks stored policy only, so it never waits on or fails for an observation. The upgrade fence refuses the backend route with `upgrade_pending`; the offline tool keeps `upgrade_blocked`.
- An agent 409 (authority mismatch or reused id) maps to API `conflict`; any other agent failure is `capacity_unavailable`. Capabilities may briefly show the previous pool; admission stays final.

## Related

- [Overview](../overview.md)
- [Change installed capacity](../../../site/src/content/docs/guides/change-capacity.md)
- [Agent staging](../../decisions.md#006-agent-staging-paths-and-pre-write-accounting)
- [Native k6 response memory](../../decisions.md#005-native-k6-response-memory)
- [Installation](installation.md)

## Anchors

| Code                                          | Reviewed       |
| --------------------------------------------- | -------------- |
| `agent/src/admission/`                        | `79d3b9eefc28` |
| `agent/src/observation/`                      | `b58d8cec93b6` |
| `agent/src/bootstrap/capacity-observation.ts` | `8b5dbfed53e9` |
| `agent/src/timeout/`                          | `b6655e6d382f` |
| `agent/src/telemetry/`                        | `adae7a0b7973` |
| `tools/install/capacity/`                     | `bc527647e0cc` |
| `agent/src/bootstrap/capacity-policy.ts`      | `86020eda735b` |
| `agent/src/journal/capacity-policy.ts`        | `13a6e8a1e4de` |
| `app/src/application/runtime-pool/`           | `a2c346c14e75` |
