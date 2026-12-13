# Decision 046: Raw k6 stderr is kept as a bounded artefact and served for 90 days

Status: accepted on 13 December 2026. Amends
[decision 028](028-enum-only-native-diagnostics.md): the enum-only artefact stays as it
is, and a second, raw artefact is added beside it. The user chose the default of 90 days
and asked for it to be configurable.

## What existed

k6 writes its JSON log to stderr. The wrapper parsed each line once, kept only the enum
records of `k6-diagnostics.json` and the counts of `k6-warnings.json`, and discarded the
text. Above 64 KiB of stderr the process fails `diagnostic_limit`. stdout is the metric
stream, reduced to numeric artefacts. Engine containers run with Docker logging `none`,
and the agent and backend keep no other per-attempt log.

## Decision

- **What.** The wrapper tees stderr into `k6-native-log.txt` (kind `k6-native-log`),
  byte for byte. The file is at most 65536 bytes. Longer input keeps a UTF-8-safe prefix
  of at most 65280 bytes and one fixed marker naming the kept and observed byte counts;
  a stream that never reached EOF gets an early-end marker instead. Nothing observed
  means no artefact. The bytes never enter result mapping, labels or other artefacts.
- **Where.** It is an ordinary declared, sealed artefact. Collection, transfer,
  publication, custody and download are unchanged. Its 64 KiB are carved from the
  numeric MiB, as the diagnostics were, so the minimum output budget does not move.
- **Expiry.** The backend decides at read time. The content route serves the file only
  while `now < Run.requestedAt + days`, the age rule's own clock, or while the Run is
  pinned. Otherwise it answers 410 `artifact_expired`. The listing still names the
  artefact, so pages and cursors stay stable. Nothing is deleted early: the bytes go
  with the Run through the existing deletion, retention Apply and retired-workspace
  reclaim, which free them through settlement.
- **Knob.** `BEETLE_K6_RAW_LOG_DAYS` on the backend, passed through Compose. It is
  absent or 90 by default, 1 to 365000 (the age rule's range), or 0 for off: never
  served, even when pinned. Any other value fails startup with `configuration`.

## Why

The user wants the raw text to investigate failures that the enums hide. Decision 028's
risk still holds: stderr can carry URLs, response text and secrets. Bounding the time
for which it is served, rather than refusing to store it, is the user's trade-off. A
read-time gate is exact at the boundary and needs no migration, no clock-driven writer
and no new deletion authority. It also holds in restored history, which runs no
background work, because the viewer applies the same rule to its own clock.

A setting leaf would need a schema change, a migration and a change to the installed
configuration digest ([decision 031](031-installed-defaults.md)). The backend's other
startup choices (`BEETLE_ACCESS`, the listener) are environment variables. Pins
follow [decision 034](034-retired-namespace-reclamation.md): a pin is an explicit
instruction to keep one Run.

## Alternatives

- **Delete the file at 90 days.** Rejected for now. Removing one artefact of a published
  Run needs per-file deletion records on the backend, an early cleanup path on the
  agent, and settlement and retirement inventories that accept a missing file. Each of
  these is a new authority in the strictest code in the product.
- **Exact-value secret redaction.** Rejected. The wrapper never opens secret files.
- **A separate unsealed store.** Rejected. There is no channel out of the engine
  container other than declared artefacts.
- **A per-workspace setting.** Deferred until someone asks for different windows.

## Consequences

- Until the Run is deleted, an expired log stays on the backend and agent volumes and
  in cold backups. Backups were already confidential. An operator who wants it gone
  deletes the Run or applies retention.
- Exports never carry it: a standalone export's only artefact is the script.
- Upgrade: no migration. Runs from before this release have no raw log. Changing the
  knob changes what is served at once, in both directions, because nothing was deleted.
- `0` turns off reads, not capture; the 64 KiB are still reserved and written.

## Review triggers

Revisit if expired logs become a material share of storage, if early physical removal
is wanted for privacy, if the engine gains a structured diagnostic channel, or if
operators need the window per workspace.
