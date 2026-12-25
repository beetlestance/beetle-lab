# Decisions

What each accepted decision settled, in brief. The full records were folded into this page
on 18 December 2026 and remain in Git history.

## 001. Clean rewrite with isolated execution

Reimplement beetle-lab as a small TypeScript control application, separate execution agent and language-independent engine wrappers.

## 002. MIT license and optional README credit

Keep beetle-lab and the rewrite under the standard MIT license.

## 003. Temporary toolchain glob dependency override

Accepted: 2026-11-07. Owner: rewrite coordinator. Review at dependency upgrades.

## 004. Runtime-neutral k6 execution plan

The compiler and k6 runtime need the same compiled plan types and deterministic selection semantics. Copying selectors into generated scripts would create a second implementation; importing the Node validation/generation adapter into k6 would couple incompatible runtimes.

## 005. Native k6 response memory

Existing body-substring and JSON assertions require response content. Stock k6 v2.2 buffers decoded text/binary responses before returning them to JavaScript. Its request parameters expose response type and timeout, not a pre-buffer body limit. Request parameters, upstream response reader.

## 006. Agent staging paths and pre-write accounting

Retain the closed bind-only Docker profile for the first release.

## 007. Preflight before enqueue; semantic validation under admission

The application preflights bounded JSON against the installed schema, approved manifest/image/schema identities, capabilities, settings/budget bounds and scoped sealed input/opaque-secret metadata.

## 008. Native measurement boundary and build ownership

The owned runtime emits `beetle_measure_started` as an untagged counter sample of value 1 after successful readiness and a final deadline check. Readiness-disabled runs emit the same marker. The setup runtime instance consumes prepare once; failure cannot be retried by calling it again. Normal VU instances receive the validated setup deadline and do not perform readiness themselves.

## 009. Engine result content seal

The digest preimage is UTF-8 bytes of `beetle-lab.engine-result.v1` followed by LF, then canonical JSON of the complete EngineResult with only `seal.sha256` omitted. `seal.sealedAt` remains covered, as do scope, generation, observations, thresholds, assertion counts and artifact identities/digests. Do not hash a digest into itself or omit the whole seal object, which would leave its timestamp unbound.

## 010. Readiness and measurement metric scope

Keep native k6 counter-rate evaluation and discovery early abort.

## 011. K6 outcome evidence

Unknown child ownership, incomplete stop confirmation or outstanding issued work is not sealable.

## 012. Redesign the UI after functional completion

Finish the current functional rewrite plan before starting a separate UI audit and redesign plan.

## 013. Bounded live mailbox custody

Amended by decision 074: live frames now travel over HTTP and no mailbox volume exists. This record stands for the engines that still read staged mounts.

The live snapshot writer cannot safely replace/delete child names in the engine's shared writable output root. Directory descriptors pin a directory but do not make child identity checks and rename/unlink conditional. Review identified a foreign file race; the unintegrated adapter draft was retained privately and retired.

## 014. Live metric approval authority

A frame's subset digest proves consistency, not permission to choose descriptors or an epoch. Generic readers require trusted expected scope/epoch/subset; never learn approval from the first frame or an image's self-declared output.

## 015. Automatic administrator browser access

One installation has one trusted administrator. Requiring that user to find startup logs, paste a token and restart the backend after expiry adds setup friction. Use an automatic same-origin browser exchange when the frontend publishes only on loopback. Keep the current exact Host/Origin, custom-header JSON exchange, CSRF, HttpOnly/SameSite cookie and no-CORS boundaries. A GET never mints a credential.

## 016. First-release restoration is historical and isolated

A cold backup still requires both real offline leases, current logical/native quiescence and a bounded consistent snapshot of metadata, journal, inputs and artifacts. An intact active-delivery restart preserves its original authority.

## 017. Documentation structure and delivery

Organise `docs/` by the question each folder answers, with one owner per fact:

## 018. The agent is trusted with Docker host control

Keep the trusted-agent model for single-host, single-administrator installations.

## 019. Frontend stack and engine SDK packaging

The browser application is React with Vite, React Router for navigation and TanStack Query as the single owner of server state. Simple transitions use CSS. Small feature components and a few owned accessible primitives;

## 020. Deleting a used workspace retires it

DELETE on a workspace that holds saved suites, published inputs or terminal history retires it rather than refusing or cascading.

## 021. Bounded trigram history search

Run history search offers two explicit modes, current-name substring and run UUID prefix, served by workspace-scoped trigram postings maintained by SQLite triggers.

## 022. Admission evidence is a separate snapshot fact

`AttemptSnapshot.admission` carries the agent journal's admission state (`queued`, `charged`, `rejected`, `released`) as a fact independent of the event sequence.

## 023. Cancelling an unacknowledged original by fresh refusal

Backend cancellation is monotonic intent with no expected version.

## 024. A known journal refusal defers the original launch; it is not a retry

When the bounded journal worker refuses a large Offer read before issuing it (`JournalError(queue_full)`), the attempt controller returns `{kind:'deferred', reason:'journal_busy'}` and keeps one Boolean marking the caller's explicit launch as still pending.

## 025. Standalone export is a distinct admitted purpose

Generating a portable k6 script is its own job type, not a performance Run and not a backend task.

## 026. Live metric freshness is measured once and carried as a monotonic budget

Only the agent compares a live frame's UTC timestamps with a wall clock.

## 027. Conservative output collection recovery

The agent persists an immutable collection intent before it runs the output collector.

## 028. Enum-only native diagnostic history

The k6 diagnostics artifact keeps only ordered fixed records:

## 029. Durable staging identity, per-start physical checks

The installed staging namespace keeps its recorded identity (`namespaceIdentity`, the intent, the root digest and the marker record) unchanged for the life of the installation. Durable facts. , compared across starts: Physical facts. , checked only within one start:

## 030. Reconciling task folders after a renumbered root

A prepared task whose recorded folder facts went stale (the installed root was renumbered between starts) can be reconciled. replays the attempt's stored retirement request through producer and runtime retirement, so the original runtime is proven absent by ID and name on the bound daemon (a same-name container refuses);

## 031. Installed settings outlive shipped defaults

An existing Compose installation keeps the settings (`installationValues`) and admission policy (`agentPolicy`) it was provisioned with.

## 032. One administrator may reach an installation over a private network

A Compose installation may serve its UI to one trusted administrator over a private network they control, such as a VPN, a tailnet or a home LAN, behind a TLS reverse proxy. `BEETLE_ACCESS=network` is required whenever the browser origin (`BEETLE_ORIGIN`) or the host bind address (`BEETLE_BIND`) is not loopback. The origin must be one canonical `https://` origin.

## 033. An origin change is a selector field, not a new fingerprint

An existing Compose installation may change its browser origin with an explicit offline command, `setup origin --from <current> --operation-id <uuid>`, taking the new origin from `BEETLE_ORIGIN`. Services must be stopped, both startup leases held, and no upgrade or capacity change may be unfinished. `--from` is a compare-and-set guard.

## 034. Retired namespaces reclaim through ordinary output deletion

The backend itself begins the ordinary output deletion intent for each eligible terminal Run of a retired workspace. The output deletion runtime gains a fourth lane, used only when settlement is configured. The walk is a keyset over `workspaces_page`, then `runs_page` inside a retired workspace.

## 035. A refusal names a loopback origin to a loopback peer only

A `403 forbidden` raised by the session guard's Host/Origin check (wrong Host, wrong or foreign Origin, `Sec-Fetch-Site: The configured origin is a loopback origin (`localhost`, `127.0.0.0/8`, `[::1]`). No forwarding header is present (`Forwarded`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP`, `Via`).

## 036. Organisation capacity replaces per-run budgets

Capacity is set the way Docker sets it: Isolated. the whole organisation cap. Parallel, with history. sized from the same suite's last three completed runs, using the measured k6 CPU rate and peak memory already recorded since commit 014aeeef:

Amended 19 December 2026: CPU and memory a run request names are reserved as asked, within the cap and the per-run ceilings. A parallel run without history gets the workspace run default instead of the whole cap, so new suites run side by side instead of queueing one behind another.

Amended 23 December 2026: with agents of different sizes (078), a size Beetle picks is capped to the largest agent that may run the suite, offline ones included, and a requested size that none can hold is refused. The sizing rule is otherwise unchanged. A queued run no agent can hold says so and is not cancelled. Until a matching agent has reported its capacity, admission is as before.

Amended 24 December 2026: every limit a run does not name is sized from its load plan too. CPU and memory take the larger of what the suite's last runs used and what the plan asks for, unless those runs had the same revision, whose measurements then stand; without history they are never below the run default. Time covers the plan's longest duration, readiness and cooldown. Output covers the chart history of that duration for the plan's metric series, as far as what is allowed reaches. CPU and memory are capped with a warning; a fixed-length plan that cannot finish in the allowed time is refused before the start with what is needed and allowed. History that is expected not to fit is said, not refused (decision 092). Iteration and ramp-until scenarios may end early, so only a warning is given for them. A retry sizes time and output again, never downwards. The run records where each limit came from.

## 037. Installation data lives in a Docker volume

All of a Compose installation's data moves from the host folder `.beetle/` into one local-driver named volume, `beetle-<instance>-data`: Same paths inside. Setup, backend and agent mount the volume at the absolute path they use today (`$BEETLE_HOME` and its subpaths), so configuration files, receipts and recorded staging paths keep their values.

## 038. Outputs copied by the data move may be removed

A published output file that the settled data move copied into the volume may be removed by its deletion intent, although its recorded identity no longer matches. The fact. On every ordinary setup, upgrade or origin run, setup projects the settled `move/record.json` into the backend data root as `data/backend/move.json`:

## 039. Released runtimes are removed from Journal facts

A released attempt's engine container and live mailbox volume are named and authorised by Journal facts alone, so neither depends on the installed catalog. Identity. The stored reservation's `runtimeId` and `specDigest`, the attempt key, the intent digest and the installation ID give the runtime name (`runtimeName`) and the seven exact `dev.beetle.*` labels.

## 040. Image references locate images; image IDs identify them

An existing Compose installation may run with image references (`BEETLE_AGENT_IMAGE`, `BEETLE_ENGINE_IMAGE`, `BEETLE_EXPORT_IMAGE`) other than the ones it was set up with. The receipt's request digest is unchanged. Setup downloads an image only when Docker does not hold its reference; one that is present, however it got there, is never pulled again. Every first setup and upgrade writes the references the request digest was recorded with in the selector (`imageNames`). An installation from 3.7.0 or earlier may have none: setup then tries every spelling of the same image (`name:tag`, `name@digest`, `name:tag@digest`) and uses only one that reproduces the recorded request digest. The agent still never pulls: a run whose image Docker has lost waits as `engine_image_missing`.

## 041. Startup and migrations fail on 5 s without progress

The agent Journal and the backend metadata database fail startup after 5 s without progress, not after 5 s in total. Progress. Each database worker posts a `progress` message once the file is open, once it holds the lock, once WAL is set up, and after each committed migration step. One transaction per Journal step. Journal migrations commit one step at a time, in order, as metadata migrations already did.

## 042. Slow and stalling storage

Slow is not stalled. 5 s without progress stays the stall bound, at run time (037) and at startup (041). Latency is diagnostics only. Each database worker times its operations and reports p50, p99 and max; Journal latency stays in the agent. It is in the agent's logs and `/healthz`, not in installation status or the app.

Amended by [085](#085-a-running-installation-rides-out-a-storage-stall-of-about-25-s): at run time the bound is 30 s; startup stays 5 s.

## 043. Upgrade from an oldest-supported release

A floor, not a predecessor. Each release declares the oldest release it upgrades from, and that release's schemas (`beetle.upgradesFrom`, `beetle.upgradesFromSchemas`). The floor rises only on purpose. : when old migrations are pruned, or when a step genuinely cannot be skipped. The flow does not change. Backup, then forward migration, then the start behind the fence, the health check and activation.

## 044. Bring your own Postgres and S3

Connect, don't host. Beetle Lab never ships, starts or manages Postgres, S3 or Grafana; The environment says where; the installation records what. `BEETLE_DATABASE_URL` selects PostgreSQL 19 or later for the backend metadata. In scope. `metadata.sqlite`, and the published output tree (run and export artefacts, which retention deletes). Published inputs follow the same binding: the backend writes them to the store when sealed (staging stays local until verified), the agent copies nothing and engines read the backend's objects, so a run owns no input object.

## 045. Opt-in OpenTelemetry export of Beetle Lab's own metrics

Connect, do not host. Beetle Lab sends its own metrics to the user's collector over OTLP. Standard settings only. Export turns on when `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` is set, and reads the standard `OTEL_*` variables for headers, protocol, compression, timeouts, interval, service name and resource attributes.

## 046. Raw k6 stderr is kept as a bounded artefact and served for 90 days

What. The wrapper tees stderr into `k6-native-log.txt` (kind `k6-native-log`), byte for byte. Where. It is an ordinary declared, sealed artefact. Expiry. The backend decides at read time.

## 047. Public capacity, a resumable run event stream, and run retry

`GET /api/v2/capacity` needs no session. It answers `accepting` (boolean), a fixed `reason` (`upgrade_pending`, `storage_stalled`, `agent_unavailable` or null, in that order) and `slots` (`free`, `full`, `unknown`). `GET …/runs/{runId}/events/stream` is a server-sent-events view of `listRunEvents`. Same session guard, same scoped reader, page bounds and `runEventPageMatches` validation;

## 048. The last live frame stays readable, marked final, while a run collects

When the engine exits on its own, the agent stops reading the live mailbox but keeps the last frame it verified while the engine ran.

Amended 25 December 2026: the engine also says when k6 has exited while the engine still runs, as it does through a
target's cooldown. The agent then marks its answers `loadEnded` and, once no fresh frame is left, repeats the last one
it verified, instead of 503. It is not `final`: the engine has not exited. Only a backend that asks gets the mark.

## 049. Moving published artefacts between local disk and S3

`setup store move artefacts --to external|local --operation-id <uuid>` copies every published artefact (run output slots and export artefacts) to the other store, verifies each copy, then switches the binding with one selector rename.

## 050. A retry is a new Run with the same inputs

Retrying a Run creates a new Run from the original Run's immutable inputs:

Amended 24 December 2026 (036): the retry copies the source's budget, except that time and output the source's request did not name are sized from the plan again and may only grow. A retry whose copied limit a since lowered ceiling no longer allows is refused with both figures.

## 051. Capacity names an unreachable artefact store

A fourth reason. `GET /api/v2/capacity` answers `reason` `object_store_unreachable`, with `accepting` false, while the bound external artefact store does not answer. One source. It is projected from the same `getInstallationStatus` read as the rest of capacity: Nothing else changes. The refusal a new run meets stays the retryable 503 `storage_unavailable`;

## 052. A run survives a short stall of the agent's staging disk

Stale is unmeasured, not stopped. Once a watch has had a fresh output scan, a scan older than the 2 s TTL no longer stops the run. A bounded grace of 30 s. A watch stays alive until 30 s pass without a fresh scan, counted from the last fresh scan's start. Recovery enforces first. The first fresh scan after the stall checks the attempt budget and the free-space reserve before it renews freshness, so a limit…

## 053. The backend watches its own data root and keeps a metadata floor

Its own sample. The backend reads `statfs` of its data root (`<root>/backend`, pinned by handle) every 5 s on its own timer, not only beside a valid agent capabilities frame. A fixed 256 MiB metadata floor. An internal constant, not a setting, kept for the metadata database, collection and settlement of admitted work. Two tiers, measured from free space. The pool's free-space reserve…

## 054. Opt-in OpenTelemetry traces and logs

Same switch, standard settings. Traces turn on with `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, logs with that base or `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`. A small, fixed set of spans. One server span per public API request and per private agent request, and one client span per backend-to-agent call, which sends a W3C `traceparent` so the agent's span joins the backend's trace.

## 055. A blocked event log closes on its own

Close, never reopen. Once the final agent sequence is known (an adopted output source or absence proof), the delivery loop records an immutable closure (migration 049, `event_closures`): Discard ACK. The closure is the committed authority to acknowledge the final sequence to the agent, so it prunes events the backend never stored.

## 056. Retiring a workspace removes everything it holds

Everything goes. After retirement the reclaim sweep offers every terminal Run of the workspace, pinned and noted ones included, and every published or failed input, revision-pinned ones included. Pins are released by retirement itself. The retirement transaction deletes the workspace's `run_pins` rows before it sets the retired flag, so migration 033's `run_pin_delete` guard still holds unchanged, and a refused…

## 057. The backend releases the agent's copy once finalised

Explicit acknowledgement. After a performance Run's output is finalised (source or absence receipt, execution closed) and no deletion has begun, the backend sends the agent the existing output-retirement request. Deterministic ID. The request's `deletionId` is a UUID derived from the attempt ID, so restarts and replays send the same request.

## 058. Network access requires OpenID Connect sign-in as the owner

Amended by 077 (22 December 2026): the owner is the first of many. Anyone the provider admits may sign in; `BEETLE_OIDC_OWNER_EMAIL` still claims the Owner role exactly once, on its first verified-email sign-in, with every rule below unchanged. Sessions are tied to a user record (issuer and `sub`) and `oidc_owner` is superseded by `access_users` (migration 061).

An installation with `BEETLE_ACCESS=network` admits a browser only after an OpenID Connect sign-in as its one owner. Network access needs `BEETLE_OIDC_ISSUER` (HTTPS), `BEETLE_OIDC_CLIENT_ID`, exactly one of `BEETLE_OIDC_CLIENT_SECRET` and `BEETLE_OIDC_CLIENT_SECRET_FILE`, and `BEETLE_OIDC_OWNER_EMAIL`. The flow is the authorization code flow of a confidential client with PKCE (S256), state and nonce, scope…

## 059. Automation is HTTP only, with one owner-managed token

Amended by 079: a personal token may also carry "Can manage".

Amended by 077 (22 December 2026): the single installation token is replaced by per-user tokens (prefix `blt_`, a name, an expiry of at most 365 days, revocable, shown once, power limited to the owner's current roles), and by provider-issued bearer tokens for registered machine identities. The old token migrates to a token owned by the Owner. The allow-list of the automation surface is unchanged in spirit: reads, run, cancel, compare and export.

Scripts, CI and AI agents call the public HTTP API with `curl` and one automation token. One token per installation, in `automation_token` (migration 053; The token is managed only by the owner's browser session, cookie and CSRF:

## 060. Qualify OpenTelemetry export against a collector, report-only first

A real collector, pinned. The profile exports to `otel/opentelemetry-collector` 0.167.0, pinned by its multi-architecture index digest, which writes every batch to a file. Two installations, one host. One candidate installation exports and one does not; The existing target, not a new one. The cost gate is the `telemetry` profile's:

## 061. Engine containers come from a provider

One provider port, one container per run. As Jenkins cloud plugins do for build agents, the agent asks a provider for one engine container of a given size, runs the job and throws it away. First-party providers. `docker` is today's backend (`agent/src/backends/docker/`) and stays the local default. Least privilege is the platform's. The `ecs` role may only `ecs:RunTask`, `StopTask`, `DescribeTasks` and…

Amended 23 December 2026 with the EP3 choices; the owner accepted the direction on 22 December. The `ecs` provider (`agent/src/backends/ecs/`) runs one RunTask on the operator's task definition family, with Fargate as the default capacity and EC2 or Fargate Spot as a setting; overrides carry only CPU, memory, the engine container's environment and command, and anything else is refused before any AWS call. A run's identity is its runtime name, sent as `startedBy`, so a task is found again after an agent restart; ECS has no created-but-not-started task, so `create` checks the plan and `start` is the one RunTask. A task the platform ended (Spot, host loss, a start that never happened) reports the reporter's lost exit and closes `runtime_lost`; an out-of-memory container reason is the OOM evidence. ECS cannot limit PIDs per run, so the task definition carries the limit. Inputs for engines come from the artefact store when S3 is configured (default for `ecs`), as signed read URLs the agent hands out; secrets never leave the agent. `ecs` brings `ecs:TagResource` to the role's permissions.

Amended 22 December 2026 with the EP4 choices and an honesty note. The `kubernetes` provider (`agent/src/backends/kubernetes/`) runs one Job per run in one configured namespace (`backoffLimit: 0`, `ttlSecondsAfterFinished` as a backstop), with overrides limited to CPU and memory (requests equal limits), the engine container's environment and command; it talks to the API server over plain HTTPS from the agent (in-cluster config or a kubeconfig path) and its RBAC is `jobs` (create, get, list, patch, delete) and `pods` (get, list, delete) in that namespace only. The namespace enforces PodSecurity `baseline`, not `restricted`, on purpose: the reporter needs root with `SETUID` and `SETGID` so k6 cannot read the run's token (decision 074), which `restricted` forbids; the pods meet the rest of `restricted` and the namespace warns and audits at it. A pod the platform ended (eviction, node loss, an unrequested deletion) or that never started reads the reporter's lost exit and closes `runtime_lost`; `OOMKilled` is the OOM evidence. The callback stays private: a Service in the cluster, or a fixed address on the cluster's network for local qualification. Providers without their own container ids report a 64-hex digest of the runtime name as the runtime id, the shape the Journal requires (the `ecs` provider did not, so retirement of its finished runs would have been refused; fixed). The `ecs` provider is **experimental**: it was checked only against moto and a local Docker double, never on real AWS, because the owner has no AWS account and will not pay for testing; its real-AWS command list is guidance for operators who run on AWS.

Amended 22 December 2026 with the EP6 choice: a generic `task-runner` provider. Lab publishes a small HTTP contract ([task runner](system/contracts/task-runner.md)) and any service that speaks it can run Lab's engines; Lab does not name or depend on a particular runner, and the contract is shaped on an existing task-run API as it stands, so a runner of that shape needs no change for Lab (Lab adapts, the runner does not). The provider starts a run of one operator-registered task with the attempt id as the idempotency key and overrides only CPU, memory and the two link variables, reads status by run id (or by label after a restart), stops through the runner's stop call, and retires an attempt by listing active runs with its label. A runner that answers 429 or 503 is asked again with the same key for up to 25 s, because the supervisor launches once and cannot hand the start back to Lab's queue; a final refusal, a vanished or runner-ended run and an unrequested stop read the reporter's lost exit (`runtime_lost`), and the runner's out-of-memory flag is the OOM evidence. Inputs default to `agent`. An optional `Authorization` value comes from the installed settings.

Amended 23 December 2026 after running the providers through restarts and losses. Stopping the agent no longer stops engines: the next agent reattaches, and a run ends early only if its engine is lost meanwhile. Script exports use Docker under every provider, because their offline engine needs a network-less container with staged mounts that no other provider can express, and the agent always has a Docker daemon. The `Authorization` value of `task-runner` is read from the agent's environment or a private file at start instead of the installed settings (the older setting still works), and a runner that refuses it (401 or 403) on start fails the run at once as `setup_failed`. An optional NetworkPolicy for engine pods ships with the Kubernetes qualification. The `ecs` provider stays experimental: Fargate start latency and ephemeral storage can only be answered on a real AWS account, so they block nothing. LocalStack is not used for checks, because it needs an account and its free tier is non-commercial.

## 062. A host calibration check before the telemetry verdict

Calibrate before every trial. Before each of the ten trials, warm-ups included, the agent container runs a fixed CPU-bound workload in a worker thread: A slowed host withholds the verdict. When any measured (non-warm-up) trial's calibration is more than 10% over the median of the eight measured calibrations, the attempt is `inconclusive`, whatever its walls say.

## 063. The CPU queue, not a fixed count, limits an agent's runs

Amended 18 December 2026: the fixed cap of eight runs per agent is gone. How many runs an agent takes is decided by the CPU queue (decision 066): each run must fit the host's CPUs, and its output guard watch must fit the agent's own CPU (`GUARD_WATCH_CPU_MILLIS` against `AGENT_CPU_MILLIS`), so cheaper guard scans or a larger agent CPU admit more runs without a new number. The configured `maxConcurrent` (at most 64) still applies, and the agent reports it as configured. The guard holds at most 64 watches (`MAX_GUARD_WATCHES`), the most charged runs an earlier version could leave, so recovered work always reattaches.

## 064. One inconsistent attempt is set aside, not a backend stop

Set the attempt aside. A per-attempt integrity refusal raises `AttemptIntegrityError`, never a plain `unavailable`. Skip it everywhere. The copy-release, retirement and settlement scans exclude a set-aside attempt, reclamation skips its Run, and each lane sets the item aside for the rest of its start. Show it. `Run.setAside` carries `reason`, `lane` and `setAsideAt` (closed enums);

## 065. A worker container rebuilds a stopped run's chart

The agent ships, it does not rebuild. For a stopped run the agent delivers the raw partial metric files with the run's output. A worker container next to the backend rebuilds the chart. It verifies the archive and builds the stopped run's chart history under its own queue, CPU and memory limits, so the work neither competes with the agent's guard nor blocks the backend's request handling.

Custody changes in [decision 073](#073-raw-stopped-files-may-leave-the-agent-under-a-hold-for-the-worker-only).

## 066. Admission counts each run's estimated CPU

Estimate from the input. Each run's CPU need is estimated from its input (VUs or arrival rate, duration and script) using the measured stack cost, not bare k6 figures, plus the guard's cost for one more watch. Admit against the agent's CPUs. A run whose estimate does not fit beside the runs already admitted waits in the queue until it does;

Amended 24 December 2026: admission does not estimate CPU from a run's input. It counts the run's CPU limit, which Docker enforces, and the guard's cost on the agent. The estimate from the load plan happens earlier, when that limit is chosen (036).

## 067. Without CREATE, a PostgreSQL upgrade migrates in place

Keep the schema copy when `CREATE` is granted. Nothing changes there, automatic rollback included. Without `CREATE`, migrate in place in one transaction. The numbered metadata steps run on the bound schema inside a single transaction, so a failure leaves the old schema exactly as it was. Going back means restoring your own backup. After an in-place upgrade the old schema no longer exists, so rollback cannot…

## 068. A disposable disk cache for chart reads from S3

A bounded disk cache in the backend. The backend keeps recently read published metric objects on its own disk, bounded to about 512 MiB and evicting least recently used entries. Digest-checked. An entry is keyed by the object's recorded SHA-256 and served only when its bytes still match it, so a damaged or stale entry is a miss, never a wrong chart.

## 069. A release case proves copy release under a small pool

A new release case, not a change to `repeated-memory`. It gives the agent an output pool that holds only two runs' outputs and starts three runs in sequence. Run 3 starts only after copies 1 and 2 are released. The case passes when run 3 is admitted after the backend has released the first two copies, and fails if it is admitted earlier (the pool was not small enough to prove anything) or never (release did not…

## 070. Limits for the stack's overhead against bare k6

The four limits above apply to the medians. the harness already computes; The 3.0.0 runs are the baseline. Their reports are kept as the reference the limits were set from, and later reports show the change against them. Report-only for one release, then required. The next release reports pass or fail without blocking delivery;

## 071. The app prepares an upgrade; the operator changes the image tags

No self-upgrade in place. The app never pulls images, rewrites deployment files or restarts its own services. The app notifies. It shows that a newer release is available, as the release check does now. The app prepares. Preparing an upgrade drains the installation and runs the pre-checks the upgrade would otherwise fail on, before anything stops:

After a rollback nothing upgrades again on its own, because the same images would most likely fail the same way. The operator runs `setup upgrade`, or, where an orchestrator owns the containers and no command can be run, starts setup with `BEETLE_RETRY_UPGRADE` set to the rolled-back operation's ID. An ID allows one try and a plain on/off switch would loop.

## 072. The repeated-memory baseline is trial 1

Growth is measured from trial 1 to trial 3.

## 073. Raw stopped files may leave the agent under a hold, for the worker only

A hold, not a publication. [Results](system/contracts/results.md#sealed-artefact-set) keeps partial files on the agent: no manifest names them and only a published manifest authorises reads. Decision 065 needs the worker to read the stopped run's partial metric files, so one narrow exception is allowed. When a run stops, the agent freezes the newest approved prefix as a stopped archive hold: the files' identity, sizes and an expiry 15 minutes ahead. The backend reads that held byte range, 1 MiB per request, and only for the chart worker, which writes them to a private spool and never serves or publishes them. The agent refuses the read once the hold expires or a file's identity changes.

Failures are reasons, not retries. The worker's result is a chart history or one reason: `timeout`, `limit`, `malformed`, `queue_full`, `missing` or `interrupted` (the backend restarted while the job ran). A queued job whose hold has expired records `missing`; holds do not wait for the queue. The agent no longer rebuilds a history itself. Observations stored before the upgrade stay readable.

## 074. The engine reports to the agent over HTTP with a one-run token

Amends 013; extends 061. The `k6` engine image now has a reporting entrypoint. It fetches the run's inputs and secrets from the agent, pushes live frames while k6 runs, and uploads the result files after k6 exits. The agent writes them into its own staged output folder, so custody, the output guard, collection and settlement read what they read before. No staging folder is mounted into the engine and no `-live` volume exists. The engine's scratch folders are anonymous volumes deleted with the container.

Frames keep the approved subset (014) and the `final` frame (048). The agent holds the latest frame and serves it where the mailbox read used to.

Uploads are ordered, with byte counts and SHA-256, and `engine-result.json` goes last. Each file lands as a `.part` file, is counted against the run's output budget as the bytes arrive (413 and a stop with `output_limit` on a breach), and is renamed into place only when its size and hash match. A torn or partial upload never publishes. The run then closes as `artifact_incomplete`.

The agent and the engines share a private network (`targets`), so the callback is private and the token is the authority. A launch value in the container environment registers once and yields a session token that lasts 60 s and is renewed every 15 s. Renewal rotates the token, and the previous one stays valid for 30 s, so a lost reply does not strand the engine. A stale, expired or replayed token gets 401. Tokens are HMAC-derived from the agent credential and the runtime name, so an agent restart accepts a valid one and the container spec digest stays stable.

k6 cannot read the token. The image's PID 1 is the reporter, which runs as root with every capability dropped except `SETUID` and `SETGID`, a read-only root filesystem and no-new-privileges. It keeps the token in memory only and starts the wrapper and k6 as uid 1000 behind pipes. The other uid owns the staged folders and k6; neither can read the reporter's memory or environment.

One path. The mailbox, its volume and the tar read are removed. The staged mounts stay only for the offline export engine: it runs with network `none`, so it cannot call back, and its input and output are the files it was given.

## 075. A lost engine closes as `runtime_lost`

A run whose engine vanished closes as `runtime_lost`, not `artifact_incomplete`: the test did not fail and the results were not merely cut short; the engine was lost. A reporting engine exits 75 when it cannot renew its token within the token's life, after it hard-stops k6. The agent also records `runtime_lost` when a reporting engine exits 137 or 143 with no cancellation, timeout or output stop on record. The settlement table gets one row and the API and web show one plain sentence. Status that stays unknown past the token's expiry plus a 30 s grace (90 s in all) closes the run as `runtime_lost` and asks the provider to stop the engine (EP3); the closing event reuses `runtime_lost`, so no journal change was needed. The engine's own calls all have timeouts (connect, idle, overall) and its process always ends, so a blackholed engine declares itself lost 30 s after its last renewal and exits 75. An input that fails its size or SHA-256 check ends the engine with exit 77 and the run closes `setup_failed` (an existing reason).

## 076. A run that is still going keeps its chart so far

Amends 013, 014 and 073 (22 December 2026). Since decision 074 a reporting engine uploads its result files only after k6 exits, so the agent's prefix read found nothing and reloading the page mid-run showed only the frames received after the reload. The backend now keeps the history itself, from the frames the agent already holds (014's approved subset of at most 20 descriptors and 6 endpoints, and the `final` frame of 048).

A recorder in the backend (`bootstrap/live-history-recorder.ts`) asks the agent for each going run's newest frame about every 2 s, through the same verified path as the page, and stores its one window. The metadata store holds it: `execution_live_history` (one header per attempt: scope, producer epoch, subset and its digest, the newest archive prefix) and `execution_live_windows` (one row per kept window), both cascading with the attempt (SQLite 060, PostgreSQL step 60). Bounds per run: 600 windows, 1.5 MB of series JSON and 60 000 JSON nodes (the reply's own limit is 2 MiB and 65 536 nodes). Past a bound the recorder doubles a thinning stride (at least 2 s) and drops the rows closer together than it, so the history stays evenly spread and never grows without limit; the newest window always stays. The agent keeps nothing new, so no provider changes. Target samples are not kept: the live feed's last eight readings continue the target charts.

The history is served as the existing `LiveMetricHistory` on the existing live-history route, so the page's bootstrap, the sequence ordinals and the scope, epoch and subset checks are unchanged and nothing is shown twice. Because the windows are those the feed carried, not every window, a sampled history need no longer start at window 1 or end at the prefix's end: it must still be ascending, inside the prefix and non-overlapping, and a history that claims to be complete is still checked exactly.

Handover. The recorder removes a run's interim history once the attempt's files are finalised and no chart job for it is left that could still fail (none, or `done`): the recorded chart replaces it and nothing is kept twice. A cancelled, errored or `runtime_lost` run whose files never uploaded, or whose chart job failed, keeps it: the stopped history read returns it as the chart while the job is not waiting or done, and it goes with the run's retention. Each stopped run's chart is therefore one of: the rebuilt chart, else the interim history, else the job's one reason.

## 077. Many users, per-workspace roles, per-user tokens and registered machine identities

Amends 058 and 059 and delivers the multi-user part of roadmap R7 (22 December 2026). [Decision 100](#100-roles-on-an-organisation) replaces its workspace roles, its default role and "no organisation-level role": Member is now Editor. Beetle Lab keeps `BEETLE_ACCESS=local` as one implicit Owner; everything here applies to `BEETLE_ACCESS=network`.

Who signs in. Anyone the OpenID Connect provider admits. Lab keeps no invite list: inviting, removing and approving people is the provider's job. A user record is created on first sign-in, keyed by issuer and `sub`; email and name are display only and refreshed on each sign-in. An Owner or Admin can disable a user, which ends their sessions and revokes their tokens at once.

Roles. Owner (exactly one, claimed from `BEETLE_OIDC_OWNER_EMAIL` as in 058, transferred only by the Owner), Admin (everything except changing the Owner; installation-wide), Member (per workspace: create and edit suites, inputs and folders, start and cancel runs, pin, export) and Viewer (per workspace: read only). A new user has no grants and sees an empty state. One optional setting, "default role for new users" (`none`, the default, or `viewer` in every workspace), changes that. Access is per workspace; there is no organisation-level role. The organisation overview and every installation, retention, capacity and upgrade control are Admin and Owner only.

Enforcement. One check per route, deny by default: every `/api/v2` route maps to a permission in `contracts/src/api/permissions.ts`, the backend refuses to start with a route that has none, and `npm run check:permissions` fails the build. Roles are read from the store on every request (no cache), so a change applies on the next request. A workspace the caller has no role in is `not_found`, never `forbidden`; a role too small for the action is `forbidden`. Lists, search, overviews, streams, downloads and chart history are filtered by the same grants; an open event stream re-checks the principal every 15 s. Installation settings are Owner and Admin only; installation status and the engine catalogue (the health and engine facts a person needs before a run) need at least one visible workspace. Admins can manage other Admins (the Owner decided that an Admin manages users except the Owner). The generic audit row of a successful change is written after the handler's own transaction; if that write fails the response is `503 storage_unavailable` saying the change was applied but not recorded, so it is never mistaken for a plain success. Attribution: the acting principal of every change is recorded in an audit list (`access_audit`) that nobody can edit, kept for as long as [decision 101](#101-how-long-the-audit-list-is-kept) says, and that Owner and Admin can read (input chunk uploads are the exception: the `createInput` and `sealInput` rows record the upload). Runs, suites, revisions, inputs and exports also keep the ids of who created them (`access_attribution`, migration 062) and show that principal's current name, with the token's name when a token acted; older rows and loopback access read as the administrator.

Tokens. Per-user tokens replace the installation token. Format `blt_` plus 43 URL-safe characters; only the SHA-256 is stored, compared in constant time; the plaintext is shown once. A name and an expiry (90 days by default, 365 at most; only the migrated installation token has none). A token's power is the intersection of its owner's current roles and the automation surface, so it drops when the role drops and dies with a disabled user. Owner and Admin can list and revoke any token. Failed attempts (a valid but unregistered provider token counts) are rate limited, checked before any lookup. Failed bearer attempts are limited per client address, not globally: a Lab token is never limited, provider-token verification and malformed values are, 60 failures a minute per address (the bundled proxy passes its socket address as `X-Beetle-Client`; no forwarded header is trusted), and the same bad token five times is refused without verification. One client's failures never refuse another's bearer, and a stream's re-check is exempt.

Bearer is not a session. The `Authorization` header selects bearer only; cookies are never read with it and a cookie session never accepts a token, so CSRF rules are unchanged. Bearer reaches reads of the workspace API plus start, cancel, compare and export; never access management, settings, retention, upgrade or token minting (079 adds settings for tokens with "Can manage").

Service accounts are the provider's, not Lab's. Lab does not issue service-account tokens and keeps no secrets for machines. It accepts access tokens the provider issues (Keycloak client credentials, for example): the signature is verified against the issuer's JWKS (cached, refetched once on an unknown key), with `iss`, `exp` and `nbf` (30 s of skew) and the audience (`BEETLE_OIDC_API_AUDIENCE`, default the client id; Keycloak needs an audience mapper). Only asymmetric algorithms (RS, PS, ES); `none` and HS* are refused. The identity is issuer plus `sub`, shown with `azp` or `client_id` and `preferred_username`. A machine identity is not admitted on its own: an Owner or Admin registers it (by its subject), gives it Member or Viewer roles in chosen workspaces (never Admin or Owner, never token or access management) and can disable it. An unregistered one gets `forbidden` and is listed as "seen" for registration. A machine identity is matched by `sub` alone (the client id is only a label: every token of a client carries it, including those of people who never signed in). A provider token of a person (password or code flow) carrying the audience maps to that user by issuer and `sub` and has the user's roles. Provider bearer tokens are accepted only when `BEETLE_OIDC_API_AUDIENCE` is set on purpose and differs from the web client's ID (an ID token is issued to that client), and only access tokens: a `typ` other than `JWT` or `at+jwt`, or a `nonce`, `at_hash` or logout `events` claim, is refused.

Migration. SQLite 061 and PostgreSQL step 61 add `access_users`, `access_service_accounts`, `access_grants`, `access_sessions`, `access_tokens`, `access_seen_machines`, `access_audit` and `access_settings`, carry the `oidc_owner` row over as the Owner user and re-home the installation token as "Installation token (migrated)" owned by the Owner. The old tables stay unused. Rejected: Lab-issued service-account tokens (a second credential system to run, rotate and audit; the provider already does it), organisation-level roles (no need yet), and role caching (a stale grant is a security bug).

## 078. Remote agents dial out to the one backend

Amends 017, 018, 036, 061 and 077, and delivers the rest of roadmap R7 (23 December 2026). One backend owns the installation's data and drives many agents. Running several backends is not planned.

Connection. A remote agent dials the backend, so its host needs no inbound port. It parks a few authenticated TLS connections; the backend takes one per request and speaks the existing private runner HTTP on it, so the protocol, the journal, event custody, output collection and settlement do not change. The bundled agent keeps the private-network HTTP it had, and an installation without the link enabled has no new listener.

Trust. The link listener is TLS 1.3 only and off by default; its certificate is generated on first use (or supplied). An Owner or Admin creates a join token: single use, one hour, stored only as a digest, carrying the installation ID and the SHA-256 of the listener's public key, so the agent verifies the backend before it sends anything. The agent holds an Ed25519 key that it replaces every 30 days, and each connection signs a fresh nonce together with the TLS exporter value. Sessions are signed; there are no client certificates and no certificate authority to run. Revocation closes the agent's connections at once.

Ownership. An agent is bound at enrolment to its journal authority. The claim of a run writes that authority into the immutable execution record (006), and every later request about the run goes only there, so a vanished agent cannot cause a second execution. A queued run waits for an agent that is connected, not draining, has the required labels (the workspace's and the suite's; a suite narrows, never widens) and fits; the least loaded one wins. A remote agent holds 16 runs at most. Slots, CPU, memory, isolation and the organisation cap count per agent; "never two runs against one target" stays installation-wide.

Offline. A delivered run stays with its agent and takes its outcome when the agent returns. There is no automatic give-up, so a late result can never contradict a recorded one. Revoking the agent is how its unfinished runs are closed, as `errored` with `runtime_lost` (075).

One catalogue. Every agent runs the installation's engine catalogue with the same images, from the same container paths (`BEETLE_HOME`) and target network name (`BEETLE_INSTANCE`). Exports and live capacity changes stay on the bundled agent.

One release, many image IDs. A Docker image ID depends on the processor and the image store, so requiring the backend's IDs would refuse an arm64 host beside an amd64 one. The backend's ID stays the identity everywhere (offers, journals, results, comparison), and setup matches it to the host's own image by content digest: the ID and the registry digests that Docker verified. The agent swaps the two only at its Docker socket. Rejected: the index digest as the identity everywhere (source builds have none, and every stored run and installed identity would need a migration), matching by version number or tag (either can name other content), and taking a remote agent's word for its digests (the comparison is between the backend's own images and the host's).

Inputs. The backend sends a run's published inputs over the agent's own connection before it offers the run, only the files the agent does not hold, read from local disk or the S3 store (044) alike. An agent host therefore has no store key and needs no route to a store. A file goes in pieces of 512 KiB and continues where a cut one stopped, so a link of any speed will do; it is checked by SHA-256. Four agents are sent files at once, and one agent's turn starts no new piece after 5 s, so its events and cancellations wait about 15 s at most. The agent keeps a file while a run that has not copied it yet needs it, then until a day after it came.

Blast radius. What an agent sends affects its own runs only: a bad reply or evidence holds back that attempt, an unreachable or slow agent holds back its own items, and only the metadata store or local files failing stops a backend loop. A revoked agent is never asked again: what it held is left out of every count, and releases and deletions of its copies finish as written off. Agent hosts must still be trusted: any enrolled agent can attract unlabelled runs from every workspace by overstating its capacity, and sees the inputs of the runs it is given.

Storage is SQLite migration 064 and PostgreSQL step 64 (`agents`, `agent_requirements`, the two guards that count held executions, and the two that let revocation end a run without an output receipt). Rejected: a store key on every agent host (it reads every workspace's inputs), short-lived signed links (they expire while a run waits, and the host must reach the store), the backend dialling agents (every host would need an inbound port and its own certificate), mutual TLS with a private certificate authority (more to issue, rotate and revoke for the same identity) and several backends behind one database.

## 079. A personal token may carry "Can manage"

Amended by 081: separate permissions replace the one "Can manage" grant, and a token may manage agents.

Amends 059 and 077 (23 December 2026). An agent or script that prepares tests needs to create suites and set capacity, which no token could do.

The permission. A checkbox when a personal token is created, off by default, never added to an existing token; the upgrade leaves every token without it (SQLite 065, PostgreSQL step 65). With it a token may create and rename workspaces; create and edit suites and revisions; upload inputs; read and change installation settings, change organisation and workspace settings and agent labels, and change the runtime pool.

One list per operation. `contracts/src/api/token-operations.ts` names every operation and byte route in exactly one of three lists: any bearer, "Can manage" only, or never a token. Anything in neither of the first two is refused, so a new operation starts refused, and `npm run check:permissions` fails until it is listed. The check also refuses a token list that names a session, owner, access, token, audit, upgrade, storage check, retention, retirement, deletion or agent enrolment operation.

The owner's role still decides. The permission only widens what a token may ask for; the role and workspace grants of its owner are then checked on every request, as before. A Viewer's token with "Can manage" changes nothing.

Never a token: users, roles, grants, service accounts and sign-in settings; minting, reading and revoking tokens; the audit list; agents; upgrades and the storage check; retention previews and apply; deleting or retiring organisations, workspaces and runs. Also left to the browser: creating and renaming organisations, folders, renaming and deleting inputs, pins, notes, retry and cancelling an export. Provider (OIDC) tokens never carry the permission.

Attribution. An audit row made with a personal token keeps the token's ID and shows its current name. A token without the permission is refused with the code `forbidden` and the message "This token does not have the Can manage permission".

A retention policy is a setting, so such a token can change it. That deletes nothing: retention is applied only by a signed-in Owner or Admin from a preview.

Added with 080, after review: the check lists the forbidden operations by name, so moving one out of the refused list
fails; the audit row of a settings, agent label or capacity change carries what changed (not the administrator's name);
and with provider sign-in every start takes Can manage from each token the audit log does not show as made in a
signed-in session, because anyone on a loopback machine could have made it.

## 080. The MCP server is a client of the public API

Decision 082 adds browser sign-in: the bearer may also be a connection's access token.

MCP, a command line and any other client are API clients. Authentication, permissions, validation, rate limits and
audit happen in one place, the API.

- The backend serves `/mcp` (Streamable HTTP, revision 2026-07-28 and the earlier `initialize` handshake; no sessions,
  no streams). Every tool call is one or more `/api/v2` requests carrying the caller's own bearer unchanged. The layer
  holds no credential, has no fallback identity and never reads a cookie; without a bearer it answers 401.
- Requests go through the server's own HTTP pipeline in process, so every guard runs. Nothing from the request chooses
  where the bearer goes, and only `/api/v2/` paths are possible, so a call cannot loop back.
- It makes no permission decision. It hides the tools whose permission `getAccessMe` says the token lacks; the API's
  403 is what counts and is passed through with its field errors. What the API cannot say is added to the API.
- It imports only the API contracts and the shared caller (`@beetle/contracts/api/caller`); `check:architecture`
  holds that.
- Every changing tool requires a `requestId` from the caller, so a repeat is never a second change. A waiting call
  (`get_run` with a wait, `export_script`) stops when the client disconnects, and one token has at most 4.
- No MCP SDK: stateless tools-only JSON-RPC is small, and the SDK would add a large dependency tree to the backend.

## 081. A token has separate permissions

Amends 079 (23 December 2026). "Can manage" gave one script everything or nothing, and could not reach agents.

The permissions. `read` (always), `run` (Run tests), `edit` (Edit suites), `settings` (Change settings) and `agents`
(Manage agents). `contracts/src/api/token-operations.ts` puts every operation in one permission or in "never", and
`npm run check:permissions` holds that. A bearer has one permission set on its principal, whatever issued it; a
provider token has `read` and `run`, as before. A call needs the permission and the owner's current role and grants,
checked on every request; a missing set allows nothing.

Agents. A token with `agents` may list, add, change and revoke agents, for an Owner or Admin. Adding one answers with
its join token, so the reply is `no-store`, never logged, and audited with the token's ID. No MCP tool adds an agent.

Existing tokens keep what they had (SQLite 068, PostgreSQL step 68): `run` for all, `edit` and `settings` where "Can
manage" was on, `agents` for none. With provider sign-in, every start still takes all but `read` and `run` from each
token that was not made in a signed-in session (since schema 76 the token itself says so, decision 101).

Clients. `createAccessToken` takes `permissions`; `canManage: true` alone still means `edit` and `settings` as well.
`canManage` and `tokenCanManage` in replies now mean "may do more than read and run tests", which for every token made
before this is what they meant.

## 082. Browser sign-in for MCP

23 December 2026. A person connects a program to `/mcp` by signing in through the browser, with no token file. Lab is
the OAuth 2.1 authorization server of its own `/mcp`, and the person proves who they are with Lab's existing browser
session, from provider sign-in or local pairing. The provider needs no extra client or audience, permissions stay in
Lab, and access is listed and revoked in Lab. Lab takes no provider token here and passes none on.

What is offered. Protected resource metadata (RFC 9728) and server metadata (RFC 8414), dynamic client registration
(RFC 7591), the authorization code grant with S256 PKCE and refresh tokens, `resource` (RFC 8707) required at
`authorize`, and `iss` in the answer (RFC 9207). Public clients only. No scopes, no revocation endpoint, no other
grant. Client ID metadata documents are not offered, so Lab fetches no address a client gives.

Rules.

- Redirect addresses are `http` on loopback, matched exactly; `127.0.0.1` and `::1` may change port (RFC 8252).
  An unknown client or address is answered on Lab's own page, never by a redirect.
- Consent is a page in Lab that needs a click, sends CSRF proof and cannot be framed. Nothing is approved silently. It
  offers the permissions of 081, Read and Run tests ticked, and refuses one the role cannot use.
- A code works once, for 60 seconds, for its client, redirect address, resource and verifier; a second use revokes
  the connection.
- A caller without a credential makes Lab store nothing. A client id is the registration, and a waiting sign-in is the
  request the browser carries to the consent page, both signed with a key of the running process; every registration is its own
  client, even when two send the same values. A client is kept
  once a person connects it (at most 500); a restart forgets waiting sign-ins and clients nobody connected. Codes and
  answered requests, which only signed-in people create, are in memory and bounded. There is no rate limit on these
  calls: behind a proxy every caller can have one address, so a shared count let a stranger turn people away.
  Instead, the store lookups and token rotations anyone can ask for wait their turn, four at a time, so that they
  cannot fill the store's queue.
- An access token lasts an hour and is taken by the API only through the MCP server, which marks its in-process
  requests. A refresh token rotates on every use. For 30 seconds the one just used is answered with the same new
  pair, so that two refreshes at once, or a repeat after a lost reply, keep the connection; the pair is held in memory
  only for that. After that, or after a restart, using an old one revokes the connection. A connection lasts 90 days
  unless chosen, at most 365. Only digests are stored.
- A connection is a token with a client (SQLite 069, PostgreSQL step 69): the same lists, revocation, audit and checks
  of permission and role on every call. Disabling the user revokes it, as it revokes tokens; signing out of the
  browser does not. It cannot create tokens or connections. A new sign-in from the same client replaces the old one.

Two addresses. Everything a program calls is on `BEETLE_MCP_ORIGIN` (the external origin unless set); sign-in and
consent are on the external origin. Both come from configuration, never from the request's `Host`. Behind a proxy that
rewrites `Host` the backend cannot tell which address was used, so browser sign-in serves one address.

## 083. The person starting a run chooses its agent, and agents may be personal

Amends 078 (23 December 2026). A suite is shared, but each person tests a build on their own machine, and a label on the
workspace or suite sent everyone's runs to one place.

The choice. `createRun` takes `runOn`: any shared agent, a label or one agent. It is stored with the run and kept by a
retry. A suite's required label is only the default. A workspace's required label stays a rule for every run on a
shared agent.

Personal agents. An agent may have one owner. Only the owner's runs that name it go to it, with no exception for
administrators; no label attracts anything to it, and it takes no exports. A workspace's required label does not apply
to it: otherwise it would be useless in a labelled workspace, and an owner who could label it would get round the label
anyway. Instead a workspace has "Allow personal agents", changed with the right to change its settings. It is off in a
workspace created from 3.14.0 (it was on before; existing workspaces keep what they had).
Someone who may run tests adds and removes their own, at most 3 (32 in all, apart from the shared agents' places), in a browser session; a token never adds an agent for
this. The rule is checked when the run is created and again when it is claimed, in one place, which later protected
environments will use.

Queued runs that can no longer use their named personal agent stay queued and say so; none is moved or cancelled.

Same target. A target that certainly is the agent's own machine (loopback, localhost, Docker's host names) is
exclusive per agent, not per installation. Every other target, `.local` and dotless names included, keeps one run at a
time.

Audit. Every agent change says who made it, which agent and what changed, never the join token.

## 084. A run records profiles through routes on the service

A run can record a CPU profile and a memory profile: V8's from Node.js, pprof from Go. The suite names the paths,
each run chooses, and both are off unless chosen.

- The service runs its own profiler behind `<path>/start` and `<path>/stop`. Lab holds no inspector connection to the
  target and nothing is written on its disk. A recording ends by itself after the time the start call gives.
- The engine starts before the load and stops after it, before the cooldown readings. Every call has its own limit, and
  a failed or missing recording is reported with one reason and never changes the outcome.
- Each recording is an ordinary run file with its own size limit. Admission adds the chosen limits to the run's output
  limit and refuses, with both numbers, a run the ceiling or pool cannot hold. An over-limit file is dropped whole.
- The files come from the target, so only the chart worker's child parses them, with limits on bytes, nodes, samples
  and depth. The API serves a prepared summary. Downloads are the ordinary artifact route and permission.
- The summary holds the flame graph already pruned (1500 frames of 0.2% or more, no idle time), so the page never
  reads a profile. A comparison warns when its runs chose different recordings.
- The choice travels on the offer only when a run chose a recording. Older agents have other engine image pins and
  receive no work after the upgrade until they are updated.

A heap snapshot (added 23 December 2026) holds whatever the service has in memory, so it has stricter rules than the
two profiles. Where it may be taken is in 098. It is one `POST` after the cooldown, gzipped as it arrives and dropped over 32 MiB. Lab never parses it. Downloading needs what starting a run
needs. It goes when its run is deleted; deleting one file alone would change the output deletion ledger in both
databases, so it was not built.

Go (added 24 December 2026) uses the same routes and returns `runtime/pprof` files.

- The file says what it is: gzip is pprof, anything else is V8's JSON. Nobody declares a runtime, and the suite's
  `format` field stays as it was. The engine stores pprof under its own kinds (`cpu-profile-pprof`,
  `memory-profile-pprof`) so the download gets the `.pb.gz` name `go tool pprof` expects. No migration.
- The chart worker decodes `profile.proto` itself (no new dependency): only the fields Lab shows, unzipping stops at
  32 MiB, and strings, tables, stacks and the call tree are all bounded.
- CPU is the `cpu` value and memory `inuse_space`, so self and total agree with `go tool pprof -top`. Go cannot
  limit its heap profile to one recording: it shows all the heap in use at the end, and the page says so.
- Go has no heap snapshot that Lab takes; snapshots stay Node.js only.

The sampling defaults are CPU every 10 ms and memory every 32 KiB. On a small Node.js service the CPU cost per request was 79.5 µs with nothing recorded and 77.2 to 80.3 µs with either or both, which is within noise. Larger Node.js and Go services are measured in the profile guide. Source maps and recording several copies of a service are not built.

Not chosen: an inspector port on the target (network access to it is code execution), writing profiles to the
service's disk, and continuous profiling.

## 085. A running installation rides out a storage stall of about 25 s

Amends 042 and 044. A host whose disk stopped for about 5 s restarted the backend and the agent: the workers failed
after 5 s without progress, and a PostgreSQL statement failed the backend at 4.5 s. A restart does not make a disk
faster, and it interrupts the runs in hand.

- A running metadata or Journal worker fails after 30 s with work waiting and nothing finished (`STORAGE_STALL_MS`),
  not 5 s. A worker that exits or throws is still noticed at once; only one that hangs takes longer to be noticed.
- PostgreSQL statements and lock waits are limited to 25 s, not 4 s, so a stalled statement still fails before the
  worker's bound. The helper thread's 2 s heartbeat is counted in the caller's own waits, so a frozen process is not
  read as a dead helper.
- A PostgreSQL session idle inside a transaction is ended after 40 s (was 16 s, four statement timeouts), so a lost
  host does not hold the owner lock for long.
- An engine may wait 40 s idle for the agent to store an upload (was 10 s), so results that meet a stall are not
  lost. The token renewal that detects a lost agent is unchanged.
- Nothing is retried that was not before. A longer wait only lets an in-flight write report its own result, so fewer
  writes end with an unknown outcome.
- Startup keeps 5 s without progress (041): nothing is running yet, and the restart policy tries again.

Cost: requests that need the database wait for the stall to end (the queue still refuses past 32 with a retryable
503), `/healthz` stays 200 until the worker fails, and a hung worker is restarted 25 s later than before. A stall
longer than the bound ends as it did: the process exits and the next one recovers from durable state.

## 086. A copy that never matches ends the run as incomplete

A result file whose copy did not match the size or SHA-256 the agent sealed was fetched over and over, and its run
stayed `finalizing` for ever: the staged bytes could not go back, and finalisation asked for every file.

- A damaged copy is discarded and taken again from the first byte, three copies in all. The count is stored in the
  file's slot, so a restart does not start it again.
- A source file gone from the agent's readable output folder, or of another size, gets its own permanent reply,
  `source_damaged`, and is counted the same way. A missing or different folder and a failed read keep
  `source_unavailable`, which is not counted: they can pass. One missing file changes the folder's times, so the other
  files are then read from the same folder (same device and inode) without comparing its times; each file keeps its own
  checks and its SHA-256.
- An agent from before 71 answers `source_unavailable` for these files, and its run waits until the agent is updated.
- After the third, the file is `damaged`: nothing of it is kept or published. The other files are published, and a run
  that would have finished is errored, inconclusive, `artifact_incomplete`. It never passes or fails its thresholds.
- Only content or size that does not match, and a file that is gone, count. An unreachable agent or store, and a file
  the agent refuses for any other reason, are retried without limit as before: waiting can still deliver them.
- Such a run could not be cancelled or deleted, and would have refused the upgrade that fixes it. So an upgrade from
  before schema 71 carries a `finalizing` run that is only waiting for its files across, as it does input uploads. A
  resumed upgrade goes by the schema it started from, since it may already have migrated. A store move, a recovery
  backup and an upgrade from 71 on still refuse such a run.
- Metadata schema 71 changes the slot guard, the finalisation view and the deletion guard. It adds no table or column.

Not chosen: publishing a damaged file marked as such, retrying until an operator acts (the run cannot be deleted
while it is finalizing), and dropping the whole run's files for one bad copy.

## 087. Environments

Amends 036, 050, 077, 079 and 083 (24 December 2026). The same test run against someone's own machine, a shared stage
and production needed copies of a suite that drifted apart, and nothing stopped a copy from pointing at production.

- A suite is written once with `${NAME}` variables. Environments belong to the organisation and have a fixed type
  (`local`, `stage`, `prod`) whose rules no value can change. Values are `.env` text at the organisation, workspace and
  suite, and per person in `local` only; the narrower level wins. Values are not secret; a secret is a reference.
- A revision may carry an `environments` part: which environments it runs in, its values there, and `only`, which
  limits requests, scenarios, target sampling or recordings to some of them. In a suite that supports a `prod`
  environment every request that is not a GET needs `only`.
- One pure function resolves a revision for an environment. Saving, preview, runs and export use it. Nothing falls
  back: a missing value, file or secret refuses the run and names it.
- A run stores the resolved configuration, the environment and each value with its level. Every reader of a finished
  run uses those, never the revision.
- A prod environment's addresses are refused in any run that is not in a prod environment, suites without
  environments included. A URL protects its scheme, host and port; a value `host:port` that host and port; a bare IPv4
  address, or a dotted name whose last label is letters, that host on every port. Read from the organisation's values,
  the run's own workspace's and its own suite's, never from another workspace's.
- A value still to come does not excuse the rest: identifiers, fields, list sizes and lengths are checked on save and
  on every resolution, and a stored suite that fails is answered as invalid, never as a storage fault.
- A filled configuration is held to the 1 MiB of a saved one, counted while it is filled, and one save fills at most
  8 MiB across its environments.
- `prod`, and `stage` with confirmation, are protected: only a signed-in person runs or changes them, with the digest of
  the preview. `adminsOnly` holds for every caller. A permission that lets a personal token run them is not built yet.
- Prod never runs on a personal agent, and stage only when an administrator allowed it; the rule is checked when a run
  is created and again when it is claimed. A `local` run must name an agent or a label (amends 083).
- A retry copies the stored configuration, except in `local`, where it resolves again with the values and agent of the
  person retrying (amends 050). The environment's limits of today apply to both. Sizing uses the last runs of the same suite and environment (amends 036).
- Metadata schema 72 adds the environment tables and the run's and export's environment. Suites without environments
  keep their digests and behave as before. The engine, agent and runner protocol are unchanged.

A suite's values need only membership in the browser and "Edit suites" for a token, and they override organisation and
workspace values. So any Member, or such a token, can remove a prod address that only a suite supplies, and with it the
refusal; prod addresses belong at organisation level. Environments are guard rails, not access control: an exported
script and other tools are outside them.

Not chosen: environments per workspace or suite, a default environment, a fallback to another level or environment,
throttling during a run, and resolving values in the web app, MCP server or command line.

## 088. Secrets of an environment

Amends 050, 078, 083 and 087 (24 December 2026). A suite could name a secret, but only an agent configured by hand
could answer it, so a team sharing remote agents had no way to give a run a token.

- An environment holds secrets beside its values: set, replaced and deleted, never read back by any API, tool, page,
  export or log. Owners and Admins set them for the organisation and a workspace (the workspace's wins); a person sets
  their own for `local` environments. A suite cannot set or override one.
- One name has one answer. A personal secret beside a shared secret or reference, a stored secret beside a reference,
  or a secret named like an ordinary value refuses the run and says which to change. Nothing is chosen silently.
- A value is sealed with AES-256-GCM, a fresh nonce per write, bound to its organisation, environment, level, owner,
  name and destination, and carries the identifier of its key. The key is a file outside the database:
  `secrets.key` in the backend's data directory, made at the first secret, or the file `BEETLE_SECRETS_KEY_FILE`
  names, which Lab never makes. A missing or unusable key stops secrets only.
- Each secret names one destination (scheme, host, port). A run for another address does not start, and the runtime
  refuses a request that used the secret and goes elsewhere or sets `Host`. Redirects stay off.
- A value with a control character is refused in a header before load starts, never trimmed.
- A secret goes into a header or a body, never a path or query. Suites write it `{{secret.NAME}}`, as before;
  `${NAME}` stays the form for values, which are not secret.
- The backend sends an attempt's secrets to the agent that claimed it, over the authenticated connection, before the
  offer and again while the attempt is only offered. The offer, run configuration, journals, object store and
  container specification hold names, never values. An agent keeps them in memory, stages one file each and removes
  them when the attempt no longer runs.
- A retry of a stage or prod run uses the value the secret has now, at the same destination; a deleted or moved
  secret refuses it.
- Only agents that run engines on their own Docker daemon are given secrets; ECS and Kubernetes engines fetch their
  files over plain HTTP, so such a run is refused, as is one on an older agent.
- The audit log records who set, replaced or deleted a secret and which runs used it, by name.
- The MCP server lists and deletes secrets but cannot set one: the value would pass through the chat.
- Metadata schema 73.

Secret bindings in an agent's own configuration keep working: a suite reference that names their provider is answered
by the agent as before. The provider name `lab` is now reserved.

Not chosen: an external secret manager, a key per agent, redaction of k6 logs, secrets for a suite without
environments, and login steps.

## 089. A suite as YAML

(24 December 2026) JSON is hard to write by hand and does not sit well in a repository, and the environments part is
kept apart from the configuration it limits.

- The suite editor shows the whole suite as one YAML 1.2 (core schema) document: the configuration, `environments` by
  name with each one's values as `.env` text, and `only` beside the request, scenario, sampling or recording it limits.
- The web app converts it, in one place. The API, MCP server and storage keep JSON and environment identifiers.
- Only the meaning is stored, so comments and layout are lost; the editor says so before they are.
- Nothing is read two ways: anchors, aliases, tags, repeated keys, further documents and unknown fields are refused,
  as is a number whose text reading it would change.

Not chosen: storing the text beside the revision, YAML in the API, and keeping anchors.

## 090. A run may last 35 minutes, for a 30-minute load

(24 December 2026) Five minutes is too short to see a service settle, grow or leak.

- A run may take up to 35 minutes: a 30-minute load plan with its readiness, graceful stop and cooldown. One that names no time gets 5, or what its load plan needs (decision 036).
- Two limits bound a run's time, the server's per-run ceiling and the agent's maximum, and each bounds its output too.
  The engine follows the run's own time and output while it loads; its manifest's execute figures no longer apply.
- New installations allow 35 minutes. An existing one keeps its limits (decision 031) until the operator sets
  `BEETLE_MAX_RUN_TIME`; ordinary setup then raises them once, only upwards, as an offline capacity change. Over
  unfinished work it changes nothing and stops. After an upgrade in the same deploy the previous release cannot come
  back, so there a raise that leaves nothing pending, for whatever reason, is reported and the services start with the
  old limit. A removed agent container counts as stopped: the startup leases still exclude a running agent.

Not chosen: raising installed limits during an upgrade, which changes what an operator never asked to change.

## 091. One chart and table for every endpoint

Extends 014, 065 and 076 (24 December 2026). Only the first six requests of a suite were followed during a run, and
the recorded chart had run totals only.

- A compact endpoint part travels beside the 20 selected series, not as more series: one text of rows per window and one
  of totals, so 64 endpoints add one value to a history's JSON nodes, not hundreds. The selection still comes from the
  compiled suite (014): the approval holds the request count, and the agent refuses a row outside it.
- An agent sends the part only to a backend that asks for it with a header. An engine and its agent are one release.
- The interim history keeps the part in each window's existing row (no migration), and the newest totals once.
- A finished run's chart is built on request by the chart worker from the metric archive, as profiles are (084), and
  is not stored. A stopped run's rebuilt history holds the part already.
- Where the chart history ended early (092), the chart marks the end and its table says it covers the recorded part;
  the run's totals per endpoint are shown beside it.
- The chart draws every endpoint that has requests, or the one chosen; drawing 64 lines of 900 points was measured and
  stays usable. A line's colour and dash follow the request's place in the suite; colours repeat, so hover, choosing a
  name and the table identify a line.

Not chosen: more than 20 full series (frame and history size), percentiles averaged across windows, and storing a
finished run's endpoint chart in the database.

## 092. A full chart history ends, and the run goes on

(24 December 2026) A long test over many endpoints can write more per-second history than a reader takes. Stopping the
test there, or refusing to start it, loses the measurement to keep the chart. This replaces the earlier promise that a
run's history is never cut, and the refusal in 036 of a start whose history would not fit.

- The first second that does not fit ends the per-second history. Load, totals, thresholds, k6 percentiles and pass/fail
  carry on to the end and stay exact.
- What is kept is a whole prefix, and the result, the page, comparisons and every read say at which minute it ends. A
  reader that does not know the marker refuses the document rather than taking it for complete.
- No start is refused for the size of its history; the start dialog and the run say about which minute it is expected
  to fill. Every other full output still stops the run.

Not chosen: refusing such a plan before the start, which forbids long tests of many endpoints; wider windows or a more
compact encoding, which change what every chart and reader expects and can follow on their own.

## 093. Chart history is gzipped second by second

(25 December 2026) A 30-minute test of 20 endpoints at 100 requests a second filled its chart history at about minute 7.5.

- The engine gzips each one-second window on its own. The 31 MiB share, a reader's 32 MiB and the hash all count
  stored bytes, and the index points at each stored window.
- The data file says version 2. Earlier archives stay readable for good, and an earlier reader refuses version 2.
- A reader inflates one window at a time, at most 1 MiB, and at most 256 MiB from one file, where the engine ends the
  history too. What still does not fit is cut as in 092.

Not chosen: gzip members of several seconds, about a third smaller on 30-minute runs of few endpoints, which hold back
the latest seconds from the prefix a live frame and a killed run rely on; a compact encoding, which every reader would
have to learn.

## 094. Protected runs by a service account

Amends 059, 077, 079 and 087 (25 December 2026). Suites, their prod part included, are mostly written by AI agents over
a token, so who or what saved a revision cannot decide whether it may run: **a run is never refused because of who
saved the revision.** What is decided instead is which machine may send traffic to a protected environment.

- A registered service account (077) may run the protected environments an Owner or Admin chose for it, in a browser
  session; never a bearer. The list is empty by default and for existing accounts, and an environment added later is
  not on it. This replaces the plan's personal token with a "run protected environments" permission. Personal tokens,
  MCP sign-in connections, a person's provider token and unregistered callers stay refused.
- The storage worker checks registration, enablement and the list in the run's own transaction, and again when the
  queued run is claimed. It does not count the account as a person: changing environments, workspace values and secrets
  stays refused to every bearer, and so does retry.
- The run needs `expectedDigest`, the workspace grant, `adminsOnly`, the environment's limits, the prod-address rule
  and no personal agent, as for anyone.
- Taking an environment off the list cancels the account's unfinished runs there; disabling or deleting the account
  cancels its unfinished protected runs, and losing the Member role on a workspace cancels those in that workspace. A
  queued run whose environment became `adminsOnly` is cancelled when it is claimed.
- An environment that stops being protected, or is archived, leaves every account's list in the same transaction, with
  an audit row for each account (added in 3.22.0). Before, the entry stayed unseen and the permission came back when the
  environment was protected again. Now an Owner or installation Admin must allow the account again. Unprotecting
  or archiving does not itself cancel a run of an account, queued or running. A queued one starts if the environment is
  still unprotected when it is claimed, and is cancelled if it was protected again and the account not allowed again. A
  running one goes on; but if the environment is protected again, or was archived while protected, a later change to the account, such as saving its list,
  its role or disabling it, can cancel it, since the environment is not on the list then. A queued run of an archived protected
  environment is cancelled when it is claimed. Metadata schema 76 clears the entries left from before.
- A person's queued and running runs are not checked again when their role is lowered or taken away (unchanged).
- At most one unfinished run started by service accounts per protected environment. People are not limited.
- Starting such a run, cancelling one that lost its permission, and changing a list write audit rows in the same
  transaction. A change of the list names the list it was made from, so an old page cannot bring an environment back.
- Metadata schema 74.

Accepted risk: anyone who can edit suites, an agent with an edit token included, decides what an allowed pipeline sends
to that environment. A revision supplies its suite values, which override the organisation's and the workspace's, the
target included. The environment's rate and duration limits cap it, and only where they are set. Stored secrets still
go only to their one destination.

Not chosen: a token permission for protected runs, refusing revisions saved by a token, a second person's approval, and
requiring limits before an account may be allowed.

## 095. Combining copied suites

Amends 079 and 087 (25 December 2026). Before environments, people copied a suite once per environment. Step 4 of the
plan turns the copies into one.

- One read-only operation proposes the result and stores nothing. Saving uses `createSuiteRevision` or `createSuite`,
  with the usual version check, so there is no second write path and no metadata schema change.
- A difference becomes a variable where one may go, and otherwise separate entries limited with `only`. What neither
  expresses is reported; nothing is dropped, averaged or guessed, an ambiguous match included.
- A proposal is returned only if the resolver gives each environment its copy's configuration back.
- The copies and their runs are never changed. There is no operation that deletes one suite, and none is added here.
- A secret stays a name. Each environment must already hold the copy's reference; combining never writes one.

Not chosen: saving and archiving the copies in one operation, merging run history into the combined suite, combining
into a suite that already has environments, and weakening the proof to accept copies that merely look alike.

## 096. Deleting one suite

Amends 095 (25 December 2026). Combining copies leaves the old ones, and only a whole workspace could be removed.

- A Member deletes one suite in the browser after typing its name. No token may, as with folders and input files.
- A suite that any run or script export refers to is refused. A run shows what it was made from, so deleting a suite
  never removes or empties a result. Delete the runs first, or let retention do it.
- Revisions stay immutable. A permanent row of `suite_deletions`, written first in the same transaction, is what lets a
  suite's revisions, run counts and input pins go; every other suite's stay fixed by the same triggers.
- Input files stay in the workspace.
- Metadata schema 75.

Not chosen: archiving a suite, deleting its runs with it, and removing its exports. Exports have no removal yet, so a
suite that was exported cannot be deleted.

## 097. The endpoint chart of a cut history is kept with the result

Amends 091 and 092 (25 December 2026). The chart of every endpoint is rebuilt from the per-second history, so a run
that filled its history lost the end of this chart too, although its figures are a small part of what was cut.

- The engine adds up every endpoint second by second beside the history. Only when the history was cut does it write the
  result, one gzipped file of kind `endpoint-chart`: at most 900 windows spread over the whole run, and totals over all of
  them. It is the reply the chart worker builds from a complete history, so both read alike.
- The file goes into what the summary, numeric, report and log files left of their own reservations. No run gets less
  history for it and no output limit changes. If little is left it has fewer windows, and if nothing useful fits there is
  no copy and the chart ends with the history, as before.
- A complete history has no copy: nothing changes for such a run.
- The backend reads the copy itself, and checks every row. The engine wrote it, unlike a profile, which comes from the
  target.
- A copy that cannot be made or written is left out; it never costs a run its result.
- `getRunEndpointChart` marks such a reply `coversWholeRun`. The other charts and comparisons still end where the history
  does.
- No metadata schema change. An older backend stores the file as one more artifact and draws the recorded part; a newer
  one does the same for a result without the file.

Not chosen: a share of its own, which would cut the history of runs that fit today; keeping every window, about 3.7 MB
for 35 minutes of 64 endpoints, of which a page draws 900; and a copy for a stopped run that sealed no result, whose
chart is rebuilt from the files the agent holds.

## 098. Heap snapshots by environment type

Amends 084 and 087 (25 December 2026). A snapshot was taken only from a target that certainly is on the agent's own
machine, which left out a shared stage and let through a `prod` environment whose address is local to its agent.

- A run in a `local` or `stage` environment may take a heap snapshot, wherever the target is. A `stage` that asks for
  confirmation may too: its preview and typed name still apply.
- A run in a `prod` environment never takes one, whoever starts it and whatever its address is.
- A suite without environments keeps the earlier rule, since nobody said what its target is.
- The type is the stored environment's and is fixed when it is created. No request states it, and the offer does not
  carry it: the backend decides before an agent gets the run, so agents and engines are unchanged.
- One rule, on `@beetle/contracts/recordings` and the stored addresses, serves creation, retry and preview. The preview
  says in `snapshotRefusal` whether a snapshot may be taken, whether or not one is asked for, and the page offers it by
  that; a suite without environments has no preview and the page asks the shared part itself. A queued run from an earlier
  version is asked again when it is claimed.
- A snapshot is also refused from a host that a `prod` environment names, whatever the scheme or port. The addresses are
  those of the prod-address rule: the organization's, this workspace's and this suite's. On the agent's own machine only
  the address itself counts, since many services share it.

Accepted risk: a production service that no `prod` environment names in the organization, this workspace or this suite
gives a snapshot when it is registered as `stage`. Register production first, best at the organization. Addresses are
read when the run is created, not again while it waits.

Not chosen: leaving out every protected environment, which would exclude a stage only because it asks for confirmation.

## 099. Who may download a heap snapshot

Amends 084 and 098 (25 December 2026). Any Member, and any token that may run tests, could download a snapshot, also one
from an environment only an Owner or Admin may run, and nothing recorded it.

- A snapshot of a run in an `adminsOnly` environment is downloaded by an Owner or Admin only, a token of theirs with the
  Run tests permission included. The environment counts as such when it is now, or was at the version the run used, so
  a file of an admins-only run stays closed when the environment is opened. A run made while it was open follows the
  setting: closed with it, and open again with it. Elsewhere it needs the Member role and, of a token, Run tests, as
  before; the list of protected environments of a service account is not asked.
- Each download is one audit row, `run.snapshot_download`: who, the token, the run, the environment, and the bytes asked
  for. A request for a part of the file is a download too.
- The row is written before the first byte is sent, and without it nothing is sent. It says the file was asked for and
  allowed, not that it arrived whole. A refused request writes no row.
- A restored copy is read-only and cannot record, so it serves no snapshot.
- `getRunProfiles` says `adminsOnly` on a stored snapshot, so the page can explain instead of offering a link that fails.

Not chosen: refusing tokens altogether, since a token acts for its owner and the row names it.

## 100. Roles on an organisation

Amends 077, 083, 094 and 099 (25 December 2026). A role could only be given one workspace at a time, "Viewer in every
workspace" was the only wider choice, and whoever should run one organisation had to be made Admin of everything.

- Four roles, each with what the one before it may do. **Viewer** reads. **Executor** starts, cancels, retries and
  exports runs, and connects a personal agent. **Editor** changes suites, inputs, folders, notes and pins, and deletes a
  suite, as Member did. **Admin** deletes runs, the
  preview of it included, and manages one organisation: its members, workspaces, environments, secrets, workspace values,
  required agent labels, personal agents, settings, retention and overview, and its admins-only environments.
- A role is held on an organisation, where it reaches every workspace, later ones too, or on one workspace. A workspace
  gives at most Editor. Where both apply the higher counts, so a workspace adds to the organisation's role and never
  takes from it. The Owner and installation Admins stay above all of this and need no such role.
- Only the Owner or an installation Admin gives, changes or takes away an organisation's Admin role. An organisation's
  Admin changes everyone else in it, and neither itself nor another Admin.
- Still the Owner's and installation Admins' alone: creating and deleting organisations, an organisation's address
  (unique in the installation, so trying one would tell whether another organisation has it), an organisation's share of the
  capacity, installation settings, shared agents, storage, upgrades, the audit list, everybody's tokens, disabling
  people, and registering service accounts with the protected environments they may run.
- Lab sends no invitations and keeps no list of invited emails: the identity provider already decides who may sign in,
  and a second list in each product would only repeat it. Whoever signs in has no access until given a role. The Owner
  and installation Admins see them under Users as "No access yet". An organisation's Admin sees only its own members and
  adds a person by their exact verified email; unknown, ambiguous, disabled and installation-wide people all get the
  same `not_found`. The answer still tells that Admin whether an email can be added.
- An email matches only the address the person's last sign-in verified, A to Z in either case. A later sign-in without a
  verified address ends the match; the old one is still shown. A role the Admin may not give is refused before the email
  is looked up.
- At most 8 cleanup batches (previews, and pages being removed or removed in the last 15 minutes) are kept in the
  installation. An organisation's own people hold at most 4, a second only while 4 more stay free, and never the last,
  which is for the Owner and installation Admins; they are not limited but by the 8.
- A change names only the roles that change, at most 100 workspaces at a time, so a cut or stale list never takes a role
  away.
- A service account may be Viewer, Executor or Editor, never Admin. An organisation's Admin changes one that already has
  a role there; only an installation administrator gives it the first. A protected run (094) needs Executor or higher in
  its workspace, whichever role gives it, and losing that cancels the account's unfinished protected runs.
- Roles are read on each request and become one role for each workspace, at most 5000; past that a workspace stays
  hidden. Routes and the store check separately who may change whom.
- A token still does only what its permissions and its owner's roles allow in that place, so "Change settings" of an
  organisation's Admin reaches that organisation and nothing else. No token reads or changes members.
- "Default role for new users" is gone. Metadata schema 76 turns each Member into Editor. Where the default was Viewer,
  everyone but the Owner and installation Admins gets Viewer on every organisation there is, which is what they could see;
  a higher workspace role still counts. People who sign in later, and organisations made later, start with nothing.

Not chosen: an Admin of one workspace, since environments and members belong to the organisation; and a role that lowers
the organisation's in one workspace, since "who can see this" would then need two lists to answer.

## 101. How long the audit list is kept

Amends 077 and 081 (25 December 2026). Nothing ever left the audit list, so it only grew.

- One installation setting, `auditRetentionDays`: 7 to 3650 days, 7 unless chosen, for new and existing installations
  alike. At least a week, so that a change made just before a weekend or a short absence can still be looked up.
- Only the Owner or an installation Admin changes it, in a browser session. A token with "Change settings" may change
  the other installation settings but not this one: a shorter time erases the record of what a token did. The route
  refuses it, and so does the store. The change is an audit entry with the old and the new number.
- The backend removes older entries by itself, 500 at a time, one second apart while more are due and hourly otherwise.
  An index on the entry's time finds them. A pass that removed something writes one log line with the count, not an
  audit entry. A restored backup changes nothing, so there the list stays as it was.
- Age counts from the last entry written when the clock is past it, so a clock that jumps ahead removes nothing by
  itself. Something recorded while the clock is ahead moves that point, so this limits the harm and does not rule it
  out. On an installation where nothing is recorded, entries stay a little longer.
- Entries go for good, without a preview: unlike run retention there is nothing to choose between.
- One rule read old entries: at a start with provider sign-in, a token keeps more than Read and Run tests only if it was
  made in a signed-in session. Schema 76 keeps that on the token (`session_made`), taken from the entries that exist.

Not chosen: keeping entries of some actions longer, and removing by count, which a busy script could use to push out
what somebody else did.

## 102. Agents may dial the web address

Amends 078 (25 December 2026). The agent listener needs its own published port, and behind a tunnel or proxy that
serves web addresses, a second address.

- `https://host/agent` is an address agents may dial: a WebSocket on the public web server, one path for all agents.
  The link runs inside it unchanged, so the TLS stays end to end between agent and backend, and the pin, not the outer
  certificate, is what the agent trusts. The proxy in between sees ciphertext.
- The web address in `BEETLE_AGENT_LINK_URL` turns it on; no agent port is then needed. With the port set too, both
  are served, which is how agents move over. They keep their keys and do not join again.
- The unproven-connection limits are 192 in all and 128 per source (from 128 and 16), since a proxy gives every agent
  one source, and an agent dials two connections at a time. A stranger reaches `/agent` with no more than the web
  address, so an upgraded connection may send 32 KiB before it has proved itself and is dropped without a closing
  handshake, and only 256 connections may be waiting to finish their first request.
- With the link not on the web address the public server answers upgrade offers as it did before.

Not chosen: a path or a host name per agent (the key already names it), and speaking the runner protocol over the
proxy's own TLS (the proxy would see it, and the pin and channel binding would be gone).

## 103. A remote agent is polled over one connection

Amends 078 (25 December 2026). The backend asks every agent what it can take about four times a second, less the
time the answer takes, and an observation expires within a second, so it cannot ask less often. One connection per
request made an idle remote agent open a few connections a second, each with a TLS handshake and a signed hello.

- Capabilities and attempt snapshots, the two reads repeated all the time, share one HTTP keep-alive connection per
  remote agent, one at a time. A read that finds it in use takes its own connection; nothing waits.
- Every other request still takes its own connection, and no mutation is ever sent on a connection that carried
  another request. A read that fails with nothing received on a reused connection goes once more, on a new one,
  within the same deadline.
- A failed, cancelled, timed-out or oversized reply ends the connection. It is replaced after four to six minutes.
- The bundled agent is unchanged: it is on the backend's own network and a connection there costs little.

Not chosen: asking less often (a queued run would start later or find the observation expired), and HTTP/2 or a
protocol of the link's own over one connection (both sides would change, and one stuck reply would hold the rest).
