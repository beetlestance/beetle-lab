# Plan: in-place upgrade

Status: active. Decisions taken 2026-11-17, 2026-11-18 and 2026-12-11: N−1 only; the
backend refuses a schema upgrade while nonterminal work exists; rollback is limited to
the window before activation; general mutable restore stays out of this plan; the app
owns the steps that need no Docker access, the host keeps stop, backup, swap and
migration.

What is built (host `setup upgrade`, the fence, the sealed backup, app drain and app
activation) is in [upgrade](../../system/contracts/upgrade.md); the browser's upgrade
states (Blocked, Upgrading, Awaiting activation, Rolled back, Recovery required) are in
the [web UI](../../system/contracts/web-ui.md). This plan keeps only what is still open.

## Release identity

Built: release names and the predecessor's schema versions (`beetle.upgradesFrom` and
`beetle.upgradesFromSchemas`, [upgrade](../../system/contracts/upgrade.md#command)).

## Retire the `rewrite` names

Still open, in the same release (2.1.0):

- The release notes name the one-time `setup upgrade` for source installations; release
  installations pin digests and are unaffected.
