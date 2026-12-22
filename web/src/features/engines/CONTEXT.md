# Engines

Route `routes.engines` (`/engines`), Penpot "Engines" and "Engines / Unavailable".
Installed engines are `InstallationSettings.values.supportedProfiles`; k6 profiles
share one "Load test" card naming the engine k6. A single profile is the engine, so
its ID stays out of sight; several are listed by ID with `runDefaults.engineProfile` as Default.
`getInstallationStatus` (035) adds image digest and verification per profile and
the agent state. `unreachable`, `unavailable` and `stale` mark the card Unavailable
and show the notice (minutes since `lastSeenAt` for stale) with a link to
installation status; `disabled` shows the notice without the Unavailable mark.
`storage-slow.tsx` shows "Storage is slow (p99 N ms)" (warning tokens) when
`storageLatency.metadata.p99Ms` reaches 500 ms, on Engines and Settings / Capacity; it never
marks an engine unavailable. `status.ts` owns the status read (one read per mount, no polling) and is reused by
installation settings. `listEngines` says which engines are planned; `planned.tsx` holds
the board copy per id, whose bars are captioned as samples, not data. Per-engine run counts and the
board illustration are not built: no API reports the counts.
Installation settings are admin-only (077), so other roles list the profiles the status read reports, with no
Default badge and no link to installation status; with no visible workspace the page says so.
