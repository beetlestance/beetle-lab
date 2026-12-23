# Settings semantics

Public entrypoint: `index.ts`; application entrypoint: `../../application/settings/index.ts`.
Structurally validated schema-derived API inputs; no Node/framework/runtime effects.
One defaults resolver applies installation, organisation, workspace, suite revision,
run, rejecting installed policy excess. Settings views/patches additionally require
fresh live ceilings; queued runs leave live capability/admission checks to dispatch.
Retention inherits only installation/organisation/workspace; setup defaults manual.
Null patches remove overrides; omission preserves; installation groups replace whole values.
Pool output is aggregate accounting, storage includes its free-space reserve;
output plus reserve must fit storage, and process and output ceilings must fit the shared pool.
CPU and memory ceilings, run defaults and organisation caps may be above a lowered pool: they
stay stored and resolve to the smaller of ceiling and pool (`withinPool`). A change is refused only
for values it sets (`new-values.ts`): above the pool or ceiling, or a pool or organisation cap below
`smallestRun`. A suite or run that names CPU or memory above the limit is refused.
Unknown runtime ceilings fail settings reads/patches, never valid run enqueue.
Organisation/workspace leaves add `inherited {value, source}`: the parent chain's resolution.
Refusals name owned leaves (`fields.ts`): `/values/...` (installation) or `/overrides/...`
with a fixed reason; leaves of other levels and run-level resolution stay unnamed.
`agent-fit.ts`: a run's CPU and memory never exceed the one agent they are capped to; a request none can hold
is `NoAgentFits`.
Accounting does not claim runtime hard enforcement.
Snapshots are copied and deeply frozen. Lowered pool limits emit a drain signal;
admission owns its delivery, existing reservations and active work lifecycle.
Ports require one scoped intent/version/ancestor-read/validate/write transaction.
Commands are serializable; storage workers invoke exported decisions locally.
Retention execution, protected candidates, preview/apply/cursor protocols and recovery
belong to later storage work; PATCH has no deletion or execution port.
Check: `npx --no-install vitest run app/test/domain --maxWorkers=2`.
