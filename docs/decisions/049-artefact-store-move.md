# Decision 049: Moving published artefacts between local disk and S3

Status: accepted on 13 December 2026. It refines the "Moving" part of
[decision 044](044-bring-your-own-store.md) and amends
[decision 038](038-moved-output-removal.md), whose review trigger ("a second move or restore
path") this is.

## Decision

`setup store move artefacts --to external|local --operation-id <uuid>` copies every published
artefact (run output slots and export artefacts) to the other store, verifies each copy, then
switches the binding with one selector rename. It resumes by operation ID. It runs with both
leases held and under the upgrade quiescence checks: no unpublished output slot and no
deletion intent with pending files.

**Sources are kept.** As decision 044 says, the move never deletes the source copies; the
operator removes them. Retention after the move removes copies in the new store only.

**Fact.** Setup writes `backend/artefact-move.json`, mode 0600, at most 1 KiB:
`{version: 1, operationId, state: "copying" | "switched", to: "local" | "s3", movedAt}`
(`movedAt` is null while copying). `copying` is written before the first byte is copied;
`switched` right after the selector rename. Ordinary setup reprojects it. A backend that
finds `copying` refuses to start with the new code `store_move_required`, whose hint is to
rerun the move with the same operation ID.

**Moved objects in S3.** Recorded identities are never rewritten. With a `switched` fact whose
target is S3, an object whose identity is the recorded local one is read and removed when all
of these hold: its `x-amz-meta-beetle-*` metadata names the record's token, SHA-256 and this
installation, and `beetle-move` equals the fact's `operationId`; `LastModified` is no later
than `movedAt`; its length equals the record's bytes; and either its single-part stored
`x-amz-checksum-sha256` equals the record's SHA-256, or one full SHA-256 read pinned at the
start matches. The move uploads single-part whenever the object size allows.

**Moved files on disk.** Decision 038's removal rules apply to files moved from S3. Their
`movedAt` bound is the later of `move.json`'s and `artefact-move.json`'s.

**Target.** An S3 target is accepted when its marker is absent (written with
`If-None-Match: *`) or is this installation's own. An existing object under a key, or an
existing local file, is accepted only when it is the same artefact (metadata and checksum for
S3; size, mode and SHA-256 locally). Anything else stops the move with `conflict`.

**Operator flow** (plan open question 1). Setting or removing `BEETLE_S3_*` on an existing
installation is refused with `binding_changed` until a move switches the binding. `--to
external` is the one command allowed to run with `BEETLE_S3_*` set and no `stores` entry;
`--to local` needs the environment to match the binding. After the switch the operator sets
or removes `BEETLE_S3_*` to match.

## Why

Without a move-specific proof, every read of a moved artefact would fail the S3 identity
check and fence the runtime, and the move must not rewrite metadata (decision 038). Keeping
sources makes a failed or regretted move recoverable without a backup. A distinct refusal
code keeps an interrupted artefact move apart from the data-directory move's
`move_required`.

## Alternatives

- Delete sources after the switch: rejected for now. It removes the only way back short of a
  backup, and decision 044 already chose to keep them.
- Rewrite recorded identities to S3 ones during the move: rejected. Decision 038 refuses
  metadata rewrites by a move, and a half-rewritten table is a new recovery state.
- Require an empty target: rejected. The client has no LIST, and a move back after a
  previous move always finds this installation's own copies.
