# Suite authoring

Public entrypoint: `Suites`, scoped by organization and workspace, with an optional suite ID.
With no suite it shows `SuiteIndex`: top-level folders with FolderPage summaries, plus
workspace-wide name search. `?folder=<id>` shows `FolderView`, one folder's suites from a
server-filtered listSuites (group, engine, name and order). It starts with eight rows,
then Show more re-reads an expanded window in steps of twelve, capped at 100.
Beyond that, cursor paging keeps the same 100-row limit; changing filters resets to eight. With a suite ID
it shows `SuiteDetail`; the Revisions tab displays eight cards per page, with immutable
configuration differences through the server’s exact predecessor ID, including
page boundaries. The server pages globally by descending ordinal. The header reads up to 100 revision summaries; card
configuration reads are bounded to eight per page and reuse the current revision.
Rename on the suite header (RenameSuite.tsx) sends `patchSuite` with the read version; a
bare conflict re-reads the suite and offers Rename again with the latest version, and a
`/name` or `/metadata/name` conflict shows the taken name on the field.
Delete on the suite header (DeleteSuite.tsx) uses the typed-name dialog of `../namespace-deletion` and returns to
the suite list; a suite with runs or script exports is refused (decision 096).
Tabs are set by `?tab=edit|revisions` (a tab change pushes, so Back returns to it); `?start=1`
opens Start run (replaces). Suites renders inside the workspace frame (heading and tabs above).
The editor view is `&view=run-setup|json` and one request `&request=<id>` (useSuitePage;
build links with `routes.suitePage`/`routes.suitesFolder`, never by hand).
Uses the paired generated API client and the shared route and query registry. Reads are
bounded: 100 folders, revisions or suites per request. Leaving a page aborts its unfinished
reads and writes; the cache stays for a quick return until organization departure removes it.
Draft config uses the shared bounded encoder (1 MiB UTF-8, depth and collection limits).
Invalid JSON stays local. About metadata is part of the same versioned revision save. The revision editor on the Edit tab (form, Run setup, JSON, save
panel, conflict overlay) lives in `../suite-editor`; see its CONTEXT.md. Writes freeze
request identity, body and version so an unknown outcome can be replayed. Server structural
preflight is distinct from engine validation.
Input references stay in configuration; this feature does not publish inputs.
Focused checks: `npx vitest run web/src/app/suites.test.tsx web/src/features/suites web/src/features/suite-editor` and
`npx tsc -p web/tsconfig.json --noEmit`.
