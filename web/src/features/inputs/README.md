# Input inventory

Public entrypoint: `InputInventory({ workspace, renderActions?, actions?, openDetail? })`.
Penpot "Inputs" (+Empty), "Inputs / Detail" and "Overlay / Delete input / In use".
`actions(context)` renders header and empty-state actions; context carries the
listed items and whether the page is the whole inventory. Totals ("5 files, 9.0
MB") and folder filtering appear only for a complete inventory. Rows show the 032
fields: rows/columns (omitted when `null`), used-by count, added date
(`publishedAt` else `createdAt`; `null` shows nothing). Folder names come from one
folder page read only when an input sits outside the root. The app opens an input
on its own workspace-scoped route. Direct links read that record without listing
the inventory. A used input's detail reads `listInputUsage` ten at a time and groups
each page by suite (revisions that pin it; whether the current revision is one, else its
`currentOrdinal` — "does not use it" only when the whole usage list fits one page).
Given the workspace name and root folder, the File panel names the input's folder:
the root needs no read, a nested folder comes from the shared one-page folder read.
Rename (`RenameInput.tsx`) opens the shared editor for a published input only and sends
`patchInput` with the read version; names need not be unique, so a stale version is the
only refusal (the editor offers Refresh latest version). It is hidden outside the app
shell's editor provider. The delete refusal names the blockers from
`ApiError.dependencies` and counts the rest from `total`.
Optional children render after its heading and before the index, for scoped controls.
Uses the generated JSON API, shared input query keys and existing Beetle tokens.
Retains one page of at most 100 rows and at most 20 previous page cursors.
One explicit status panel owns one frozen deletion intent, including scope,
input ID, request ID and expected version. Unknown/accepted requests retain that
identity across status/list refreshes; replay is explicit and never automatic.
202 means acceptance; only the status read can establish deleting/deleted.
Unresolved requests disable the detail close action. Route or session departure aborts
requests, removes scoped cache and retires local state, ignoring late replies.
Definitive rejection can be cleared explicitly before preparing a new intent.
No upload, download, content reads, polling or persisted browser state.
The optional `renderActions(record)` slot receives only a successful selected
status read. It retires on selection/scope exit, during refresh/error and after
a write until a later status read; it never receives the paginated list snapshot.
Focused checks: `node_modules/.bin/vitest run web/src/features/inputs --maxWorkers=1`,
`node_modules/.bin/tsc -p web/tsconfig.json --noEmit` and
`node_modules/.bin/eslint web/src/features/inputs`.
