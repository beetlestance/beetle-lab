# Docker adapter private contract
This is the `docker` engine provider (decision 061): provider.ts adapts DockerBackend to the port in
engine-provider/types.ts (create/start/status/stop/kill/reap/reapRetired); neutral result types live there.
Public index.ts; staging, durable start and capacity release belong to supervisor.
prepareRuntime snapshots Offer/EngineManifest (1 MiB/64 KiB), validates image/engine,
minimum/install ceilings and manifest-matching entrypoint. InstallationProfile is
trusted: installation UUID, immutable image, numeric non-root UID:GID, approved
none/beetle-* network, bounded temporary allocation, absolute stagingRoot, ceilings.
Report opt-in (profile.report, from the image's BEETLE_K6_REPORT_V1 marker) is trusted install
metadata, never job/browser config: the engine reports over HTTP (decision 074), mounts no staging,
gets anonymous-volume /beetle/input, /output and /beetle/secrets, runs PID 1 as root with only
SETUID/SETGID, and receives the callback URL and a single-use launch value in its environment (both
in the spec digest, derived statelessly). The mailbox volume is gone; legacy-volume.ts only names
volumes older releases left for the reaper. Cold missing orphans without creation-settlement proof remain charged.
effectiveImage pins imageDigest/defaultRuntime/public environment (64 unique entries,
4096 chars each/16 KiB total), from approved daemon/image only; inherited PATH matches.
Create pins Env/Runtime/SIGTERM and disables healthcheck; known NONE timings accepted.
StagedRoots are <stagingRoot>/<runtimeName>/{input,output,secrets}; with roots.volume
(decision 037) they mount as NoCopy volume Subpaths, else binds (input/secrets recursively
read-only/rprivate); output writable; planOutputDirectory maps either to the agent path. Kernel>=5.12 and daemon evidence required; no RO downgrade.
Secrets stay restricted; job config is staged, never forwarded as Docker flags.
Inspect normalizes only known API 1.47 defaults/omissions; unknown overrides,
nonempty default-ulimits and disabled OOM killer fail: OomKillDisable false or null (Moby clears it when unsupported) passes; missing, true or nonboolean rejects.
pinned-images.ts is the only place that knows this host's own image IDs: it swaps them with the installation's pins in image
lookups, container creation and container inspection, so specs, digests and recovery always see the pin.
UnixDockerTransport uses explicit local socket/API 1.47, ordinary64 slots, JSON
64 KiB request/1 MiB response/4096 fragments/16 KiB headers and one<=30 s deadline.
Live frames never cross this transport: the agent's engine-report hub holds them and the
provider's readLive option serves them. Container removal uses v=true to drop anonymous volumes.
ensureCreated never starts. <=64 non-evicted lifetime entries retain exact adopted
runtime ID/history/claims; each404 is issue-ID-bound and rechecked before use.
Retain positive identity at once; a failure cannot let old404s recreate work.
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
