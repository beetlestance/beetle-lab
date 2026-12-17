# Packaged stopped-run qualification

run.ts BUNDLE NEW_OUTPUT [CONTEXT] (CI) and manual local.ts SIX_IMAGES NEW_OUTPUT [CONTEXT]
share execute.ts. No build, pull or user installation; task-owned Compose fixture only.
Nine real k6 runs (cases.ts), one each, 8 MiB output so all fit the stock 128 MiB pool.
Each waits for two committed checkpoint slots, then SIGKILLs the engine container from
outside. `down` cases first stop agent or backend with `docker stop --signal KILL` (no
restart policy), apply the fault, then `docker start` the same container.

Faults are applied from outside at the source tests' seams (`*stopped*faults*`):
output-program.ts edits the stopped output root in place as the engine UID (unlink both
slots, truncate data below the newest extent, flip an index digit, rewrite both slots for
another attempt with a valid checksum, tear the newest slot); offline.ts installs an
attempt-scoped RAISE(ABORT) trigger on the agent's history tables while the agent is down.
The packaged images expose no hook. Cases needing an in-process window stay source-only here
(cases.ts `sourceOnlyCases`, each naming its test): the agent's `stoppedHistoryPorts`
installation option opens the read's files through test ports, and the backend case withholds
the agent's history reply while it deletes.

expect.ts is the single acceptance predicate, used at run time and again by outcome.ts:
history from exactly the newest (or, torn, the older) slot, or 404 not_found; repeat reads
identical. A failing history write must keep the run unrefunded and uncommitted for longer
than any clean agent restart took to finalise. custody.ts reads both SQLite files offline
after every peer stops: one receipt and closure per attempt, matching agent/backend rows,
agent charge = bytes + 256. deletion.ts deletes the baseline run publicly after its receipt;
history must read 404 and no receipt, closure or history row may remain on either side.
Agent restarts reset decision 039's one-minute reaper, so execute.ts waits for it at seven
stopped originals and at the end: owned inventory stays within cleanup's cap of eight.

measure.ts times five live-history reads with agent cumulative CPU (Docker stats) next to
an equal read-free window. Limits come only from code bounds: history 2 MiB, archive
256 MiB, read 30 s, read CPU 30 s on the one-CPU agent. Short runs do not reach 256 MiB.

public.ts is CI-only: clean matching head, Node 24, successful execution and independent
cleanup (cold/cleanup.ts on owner.json) or the report is failed. Private outcome, stacks and
logs never leave the runner; failure.ts keeps fixed members and numbers only.
Phase copy-release (../copy-release/stopped.ts): a tenth run is finalised, the agent killed at
once, then the run deleted; custody requires one settlement on each side and no release row.
