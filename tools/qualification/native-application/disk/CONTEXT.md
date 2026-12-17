# Bounded packaged full-storage case

run.ts accepts verified native source bundle/output/local Docker context. It never builds/pulls images,
runs an engine or selects a user installation. Public packaged provisioner/backend serve a fresh synthetic
installation in a 320 MiB tmpfs volume, above decision 053's 256 MiB floor so setup inputs are admitted.
Only the free-space reserve becomes 0; factory policy, attempt caps/pools and production code are unchanged.
Require 1.5 GiB VM available memory; filler memory is bounded 64 KiB, writes <=320 MiB, split across a
160 MiB ballast helper and a fill helper so no 256 MiB cgroup is charged it all.

The filler must observe real ENOSPC and validate native tmpfs type/size. Public HTTP input append must
refuse full storage with unchanged staging prefix/offset; once `/health/ready` says `storage_low`,
`createInput` gets 503 `capacity_unavailable`. After freeing only the owned filler and ballast and readiness
reopening, resume/seal/download must hash-match. Explicit deletion under full storage may complete or
remain pending/refused; the same intent is replayed after space is freed and the owned backend restarted.
Deleted input records remain tombstones; content returns HTTP 409. Verify both staged/published native
files are absent after authoritative deleted state. All byte-client originals drain before teardown; no
mutation is silently retried.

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

The backend-only case has no capacity-producing agent; getInstallationSettings therefore remains
unavailable. Session/namespace/input routes are exercised without that settings prerequisite.

Full-disk metadata reads may return503. Keep that state unknown; do not infer
deletion/refund. Recovery requires freeing space and restarting the owned backend.

Root-only `stall.ts` (suspends the backend-only volume), `agent-stall.ts` and `delay.ts` own a sparse image, loop and dm device,
recorded before effects and removed in `finally`. `delay.ts` puts the home, so the data volume backend and agent share, on a 15 ms
`delay` target under unchanged `compose/smoke.ts` and `compose/upgrade.ts`; an fsync probe proves the delay. `agent-stall.ts` (agent-volume.ts) rbinds the home and mounts only `data/agent/staging` on a `linear` device, then suspends it twice while runs are active. First 15 s, inside the 30 s grace of [decision 052](../../../../docs/decisions/052-runs-survive-a-short-stall.md): the 90 s survivor, alone (decision 036 sizes one charged run to the runner), stays active and finishes passed; a 270 s run starts after it. The survivor and the offered run ask for 8 MiB of output (`SMALL_OUTPUT_BYTES`): manual retention keeps the long run's whole 64 MiB hold and the survivor's copy, and the offered run must still fit the 128 MiB pool (`outputFits`); `agent-stall-queue.ts` reads the offered run's queue and fails on `output_unavailable`. Then past the grace (at least 40 s): agent `/healthz` `storage_stalled`, a direct original 429 `budget_unavailable`/`transport`, a new run left queued, the active run stopped with `artifact_incomplete` (its output scans stay stale past the grace; [outputs collection](../../../../docs/system/contracts/outputs-collection.md)) and ending errored after resume, the queued run passing, no exit. An idle holder container keeps the rbind data volume mounted, because Docker unmounts it, and the device under staging with it, whenever no container holds it. Root-only `low-space.ts` (decision 053) provisions on a 1 GiB ext4 loop device with a 128 MiB reserve, fills into the reserve tier and under the 256 MiB floor, and checks status, capacity, readiness (`/healthz` 200), the `capacity_unavailable` refusals and reopening after the filler is removed, with no restart. The `storage-stall` release profile (`qualify-stall.yml`) runs it after both stall cases and keeps `low-space-public.json`.
