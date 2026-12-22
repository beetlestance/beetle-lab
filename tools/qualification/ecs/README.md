# `ecs` provider qualification

Two parts. Everything in "Without AWS" is free and is what agents run. Everything in "Real AWS" is **billable**:
only the maintainer runs it, with their own credentials, and agents never do (AGENTS.md, global rules).

## Without AWS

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

## Real AWS (billable: maintainer only)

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
| Fargate start latency     | time `RunTask` to first `RUNNING` and to first live frame over ten runs                   | records plan question 4 (Fargate against warm EC2 capacity); no pass/fail                           |
| Ephemeral storage         | an output near the 64 MiB ceiling                                                         | the volumes hold it; records plan question 4                                                        |
| Capabilities and volumes  | read the engine's log for the reporter's start                                            | SETUID/SETGID work with the listed `drop`; `/beetle/*` volumes are writable by uid 1000 (to verify) |

Clean up: `aws ecs deregister-task-definition`, `aws ecs delete-cluster`, the policy, the bucket objects, the ECR image.
