# Move data into the volume

Decision 037. `moveInstallationData` copies a stopped pre-volume Compose home
(`data`, `bootstrap.sqlite`, `upgrade`, `origin`) from a read-only host view into the
empty data volume root, keeping bytes and modes and taking this process's ownership.
Only directories and regular files are accepted; links refuse with `unsafe_root`.

Before reading any byte it refuses while a project service other than setup, or any
engine container, is live (`move_blocked services,engine_containers`). After copying
it re-reads the copy, compares the manifest digest, then inspects the copy with the
upgrade quiescence readers under both startup leases. Unfinished work removes the
copy, records `blocked` and refuses with `move_blocked <items>`.

`move/record.json` (version 1, operation ID, state, totals, manifest digest) makes the
operation resumable with the same ID and idempotent once `moved`; another ID is
`conflict`. `assertMoveSettled` and `assertNoHostData` are compose setup's guards.
`projectMoveFact` writes the settled move into `data/backend/move.json` for the backend's
removal of copied outputs (decision 038); unchanged bytes are not rewritten.
The host folder is never written or deleted.
Contract: docs/system/contracts/installation.md. Check: tools/install/test/move-data.test.ts.
