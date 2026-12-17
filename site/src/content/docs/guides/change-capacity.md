---
title: Change capacity
description: Use the machine share, raise the per-run memory or grow the output pool of an existing installation without losing history.
sidebar:
  order: 3
---

This maintenance operation changes the installation's default run memory or its
total output pool. It keeps history, credentials, retention and every other
setting, including organisation and workspace overrides.

:::tip[Shared CPU and memory]
To let all runs together use more CPU or memory, raise the runtime pool in
**Settings › Installation › Shared capacity**, up to what the machine can give. It applies without a
restart. Lowering it waits until no run is active. Use this guide only for
the machine share, per-run memory and the output pool.
:::

:::caution[Stop work first]
Stop the backend and the agent before you begin. The operation refuses while any
run is active, queued or unfinished. Do not delete that work to force it through.
:::

## Default Compose installation

From the installation directory (in a source checkout, build the images first),
generate one operation ID with `uuidgen`, keep it with the result, and run:

```sh
docker compose stop backend agent
docker compose run --rm --no-deps --entrypoint node setup \
  /beetle/install/compose-capacity.js --memory-mib 1024 \
  --operation-id YOUR_OPERATION_UUID
docker compose up -d --no-build backend agent
```

Use the same Compose environment, home directory and images as the original
setup. If the operation is interrupted, repeat the identical command with the
same ID. Until it completes, the installation stays fenced rather than half
changed. An [address change](/guides/private-network/#change-the-address-of-an-existing-installation)
is refused meanwhile with `origin_blocked capacity_change`; a capacity change keeps
an address changed earlier.

## Grow the output pool

To give runs more total output space, use `--output-pool-mib 512` instead of
`--memory-mib 1024`, with a new operation ID. Choose exactly one flag per
operation.

Growing the pool keeps per-run budgets, memory, history and existing reservations.
It uses the storage already allocated and its free-space reserve; it does not add
disk to the host or turn on retention.

## Use the machine share

An installation set up before organisation capacity has a small fixed pool. To give
Beetle the whole machine share, the way Docker sizes a container, use `--share auto`
instead, with a new operation ID. It reads the CPU count and memory from Docker, keeps
the control reserve and headroom free, and sets the runtime pool and the per-run
ceilings to what remains. New installations already start this way. Each organisation
can then lower its own cap in **Settings**.

## Wait for an idle or cool host

Runs with **Prefer idle capacity** wait while the host is busy: it counts as idle
after three samples below a quarter of its CPU, with Beetle's own runs counting as
busy. Active runs are never stopped. Two settings, each with a new operation ID,
make new runs wait for the host's sensors:

```sh
docker compose run --rm --no-deps --entrypoint node setup \
  /beetle/install/compose-capacity.js --thermal-max-celsius 85 \
  --operation-id YOUR_OPERATION_UUID
```

- `--thermal-max-celsius 85` holds new runs while the hottest thermal zone is
  above 85 °C; `none` removes the limit.
- `--require-sensors idle,thermal` (or `idle`, `thermal`, `none`) holds new runs
  while a required sensor cannot be read, instead of starting them unmeasured.
  Virtual machines and Docker Desktop usually have no thermal zones, so a required
  `thermal` there keeps every run queued; check `ls /sys/class/thermal` on the
  Docker host first.

## Advanced installations

An installation provisioned from a request file uses that original request:

```sh
node /beetle/install/capacity.js \
  --request /private/setup/request.json \
  --agent-worker /beetle/install/agent-worker.js \
  --backend-worker /beetle/install/backend-worker.js \
  --memory-mib 1024 --operation-id YOUR_OPERATION_UUID
```

- Run it as the installation's user and group, with the original mounted paths.
- Outside the installer container, `--docker-socket /absolute/path` selects the
  same verified Docker daemon.
- Do not edit the original request or its receipts.
- An agent that reads an external operator configuration is refused; reconcile it
  first.

## What it does not change

None of these operations enlarges the host VM, the control containers or their
reserves. `--memory-mib` and `--output-pool-mib` keep the pool as it is: a 1 GiB
pool admits at most one 1 GiB run at a time. Installation status shows the largest
share the Docker daemon could hold as `pool.limit`; give Docker more CPU or memory
first, then run `--share auto` again to use it.

Success means the new configuration is committed. After the restart, check that
the agent is ready: it installs the new policy and takes fresh measurements before
admitting runs.
