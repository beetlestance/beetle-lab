# Decision 052: A run survives a short stall of the agent's staging disk

Status: accepted on 16 December 2026; reverted for 2.3.0 (#112) and landed again on 17 December
2026 with a fixed qualification case (see Consequences). It amends the live output guard of the
[outputs collection](../system/contracts/outputs-collection.md#live-output-guard) contract and
keeps the dispatch deferral of [decision 042](042-slow-and-stalling-storage.md) as it is.
Behaviour: `agent/src/guard/` (`service.ts`, `bounds.ts`).

## Decision

- **Stale is unmeasured, not stopped.** Once a watch has had a fresh output scan, a scan older
  than the 2 s TTL no longer stops the run. Output-limit enforcement is suspended only because
  nothing can be measured; the run keeps executing.
- **A bounded grace of 30 s.** A watch stays alive until 30 s pass without a fresh scan, counted
  from the last fresh scan's start. Past that, the guard requests `artifact_incomplete`, once, as
  every stale scan did before.
- **Recovery enforces first.** The first fresh scan after the stall checks the attempt budget and
  the free-space reserve before it renews freshness, so a limit exceeded during the stall is
  enforced exactly as before, as `output_limit`: delayed, never dropped.
- **No grace before the first measurement.** A watch that never had a fresh scan is still
  stopped 2 s after registration: a fresh launch waits for a complete scan, and recovered work
  with no measurement gets none.
- **Nothing else changes.** No public API, field or setting: `stallGraceMs` is an internal guard
  option beside `intervalMs`, `ttlMs` and `sampleTimeoutMs`, and the agent uses its default. The
  agent still reports its own stall on `/healthz` and defers new dispatch (decision 042).

## Why

The user decided that a run should survive a short stall. Until now a stalled staging disk
stopped every active run 2 s after its scans went stale, long before the agent could even
report the stall: a file operation counts as stalled only after its no-progress bound.

**30 s** is the bound every other agent file operation on that disk already has: staging
operations (`staging/bounds.ts`), each control-intake read (`CONTROL_READ_MAX_MS`), the
scheduler's operation timeout and the transport request all stop at 30 s. A longer grace would
not keep a run alive: a control read blocked past 30 s fails, and the controller then stops the
run with `artifact_incomplete` anyway. A shorter one would stop runs the rest of the agent still
tolerates.

**Nothing grows while paused.** The guard keeps at most two scans in flight for at most 64
watches and has no queue; a scan blocked on the device holds its slot until the device answers,
so no further scan starts, and the stop request per watch is still one. What the engine writes
during the stall lands on the same stalled disk, and the first fresh scan charges it.

## Alternatives

- **Keep stopping at 2 s** (as in 2.2.1): rejected by the user's decision; a few seconds of
  device latency ended runs that would have finished.
- **Pause enforcement for the whole stall, however long**: rejected. Output limits would hold
  only on paper, and a run on a dead disk would never end.
- **A longer grace (60–120 s)**: rejected. Control intake already fails a run after 30 s blocked,
  so a longer grace would only move which component reports it.
- **Estimate the output during the stall** (from the last rate): rejected. A guess is not a
  measurement; enforcing it could stop a run for bytes it never wrote.
- **A public setting for the grace**: rejected for now; nothing needs to tune it.

## Consequences

- During a stall under 30 s, a run's output is unmeasured for up to 30 s; an engine writing
  fast to a slow but progressing disk can pass its attempt budget, or eat into the free-space
  reserve, by what it writes in that window before the next fresh scan stops it.
- The release `storage-stall` agent case suspends the device twice: 15 s, which a 90 s survivor,
  running alone, outlives and then finishes passed, then past the grace, which still ends a 270 s
  run errored with `artifact_incomplete` while a newly queued run waits and then passes. Decision
  036 sizes every run to the whole organisation cap, so the survivor cannot share the runner with
  the long run.
- The first landing was reverted because that case's queued run stayed `dispatching` after the
  long stall (release 49797382732). The grace was not the cause: with manual retention the long
  run's uncollected hold counts its whole 64 MiB budget and the survivor's kept copy its verified
  bytes plus late history, so the queued run's 64 MiB no longer fit the 128 MiB output pool and the
  agent deferred it with `output_unavailable`. The survivor and the queued run now ask for 8 MiB
  of output (64 + 8 + 8 MiB fits), and the case fails at once if the queued run's queue reports
  `output_unavailable`. `agent/test/disk-retention/stall-case-ledger.test.ts` reproduces the ledger.

## Review triggers

Revisit if a stall shorter than 30 s still ends a run (another component's bound), if the
agent's 30 s file-operation bounds change, or if an output limit is found exceeded by more than
a stall window's writes.
