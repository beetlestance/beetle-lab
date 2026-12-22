# Engine provider port (decision 061, plan EP1)
types.ts is the one port: create, start, status, stop, kill, reap, reapRetired, limits and the
optional sampleResources/readLive. It names no Docker type; `Plan` is the provider's opaque run.
Neutral results (Operation, MutationResult, Observation, FailureReason) are owned here;
backends/docker/types.ts re-exports them. create never starts; start dispatches at most once.
settings.ts parses the optional installed `engineProvider` (provider, maxRunSize,
maxConcurrentEngines); absent means docker. An unset bound adds no check (admission already
holds new runs to the per-run ceilings and `maxConcurrent`, and an earlier admitted run must still
start after a restart); a set bound applies to every start.
limits.ts withLimits checks size and the installation-wide EngineCount before create/start and
releases on stop, kill, reap or an exited/missing status. index.ts picks the provider by name
(`docker`, `ecs`, `kubernetes` or `task-runner`); the factory shares one EngineCount across every provider it makes.
ecs-settings.ts parses `engineProvider.ecs` (cluster, family, subnets, security groups, capacity, region);
kubernetes-settings.ts parses `engineProvider.kubernetes` (namespace, image, kubeconfig, pull policy, TTL);
task-runner-settings.ts parses `engineProvider.taskRunner` (url, service, task, authHeader, timeouts);
runtime-id.ts derives the 64-hex runtime id non-Docker providers report;
environment.ts turns the Compose `BEETLE_ENGINE_*` / `BEETLE_ECS_*` / `BEETLE_K8S_*` / `BEETLE_TASK_RUNNER_*` names into the same value at first setup.
`inputs` says whether engines read input files from the S3 artefact store (default `store` for ecs, `agent` otherwise).
Contract: docs/system/contracts/installation.md#engine-provider.
