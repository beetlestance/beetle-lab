# Output runtime

Public entry: `openOutputRuntime` in `index.ts`; frozen port in `ports/output-runtime.ts`.
Owns private native roots/lease, transfer service and one bounded discovery loop.
Two exact bindings retain transfer, proof, snapshot, Run and finalization originals.
Metadata, gateway and Run readers stay externally owned. No engine operations.
Owns at most two children: exports and committed backend-file deletion.
Close fences synchronously and releases files after all child/metadata originals.
Deletion retains producer authority/charges; source cleanup/refund remains separate.
Fatal errors fence new work and notify once; retry state contains fixed codes only.
Focused checks: `npx vitest run app/test/output-runtime`.
Exact source_absent after both originals enables retained proof custody/finalization.
Pending execution refreshes one full bound snapshot through existing observe, then
rereads Run/version and retries once. Required capabilities bind before native awaits.
`move-fact.ts` reads setup's `move.json` and `artefact-move.json` once per start (decisions 038, 049):
an artefact move still copying refuses (`store_move_required`, also checked by `configuration.ts`); the
removal bound is the later switch; a switched move into S3 reaches the adapter as `moved`.
`roots.ts` opens local files, or with the binding's `ExternalOutputStore` (decision 044) the S3
adapter over the same staging roots and lease, reporting each remote job to the store's health.
It gives S3 the disposable read cache `<dataRoot>/chart-cache` (decision 068); local files remove it.
While that health says unreachable, `publishedBytes.read` refuses with `unavailable` before any
request. The scheduler defers a `store_unavailable` transfer like `transport`.
`waiting-read.ts` wraps the published-bytes read that HTTP routes use: the store runs two jobs at once,
so a read it refuses as `busy` is tried again until the request's deadline.
Focused S3 checks: `npx vitest run app/test/output-runtime/object-store.test.ts` (fake store).
