# S3 object store

Public entrypoint: `index.ts`. `openS3OutputBytes({ staging, store })` returns an `OutputByteStore`
and `OutputDeletionStore`; `readS3InstallationMarker` and `writeS3InstallationMarker` serve the
startup probe and fresh setup. `bootstrap/output-runtime/roots.ts` selects it from the binding (decision 044).
`store` is the binding's plain `S3StoreConfig`: bucket, endpoint (`https` unless written `http://`),
region (default `us-east-1`), prefix, path style and installation ID. No secret is ever in it.

Staging is the local half (`files/outputs/staging.ts`, `remote.ts`): the same lease, roots, two-job
and per-token credits, `prepare` of a transferring record and `append`. Remote work runs inside an
admitted native job, so close, cancellation and the no-progress deadline apply to it too.
Publish requires this installation's marker, uploads the staged file (one PUT up to 8 MiB, else
multipart in 8 MiB parts, at most 10,000) with `x-amz-checksum-sha256` and `If-None-Match: *`,
then HEADs the object: length, `x-amz-meta-beetle-*` and the stored checksum (composite `-N` for
multipart) must match, and only then is the staged file unlinked. A replay that finds the object
first accepts it on its metadata and a single-part checksum, or a full SHA-256 read.
Published identity: domain `beetle.output.published.s3.v1` over metadata, store, key, ETag, length
and checksum. Reads HEAD and recompute it, then stream ranged GETs (8 MiB each) under `If-Match`;
a truncated GET resumes from the next byte; whole reads also check SHA-256. Removal checks the
marker and identity, DELETEs (up to 3 times) and requires HEAD 404 as proof of absence.
Decision 049: `moved.ts` (`ObjectProof`) also accepts an object a store move copied from disk, whose
record keeps its local identity: move metadata, `Last-Modified` no later than the switch, length, and
a single-part checksum or one full SHA-256 read pinned per start. `mover.ts` is setup's copy side.
Marker: `<prefix>/beetle-installation.json`, canonical `{"format","installationId"}` plus newline.

Errors map to the port's codes: transport, timeout, 5xx, throttling, access refusal, credentials
and unsupported stores are `unavailable` (work stays pending; 503 `storage_unavailable`); checksum,
size, metadata or identity mismatch, 412 and a missing object under a present marker are `integrity`;
a missing object without the marker, or a missing marker, is `io`. Aborts report `cancelled` or `deadline`.
Bounds: headers 16 KiB; control and error bodies 64 KiB; marker 1 KiB; one part buffer per job;
consumer slices 64 KiB; 15 s silence per request, capped by the job window; 3 attempts with 100 and
400 ms backoff; 4 sockets per store. No redirects, proxies, decompression or SDK.
Credentials (`credentials.ts`): environment keys; shared credentials/config files for `AWS_PROFILE`
(static keys, 64 KiB each, re-read after 5 min); ECS/EKS container credentials; IMDSv2. Web
identity, SSO, assume-role and `credential_process` profiles are refused, never skipped.
Versioned buckets keep noncurrent versions after DELETE; failed multipart uploads are aborted best
effort, so operators should add an `AbortIncompleteMultipartUpload` lifecycle rule.
Contract: `docs/system/contracts/object-store.md`. Fault seam: `S3Seam` (I/O, environment, part size).
Focused checks: `npx vitest run app/test/object-store`; a real server (versitygw in CI):
`s3-server.integration.test.ts`.
