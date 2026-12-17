# Immutable candidate plan

This local preparation step performs no registry writes and never rebuilds images.
It uses the pinned regctl 0.11.7 binary with owned empty credential/config paths.

```sh
node --import tsx tools/delivery/registry/plan.ts STAGED SOURCES NEW_OUTPUT REGCTL
```

All arguments are absolute paths. Stage and source records must be complete and
match the exact candidate revision and all twelve config digests. Their archive
bytes are hashed again at this boundary. Run the tool in one exclusive process;
its private environment is configured for its own regctl/Docker configuration.

The source OCI index has six repeated short `transport` tag annotations. Imports
therefore select each original OCI manifest by digest, matched to its qualified
config, rather than by tag. Raw imported manifest/config hashes, platform and
revision are checked. Six role indexes must each contain precisely their AMD64
and ARM64 manifests. Source, revision and documentation annotations accompany them.

`publication-plan.json` contains public identifiers, expected manifests and source
archive identity. It contains no local paths, credentials or command logs. It is
written only after the complete local plan verifies. Private tool/config/layout
files must never be uploaded wholesale. Publish only explicitly selected safe files.

The `Release` workflow (`release.yml`) calls `delivery.yml`. It accepts the
successful source CI run ID and full revision, then downloads and verifies that
run's eight artifacts. It never rebuilds accepted images or runs source artifacts.
The source run must retain every gate required by `trust.ts`.

Publication uses two prereleases: `qualified-sources-SHA-RUN` contains source/notices
before image distribution; `qualified-SHA-RUN` receives installation assets only
after AMD64 and ARM64 anonymously pull and execute the candidate. Existing release
tags must resolve to the candidate SHA; conflicting assets/tags are never replaced.
All six role tags are `qualified-SHA-RUN-ROLE`. Records published before 2.1.0 use
the `rewrite-` prefix for both releases, the role tags and the sources URL; readers
accept either prefix but refuse a plan that mixes them. Compose references use
immutable index digests, preserving exact child/config identities across
architectures.

The publisher has narrowly scoped registry/release credentials. Native jobs have
no registry credentials and use a fresh private vfs daemon, then a second empty
Docker configuration for actual Compose execution. Only closed public records are
uploaded. The finalizer rechecks remote identities and anonymously downloads the
published environment and Compose assets, comparing their complete byte hashes.

The released `docker-compose.yml`, `compose.recovery.yml`, `compose.history.yml`,
`compose.stores.yml` and `compose.oidc.yml` are generated from the source files of the same
name by `install-compose.ts`: builds are removed and every image defaults to its published
digest, so they run without a checkout. The stores and OIDC overlays name no image; each ships
unchanged below its own header. Native qualification runs the generated installation file,
parses the two maintenance files and each overlay together with the installation file;
finalization and promotion recheck all five byte for byte.

```sh
docker compose up -d
```

`beetle-lab.env` repeats the image pins as variables and stays optional.

The default UI is http://127.0.0.1:4567. Installation is qualified only when both
native jobs and finalization succeed; a published candidate alone is insufficient.

## Version promotion

`delivery/promote-version` needs the finalizer, runs under the `delivery/publish`
approval (no second `beetle-release` gate) in the publication concurrency group, and runs:

```sh
node --import tsx tools/delivery/registry/promote.ts PUBLICATION NEW_OUTPUT REGCTL
```

It only runs in the `main` Release workflow context and rechecks the source CI run. The
root `package.json` version at the candidate revision decides the outcome: a
prerelease suffix logs a skip and records `promotion.json` as skipped; a plain
`X.Y.Z` requires a non-empty `## X.Y.Z` CHANGELOG section (`../release-notes.ts`).

The finalized `qualified-SHA-RUN` prerelease (`rewrite-SHA-RUN` before 2.1.0) must
exist at the candidate SHA. Its four installation assets are downloaded anonymously, matched to GitHub's recorded
size/digest, then rebound: the environment to the plan, Compose to the revision,
`publication.json` to the plan with passed anonymous qualification, and both
native records to the plan. Registry indexes and existing `X.Y.Z-ROLE` tags are
verified before any write.

`vX.Y.Z` is drafted at the candidate SHA as a non-prerelease with the CHANGELOG
body and receives the same assets by digest. Each role index is then copied by
digest to `X.Y.Z-ROLE`, `X.Y-ROLE` and `latest-ROLE`, with per-tag and final
readback against the index digest. Only then is the release published with
`make_latest`, and GitHub's latest release is read back.

Replays are verify-only: an existing `vX.Y.Z` tag must resolve to the candidate
SHA, an existing release must be a non-prerelease with identical notes, and
assets and `X.Y.Z-ROLE` tags must match by digest. Floating tags move only while
the release is still a draft, so replaying an older version never moves them back.
The prerelease and tag names stay the immutable qualification record.
See [image delivery](https://github.com/beetlestance/beetle-lab/blob/4fabd9fa0db7c9de3fe6be8a749eeace83cfdddc/docs/verification/rewrite-image-delivery.md).

GitHub release APIs require `Workflows: write` when a candidate changes workflows
relative to the default branch; Actions' built-in token cannot obtain that scope.
For that case, configure `BEETLE_RELEASE_TOKEN` as a repository secret restricted to
this repository, with Contents/Workflows write permission. It is passed explicitly
only to release-writing steps and only replaces the `gh` subprocess credential.
Registry access and trusted artifact reads still use the built-in Actions token;
native qualification receives neither release nor registry write credentials.
Missing or refused release authority stops publication before registry writes.

For an existing local GitHub session, avoid installing a release token in CI:

```sh
node --import tsx tools/delivery/registry/local.ts sources PLAN OUTPUT SOURCES
```

PLAN/SOURCES/OUTPUT are absolute paths; OUTPUT must be new. This validates the
successful source CI run, publishes exact sources and verifies anonymous bytes.
When a Release run's `delivery/complete` approval is rejected, its public source
release, image writes and both anonymous native jobs have still run. Publish the
installer locally from that run:

```sh
node --import tsx tools/delivery/registry/local.ts complete PLAN OUTPUT RUN DELIVERY_SHA REGCTL
```

RUN and DELIVERY_SHA identify that successful delivery workflow, independently of
the candidate source SHA. The command requires the owned first Release run and all
three publication/native gates, checks immutable artifact ZIP digests and exact
member whitelists, and matches both native records to the complete planned image
identities. The shared finalizer checks anonymous registry identities and published
installer bytes. Neither local command fakes CI context or exports a personal token.
