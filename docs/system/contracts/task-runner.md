# Task runner contract

The `task-runner` [engine provider](installation.md#the-task-runner-provider) starts each engine through a small HTTP
API. Lab publishes the contract; any service that speaks it can run Lab's engines (a container scheduler, a job
service, a bridge to a platform Lab has no provider for). Lab adapts to the runner, not the reverse: the contract is
the set of calls and fields Lab uses from an existing task-run API of this shape, so a runner that already offers one
needs no change. Everything else a runner does (schedules, logs, retention, metrics) is outside the contract.

Decision: [061](../../decisions.md#061-engine-containers-come-from-a-provider). Provider code:
`agent/src/backends/task-runner/`.

## What the operator registers on the runner

One **service** with one **task** whose definition the operator owns. Lab never creates or changes it. The task is the
engine, so it carries what Lab's Docker spec carries (the provider cannot send these, and refuses nothing about them):

| Setting on the task      | Value                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| image                    | the engine image (`engines/k6/Dockerfile`, target `engine`), pinned by digest where the runner supports it |
| user and capabilities    | root with only `SETUID` and `SETGID` (the reporter drops k6 to uid 1000, decision 074); drop all others    |
| root filesystem          | read-only                                                                                                  |
| scratch folders          | `/beetle/input`, `/beetle/output`, `/beetle/secrets` writable, one per run, removed with the run           |
| `/tmp`                   | memory-backed, sized for the run                                                                           |
| network                  | one the engine shares with the agent, so the engine reaches `callbackHost`:`callbackPort` (private)        |
| stop grace               | 10 s or less (Lab's cancel grace is 5 s, the reporter's 8 s)                                               |
| maximum runtime          | at least Lab's longest run timeout                                                                         |
| on-demand ceilings       | CPU, memory and PIDs at least as large as the largest run Lab admits (`maxRunSize` should not exceed them) |
| allowed environment keys | `BEETLE_ENGINE_REPORT_URL` and `BEETLE_ENGINE_LAUNCH` (the image's own variables are baked into the image) |
| concurrency              | at least Lab's `maxConcurrentEngines` (or `maxConcurrent`), see [Capacity](#capacity)                      |

## Calls

All bodies are JSON. Paths are relative to the runner's base URL (`engineProvider.taskRunner.url`). If the operator
sets an authorization value ([Authentication](#authentication)), every call carries it verbatim as `Authorization`.
Lab sends no cookies, follows no redirects and
makes one attempt per call (the start's own retries are described below).

### Start: `POST /api/services/{service}/tasks/{task}/runs`

Header `Idempotency-Key: <attempt id>`. The attempt id is the lower-cased attempt identity Lab already uses for its
labels (at most 128 characters of `[A-Za-z0-9._:-]`). The same key with the same body returns the first run; the same
key with another body is a conflict. Body, every field optional on the runner's side, all three sent by Lab:

```json
{
  "resources": { "memory_mb": 512, "cpus": 1.0, "pids_limit": 256 },
  "env": { "BEETLE_ENGINE_REPORT_URL": "http://agent:4313/…", "BEETLE_ENGINE_LAUNCH": "…" },
  "labels": { "dev.beetle.installation": "…", "dev.beetle.attempt": "…", "dev.beetle.generation": "1", "dev.beetle.organization": "…", "dev.beetle.workspace": "…", "dev.beetle.intent": "…", "dev.beetle.spec": "…" }
}
```

`memory_mb` is the run's memory rounded **up** to whole MiB, `cpus` is CPU millis divided by 1000, `pids_limit` the PID
budget. `labels` are the plan's labels (keys of at most 63 of `[A-Za-z0-9._-]`, values of at most 253 characters); the
runner stores them on the run and can filter by one `key=value`. `env` carries only the two link variables Lab
sets; the image's own variables come from the registered task. Lab sends no `command`: the image's entrypoint is the
engine profile's. Unknown fields are never sent.

| Answer                          | Lab reads it as                                                                                                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `201` run, or `200` replay      | started; the run's `id` is remembered, its `state` is read as in [Status](#status)                                                                                                                               |
| `429` or `503` (`Retry-After`)  | **held**: the same request is sent again after `Retry-After` (default 5 s, at most 10 s) for at most `holdSeconds`, see [Capacity](#capacity)                                                                    |
| `422`, `409`, `400`, `404`      | a final refusal (the task does not allow this plan, idempotency conflict or no active revision, unknown name): nothing started and nothing will; the run closes `runtime_lost`, as a refused Job or RunTask does |
| `401`, `403`                    | the authorization value is refused: the run closes at once, errored `setup_failed`, and the agent logs `engine_start_refused` (below)                                                                            |
| other `5xx`, timeout, no answer | unknown: nothing is assumed; `status` finds the run by its labels (below)                                                                                                                                        |

### Status: `GET /api/runs/{id}`

The run object fields Lab reads:

| Field            | Use                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `id`             | the run's identity on the runner                                                          |
| `state`          | `pending`, `running`, `exited` or `failed_to_start`                                       |
| `reason`         | when final: `completed`, `stopped`, `runtime_exceeded`, `skipped_*`, `replaced`, `reaped` |
| `exit_code`      | the container's exit code, when it exited                                                 |
| `oom_killed`     | true when the kernel killed the container for memory                                      |
| `request.labels` | the labels Lab sent                                                                       |

Lab finds a run it has no `id` for (after an agent restart, or an unknown start) with
`GET /api/runs?service={service}&task={task}&label=dev.beetle.attempt={attempt}&limit=200` and the
`{"runs": [...]}` array it returns, keeping runs whose `request.labels` carry the same installation and attempt.

Mapping to the engine status Lab settles on:

| Runner says                                                                          | Lab reads                                                                                                                              | Run closes                    |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `pending`, `running`                                                                 | running (the engine's own reporting says more)                                                                                         | (running)                     |
| `exited`, `oom_killed: true`, an exit code                                           | exited, OOM flag                                                                                                                       | `memory_limit`                |
| `exited`, reason `completed`, an exit code                                           | exited with that code                                                                                                                  | from the engine's own report  |
| `exited`, reason `stopped`, after Lab asked to stop                                  | exited with that code                                                                                                                  | `cancelled` or the stop cause |
| `exited`, reason `stopped` Lab did not ask for, or any other reason, or no exit code | lost (exit 75)                                                                                                                         | `runtime_lost`                |
| `failed_to_start`                                                                    | lost (exit 75)                                                                                                                         | `runtime_lost`                |
| `404`, or no run of the attempt long after the start                                 | lost (exit 75)                                                                                                                         | `runtime_lost`                |
| `429`, `5xx`, `401`, `403`, no answer, after the start                               | unknown (kept; past the token's life plus 30 s the run closes lost and the provider asks the runner to stop it, as for every provider) | `runtime_lost`                |

The exit code alone never decides the outcome (decision 005); an out-of-memory kill needs the runner's flag, not
exit 137.

### Stop: `POST /api/runs/{id}/stop`

Lab calls it for a cancel and for the timeout stop. `202` (still ending) and `200` (already final, record returned)
are both accepted, `404` reads as gone; the next status says which. The runner sends SIGTERM and SIGKILL after the
task's own stop grace. The contract has no faster stop: Lab's kill is the same call.

### List: `GET /api/runs?service=&task=&state=&label=key=value&limit=`

Used for finding a run by label (above) and for retirement: with `state=running` and `state=pending` Lab lists the
active runs carrying the attempt's label, keeps those whose labels also carry the installation, and stops each. A run
that already ended needs nothing: the runner removes its own containers (the runner's retention decides when), so
`reap` of a finished run only proves it is no longer active.

## Capacity

`429` (the task is at its concurrency) and `503` (the host has no room) are not failures: the runner has not started
anything. The provider asks again with the same key until the run is admitted or `holdSeconds` (default and maximum
25 s, inside the supervisor's 30 s start window) have passed. A run that is still refused then closes `runtime_lost`,
because the supervisor launches an engine once and cannot take the start back to Lab's admission queue. To keep runs in
that queue, set the runner's concurrency for the task at or above Lab's `maxConcurrentEngines` (and `maxConcurrent`):
Lab then never asks for more than the runner holds.

## Identity and replay

The idempotency key is the attempt id, so an agent that restarts and sends the start again gets the first run back
(`200`), never a second engine. The provider also sets its start claim in memory first, so within one agent process the
POST is sent at most once per run (plus the held retries above, which carry the same key and body). A body that changed
between two starts of one attempt (another generation label) is a `409`, reported as a refusal.

## Authentication

The contract has one optional header value, sent as `Authorization` on every call. Give it to the agent in one of two
ways in `.env`; neither is written into the installation:

- `BEETLE_TASK_RUNNER_AUTH_HEADER`, the value itself (for example `Bearer …`);
- `BEETLE_TASK_RUNNER_AUTH_HEADER_FILE`, the absolute path in the agent's container of a private file holding it
  (mode 0600, owned by uid 1000, at most 2048 characters, one trailing newline ignored). Mount the file yourself.

The agent reads it at start, so a new value takes effect when the agent is recreated. Setting both, an unreadable or
shared file, or a value that is not a header stops the agent with `task_runner_auth`. An installation set up before these
names existed keeps the `authHeader` in its `agent.json`; either name overrides it.

A `401` or `403` answer to the start (or to the lookup that precedes it) is final: waiting cannot fix a wrong value, so
the run does not sit out the unknown-status rule. A runner that starts refusing while a run is under way leaves its
status unknown like any other unanswered call, and the run closes `runtime_lost` after that rule's 90 s.

## Not part of the contract

Authentication beyond that one header value; log retrieval (`/api/runs/{id}/logs` is not called); resource
readings (the run's resource summary stays unmeasured); schedules; the runner's own metrics. A runner that offers more
than this is still a runner.
