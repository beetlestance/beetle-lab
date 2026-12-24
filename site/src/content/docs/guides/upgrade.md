---
title: Upgrade an installation
description: Move an installation to a new release's images with the offline upgrade command, check the new version, then activate it or roll back.
sidebar:
  order: 8
---

An installation is pinned to the images it was set up with. To upgrade, drain the installation
(Settings › Installation › Upgrade, so no run is in progress), keep the old file as
`docker-compose.previous.yml`, put the new release's `docker-compose.yml` in its place (or rebuild
from source) and start it:

```sh
docker compose up -d
```

`setup` sees that the images moved and migrates on start: it backs up the installation, runs the
numbered migration steps, health-checks the new backend and agent, then activates and lets them
start. It prints `Migrated; starting the new release.` and one JSON line with `"status":"upgraded"`.
If the health check fails it rolls back to the backup and stops; start the previous release with
`docker compose -f docker-compose.previous.yml up -d --no-build`. If work is still in progress
(`upgrade_blocked runs`, for example), nothing was changed: start the previous release, let the
work finish or drain it, then start the new one again. After a rolled-back upgrade, setup does not
retry on its own; run `docker compose run --rm setup upgrade` to try again, or see
[Retry without a command](#retry-without-a-command).

If it stops with `move_required` instead, first [move the data into the Docker volume](/guides/move-data-to-volume/). Skip the releases in between: each release names its **floor**, the oldest release it upgrades from (the release notes give it; `setup upgrade status` prints `releases.floor`), and one upgrade moves any installation at or above the floor straight to it. The steps below run the same upgrade by hand, one stage at a time.

## Before you start

:::caution[Back up a PostgreSQL metadata database first]
If the installation keeps its metadata in [your own PostgreSQL](/guides/bring-your-own-stores/#metadata-in-postgresql), back up that database with your own tools before you prepare. Without `CREATE` on the database the upgrade migrates its schema in place, and the only way back is to restore that backup together with the previous release's images (`docker-compose.previous.yml`). With `CREATE` it migrates a copy, and a rollback returns to the original on its own.
:::

:::caution[Configure OIDC before upgrading a network installation]
From this release, `BEETLE_ACCESS=network` requires [OpenID Connect sign-in](/guides/sign-in-oidc/). Before you upgrade, register a client, set the `BEETLE_OIDC_*` variables and `BEETLE_BACKEND_INTERNAL_ONLY=false` in `.env` before running the upgrade: its check starts the new backend, which refuses to start without them. Loopback installations need nothing.
:::

Let every run and export finish, or cancel them, then stop the services. An upload that has not finished does not need to: the upgrade keeps it. In **Settings › Installation › Upgrade**, **Check for upgrade** asks GitHub whether a newer release exists (nothing about the installation is sent); **Prepare upgrade** drains the installation: it refuses new work, counts what is still running and, once it reaches zero, shows **Ready to upgrade** with the host commands. **Cancel upgrade** lifts it.

The same screen lists **Pre-checks**, the things the upgrade would otherwise stop on, before you stop anything:

| Check         | Passes when                                                                                                                                                                                              |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release floor | This installation is at or above the newer release's floor. Opening **Prepare upgrade** reads that floor from GitHub once (nothing about the installation is sent); below it, upgrade to the floor first |
| Free space    | The data volume holds the backup plus a margin of 10 % of it, at least 256 MiB. The screen knows only a lower bound; the upgrade measures the whole installation again                                   |
| Metadata      | Always passes, but says how: SQLite metadata is in the backup; PostgreSQL with `CREATE` is copied first; PostgreSQL without it is migrated in place, shown as **Back up first** (see below)              |

A check that cannot be answered (no newer release known, free space not reported) says **Not known**, never **Passed**.

Before writing anything, the upgrade checks that nothing is in progress, else refuses naming each kind of blocker:

```text
upgrade_blocked engine_containers,runs
```

| Blocker                                                        | What to do                                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runs`, `executions`, `dispatch_outbox`                        | A run has not ended. Start the services, wait for it or cancel it                                                                                                                                                                                     |
| `exports`                                                      | An export has not ended. Wait for it or cancel it                                                                                                                                                                                                     |
| `output_deletions`, `output_sources`, `output_slots`           | Run output is still being collected or deleted. Start the services and let it settle                                                                                                                                                                  |
| `attempt_ownership`, names starting `journal_`                 | The agent still holds work. Start the services and let it settle. An attempt the agent closed without starting does not block                                                                                                                         |
| `engine_containers`, `agent_container`                         | A container is still running. Stop the services and wait for engine containers to exit                                                                                                                                                                |
| `docker_daemon`                                                | This is not the Docker daemon the installation was set up on                                                                                                                                                                                          |
| `insufficient_space`                                           | The volume cannot hold the backup plus its margin (10 %, at least 256 MiB). The next line gives the space needed and available. Free space, for example earlier upgrades' `upgrade/<operation>/` folders, or grow the volume; nothing was written     |
| `release_not_supported`                                        | The installation's release is below this release's floor, or newer than this release (downgrading is not supported). The next line names both. Upgrade first with a release whose floor it meets, then with this one; `status` shows `releases.floor` |
| `metadata_schema`, `journal_schema`, `recovery_control_schema` | A database is older than the floor's or newer than this release's. Do not edit it; restore it from a backup of the release the installation records                                                                                                   |

A refusal with `conflict` means a service still holds the installation: stop it and run the command again. `recovery_required` means something other than the images differs, or the images it was set up with are gone from the host (see [Image names](/reference/troubleshooting/#image-names)). Nothing was changed, so the previous version can start again.

## Run the upgrade

Run it from the installation directory with your usual variables, replacing `2.0.2` with the target release. The old file stays as `docker-compose.previous.yml`:

```sh
docker compose down
mv docker-compose.yml docker-compose.previous.yml
curl -fsSLO https://github.com/beetlestance/beetle-lab/releases/download/v2.0.2/docker-compose.yml
docker compose pull                       # source install: git pull && docker compose build
docker compose run --rm setup upgrade     # prepare
docker compose up -d                      # the new version, fenced: check it in the browser
docker compose down
docker compose run --rm setup upgrade activate
docker compose up -d
```

A source install keeps its file with `cp docker-compose.yml docker-compose.previous.yml` instead of `mv` and `curl`. Carry your own edits into the new file before `prepare`, and fetch that release's [maintenance files](/guides/backup-and-restore/). `setup upgrade` downloads any image it needs that is still missing, but without your `docker login`: for a private registry run `docker compose pull` first. Each `setup upgrade` command prints one JSON line and exits 0 on success, for example `{"operationId":"…","status":"awaiting_activation",…}`; on failure it prints the code on standard error and exits 1. One command may take up to 30 minutes.

## What prepare does

`docker compose run --rm setup upgrade` (or `setup upgrade prepare`) first checks that the volume holds the backup plus its margin (else `insufficient_space`, nothing written), then runs these steps, recording each one before moving on:

1. **Receipt.** Writes `upgrade/receipt.json` with the old and new image pins
   and schema versions, phase `backing_up`.
2. **Sealed backup.** Copies the whole installation, credentials included, and
   seals the copy with the SHA-256 of its manifest. Phase `applying`. Until this
   point nothing in the installation has changed.
3. **Fence.** Selects the new image pins and sets the upgrade fence in one
   atomic step (`configuration`), then updates any other file format that changed (`state`).
4. **Profiles.** Approves the new engine profiles in the agent's journal
   (`journal`).
5. **Migration.** Migrates the metadata database (`metadata`). With metadata in
   PostgreSQL the result names the path: `metadataPath` `schema_copy` (a migrated copy) or
   `in_place` (the schema itself, when the user may not create a schema).
6. **Health check.** Starts the new agent and backend behind the fence for up to
   120 s: the backend must serve, the agent offer capabilities, and both agree on the
   protocol and the journal (`health`). Then it stops them.
7. **Awaiting activation.** The phase becomes `awaiting_activation`.

A failed check prints `upgrade_blocked health_check,<cause>` (such as `capabilities_unavailable`) and one `upgrade_health_failed` line, then rolls back on its own (below; status `rolled_back`). Prepare again when awaiting activation changes nothing; with images unmoved it reports `unchanged`.

## Check the new version

Start the services with `docker compose up -d`. The app serves the new version behind the fence: you can look at everything, but it accepts no new work.

| While fenced                                                                             | Allowed                               |
| ---------------------------------------------------------------------------------------- | ------------------------------------- |
| Reading suites, runs, results, inputs, exports and settings                              | Yes                                   |
| Signing in, cancelling runs and exports, comparing runs, retention and deletion previews | Yes                                   |
| Starting runs or exports, saving suites, uploads, settings, pins, notes, deleting        | Refused                               |
| Changing capacity with the host command                                                  | Refused with `upgrade_blocked`        |
| Changing the address with `setup origin`                                                 | Refused with `origin_blocked upgrade` |

A refused action shows as `503 upgrade_pending`; nothing was changed. The app shows a **Beetle is paused for an upgrade** banner, and **Settings › Installation › Upgrade** shows the release, unfinished work and backup size. `/health/ready` reports `not_ready`. When you are satisfied, activate, either in the app or on the host.

## Activate

In **Settings › Installation › Upgrade**, **Activate…** lifts the fence at once; the next `docker compose up` records it on the host, and rollback is no longer offered.

On the host, with the services stopped, `docker compose run --rm setup upgrade activate` checks that the selected configuration matches the images on the host, removes the fence and records `activated`; running it again changes nothing. Do not rebuild between prepare and activate: every build gives the images new IDs, and activate then refuses with `recovery_required`. Roll back, then prepare again with the images you have.

## Roll back

Before activation only, `docker compose run --rm setup upgrade rollback` puts the installation back exactly as it was: with the services stopped, it verifies the backup's seal and the installation's identity, rebuilds the installation beside it, compares it entry by entry with the manifest and swaps it in, then moves `upgrade/receipt.json` into the operation's directory, so the previous release finds no receipt it cannot read (`status` still reports the rollback and its cause). After activation it is refused with `upgrade_blocked activated`. The rebuilt copy renumbers every folder, so runs prepared before the rollback need the offline [`reconcile`](/guides/reconcile-task-folders/) once before the agent can free their storage.

Rollback restores the data and the old image pins, but the directory holds the new release's file, so plain startup refuses with `upgrade_required`. Setup cannot start the previous release itself (it records only the agent and engine images); run `restore` from the result or `status`:

```sh
docker compose -f docker-compose.previous.yml up -d --no-build
```

With metadata in PostgreSQL, the result and `status` carry `metadataRollback`. `automatic`: the installation points at the untouched original schema again. `operator_backup`: the upgrade migrated the schema in place, which a rollback cannot undo. Restore the database backup you took before preparing, then start the previous release as above. Until you do, the previous release may refuse the migrated schema. Setup records the path before the migration runs, so it reports `operator_backup` even when the migration failed, and a failed migration leaves the schema as it was.

A release file's digests select exactly the old images, pulled again if Docker removed them; a source install's old tags still name them unless you rebuilt the same version. If setup still reports `upgrade_required`, the old images are gone: prepare the upgrade again.

## Retry without a command

When something else starts the containers for you, there may be no way to run `setup upgrade`. After a rollback, fix the
cause and start setup with the operation ID it prints:

```sh
BEETLE_RETRY_UPGRADE=5f0c1a52-7c39-4a55-9d0f-2f5d1c1e8b10
```

Put it in `.env` for Compose, or add it to the setup container's environment (`docker run -e`). Setup then upgrades as on
any other start. The value allows one try: if that rolls back too, setup prints a new ID. You can leave the setting in place.

## Longer runs

New installations allow runs of up to 35 minutes, which allows a 30-minute load; an installation set up before that keeps its 5. To raise it, set `BEETLE_MAX_RUN_TIME=35m` in `.env` (with the upgrade or later, when no run is unfinished) and `docker compose up -d`, and update remote agents.

## Interrupted or refused

Run the same command again. Every step is recorded and safe to repeat:

- Interrupted before the fence: nothing changed. After it, or in rollback: it continues.
- `upgrade_blocked images_moved`: images rebuilt mid-upgrade. Roll back, prepare again.
- `recovery_required`: status names `failedStep` and `cause`. Fix the cause (stop a leftover check container, restore the backup), then rerun that step: `rollback`, or `activate`. `history` keeps each earlier failure, so the rollback that recovers still shows it.
- `recovery_required` from the previous release's `setup origin` or `setup upgrade` after a rollback by 2.2.1 or earlier, which left its receipt in place: once `status` with the newer setup says `rolled_back`, move it aside with `docker compose run --rm --no-deps --entrypoint sh setup -c 'cd "$BEETLE_COMPOSE_HOME/upgrade" && mv receipt.json receipt.rolled-back.json'`.
- `upgrade_blocked origin_change`: an [address change](/guides/private-network/#change-the-address-of-an-existing-installation) is unfinished. Finish it with the same operation ID, then prepare.
- `upgrade_blocked store_unreachable`: artefacts are in [your own store](/guides/bring-your-own-stores/#upgrades), which did not answer. Bring it up, then prepare with both Compose files.

`upgrade_blocked upgrade_incomplete` at startup: run prepare again. `setup upgrade status` prints the phase and steps; `"status":"none"`: no upgrade is open.

## Where backups live

Everything sits in `upgrade/` in the data volume: `receipt.json` for the open operation, and one directory per operation with its backup, finished receipt and, after a rollback, the replaced installation under `replaced`. The backup is private (owner-only) and holds every credential of the installation; protect it like the installation. It is never removed for you: delete an operation's directory when you no longer need it, never while it is awaiting activation.

For long-term backups, use [Back up and restore history](/guides/backup-and-restore/).
