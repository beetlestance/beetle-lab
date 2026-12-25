# Capabilities

What the rewrite provides today. Open gaps live in the [backlog](../plans/backlog.md);
measurements live in evidence.

- Docker Compose starts separate frontend, backend, agent and k6 engine containers.
- Engine containers come from a provider ([decision 061](../decisions.md#061-engine-containers-come-from-a-provider)):
  `docker` (default), `kubernetes`, which runs each engine as a Job in one namespace (qualified on kind, in
  `tools/qualification/kubernetes/`), or `ecs`, which runs each engine as an ECS task on Fargate (default), Fargate Spot
  or EC2 capacity, with inputs read from the S3 artefact store ([installation](contracts/installation.md#engine-provider)).
  **`ecs` is experimental**: checked only against moto and a local Docker double, never on real AWS; its real-AWS command
  list (`tools/qualification/ecs/`) is guidance for operators, not something the project runs.
  `task-runner` runs each engine through any HTTP service that speaks the small [task runner contract](contracts/task-runner.md)
  (qualified against a local runner, `tools/qualification/task-runner/`).
  A run whose engine is lost, or whose status stays unknown past the token's life plus a grace, ends `runtime_lost`.
- Administrator browser sessions (OpenID Connect sign-in for network access, decision 058), organisations/workspaces, suites and inputs with immutable bytes (renamable once published);
  suite descriptions, stamped revisions, captured run-requester labels and editable run notes; folder-first suite
  listing by latest run, with inline current names, recorded timing, group counts,
  filters and suite-name search; ordinal revision history with exact predecessors.
- Revision authoring saves suite details and config atomically; Run setup edits
  secret binding references and file/inline/range datasets. Verified input column
  discovery supplies the request value palette.
- Environments ([decision 087](../decisions.md#087-environments), [contract](contracts/environments.md)): `local`,
  `stage` and `prod` defined for an organisation, one suite with `${NAME}` variables run in each, values by level, and
  production guarded. YAML, comparison across environments and a token permission for protected runs are not built.
- Run/cancel, retry of an ended run as a new Run with its recorded inputs ([decision 050](../decisions.md#050-a-retry-is-a-new-run-with-the-same-inputs)), persisted results, metric history, comparison, reports and exports. Each run keeps up to 64 KiB of raw k6 stderr, served for 90 days (configurable) or while pinned (decision 046).
- A stopped (cancelled or errored) run keeps the observations it verified before the stop: recovered
  live windows are settled within the remaining output budget and shown on its result
  ([active history](contracts/active-history.md)); sampled windows never stand in for whole-run figures.
- Profiles of the service ([decision 084](../decisions.md#084-a-run-records-profiles-through-routes-on-the-service)):
  a run may record CPU and held memory from a Node.js or Go service that offers start and stop routes, chosen per run
  and off by default. The result shows the top functions by own and total value, a flame graph and the files; the API
  and MCP give the summaries, and a comparison warns when runs recorded different ones. From a Node.js
  service a run in a local or stage environment may also take a heap snapshot, which is a download only; a prod one
  never does, and a suite without environments only on the agent's own machine
  ([decision 098](../decisions.md#098-heap-snapshots-by-environment-type)). Each download is audited, and one from an
  admins-only environment is for the organisation's Admins ([decision 099](../decisions.md#099-who-may-download-a-heap-snapshot)).
- A scoped result-metric overview supplies pooled latency, checks and bounded endpoint totals; the result UI renders these tiles.
- The live page and the result show one line per endpoint over time with a sortable table of every endpoint
  ([results contract](contracts/results.md)).
- A source-bound recorded-chart read supplies sampled actual windows, observed peak traffic and recorded native-window VU means; the result UI plots it with shared hover.
- Scoped overviews include exact hourly submission counts and current outcomes; the organisation overview also summarises its first 100 workspaces (suites, 24-hour runs, running suite).
- Public HTTP API, generated schemas and downloadable AI-agent instructions under
  `/reference`; a run's events also stream as server-sent events with `Last-Event-ID` resume (decision 047).
- Organisation CPU and memory caps with computed per-run caps (decision 036), explicit
  retention controls; run pinning protects up to 256 runs per workspace. A run whose stored records disagree is set aside and shown so, instead of stopping the backend; the owner can clear it once its records agree again, with a permanent record (decision 064). Retiring a workspace removes
  everything in it, pinned runs included, after a preview of what goes (decision 056).
- Read-only installation status (agent reachability, measured host facts, verified image/engine-version
  metadata, pool usage, backend storage latency with a "Storage is slow" notice; a file stall refuses new work with a "Storage is stalled" banner, an unreachable external artefact store with "The artefact store is unreachable", low data-root space with "Disk space is low"; backend free space is sampled by the backend itself, decision 053) and run queue position and capacity or isolation reasons, a wait for CPU among them (decision 066). Host CPU use and available memory
  are measured from the daemon host's kernel when it matches Docker info, else not measured; the pool the daemon could hold is shown beside the installed pool, and Settings raises the CPU/memory runtime pool live up to it.
  An engine catalogue (installed k6 and the engines still to come), `/health/ready`, an unauthenticated rate-limited `GET /api/v2/capacity` (accepting, reason, free or full slots; decision 047; an unreachable artefact store is a reason, decision 051; low space is `storage_low`, decision 053), and the upgrade status with drain and activation controls.
- Agent host readings, reporting by default: idle (daemon CPU share below 25% for three samples) and
  the hottest thermal zone, measured from the daemon host's kernel on Linux and unknown elsewhere,
  on the agent `/healthz`. An offline `compose-capacity --require-sensors` or
  `--thermal-max-celsius` makes admission wait on them; a run that prefers an idle host waits while
  the host is busy. OpenTelemetry gauges cover these readings, guard freshness, observation age, the
  backend metadata floor and the low-space level ([resources](contracts/resources.md)).
- Bring-your-own stores ([decision 044](../decisions.md#044-bring-your-own-postgres-and-s3)): published run and
  export artefacts in an operator's S3-compatible bucket ([object store](contracts/object-store.md)) and
  metadata in an operator's PostgreSQL 19 database ([metadata store](contracts/metadata-store.md)), each
  bound at a fresh setup or by an offline, resumable `setup store move artefacts|metadata` both ways
  (decision 049). Every start checks the binding and the store's marker
  ([external stores](contracts/external-stores.md)); an unreachable bucket pauses new work instead of
  failing it, and an upgrade on PostgreSQL migrates a schema copy it can roll back, or, without `CREATE`, the
  bound schema in place in one transaction, going back by the operator's own backup (decision 067). Beetle Lab never
  hosts a store; backup refuses an installation bound to one (`external_store`).
- Cold backup and fresh read-only historical restoration. Offline forward upgrade in one step from
  any release at or above the floor (043), with a sealed backup and rollback until activation; the app drains work before it and activates after it,
  explains the pause (`upgrade_pending`) and shows release, its floor, schema, unfinished work and backup size. Downgrade and mutable restore are not claimed.
- Opt-in HTTPS access for one administrator over a private network (decision 032) and an
  offline `setup origin` address change (decision 033). Automation is HTTP only (decisions 059 and 077): per-user
  `blt_` bearer tokens (SHA-256 digest, an expiry, revocable) and provider-issued tokens of registered machine identities
  read and start, cancel, compare and export runs within their owner's roles; the Owner's session also runs the data-volume
  storage check over HTTP.
- Multi-user access with network access (decisions 077 and [100](../decisions.md#100-roles-on-an-organisation)): anyone the
  OpenID Connect provider admits can sign in and sees nothing until given a role. Viewer, Executor and Editor are held on
  an organisation or on single workspaces, Admin on an organisation, whose members, workspaces, environments and settings
  it manages. The Owner and installation Admins manage everything, machine identities, tokens and the audit list included.
  A personal token has permissions (decision 081): read, run tests, edit suites, change settings and manage agents,
  within its owner's roles; the audit list names the token and keeps entries for 7 days unless set longer
  ([decision 101](../decisions.md#101-how-long-the-audit-list-is-kept)).
- An MCP server at `/mcp` (decision 080) offers agents a tool set over the public API with the caller's own token.
- Browser sign-in for MCP (decision 082): a program connects with the URL alone; the person signs in and picks
  permissions, and lists and revokes connections beside tokens.
- All installation data lives in one Docker volume; `setup move-data` moves an older host folder
  into it once (decision 037), and deleting moved runs removes their copied outputs (038).
  The agent removes settled engine containers from its Journal facts (039). Image references
  may change between releases while the pinned image IDs match; an upgrade records the change (040).

The legacy executable source and automatic publishing path are removed in the rewrite.
No replacement default image was promoted. Use source Compose; the old single-image
`:latest` is not the supported rewrite installation recipe.

The Docker host trust boundary is recorded in
[decision 018](../decisions.md#018-the-agent-is-trusted-with-docker-host-control).

## Anchors

| Code                | Reviewed       |
| ------------------- | -------------- |
| `contracts/api/v2/` | `7f4ecd887957` |
