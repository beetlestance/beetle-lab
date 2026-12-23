# Installed agent runtime

Public API: index.ts. runtime.ts owns exactly one process runtime, from verified
installation and fresh journal through actual guards/publisher/scheduler/private
HTTP composition. No test/backend factory is accepted from a job or HTTP caller. The engine provider comes from the installed `engineProvider` setting (default docker) via engineProviderFactory.
Trusted catalogue, transport and providers come from the executable configuration.
One output source reader binds the same Journal to the native range owner and is
passed to the HTTP adapter through its outputs option. No second pool or loop is
created; HTTP routes and backend publication require their own integration evidence.

capabilities.ts keeps one informational observation clipped by policy and reserve/headroom
(not admission authority). capacity-observation.ts adds optional 1.0 daemonCapacity (raw Docker-info
totals) only when both were measured, with informational poolLimit and the sample's hostUsage.

Startup aborts fence continuations after originals settle. Shutdown starts intake,
publication, scheduling, installation and staging drains independently, then guard
and observer closes. Journal closes only after all cleanup succeeds. Failure retains
the process owner/journal; another runtime cannot hide uncertain ownership. serve.ts then exits 1 at once: running
engines wait 30 s for the next agent, Docker's kill comes after 45 s.
Executable still owns listening and transport lifetime; no artifact deletion ACK.

Contract: docs/system/contracts/execution-protocol.md. Checks: npx --no-install vitest run
agent/test/bootstrap --maxWorkers=1; eslint the same paths.

Installed live approval selects k6 only from validated catalogue configuration
and a reporting profile (frames arrive over HTTP, not a mount). It shares producer
policy/epoch rules, retaining compact approval only; all profiles remain off.
Private live HTTP is wired to existing Supervisor ownership, never actor creation.

Startup/shutdown diagnostics expose at most four allow-listed cause codes, never error text, stack, paths or
credentials; failure cannot block cleanup. capability-health.ts: a capability gap logs after 30 s, fails /healthz after 120 s.

Startup order: reserve the single process owner, then check installation root,
daemon binding, installed images (a mismatch fails; one Docker lost does not, `engine-images.ts` then makes its runs wait) and the ready authority gate against the journal
UUID before opening the journal; then start guards, the publisher, then the
scheduler. Ready to admit only after the publisher commits an observation. At most
one failed runtime owner is kept. `CapacityPolicyService` mirrors the journal's live pool for capabilities and polls each second only while a lowering is pending.

container-entry.ts (built as container.js) records early stops (early-stop.ts), then loads main.
`main.js` serves or runs `reconcile [--apply]` (decision 030; stop-signal.ts first): same
owner, startup checks, then only shared RetirementServices; no configure, guard, scheduler or server.
configuration.ts wraps the Docker transport in `PinnedImages`: on a remote agent `localImages` maps the backend's image IDs to this
host's; the bundled agent reports each image's `releaseDigests` in capabilities (docs/system/contracts/remote-agents.md).
`received-inputs.ts`: with `BEETLE_AGENT_LINK_FILE` set the agent uses no artefact store; its input root is filled by the backend (decision 078).
