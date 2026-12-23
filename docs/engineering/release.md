# Release

`.github/workflows/release.yml` runs on every push to `main`. It publishes only when the
root `package.json` version is a plain `X.Y.Z`, `CHANGELOG.md` has a `## X.Y.Z` section and
no `vX.Y.Z` release exists yet. Any other push ends at `release/plan`.

## Releasing a version

1. Set the root `package.json` version (and the workspace versions) to `X.Y.Z`, its
   `beetle.upgradesFrom` to the release floor (the oldest release `setup upgrade` accepts,
   [decision 043](../decisions.md#043-upgrade-from-an-oldest-supported-release)) and
   `beetle.upgradesFromSchemas` to the floor's schema versions. Set the source Compose image
   tags in `docker-compose.yml` and `compose.agent.yml` to `beetle-lab-<role>:X.Y.Z`; `npm run check:release` (in
   `ci/checks`) fails while a tag or a workspace version is behind.
2. Add a `## X.Y.Z — YYYY-MM-DD` section to `CHANGELOG.md`. The text under it, up to the
   next `## ` heading, becomes the GitHub release notes.
3. Merge to `main`, then approve `release/approve` in the `beetle-release` environment.

## What the workflow does

| Job               | Does                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------- |
| `release/plan`    | Decides whether this commit is an unreleased version                                   |
| `release/approve` | Waits for one approval in `beetle-release`                                             |
| `release/build`   | Builds the six images natively on amd64 and arm64 and pushes each by digest to ghcr.io |
| `release/publish` | Joins each role's two digests into one index, tags it, renders the Compose files with  |
|                   | every image pinned by digest (`tools/release/compose.ts`) and creates `vX.Y.Z`         |
| `release/sources` | Collects the third-party source code in the published images                           |
|                   | (`tools/release/sources.sh`) and attaches `sources.tar.gz` to `vX.Y.Z`                 |

Images are `ghcr.io/beetlestance/beetle-lab`, tagged `X.Y.Z-ROLE`, `X.Y-ROLE` and
`latest-ROLE`, where ROLE is frontend, backend, agent, installer, engine or export. The
release assets are `docker-compose.yml` (every service, maintenance ones behind profiles)
and `env.example` (the sample settings), then `sources.tar.gz`: the Alpine recipes and
upstream sources for every package in every image, and the k6 source. The GPL and AGPL
require it. If `release/sources` fails, fix the cause on `main`, then run the Release workflow by hand with
`sources` set to the version; that runs only `release/sources`.

If a run fails after approval, fix the cause on `main` and push again; a version is
published once, when `vX.Y.Z` is created.

## Repository settings

`beetle-release` needs at least one required reviewer and a deployment branch rule for
`main`. The ruleset on `main` requires `ci/checks` and `ci/container`.
