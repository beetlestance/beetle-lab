# Organisation overview

Penpot "Organization" (+ Empty, Loading): hero (name, workspace and run counts) above the
caller's workspace table; OrganizationFooter (settings link and note) goes below it. One
scoped GET per visit, read by `useOrganizationOverview`; Refresh appears only after a failure.
WorkspaceList reuses the same cached snapshot for per-row cells (WorkspaceCells.tsx): Suites,
"Runs, 24 hours" and "Right now" (active count, running suite name) from `workspaceSummaries`
(first 100 workspaces by id, the list's first page; no per-row reads), "Last run" from the 8
recent headers. Rows without a summary fall back to the active list or read Unknown.
Errors hide counts. Zero runs with at least one workspace (same first-page read as the
table) is the Empty board. Phone rows become two-column cards so actions stay on screen.
