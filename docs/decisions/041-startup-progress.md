# Decision 041: Startup and migrations fail on 5 s without progress

Status: accepted on 12 December 2026. Amends [decision 037](037-installation-data-volume.md)
and the startup row of [storage](../system/contracts/storage.md#metadata-worker).

## Decision

The agent Journal and the backend metadata database fail startup after 5 s **without
progress**, not after 5 s in total. Decision 037's stall rule stays: 5 s with no progress
is a stall. Decision 037 covered only the running watchdog; startup and migrations now
count no-progress time in the same way.

- **Progress.** Each database worker posts a `progress` message once the file is open,
  once it holds the lock, once WAL is set up, and after each committed migration step. The
  parent renews its 5 s startup timer on every one and clears it on `ready`. A `progress`
  message after `ready` is a protocol failure. A worker that sends nothing still fails at
  5 s with `startup_timeout`.
- **One transaction per Journal step.** Journal migrations commit one step at a time, in
  order, as metadata migrations already did. Each step must land exactly on its own
  `user_version` and pass `foreign_key_check`, or it rolls back alone. Every intermediate
  version is a valid reopen point, and the version only moves forward.
- **A fresh Journal starts at version 9 in one step.** Versions 1 to 9 and the durable
  authority commit together, so an interrupted creation is never mistaken for a Journal
  created before version 9, which has no authority and requires recovery.
- **A new file is created in WAL mode.** An empty database file switches to WAL before
  its first write. Its first statement then costs about four fsyncs instead of six, plus
  three for a later switch, and no single statement of a fresh start passes 5 s at 1 s
  per fsync.
- **The failure names storage.** A startup timeout rejects with a `startup_timeout`
  cause. The agent and backend then report "Storage made no progress for 5 seconds … the
  data volume is slow or stalled" instead of pointing at configuration.
- **Unchanged:** the running per-operation watchdog and its 5 s bound, including the
  burst of up to three fsyncs in one operation.

## Why

The slow-storage investigation (December 2026) found that a fixed 5 s total was a
throughput requirement nobody chose. A fresh metadata database takes 58 fsyncs, so
startup failed at about 86 ms per fsync, which cheap and network disks reach. A Docker
Desktop volume limited to 20 write IOPS could not start a fresh installation, although
ordinary writes took 93 ms. Metadata upgrades converged only after repeated restarts.
A Journal upgrade ran as one transaction, so a migration that needs more than 5 s on a
given disk could never commit, and the agent would restart forever.

## Alternatives

- Raise the startup timeout: rejected for the reason 037 gives. It hides a stall, and
  any fixed total still fails a large enough migration on a slow enough disk.
- Renew only between Journal statements, keeping one transaction: rejected. A crash
  still loses all the work done, and one long statement still has no bound.
- Start each operation's 5 s at dispatch, or checkpoint from an idle tick: rejected
  (recommendation 5 of the plan). The running watchdog stays as 037 set it.

## Consequences

- A failed or killed upgrade can leave the Journal at an intermediate version. Reopening
  continues from there; a Journal never moves back to an earlier version.
- A disk that makes progress can take as long as it needs to start. A disk that stops
  for 5 s still fails startup and restarts, and cannot exit until its I/O returns.
- Tests and tools that read raw worker messages skip `progress` before `ready`.

## Review triggers

Revisit if a single migration step can take longer than 5 s on a healthy disk; such a
step needs progress of its own, or must be split.
