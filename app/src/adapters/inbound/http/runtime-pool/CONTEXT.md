# Runtime pool route

`registerRuntimePoolRoutes(server, settings, agent, authorize)` binds `requestRuntimePool`
(`POST /api/v2/installation/runtime-pool`) behind the composition-owned session/CSRF guard.
The application (`app/src/application/runtime-pool/`) refuses a pool below the installation's
shared pool settings (`invalid_value`) before contacting the agent, then forwards one
idempotent request to the agent, which owns the receipt (pending/adopted/refused).
No agent runtime, no observed journal authority or a failed agent call is
`capacity_unavailable`; a reused requestId with a different body is `conflict`.
The audit row gives the pool the agent had adopted when asked, and the pool asked for (`RuntimePoolAgent.adopted`).
While an upgrade fence is set the request is refused earlier with `upgrade_pending`.
Lowering CPU and memory for runs does not need this route: the settings pool limits dispatch.
Contract: docs/system/contracts/resources.md#live-pool-policy.
Check: npx vitest run app/test/runtime-pool --maxWorkers=2
