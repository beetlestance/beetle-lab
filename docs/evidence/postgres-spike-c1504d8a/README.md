# Postgres P1 spike at c1504d8a

Status: a one-day trial run on 16 December 2026 (18:02–18:30 IST) against source `c1504d8a`, for P1 of the
[bring-your-own-store plan](../../plans/byo-store.md#p1-postgres-spike-go-or-no-go-time-boxed-to-about-one-week).
Its recommendation is an [amendment to decision 044](../../decisions/044-bring-your-own-store.md) that awaits
approval. Everything here is synthetic data on one laptop; nothing was pushed or run in the cloud.

**Answer.** Synchronous round trips fit the backend when a networked database is within about 1 ms, but
only once a few operations stop issuing one statement per row. The median worker operation issues 8 statements
and 99 % issue 26 or fewer, which costs under 0.1 s even at 3 ms. Five operations issue 700–10,000, and the
subtree walk alone would take 11 s at 1 ms against the 5 s watchdog.

## Limits it was measured against

- **5 s watchdog:** `watchProgress` in `app/src/adapters/outbound/sqlite/metadata-worker.ts` (lines 319–325)
  fails the worker with `progress_timeout` after 5,000 ms without a completion while work is pending; the
  clock is described in [storage](../../system/contracts/storage.md#metadata-worker). Startup uses its own
  5 s no-progress timer ([decision 041](../../decisions/041-startup-progress.md)). Decision 044 puts
  `statement_timeout` at 4 s, per statement, below it.
- **256 MiB:** the backend service's `mem_limit: 256m` (`docker-compose.yml`, line 186). The metadata worker
  already runs with `maxOldGenerationSizeMb: 128` (`metadata-worker.ts`, line 129). Backend RSS in the
  hosted repeated-memory profile was 150–158 MiB ([9fdb0336](../release-acceptance-9fdb0336.md)).

## Method

1. **Statement counts.** [`harness/count-patch.ts`](harness/count-patch.ts) wraps `StatementSync`
   `run`/`get`/`all`/`iterate` and `DatabaseSync.exec` inside the real metadata worker (bundled by
   [`harness/bundles.ts`](harness/bundles.ts)) and writes one line per worker reply. Each execution is one
   network round trip under Postgres; `BEGIN` and `COMMIT` count. Trigger callbacks (`db.function`) are
   counted separately: they become plpgsql, not round trips. It drove the whole `app/test` suite (517 of
   519 files passed; the 2 failures are an unrelated missing OpenTelemetry package in the shared install),
   then [`harness/worst-cases.spike.ts`](harness/worst-cases.spike.ts) built the worst shapes the plan names.
   Retention previews run in-process there, counted by the same rule.
2. **Bridge.** [`harness/bridge/sync-bridge.mjs`](harness/bridge/sync-bridge.mjs): the caller runs in a worker
   thread, as the metadata worker does, posts the statement on a `MessagePort`, blocks on `Atomics.wait` over a
   `SharedArrayBuffer` flag, and takes the reply with `receiveMessageOnPort`. A helper thread
   ([`helper.mjs`](harness/bridge/helper.mjs)) owns one async client (`pg`, `postgres`, or a no-network `null`
   driver that isolates the bridge's own cost).
3. **Latency.** Docker Desktop has no `tc` in any local image and pulling one was out of scope, so
   [`delay-proxy.mjs`](harness/bridge/delay-proxy.mjs) delays every chunk by half the RTT in each direction.
   Node timers are 1 ms coarse, so it releases chunks from a high-resolution queue on a `setImmediate` poll;
   the measured overshoot is 0.03–0.3 ms. The bridge ran twice: from the macOS host (Node 26, through Docker
   Desktop port forwarding, base RTT 0.25–0.3 ms, host load average 13–17 from a concurrent release
   qualification) and from a `node:24` container on the same Docker network as Postgres (base RTT under
   0.1 ms, VM load about 1). The container run is the primary result: it is the backend's Node major and
   network shape.
4. **Projection.** [`harness/projection.py`](harness/projection.py): statements × (RTT + 0.02 ms bridge +
   0.10 ms server), where 0.02 ms is the upper sync-minus-async difference and 0.10 ms is an async indexed
   query on the Docker network, its floor included.

## Environment

| Item     | Value                                                                                    |
| -------- | ---------------------------------------------------------------------------------------- |
| Machine  | Apple M4 Pro, 14 cores, 24 GiB, macOS 27.0                                               |
| Docker   | Docker Desktop 29.10.1, arm64, LinuxKit 7.0.14, 10 CPUs, 11.7 GiB                        |
| Postgres | `postgres:17.6` (17.6-2.pgdg13+1) and `postgres:19` (19.0-2.pgdg13+1), aarch64, defaults |
| Node     | 26.7.0 on the host (counts and host bridge run); 24.23.0 in `node:24` (bridge, memory)   |
| Drivers  | `pg` 8.23.1, `postgres` 3.4.11, `pg-native` 3.9.1 (not built), in a scratch folder only  |

17.6 was used for the 15-or-later floor, and `postgres:19` was pulled at 18:30 IST once the floor became 19.

## Statements per operation

From the test suite: 9,649 worker operations of 117 kinds ([`counts-by-operation.csv`](data/counts-by-operation.csv),
[`counts-histogram.csv`](data/counts-histogram.csv)). Fresh startup is 310 statements, most of them the
migration chain that a Postgres baseline replaces.

| Statements per operation | ≤ 2   | 3–10  | 11–20 | 21–50 | 51–200 | 201–1,000 |
| ------------------------ | ----- | ----- | ----- | ----- | ------ | --------- |
| Operations               | 2,184 | 3,830 | 2,468 | 1,095 | 69     | 3         |

Worst cases ([`worst-cases.jsonl`](data/worst-cases.jsonl)) and the projection ([`projection.csv`](data/projection.csv)):

| Operation                                                         | Statements | 0.2 ms | 1 ms   | 3 ms   |
| ----------------------------------------------------------------- | ---------- | ------ | ------ | ------ |
| `patchFolder`, subtree of 10,000 folders (one query per node)     | 10,013     | 3.2 s  | 11.2 s | 31.2 s |
| `listRuns` name search with counts, 256 folders, 255 suites       | 1,743      | 0.56 s | 1.95 s | 5.44 s |
| `previewWorkspaceRetention`, 100-run window                       | 1,336      | 0.43 s | 1.50 s | 4.17 s |
| `previewParentRetention`, 100-run page                            | 1,331      | 0.43 s | 1.49 s | 4.15 s |
| Namespace `list` page (per-item reads)                            | 708        | 0.23 s | 0.79 s | 2.21 s |
| `settleBackendOutput`                                             | 160        | 0.05 s | 0.18 s | 0.50 s |
| `eventIngest`, 100 records (one `INSERT` each, 402 trigger calls) | 111        | 0.04 s | 0.12 s | 0.35 s |
| `getRunEvents`, 100-row page                                      | 109        | 0.04 s | 0.12 s | 0.34 s |
| `createRun`                                                       | 27         | 0.01 s | 0.03 s | 0.08 s |
| Median operation                                                  | 8          | 3 ms   | 9 ms   | 25 ms  |

The search ran with 152 notes, not 255: the fixture's run quota stopped admission. A full set adds about 300
statements. `applyWorkspaceRetention` reached 117 at test scale; it was not measured with 100 candidates.
SQLite itself ran the subtree walk in 69 ms and each preview in 31–41 ms.

## Bridge

| Container run, mean ms per round trip | Async `pg` | Sync `pg` | Sync `postgres` |
| ------------------------------------- | ---------- | --------- | --------------- |
| Direct (no proxy), `SELECT 1`         | 0.080      | 0.091     | 0.072           |
| Direct, indexed child query           | 0.093      | 0.113     | 0.082           |
| Proxy at 0.2 ms, child query          | 0.330      | 0.347     | 0.345           |
| Proxy at 1 ms, child query            | 1.283      | 1.254     | 1.166           |
| Proxy at 3 ms, child query            | 3.322      | 3.287     | 3.388           |

- **The bridge's own cost** (the `null` driver, 20,000 calls): 0.005 ms mean, 0.016 ms p99 in the container;
  0.010 ms mean, 0.024 ms p99 on the loaded host. Sync minus async on real queries is 0.01–0.03 ms, inside
  the noise of the proxy.
- **The walk itself, measured** (10,000 queries through the bridge): 0.9 s direct, 3.7 s at 0.2 ms, 12.2 s at
  1 ms and 33.6 s at 3 ms. The same tree in one recursive CTE: 5.9, 6.3, 7.1 and 8.7 ms.
- **Ingest, measured:** 100 single-row inserts in a transaction took 13, 46, 125 and 341 ms; one set-based
  insert took 0.6–6.6 ms. Raw: [`bench-docker-network.json`](data/bench-docker-network.json),
  [`bench-host.json`](data/bench-host.json).

## Memory

From the container, three fresh processes per driver ([`memory-helper-unbounded.jsonl`](data/memory-helper-unbounded.jsonl),
[`memory-helper-32mib.jsonl`](data/memory-helper-32mib.jsonl)). Baseline RSS 44 MiB.

| RSS added           | Thread only | Driver connected | After 2,000 small queries | After 20 reads of 10,000 rows |
| ------------------- | ----------- | ---------------- | ------------------------- | ----------------------------- |
| `pg`, no heap limit | +18 MiB     | +24 MiB          | +50 MiB                   | +107–108 MiB                  |
| `pg`, 32 MiB limit  | +18 MiB     | +24 MiB          | +40–43 MiB                | +66–70 MiB                    |
| `postgres`, 32 MiB  | +18 MiB     | +25 MiB          | +40 MiB                   | +65–70 MiB                    |

With the helper limited, the backend would sit near 180 MiB idle and up to about 230 MiB under large reads,
inside 256 MiB but with little margin. The helper needs `resourceLimits`, and results must stay bounded as
the SQLite reads already are.

## PostgreSQL 19

Re-run 18:31–18:33 IST from the same container, beside a 17.6 control ([19.0](data/bench-docker-network-pg19.json),
[control](data/bench-docker-network-pg17-control.json), [memory](data/memory-helper-32mib-pg19.jsonl)). 19.0 matches 17.6 within run-to-run spread.

| Measured, ms unless marked                                   | 17.6 first                | 17.6 control              | 19.0                      |
| ------------------------------------------------------------ | ------------------------- | ------------------------- | ------------------------- |
| Walk of 10,000: direct / 0.2 / 1 / 3 ms (s)                  | 0.88 / 3.71 / 12.2 / 33.6 | 0.84 / 3.85 / 11.7 / 31.9 | 0.91 / 3.48 / 11.7 / 32.4 |
| Recursive CTE, direct / 3 ms                                 | 5.9 / 8.7                 | 5.3 / 8.0                 | 4.8 / 8.0                 |
| 100 single-row inserts, direct / 3 ms                        | 13 / 341                  | 9 / 322                   | 11 / 336                  |
| One set-based insert, direct / 3 ms                          | 0.8 / 4.0                 | 0.5 / 3.6                 | 0.6 / 3.9                 |
| `pg` RSS added: connected / after large reads, 32 MiB helper | 24 / 66–70 MiB            | —                         | 24 / 70–71 MiB            |

## Drivers

| Driver            | Installed size               | Sync-bridge fit                                          | TLS `verify-full`                                                                    | Maintenance (read, not measured)               |
| ----------------- | ---------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------- |
| `pg` 8.23.1       | 824 KiB, 14 pure-JS packages | One explicit `Client`; `code` is the SQLSTATE; worked    | Node `tls` options (`ca`, `servername`); `sslmode=require` already means verify-full | node-postgres, the most used; regular releases |
| `postgres` 3.4.11 | 380 KiB, no dependencies     | Worked through `sql.unsafe()`; tagged templates unused   | `ssl: 'verify-full'` or a `tls` options object                                       | One maintainer, slower cadence; Unlicense      |
| `pg-native` 3.9.1 | 2.5 MiB plus system libpq    | Has `querySync`, so no bridge, but no timeout of its own | libpq `sslmode=verify-full`                                                          | Native build with node-gyp on Alpine           |

Latency and memory were the same for `pg` and `postgres` within noise. `pg-native` was not built: its
install script is blocked here, and the backend image is `node:24-alpine`, which would need libpq and a
compiler. Neither TLS mode was exercised against a server with a certificate.

## Recommendation and conditions

Go with conditions, with `pg` 8.x in a helper thread; the user has since set the floor to PostgreSQL 19. See the amendment to
decision 044. The conditions:

1. **A budget of 300 statements per operation,** enforced by a test built on the counting wrapper. 300 costs
   0.34 s at 1 ms and 0.94 s at 3 ms. Over budget today: the subtree walk (`Entities.subtreeHeight`) and the
   search's folder expansion (`run-search/names.ts`) become recursive CTEs; the retention previews' per-run
   facts become one batched read per window; search candidate, note and per-suite reads are batched; the
   namespace page joins instead of reading per item. Estimate: 2–3 engineer-weeks, landed in SQLite first so
   both dialects share them, before P5.
2. **Supported RTT of 1 ms or less** (same host, LAN or zone). Setup measures it and warns above.
3. **Memory:** helper `resourceLimits` and the repeated-memory profile passing with Postgres before P7.

## Reproduce

Commands ran from the worktree root with `PATH=/opt/homebrew/bin:$PATH`; `SPIKE_DEPS` is a scratch folder with
`npm i pg@8 postgres@3`, never the repository.

```sh
SPIKE_COUNT_FILE=/abs/counts.jsonl npx vitest run -c docs/evidence/postgres-spike-c1504d8a/harness/vitest.count.config.ts app/test
SPIKE_COUNT_FILE=/abs/worst.jsonl npx vitest run -c docs/evidence/postgres-spike-c1504d8a/harness/vitest.count.config.ts docs/evidence/postgres-spike-c1504d8a/harness/worst-cases.spike.ts
docker run -d --name pgspike-p1 -e POSTGRES_PASSWORD=spike -e POSTGRES_DB=spike -p 127.0.0.1:55432:5432 postgres:17.6
node harness/bridge/delay-proxy.mjs 55441 127.0.0.1 55432 0.2   # and 0, 1, 3 on other ports
SPIKE_DEPS=/abs/deps node harness/bridge/bench.mjs out.json direct:55432:0:w proxy0.2:55441:0.2:w
SPIKE_DEPS=/abs/deps node --expose-gc harness/bridge/mem.mjs pg <host> <port>   # HELPER_OLD_MB=32 to limit
```

Container runs mount `harness/bridge` and the scratch folder into `node:24` on a user network (`PGHOST`, `PGPORT`,
proxies on 6000–6003). `*.spike.ts` sits outside the default vitest include, so CI never runs it.
