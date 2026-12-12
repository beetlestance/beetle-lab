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

Built: release names (`version` and `beetle.upgradesFrom`, recorded in the selector,
[upgrade](../../system/contracts/upgrade.md#command)). Still open: the bundle also declares
the predecessor's schema versions (metadata `user_version`, journal version,
recovery-control version), and `prepare` checks the recovery-control schema.

## Retire the `rewrite` names

Built: Compose defaults and source builds tag `beetle-lab-<role>:<version>`. Still open,
in the same release (2.1.0):

- Delivery writes `qualified-SHA-RUN` records instead of `rewrite-SHA-RUN` prereleases and
  `rewrite-SHA-RUN-ROLE` image tags. `promote`, published qualification and the evidence
  readers accept both prefixes, because published records are immutable. The CI job
  `ci/rewrite-container` and its artifacts rename with it; the trust check accepts both.
- The release notes name the one-time `setup upgrade` for source installations; release
  installations pin digests and are unaffected.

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
after activation).
