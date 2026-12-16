# Bounded packaged full-storage case

run.ts accepts verified native source bundle/output/local Docker context. It never
builds/pulls images, runs an engine or selects a user installation. Public packaged
provisioner/backend serve a fresh synthetic installation in a 64 MiB local tmpfs
volume. Only advanced free-space reserve becomes0 before provisioning; factory
policy, attempt caps/pools and production code remain unchanged. Require1.5 GiB
VM available memory first; filler memory is bounded 64 KiB, actual writes<=64 MiB.

The filler must observe real ENOSPC and validate native tmpfs type/size. Public
HTTP input append must refuse full storage with unchanged staging prefix/offset;
after freeing only the owned filler, resume/seal/download must hash-match. Explicit
deletion under full storage may complete or remain pending/refused, then the same
intent is replayed after space is freed and the owned backend is restarted. Deleted input records remain tombstones; content returns HTTP409. Verify both
staged/published native files are absent after authoritative deleted state.
All byte-client originals drain before teardown; no mutation is silently retried.

Owner and exact volume plan precede effects. Independent cleanup.ts OUTPUT CONTEXT
validates owner/source labels and exact tmpfs options before removing containers,
network and volume. No bind of the host data filesystem, prune or global fill.
Outer 600 s; individual Docker originals 60 s, cleanup120s result deadline. Raw logs,
policy/IDs/errors stay private. This does not prove every publication/deletion
crash point, power-loss behavior or an underlying write ENOSPC when statfs refused
first. Preserve actual failure branch rather than inferring a stronger claim.

An owner-labelled capped keeper mounts tmpfs before its first write and remains
through all helpers/backend reads; otherwise a last unmount loses tmpfs data.
Keeper lifetime660s covers the600s result window; success checks it still runs.

The backend-only case has no capacity-producing agent; getInstallationSettings
therefore remains unavailable. Session/namespace/input routes are exercised
without that unrelated runtime-settings readiness prerequisite.

Full-disk metadata reads may return503. Keep that state unknown; do not infer
deletion/refund. Recovery requires freeing space and restarting the owned backend.

Root-only `stall.ts` (suspends the backend-only volume), `agent-stall.ts` and `delay.ts` own a sparse image, loop and dm device,
recorded before effects and removed in `finally`. `delay.ts` puts the home, so the data volume backend and agent share, on a 15 ms
`delay` target under unchanged `compose/smoke.ts` and `compose/upgrade.ts`; an fsync probe proves the delay. `agent-stall.ts` (agent-volume.ts) rbinds the home and mounts only `data/agent/staging` on a `linear` device, then suspends it twice while runs are active. First 15 s, inside the 30 s grace of [decision 052](../../../../docs/decisions/052-runs-survive-a-short-stall.md): a 270 s run and a 90 s survivor stay active, the survivor finishes passed. Then past the grace (at least 40 s): agent `/healthz` `storage_stalled`, a direct original 429 `budget_unavailable`/`transport`, a new run left queued, the active run stopped with `artifact_incomplete` (its output scans stay stale past the grace; [outputs collection](../../../../docs/system/contracts/outputs-collection.md)) and ending errored after resume, the queued run passing, no exit. An idle holder container keeps the rbind data volume mounted, because Docker unmounts it, and the device under staging with it, whenever no container holds it.
