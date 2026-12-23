# Native output bytes

Public entrypoint: `openLocalOutputBytes` in `index.ts`; implements `OutputByteStore` and separate `OutputDeletionStore` capabilities.
`staging.ts` is the shared local half (lease, roots, credits, staging `prepare`/`append`); `store.ts`
adds local publication. `remote.ts` lends the half to `object-store/` as `RemoteStaging`.
Existing private sibling roots share the permanent namespace lease's parent.
The factory reserves process ownership before capture and acquires the lease first.
Jobs reserve global 2/token1 credits synchronously; no callback queue exists. Published reads of one
token share its credit, so a slow download does not refuse the chart reads of the same file for as long
as it takes; every other job (staging, publication, removal) holds its token alone, against readers too.
Closed records are <=4096 bytes; append snapshots only intrinsic 1..1048576-byte views.
Intrinsic signal checks and monotonic deadlines fence subsequent work. A deadline is a
no-progress window: each returned native operation renews it, and each operation is timed
for stall health as owner `output_files` (`custody/stalls.ts`).
The shared custody owner supplies original IO, physical verification and SHA checks;
shared promotion supplies no-overwrite alias recovery and all publication flushes.
Domain-separated identities bind immutable metadata, root pair and original inode;
published identities additionally retain the complete final file signature.
Reads (`durable.ts`) accept a published file whose inode moved (VirtioFS restart, restored
copy) only after size, owner, 0600 mode, one link and the sealed SHA-256 hold; that live
identity is pinned for the start, and the recorded identity is never rewritten.
Removal accepts that proof only for a file a settled data move or artefact store move
copied: an optional `movedAtNs` bound (decisions 038, 049: the later of the two moves) and a
status change time no later than it.
Prepare never reconstructs known custody. Only fresh null-identity transferring
state can create checked empty staging; interrupted tails are compared, not truncated.
A transferring reconciliation receipt cannot authorize metadata phase regression.
Receipts wait for original closes and post-close named/ancestor checks.
Close cancels intake, drains jobs, then closes the private namespace lease last.
Failed original close keeps job settlement pending and retains job/token/lease fences.
No SQL lifecycle, dispatch, intent creation, finalization or quota refund lives here.
Private fault seam: `openStore` (`store.ts`) accepts native operations and a monotonic clock.
Contract: `app/src/ports/output-bytes.ts`, `docs/system/contracts/outputs-collection.md`.
Focused native tests: `app/test/files/output-bytes/*.test.ts`.

prepareRemoval verifies present published custody and returns a namespace/record/intent
commitment after original closes. Metadata must persist that actual plan before remove.
Missing fresh preparation refuses; absence replay requires the same captured plan.
remove preserves staged/unknown files, uses shared checked unlink, and confirms absence
only after all closes plus lease/root/ancestor/name/ancestor rechecks. Same token/global
credits protect both methods. See docs/system/contracts/outputs-settlement.md; no runtime wiring.

`discard` removes a staged file whose copy was counted as damaged, before the next one is prepared.
Removing a `damaged` slot's custody only confirms that neither its staging nor its published name exists.
