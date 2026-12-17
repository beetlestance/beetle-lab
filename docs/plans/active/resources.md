# Resources: what remains after the sensors, guard measurement and resource export

Status: accepted on 16 December 2026, with every [decision](#decisions) as recommended and a 256 MiB
floor. R1 and R2 are built under [decision 053](../../decisions/053-backend-data-root-reserve.md). R3
(idle and thermal producers), R4 (sensor policy), the R5 measurement and R6 (resource export) are built
on `feat/resources-r3-r6`; behaviour is in [resources](../../system/contracts/resources.md) and
[telemetry export](../../system/contracts/telemetry-export.md#what-is-exported). The full plan is in Git
history before that branch. This file keeps only the work still open; delete it when that is done or
moved.

## Open

### Qualification for R3 and R4

- A `conformance` case with a `preferIdle` run on a busy host: the run waits with `runtime_busy`, then is
  admitted once the host has been quiet for three samples. Unit and admission tests cover the logic
  (`agent/test/admission/sensor-policy.test.ts`); no release profile runs it yet.
- Decision 6's recorded local Linux run with a real thermal zone. Docker Desktop's Linux VM has no
  `/sys/class/thermal`, and the producer reported unknown there (17 December 2026), which proves only that
  unknown stays unknown.

### Pace staging and collection for guard scans (R5 follow-up)

The [measurement](../../evidence/guard-freshness-7e3f0534/README.md) crossed decision 7's gate.
[Decision 063](../../decisions/063-eight-runs-per-agent.md) decided it: an agent runs at most 8 tests at
once, a second CPU and cheaper scans are rejected or deferred. Still open: pace staging copies and
collection reads so their concurrent thread-pool tasks always leave scans a turn (oversubscribed load
starves even 2 watches at 1 or 2 CPUs), then measure again; the cap may rise after that.

## Decisions

All accepted on 16 December 2026.

1. **Floor size:** a fixed 256 MiB metadata floor, an internal constant, not a setting (decision 053).
2. **What the backend refuses** below each tier: retention apply, deletion, cancellation and sign-in
   always stay open.
3. **Reason and order:** `storage_low` after `storage_stalled` and before `object_store_unreachable`.
4. **Readiness:** `storage_low` makes `/health/ready` not ready; `upgrade_pending` still wins;
   `/healthz` stays 200.
5. **Idle definition:** host CPU busy share below 25% for three samples, Beetle's own runs counting as busy.
6. **Thermal qualification:** fixture-only release proof plus one recorded local Linux run, labelled so.
7. **Guard lane gate:** build only if measured p99 scan age exceeds 1 s (a later decision if so).
8. **Order with other work:** R1–R2 before the Postgres track, R3–R6 when convenient.
