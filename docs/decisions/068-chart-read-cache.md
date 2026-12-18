# Decision 068: A disposable disk cache for chart reads from S3

Status: accepted on 18 December 2026; built on 18 December 2026 (behaviour:
[object store](../system/contracts/object-store.md#invariants),
[result presentation](../system/contracts/result-presentation.md#recorded-charts)). It settles the backlog's open question on chart
reads from an S3 artefact store ([decision 044](044-bring-your-own-store.md),
[external stores](../system/contracts/external-stores.md)).

## Context

With S3 as the artefact store, every chart read of a finished run (charts, comparisons, latency
attribution) downloads the run's published metric windows from the bucket: up to 32 MiB, verified by
SHA-256 in one pass ([result presentation](../system/contracts/result-presentation.md)). Reopening a
result, or comparing it again, repeats the download. A finished run's published windows never change,
so the same bytes are fetched again and again.

## Decision

- **A bounded disk cache in the backend.** The backend keeps recently read published metric objects
  on its own disk, bounded to about 512 MiB and evicting least recently used entries.
- **Digest-checked.** An entry is keyed by the object's recorded SHA-256 and served only when its
  bytes still match it, so a damaged or stale entry is a miss, never a wrong chart.
- **Disposable.** The cache holds no state of record: deleting it at any time costs only a
  re-download. It is not part of backups, upgrade copies or moves, and a run's deletion or retention
  drops its entries.
- **Immutable HTTP caching for finished runs.** Chart responses for finished runs carry
  `Cache-Control: private` with `immutable` and a long `max-age`, so a browser reuses its own copy;
  responses for runs still in progress stay uncached. `private` keeps shared proxies from storing
  them.
- **No Redis.** No cache service is added.

## Rejected

- **Redis**: it holds the whole cache in memory, its single thread serialises 32 MiB values behind
  each other, and it is one more service to host, which decision 044's "connect, don't host" rules
  out for stores.
- **An unbounded or in-memory cache**: the backend's memory and disk are budgeted; a cache must have a
  fixed ceiling.
- **Browser caching alone**: each browser and each cleared cache downloads again, and the backend
  still fetches from S3 every time.

## Consequences

- Placement and bound, as built: `<data>/backend/chart-cache/`, 512 MiB (a constant, not a
  setting), entries of at most 32 MiB. A fill that would leave free space at or below the reserve
  tier of [decision 053](053-backend-data-root-reserve.md) is refused and the cache empties itself.
- A browser may keep a deleted run's chart in its own private cache until it evicts it; the backend
  no longer serves it.
- Local-store installations read from disk already and do not need the cache.
