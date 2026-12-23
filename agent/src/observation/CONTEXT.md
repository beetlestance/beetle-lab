# Resource observation boundary

Entrypoint index.ts. Read contracts/resources.md and admission CONTEXT first.
One original sample; opaque verified root/statfs + pinned read-only Docker baseline.
CPU/RAM are daemon/VM totals. PID/output/staging are configured aggregate policies;
physical aggregate PID capacity remains unknown. No guard invention.
sensors/: idle (`procfs-cpu`, three samples below 25% of daemon CPU) and thermal
(`sysfs-thermal`, hottest of at most 16 zones), only beside a matching procfs read;
missing, mismatched or partial reads publish null, never idle or cool.
`platform` carries Docker info's architecture, operating system and server version, never its host name.
host-usage.ts: optional procfs counters (bootstrap passes /proc) become hostUsage only
when CPU count and MemTotal equal Docker info; CPU use needs two matching reads.
Operational failure returns unknown; caller must publish it instead of old readiness.
Close aborts and waits for original sample promises, not shared transport sockets.
The publisher in publisher.ts composes actual observer/output/timeout ports and
owns full journal observation writes; no scheduling or runtime mutation authority.
One original sample, one original write and one pending frame. Unknown revocation
is independent of held sampling/writes. Preserve resource timestamps; only a newer
actual sample can restore readiness. Original monotonic and wall start bound freshness.
Clock/guard failures revoke; write failures retain ownership and reject close, and report once
to `onFailure` (bootstrap passes its storage-failure exit, so the container restarts).
Close fences callbacks, drains originals and publishes final unknown revocation.
External bootstrap still owns observer/guard/transport/journal shutdown.
snapshot() exposes one frozen acknowledged frame, original sample wall start and
expiry; reads cannot refresh its lease or expose pending resource results.
Publisher contract: docs/system/contracts/results.md.
Checks: npx --no-install vitest run agent/test/observation agent/test/integration/observation-publisher.test.ts --maxWorkers=2.
