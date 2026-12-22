# Workspace and folder browser

Public entries (index.tsx, validated URL UUIDs): OrganizationScope (the organization's workspace
list with its summary, header Workspaces) and WorkspaceSection (Overview, Inputs, Exports, Settings, and the admin-only Access tab from ../access, inside app/shell/WorkspaceFrame).
Organization/workspace reads gate scoped lists; every query consumes AbortSignal.
A `not_found` organization or workspace renders the shared NotFound, never an
empty dashboard. Organization departure cancels and removes its queries (app scope retention).
WorkspaceList is the Penpot "Organization" table (+ Empty, Loading).
Create and rename put a taken name (409 conflict, fields `/name`) on the Name field via the
shared Editor. Create also keeps `conflictField: 'name'` for an older bare conflict; a bare
conflict on rename stays the version-conflict refresh.
Lists use one explicit page of <=100 items; the first page stays cached, a page left by paging is removed.
No placeholder previous data. Parent folders use a scoped named picker; the API
still accepts the documented UUID representations.
Sections render inside the workspace frame, which owns WorkspaceHeading (eyebrow and the workspace
name, h1 unless the page has its own) and WorkspaceTabs; Overview is the first tab. Folder create/rename/move/delete
live in Suites (FolderDialog, FolderActions and the bounded FolderPicker).
Opening a workspace (`routes.workspace`) lands on Suites; the global Workspaces link opens the
organisation's workspace list (or its last workspace location). Overview is the first section tab.
The organization page is OrganizationOverview wrapping WorkspaceList (`variant="organization"`):
no heading row; Organization settings, its note and Create workspace sit below the table.
Check: npx vitest run web/src/app/mutations.test.tsx web/src/features/suites/boards.test.tsx.
