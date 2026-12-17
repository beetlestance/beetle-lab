# Move artefacts and metadata between local and external stores

Decision 049. `moveArtefactStore` is `setup store move artefacts --to external|local
--operation-id <uuid>`. The caller resolves the installed request without the store
comparison (`installedRequest` with `storeMove`); `decide` compares the environment itself:
`--to external` needs `BEETLE_S3_*` and no `stores`, `--to local` the recorded settings.

Order: selector `ready`, both startup leases for the whole move, then `quiescence.ts` (the
upgrade checks: no unfinished upgrade, no live agent or engine, no unpublished slot and no
pending deletion, this release's metadata schema). Then the record (`record.ts`,
`<home>/store-move/artefacts.json`), the backend fact `copying`, the marker (S3 target), then
`copy.ts` page by page from `cold-inspection/` with a checkpoint per page. Then `switching`
with `movedAt` (no earlier than any copy's `Last-Modified`), one selector rename
(`selector.ts`), the fact `switched` and the record `switched`. A rerun with the same ID
resumes at the step it stopped; a switched ID replays as `unchanged`.

Copies: local to S3 through `openS3ArtefactMover` (single-part up to 8 MiB, move metadata,
HEAD check); S3 to local through the adapter's read (identity or the earlier move's proof,
whole SHA-256), an exclusive 0600 sibling, a no-overwrite link, then a full re-read
(`local.ts`). An existing same artefact is kept; anything else is `conflict`. A source or copy
that fails verification, or a conflict, records `failed` and restores the previous fact, so
the old binding stays usable; transport failures and deadlines stay resumable. Sources are
never deleted. `settleStoreMove` (compose) refuses other commands with `store_move_required`
until the move switched, and reprojects the fact on ordinary setup.

Metadata (plan P6): `metadata.ts` is `setup store move metadata`. The same gate, with
quiescence read through the PostgreSQL session when moving back; `metadata-record.ts`
(`<home>/store-move/metadata.json`, no backend fact); the copy and its verification run in
one target transaction (`app/src/adapters/outbound/metadata-move/`); then one selector rename
keeping `artefacts`, with `metadata-files.ts` keeping or placing `metadata.sqlite`.
Contracts: docs/system/contracts/external-stores.md, metadata-store.md. Checks:
tools/install/test/store-move-artefacts.test.ts, store-move-metadata.test.ts.
