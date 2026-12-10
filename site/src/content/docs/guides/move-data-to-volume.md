---
title: Move data into the Docker volume
description: Copy an installation set up before data moved into a Docker volume, once, then upgrade it as usual.
sidebar:
  order: 7.9
---

Beetle Lab keeps all of an installation's data in one Docker volume,
`beetle-<instance>-data` (`beetle-lab-data` by default). Installations set up
earlier kept it in a host folder, `.beetle/` in the checkout or `BEETLE_HOME`.
After you update the checkout, such an installation does not start. `setup`
stops with:

```text
move_required
Installation data now lives in a Docker volume. …
```

Nothing has changed yet. Move the data once with the steps below. The host
folder is only read: it stays exactly as it was, as your copy of the old
installation.

## Why a volume

On Docker Desktop, a host folder reaches the containers through file sharing,
where endpoint security scanners inspect every database write. Those pauses
stopped the metadata and journal databases together and restarted both
services. A volume stays on the Docker machine's own disk. On Linux nothing
changes apart from where the data lives.

## Before you start

Let every run and export finish, or cancel them, **before you update the
checkout**. The move checks the copy and refuses unfinished work, and the
updated version cannot finish runs started by the old one:

```text
move_blocked runs,journal_attempts
```

The blocker names are the ones listed in
[Upgrade an installation](/guides/upgrade/#before-you-start). `move_blocked services`
or `engine_containers` means a container is still running: stop the services and
wait for engine containers to exit. If work is unfinished, check out the previous
release, start it, let the work settle, then come back.

The Docker machine needs room for a full copy. On Docker Desktop that is the
disk limit under **Settings › Resources**.

## Move and upgrade

From the checkout, with the same `BEETLE_HOME` and `BEETLE_INSTANCE` you always use:

```sh
docker compose down
git pull
docker compose build
docker compose run --rm --no-deps setup move-data --operation-id "$(uuidgen | tr A-Z a-z)"
docker compose run --rm setup upgrade     # this release moves the images too
docker compose up -d
# check the new version, then
docker compose down
docker compose run --rm setup upgrade activate
docker compose up -d
```

`move-data` copies the folder's `data`, `bootstrap.sqlite`, `upgrade` and
`origin` into the volume with the same bytes and permissions, reads every file
back and compares its SHA-256, then checks the copy for unfinished work. It
prints one JSON line with `"status":"moved"` and the number of entries and bytes.
After a refused or interrupted move, `setup` keeps refusing with `move_required`
until you run the same command again with the **same** operation ID; it starts
the copy over. Running it after it succeeded changes nothing.

## Afterwards

Paths inside the containers are unchanged, so recorded configuration and results
keep working. To read a file from the volume:

```sh
docker run --rm -v beetle-lab-data:/v:ro alpine cat /v/data/config/installation.json
```

Keep the old host folder until you have checked the moved installation, then
delete it yourself. Beetle never deletes it.

:::danger[The volume is your installation]
`docker volume rm`, `docker compose down --volumes` and **Clean / Purge data** in
Docker Desktop delete every suite, run and result. Back up with
[Back up and restore history](/guides/backup-and-restore/).
:::
