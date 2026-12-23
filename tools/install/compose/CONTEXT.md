# Compose packaging setup

Entry index.ts captures explicit Compose values, prepares the finite empty mount
skeleton through retained descriptors, drops socket/runtime identity and owns a
separate bootstrap lock. Fresh initialization delegates to the offline provisioner;
ready checking reuses shared configuration/image-pin validation without Journal IO.
images.ts first downloads missing images, still as root and before the home changes: a failed pull
must leave a fresh volume fresh, since a prepared but empty home is `unsafe_root`.
Arguments `upgrade [action]` run the explicit offline upgrade (../upgrade/) under the
same home and gate; the home may then also hold `upgrade/`. Moved images print the command;
after a rollback, previous.ts adds `restore` (the previous release's own Compose file) to the
result and to an `upgrade_required` refusal; `BEETLE_RETRY_UPGRADE=<operation>` lets ordinary setup retry it once.
`origin --from <origin> --operation-id <uuid>` (origin.ts) runs ../origin/ the same way,
targeting BEETLE_ORIGIN; its records live in the home's `origin/`. The home is the data
volume's root (decision 037): `move-data --operation-id <uuid>` runs ../move/ from the
read-only BEETLE_COMPOSE_HOST_HOME view; a fresh home beside host data, or an unsettled
move, is `move_required`. `maintenance/` is free for backup and history work.
`store move artefacts --to external|local --operation-id <uuid>` (store-move.ts) runs ../store-move/
under the same gate; other commands refuse an unswitched artefact move (`store_move_required`).
Ordinary setup and `check-storage` run the warn-only storage probe (../src/storage.ts) there.
An existing root's request keeps its baseline settings and policy before the gate
opens (../src/installed-request.ts, decision 031); changed recorded bindings print
`binding_changed` with fixed names and a fixed hint. options.ts admits a non-loopback
origin/bind only with BEETLE_ACCESS=network and HTTPS (decision 032); an origin other than the
one served is `external_origin`.

home.ts owns canonical private directories; gate.ts serializes only configuration
preparation, never engine authority. Partial/conflicting state is preserved. No
recursive permission repair, token replacement or authority fallback is allowed.

The lock outlives file originals and cleanup. Root capabilities are used only to
prepare empty directories and drop privileges; existing non-root startup follows.
Contract: docs/system/contracts/installation.md.
Checks: tools/install/test/compose*.test.ts and explicit native Compose qualification.
