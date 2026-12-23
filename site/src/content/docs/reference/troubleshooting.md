---
title: Troubleshooting
description: What to do when a run waits, errors, ends inconclusive, an automation call is refused or its outcome is unknown, storage is too slow, or setup stops with an upgrade code.
sidebar:
  order: 2
---

## A run stays queued

The agent admits a run only when its whole budget fits. The run page shows the
current reason. Common ones:

- **Not enough capacity.** Another run, or an export job, holds the CPU, memory,
  processes or output space. Runs keep their reservation until their output is
  settled, so a finishing run can still block a new one for a moment.
- **Waiting for isolation.** An isolated run starts only when nothing else is
  running. Choose the parallel policy if isolation does not matter for this test.
- **The machine is too small for the budget you want.** Budgets must fit your
  settings and the installed pool; to allow larger runs,
  [change capacity](/guides/change-capacity/).
- **No agent is large enough.** The run reserved more CPU or memory than any agent that may run its suite can hold.
  Cancel it and start a new one, or see [run sizes on agents](/guides/remote-agents/#run-sizes-on-agents-of-different-sizes).
- **The engine image is missing.** Something removed it from the Docker host, such as `docker image prune -a`. Run
  `docker compose pull` and the run starts by itself. If you build from source, cancel the waiting runs, then run
  `docker compose down` and `docker compose up --build -d`. For a remote agent, see [Add an agent](/guides/remote-agents/#add-an-agent).

If starting a run is refused outright, the queue limit was reached. Wait for queued work to finish.

## A page says "Capacity unavailable"

The backend could not take the request right now: too many large reads at once,
or no fresh capacity reading from the agent. Pages retry by themselves first;
**Retry loading** asks once more. If it keeps coming back, read
`docker compose logs backend agent`. A backend that lost
its agent connection logs `agent_runtime_failed` and restarts by itself.

## A run errored with `invalid_config`

Saving checks only the structure of a suite. The engine validates the full
configuration when it admits the run. Open the run's diagnostics for the reason,
fix the suite, which creates a new revision, and start a new run.

## A run ended inconclusive

The evidence could not decide pass or fail. Typical causes:

- A `ramp-until` scenario reached its maximum load without its stop rule firing. Raise the maximum or tighten the rule.
- Part of the result or metrics is missing. Check the warnings and diagnostics.

An inconclusive run is not a failure of your service; it is a test that needs changing.

## Numbers look wrong

- Check the warnings first. Insufficient VUs or high metric cardinality can
  distort a measurement without failing any rule.
- If the run was parallel, other runs may have competed for the machine. Repeat
  it with the isolated policy.
- A value shown as unknown was not collected. It is never zero.

## Cancel did not stop the run at once

Cancel is recorded immediately, then the engine is asked to stop and given 5 s
before it is forced. The run turns `cancelled` only after the engine exits and its
output is safe. If the run was already finishing, it ends with its real outcome.

## A start or cancel reply was lost

Send the same request file again, with the same `requestId`: the server returns the
original receipt instead of acting twice, while a new ID could start a second run.

## The API answers `token_invalid` or `forbidden`

`401 token_invalid`: the token is wrong, expired or revoked, or its owner is disabled; create one in
**Profile › My tokens**. `403 forbidden`: the token or its owner's role may not make that change, or a
provider token is unregistered ([what it may do](/guides/automation/#what-the-token-may-do)). No role: `404`.

## The UI says read-only

You are looking at a restored history viewer. It can show runs and results but
cannot start runs or change anything. See
[Back up and restore history](/guides/backup-and-restore/).

## Actions are refused after an upgrade

If the app shows everything but refuses to start runs, save suites or change
settings with `503 upgrade_pending`, an upgrade is awaiting activation. Check it with
`docker compose run --rm setup upgrade status`. The fence refuses new
work until you [activate or roll back](/guides/upgrade/#check-the-new-version).

## Sign-in fails or the backend refuses to start with `configuration`

With network access, the sign-in screen names why a sign-in failed, and the backend log prints `Beetle Lab backend startup failed: configuration.` with a fixed hint when the `BEETLE_OIDC_*` settings are missing or invalid; [Sign in with your identity provider](/guides/sign-in-oidc/#why-sign-in-failed) lists both with what to do. API calls answer `sign_in_required` until you sign in again.

## Storage is slow

The data volume needs durable writes (fsync) at p99 of 100 ms or less; see [Storage](/start/install/#storage).
On slower storage, `docker compose logs backend agent` shows a line such as `{"component":"journal","event":"worker_failed","reason":"startup_timeout",…}`
(`journal` is the agent's database, `metadata` the backend's), and the service restarts:

- `startup_timeout`: opening or migrating the database made no progress for 5 s; a slow start
  that keeps finishing steps takes as long as it needs. The data volume is slow or stalled.
- `progress_timeout`: work was waiting, but nothing finished for 30 s. Writes that are slow but
  still completing, and a disk that pauses for less than that, do not cause it. A write in flight may
  have committed; restart checks it.
- `storage_failure` just after a `storage_slow` line for `postgres_statement`: PostgreSQL did not
  answer within 25 s (or the connection was lost). Check the database and its disk.

A shorter pause restarts nothing: requests wait for it to end, and the logs show `storage_slow`.

A container that stays `unhealthy` without restarting has a disk that stopped completing writes: it cannot exit before
its fsync returns, and Docker restarts only on exit. It recovers once the disk responds; else check the host.

A stall in result files restarts nothing: the service logs `storage_stalled` with an `owner` (`output_files`,
`upload_staging`, `staging` or `collection`), and `/healthz` (`unhealthy`) and `/health/ready` (`not_ready`) answer
503 naming `storage_stalled`. No new work starts: the app says "Storage is stalled; new runs are paused until it
recovers", a new run, export, upload or retention apply gets 503 `storage_stalled` and creates nothing, and a stalled
agent keeps runs queued. Running work, reads and cancelling go on. Once the disk answers it logs
`storage_stall_cleared` and takes new work again.

Measure the data volume, even while the services run, from the host:
`docker compose run --rm --no-deps setup check-storage` (or `./deploy/local/beetle check-storage` for the
[launcher](/start/install/#launcher-for-a-separate-directory)). The owner's session can run the same check over HTTP
with `POST /api/v2/installation/storage-check`. Each times 30 durable commits in a temporary directory on the data's
storage, removes it and reports, for example,
`{"status":"storage_checked","commits":30,"p50Ms":2.6,"p99Ms":7.1,"targetMs":100,"slow":false}`. With 30 commits,
p99 is the slowest one; above 100 ms it is `slow`. Fewer than 30 commits means it stopped at its 4 s limit. Run it a
few times: one slow commit can be noise, a high p50 is not. Setup and the launcher's `up` run it on every start and
only warn. The fix is faster storage: a local SSD, not NFS, SMB or a burst-credit cloud disk; [back up](/guides/backup-and-restore/) first.

## Setup stops with a code

The `setup` container prints one code on standard error and exits 1. Read it with `docker compose logs setup`.

| Code                              | Meaning                                                                                                                                                                                                            | What to do                                                                                                                                                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `upgrade_required`                | The images moved since the installation was set up, for example after `docker compose up --build` on a newer checkout                                                                                              | [Upgrade the installation](/guides/upgrade/), or start it with the images it was set up with. After a rollback: [retry](/guides/upgrade/#retry-without-a-command)                                                                                                                      |
| `image_unavailable`               | The Docker host does not have an image and could not download it; the next line names the image and Docker's reason. Nothing was changed                                                                           | Check the image name and the host's network, or bring the image in yourself (`docker pull` after `docker login` for a private registry, `docker load`, or a build), then run setup again                                                                                               |
| `upgrade_blocked ITEMS`           | An upgrade command refused; each item names a reason                                                                                                                                                               | See below                                                                                                                                                                                                                                                                              |
| `move_required`                   | The installation's data is still in the host folder from before the Docker volume, or a move is unfinished                                                                                                         | [Move it into the volume](/guides/move-data-to-volume/)                                                                                                                                                                                                                                |
| `move_blocked ITEMS`              | `setup move-data` refused; items name running containers or unfinished work                                                                                                                                        | See [Move data into the Docker volume](/guides/move-data-to-volume/#before-you-start)                                                                                                                                                                                                  |
| `store_move_required`             | An artefact store move stopped before it switched (the store did not answer, or the move was killed); the installation does not start until it finishes                                                            | Run the same `setup store move artefacts` command again, with the same `--to` and `--operation-id`                                                                                                                                                                                     |
| `conflict`                        | A running service still holds the installation                                                                                                                                                                     | Stop the services with `docker compose down` and run the command again                                                                                                                                                                                                                 |
| `binding_changed ITEMS`           | The instance name, installation folder or Docker socket differs from the ones the installation was set up with; items name each one (`agent_container`, `target_network`, `root`, `docker_socket`, `agent_origin`) | Start it with its original `BEETLE_HOME` (another `BEETLE_INSTANCE` is a separate installation with its own volume). Renaming an installation is not supported; set up a new one in another folder instead                                                                             |
| `binding_changed external_origin` | `BEETLE_ORIGIN`, or `--from` of `setup origin`, differs from the address the installation serves                                                                                                                   | Start it with the address it serves (unset `BEETLE_ORIGIN` for the default), or [change the address](/guides/private-network/#change-the-address-of-an-existing-installation)                                                                                                          |
| `origin_blocked ITEMS`            | `setup origin` refused; each item names a reason                                                                                                                                                                   | See below                                                                                                                                                                                                                                                                              |
| `network_access_required`         | `BEETLE_ORIGIN` or `BEETLE_BIND` is not a loopback address, but `BEETLE_ACCESS` is not `network`                                                                                                                   | Set `BEETLE_ACCESS=network` only if one person uses it over a private network; see [Open it over a private network](/guides/private-network/)                                                                                                                                          |
| `invalid_input`                   | A setting is malformed, for example an `http://` origin on another host, a trailing slash, or a `BEETLE_BIND` that is not an IPv4 address                                                                          | Use one `https://` origin with no path, and an IPv4 bind address                                                                                                                                                                                                                       |
| `recovery_required`               | Something other than the images differs from what the installation expects, or an upgrade found state it cannot trust. It also appears after an image name changed if Docker no longer holds the old tag           | For a changed image name, see [Image names](#image-names). Otherwise keep the installation directory and any upgrade backup exactly as they are; from the previous release after a rollback by 2.2.1 or earlier, see [Interrupted or refused](/guides/upgrade/#interrupted-or-refused) |

`upgrade_blocked` items:

| Item                                   | What to do                                                                                                                                                                                                                                   |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runs`, `exports` and other work names | Something is still in progress; see [the blocker table](/guides/upgrade/#before-you-start)                                                                                                                                                   |
| `engine_containers`, `agent_container` | Stop the services and wait for engine containers to exit                                                                                                                                                                                     |
| `release_not_supported`                | The installed release is below this release's floor, or newer than this release. The next line names the installed release and the floor; upgrade with a release whose floor it meets first. See [Upgrade an installation](/guides/upgrade/) |
| `not_awaiting_activation`              | `activate` needs a finished prepare; run prepare first                                                                                                                                                                                       |
| `no_pending_upgrade`                   | There is no upgrade to roll back                                                                                                                                                                                                             |
| `activated`                            | The upgrade was activated; rollback is no longer possible                                                                                                                                                                                    |
| `rollback_pending`                     | A rollback was interrupted; run `rollback` again to finish it                                                                                                                                                                                |
| `images_moved`                         | The images were rebuilt while an upgrade was open; roll back, then prepare again                                                                                                                                                             |
| `origin_change`                        | An address change was interrupted; run `setup origin` again with its operation ID to finish it                                                                                                                                               |

`origin_blocked` items:

| Item                                   | What to do                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------- |
| `engine_containers`, `agent_container` | Stop the services and wait for engine containers to exit                              |
| `upgrade`                              | Activate or roll back the open upgrade first                                          |
| `capacity_change`                      | Run the interrupted resource change again with its operation ID to finish it          |
| `origin_change_pending`                | Run the interrupted `setup origin` again with its operation ID to finish it           |
| `origin_history_full`                  | The installation has recorded 256 address changes; set up a new one in another folder |

`setup origin` reusing an operation ID with other addresses stops with `conflict`. Do not delete the data volume or its `upgrade/` or `origin/` directories to get past one of these codes. They hold your data and, during an upgrade, the only way back.

## Image names

An installation is pinned to image IDs, not to image names. You may change `BEETLE_AGENT_IMAGE`,
`BEETLE_ENGINE_IMAGE` or another image setting, and write it as `name:tag`, `name@sha256:…` or
`name:tag@sha256:…`. If the image itself changed, startup [upgrades](/guides/upgrade/).

Setup records the names it used. An installation last set up or upgraded by 3.7.0 or earlier may not have them, and
setup then works them out from the images on the host. If it stops with `recovery_required` after a name change, those
images are gone: run `docker compose -f docker-compose.previous.yml pull` with the previous release's file and start again.
For a source install, give the images it runs now the old names with `docker tag <image> <old name>`.
