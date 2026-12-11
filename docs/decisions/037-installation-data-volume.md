# Decision 037: Installation data lives in a Docker volume

Status: accepted on 27 November 2026. Amends the Compose profile in
[installation](../system/contracts/installation.md), the staging mounts of
[decision 006](006-agent-staging.md) and resolves the review trigger of
[decision 029](029-durable-staging-identity.md).

## Decision

All of a Compose installation's data moves from the host folder `.beetle/` into
one local-driver named volume, `beetle-<instance>-data`: configuration, receipts,
the metadata and journal databases, backend outputs and inputs, agent staging, the
bootstrap gate and the `upgrade/` and `origin/` records. The volume root is the home.

- **Same paths inside.** Setup, backend and agent mount the volume at the absolute
  path they use today (`$BEETLE_HOME` and its subpaths), so configuration files,
  receipts and recorded staging paths keep their values. Nothing recorded is
  rewritten, and engine profiles and their digests do not change: the agent learns
  the volume from its own inspected mount and keeps it in memory.
- **Engine mounts.** An engine's `input`, `output` and `secrets` folders become
  volume mounts of that volume with `VolumeOptions.Subpath` set to the task's
  relative path, read-only exactly as today. The agent verifies the volume name,
  driver and subpath where it verified the bind source. The live
  mailbox volume ([decision 013](013-live-metric-mailbox-custody.md)) is unchanged.
- **Agent root check.** The staging root must be a volume mount of the recorded
  volume at the recorded path, read-write. Per-start device and inode checks from
  decision 029 stay as they are.
- **Existing installations** move once, offline, with
  `setup move-data --operation-id <uuid>`. It refuses while a service or engine
  container runs, copies every file with mode and bytes, verifies each digest in
  the volume, then refuses and removes the copy if the copied installation has
  unfinished work. The outcome is recorded in `move/record.json`; a rerun with the
  same ID resumes or changes nothing. The host folder, seen read-only, is left
  untouched as the user's backup; Beetle never deletes it.
- **New installations** create the volume directly. Setup sees `BEETLE_HOME` on the
  host read-only and refuses `move_required` while pre-volume data sits there.
- **Maintenance.** Backups, requests and restored history live under `maintenance/`
  in the volume; docs give `docker run … tar` to copy a backup out.

## Why

On Docker Desktop for Mac a bind mount crosses VirtioFS to macOS, where endpoint
scanning sees every SQLite write. On 25 November both the metadata and journal
workers made no progress for 5 s at the same moment, during a live run, and both
services restarted. The live mailbox volume, on the VM's own disk, did not stall.
A volume also ends the inode renumbering that decision 029 had to work around; its
review trigger is met, and its per-start checks stay as a guard.

## Alternatives

- Move only the two databases: rejected. Two storage profiles in one installation
  and outputs and staging still cross VirtioFS.
- Exclude `.beetle` from the scanner: not available on managed machines.
- Raise the 5 s progress timeout: rejected. It hides a stall instead of removing it.

## Consequences

- Docker Desktop's VM disk now bounds storage; the storage allocation is checked
  against the filesystem the services see, as today.
- "Clean / Purge data" in Docker Desktop, or `docker volume rm`, deletes all
  history. Docs warn; uninstall keeps the volume unless asked.
- Linux hosts behave as before apart from the mount type.

## Review triggers

Revisit if Docker drops volume subpath mounts, or if a profile needs host-visible
outputs.
