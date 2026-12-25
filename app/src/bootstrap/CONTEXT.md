# Application composition

`openApplication({externalOrigin,metadata,inputsDirectory?,agent?})` opens the real SQLite worker, strict
Fastify schema/error adapter, local session routes and guarded namespace/settings
plugins; `/healthz` adds the metadata `storageLatency: {p99Ms}` without changing 200/503, and answers 503 with `stall: storage_stalled` while a file operation is stalled (`fileStall`); then `/health/ready` is `not_ready` (`storage_stalled`) and `storage-admission.ts` refuses new runs and retries, exports, uploads and retention applies with 503 `storage_stalled` in the upgrade fence's hook. It creates no listener and does not launch agents or engines.
Caller supplies compiled metadata worker URL, stable installation record and an
actual runtime observation or null. Unknown capacity remains unknown/503 for
settings resolution; `updateRuntime` accepts trusted source observations only.
Startup token is returned only for explicit local startup output, never HTTP.
Configured startup creates private durable input roots, the actual byte service,
guarded input routes and one pending-only recovery scheduler. Omitted input roots
disable these routes for existing composition tests; no fake byte service is used.
Root initialization is serialized per process. Unknown directory close retains
its handle and pending startup; subsequent initialization is fenced, without retry.
`close` retires session authority, drains HTTP/agent/file originals before metadata,
and retains its original promise. Closing the returned server also closes storage.
Startup failure retires authority and awaits cleanup; no successful partial handle.
`api.ts` lends its public metrics parser to history indexing; the indexer owns no
second parser and closes only its scheduler. No generic service container is introduced.
`api.ts` also starts the audit cleanup (`application/audit-cleanup`, dec. 101), never for restored history; its failures are logged and retried.
`configuration.ts` reads settings plus required BEETLE_AGENT_CONFIG_FILE and its private token;
it requires a canonical owned mode 0700 data root and validated installed-profile pins; BEETLE_S3_* must match the selector's `stores` (`store-binding.ts`, [external stores](../../../docs/system/contracts/external-stores.md)); a matching binding becomes `artefactStore`: `object-store-health.ts` probes its marker before serving (absent or foreign: exit `binding_changed`), reports the stall `object_store_unreachable` and `storeStatus` while it does not answer (capacity names it, dec. 051), `storage-admission.ts` then refuses new runs and retries, exports and retention applies with 503 `storage_unavailable`, and the output runtime publishes to S3. `data-root-health.ts` samples the data root every 5 s for status and the upgrade view, unknown after 15 s (dec. 053); at or below reserve plus the 256 MiB floor (`storageLow` `reserve`) or the floor (`floor`), `storage-admission.ts` refuses its tier with 503 `capacity_unavailable` and `/health/ready` says `storage_low` (`/healthz` stays 200).
BEETLE_EXTERNAL_ORIGIN required; non-loopback needs BEETLE_ACCESS=network+HTTPS (dec. 032). Network access requires BEETLE_OIDC_* and loopback refuses them (`oidc-configuration.ts`, dec. 058; online only, fixed hints via `failure.ts`); `local-access.ts` loads the owner, `historical.ts` refuses OIDC. Release: valid BEETLE_RELEASE, else app/package.json version inlined at build. BEETLE_K6_RAW_LOG_DAYS (absent 90, 0..365000) sets the raw k6 log read window (dec. 046).
`main.ts` prints the one-time token only after binding, handles INT/TERM, and
uses private umask. Listener defaults 127.0.0.1:4311; explicit 0.0.0.0 is for the private backend network.
`npm run build:api` bundles main/worker separately; start:api runs that output.
`npm run smoke:api` needs an owned loopback port and tests the built entrypoint.
Startup/shutdown diagnostics emit at most four allow-listed cause codes; no error
text, stack, paths or configuration values enter these records.
Check: npx vitest run app/test/bootstrap app/src/bootstrap/api.integration.test.ts --maxWorkers=1.

`runtime-poller.ts` owns one sample/publication at a time and coalesces unknown
periods; `runtime-publication.ts` preserves explicit SQLite refusal versus failure.
`agent-runtime.ts` and `agent-owners.ts` wire one shared gateway (and the authority-bound `runtimePool` agent), capacity and
automatic delivery. Fatal errors fence work; shutdown owns both loop originals
before the gateway and metadata. `cleanupState` gives retention its advisory
driverState from in-memory loop/failure flags: `running` means only loop availability,
not agent reachability, batch progress or funding; it names no refusal cause and no
failure cause survives a restart. `agentStatus` exposes the in-memory status board fed by the
capacity source (application/installation-status); it is informational only. Contract:
[Runtime polling](../../../docs/system/contracts/run-delivery.md#agent-scheduling-and-capacity-polling).
