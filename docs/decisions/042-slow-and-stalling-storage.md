# Decision 042: Slow and stalling storage

Status: accepted on 12 December 2026; amended that day: a file stall refuses new work.
Records the storage approach as a whole, beside
[decision 041](041-startup-progress.md) (startup), and keeps the running watchdog of
[decision 037](037-installation-data-volume.md). Behaviour is in
[storage](../system/contracts/storage.md#metadata-worker).

## Decision

- **Slow is not stalled.** 5 s without progress stays the stall bound, at run time (037)
  and at startup (041). The per-operation watchdog is unchanged, including the burst of up
  to three fsyncs one operation can issue, so it still trips at about 1.7 s per fsync.
- **Latency is diagnostics only.** Each database worker times its operations and reports
  p50, p99 and max; slow operations log `storage_slow`; `/healthz` adds `storageLatency`.
  None of it changes a failure decision. Installation status carries only the backend's
  metadata latency: the backend and the agent share one disk, so it shows a slow one.
- **Journal latency stays in the agent.** It is in the agent's logs and `/healthz`, not in
  installation status or the app. Carrying it would add a field to the runner capabilities
  frame, which the backend validates with `additionalProperties: false`, so an older
  backend would refuse a newer agent during a mixed-version upgrade. If it is ever added,
  it ships over two releases: the backend accepts the field first, then the agent sends it.
- **Setup warns, never refuses.** A storage requirement is published; setup and
  `setup check-storage` time 30 durable commits and warn above a 100 ms p99. Laptop disks
  vary too much for a hard limit.
- **File stalls are reported through health, not by exiting.** File I/O outside the
  databases (output publication and deletion, staging, collection reads, the history
  index) has a no-progress bound; past it `/healthz` returns 503 with
  `stall: storage_stalled`. Nothing is cancelled, released or retried.
- **A file stall refuses new work (amendment).** `/health/ready` is `not_ready` with reason
  `storage_stalled`; a new run, export, upload or retention apply gets the retryable 503
  `storage_stalled` before body parsing, from the upgrade fence's admission hook, so nothing
  is written. Reads, cancellation, uploads already staging, the drain and upgrade controls
  and admitted work continue. Status adds `storageStall`; the app shows a banner. Admission
  reopens by itself when the operation returns.
- **The agent defers new dispatch during its own stall** with its existing "not now" reply
  (429 `budget_unavailable`, retry `transport`) before preflight or a Journal write; the run
  stays queued and is offered again. Accepted originals replay; capabilities are unchanged.
- **Slow storage is tested on purpose:** a unit lane with 50 ms added to every fsync on
  every pull request, and a device-mapper `delay` profile at release.

## Why

The investigation at `acfd88df` ([evidence](../evidence/slow-storage-acfd88df.md)) found
that the running watchdog already tells slow from stalled across operations: 31 queued
writes at 1.5 s per fsync took 51 s and none failed. A process blocked in fsync is in
kernel D-state: neither `worker.terminate()` nor `process.exit(1)` returns until the I/O
does, so an exit cannot end a real stall, and a silent hang or a permanent failure in
file I/O was the worse outcome. Operators had no signal before `worker_failed`.

Amendment: new work on a stalled disk only queues more operations, staging and reservations
behind the stalled one, and looks started when it is not. Refusing it is honest and free to
undo; cancelling or exiting would block on the same I/O. The agent uses the dispatch reply
because every backend version already reads it as "retry later", with no schema change.

## Alternatives

- Raise the 5 s progress timeout: rejected, as in 037. It hides a stall instead of
  removing it.
- Start each operation's 5 s at dispatch, or checkpoint the WAL from an idle tick, to raise
  the trip point to about 5 s per fsync (plan recommendation 5): rejected. It softens the
  watchdog, and only disks that are already unusable gain.
- Refuse setup on a slow disk: rejected; it would refuse working laptops.
- Exit on a file stall, as the databases do: rejected; the exit blocks until I/O returns.
- Keep admitting work during a file stall (the first version): replaced by the amendment.
- Report the agent's stall in capabilities: rejected. A new field breaks mixed versions, as
  for journal latency; zeroing an existing field such as capacity would misreport the pool.

## Consequences

- During a real stall a container can stay "running (unhealthy)" until the device
  resumes; `/healthz` says why where it can answer, and new work is refused meanwhile.
- An agent stall shows in the backend only as runs waiting in the queue, like a busy agent.
- A slow disk is visible in logs, `/healthz` and the app before anything fails.
- The release `delay` profile exercises a slow but progressing disk end to end.

## Review triggers

Revisit if a healthy disk trips the per-operation watchdog, or if the backend and the
agent stop sharing one disk.
