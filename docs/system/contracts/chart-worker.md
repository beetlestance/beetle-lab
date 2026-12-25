# Chart worker

Rebuilding a stopped run's chart from the raw partial metric files the agent holds
([decision 065](../../decisions.md#065-a-worker-container-rebuilds-a-stopped-runs-chart),
custody in [decision 073](../../decisions.md#073-raw-stopped-files-may-leave-the-agent-under-a-hold-for-the-worker-only)).
It covers a run that is cancelled or errored without a published metric archive. The agent only
freezes the files ([active history](active-history.md#internal-stopped-checkpoint-hold)); the worker verifies the
archive and builds the history with its own queue, CPU, memory and deadline, so it neither competes with
the agent's guard nor blocks the backend's request handling.

## Flow

1. **Hold.** At stop the agent commits a stopped archive hold with the closure or absence receipt, or a
   `missing` hold when the stop was eligible and nothing was usable.
2. **Enqueue.** The backend's finalisation transaction (source-backed and source-free) inserts one job row in
   `execution_stopped_chart_jobs`, keyed by attempt. It is `failed` at once with `missing` when the hold is
   missing, or with `queue_full` when 8 jobs already wait. Otherwise it is `queued`.
3. **Claim.** The backend's queue claims one job at a time (1 running) and copies the held extents from the
   agent into a private spool, `<data>/chart-work/<attemptId>/`, 1 MiB per request. `job.json` is
   written last, by rename; its presence hands the job to the worker.
4. **Run.** The worker container's supervisor starts a child Node process
   (`--max-old-space-size=64`, `oom_score_adj` 1000, empty environment) that runs the verified scan from
   `@beetle/contracts/stopped-archive` and writes `history.json`. The supervisor writes `result.json`.
5. **Record.** The backend reads `result.json`, validates the history with the same checks as a published
   observation (at most 2 MiB, scope and digest) and finishes the job as `done` with the history, or `failed`
   with one reason. It then removes the spool directory.

Nothing is retried or resumed.

## Limits

| Limit        | Value                                                                |
| ------------ | -------------------------------------------------------------------- |
| Concurrency  | 1 running job, 8 waiting                                             |
| Deadline     | 90 s from child start, then the child is killed (`timeout`)          |
| Child memory | `--max-old-space-size=64`; a signal or exit 4, 137 or 139 is `limit` |
| Container    | `cpus: 1`, `mem_limit: 256m`, `pids_limit: 32`, `network_mode: none` |
| Agent hold   | 15 min; a queued job whose hold expired records `missing`            |
| Range read   | 1 MiB per request, base64 in JSON                                    |
| History      | at most 2 MiB                                                        |

The 8 waiting jobs are a fixed bound, sized so the 15 min hold covers the worst wait (8 × 90 s = 12 min).

The control reserve of the installer grows by the worker's 1000 mCPU, 256 MiB and 32 PIDs, to 3100 mCPU,
832 MiB and 192 PIDs. Installations set up earlier keep their recorded reserve.

## Endpoint chart of a finished run

The worker's third sort of job ([decision 091](../../decisions.md#091-one-chart-and-table-for-every-endpoint)). When
`getRunEndpointChart` is read and the run kept its `metric-windows` artifact (at most 32 MiB), the backend writes it to
`chart-work/endpoints-<sha256>/` with `endpoint-job.json` last. The child (`--max-old-space-size=64`, 30 s) streams the
windows, adds up every endpoint and writes `endpoints.json`: at most 900 windows and 1.9 MB, fewer windows if their
text would not fit, with totals over all of them. A recording of more than 3600 windows is `limit`. The backend keeps
the last 4 answers in memory, by content; nothing is stored. The reply's `state` is `ready`, `pending` (ask again),
`not_recorded`, `limit`, `malformed` or `unavailable`.

A run whose per-second history was cut has an `endpoint-chart` artifact instead
([decision 097](../../decisions.md#097-the-endpoint-chart-of-a-cut-history-is-kept-with-the-result)): the same recording
over the whole run, made by the engine and gzipped. The backend reads it itself, at most 1.9 MB unpacked, and answers
with `coversWholeRun`. The worker is not asked.

## Reasons

A failed job carries exactly one of `timeout`, `limit`, `malformed`, `queue_full`, `missing`, `interrupted`.
`malformed` is a scan integrity failure (hash or record mismatch, exit code 3); `limit` also covers an
archive over its byte or record bounds and a spool that would leave less than the free-space reserve;
`interrupted` means the backend restarted while the job was queued for the worker or running. On start the
backend empties the spool and marks every `running` job `interrupted`.

## Read

`getRunStoppedHistory` returns `{state: 'pending'}` while the job is queued or running,
`{state: 'ready', history}`, or `{state: 'failed', reason}`. A run with no job and no earlier observation
returns 404 `not_found`. Rows written by earlier releases still read as `ready`. When the job failed (any reason) or
there is none, and the run kept an [interim history](active-history.md#interim-history) while it went, that history is
returned as `ready`, so a stop with no recoverable files still shows the chart so far. Results polls about every 3 s
while pending, shows "Chart being rebuilt" and, on failure, one sentence for the reason with no retry control.

## Invariants

- The job row cascades with its attempt, so the settlement purge removes it; the spool directory belongs to
  the backend and the worker and is emptied at backend start.
- [Copy release](copy-release.md) waits while the attempt's job is `queued` or `running`, so the held files
  stay until the worker finishes or fails. The agent releases them on that cleanup.
- Raw stopped bytes are never served or published; the worker has no network and no access to the data
  volume except the spool.
- The spool bytes and the finished history are not charged against output budgets; the history cap and the
  spool free-space check bound them.
- The worker runs the backend image with another entrypoint (`/beetle/backend/chart-worker.js`), so there is
  no extra role or image. Its health check passes while its heartbeat is under 30 s old.

## Anchors

| Code                                                  | Reviewed  |
| ----------------------------------------------------- | --------- |
| `app/src/bootstrap/chart-worker/`                     | `pending` |
| `app/src/adapters/outbound/sqlite/chart-jobs/`        | `pending` |
| `app/src/adapters/outbound/runner/stopped-archive.ts` | `pending` |
| `contracts/src/stopped-archive/`                      | `pending` |
| `agent/src/transport/stopped-archive.ts`              | `pending` |
| `app/src/application/run-endpoint-chart/`             | `pending` |
