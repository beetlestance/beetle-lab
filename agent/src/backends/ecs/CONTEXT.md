# ECS engine provider (decision 061, plan EP3)
provider.ts is the `ecs` provider behind the engine-provider port; it takes the same RuntimePlan as `docker` and
makes one RunTask of it. request.ts builds the call and refuses, before any AWS call, a plan ECS cannot express
(staged mounts, binds, no network, privileged, bad environment, no Fargate size, overrides over 8000 characters);
overrides are CPU, memory, the engine container's environment and command only. sizes.ts picks the smallest Fargate
size. observe.ts maps a task to an EngineStatus: STOPPED is `exited` with the container's exit; a platform-ended task
(stop code other than UserInitiated and EssentialContainerExited) reads the reporter's lost exit 75; an out-of-memory
container reason is oomKilled. tasks.ts finds a run's task (ListTasks by `startedBy`, DescribeTasks) and an attempt's
active tasks by tag. api.ts is the AWS SDK v3 client (no retries) behind a four-call interface the qualification
double replaces with `AWS_ENDPOINT_URL_ECS`. The engine status `id` is always the runtime name: ECS has no created
task, so create only checks and start is the RunTask, claimed in memory before the call and tied to `clientToken`.
No resource samples and no per-run PID cap. Never call real AWS from here in tests or tooling: tools/qualification/ecs/.
