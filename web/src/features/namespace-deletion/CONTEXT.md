# Namespace deletion controls

Penpot "Overlay / Delete workspace" and the retire dialogs. `DeleteNamespace`
(props `target`, `refresh`, `disabled`) is the row action on namespace lists;
`RetireWorkspace` is the panel on Settings / Workspace (reads the workspace once for
its name and version). Both open `ConfirmDeletion`: type the exact name to enable
the action. One request ID per confirmation; only an unknown outcome is replayed,
with the identical versioned body. Board copy lives in copy.ts. Delete workspace shows
"What stays" (suite and run totals from the workspace overview).
Beetle owns refusals; Refusal.tsx explains them in plain words, never the protocol message:

- organization conflict with reason `active`: one page of active workspace names and a
  link to the directory;
- workspace conflict: runs in progress from the overview (suite name, short ID, state)
  with a link to the run, plus a note pointing at Exports and Inputs, whose unfinished
  jobs and uploads the API does not list;
- folder conflict: subfolder and suite counts from the folder summaries and a link to
  the folder (inputs are not counted).

A bare conflict carries no reason or blocker list, so a version mismatch reads the same;
the copy says so. Blockers.tsx holds these reads. No cascade, automatic retry or polling.
Root folders disable deletion.
Check: vitest run web/src/features/namespace-deletion.
