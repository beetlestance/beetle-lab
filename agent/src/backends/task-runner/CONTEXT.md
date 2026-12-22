# Task runner engine provider (decision 061, plan EP6)
provider.ts is the `task-runner` provider behind the engine-provider port; it takes the same RuntimePlan as `docker`
and makes one run of it on any HTTP service that speaks docs/system/contracts/task-runner.md. request.ts builds the
POST body (CPU, memory rounded up to MiB, PID cap, only the two link variables Lab sets, labels; no command, the image's
entrypoint is the profile's) and the idempotency key (the attempt id), and refuses before any call a plan a runner task cannot express
(staged mounts, binds, no network, privileged, a capability beyond SETUID and SETGID, bad environment or key). api.ts
is the global `fetch`, one attempt per call, no redirects, an optional `Authorization` value from settings, replies
bounded to 4 MiB. observe.ts maps a run record to an EngineStatus: `pending`/`running` are running; an exit with
`oom_killed` is the OOM flag; a run the runner ended itself, `failed_to_start`, a record without an exit code or a
`stopped` Lab did not ask for reads the reporter's lost exit 75 (`runtime_lost`). tasks.ts reads one run by id (404 is
a vanished run) or the runs of an attempt by label (`GET /api/runs?label=dev.beetle.attempt=...`), which is how a run is
found again after an agent restart. `start` answers 429 and 503 by asking again with the same key after `Retry-After`
for at most `holdSeconds`; still refused, the run closes lost because the supervisor launches once. A final refusal (422, 409, 400, 404) closes the run lost, like a refused Job or RunTask; anything unreadable is unknown. Stop and kill are the one stop call.
`reap` proves the run is no longer active; `reapRetired` stops every active run of the attempt found by label. The engine
status `id` is `runtimeIdOf(runtime name)`. No resource samples. tools/qualification/task-runner/ drives a real runner.
