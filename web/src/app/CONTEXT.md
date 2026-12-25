# Namespace shell

App accepts an ApiClient and host Router; production main mounts SessionApp with
the same-origin URL. The session feature verifies access before App mounts and
retires its requests, cache and editor state on session transitions.
One QueryClient per App; queryKeys owns scoped resource identities (including
installationStatus, runQueue, runLatencyAttribution, pinned runsPage) and routes owns URLs.
Frames are layout routes that stay mounted while their outlet swaps (220 ms dissolve,
reduced motion swaps at once): `shell/WorkspaceFrame` (WorkspaceHeading + WorkspaceTabs:
Overview, Suites, Runs, Inputs, Exports, Settings, plus Access for the organization's Admins) once per workspace, and the Settings
frame (installation and organization levels). Suspense sits inside each frame; navigations
are transitions, so a lazy page keeps the previous one visible. Compare and the suite script
page are outside the frame. `routes.workspace` (and the bare workspace address, a replace
redirect) opens Suites; the frame shows an unknown organization or workspace as not found.
The header has no Overview: the workspace tab is the app's one Overview. Workspaces leads to
the organization's workspace list with its summary (the bare organization address redirects
there) and is current there and on every workspace page, its Overview tab included.
Nav memory (`nav-memory.ts`, in memory per App): each header item and workspace tab returns
to the last pathname+search visited inside it, keyed by organization/workspace; a current
item leads to its root. Back/Forward restore scroll; a pushed new page starts at the top.
UUID validation (public API schema, URNs included; every route param, before the frame reads)
precedes route-scoped reads. Omitted transfer clients cannot enable transfer controls.
PageBoundary (around the app, each frame's outlet and the YAML editor) shows a failed page with Reload; one whose
code could not load reloads the tab once a minute at most, never over an open draft.
No router data loaders, automatic retry, prefetch, previous-scope placeholder data or fake fallback.
Cache: GC 60 s, staleTime 0, so a return shows cached data while it refreshes. Lists keep
their first page; paging removes the page left. Unmounts cancel inactive reads only.
Organization departure (entering another organization, `scope-retention.ts`) cancels and
removes the left organization's namespace and settings queries. Page limit 100; cursor history 20.
EditorProvider retains one draft across navigation and snapshots mutation intents.
Unknown results allow identical replay; editing begins a new request ID.
`/` and `/workspaces` open the remembered or first organization; with none, a first-run
screen offers Create organization. The header switcher is the only organization list:
20 at a time on demand, Show more, then Create organization (EditorProvider wraps the shell).
Direct Compare resolves one scoped organization label independently of its comparison reads.
Settings query keys include full scope; a workspace's settings are its Settings section.
Parent saves invalidate descendant effective settings; null removes scoped overrides.
Persisted browser preferences: the Darkroom or Scarab skin and release-notice state (features/release-notice); no credentials.
SessionApp also supplies InputTransferClient through InputTransferContext; SessionContext
(app/session.tsx) carries readOnly and restoredBackup from the one session read; features
use useSessionAccess, never getBrowserSession. App without a session prop is writable.
Check: npx --no-install vitest run web/src --maxWorkers=2.
Access (decisions 077 and 100, `access.tsx`): AccessProvider reads getAccessMe once per session (and on focus);
`useAccess()` gives installationRole, isAdmin, isOwner, canManageAccess (all of the installation),
administers(organizationId), roleIn, holds and `can('read'|'run'|'write'|'admin', workspaceId)`. Controls ask one flag:
`useRunLocked()` (Executor and above), `useWriteLocked()` (Editor and above) or `useAdminLocked()` (Admin of the
organization in the address). Each is also true in a restored backup and while access is not yet read. A restored backup reads as a read-only owner and never
calls the access API. `/profile/tokens` (features/profile-tokens) is linked from the shell as My tokens.
