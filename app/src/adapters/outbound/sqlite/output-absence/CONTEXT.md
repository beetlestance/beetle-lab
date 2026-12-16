# Source absence metadata

Public entrypoint: `index.ts` owns bounded read/adopt/finalize operations and RPC
captures; `values.ts` owns the pure canonical proof digest, its pre-insert checks
(`admitAbsenceProof`, `admitExportAbsence`) and its native registration.
`stopped-history.ts` raises the `stopped_history` guard flag and checks its row first. `migration012.ts` installs sibling proof/receipt tables.
`operations.ts` is the effect-free RPC type entrypoint for the worker protocol;
it cannot import storage, schema or wire-capture implementations.
All ordinary requests and replies are capped at 4096 bytes, proofs at 2048.

Adoption matches the retained physical original and excludes source/manifest/slot
custody. Finalization replays its immutable receipt before checking current Run
version; otherwise it requires exact header end/admission, released execution,
contiguous full-ACK events and retained actual provisional result bytes.
The insertion trigger alone credits P-(C+R), projects an inconclusive terminal Run
and closes event discovery. A system cause (timeout, output_limit, artifact_incomplete,
clock_integrity) wins, then persisted cancellation; validation stays pending.
Older headers remain pending for an explicit runtime dispatch.observe refresh.
Native guards fence later writes; late full ACK is read-only across both families.
No remote IO, synthesized observation, engine retry, files or deletion occurs.

Focused command: `vitest run app/test/output-absence`.
