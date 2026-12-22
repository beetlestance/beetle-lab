# Docker adapter private contract
This is the `docker` engine provider (decision 061): provider.ts adapts DockerBackend to the port in
engine-provider/types.ts (create/start/status/stop/kill/reap/reapRetired); neutral result types live there.
Public index.ts; staging, durable start and capacity release belong to supervisor.
prepareRuntime snapshots Offer/EngineManifest (1 MiB/64 KiB), validates image/engine,
minimum/install ceilings and manifest-matching entrypoint. InstallationProfile is
trusted: installation UUID, immutable image, numeric non-root UID:GID, approved
none/beetle-* network, bounded temporary allocation, absolute stagingRoot, ceilings.
Live mailbox opt-in is trusted install metadata, never job/browser config. Its
local-driver tmpfs volume uses NoCopy and exact per-plan labels/options; its 128 KiB
comes from /tmp. No default profile enables it. Cold missing orphans without
creation-settlement proof remain charged; durable recovery precedes enablement.
effectiveImage pins imageDigest/defaultRuntime/public environment (64 unique entries,
4096 chars each/16 KiB total), from approved daemon/image only; inherited PATH matches.
Create pins Env/Runtime/SIGTERM and disables healthcheck; known NONE timings accepted.
StagedRoots are <stagingRoot>/<runtimeName>/{input,output,secrets}; with roots.volume
(decision 037) they mount as NoCopy volume Subpaths, else binds (input/secrets recursively
read-only/rprivate); output writable; planOutputDirectory maps either to the agent path. Kernel>=5.12 and daemon evidence required; no RO downgrade.
Secrets stay restricted; job config is staged, never forwarded as Docker flags.
Inspect normalizes only known API 1.47 defaults/omissions; unknown overrides,
nonempty default-ulimits and disabled OOM killer fail: OomKillDisable false or null (Moby clears it when unsupported) passes; missing, true or nonboolean rejects.
UnixDockerTransport uses explicit local socket/API 1.47, ordinary64 slots, JSON
64 KiB request/1 MiB response/4096 fragments/16 KiB headers and one<=30 s deadline.
Mailbox archive uses <=2 ordinary slots with control headroom, <=5 s, 96 KiB actual
stream/256 fragments. It retains both request/response originals through physical
close after cancel/error. Fixed container-ID path; no retry, extraction or links.
TAR permits one bounded PAX header and exact regular mailbox extent. Frame semantic
validation and active-plan authorization belong to the caller, not raw transport.
ensureCreated never starts. <=64 non-evicted lifetime entries retain exact adopted
runtime ID/history/claims; each404 is issue-ID-bound and rechecked before use.
Retain positive identity before async volume verification; its failure cannot let old404s recreate work.
No same-attempt recreation after observation; dispatchStartOnce is created-only,
one dispatch; stale404 returns unknown, terminal/removal history wins over late IO.
Persist start intent first. One exclusive supervisor/journal owns recovery,
reservations and finalization; recreating the adapter loses in-memory fences.
stop retains first absolute graceDeadline rounded up; HTTP timeout cannot shorten
it. Observation expiry is unknown. stop/kill require stopped proof; remove requires
sealed/applicationAcknowledged, force=false/v=false; archive originals must drain.
Matched stop/kill works despite volume failure; reads/start/cleanup require ownership.
sampleResources: immutable exact inspected-ID GET binding; absent body ID allowed, present mismatch refuses. One-shot raw/null stats; no mutation/revocation. Exit 137 is not OOM.
Control HTTP retains request/response/socket actual close on success/cancel/late reply; destroy/timeout is not drain.
retained.ts and the label-only GET volume listing serve decision 039. Tests:agent/test/backends/docker; no Docker in unit lane.
