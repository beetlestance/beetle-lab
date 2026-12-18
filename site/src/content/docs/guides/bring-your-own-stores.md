---
title: Bring your own stores
description: Keep run results and exports in an S3-compatible store and metadata in a PostgreSQL database you run, set them up fresh or move an existing installation there and back, and know what happens when the store does not answer.
sidebar:
  order: 7.8
---

By default an installation keeps everything in its Docker volume. It can instead
publish run results and exports to an S3-compatible bucket that you run, and keep
its metadata in a [PostgreSQL database](#metadata-in-postgresql) that you run.
Staging, uploaded inputs and the agent's own records always stay in the volume.
Beetle Lab never hosts a store for you.

:::note[Which stores]
Release qualification runs against versitygw v1.12.0
(Versity's S3 gateway) on amd64 only. Other S3-compatible stores, AWS S3 included, should work
but are compatible, not qualified: releases make no calls to paid services.
PostgreSQL metadata is qualified against PostgreSQL 19 on amd64 by a release
profile that reports only until it has passed in a release.
:::

## Settings

Set these in the shell for every Compose command on the installation, and pass
the store overlay with the Compose file:

| Variable                     | Required | Purpose                                                                            |
| ---------------------------- | -------- | ---------------------------------------------------------------------------------- |
| `BEETLE_S3_BUCKET`           | yes      | Bucket name (3–63 lower-case letters, digits, `.` and `-`)                         |
| `BEETLE_S3_ENDPOINT`         | no       | `https://` or `http://` origin of a store other than AWS; no path                  |
| `BEETLE_S3_REGION`           | no       | Region, such as `us-east-1`                                                        |
| `BEETLE_S3_PREFIX`           | no       | Key prefix inside the bucket, such as `beetle/lab`                                 |
| `BEETLE_S3_FORCE_PATH_STYLE` | no       | `true` for stores that need path-style addresses, and for a bucket name with a `.` |

Credentials come only from the standard AWS variables (`AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_REGION`). The installation
never records them.

Each release publishes `compose.stores.yml` next to its `docker-compose.yml`;
in a checkout it is in the repository root. Put it next to the Compose file and
add it to **every** command, for example:

```sh
docker compose -f docker-compose.yml -f compose.stores.yml up -d
```

The overlay gives only setup and the backend a network to reach the store. The
agent and the k6 engines never reach it.

## Set up a fresh installation

With the settings exported, start a new installation with both files. Setup
first writes a small marker object, `<prefix>/beetle-installation.json`, and only
then creates the installation and records the store in it. If the store does not
answer, setup stops with `io` and creates nothing; if the prefix already holds
another installation's marker, it stops with `conflict`.

From then on every start checks that the settings equal the recorded ones and that
the bucket still holds this installation's marker. A dropped or changed setting,
or a missing marker, stops setup or the backend with `binding_changed`. There is no
fallback to local files. Setting `BEETLE_S3_*` on an existing installation does not
switch it either: it stops with `binding_changed` until you move the artefacts.

## Move artefacts

An existing installation moves its run results and exports with one command. Stop
the services first, wait for runs, exports and deletions to finish, and pick a new
operation ID:

```sh
docker compose stop backend agent
docker compose -f docker-compose.yml -f compose.stores.yml run --rm --no-deps \
  setup store move artefacts --to external --operation-id "$(uuidgen)"
```

It copies every artefact, checks each copy, and only then switches the
installation to the bucket. It prints one JSON line with `"status":"moved"`. Then
start with both files. To bring the artefacts back to the volume, run the same
command with `--to local` and the recorded settings still exported, then start
without the overlay.

- The source copies are kept. Delete them yourself once you no longer need them.
- An interrupted move resumes: run it again with the same `--to` and
  `--operation-id`. Until it finishes, setup and the backend stop with
  `store_move_required`.
- `move_blocked` names what is still running or unfinished. A copy that fails its
  check stops the move without switching, and the old store stays in use.

## Metadata in PostgreSQL

Metadata can live in a PostgreSQL 19 database that you run, next to the
installation. Export `BEETLE_DATABASE_URL`
(`postgres://user@host:5432/database`, TLS with `sslmode=verify-full` by default),
`BEETLE_DATABASE_PASSWORD_FILE` and, for a private CA, `BEETLE_DATABASE_CA_FILE`.
The two files are paths inside the setup and backend containers: mount them
yourself, readable only by the container's user. The overlay passes the names.

A fresh setup with these set checks the server version and the user's privileges,
then creates the schema and a marker row naming the installation in one
transaction, and records the database. A database with other tables or another
installation's marker stops it with `conflict`. To move an existing installation
there, or back with `--to local`, stop the services and run:

```sh
docker compose -f docker-compose.yml -f compose.stores.yml run --rm --no-deps \
  setup store move metadata --to external --operation-id "$(uuidgen)"
```

It copies every table in one transaction and compares row counts and a digest of
each table before it commits; a mismatch rolls back and nothing switches. The
local `metadata.sqlite` is kept as `metadata.sqlite.moved-<operation>`.

:::caution[Round trips]
Every request makes several database round trips, so the database must be close:
the supported round-trip time is 1 ms or less. Setup and the move measure it and
print `metadata_store_slow` with the measured median when it is higher. It is a
warning, not a refusal; the output records it as `metadataStore.roundTrip`.
:::

Back up the database before every upgrade. When the database user has `CREATE`
on the database, `setup upgrade` copies the metadata into a new schema in the same
database, `beetle_<operation>`, checks every table against the original, and only
then points the installation at the copy; the copy needs as much space again while
both exist. If the new version fails its check, the rollback points it back at the
untouched original. After an activation the previous schema is kept until the next
upgrade, which removes it; the schema a fresh setup or a move created is yours to
remove.

Without `CREATE` the upgrade migrates the bound schema in place, in one transaction:
if any part of it fails, the schema stays exactly as it was. Nothing asks you to
confirm. There is no old copy afterwards, so a rollback cannot return the metadata:
`setup upgrade status` and the rollback's result say `"metadataPath":"in_place"`
and `"metadataRollback":"operator_backup"`. To go back, restore your database backup
and start the previous release (see [roll back](/guides/upgrade/#roll-back)). After
a schema copy they say `"schema_copy"` and `"automatic"`. A database that does not
answer stops the upgrade with `upgrade_blocked store_unreachable`. Capacity changes
write the settings in the bound schema.

## When the store does not answer

Beetle Lab keeps running. The app shows "The artefact store is unreachable; new
runs are paused until it answers", `/healthz` reports `object_store_unreachable`,
`GET /api/v2/capacity` answers `accepting: false` with that reason, and:

- New runs, exports and retention applies get a retryable 503 `storage_unavailable`.
- Downloads, export scripts and charts that read from the store get the same 503.
  Nothing is reported missing.
- Results of runs that finish meanwhile wait in local staging and are published
  when the store answers. Deletions wait too: a result counts as removed only after
  the store confirms it is gone.
- The installation status reports `storeStatus` with `unreachable`.

All of this clears on its own when the store answers again; nothing restarts.

:::caution[Starting the whole stack while the store is down]
While the store does not answer, the backend's health check fails, and the web
frontend waits for a healthy backend before it starts. A backend that is already
running keeps serving the API and the frontend keeps working, but a fresh
`docker compose up` with the store down leaves the UI unavailable until the store
answers. Bring the store up first.
:::

A marker that disappears, or is replaced by another installation's, is not an
outage: the backend stops with `binding_changed`.

## Backups

Cold backup refuses an installation whose artefacts or metadata are in your
store: it stops with `external_store` before it touches anything, because Beetle
Lab cannot snapshot your bucket or database. Protect them with their own tools. To
take a full [backup](/guides/backup-and-restore/), move the artefacts and the
metadata back to local disk first, then back up as usual.

## Upgrades

Upgrade with both files and the settings exported, as in
[upgrade an installation](/guides/upgrade/). Before it changes anything, prepare
reads the bucket's marker. If the store does not answer it stops with
`upgrade_blocked store_unreachable`; if the marker is missing it stops with
`binding_changed artefact_store`. The new version's health check reaches the store
the same way. Objects in the bucket are never rewritten, so a rollback leaves them
as they are.
