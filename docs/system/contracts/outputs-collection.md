# Output collection and transfer

Outputs cross engine staging → agent Journal → backend transfer → browser downloads.
The agent owns guarding, collection, source commit and routes (`agent/src/{collection,output-source,journal,output-transfer}`);
the backend (`app/`) owns transfer, artifact files, publication metadata and downloads. Source values,
closure, adoption, finalisation, deletion and settlement live in [output settlement](outputs-settlement.md).

## Pipeline

Each step needs the genuine output of the step before it. Valid JSON, HTTP 404, a stopped
container, an event ACK, CPU release or a timeout never substitutes for a step.

| Step              | Owner                                                 | Durable record                           | Grants                                 | Does not grant                     |
| ----------------- | ----------------------------------------------------- | ---------------------------------------- | -------------------------------------- | ---------------------------------- |
| Live guard        | `agent/src/guard`, `agent/src/staging/output-scan.ts` | none                                     | stop request on breach                 | hard quota, proof the test stopped |
| Control intake    | `agent/src/collection/control`, Journal               | wrapper checkpoint                       | `stopped_verified` prefix              | release, finalisation              |
| Collection intent | Journal 012 `output_collection_intents`               | intent: pending, sourced or failed       | running the collector                  | file integrity                     |
| Collection        | `agent/src/collection/output`                         | none                                     | content and custody observation        | authentication, release            |
| Source commit     | Journal 012 `output_sources`                          | `PrivateSource`, `SourceReceipt`         | finished physical release              | publication, deletion              |
| Physical release  | Journal admission                                     | reservation released, disk hold retained | CPU/RAM/PID/isolation release          | disk refund, event closure         |
| Delivery closure  | Journal 013                                           | closure with `finalAgentSeq`             | source routes                          | publication                        |
| Transfer          | `app/src/application/output-transfer`                 | artifact slots, native files             | artifact publication                   | terminal Run                       |
| Download          | `app/src/adapters/inbound/http/run-artifacts`         | none                                     | verified bytes of a published artifact | anything else                      |

## Engine upload

A reporting engine's files do not appear in the agent's staged output folder by a shared mount. The engine uploads them after k6 exits
([installation](installation.md#engine-callback)). Each file is written to `output/.part-N` (0600), counted against the attempt's output budget
as the bytes arrive (a breach answers 413 and requests `output_limit`), checked for size and SHA-256, and renamed into place. Uploads run in order,
a replayed index is refused, `engine-result.json` goes last, and `complete` must name exactly the uploaded files. A torn, refused or short upload
is never renamed into place and the run closes without a sealed result. After that the guard, collection and custody read the folder as before.
The offline export engine keeps a staged mount: it has no network to call back on.

## Live output guard

A soft stop, not a hard quota: enumeration is not linearizable and cannot contain a hostile same-UID
writer. Limits are in `agent/src/guard/CONTEXT.md`; the path comes from the verified installation. Scans
refuse symlinks, special files, multiply linked files and duplicate identities; dotfiles and directories
count, each entry charging max(size, blocks × 512). Exceeding the attempt budget stops that watch; non-root free space
at or below the reserve requests `output_limit` for every watch; clock failure or rollback requests `artifact_incomplete`.
A stale scan only suspends a measured watch's enforcement: 30 s without a fresh scan requests `artifact_incomplete`, and
the next fresh scan enforces both limits first ([decision 052](../../decisions.md#052-a-run-survives-a-short-stall-of-the-agents-staging-disk)). An incomplete scan is unknown, never a
partial total. Every scan stats every entry, so growth is measured each interval; only the directory listing may be replayed (`agent/src/staging/output-cache.ts`): a directory whose device, inode, mtime and ctime match the previous scan, whose last change was at least 2 s before that listing began and whose listing is under 2 s old is not reopened or re-read, and any replaced or removed entry repeats the scan from the directory with a fresh call budget. A busy directory, or a filesystem whose directory timestamps do not move, is listed afresh at least every 2 s, the guard's TTL, so a new file is seen within one interval normally and never later than that window; the byte, entry, depth and call limits are unchanged. One stop request per watch, never retried. A fresh launch waits for the first complete scan; recovered work attaches before reconciliation and never restages. A watch close proves no exit. A new launch's watch is refused once 8 are registered, admission's run cap, and the launch then defers `concurrency` unstarted; recovered work reattaches up to 64 ([decision 063](../../decisions.md#063-the-cpu-queue-not-a-fixed-count-limits-an-agents-runs)). Staging and collection file operations share two of libuv's four threads (`agent/src/io-pacing/`); scans and closes are unpaced, so a scan waits behind at most two of them, and a permit returns when its operation settles or its owner stops (decision 063, amended).

## Control intake and collection

`control.ndjson` frames are UTF-8 `ControlEvent` lines of at most 64 KiB, 65536 records and 64 MiB
per file (`agent/src/control-protocol/types.ts`); agent enrichment adds 512 bytes and public batches
stay at 100 records / 256 KiB. A live torn tail waits; a stopped torn tail fails. The checkpoint
(device/inode strings, offset, wrapper sequence, prefix SHA-256, batch digest) commits with its batch,
projections and quota charges in one transaction. Stopped collection rehashes the full prefix.
Collection (`collectOutputs`) starts only after stopped runtime, settled launch, `stopped_verified`
intake and a committed collection intent.

- `engine-result.json` is at most 1 MiB raw and must match its content seal, scope, installed engine
  and the journaled result. The seal is not a raw-file digest.
- Each declared artifact is streamed in 64 KiB windows and must match its declared length and
  SHA-256. IDs and paths are unique after case folding; reserved names and aliases reject. Root and
  ancestors, owner, 0700 directories, 0600 single-link files and stable identities are checked
  before and after reads, and by name again after every descriptor close.
- `verifiedBytes` = raw result + `controlBytes` + declared artifact bytes ≤ admitted output budget;
  undeclared files are the guard's concern. One call gets ≤ 5 min (`OUTPUT_COLLECTION_MAX_MS`),
  no retry.
- Success adds immutable `custody` (≤ 32 KiB): `resultFileBytes` (1–1048576), `controlBytes`
  (0–67108864) and root identity (directory ≤ 4096 bytes, uid; device, inode, `modifiedNs`,
  `changedNs` as decimal strings), only after every read and close succeeds and the final
  cancellation and deadline fences pass. It is an observation, not authentication.
- `k6-diagnostics.json` is an ordinary declared artifact: ≤ 256 enum records in 32768 bytes, no native text. `k6-native-log.txt` is too: raw stderr ≤ 65536 bytes, age-gated at read ([decision 046](../../decisions.md#046-raw-k6-stderr-is-kept-as-a-bounded-artefact-and-served-for-90-days)).

## Native output custody

| Owner                                                                                           | Limit                                                                                                                           |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Output-native registry (`agent/src/collection/native-custody`)                                  | 4 lifetimes: collection ≤ 2, range ≤ 2, cleanup ≤ 2 borrowed from free credits                                                  |
| Advisory prefix history ([native owner](../../../agent/src/collection/live-history/CONTEXT.md)) | shares range credits; the stopped hold names extents only and grants no source, publication or release authority                |
| Agent source routes                                                                             | 2 source originals including the stopped hold and its range reads, each with one of 32 request slots reserved before body parse |
| Backend runner client                                                                           | source calls use at most 2 of the 8 ordinary gateway credits                                                                    |
| Backend byte store (`app/src/adapters/outbound/files/outputs`)                                  | 2 jobs, one original per upload token; published reads of it share it                                                           |
| Transfer owner / output runtime / downloads                                                     | 2 run transfers / 2 active bindings / 1 HTTP download, no queues                                                                |

- Capacity is reserved before input capture; refusal issues no filesystem call. Readers overlap;
  cleanup excludes any owner bound to an equal, ancestor or descendant directory and any unbound one.
- Cancellation and deadlines are stop hints: each issued open, read, write, sync and close stays owned until it settles, reported as `storage_stalled` past its deadline ([storage](storage.md)).
  A failed close holds owner, scope, slot and credit until exit, with no positive result.

## Collection intent and source commit

The controller persists an intent, collects, commits the source, then releases with the receipt
(codecs `agent/src/output-source`, storage `agent/src/journal/output-source*.ts`). The six operations
are controller-only, share two large-original credits and do no file or network work in a transaction.

| Operation                                        | Wire contents, UTF-8 cap                                                                                                                                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `outputCollectionBegin`                          | canonical `CollectionIntent`, 32768 bytes                                                                                                                                                                                                        |
| `outputCollectionRead`, `outputSourceRead`       | owned Scope; reply value or null                                                                                                                                                                                                                 |
| `outputSourceCommit`                             | `PrivateSource` prepared by the parent, 131072 bytes; the worker re-verifies it                                                                                                                                                                  |
| `outputSourceRelease` / `outputCollectionFailed` | `SourceReceipt`, 1024 bytes / `FailedOutputCollection`, 8192 bytes                                                                                                                                                                               |
| Errors                                           | null: tracked original without a record, never absent files; `not_found` unknown attempt, `stale_generation` wrong generation, `invalid_input` malformed, `conflict` replay or state disagreement, `quota_exceeded`, `unavailable` corrupt state |

Charges: intent canonical bytes + 256 (≤ 33024, `collection_bytes`) and source canonical bytes + 256
(≤ 131328, `source_bytes`); each is zero exactly when its row is absent, counts in every quota preflight
and SQL sum, and is never refunded by ACK or pruning. Rows, digests and charges reject UPDATE, REPLACE
and DELETE, even with recursive triggers off.

- The intent binds a stable `collectionId`, `SourceBinding`, checked root identity, exact wrapper
  checkpoint, definitive launch settlement and stopped runtime, with `begunAt` ≥ runtime > launch.
- Commit needs the pending intent, `collectionId` = `release.collection.evidenceId`, identical root,
  checkpoint, launch and runtime, offset = `controlBytes`, wrapper sequence = high-water and the journaled
  result. Source row and pending → sourced commit together; a first source needs a charged reservation.
- Finished release needs the exact receipt, reuses the stored release observation and moves the disk hold
  active → retained at once; ordinary release rejects finished collection, and failed release with an intent.
- Only the uninterrupted controller may mark an intent failed: after all originals quiesce, before any
  success or commit attempt, in the same worker epoch (random per open, not Journal authority). A
  recreated controller is always in recovered mode. A commit or quota failure is never relabelled failed.
- Lost replies replay the captured request and return the same record without a second charge. Restart
  reads source, then intent, before any recovery, restaging or launch; no TTL, 404 or deadline releases.

| Source            | Intent  | Meaning and permitted action                                                                                                                                                                                                                                                                                                            |
| ----------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| present           | sourced | Committed: reuse its receipt and release; never recollect                                                                                                                                                                                                                                                                               |
| absent            | pending | Unresolved. After old owners quiesce, one artifact-only recovery collection under a fresh ≤ 5 min budget reuses the intent, never restaging or relaunching; a missing pinned root or profile, or an unknown runtime stop, makes it unavailable and never substitutes current values; failure stays pending, charged and visibly errored |
| absent            | failed  | Committed failed release; replay only                                                                                                                                                                                                                                                                                                   |
| absent            | absent  | Never began (new-protocol rows only); failed release needs stopped and quiescence proofs                                                                                                                                                                                                                                                |
| any contradiction | any     | Unavailable and charged                                                                                                                                                                                                                                                                                                                 |

## Source transfer

`GET /runner/v1/attempts/:id/source` (reply ≤ 75776 bytes), `POST …/source/chunk` (body ≤ 1024, reply
≤ 90112), `POST …/source/bundle` (body ≤ 16384, reply ≤ 4259840) and `GET …/source/absence` (reply ≤ 2048)
use bearer authentication, scoped headers, exact attempt and physical authority and `Connection: close`;
[values](outputs-settlement.md#public-source-values).

| Condition                                                                   | Status, reason, retry                                                                                                                                                                |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Known original whose source or closure is not yet durable                   | 409 `source_pending`, transport                                                                                                                                                      |
| Durable source-free closure                                                 | 409 `source_absent`, never. Only this reply to the initial source GET hands off to source-free closure, once both transfer originals settle; a later chunk error never means absence |
| Declared file gone from the readable source root, or of another size        | 409 `source_damaged`, never. The backend counts it as a [damaged copy](#damaged-copies)                                                                                              |
| Mutated or unusable native file; other unavailable source                   | 409 `source_unavailable`, never                                                                                                                                                      |
| Wrong source, manifest or artifact selector / malformed or beyond-end range | 409 `conflicting_digest` / 400 `invalid_protocol`                                                                                                                                    |
| Unknown original / physical mismatch                                        | 404 `attempt_not_found` / 409 `authority_mismatch`                                                                                                                                   |
| Intake saturated                                                            | 429 `budget_unavailable`, transport                                                                                                                                                  |

- A chunk names one declared artifact, an offset and a length of 1–65536; offset = total bytes returns
  empty base64 with `eof` after a real checked open and close. Paths are never accepted.
- A bundle names 1–64 distinct declared artifacts, each with an offset and a length inside it, at most
  4 MiB in all. The reply is one gzip stream (`application/octet-stream`): for each entry, in request
  order, the line `artifactId offset length` and then exactly that many bytes. Every range is read under
  the same checks as a chunk. The reply is held, compressed, until all ranges are read.
- The backend asks for the missing bytes of all artifacts together, at most 4 MiB at a time, and treats
  the reply as untrusted. It compares each header byte for byte with what it asked for, so nothing in the
  reply chooses an artifact, a length or a path; anything else, a byte after the last entry or a corrupt
  stream is an integrity failure. It decompresses only as it stores and never holds more than one
  1 MiB block of a file. A stream that ends early keeps what it staged and the next bundle starts there.
- A bundle that fails or times out without bringing anything leaves the rest of that pass to chunks, so
  an agent too slow to build one in time still delivers.
- An agent without the route answers 404 `invalid_protocol`; the backend then takes chunks. A backend
  without bundles never calls it, so either side may be older.
- The range reader pins the stored root tuple before any payload read and through the final checks.
  Same-size mutation between reads can change bytes, so chunks are provisional until the backend
  verifies the whole-file SHA-256. A disconnect or deadline never releases an issued read or credit.

## Backend artifact files

The output runtime (`app/src/bootstrap/output-runtime`) opens before capacity is advertised and owns
`dataRoot/outputs/{staging,published}` and the lease `namespace.sqlite`, created only fresh: a missing,
replaced or misconfigured lease fences output work and is never recreated, no other handle may open it,
and an interrupted first initialisation fails startup unless it proves no output was held.

- One file job looks each path up once per check of its pinned directories: repeats inside one check
  compare the same names a moment apart. It checks again before and after every descriptor it opens,
  every read, write and flush. `append` neither creates nor flushes directories: they were made and
  flushed before the staging identity was recorded.
- Paths derive only from organisation/workspace/run/attempt/upload-token UUIDs, never engine paths.
  Expected length and SHA-256 come from the adopted manifest.
- `prepare` reconciles the token or creates an empty staging file for fresh state only; it never
  truncates an unexplained tail, replaces a missing known file, turns absence into an empty artifact or
  allocates a file for a lost reply. `append` takes 1–1048576 bytes at exactly the durable offset,
  compares any overlap and writes the suffix. Per-operation deadline ≤ 300000 ms since the last native return.
- Publication is a no-overwrite hard link, verified two-alias custody, then staging unlink: one inode
  charged once. Receipts need full length, SHA-256, flushes and post-close checks; a changed file is never
  rehashed into one. Reads accept a moved inode once size, owner, 0600, one link and SHA-256 hold ([029](../../decisions.md#029-durable-staging-identity-per-start-physical-checks)).

| Writer transition   | Precondition                               | Effect                                      |
| ------------------- | ------------------------------------------ | ------------------------------------------- |
| `claimArtifact`     | transferring, writer null                  | set UUID writer                             |
| `recordProgress`    | same writer, native receipt                | store identity, monotonic offset ≤ expected |
| `beginPublication`  | same writer, full offset, staging identity | transferring → publishing                   |
| `recordPublication` | publishing, published native receipt       | published identity, writer null             |
| `recordDamage`      | same writer, transferring or publishing    | copies + 1, offset 0, no identity or writer |

### Damaged copies

A copy that is complete but wrong (size or SHA-256), or a staged or served file whose size contradicts
the sealed manifest, is `damaged`, apart from the `integrity` errors of the protocol and of custody
([decision 086](../../decisions.md#086-a-copy-that-never-matches-ends-the-run-as-incomplete)). `recordDamage`
counts it in the slot (`f`) and returns the slot to offset 0 with no identity; the next pass discards the
staged file before preparing an empty one, so a restart between the two repeats only the discard. The third
count (`OUTPUT_COPY_LIMIT`) makes the phase `damaged`, which is final: no file is kept, nothing reads or
publishes it, and finalisation proceeds. The backend logs `output_file_damaged` for each copy.

The agent answers `source_damaged` only when the stored root is there (same path, owner, device and inode) and
the file is not in it, or the file's size is not the declared one; each such answer is counted. A bundle that
asks for one is refused whole, and that pass takes chunks. Every other refusal (`source_unavailable`, a root
that is missing or another directory, a failed read, an unreachable agent or store) is not counted and is
retried as before. With a declared file gone, the root's modification and change times are not compared, so
the remaining files are still served. An agent from before metadata schema 71 sends no `source_damaged`.

A bundled transfer records progress once per appended block: a whole file up to 1 MiB, else each MiB.
Two publications of one transfer run at once, as many as the file store admits; while any artifact
still needs chunks they run one at a time.

Each write needs the exact slot version and advances it by one; equal replay returns current state.
Migration 010 guards reject phase regression, offset reduction, writer replacement and DELETE/REPLACE;
elapsed time never steals a writer. The transfer owner fences an artifact's producer before publication,
records it only after native result and settlement, and reports published once every declared artifact
is published with no writer. The runtime then
[finalises](outputs-settlement.md#source-backed-finalisation); pending or a version conflict leaves the
attempt discoverable for a later pass without new test effects, and a binding that no longer matches the
active Run fails. Transport and `source_unavailable` failures stay visible and retry once originals
settle; `source_pending` is ordinary pending. Invalid input, integrity, cleanup or unexpected storage
failures and malformed positive replies fence the runtime and notify once. Discovery passes busy
candidates, so later work is never starved.

## Artifact downloads

`listRunArtifacts` (`/runs/:run/attempts/:attempt/artifacts`, limit 1–100, cursor ≤ 512 bytes, reply
≤ 73728 bytes) reports `ready` only with a matching finalisation and fully published slots, `absent`
with no items after source-free finalisation, otherwise `pending`. The requested attempt is used even
when another is active. GET has no write, ACK or accounting effect.

The content route (`…/artifacts/:artifact/content`) needs the administrator session guard, five UUID parameters,
no query or body and at most one byte range (416 if unsatisfiable); a wrong scope or ID is 404 and
pending publication a conflict. `contracts/src/artifact-download.ts` fixes attachment name and media type
by kind; other headers follow [input content](inputs.md#transport-rules) (`nosniff`, `no-store`, SHA-256
`ETag`, `If-Range`), with no implicit HEAD. One native range job, 30 s deadline; EOF follows the native
result, settlement and post-close checks, and full reads also match the SHA-256. Midstream errors
destroy the response. Busy defers publication, never fails it.

## Storage accounting

Backend allocation (`app/src/adapters/outbound/sqlite/output-reservations.ts`) charges each claimed
original `Offer.budget.outputBytes` + 65536 metadata (+ 65536 [cleanup control](retirement.md#capacity))
to `installation_storage_usage`, requiring usage + charge + max(installation, source free-space reserve)
≤ min(installation storage, source ceiling). Physical release and lower settings keep it.

Agent disk holds (`agent/src/journal/disk-retention`, Journal 011): one immutable hold per admitted
original records output and staging bytes plus 512 metadata bytes. Release and abort move both into
retained totals once; only [settlement](outputs-settlement.md#settlement) removes a hold. `DiskRetention`
reports held count (≤ 4096) and output, staging, replay and cleanup bytes. Admission fits active +
candidate + retained disk (a delivered source as min(P, verified); none once a [copy release](copy-release.md) commits its cleanup receipt); only active
work counts for CPU, RAM, PIDs and isolation. Full holds defer `retention_capacity`, disk `budget_unavailable`.

The staging namespace (`agent/src/staging-namespace`, Journal 016) binds durable root facts and exact nonce-marker bytes; device/inode
numbers are per-start checks only ([decision 029](../../decisions.md#029-durable-staging-identity-per-start-physical-checks)). Task directories commit before provider writes.

## Related

- [Output settlement](outputs-settlement.md) and [retirement](retirement.md)
- Decisions [006](../../decisions.md#006-agent-staging-paths-and-pre-write-accounting), [009](../../decisions.md#009-engine-result-content-seal), [027 collection recovery](../../decisions.md#027-conservative-output-collection-recovery), [028 native diagnostics](../../decisions.md#028-enum-only-native-diagnostic-history), [029 staging identity](../../decisions.md#029-durable-staging-identity-per-start-physical-checks)

## Anchors

| Code                                                 | Reviewed       |
| ---------------------------------------------------- | -------------- |
| `agent/src/collection/`                              | `95e3318042da` |
| `agent/src/journal/output-source-protocol.ts`        | `3633d477b92c` |
| `agent/src/transport/sources.ts`                     | `0ca4d454eaf0` |
| `app/src/ports/output-bytes.ts`                      | `f8a8d871b74b` |
| `app/src/adapters/outbound/sqlite/output-artifacts/` | `74c570e8aa31` |
| `agent/src/guard/`                                   | `b64bd0d53382` |
