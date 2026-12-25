# Storage

Application metadata, the agent journal and installation files have separate
owners. The backend metadata worker (`app/src/adapters/outbound/sqlite/`) owns
application state; the agent journal owns execution evidence; neither opens the
other's database. The administrator browser session persists through the
metadata worker.

## Identities and pins

- Organisation, workspace, folder, suite, revision, run, attempt and artifact IDs
  are opaque UUIDs. Hierarchy rules belong to the settings and namespace domain
  (`app/src/domain/namespaces/`, `app/src/domain/settings/`).
- A suite revision is immutable: schema version, engine, redacted configuration,
  input manifest and content digest. Revisions never change in place; indexed
  revision pins serialize with deletion.
- A run pins its revision, engine image digest, settings snapshot and effective
  budget at creation.
- Secrets are identified by opaque reference and version, never by a plaintext
  hash; only non-secret inputs are digested.

## Lifecycle

States are the closed enums in `contracts/src/generated/common.ts`.

| Object  | States                                                                                    | Transition owner                                |
| ------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Run     | `queued`, `dispatching`, `active`, `finalizing`, `finished`, `cancelled`, `errored`       | application use cases and metadata transactions |
| Attempt | `offered`, `admitted`, `preparing`, `running`, `stopping`, `collecting`, `exited`, `lost` | agent evidence; application mirrors             |
| Outcome | `pending`, `passed`, `failed`, `inconclusive`                                             | result validation and output finalization       |

| Invariant                                                                                                                                                                                                         | Enforced by                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Attempt observations only move forward: `stopping` → `stopping`/`lost`/`exited`; `lost` → `lost`/`exited`; `exited` is final; phases never regress; result, export result and exit evidence never change once set | `app/src/domain/attempt-observation/sequence.ts` |
| `finished` carries `passed`, `failed` or `inconclusive`; `cancelled` and `errored` carry `inconclusive`; non-terminal runs carry `pending`                                                                        | `contracts/src/api/overview.ts`                  |
| Terminal runs never return to active; no automatic second attempt or target-load retry exists                                                                                                                     | metadata run transitions, runner delivery        |
| A persisted cancel produces `cancelled` unless stronger stop evidence applies; a later cancel returns the existing result                                                                                         | output finalization trigger                      |

Outcome rules: an ordinary k6 run fails on a failed threshold or required
assertion. Invalid configuration, startup failure, OOM or timeout is an execution
error with an inconclusive outcome. A discovery run may pass by reaching its
named expected-abort rule; unrelated failures still fail, and exhausting the
range without reaching it is inconclusive. Cancellation is neither pass nor fail.
Missing data stays unknown, never zero.

## Metadata worker

| Setting         | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection      | one worker, one exclusive WAL SQLite connection (`metadata.sqlite`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Pragmas         | `synchronous=FULL`, `foreign_keys=ON`, cache 2 MiB, busy timeout 100 ms, `locking_mode=EXCLUSIVE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Queue           | default 32, maximum 64 including in-flight work; close keeps one slot. At most two large originals (suites, run result/events/artifact reads, Offers, event batches, output sources); post-run producers (delivery, event ingest, output and export custody, stopped-history finalization) hold one of them at most, so they never refuse a read alone. A refusal is a retryable `queue_full`; producers skip that turn and retry on the next (`input.ts` `largeLane`). Reads of suites, revisions, run results, configurations, events and files, and of exports, wait for a place in the order they came, at most 48 at once and each for at most 3 s (`place-wait.ts`); the live chart history does not                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Worker heap     | ≤ 128 MiB                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Startup / stall | startup fails after 5 s without open or migration progress ([decision 041](../../decisions.md#041-startup-and-migrations-fail-on-5-s-without-progress)), then 30 s without a completed reply ([decision 085](../../decisions.md#085-a-running-installation-rides-out-a-storage-stall-of-about-25-s))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Schema          | `user_version` 61 (045: header may hold an advisory `admissionWait` only while offered; 046: `attempt_targets` keeps each attempt's k6 target for dispatch, decision 036; 047: only the settlement purge of its own Run may delete a run note and its postings; 048: the stored browser session keeps only its cookie's SHA-256 digest; 049: `event_closures` closes a blocked event log, decision 055; 050: a retired workspace's inputs may reach `deleting` past revision and export pins, decision 056; 051: `output_copy_releases`, [copy release](copy-release.md), decision 057; 052: `oidc_owner`, decision 058; 053: `automation_token` keeps only the token's SHA-256 digest, decision 059; 054: `attempt_set_asides`, [set-aside attempts](set-aside.md), decision 064; 055: the advisory `admissionWait` may be `cpu_unavailable`, decision 066; 057: `attempt_set_aside_clearances`, a marker is deleted only beside its clearance, decision 064; 058: `execution_stopped_chart_jobs`, one job per stopped attempt, cascading with it, [chart worker](chart-worker.md), decision 065; 059: a run may close as `runtime_lost`, decision 075; 060: `execution_live_history` and `execution_live_windows`, the interim history of a run that is still going, cascading with its attempt, [active history](active-history.md#interim-history), decision 076; 061: the access tables `access_users`, `access_service_accounts`, `access_grants`, `access_sessions`, `access_tokens`, `access_seen_machines`, `access_audit` and `access_settings`, decision 077); a newer database refuses with `schema_newer` |

- A bound PostgreSQL store ([external stores](external-stores.md#metadata-store)) replaces the SQLite connection inside the same worker, through a helper thread (`app/src/adapters/outbound/postgres/CONTEXT.md`).
- No adapter opens a connection outside the worker. Write transactions are short:
  no HTTP, file publication or engine call happens inside one.
- Migrations are transactional and ordered (`migration0NN.ts`); applied
  migrations never change. A storage change reserves a new migration number.
  Each step commits on its own, in the metadata and Journal databases alike, and
  the worker reports progress after the open, the lock, the WAL switch and each step (decision 041).
- Unknown outcomes never trigger an automatic mutation retry. Close drains
  admitted FIFO work and waits for worker termination.
- A fatal worker failure fences commands, reports bounded codes and shuts the process down;
  it exits 1 after cleanup or at its 10-second deadline, and journal recovery resolves
  uncertain work after restart without retrying writes. Backend and agent
  `GET`/`HEAD /healthz` on the private listeners return 200 only while the storage owner is ready, else
  503, with no user data; Compose restarts on exit (`unless-stopped`), not on a failed probe.
- Storage latency is diagnostics only and changes no failure decision. The Journal and
  metadata workers time every operation on the main thread, from dispatch (or the previous
  completion while the worker is busy) to its reply, the clock the 30 s watchdog uses, and
  keep p50, p99, max and the slowest operation kind over the last five minutes (newest 1024;
  `storage-latency.ts`). An operation over 1 s logs
  `{"component","event":"storage_slow","operation","ms","p99Ms"}`, at most once a minute
  per worker. `worker_failed` adds `lastCompletedAgoMs` (null before the first completion)
  and `p99Ms`. Both `/healthz` replies add `storageLatency: {p99Ms}` (null with no recent
  operation) without changing 200/503; the agent's adds `sensors` ([resources](resources.md#observation-provenance)).
- Installation status adds `storageLatency.metadata` (`samples`, `p50Ms`, `p99Ms`, `maxMs`) for the
  backend worker; it names no operations and never changes agent state or admission. From a p99 of
  500 ms the app shows "Storage is slow (p99 N ms)" on Engines and Settings / Capacity. Journal
  latency stays in the agent's logs and `/healthz`; the capabilities frame does not carry it.
- The agent's `/healthz` also returns 503 with a fixed `capabilities` reason (for example
  `timeout_guard_clock`) after 120 s without published capabilities; after 30 s it logs
  `capabilities_unavailable`, then `capabilities_restored`, and each survived wall-clock rollback
  logs `clock_rollback` (`bootstrap/capability-health.ts`).
- File I/O outside the databases reports a stall through health and never exits for it
  ([decision 042](../../decisions.md#042-slow-and-stalling-storage)). Each native file operation, `fstat` of an open file included, is timed
  from issue to return against its owner's no-progress bound: output publication 300 s, deletion 30 s, history indexing 45 s, upload
  staging 30 s (`custody/stalls.ts`); agent staging 30 s and collection reads their own deadline
  (`storage-stall/`; time queued for a paced thread, `io-pacing/`, does not count). Past it, `/healthz` returns 503 with `stall: storage_stalled` and logs
  `storage_stalled` once (fixed `owner`, `forMs`), then `storage_stall_cleared`. Nothing is cancelled,
  released or retried. Output jobs, deletion and history turns measure their bound since the last
  returned operation; a turn that still expires restarts from durable metadata, not as a failure.
- A stall refuses new work until the operation returns (`bootstrap/storage-admission.ts`):
  `/health/ready` is 503 `not_ready`, reason `storage_stalled` (a fence's `upgrade_pending` wins);
  status adds `storageStall`; `createRun`, `retryRun`, `createExport`, `createRunExport`, `createInput` and
  `applyWorkspaceRetention` get the retryable 503 `storage_stalled` from the upgrade fence's
  `onRequest` hook, before the body, writing nothing. Reads, cancellation, staging uploads, upgrade
  controls, metadata-only changes and admitted work go on. A stalled agent defers new offers with
  429 `budget_unavailable`, retry `transport`, before preflight; the run stays queued (release `storage-stall`, both sides).
- The backend's agent runtime (capacity poller, run delivery, output publication) has no in-process
  restart. When it fails the backend logs `agent_runtime_failed` with its fixed reason and the failing
  operation's fixed `codes` (`unknown` outside the fixed set), and takes the same exit, never healthy with capacity revoked; a full mailbox skips a poll (`agent-failure.ts`).

## Atomic operations

| Operation          | Rule                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public mutation    | Receipt-first: scope + request ID + intent digest in `receipts`; same digest replays the stored reply, a different digest is `conflict` (`mutation-receipts.ts`)                                                                                                                                                                                                                                    |
| Enqueue            | `runs`, `attempts`, `attempt_targets` and `dispatch_outbox` rows insert in one transaction, with CPU and memory as requested, else sized from the organisation cap, suite history or the run default (`runs.ts`, decision 036); a [retry](run-retry.md) copies the source Run's sized budget instead                                                                                                |
| State change       | Optimistic row versions; a stale version is `conflict`, never an overwrite of a newer cancellation or completion                                                                                                                                                                                                                                                                                    |
| Event ingest       | `run_events` keys on attempt, generation and sequence behind `event_cursors`; one immediate transaction appends only a contiguous suffix (batch ≤ 100 records, 262144 bytes); a gap past retained agent history records `cursor_expired` with partial coverage; no ACK is sent inside the transaction (`event-custody/`, migration 007)                                                             |
| Finalize           | One immediate transaction requires settled release, published output slots, contiguous events and full acknowledgement, then inserts one immutable receipt that projects the terminal run (`output-finalization/`)                                                                                                                                                                                  |
| Namespace deletion | One `BEGIN IMMEDIATE` owns receipt replay, quiescence and transition; organisation and folder delete only when empty; permanent 2048-byte markers fence identity reuse (`namespace-deletion/`)                                                                                                                                                                                                      |
| Run pin            | One immediate transaction owns receipt replay, the terminal-state and admitted-removal checks and the 256-per-workspace `run_pins` count; triggers refuse a pin of a nonterminal or admitted run, a pin or unpin inside a retention frame or retired workspace, any pin update, and any removal intent for a pinned run; insert and delete advance the retention epoch (`run-pins/`, migration 033) |

Raw samples and logs are chunked artifacts, never one metadata row per sample.
List and history reads use fixed covering indexes and bounded cursors.

## Data layout and custody

```text
<root>/backend/metadata.sqlite
<root>/backend/inputs/{staging,published}/
<root>/backend/outputs/{namespace.sqlite,staging,published}
<root>/backend/chart-cache/      (S3 artefact store only; disposable, decision 068)
<root>/agent/journal/journal.sqlite
<root>/agent/staging/
```

- Roots are installation-owned fixed paths, never HTTP-supplied; each new child and parent is flushed
  before any file is acknowledged (`app/src/bootstrap/private-roots.ts`). Paths are ≤ 1024 bytes and
  ≤ 32 components.
- With an artefact store bound, published inputs live in the store (`inputs/` under the prefix, [installation](installation.md#engine-inputs-from-the-artefact-store)); only upload staging stays under `backend/inputs/staging/`, and a staged file is removed once its object is verified. Without one, the agent mounts published inputs read-only and never mounts the metadata
  database. Engine containers mount only staged inputs, run output and scratch;
  engine output paths are untrusted and never served directly.
- Secrets resolve immediately before launch into restricted transient files, never
  command-line arguments, persisted job JSON or global environment.

## Retention and space

- Default retention is `manual`. Age, count or storage retention is opt-in per
  organisation or workspace, previewed and applied explicitly. The raw k6 log alone is age-gated at read, never deleted early ([decision 046](../../decisions.md#046-raw-k6-stderr-is-kept-as-a-bounded-artefact-and-served-for-90-days)).
- Active outputs reserve bytes. Insufficient storage blocks new admission; it never enables deletion. The bounded janitor excludes active and pinned results.
  Low space ([decision 053](../../decisions.md#053-the-backend-watches-its-own-data-root-and-keeps-a-metadata-floor), `bootstrap/data-root-health.ts`, `storage-admission.ts`): the backend's own data-root sample (5 s; unknown after 15 s, never low) at or below the pool reserve plus a fixed 256 MiB floor sets status `storageLow: "reserve"`, capacity and `/health/ready` reason `storage_low` (`/healthz` stays 200), and refuses `createRun`, `retryRun`, `createExport`, `createRunExport` and `createInput` with the retryable 503 `capacity_unavailable` before the body; at or below the floor (`"floor"`) also `createSuite`, `createSuiteRevision`, `createFolder` and upload chunks. Reads, cancellation, deletion, sealing, retention apply and admitted work go on.
- Retention selection is owned by [settlement](outputs-settlement.md#retention-selection).
  Parent previews walk one workspace per turn with a captured horizon and never
  combine budgets. `driverState` is advisory: `running` is loop availability, not
  agent reach, progress or funding ([owner](../../../app/src/bootstrap/CONTEXT.md)).
- Run pins (≤ 256 per workspace, terminal runs only) exclude a run from selection
  and from manual delete. A run already admitted for removal cannot be pinned
  (`cleanup_in_progress`). Retiring a workspace releases its pins, and its pinned
  Runs are reclaimed with the rest ([decision 056](../../decisions.md#056-retiring-a-workspace-removes-everything-it-holds)). Restored
  history shows pins read-only. Pin rows are not charged to workspace storage.
  Pinned runs still count toward the count and storage limits, so when the pinned
  group alone exceeds one the preview warns that the limit is out of reach until
  runs are unpinned; Apply refuses a batch that a pin change affects.
- Backups and restore follow
  [decision 016](../../decisions.md#016-first-release-restoration-is-historical-and-isolated); a copied live
  database file is never treated as a backup.

## Administrator session

`app/src/adapters/inbound/http/session/` owns one administrator session; the metadata worker
persists it (`local-session/`, migrations 014 and 048). Shapes are in `contracts/src/api/`. Users, roles, sessions, tokens and the audit list (`access_*`, migration 061, which supersedes `oidc_owner` of 052 and `automation_token` of 053; both stay unused) are in [OIDC sign-in](oidc-sign-in.md#users-owner-and-roles).
The metadata worker removes audit entries older than `auditRetentionDays` (7 to 3650, absent means 7, counted from the last entry when the clock is past it), 500 per pass, by the index
`access_audit_at` ([decision 101](../../decisions.md#101-how-long-the-audit-list-is-kept)).

| Rule             | Value                                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cookie           | `beetle_session`, HttpOnly, SameSite=Strict, Path=`/api/v2/`, Max-Age 28800, Secure on HTTPS                                                                                                                      |
| Secrets          | independent 32-byte values, 43-character base64url, constant-time comparison; the cookie persists only as its SHA-256 digest (migration 048 hashed a stored one in place, so signed-in browsers stayed signed in) |
| Lifetimes        | bootstrap 15 min single use; session 8 h absolute, monotonic-bounded                                                                                                                                              |
| Pair admission   | 5 attempts per 60 s globally, then `429 rate_limited`                                                                                                                                                             |
| Persisted record | `cookieSha256`, the CSRF token (returned to the cookie holder; it authorizes nothing alone), issue and expiry times; ≤ 1 KiB; requests and replies ≤ 2 KiB; one pending write, no queue                           |
| Restart          | a restored cookie is handed out again only after a request presents it; an automatic exchange before that replaces the session, and other open browsers reconnect once                                            |
| Historical view  | `readOnly: true` plus `restoredBackup` from the sealed manifest ([recovery](recovery.md)); an operator can add the optional `liveOrigin` for navigation                                                           |

- Request guard order: exact configured Host, then Origin, then session, before
  body parsing. Forwarded headers are ignored; duplicates reject;
  `Sec-Fetch-Site: cross-site` is `403 forbidden`. Mutations need exact Origin and
  `X-Beetle-CSRF`. No CORS.
- A Host/Origin refusal adds `allowedOrigin` only for a loopback origin, no forwarding
  header and a loopback peer: the TCP peer on a direct listener, or the loopback-published
  proxy topology on the `0.0.0.0` container listener
  ([decision 035](../../decisions.md#035-a-refusal-names-a-loopback-origin-to-a-loopback-peer-only), `disclosure.ts`).
- Automatic profile (`POST /api/v2/auth/local`, `{}` with `X-Beetle-Local: 1`)
  refuses pairing (`403 forbidden`) and prints no token; paired profile refuses
  the automatic exchange (`401 unpaired`). Invalid, consumed or expired pairing
  tokens are `401 unpaired`. A closed or fenced automatic authority returns
  `503 storage_unavailable`; an exchange during another auth write is
  `429 rate_limited`. The browser gate tells 401 (token form) from 503 (reconnect).
- A paired session is held in memory only: restart ends it and prints a fresh
  startup token, and no endpoint recovers a lost token. Normal reads do no
  session database IO; close denies late grant publication.
- Persistence uses CAS with exact one-step replay. While a write outcome is
  unknown, protected authorization is fenced with `503 storage_unavailable`.
  Grants and logout reply only after confirmed persistence; logout clears the
  stored session before the cookie. Reopen restores only remaining lifetime.

## Related

- [Overview](../overview.md)
- [Installation](installation.md), [Resources](resources.md)
- [Decision 015: automatic local access](../../decisions.md#015-automatic-administrator-browser-access)
- [Decision 035: loopback origin hint](../../decisions.md#035-a-refusal-names-a-loopback-origin-to-a-loopback-peer-only)
- [Backup and restore guide](../../../site/src/content/docs/guides/backup-and-restore.md)

## Anchors

| Code                                                    | Reviewed       |
| ------------------------------------------------------- | -------------- |
| `app/src/adapters/outbound/sqlite/schema.ts`            | `9f8a9fafe407` |
| `app/src/adapters/outbound/sqlite/runs.ts`              | `e6d9ccff7174` |
| `app/src/adapters/outbound/sqlite/run-pins/`            | `cd3193204b85` |
| `app/src/adapters/outbound/sqlite/migration033.ts`      | `fc87dbbd4a35` |
| `app/src/adapters/outbound/sqlite/mutation-receipts.ts` | `6dbeee29e7e9` |
| `app/src/domain/attempt-observation/sequence.ts`        | `a8b4b42df321` |
| `app/src/bootstrap/private-roots.ts`                    | `f20ea87eecc9` |
| `app/src/adapters/inbound/http/session/`                | `ce46486ac8d7` |
