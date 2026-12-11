# Release approval

Releases are published from `main`, the only long-lived branch. Work lands on it by
squash pull request with `ci/checks` and `ci/container` passing; a release is a
`vX.Y.Z` tag on a qualified `main` commit. `rewrite/integration` is a read-only archive
of the rewrite's history. Qualification and delivery remain manual `workflow_dispatch` runs
of `ci.yml` on `main`: pushing or merging never publishes anything.

Before publication is enabled, a maintainer must configure `beetle-release` with
at least one required reviewer and a selected deployment branch rule for exactly
`main` (branch, not tag). The read-only delivery authority job refuses missing or
broader policy before a publishing job can create an implicit unprotected
environment. Source/image publication, final installer publication and version
promotion each reference that environment and need GitHub's approval gate.

For a sole maintainer, approving a manually dispatched run is allowed. The coding
agent must never approve its own deployment or bypass a review. Repository admins
retain GitHub's administrative capabilities; this is not a two-person guarantee.

## Releasing a version

1. Set the root `package.json` version (and the workspace versions) to `X.Y.Z` and
   add a `## X.Y.Z — YYYY-MM-DD` section to `CHANGELOG.md`. The text under that
   heading, up to the next `## ` heading, becomes the GitHub release notes.
2. Merge to `main`, dispatch source CI on `main` and wait for every gate.
3. Dispatch delivery on `main` with that run ID and full revision; approve each
   `beetle-release` job after checking it is the expected run.

Delivery first publishes the immutable qualification record exactly as before:
the `rewrite-sources-SHA-RUN` and `rewrite-SHA-RUN` prereleases and the
`rewrite-SHA-RUN-ROLE` image tags. Its last job, `delivery/promote-version`, needs
the finalizer and then promotes that record without rebuilding anything:

- It reads `package.json` and `CHANGELOG.md` at the exact qualified revision. A
  prerelease version such as `2.1.0-dev` skips promotion with a log line.
- It creates the normal release `vX.Y.Z` targeting that revision (not a
  prerelease, marked latest) with the CHANGELOG section as its body. The
  installation assets are downloaded anonymously from `rewrite-SHA-RUN`, checked
  against GitHub's recorded digests and the qualified plan, then uploaded.
- It tags each role index by digest as `X.Y.Z-ROLE`, `X.Y-ROLE` and `latest-ROLE`
  in `ghcr.io/beetlestance/beetle-lab` and reads every tag back by digest.

Promotion refuses a missing or empty CHANGELOG section, a non-semver version, an
existing `vX.Y.Z` tag at another commit, an existing `vX.Y.Z` release whose state
or notes differ, and an existing `X.Y.Z-ROLE` tag naming another index. It never
replaces a release, asset or `X.Y.Z-ROLE` tag. A replay after publication only
verifies; `X.Y-ROLE` and `latest-ROLE` move only on a first promotion. The
retained `promotion.json` records the release and every promoted tag/digest.

Local release mode (`local_rewrite_releases=true`) skips promotion along with the
installer release job. To promote, dispatch delivery again for the same source run
without it: the earlier publication steps verify their existing records.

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
