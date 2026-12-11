---
title: Upgrade an installation
description: Move an installation to a new release's images with the offline upgrade command, check the new version, then activate it or roll back.
sidebar:
  order: 8
---

An installation is pinned to the images it was set up with. When the images
change, after you download a newer release's Compose file or rebuild from source,
normal startup refuses to move to them and the `setup` container stops with:

```text
upgrade_required
Images moved: stop services, then run `docker compose run --rm setup upgrade`.
```

The backend and agent wait for `setup` to succeed, so they do not start. Nothing
has changed yet. If it stops with `move_required` instead, first
[move the data into the Docker volume](/guides/move-data-to-volume/). The offline upgrade moves the installation to the new images in
deliberate steps: back up, migrate, check, then activate or roll back.

:::caution[What is not built yet]

- Only the previous release can be upgraded (N−1). An installation older than
  that refuses with `recovery_required`; skipping releases is not supported.
- Nothing checks the new version for you or rolls back on its own. You check it
  and you decide.
- There is no free-space check. The backup is a full copy of the installation,
  so make sure the disk holds that much again before you start.
- The upgrade runs on the host; the app only shows its status (see below).
  :::

## Before you start

Let every run and export finish, or cancel them, then stop the services. An
upload that has not finished does not need to: the upgrade keeps it, and you can
resume it, or delete it, once the new version is running.
The upgrade checks offline, before it writes anything, that nothing is in
progress. If something is, it refuses and names each kind of blocker:

```text
upgrade_blocked engine_containers,runs
```

| Blocker | What to do |
| --- | --- |
| `runs`, `executions`, `dispatch_outbox` | A run has not ended. Start the services, wait for it or cancel it |
| `exports` | An export has not ended. Wait for it or cancel it |
| `output_deletions`, `output_sources`, `output_slots` | Run output is still being collected or deleted. Start the services and let it settle |
| `attempt_ownership`, names starting `journal_` | The agent still holds work. Start the services and let it settle. An attempt the agent closed without starting does not block |
| `engine_containers`, `agent_container` | A container is still running. Stop the services and wait for engine containers to exit |
| `docker_daemon` | This is not the Docker daemon the installation was set up on |

A refusal with `conflict` means a service still holds the installation: stop it
and run the command again. `recovery_required` means something other than the
images differs from what the installation expects; the upgrade will not guess.

## Run the upgrade

Run it from the installation directory with your usual variables, replacing `2.0.2`
with the target release. The old file stays as `docker-compose.previous.yml`:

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

A source install skips `mv` and `curl`. Carry your own edits into the new file before
`prepare`, and fetch that release's [maintenance files](/guides/backup-and-restore/).

Each `setup upgrade` command prints one JSON line when it succeeds, for example
`{"installationId":"…","operationId":"…","status":"awaiting_activation",…}`,
and exits 0. On failure it prints the code on standard error and exits 1. One
command may take up to 30 minutes.

## What prepare does

`docker compose run --rm setup upgrade` (or `setup upgrade prepare`) runs these
steps, recording each one before moving on:

1. **Receipt.** Writes `upgrade/receipt.json` with the old and new image pins
   and schema versions, phase `backing_up`.
2. **Sealed backup.** Copies the whole installation, credentials included, and
   seals the copy with the SHA-256 of its manifest. Phase `applying`. Until this
   point nothing in the installation has changed.
3. **Fence.** Selects the new image pins and sets the upgrade fence in one
   atomic step (`configuration`).
4. **Profiles.** Approves the new engine profiles in the agent's journal
   (`journal`).
5. **Migration.** Migrates the metadata database (`metadata`).
6. **Awaiting activation.** The phase becomes `awaiting_activation`.

Running prepare again when it is already awaiting activation changes nothing.
If the images did not move, it reports `unchanged`.

## Check the new version

Start the services with `docker compose up -d`. The app serves the new version
behind the fence: you can look at everything, but it accepts no new work.

| While fenced | Allowed |
| --- | --- |
| Reading suites, runs, results, inputs, exports and settings | Yes |
| Signing in, cancelling runs and exports, comparing runs, retention and deletion previews | Yes |
| Starting runs or exports, saving suites, uploads, settings, pins, notes, deleting | Refused |
| Changing capacity with the host command | Refused with `upgrade_blocked` |
| Changing the address with `setup origin` | Refused with `origin_blocked upgrade` |

A refused action shows as `503 upgrade_pending`; nothing was changed. The app shows a
**Beetle is paused for an upgrade** banner, and **Settings › Installation › Upgrade** shows
the release, unfinished work and backup size. `/health/ready` reports `not_ready`.

When you are satisfied, stop the services and activate.

## Activate

`docker compose run --rm setup upgrade activate` checks that the selected
configuration matches the images on the host, removes the fence and records
`activated`. Start the services again and new work is accepted. Running it again
changes nothing. Do not rebuild between prepare and activate: every build gives
the images new IDs, even with no source change, and activate then refuses with
`recovery_required`. Roll back, then prepare again with the images you have.

## Roll back

Before activation only, `docker compose run --rm setup upgrade rollback` puts the
installation back exactly as it was. With the services stopped, it verifies the
backup's seal and the installation's identity, rebuilds the installation beside
the current one, compares it entry by entry with the manifest, then swaps it in.
After activation, rollback is refused with `upgrade_blocked activated`.

Rollback restores the data and the old image pins, not the old images; startup
reports `upgrade_required` until the pinned images are back. For a release install,
`mv docker-compose.previous.yml docker-compose.yml` and `docker compose up -d`: its
digests select exactly the old images, pulled again if Docker removed them.

For a source install, note the image IDs under `from` in
`docker compose run --rm setup upgrade status`, check each with
`docker image inspect <id>`, point each tag back at its ID
(`docker tag <agent id> beetle-lab-agent:rewrite`, likewise `beetle-lab-k6` and
`beetle-lab-k6-export` for the engines), then `docker compose up -d` with no
`--build`. A rebuild from the old checkout gives new IDs that do not satisfy the
pins; if an old image is gone, prepare the upgrade again with the new images.

## Interrupted or refused

Run the same command again. Every step is recorded and safe to repeat:

- Interrupted before the fence was set: nothing in the installation has
  changed, and prepare takes a fresh backup.
- Interrupted after: prepare continues from the next unfinished step.
- Interrupted during rollback: rollback completes the swap it had started.
- `upgrade_blocked images_moved`: the images were rebuilt while an upgrade was
  open. Roll back, then prepare again.
- `upgrade_blocked origin_change`: an
  [address change](/guides/private-network/#change-the-address-of-an-existing-installation)
  is unfinished. Finish it with the same operation ID, then prepare.

`docker compose run --rm setup upgrade status` prints the phase and steps done;
`"status":"none"` means no upgrade is open.

## Where backups live

Everything sits in `upgrade/` in the data volume: `receipt.json` for the open
operation, and one directory per operation with its backup and finished receipt. A
rollback keeps the replaced installation there too, under `replaced`.

The backup is private (owner-only) and contains the agent token and every other
credential of the installation. Protect it like the installation itself. It is
never removed for you: delete an operation's directory when you no longer need
it, and never while that operation is awaiting activation.

For long-term backups, use [Back up and restore history](/guides/backup-and-restore/).
