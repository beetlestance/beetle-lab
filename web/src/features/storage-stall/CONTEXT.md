# Storage stall

While the backend refuses new work for a stalled file operation (decision 042), the shell shows
`StorageStallBanner.tsx`: "Storage is stalled; new runs are paused until it recovers" (warning
tone, `--status-warning` tokens through `Banner`). `watch.tsx` wraps the ApiClient inside the
upgrade watch with `app/reply-watch.ts`: a 503 `storage_stalled` refusal anywhere, or an
installation status carrying `storageStall`, raises it; a status without it, or an admitted run,
export, upload or retention apply, clears it. While raised it reads the installation status every
10 s, so the banner leaves on its own once storage recovers; nothing polls otherwise.
Refusals keep their own message (`app/errors.ts`): nothing was started, and it is a known refusal.
Contract: docs/system/contracts/storage.md#metadata-worker.
Check: vitest run web/src/features/storage-stall.
