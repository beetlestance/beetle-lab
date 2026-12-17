# Offline sensor policy

`index.ts` is the operation behind `compose-capacity.js --require-sensors …` and
`--thermal-max-celsius …` (Resources plan R4; flags decoded by `arguments.ts`). One
operation per process; services must be stopped (both startup leases), the selector must be
`ready`, version 3 and unfenced. Each flag sets its part of the policy absolutely and keeps
the other; the policy already in force is `unchanged` and writes nothing, so a replay is safe.
One atomic selector rename (`files.ready` with `<operationId>-sensors`) sets or removes the
`sensors` field; nothing else in the root is read for writing. The field's shape and the
agent's overlay live in `contracts/src/installation-generation/sensor-policy.ts`.
Contract: docs/system/contracts/resources.md#offline-capacity-change.
Focused checks: `tools/install/test/sensor-policy.test.ts`, `upgrade-state.test.ts`.
