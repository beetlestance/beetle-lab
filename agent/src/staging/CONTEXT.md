# Staging contract

`index.ts` exposes read-only installation verification and Stager. Verification
checks bounded daemon/container evidence and existing canonical local root, UID/GID,
permissions and access. Its private immutable handle is process-local provenance;
it does not qualify cross-container file visibility or provide a security sandbox.
Trusted composition owns the sole agent process and Journal for the installation.

Stager reads immutable Offer, charged Reservation and sticky supervision through
public Journal entries. It checks exact policy, identity and admission-derived
wall deadline before task creation and before each subsequent filesystem mutation.
Inputs stream sequentially, <=4 MiB chunks with <=8 MiB retained write windows,
with exact size/SHA256.
Secret providers receive frozen scoped authority and declared references only;
values are <=64 KiB each and <=1 MiB aggregate, never hashed into metadata/errors.
Files use exclusive/no-follow opens and checked0600 mode while writing; chmod0400
and verify before fsync/close/publication. Ownership/single-link checks remain.
Fresh0700 task/input/output/secrets directories refuse reuse. Failure
preserves evidence; no release, deletion, dispatch, retry or event append occurs.

Prepare returns result plus quiesced. Cancellation/deadline can resolve failure
while an issued operation remains unknown; its active slot and close boundary
remain pending until it settles and every descriptor closes. Stall health times each native operation (`Boundary.io`) as `staging` against the 30 s window (`storage-stall/`) and paces it with collection reads to two threads (`io-pacing/`; the guard's `ScanBoundary` is not paced, decision 063). At most two active
preparations exist process-wide and there is no waiting queue. A close error keeps
quiescence unknown. Each descriptor retains its original close promise/outcome;
close is attempted once, including abort followed by late close rejection. Cleanup
attempts all owned descriptor closes even when another close/iterator fails.
Caller must await quiesced before considering reservation work
settled. Durable cancel is reread at write boundaries/publication; caller signal
bounds stalled operations. Same-UID malicious concurrent path replacement remains
outside this trusted single-agent profile; checks detect observed replacements.

StagedAttempt is unchanged: ../../../contracts/runner/v1/staged-attempt.schema.json.
Scope check: NODE_OPTIONS=--max-old-space-size=1024 node node_modules/vitest/vitest.mjs
run agent/test/staging --maxWorkers=2. Synthetic inspection/providers, actual temp FS
and compiled SQLite Journal only. Docker/Linux/Desktop visibility and enforcement
qualification, installer provisioning and integrated launch remain outstanding.
Agent identity: inspected Cmd must equal the running args; only none or `reconcile [--apply]`.
A Compose root is one read-write local volume mount with a requested Subpath (decision 037);
verification keeps it as stagingVolume, which plans and recovery use for engine mounts.
