# Qualified registry delivery

`plan.ts` imports twelve checked configs by OCI digest and creates six two-platform
indexes. Tags are `qualified-SHA-RUN-ROLE`. `value.ts` validates the closed public
plan and also accepts the `rewrite-` prefix of records published before 2.1.0. A
plan never mixes prefixes; `planPrefix` names its release tags and delivery
artifacts. Private layouts, auth/config files and logs are never uploaded.
`tool.ts` verifies pinned regctl and owns its empty or explicit CI credentials.

`publish.ts` requires the owned Release workflow context and fresh successful source-run
validation. `releases.ts` refuses tag/asset conflicts. `public-sources.ts` publishes
and anonymously hashes sources before `remote.ts` writes any image. Remote copies
preserve digests; existing conflicting tags fail closed. Only complete readback
produces installation references. Owned writers are serialized; external registry
administrators can still move tags, so installations use immutable digests.

`pull.ts` proves all six anonymous pulls in a fresh private Linux vfs store.
`native.ts` independently pulls with empty credentials and runs the native Compose
acceptance against the candidate's identical Compose file; it parses the maintenance files and
the stores and OIDC overlays (`compose.stores.yml`, `compose.oidc.yml`, each with the
installation file). Closed qualification records bind both platforms to configs/indexes and verified fixture cleanup.
`complete.ts` publishes the separate installation release only after both native
records and anonymous remote readback. Never add assets to the source release
after publishing it. See README.md; past evidence: `git show 427ebd09^:docs/verification/rewrite-image-delivery.md`.

`local.ts` uses an existing local gh session explicitly; never emulate CI variables.
Sources are public before CI writes images. Optional local-releases workflow mode
skips only installer-release publication, preserving both anonymous native gates.
`delivery-run.ts` binds local finalization to the owned successful first Release run,
three required gates and immutable ZIP IDs/digests; normal source gates stay intact.

Failed pulled execution retains only a reprojected `native-failure.json` and fixed
phase/producer code; raw errors/logs remain private. A diagnostic is not qualification.

`attestation.ts` (pure) and `attest.ts` sign and check provenance/SBOMs for the eighteen
read-back digests. GitHub stores a predicate only when its workflow, commit, builder and
invocation fields match the signing job, so those name the Release run; the CI build and
revision are recorded in `internalParameters.beetlestance.source`. `attest.ts verify` is job
`delivery/attestations`, needed by `delivery/complete` and `delivery/promote-version`; the local
`complete` fallback skips it ([release](../../../docs/engineering/release.md#image-provenance-and-sboms)).
