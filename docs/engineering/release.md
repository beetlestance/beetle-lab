# Release approval

Releases are published from `main`, the only long-lived branch. Work lands on it by
squash pull request through the merge queue, with `ci/checks` and `ci/container` passing on the
queued batch. `rewrite/integration`
is a read-only archive of the rewrite's history. Nothing is dispatched by hand:

1. Pull requests to `main` run every `ci.yml` gate. A push to `main` starts with
   `ci/scope`: unless the root `package.json` version is a plain `X.Y.Z` without a
   `vX.Y.Z` release, it skips every other job, so ordinary merges are not tested twice.
2. For a release commit, the push run repeats every gate at the exact `main`
   revision and its native container jobs archive the qualified images, isolated
   restoration proof and supply-chain records for delivery (retained 14 days).
3. When that run succeeds on its first attempt, `release.yml` (workflow `Release`,
   `workflow_run`) starts on `main`. `release/plan` rechecks the version at the
   exact revision, then the eight source profiles run against the run's images:
   `short-control`, `conformance`, `long-stream`, `repeated-memory`, `telemetry`,
   `storage-stall`, `storage-delay` and `stopped-runs`. Each runs on amd64 (`ubuntu-24.04`)
   and arm64 (`ubuntu-24.04-arm`) in parallel, 16 jobs at once, and keeps one artifact per
   architecture (for example `stopped-runs-arm64`, `native-arm64-long-stream`). `storage-stall`
   runs two cases in one job: the backend's metadata volume, then only the agent's staging during an
   active run (about 3 and 8 minutes; [disk qualification](../../tools/qualification/native-application/disk/CONTEXT.md)).
   The injected-latency starts (200 ms and 1 s per fsync) are not a profile: they run in `ci/slow-storage`,
   which the release commit's CI run repeats ([verification](verification.md)).
4. When every profile passes on both architectures, `delivery/qualified-candidates` runs. Its publish job
   waits for one approval in `beetle-release`; the rest of delivery follows from it. Afterwards the published-release
   profiles `kernel-controls`, `active-recovery` and `cold-recovery` check it, each on
   amd64 and arm64.

Delivery requires the profiles through `needs: [plan, qualify]` in `release.yml`: a
failed profile job on either architecture fails its `qualify` matrix entry, so delivery
does not start. No delivery tool lists the profiles by name; `tools/delivery/trust.ts`
checks the source CI run's gates and artifacts, and the approval policy checks only the
`beetle-release` environment. The free plan runs 20 hosted jobs at once across the
account, so the 16 qualification jobs fit; a pull request CI run (about 15 jobs) started
alongside them makes the rest queue, so do not push pull requests while a release
qualifies. The slowest profile, `long-stream`, takes about 33 minutes on either
architecture. `stopped-runs` executed in 5.5 minutes in a local arm64 run (two one-minute
reaper waits included); its hosted time is not yet measured, and its job allows 35 minutes.

The release build repeats at the `main` revision because a squash merge creates a
new commit: images and tags must name a revision that exists on `main`. A plain
version without a matching `CHANGELOG.md` section fails `release/plan`. A rerun CI
attempt never triggers delivery: push a new commit.

`beetle-release` must have at least one required reviewer and a selected deployment
branch rule for exactly `main` (branch, not tag). The read-only delivery authority
job refuses missing or broader policy before a publishing job can create an implicit
unprotected environment. Only source/image publication (`delivery/publish`) references
that environment, so a release needs one approval. Final installer publication and version
promotion run after it in the same run with no further gate, once the native qualification
passes; to stop between them, cancel the run.

For a sole maintainer, approving a release run is allowed. The coding agent must
never approve its own deployment or bypass a review. Repository admins retain
GitHub's administrative capabilities; this is not a two-person guarantee.

## Releasing a version

1. Set the root `package.json` version (and the workspace versions) to `X.Y.Z`, its
   `beetle.upgradesFrom` to the release floor (the oldest release `setup upgrade` accepts;
   [decision 043](../decisions/043-upgrade-floor.md)) and `beetle.upgradesFromSchemas` to the
   floor's metadata, Journal and recovery-control schema versions, and the source Compose image tags to `beetle-lab-<role>:X.Y.Z`
   (`install-compose.test.ts` fails on a mismatch). Add a `## X.Y.Z — YYYY-MM-DD`
   section to `CHANGELOG.md`. The text under that heading, up to the next `## `
   heading, opens the GitHub release notes; it names the floor. Keep the floor unless
   migrations below it are pruned or a step cannot be skipped; a raised floor is said so
   in the release notes.
2. Merge to `main`. The release build, qualification and delivery follow on their own.
3. Approve the `delivery/publish` job of the `Release` run in `beetle-release` after
   checking its revision is the expected one.

Delivery first publishes the immutable qualification record: the
`qualified-sources-SHA-RUN` and `qualified-SHA-RUN` prereleases and the
`qualified-SHA-RUN-ROLE` image tags. Records published before 2.1.0 carry the
`rewrite-` prefix instead; they cannot be renamed, so every reader still accepts
them. Its last job, `delivery/promote-version`, needs the finalizer and then
promotes that record without rebuilding anything:

- It reads `package.json` and `CHANGELOG.md` at the exact qualified revision. A
  prerelease version such as `2.1.0-dev` skips promotion with a log line.
- It creates the normal release `vX.Y.Z` targeting that revision (not a
  prerelease, marked latest). Its body is the CHANGELOG section followed by GitHub's
  generated notes: merged pull requests, new contributors and the full-changelog
  link since the previous release. A replay keeps the stored body. The
  installation assets are downloaded anonymously from `qualified-SHA-RUN`, checked
  against GitHub's recorded digests and the qualified plan, then uploaded.
- It tags each role index by digest as `X.Y.Z-ROLE`, `X.Y-ROLE` and `latest-ROLE`
  in `ghcr.io/beetlestance/beetle-lab` and reads every tag back by digest.

Promotion refuses a missing or empty CHANGELOG section, a non-semver version, an
existing `vX.Y.Z` tag at another commit, an existing `vX.Y.Z` release whose state
or notes do not begin with the CHANGELOG section, and an existing `X.Y.Z-ROLE` tag naming another index. It never
replaces a release, asset or `X.Y.Z-ROLE` tag. A replay after publication only
verifies; `X.Y-ROLE` and `latest-ROLE` move only on a first promotion. The
retained `promotion.json` records the release and every promoted tag/digest.

If a release run fails after approval, rerun its failed jobs: publication steps
verify their existing records instead of replacing them.

## Repository settings

Repository workflow defaults should be read-only, with Actions unable to approve
pull requests. Only the publishing jobs request content/package writes as needed;
qualification jobs remain read-only. These repository settings need a separate
authorised change and are not created by pushing workflow files.

Environment approval does not replace exact-source qualification, vulnerability
and licence checks, source notices, digest preservation, or anonymous native
installation on both architectures. Existing authenticated local release handling
remains available; this change does not require creating another release token.

See [GitHub environment documentation](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments).
