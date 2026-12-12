# Decision 043: Upgrade from an oldest-supported release

Status: accepted on 12 December 2026. It supersedes the "N−1 only" decision of
17 November 2026. That decision was recorded only in the retired in-place upgrade plan
(`docs/plans/proposed/in-place-upgrade.md` at `d8d08899`, deleted in `25a32ec5`), and no
earlier decision record exists to amend. The rest of that plan's decisions stand: no
schema upgrade while work is unfinished, rollback only before activation, and no general
mutable restore. The plan that built it, with its audit of persisted state at release 2.1.0,
is preserved in Git (`docs/plans/active/upgrade-range.md` at `603c9c09`, retired once
`getUpgradeStatus` reported the floor); the behaviour is in
[upgrade](../system/contracts/upgrade.md#command).

## Decision

- **A floor, not a predecessor.** Each release declares the oldest release it upgrades
  from, and that release's schemas (`beetle.upgradesFrom`, `beetle.upgradesFromSchemas`).
  One `setup upgrade` moves any installation from the floor up to the current release
  through the whole forward migration chain. An installation older than the floor is
  refused, and the refusal names the floor.
- **The floor rises only on purpose**: when old migrations are pruned, or when a step
  genuinely cannot be skipped. The release notes say so.
- **The flow does not change.** Backup, then forward migration, then the start behind the
  fence, the health check and activation. On failure, the backup is restored
  automatically. There are no down migrations.
- **Rule 1.** Every change to persisted state is a numbered forward migration step that
  `setup upgrade` runs. Persisted state means database schemas, file and directory layout,
  config, receipt and selector formats, and Journal engine approvals. A runtime fix-up that
  exists in only one release is not allowed.
- **Rule 2.** Old migrations are never edited. They are removed only once they fall below
  the floor.
- **No chain command and no intermediate images.** Nothing walks through releases in
  between, and an upgrade never needs their images.

## Why

N−1 made every skipped release a forced stop. An operator three releases behind had to
find, pull and run each release in turn, keeping each one's Compose file, which is exactly
the work an offline, self-hosted installation tends to put off. The database chains already
run from any older version in one go, and no step needs an intermediate release's code. Only
the gates in `tools/install/src/release.ts` enforced N−1. The real risk lies in the other
persisted formats: each accepts only its current version, so the first change to any of them
must arrive as a migration step and not as a runtime fix-up.

## Alternatives

- **Keep N−1 and add a chain command** that runs each release's own installer in turn:
  rejected. It needs every intermediate image, a backup per hop, and a rollback story
  across several hops.
- **Accept any older release** with no floor: rejected. Migrations could then never be
  pruned, and an untested start state would be promised.
- **Convert old formats at read time** in each reader: rejected. Readers would carry every
  past format forever. A conversion that exists in only one release silently breaks a
  later jump over it.
- **Rename `upgradesFrom`**: rejected. Each installer inlines its own `package.json`, and
  nothing else reads the field, so a rename would buy only churn.

## Consequences

- Every release has to prove an upgrade from its floor, not only from the previous release:
  a chain test in the unit lane, and a Compose upgrade from the floor's published file in
  qualification.
- Each new persisted format version ships with its step and a test from the floor.
  Reviewers enforce Rules 1 and 2 ([verification](../engineering/verification.md)).
- The backup and the rollback still cover the whole jump as one operation.

## Review triggers

Revisit if a migration needs code from an intermediate release, if the chain from the floor
grows too slow for the health check or the backup window, or if rollback to an older release
stops being able to read the host files the new installer leaves.
