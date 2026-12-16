# Storage stall

While the backend refuses new work for a stalled file operation (decision 042), the shell shows
`StorageStallBanner.tsx`: "Storage is stalled; new runs are paused until it recovers" (warning
tone, `--status-warning` tokens through `Banner`). `watch.tsx` wraps the ApiClient inside the
upgrade watch with `app/reply-watch.ts`: a 503 `storage_stalled` refusal anywhere, or an
installation status carrying `storageStall`, raises it; a status without it, or an admitted run,
export, upload or retention apply, clears it. While raised it reads the installation status every
10 s, so the banner leaves on its own once storage recovers; nothing polls otherwise.
Refusals keep their own message (`app/errors.ts`): nothing was started, and it is a known refusal.
An external artefact store (decision 044): an installation status whose `storeStatus.artefacts`
is `unreachable` shows "The artefact store is unreachable; new runs are paused until it answers"
in the same slot. A 503 `storage_unavailable` refusal of a run, export or retention apply only
makes it a suspicion (that code has other causes): the status is read at once and every 10 s,
and the banner shows only if the status confirms it; a reachable status or admitted work clears it.
Low space on the data root (decision 053): a status carrying `storageLow` shows "Disk space is low;
new runs are paused until space is freed"; a 503 `capacity_unavailable` refusal of new work or of
suite, revision or folder creation is only a suspicion, checked against the status at once and every
10 s; admitted runs, exports or uploads clear it.
Contract: docs/system/contracts/storage.md#metadata-worker.
Check: vitest run web/src/features/storage-stall.
