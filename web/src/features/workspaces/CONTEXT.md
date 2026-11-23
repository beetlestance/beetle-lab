# Workspace and folder browser

Public entry: OrganizationScope in index.tsx; accepts validated URL UUIDs.
Organization/workspace reads gate scoped lists; every query consumes AbortSignal.
A `not_found` organization or workspace renders the shared NotFound, never an
empty dashboard. Departed scope queries are cancelled and removed.
WorkspaceList is the Penpot "Organization" table (+ Empty, Loading).
Create and rename put a taken name (409 conflict, fields `/name`) on the Name field via the
shared Editor. Create also keeps `conflictField: 'name'` for an older bare conflict; a bare
conflict on rename stays the version-conflict refresh.
Lists use one explicit page of <=100 items; inactive prior pages are removed.
No placeholder previous data. Parent folders use a scoped named picker; the API
still accepts the documented UUID representations.
Inputs, Exports and Settings sections show shell/WorkspaceHeading (eyebrow and the
workspace name as h1) above WorkspaceTabs, as Suites and Runs do in their own headers.
Workspace Overview (view `overview`) contains its dashboard only, without heading or section tabs. Folder create/rename/move/delete
live in Suites (FolderDialog, FolderActions and the bounded FolderPicker).
Opening a workspace (`routes.workspace`) lands on Suites; the global Workspaces link opens the
organisation's workspace list. Overview is reached from the header Overview only.
The organization page is OrganizationOverview wrapping WorkspaceList (`variant="organization"`):
no heading row; Organization settings, its note and Create workspace sit below the table.
Check: npx vitest run web/src/app/mutations.test.tsx web/src/features/suites/boards.test.tsx.
