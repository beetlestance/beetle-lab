# Namespace shell

App accepts an ApiClient and host Router; production main mounts SessionApp with
the same-origin URL. The session feature verifies access before App mounts and
retires its requests, cache and editor state on session transitions.
One QueryClient per App; queryKeys owns scoped resource identities (including
installationStatus, runQueue, runLatencyAttribution, pinned runsPage)
and routes owns URLs. `shell/WorkspaceTabs` is the one workspace section bar (Suites, Runs, Inputs,
Exports, Workspace settings). `routes.workspace` (and the bare workspace address, a redirect) opens
Suites, which shows an unknown organization or workspace as not found; the workspace Overview is `routes.workspaceOverview`, has no section tabs and is the header
Overview target in a workspace. navItems: Overview is current only on the Overview; every other
workspace page is Workspaces. UUID validation precedes every route-scoped read. No router data loaders.
No automatic retry, prefetch, previous-scope placeholder data, or fake API fallback.
Each list retains one active page; inactive prior pages are removed on navigation.
Cache GC is 60 seconds; page limit 100; cursor history 20. Scope departure removes
its remaining queries. UUID validation uses the public API schema, including URNs.
EditorProvider retains one draft across navigation and snapshots mutation intents.
Unknown results allow identical replay; editing begins a new request ID.
`/` and `/workspaces` open the remembered or first organization; with none, a first-run
screen offers Create organization. The header switcher is the only organization list:
20 at a time on demand, Show more, then Create organization (EditorProvider wraps the shell).
Direct Compare resolves one scoped organization label independently of its comparison reads.
Settings (installation, organization) lazy-loads one feature with two level tabs; a
workspace's settings are its Settings section. The shell remembers the organization.
Settings query keys include full scope. Page and tab changes dissolve and honor reduced motion.
Parent saves invalidate descendant effective settings; null removes scoped overrides.
The Darkroom or Scarab skin is the only persisted browser preference; no credentials.
SessionApp also supplies InputTransferClient through InputTransferContext. Omitted
transfer clients in composition tests cannot produce enabled transfer controls.
SessionContext (app/session.tsx) carries the verified session's readOnly and
restoredBackup; SessionApp supplies them from its one session read and features use
useSessionAccess, never getBrowserSession. App without a session prop is writable.
Check: npx --no-install vitest run web/src --maxWorkers=2.
