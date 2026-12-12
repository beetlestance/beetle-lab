# Plan: in-place upgrade

Status: active. Decisions taken 2026-11-17, 2026-11-18 and 2026-12-11: N−1 only; the
backend refuses a schema upgrade while nonterminal work exists; rollback is limited to
the window before activation; general mutable restore stays out of this plan; the app
owns the steps that need no Docker access, the host keeps stop, backup, swap and
migration.

What is built (host `setup upgrade`, the fence, the sealed backup, app drain and app
activation) is in [upgrade](../../system/contracts/upgrade.md). This plan keeps only
what is still open.

## Health check before activation

After migration, `prepare` starts the candidate with the fence still set and checks,
within 120 s: backend ready, agent capabilities, matching runner protocol and journal
authority. Only a pass writes `awaiting_activation {from, to, backupPath}` with the
health result. Today nothing checks the candidate; the operator does.

## Automatic rollback

A failed health check, or the administrator choosing Roll back, stops everything and
restores the exact cold backup in one operation, then starts the previous digests.
Receipt `rolled_back` with the cause. A failed rollback, or a failure after activation,
records `recovery_required`; recovery is fix forward with a corrected N bundle.
Restoring older writable state needs the deferred replay-protection design and stays
out of scope.

## Release identity

The release bundle declares its own release, exactly one predecessor and that
predecessor's schema versions (metadata `user_version`, journal version,
recovery-control version). `prepare` refuses any other source by identity, not only by
schema, and checks the recovery-control schema.

## Retire the `rewrite` names

The local image tag for source builds (`beetle-lab-<role>:rewrite`) and the delivery
record prefixes (`rewrite-SHA-RUN` prereleases, `rewrite-SHA-RUN-ROLE` image tags) date
from when the rewrite lived beside the legacy app. Rename them in the release that ships
this plan's next step, so the one upgrade carries both:

- Compose defaults and source builds tag `beetle-lab-<role>:<version>`. A source
  installation moves to them through `setup upgrade` once (its stored image names change);
  release installations pin digests and are unaffected.
- Delivery writes `qualified-SHA-RUN` records. `promote`, published qualification and
  the evidence readers accept both prefixes, because published records are immutable.
- The release notes name the one-time `setup upgrade` for source installations.

## Interface states not built

The browser treats a stopped backend as expected during an announced upgrade and never
concludes success while disconnected; only a receipt read from a serving backend does.

| State | Shows |
| --- | --- |
| Blocked | Unknown states, abandoned uploads or not enough space, each named with a link |
| Upgrading | "Beetle is offline for the upgrade"; polls with backoff; after 10 minutes "Still offline", naming `setup upgrade status`; never a success claim |
| Awaiting activation | From → to, backup path and health result beside Activate and the rollback command |
| Rolled back | Previous release restored from the backup, cause, fence lifted |
| Recovery required | Host tool: failed step, backup path, fix-forward instructions; browser only "Still offline" |

## Evidence still owed

A drain test per admission path, including uploads and outstanding originals;
fault-injected automatic rollback (each part restored, partial-restore refusal, refusal
after activation); a Compose end-to-end upgrade from the published N−1 release in CI
(cost approved; needs push authorisation).
