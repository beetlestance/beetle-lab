# S3 object store adapter

An S3-compatible implementation of the backend's two artefact ports, `OutputByteStore` and
`OutputDeletionStore` ([outputs collection](outputs-collection.md#backend-artifact-files),
[outputs settlement](outputs-settlement.md)), for [decision 044](../../decisions.md#044-bring-your-own-postgres-and-s3).
The output runtime selects it when the selector records an artefact store binding
([external stores](external-stores.md)); otherwise installations publish to local files. Its
callers see the same port, codes and receipts as the local store, plus `unavailable`.

## Ownership

| Side                                         | Owns                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Caller (store binding, output runtime)       | the `S3StoreConfig` values, the local staging roots and lease, when to open and close                                          |
| Local staging half (`files/outputs/staging`) | the namespace lease, root pins, two jobs and one per token (published reads of a token share it), staging `prepare` and append |
| Adapter (`adapters/outbound/object-store`)   | publication, published reads, removal, the marker object, credentials and HTTP                                                 |
| Operator                                     | the bucket, credentials, versioning and lifecycle rules                                                                        |

Staging stays local (decision 044): resumable appends need a file, and only publication crosses the
network. Opening the adapter makes no network call; an unreachable store surfaces in jobs.

## Invariants

- **Marker.** `<prefix>/beetle-installation.json` holds `{"format":"beetle.installation.marker.v1","installationId":…}`
  in canonical JSON plus a newline. It is written once with `If-None-Match: *`. Publication and removal
  require it to be this installation's: absent is `io`, another installation's is `integrity`.
- **Keys.** `<prefix>/published/[exports/]<organisation>/<workspace>/<run or export>/<attempt>/<token>`,
  from validated UUIDs only, the same components as the local published path.
- **Publication** uploads the staged file only after its staging identity and whole-file SHA-256 match
  the record. Every PUT and part carries `x-amz-checksum-sha256`, so the store refuses altered bytes.
  The object counts as published only after HEAD shows the expected length, the `x-amz-meta-beetle-*`
  values (SHA-256, token, installation, staging identity) and the expected stored checksum; then the
  staged file is unlinked and its absence rechecked after the job's closes. An object found before
  upload is accepted only on the same metadata and a single-part checksum match or a full SHA-256 read.
- **Identity.** The published identity is a 64-hex SHA-256 in domain `beetle.output.published.s3.v1`
  (`beetle.export.output.published.s3.v1` for exports) over the record, the store (endpoint, bucket,
  prefix, installation ID), the key and the object's ETag, length and checksum. It fits the existing
  identity slots, so no metadata migration is needed.
- **Reads** recompute the identity from HEAD, then stream ranged GETs under `If-Match` on that ETag;
  a replaced object is 412 and fails. Full-object reads also check SHA-256.
- **Read cache** ([decision 068](../../decisions.md#068-a-disposable-disk-cache-for-chart-reads-from-s3)). The output runtime gives
  the adapter `<data>/backend/chart-cache/` (`S3OutputOptions.cache`). A whole-object read of at most
  32 MiB is served from an entry named by the record's SHA-256, with no store request, only after the
  file hashes to that name; the file is hashed once before any byte reaches the caller (a mismatch or
  I/O error drops the entry and the read goes to the store) and again while streaming (a change then
  drops it and fails the read: `integrity`, or `io` for an I/O error). A miss streams the store read
  into the caller and a fill together; the fill lands only after the store read's own SHA-256 check,
  so rejected bytes are never cached. One fill per digest and two at once; a second miss for a digest
  already filling reads from the store only.
  Entries are evicted least recently used first above 512 MiB. A fill is refused, and every entry
  given back, when it would leave free space at or below the pool reserve plus the 256 MiB metadata
  floor ([decision 053](../../decisions.md#053-the-backend-watches-its-own-data-root-and-keeps-a-metadata-floor)'s reserve tier). Removal of an
  object drops its entry; a fill dropped while it runs never lands. Ranged reads always go to the
  store. The cache holds no state of record: it is re-indexed at start (anything but a 64-hex regular
  file within the bound is removed), may be deleted at any time, is not in backups, upgrade copies or
  moves, and a backend on local files removes it at start.
- **Moved objects** ([decision 049](../../decisions.md#049-moving-published-artefacts-between-local-disk-and-s3)). An object that
  `setup store move artefacts` copied from local disk keeps its local published identity, so the
  identity check alone fails it. When the backend fact records a switched move into this store
  (`S3OutputOptions.moved`), reads, removal plans and removal accept such an object only if its
  length matches, its metadata names the token, SHA-256 and installation with `beetle-move` equal
  to the move's operation ID, its `Last-Modified` is at or before `movedAt`, and either its
  single-part checksum equals the SHA-256 or one full read proves it (pinned per ETag, at most
  4,096 per start). The move's own side is `openS3ArtefactMover` (`mover.ts`): claim the marker,
  a verified read, and `place`, which uploads with `x-amz-meta-beetle-move`, keeps an object that
  is already the same artefact (replacing an earlier move's copy under `If-Match`), and refuses
  any other object with `ArtefactConflictError` (`conflict`).
- **Removal** needs a plan whose namespace identity (`beetle.output.deletion.namespace.s3.v1` over the
  store) and preparation identity match. It refuses an object whose identity differs, sends DELETE
  and proves absence only by HEAD 404. In a versioned bucket noncurrent versions remain.

## Limits and failures

| Bound                                        | Value                                               |
| -------------------------------------------- | --------------------------------------------------- |
| Single PUT / multipart part / parts          | ≤ 8 MiB / 8 MiB / ≤ 10,000                          |
| Ranged GET segment / consumer slice          | ≤ 8 MiB / ≤ 64 KiB                                  |
| Response headers / control body / marker     | 16 KiB / 64 KiB / 1 KiB                             |
| Silence per request                          | 15 s, never beyond the job's no-progress window     |
| Attempts per request; DELETE before HEAD 404 | 3 (backoff 100, 400 ms); 3                          |
| Sockets per store; buffers                   | 4 (2 idle); one part buffer per job, at most 2 jobs |
| Credential files / metadata replies          | 64 KiB each / 16 KiB, 1 s per metadata request      |
| Read cache / entry / fills                   | 512 MiB (LRU by bytes) / ≤ 32 MiB / 2, one a digest |

| Condition                                                                               | Port code                |
| --------------------------------------------------------------------------------------- | ------------------------ |
| Transport error, timeout, 5xx, 429, `SlowDown`, `BadDigest` after retries               | `unavailable`            |
| 401/403, unresolvable credentials, other 4xx, a store without SHA-256 checksums         | `unavailable`            |
| Checksum, length, metadata or identity mismatch; 412; a complete but short ranged reply | `integrity`              |
| Object missing while the marker is present / marker missing or unreadable               | `integrity` / `io`       |
| Store close / caller signal / no-progress window passed                                 | `cancelled` / `deadline` |

`unavailable` is the retryable class: nothing was decided, publication and removal stay pending, and
HTTP reads answer 503 `storage_unavailable` ([external stores](external-stores.md#failure-modes)).
`io` (a missing marker, anything unrecognised) and `integrity` stay fatal to the runtime as today. Credentials come from environment keys, the shared files for `AWS_PROFILE` (static
keys only), ECS/EKS container credentials or IMDSv2; web identity, SSO, assume-role and
`credential_process` profiles are refused. No credential reaches a log, error, receipt or the binding.

## Anchors

| Code                                                 | Reviewed       |
| ---------------------------------------------------- | -------------- |
| `app/src/adapters/outbound/object-store/`            | `e6c202ddfaf4` |
| `app/src/adapters/outbound/files/outputs/staging.ts` | `234e0a2232b8` |
| `app/src/adapters/outbound/files/outputs/remote.ts`  | `439e074d6033` |
