# `ecs` provider qualification

**The `ecs` provider is experimental.** The project has no AWS account and does not pay for testing, so it has only ever
been checked against moto and the local Docker double below, never on real AWS. "Without AWS" is free and is what the
project runs; "Real AWS" is guidance for operators who deploy on AWS (it is **billable**; the project does not run it, and
agents never do). If you run it, you are the provider's first real qualification; please report what you find.

## Without AWS

0. `moto-check.sh` does step 1 for you: it starts moto in a task-owned container on a random port with fake credentials, drives
   the real provider code (`agent/src/backends/ecs/`) through create, start (RunTask), a second start, ListTasks, status, stop
   (StopTask), reap, retirement by tag (ListTasks + DescribeTasks + StopTask) and the refused plans (a size no Fargate task
   holds, a plan that does not report), checks that no refused plan reached RunTask, and removes the container. It needs
   Docker, Node 24 and `npm ci`; it refuses any endpoint that is not loopback. moto 5.1.22 cannot take the provider's
   `capacityProviderStrategy` or an awsvpc network configuration, so the call moto sees has the launch type instead and no
   network configuration; the double (step 2) covers those shapes.

1. `docker run -d --name ecsmoto -p 127.0.0.1:5999:5000 motoserver/moto:5.1.22` implements RunTask, DescribeTasks, ListTasks
   and StopTask at API level, without containers. Point the SDK at it with `AWS_ENDPOINT_URL_ECS=http://127.0.0.1:5999` and
   throwaway keys (`AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test`), create a cluster and register a task definition
   with the SDK, then drive the provider.
2. `double.ts` maps the same four calls to local Docker so a whole installation can run through the provider:

   ```sh
   node --import tsx tools/qualification/ecs/double.ts --port 4599 --network <targets network> --image <engine image> [--entrypoint node]
   # agent environment: AWS_ENDPOINT_URL_ECS=http://host.docker.internal:4599 AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test
   # POST http://127.0.0.1:4599/double/lose/<task id> kills a task as a Spot interruption would
   ```

## Real AWS (billable; guidance for operators, not run by the project)

Costs: a Fargate task is billed per second (one minimum minute) for its vCPU and memory; the cases below start about
ten 1 vCPU / 2 GiB tasks of one to five minutes, plus image pulls, NAT or endpoint hours, and CloudWatch Logs if you add a
log driver. Delete everything afterwards.

Set `ACCOUNT_ID`, `REGION` and the subnet and security group IDs first. The subnets need a route to ECR (image pull) and to
the S3 store; the security group must allow the callback port (default 4313) to the agent and outbound to the targets.

```sh
export AWS_REGION=REGION CLUSTER=beetle-engines FAMILY=beetle-engine
# 1. Cluster, roles and task definition (edit the placeholders in the two JSON files first).
aws ecs create-cluster --cluster-name "$CLUSTER" --capacity-providers FARGATE FARGATE_SPOT
aws iam create-policy --policy-name beetle-agent-ecs --policy-document file://tools/qualification/ecs/iam-policy.json
aws ecs register-task-definition --cli-input-json file://tools/qualification/ecs/task-definition.json
# 2. Install with the ecs provider (first setup) and an S3 bucket; the agent's role carries beetle-agent-ecs.
#    BEETLE_ENGINE_PROVIDER=ecs BEETLE_ECS_CLUSTER=$CLUSTER BEETLE_ECS_FAMILY=$FAMILY BEETLE_ECS_SUBNETS=subnet-... \
#    BEETLE_ECS_SECURITY_GROUPS=sg-... BEETLE_ENGINE_CALLBACK_HOST=<agent private name> BEETLE_S3_BUCKET=... docker compose up -d
# 3. Cases. After each run list what is left: it must be empty within about two minutes of the run ending.
aws ecs list-tasks --cluster "$CLUSTER" --desired-status RUNNING
```

| Case                      | Do                                                                                       | Expect                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Finished run              | a 60 s suite                                                                             | `finished`; task STOPPED with exit 0; tags `beetle:installation`, `beetle:attempt` on the task      |
| Cancel                    | cancel mid-run                                                                           | `cancelled`; task stop code `UserInitiated`; k6 exits within `stopTimeout`                          |
| Out of memory             | a suite that allocates past its memory budget                                            | `errored` / `memory_limit`; container reason `OutOfMemoryError`                                     |
| Spot interruption         | `capacity=fargate-spot`; `aws ecs stop-task` is not enough: wait for or provoke an interruption | `errored` / `runtime_lost`                                                              |
| Lost task                 | `aws ecs stop-task --cluster "$CLUSTER" --task <arn>` on a run you did not cancel         | `errored` / `runtime_lost`                                                                         |
| Agent restart             | restart the agent container mid-run                                                       | the run still ends; the engine is found again by `startedBy`                                        |
| Unreachable callback      | remove the security group rule for the callback port after start                          | the engine exits 75 within about 90 s; the run ends `runtime_lost`                                 |
| Inputs from S3            | a suite with a dataset                                                                    | objects appear under `engine-inputs/<installation>/<run>/` and are gone after completion            |
| Reap                      | stop the agent, `aws ecs run-task` a leftover tagged task, start the agent                | retirement stops it                                                                                 |
| Concurrency bound         | `maxConcurrentEngines: 2`, start four runs                                                | two tasks at a time                                                                                 |
| Fargate start latency     | time `RunTask` to first `RUNNING` and to first live frame over ten runs                   | records the open question of decision 061 (Fargate against warm EC2 capacity); no pass/fail                           |
| Ephemeral storage         | an output near the 64 MiB ceiling                                                         | the volumes hold it; answers the same Fargate question of decision 061                                                        |
| Capabilities and volumes  | read the engine's log for the reporter's start                                            | SETUID/SETGID work with the listed `drop`; `/beetle/*` volumes are writable by uid 1000 (to verify) |

Clean up: `aws ecs deregister-task-definition`, `aws ecs delete-cluster`, the policy, the bucket objects, the ECR image.
