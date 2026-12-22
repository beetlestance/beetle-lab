# `task-runner` provider qualification

Everything here is free and local. The provider runs each engine through any HTTP service that speaks the
[task runner contract](../../../docs/system/contracts/task-runner.md); this script proves it against a runner built from
a local checkout and the local Docker daemon. Nothing is installed globally.

## Run it

Needs Docker (Docker Desktop or a Linux host), `curl`, `python3`, free ports (defaults 14611, 18111, 19111, 15111), a
Rust toolchain (`cargo` on `PATH`, or `CARGO_HOME` and `RUSTUP_HOME` of an existing one) and a checkout of a runner
whose `serve --port` binary implements the contract. Three values are specific to the runner and come from its
documentation: `RUNNER_TASK_LABEL` (a `key=value` label every task container it starts carries),
`RUNNER_HOLDER_LABELS` (space-separated `key=value` labels that make a container count against one task's concurrency;
`__SERVICE__` and `__TASK__` are replaced) and `RUNNER_ACTIVATE_PATH` (the API path that makes an uploaded revision the
active one, called with `{"service", "revision"}`).

```sh
export RUNNER_CHECKOUT=/path/to/runner RUNNER_TASK_LABEL=... RUNNER_HOLDER_LABELS=... RUNNER_ACTIVATE_PATH=...
tools/qualification/task-runner/qualify.sh         # up, five cases, down
KEEP=1 tools/qualification/task-runner/qualify.sh  # leave it up, then: ID=<id> .../qualify.sh down
```

Every object is named after a random `ID` (override with `ID=`, `PORT=`, `RUNNER_PORT=`, `S3_PORT=`, `REGISTRY_PORT=`,
`WORK=`). The script copies the checkout into `$WORK` and builds it there with a task-owned target folder (the checkout is
never touched), starts an S3 double (`motoserver/moto`, `S3_IMAGE`), an image registry and the runner on a task-owned
Docker network and container prefix (so the runner manages only its own containers), builds Lab's images from this
checkout, registers the engine as a task of the runner, installs Lab with Compose as `beetle-trq-<ID>` with
`BEETLE_ENGINE_PROVIDER=task-runner`, and drives the cases through the public API with
[`../kubernetes/drive.ts`](../kubernetes/drive.ts). Cleanup removes the Compose project and volume, the runner process,
the containers, the network, the images and the scratch folder, including the Rust target folder.

| Case              | Does                                                                      | Expects                                                  |
| ----------------- | ------------------------------------------------------------------------- | -------------------------------------------------------- |
| Finished run      | a 20 s suite                                                              | `finished`, outcome `passed`                             |
| Cancel            | cancel a 130 s suite after 15 s                                           | `cancelled` (the provider's stop call)                   |
| Out of memory     | 400 virtual users in a 96 MiB budget                                      | `errored` / `memory_limit` (the runner's OOM flag)       |
| Engine killed     | `docker kill` of the engine container mid-run                             | `errored` / `runtime_lost`                               |
| Held, then admitted | another caller holds the task's one slot for 14 s while Lab starts a run | the runner answers 429 (several times), then admits; `finished` |
| Nothing left      | after the cases                                                           | no engine container is active                            |

## What the task must look like

The operator registers the engine task on the runner; `register` in the script shows one way: the engine image, user
`0:0` with only `SETUID` and `SETGID`, a read-only root, `/beetle/input`, `/beetle/output` and `/beetle/secrets` as
per-run scratch folders, `/tmp` in memory, a network shared with the agent, a stop grace of 10 s or less, ceilings for
CPU, memory and PIDs, and the two environment keys Lab sets (`BEETLE_ENGINE_REPORT_URL`, `BEETLE_ENGINE_LAUNCH`). The
image's entrypoint is the engine profile's, so Lab sends no command.

## Another runner

The cases need only Lab and the runner's URL. For a runner you already operate, register the task as above, install Lab
with `BEETLE_ENGINE_PROVIDER=task-runner`, `BEETLE_TASK_RUNNER_URL`, `BEETLE_TASK_RUNNER_SERVICE`,
`BEETLE_TASK_RUNNER_TASK` (and `BEETLE_TASK_RUNNER_AUTH_HEADER` if it wants one) and `BEETLE_ENGINE_CALLBACK_HOST` set to
an address its containers reach, and run the cases with `drive.ts` (`login`, `setup <targetUrl>`, `start <ok|long|oom>`,
`wait <runId>`, `cancel <runId>`). The kill and held cases use Docker labels of the local runner; elsewhere kill the
engine and fill the task's concurrency by your own means.
