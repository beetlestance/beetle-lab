# Output transfer owner

Public entry: `createOutputTransfers` implements `ports/output-transfer.ts`.
The interface is unchanged. Inputs bind the retained EventBinding; the owner
adopts the gateway's verified source and matches local metadata before file work.

One job per captured binding handles at most 128 artifacts. `bundle.ts` first stages the
missing bytes of all of them from gzip bundles of at most 4 MiB (`unpack.ts` reads the
untrusted stream), appending at most 1 MiB at a time and recording progress after each.
An agent without the route, and whatever a bundle did not deliver, goes through `artifact.ts`
as 65536-byte chunks with the shared exact-range verifier. `publish.ts` then verifies and
publishes two artifacts at a time, or one while any still needs chunks. A bundle that fails
without bringing anything also leaves the rest of that pass to chunks.
A `damaged` byte error is counted through `recordDamage` and the file is taken again from the first
byte, at most three copies in all; then the artifact ends `damaged` and the run still finalises
(decision 086). The count is in the slot, so it survives a restart. An agent's `source_damaged` reply for a
chunk is counted the same way; for a bundle it only sends the pass to chunks.

Only the narrow injected output, writer metadata and native file capabilities
are used. No dependency shutdown, execution, terminal state or release occurs.

Each job retains its actual promises and native settlement independently of its
result. Cancellation/close fences producers synchronously; failed cleanup retains
credits and parent ownership. Close is cached and drains only this owner's work.
A metadata `queue_full` refusal (never sent) is `busy`: the scheduler retries next turn.
An external store's `unavailable` byte error is `store_unavailable`: publication waits, as for
`transport`; local files never raise it, so local `io` stays the fatal `storage`.
Recovery reuses the durable writer/token; publishing goes directly to native
publish and published state uses read-only prepare with exact identity matching.

Focused checks: `npx vitest run app/test/output-transfer`, changed-file ESLint,
and `npx tsc -p tsconfig.node.json --noEmit`.
