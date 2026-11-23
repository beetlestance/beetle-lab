# Organisation overview

Penpot "Organization" (+ Empty, Loading): hero (name, workspace and run counts) above the
caller's workspace table; OrganizationFooter (settings link and note) goes below it. One
scoped GET per visit, read by `useOrganizationOverview`; Refresh appears only after a failure.
WorkspaceList reuses the same cached snapshot for per-row "Right now" (active list) and "Last
run" (8 recent headers). What the snapshot cannot prove is labelled unknown;
per-workspace suites and 24-hour runs are not shown (no fan-out; needs a contract field).
Errors hide counts. Zero runs with at least one workspace (same first-page read as the
table) is the Empty board. Phone rows become two-column cards so actions stay on screen.
