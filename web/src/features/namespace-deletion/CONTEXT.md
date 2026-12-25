# Namespace deletion controls

Penpot "Overlay / Delete workspace" and the retire dialogs. `DeleteNamespace`
(props `target`, `refresh`, `disabled`) is the row action on namespace lists;
`RetireWorkspace` is the panel on Settings / Workspace (reads the workspace once for
its name and version). Both open `ConfirmDeletion`: type the exact name to enable
the action. One request ID per confirmation; only an unknown outcome is replayed,
with the identical versioned body. Board copy lives in copy.ts. Both workspace dialogs show
"What is removed" (WhatGoes.tsx, one `getWorkspaceRetirementPreview` read: runs with pinned and
noted counts, suites, revisions, inputs, storage freed; decision 056).
Beetle owns refusals; Refusal.tsx explains them in plain words, never the protocol message:

- organization conflict with reason `active`: the named active workspaces with their
  suite and run totals (from `blockers.workspaces`) and a link to the directory;
- workspace conflict with reason `unfinished`: runs (linked), exports and uploads in
  progress with exact totals and "N more", plus links to Exports and Inputs;
- folder conflict with reason `not_empty`: direct subfolder, suite and input counts
  (inputs include deleted records) and a link to the folder;
- suite conflict with reason `not_empty`: it still has runs or script exports, and a link to the
  workspace's runs. Opened from the suite header (`../suites/DeleteSuite.tsx`, decision 096).

Blockers come in the refusal itself (at most 10 rows per kind); the dialogs make no
extra reads. A conflict with no reason is a stale version and says so. Blockers.tsx
renders them. No cascade, automatic retry or polling.
Root folders disable deletion.
Check: vitest run web/src/features/namespace-deletion.
