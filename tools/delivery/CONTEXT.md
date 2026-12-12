# Candidate delivery

`identity.ts` binds six immutable image IDs to clean native execution and scans.
Tags and revision labels alone never establish execution.

`archive.ts` saves exactly qualified image IDs without rebuilding or registry
access. JSON leaves, archives, commands and streamed reads/hashes stay bounded.
`producer.ts` counts output before writing, stops its owned POSIX process group
on overflow/deadline, escalates TERM to KILL and joins actual close. Stderr is
bounded without retaining its content. Both tar and compressed streams are capped;
peak partial payload is <=6 GiB plus bounded metadata/filesystem overhead.
It publishes a versioned bundle only after successful save/compression/hash.
Partial outputs are private and cannot authorize publication. Existing output
directories are refused. Credentials and installation files never enter bundles.

`scripts/supply-chain.sh` retains separate vulnerability and license
inventories, image CycloneDX reports and source dependency inventory/audit. It fails
HIGH/CRITICAL CVEs, including unfixed findings, and fails closed on scanner errors.
`scripts/install-ci-trivy.sh` pins official Trivy archive checksums for native Linux.

Publication gates: [release approval](../../docs/engineering/release.md).

`references.ts` owns six nonce transport tags and binding-checked cleanup.
`contents.ts` verifies role/config/manifest hash bindings; `bundle.ts` captures the
closed v2 transfer record. Source image IDs, config digests and registry digests
are distinct. `roundtrip.ts` requires the fresh private Linux vfs store created by
`scripts/verify-archive.sh`, imports, reexports and checks all six configs.
Source stores are never pruned; raw daemon logs remain private.

`trust.ts` requires the successful first CI push attempt on `main`, all twelve
source/unit/native/aggregate jobs and eight immutable run-bound `qualified-KIND-ARCH-SHA`
ZIPs of the delivered run. `github.ts` reads four fixed authenticated API paths, joins
issued requests and refuses incomplete lists. `download.ts` verifies exact ZIP size/hash.
`stage.ts` streams bounded whitelisted leaves; `staged.ts` matches both platforms
against native/scan/bundle/restoration/config identities and archive hashes.
Sources: sources/README.md; qualified publication/native installs: registry/README.md.

`authority.ts` requires beetle-release reviewers and only a `main` branch rule, pre-approval.
`release-notes.ts` (pure) admits plain `X.Y.Z` versions and the non-empty `## X.Y.Z`
CHANGELOG section that `registry/promote.ts` publishes as `vX.Y.Z` notes.
