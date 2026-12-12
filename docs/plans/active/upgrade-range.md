# Plan: upgrade from an oldest-supported release

Status: active. Approved 12 December 2026; replaces the N−1 rule of 17 November 2026
([decision 043](../../decisions/043-upgrade-floor.md)). Work items 1 to 6 below ship as
one pull request each, in order; each removes its section here when it merges.

Today a release upgrades only from the one release before it. After this plan, each
release declares a **floor**, the oldest release it upgrades from, and one `setup upgrade`
moves any installation at or above the floor to the current release. It runs the whole
forward migration chain at once.

## Decisions

- **Floor.** The bundle declares the floor release and the floor's schemas. Today these are
  `beetle.upgradesFrom` and `beetle.upgradesFromSchemas` in `package.json`,
  [upgrade](../../system/contracts/upgrade.md#command); they keep their names, see item 2.
  Any installed release from the floor up to the current release is accepted. Anything
  older is refused, and the refusal names the floor.
- **Raising the floor** happens only on purpose: when old migrations are pruned, or when a
  step cannot be skipped. The release notes say so.
- **The flow does not change.** Backup, then the forward chain, then the start behind the
  fence, the health check and activation. On failure, the backup is restored automatically.
  There are no down or reverse migrations; a rollback restores the backup.
- **Rule 1.** Every change to persisted state is a numbered forward migration step in the
  chain. Persisted state covers database schemas, file and directory layout, config,
  receipt and selector formats, Journal engine approvals and the rest of the audit below.
  A runtime fix-up that exists in only one release is never allowed.
- **Rule 2.** Old migrations are never edited. They are removed only once they fall below
  the floor.
- **No chain command and no intermediate images.** No command walks through intermediate
  releases, and an upgrade never needs an intermediate release's images.

## Audit of persisted state (at `25a32ec5`, release 2.1.0)

Releases 2.0.1, 2.0.2 and 2.1.0 all ship metadata 47, Journal 31 and recovery control 1.
The declared floor (2.0.2) is therefore at today's schemas. Paths are relative to the
Compose home `<home>`, the root `<root>` = `<home>/data` and `<data>` = `<root>/backend`.

| State | Version now | Reader accepts | Upgrade handling today |
| --- | --- | --- | --- |
| Metadata `<data>/metadata.sqlite` | 47 | Chain from any lower version; upgrade preflight 29–47 | Numbered migrations 001–047, one transaction each |
| Journal `<root>/agent/journal/journal.sqlite` | 31 | Chain from any lower version; preflight 26–31 | Numbered 001–031 |
| Release gate `release.ts` | — | **Exactly** the current release or `upgradesFrom` | The N−1 gate itself |
| Schema gate `release.ts` | — | **Exactly** the named release's schemas | N−1 |
| Recovery control `<data>/recovery-control.sqlite` | 1 | **Only 1** (`storage.ts:94,111`) | No migrator |
| Agent installation state `journal.sqlite.authority.sqlite` | 1 | **Only 1** (`installation-state/storage.ts:82`) | No migrator; not in `SchemaVersions` |
| Output namespace lease `<data>/outputs/namespace.sqlite` | 1 | **Only 1**, and the schema SQL text must match exactly | No migrator |
| Selector `<root>/config/configuration-state.json`; `generation`, `origin`, `imageNames` | 1 each | **Only 1**; unknown keys rejected by the installer, ignored by the backend and agent | The fence rewrites `generation`, `release` and `imageNames` |
| Baseline receipt `<root>/installation.json` | 1 | **Only 1** | Never rewritten |
| Config `installation.json` (schemaVersion 2), `agent.json`, `backend-agent.json` | 1 | **Only 1** with exact keys | Never rewritten; the upgrade writes a new generation |
| Installed request (starter engine template, part of the request digest) | — | The digest must equal the receipt and `bootstrap.sqlite` | A template change from any release at or above the floor gives `recovery_required` |
| `<home>/bootstrap.sqlite` gate | 1 | **Only 1**, plus the request digest | Backed up, never migrated |
| Upgrade receipt `<home>/upgrade/receipt.json` | 1 | **Only 1**; closed steps, phases and causes | Archived when terminal |
| `<data>/upgrade-control.json`, `<data>/upgrade-host.json`, `<data>/move.json` | 1 | **Only 1**, exact keys; a missing file means none | New in 2.1.0 (host and control) |
| `<home>/origin/operations.json`, `<home>/move/record.json` | 1 | **Only 1** | A pending origin change blocks the upgrade |
| Staging marker `.beetle-namespace-v1.json`, task folders | 1 | **Only 1** | Transient; staging blocks the upgrade |
| JSON columns in both databases (offers, checkpoints, settlements, settings) | 1–2 | Current strict schemas; settlements 1 and 2 | Only through numbered migrations |
| Engine artifacts in outputs (numeric, seal, headers) | 3–5 / 1 | Numeric 3–5; others 1, else `unsupported_format` | Degrade at read time; never migrated |
| Journal profile approvals, capacity policy | — | Rewritten from the current catalog | The upgrade's `journal` step and every agent start |
| Home layout `<home>/{data,bootstrap.sqlite,upgrade,origin,move,maintenance}` | — | An exact allow-list | — |

**Key findings.**

1. The two database chains already run forward from any older version in one go, and no
   step needs code from an intermediate release. Old steps do run today's guard and
   projection code, and that stays true with a floor. Only the gates in `release.ts`
   enforce N−1.
2. Every other format in the table accepts only its current version and have no migration path. This
   is harmless today because none has ever changed, but the first change to any of them
   would break both N−1 and floor upgrades. Item 3 adds the missing step mechanism.
3. Runtime fix-ups outside numbered steps already exist and are frozen; none may be added:
   - the Journal nulls `observation_json` on every open;
   - capacity converts a legacy `pending.memoryBytes`;
   - settlements accept versions 1 and 2;
   - numeric artifacts accept versions 3 to 5.
   Approvals are re-derived, not converted.
4. **Rollback direction.** After a rollback, the restored release reads files the new
   installer left outside `<root>`: `upgrade-host.json` (written into the restored root),
   the upgrade receipt and the home allow-list. 2.0.2 cannot parse a 2.1.0 receipt (the
   `health` step, `release`), so its `setup origin` refuses after a rollback. Item 3 keeps
   new receipt fields out of receipts that do not need them; the rest stays in the backlog.
5. The local launcher compares its selector against a key set without `release`, and 2.1.0
   writes `release`. A second `beetle up` on a 2.1.0 local install likely fails; this was
   found by reading the code and has not been run. It goes to the backlog because the local
   launcher has no upgrade path.

## Work items

1. **Plan and decision** (this pull request): this plan and decision 043.
2. **Floor.** Built ([upgrade](../../system/contracts/upgrade.md#command)), except the app status field below.
   - `releaseIdentity` carries `floor` and `floorSchemas`, read from the unchanged
     `beetle.upgradesFrom` and `upgradesFromSchemas`. The names stay because nothing but
     this release's own bundled installer reads them. Older installers inline their own
     `package.json` at build time, `tools/delivery` reads only `version`, and qualification
     takes the release's Compose file, so a rename would buy nothing but churn.
   - `releaseBlockers` accepts any named release from the floor up to the current release,
     ordered by semver precedence with prereleases first. Anything else is
     `upgrade_blocked release_not_supported`, with a hint naming the floor and the
     installed release.
   - `schemaBlockers` accepts each schema from the floor's version up to the current one.
     Unnamed installations (2.0.2 and older) keep today's cold-inspection ranges.
   - `setup upgrade status` reports `releases.floor`. The app's `getUpgradeStatus.path`
     (`next_release_only`) is replaced by `releases: { floor }` once the web upgrade work in
     flight lands, because its shared test fixture must change with it.
   - The site upgrade guide loses its N−1 caution; the CLI reference, troubleshooting,
     `upgrade.md`, `release.md` and `CONTEXT.md` follow.
3. **Migrations for non-database state.** Built: `tools/install/upgrade/state.ts`
   ([upgrade](../../system/contracts/upgrade.md#command)). Each format has a stage, a floor
   version, its current version (the owning module's constant) and numbered steps; the
   preflight refuses one outside its range (`state_schema`); step `state` runs after the
   fence, is recorded only when a step ran, and resumes per format. A test holds every
   format to floor + steps = current. Steps are allowed today only for formats the services
   read first (the output lease). Formats the installer or a lease reads first (selector,
   receipts, config, upgrade control, recovery control, installation state) need that reader
   to decode from the floor before their first step; home files never migrate.
4. **Chain test.** Built, in the `ci/tests` shards:
   - `app/test/storage/upgrade-chain.test.ts`: a populated metadata store at every schema
     from 29 to 46, migrated to current in one go, rows intact;
   - `agent/test/journal/upgrade-chain.test.ts`: a Journal at every schema from 26 to 30,
     authority and settings kept (no attempts in the fixture);
   - `tools/install/test/upgrade-floor.test.ts`: an installation in the floor's state
     (2.0.2's selector without `release`) through prepare and activation, config, receipts,
     settings, authority and files intact.
5. **Qualification from the floor.** Built: after the pass from the latest release,
   `compose/upgrade.ts` downloads the floor's Compose file and runs the same pass from it
   (install, run, rollback and restore, prepare, fenced check, activation, run) unless the
   file is the latest's. No workflow change; the storage-delay profile skips it.
6. **Rules in the engineering docs.** Rule 1 and Rule 2 become mandatory review items in
   `verification.md` and `conventions.md`. They replace "an upgrade test from the previous
   version".

## Test strategy

- **Item 2:** unit tests for releases below, at, between and above the range, prereleases,
  unnamed installations and schemas at both bounds. The operation test refuses a release
  below the floor before anything is written. The contract fixtures cover `releases`.
- **Item 3:** in a test registry, a synthetic v1→v2 step migrates a file and a SQLite store;
  the receipt records it; a resume after a crash does not repeat it; the rollback restores
  v1. A newer version is refused before the backup.
- **Item 4:** the fixture tests above, in vitest.
- **Item 5:** the CI container run on its pull request. No local Docker.
- Each pull request runs only focused checks: affected tests, `typecheck`, `lint`,
  `check:docs`, `check:site-docs`, `check:architecture`, and `check:contracts` and
  `check:api` when contracts change.
