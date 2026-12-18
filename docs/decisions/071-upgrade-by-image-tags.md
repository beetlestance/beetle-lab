# Decision 071: The app prepares an upgrade; the operator changes the image tags

Status: accepted on 18 December 2026; partly built on 18 December 2026: the notice and the
preparation's pre-checks (release floor, metadata path, free space with a margin of 10 %, at least
256 MiB, also refused by `setup upgrade prepare` as `insufficient_space`). The migration on start is
not built; how its safe copy is taken and restored is for the plan (Consequences). It settles item "12b" of earlier plans (upgrade on
start and a rollback API): the upgrade on start stays, an upgrade the app performs itself does not.
Current behaviour: [upgrade](../system/contracts/upgrade.md) and the release check in
[web UI](../system/contracts/web-ui.md).

## Context

Today the browser's release check shows when a newer release exists, and Settings › Installation ›
Upgrade's Prepare upgrade drains the installation. The operator then stops the services, swaps the
Compose file and images, and runs `setup upgrade` on the host, which copies the data root, migrates,
health-checks and leaves activate or rollback to the operator. An upgrade the app carries out
itself cannot work once the services are scaled or run on a platform the operator manages (Compose
files, orchestrator manifests, image registries and host setup belong to them): the app cannot
replace its own images or restart its own containers there.

## Decision

- **No self-upgrade in place.** The app never pulls images, rewrites deployment files or restarts its
  own services.
- **The app notifies.** It shows that a newer release is available, as the release check does now.
- **The app prepares.** Preparing an upgrade drains the installation and runs the pre-checks the
  upgrade would otherwise fail on, before anything stops: the release floor (the installed release
  must be at or above the target's), store privileges (for PostgreSQL, whether the schema copy can be
  made or the upgrade will migrate in place, [decision 067](067-in-place-postgres-upgrade.md)) and
  free disk space for the upgrade's safe copy of the data root. Each failed check is named.
- **The operator upgrades.** They change the image tags in their own system (Compose file,
  environment or orchestrator), as they deployed it.
- **The new version migrates on start.** Started on an installation at a supported older release,
  it runs the upgrade's steps itself (safe copy, numbered migrations, health check) instead of
  stopping with `upgrade_required` for a host command.

## Rejected

- **An in-app upgrade that replaces images**: impossible under scaling or a platform the operator
  controls, and it needs the Docker or platform control the app should not hold ([decision 018](018-docker-host-trust-boundary.md)).
- **A rollback API that switches images**: for the same reason; going back is also a tag change by
  the operator.
- **Keep only the host command**: it does not fit platforms without a `docker compose run` step.

## Consequences

- The pre-checks close the upgrade guide's missing free-space check.
- How a migration on start reports progress and failure, how the sealed copy is restored when the
  operator returns to the previous tags, and what becomes of the `setup upgrade` command are set by
  the plan, within [decision 043](043-upgrade-floor.md)'s floor rules.
- Where the metadata was migrated in place, going back is the operator's own backup (decision 067).
